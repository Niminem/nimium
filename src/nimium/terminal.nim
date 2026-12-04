## nimium/terminal.nim - the terminal panel's shells, server side
## (docs/terminal.md has the user's decisions).
##
## One terminal is a shell in a pseudo-terminal (`pty.nim`, one backend per
## OS) plus a reader thread. Like claude.nim, this module knows nothing of
## Neel or the page: output and ends go to a `TerminalSink` that nimium.nim
## supplies (it pushes them to the window that started the terminal).
##
## Threads. Each terminal's reader loops `read` and alone calls `close`. One
## flusher thread, shared by every terminal, sends what the readers
## collected: it waits on `termCond` while nothing is pending (so nothing
## runs while terminals are idle), sends every terminal's pending output,
## then sleeps `FlushMs` before it looks again. So the first output after a
## pause (a key's echo) goes out at once, and a command that prints a lot
## becomes one push per terminal every ~16 ms instead of one per read.
## Being the only sender, the flusher also keeps a terminal's last output
## before its end. A reader whose terminal has `PendingCap` bytes waiting
## stops reading until the flusher took them, so a fast program is slowed
## by the terminal (as in any terminal) instead of filling memory.
##
## Text. Output reaches the page as JSON strings, which must be UTF-8: a
## character split across two reads waits for its end (`takeUtf8`), and
## bytes that aren't UTF-8 (a program writing Latin-1 on Linux) become
## U+FFFD.
##
## Scrollback. Each terminal keeps its recent output (`ScrollbackMax`, about
## 1 MB, trimmed at a line start) so a reloaded page can rebuild it
## (`terminalList`): pushes sent while the page reconnects are lost.
## Trimming at a line start keeps the replay from starting inside an escape
## sequence in all but odd cases. Every push and the scrollback carry `endAt`,
## where they end in the terminal's whole output counted in UTF-16 units (as
## JavaScript counts a string), so a page that rebuilt a terminal from its
## scrollback can drop, or cut, a push that overlaps it: the flusher may send
## output the page already got in the replay.
##
## Ending. `killTerminal` (the trash button) only `stop`s the PTY; the
## reader, seeing `read` return "", calls `close` (which ends what still
## runs in the terminal) and marks the terminal ended. A shell's own `exit`
## ends the same way. The flusher then sends the end and frees it.
## `stopTerminals` does that for all of them, at shutdown.
##
## Safety. Writes, resizes and `stop` take the terminal's `ioLock` and check
## `closed`, because `close` frees the OS handles (a freed handle's number
## can be reused). A terminal is freed only after it left the table and no
## caller still holds it (`users`).
##
## Numbers. Terminals get ids that are never reused in a run, and numbers
## for their titles ("Terminal 2"): the lowest one free, as the page shows
## them. `arrangeTerminals` keeps the page's tab order, so a reload shows
## them as they were.
##
## Folder (decided 2026-12-04). The page counts relative paths in a
## terminal's output from the folder the shell was in when they were
## printed, for its links. Shells report it with OSC 7
## (`ESC ] 7 ; file://host/path ESC \`) before each prompt, which xterm.js
## hands to the page with the output. PowerShell doesn't by itself, and
## its `cd` doesn't change its process's folder, so Windows' default shell
## starts with `PromptHook` (`-NoExit -EncodedCommand`, after the user's
## profile, so a custom prompt is wrapped, not replaced). ConPTY passes
## OSC 7 through, after the output before it (spikes/terminal/FINDINGS.md).
## On macOS and Linux, `shellDir` asks the OS for the foreground
## program's folder instead (pty.nim's `foregroundDir`), for any shell.
##
## Snapshots (Mod+L in a terminal): `writeSnapshot` saves the text the page
## sends to `.nimium/terminals/<number>-<hhmm>.txt`; `clearSnapshots`
## empties that folder when Nimium starts.

import std/[os, locks, tables, strtabs, strutils, times, base64]
import pty, claude

type
  TerminalSink* = proc (ctx, id: int; output: string; endAt: int; exited: bool;
                        exitCode: int) {.nimcall, gcsafe.}
    ## Called on the flusher thread: `output` that arrived since the last
    ## call (may be ""), ending at `endAt` (see "Scrollback"), and whether
    ## the terminal has ended, with the shell's exit code. `ctx` is the
    ## value given to `startTerminal`.

  TerminalError* = object of CatchableError

  TerminalInfo* = object
    id*: int
    number*: int          ## "Terminal <number>"
    title*: string
    scrollback*: string   ## recent output, to replay
    endAt*: int           ## where it ends (see "Scrollback")

  Term = object
    id, number, ctx: int
    sink: TerminalSink
    pty: Pty
    reader: Thread[ptr Term]
    ioLock: Lock          # writes, resizes, stop vs. close
    closed: bool          # under ioLock: the PTY's handles are gone
    # Under termLock:
    scrollback: string
    pending: string
    total: int            # output so far, in UTF-16 units
    stopping: bool        # stop asked; the reader stops waiting for room
    ended: bool           # the reader closed the PTY
    exitCode: int
    users: int            # callers holding the pointer outside termLock

const
  FlushMs* = 16
    ## The flusher sends at most this often (about one frame).
  PendingCap* = 256 * 1024
    ## A reader stops reading while its terminal has this much unsent.
  ScrollbackMax* = 1024 * 1024
    ## A terminal's kept output; trimmed to `ScrollbackKeep` at a line start.
  ScrollbackKeep = ScrollbackMax - 128 * 1024
  SnapshotDir* = ".nimium" / "terminals"
  PromptHook* = """
$global:__nimiumPrompt = $function:prompt
function global:prompt {
  $l = $executionContext.SessionState.Path.CurrentLocation
  $u = ''
  if ($l.Provider.Name -eq 'FileSystem') {
    $u = 'file://localhost/' + $l.ProviderPath.Replace('%', '%25').Replace([char]92, [char]47)
  }
  "$([char]27)]7;$u$([char]27)\" + (& $global:__nimiumPrompt)
}
"""
    ## PowerShell's prompt, wrapped to report the folder first (see
    ## "Folder"); an empty one away from the file system (`cd HKLM:`).

var
  termLock: Lock
  termCond: Cond        # the flusher waits here for output or ends
  roomCond: Cond        # readers wait here for room (PendingCap)
  terms {.guard: termLock.}: Table[int, ptr Term]
  order {.guard: termLock.}: seq[int]
  nextId {.guard: termLock.}: int
  quitting {.guard: termLock.}: bool
  flusherStarted {.guard: termLock.}: bool
  flusher: Thread[void]

initLock(termLock)
initCond(termCond)
initCond(roomCond)

# --- text ------------------------------------------------------------------------

proc takeUtf8*(buf: var string): string =
  ## The longest start of `buf` made of whole UTF-8 characters, with every
  ## byte that can't be UTF-8 replaced by U+FFFD; an unfinished character
  ## at the end stays in `buf` for the next read.
  const Bad = "\xEF\xBF\xBD"
  var i = 0
  while i < buf.len:
    let c = byte(buf[i])
    var n = 0
    var lo = 0x80'u8
    var hi = 0xBF'u8
    if c < 0x80: n = 1
    elif c in 0xC2'u8..0xDF'u8: n = 2
    elif c in 0xE0'u8..0xEF'u8:
      n = 3
      if c == 0xE0: lo = 0xA0
      elif c == 0xED: hi = 0x9F   # no surrogates
    elif c in 0xF0'u8..0xF4'u8:
      n = 4
      if c == 0xF0: lo = 0x90
      elif c == 0xF4: hi = 0x8F
    if n == 0:
      result.add Bad
      inc i
      continue
    if n == 1:
      result.add buf[i]
      inc i
      continue
    var ok = true
    var j = 1
    while j < n and i + j < buf.len:
      let d = byte(buf[i + j])
      if (j == 1 and d notin lo..hi) or (j > 1 and d notin 0x80'u8..0xBF'u8):
        ok = false
        break
      inc j
    if not ok:
      result.add Bad
      inc i
    elif i + n > buf.len:
      break   # unfinished: wait for the rest
    else:
      result.add buf[i ..< i + n]
      i += n
  buf = buf[i .. ^1]

proc utf16Len*(s: string): int =
  ## How long JavaScript finds the (valid UTF-8) string `s`.
  for c in s:
    let b = byte(c)
    if (b and 0xC0) != 0x80: inc result
    if b >= 0xF0: inc result   # a surrogate pair

proc trimScrollback*(s: var string; max = ScrollbackMax; keep = ScrollbackKeep) =
  ## Over `max` bytes: keeps about the last `keep`, from a line start (or a
  ## character start, for one huge line).
  if s.len <= max: return
  var start = s.len - keep
  let nl = s.find('\n', start)
  if nl >= 0 and nl < s.len - 1:
    start = nl + 1
  else:
    while start < s.len and (byte(s[start]) and 0xC0) == 0x80: inc start
  s = s[start .. ^1]

# --- threads ---------------------------------------------------------------------

proc readLoop(t: ptr Term) {.thread.} =
  var tail = ""
  while true:
    let s = t.pty.read()
    if s.len == 0: break
    tail.add s
    let text = takeUtf8(tail)
    if text.len == 0: continue
    withLock termLock:
      t.scrollback.add text
      trimScrollback(t.scrollback)
      t.pending.add text
      t.total += utf16Len(text)
      signal(termCond)
      while t.pending.len >= PendingCap and not t.stopping:
        wait(roomCond, termLock)
  var code: int
  withLock t.ioLock:
    code = t.pty.close()
    t.closed = true
  withLock termLock:
    if tail.len > 0:   # an unfinished character at the very end
      t.pending.add "\xEF\xBF\xBD"
      t.scrollback.add "\xEF\xBF\xBD"
      inc t.total
    t.ended = true
    t.exitCode = code
    signal(termCond)

proc freeTerm(t: ptr Term) =
  joinThread(t.reader)
  deinitLock(t.ioLock)
  reset(t[])
  freeShared(t)

proc flushLoop() {.thread.} =
  type Out = tuple[t: ptr Term; output: string; endAt: int; ended: bool; code: int]
  while true:
    var outs: seq[Out]
    var done, closing = false
    withLock termLock:
      {.cast(gcsafe).}:
        while true:
          for t in terms.values:
            if t.pending.len > 0 or t.ended: outs.add (t, move t.pending, t.total, t.ended, t.exitCode)
          if outs.len > 0 or (quitting and terms.len == 0): break
          wait(termCond, termLock)
        for o in outs:
          if o.ended:
            terms.del o.t.id
            let i = order.find(o.t.id)
            if i >= 0: order.delete i
        done = quitting and terms.len == 0
        closing = quitting
        broadcast(roomCond)
    for o in outs:
      # At shutdown nobody listens any more (the server has stopped).
      if (o.output.len > 0 or o.ended) and not closing:
        try:
          o.t.sink(o.t.ctx, o.t.id, o.output, o.endAt, o.ended, o.code)
        except CatchableError:
          discard
      if o.ended:
        # Out of the table now: wait for callers still holding it.
        while true:
          var busy: int
          withLock termLock: busy = o.t.users
          if busy == 0: break
          sleep(1)
        freeTerm(o.t)
    if done: break
    sleep(FlushMs)

# --- the API -----------------------------------------------------------------------

proc shellEnv(): StringTableRef =
  ## The chats' environment (`childEnv`: a `claude` typed in the terminal
  ## uses the user's own login), plus TERM on macOS and Linux.
  result = childEnv()
  when not defined(windows):
    if result.isNil:
      result = newStringTable(modeCaseSensitive)
      for k, v in envPairs(): result[k] = v
    result["TERM"] = "xterm-256color"

proc shellCommand*(): seq[string] =
  ## The OS's shell (`defaultShell`); PowerShell with `PromptHook`.
  result = defaultShell()
  let name = result[0].extractFilename.changeFileExt("").toLowerAscii
  if name in ["powershell", "pwsh"]:
    var utf16 = ""   # -EncodedCommand is UTF-16LE; the hook is ASCII
    for c in PromptHook:
      utf16.add c
      utf16.add '\0'
    result.add ["-NoExit", "-EncodedCommand", encode(utf16)]

proc startTerminal*(cwd: string; cols, rows: int; sink: TerminalSink;
                    ctx = 0; command: seq[string] = @[]): TerminalInfo {.gcsafe.} =
  ## Starts `command` (default: the OS's shell, `shellCommand`) in a new
  ## terminal in `cwd`. Raises PtyError when it can't start.
  doAssert not sink.isNil
  var p: Pty
  {.cast(gcsafe).}:
    p = startPty(if command.len > 0: command else: shellCommand(),
                 cwd = cwd, cols = cols, rows = rows, env = shellEnv())
  let t = createShared(Term)
  t.pty = p
  t.sink = sink
  t.ctx = ctx
  initLock(t.ioLock)
  withLock termLock:
    {.cast(gcsafe).}:
      if quitting:
        discard t.pty.close()
        deinitLock(t.ioLock)
        freeShared(t)
        raise newException(TerminalError, "Nimium is shutting down")
      inc nextId
      t.id = nextId
      var used: seq[int]
      for o in terms.values: used.add o.number
      t.number = 1
      while t.number in used: inc t.number
      terms[t.id] = t
      order.add t.id
      if not flusherStarted:
        flusherStarted = true
        createThread(flusher, flushLoop)
      createThread(t.reader, readLoop, t)
  TerminalInfo(id: t.id, number: t.number, title: "Terminal " & $t.number)

template withTerm(id: int; t, body: untyped) =
  ## Runs `body` with the live terminal `id` as `t`, held so it can't be
  ## freed meanwhile; TerminalError for an unknown or ended one.
  var t: ptr Term
  withLock termLock:
    {.cast(gcsafe).}:
      t = terms.getOrDefault(id)
      if t.isNil or t.ended:
        raise newException(TerminalError, "no terminal " & $id)
      inc t.users
  try:
    body
  finally:
    withLock termLock: dec t.users

proc writeTerminal*(id: int; data: string) {.gcsafe.} =
  ## Keys and pastes. Writes for one terminal must not overlap (the page
  ## keeps one in flight), or their order is lost.
  withTerm id, t:
    withLock t.ioLock:
      if t.closed: raise newException(TerminalError, "terminal " & $id & " has ended")
      t.pty.write(data)

proc resizeTerminal*(id, cols, rows: int) {.gcsafe.} =
  withTerm id, t:
    withLock t.ioLock:
      if not t.closed: t.pty.resize(cols, rows)

proc shellDir*(id: int): string {.gcsafe.} =
  ## The folder of the terminal's foreground program, from the OS (see
  ## "Folder"); "" on Windows and when unknown.
  withTerm id, t:
    withLock t.ioLock:
      if not t.closed: result = t.pty.foregroundDir()

proc stopOne(t: ptr Term) =
  ## Under termLock.
  t.stopping = true
  broadcast(roomCond)
  withLock t.ioLock:
    if not t.closed: t.pty.stop()

proc killTerminal*(id: int) {.gcsafe.} =
  ## The trash button: ends the shell and what runs in it. The end comes
  ## through the sink, as for a shell's own `exit`. Nothing for an unknown id.
  withLock termLock:
    {.cast(gcsafe).}:
      let t = terms.getOrDefault(id)
      if not t.isNil: stopOne(t)

proc listTerminals*(): seq[TerminalInfo] {.gcsafe.} =
  ## The live terminals in the page's order, with what they kept.
  withLock termLock:
    {.cast(gcsafe).}:
      for id in order:
        let t = terms[id]
        if t.ended: continue
        result.add TerminalInfo(id: id, number: t.number, title: "Terminal " & $t.number,
                                scrollback: t.scrollback, endAt: t.total)

proc arrangeTerminals*(ids: seq[int]) {.gcsafe.} =
  ## The page's tab order; ids it doesn't name keep their place at the end.
  withLock termLock:
    {.cast(gcsafe).}:
      var rest = order
      var next: seq[int]
      for id in ids:
        let i = rest.find(id)
        if i >= 0:
          next.add id
          rest.delete i
      order = next & rest

proc terminalNumber*(id: int): int {.gcsafe.} =
  withTerm id, t: result = t.number

proc stopTerminals*() {.gcsafe.} =
  ## Ends every terminal and waits for them (`close` gives each program
  ## `CloseGraceMs`; they end in parallel). Call before Nimium exits.
  var started: bool
  withLock termLock:
    {.cast(gcsafe).}:
      quitting = true
      for t in terms.values: stopOne(t)
      started = flusherStarted
      signal(termCond)
  if started:
    {.cast(gcsafe).}: joinThread(flusher)

# --- snapshots (Mod+L) --------------------------------------------------------------

proc clearSnapshots*(root: string) =
  ## Empties `.nimium/terminals/`: snapshots last for one run.
  let dir = root / SnapshotDir
  if dirExists(dir):
    try: removeDir(dir)
    except OSError as e: stderr.writeLine "Nimium: could not clear ", dir, ": ", e.msg

proc writeSnapshot*(root: string; number: int; text: string; at = now()): string =
  ## Saves a terminal's text to `.nimium/terminals/<number>-<hhmm>.txt`
  ## (`-2`, `-3`, ... when that minute has one) and returns its path,
  ## relative to `root`, with `/`.
  let dir = root / SnapshotDir
  createDir(dir)
  let base = $number & "-" & at.format("HHmm")
  var name = base & ".txt"
  var n = 1
  while fileExists(dir / name):
    inc n
    name = base & "-" & $n & ".txt"
  writeFile(dir / name, text)
  ".nimium/terminals/" & name
