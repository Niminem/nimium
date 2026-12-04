## tests/tterminal.nim - the terminal panel's server side (src/nimium/terminal.nim):
## UTF-8 held back and cleaned, the scrollback's trim, snapshots, and real
## shells started through the module (output through the sink, the
## scrollback for a reload, the tab order, kill and `exit`, shutdown).
## The PTY backends themselves are tpty.nim's.

import std/[os, strutils, unittest, locks, monotimes, times, tables]
import ../src/nimium/terminal

type Seen = object
  output: string
  exited: bool
  code: int
  events: int

var
  seenLock: Lock
  seen: Table[int, Seen]
initLock(seenLock)

proc sink(ctx, id: int; output: string; endAt: int; exited: bool; exitCode: int) {.nimcall, gcsafe.} =
  doAssert ctx == 7
  withLock seenLock:
    {.cast(gcsafe).}:
      var s = seen.getOrDefault(id)
      s.output.add output
      doAssert endAt == utf16Len(s.output), "endAt counts the whole output"
      if exited:
        doAssert not s.exited, "a second end"
        s.exited = true
        s.code = exitCode
      inc s.events
      seen[id] = s

proc seenOf(id: int): Seen =
  withLock seenLock:
    {.cast(gcsafe).}: result = seen.getOrDefault(id)

proc plain(s: string): string =
  ## Without escape sequences, CR, LF and spaces (ConPTY moves the cursor
  ## instead of writing spaces).
  var i = 0
  while i < s.len:
    if s[i] == '\e':
      inc i
      if i < s.len and s[i] == '[':
        inc i
        while i < s.len and s[i] notin {'@'..'~'}: inc i
        inc i
      elif i < s.len and s[i] == ']':
        while i < s.len and s[i] != '\a' and not (s[i] == '\e' and i + 1 < s.len and s[i+1] == '\\'): inc i
        inc i
        if i < s.len and s[i-1] == '\e': inc i
      else: inc i
    elif s[i] in {'\r', '\n', ' '}: inc i
    else:
      result.add s[i]
      inc i

proc waitFor(cond: proc (): bool; ms = 15_000): bool =
  let until = getMonoTime() + initDuration(milliseconds = ms)
  while getMonoTime() < until:
    if cond(): return true
    sleep(20)
  cond()

const Echo = when defined(windows): "echo ('ni'+'mium-' + 'ok')" else: "echo ni''mium-ok"

suite "text":
  test "whole characters pass, an unfinished one waits":
    var buf = "a\xC3\xA9b\xE2\x9C"   # a é b, then half of ✓
    check takeUtf8(buf) == "a\xC3\xA9b"
    check buf == "\xE2\x9C"
    buf.add "\x93z"
    check takeUtf8(buf) == "\xE2\x9C\x93z"
    check buf == ""

  test "bytes that aren't UTF-8 become U+FFFD":
    var buf = "x\xE9y"             # Latin-1 é
    check takeUtf8(buf) == "x\xEF\xBF\xBDy"
    buf = "\xC0\xAF\xED\xA0\x80\xFF"  # overlong, surrogate, 0xFF
    let s = takeUtf8(buf)
    check buf == ""
    check s.count("\xEF\xBF\xBD") == 6
    buf = "\xF0\x9F\x98"           # three of an emoji's four bytes
    check takeUtf8(buf) == ""
    check buf.len == 3

  test "lengths as JavaScript counts them":
    check utf16Len("abc") == 3
    check utf16Len("é✓") == 2
    check utf16Len("\xF0\x9F\x98\x80") == 2   # an emoji: a surrogate pair

  test "scrollback is trimmed at a line start":
    var s = repeat("0123456789\n", 200)   # 2200 bytes
    trimScrollback(s, max = 1000, keep = 500)
    check s.len <= 500
    check s.len > 480
    check s.startsWith("0123456789\n")
    var one = repeat("é", 1000)            # one long line, 2000 bytes
    trimScrollback(one, max = 1000, keep = 501)
    check one.len == 500                   # from a character start
    check one.startsWith("é")

suite "snapshots":
  let root = getTempDir() / "nimium-tterminal"
  removeDir(root)
  createDir(root)

  test "named by number and minute, never overwritten":
    let at = dateTime(2026, mDec, 3, 14, 30, 5, zone = local())
    check writeSnapshot(root, 2, "one\n", at) == ".nimium/terminals/2-1430.txt"
    check writeSnapshot(root, 2, "two\n", at) == ".nimium/terminals/2-1430-2.txt"
    check readFile(root / ".nimium/terminals/2-1430.txt") == "one\n"
    clearSnapshots(root)
    check not dirExists(root / ".nimium/terminals")

suite "shells":
  let dir = getTempDir() / "nimium-tterminal-ws"
  createDir(dir)

  test "the shell's folder, after a cd":
    createDir(dir / "sub 100%")
    let t = startTerminal(dir, 120, 30, sink, ctx = 7)
    proc reports(): seq[string] =
      ## The folders in the terminal's OSC 7 reports so far.
      for part in seenOf(t.id).output.split("\e]7;")[1..^1]:
        let stop = part.find("\e\\")
        if stop >= 0: result.add part[0 ..< stop]
    when defined(windows):
      # PowerShell's prompt hook, after each prompt.
      let start = "file://localhost/" & dir.replace('\\', '/')
      check waitFor(proc (): bool = reports().len >= 1)
      check reports()[0].cmpIgnoreCase(start) == 0
      writeTerminal(t.id, "cd 'sub 100%'\r")
      check waitFor(proc (): bool = reports().len >= 2)
      check reports()[^1].cmpIgnoreCase(start & "/sub 100%25") == 0
      writeTerminal(t.id, "cd HKCU:\\\r")   # not a folder: an empty report
      check waitFor(proc (): bool = reports().len >= 3)
      check reports()[^1] == ""
      check shellDir(t.id) == ""
    else:
      # The OS's answer, for any shell.
      check waitFor(proc (): bool = seenOf(t.id).output.len > 0)
      check waitFor(proc (): bool = sameFile(shellDir(t.id), dir))
      writeTerminal(t.id, "cd 'sub 100%'\r")
      check waitFor(proc (): bool = sameFile(shellDir(t.id), dir / "sub 100%"))
    killTerminal(t.id)
    check waitFor(proc (): bool = seenOf(t.id).exited)

  test "output, scrollback, order, kill, exit":
    let a = startTerminal(dir, 120, 30, sink, ctx = 7)
    let b = startTerminal(dir, 120, 30, sink, ctx = 7)
    check a.title == "Terminal 1"
    check b.title == "Terminal 2"
    check waitFor(proc (): bool = seenOf(a.id).output.len > 0)
    writeTerminal(a.id, Echo & "\r")
    check waitFor(proc (): bool = "nimium-ok" in plain(seenOf(a.id).output))

    # What a reloaded page gets.
    var list = listTerminals()
    check list.len == 2
    check list[0].id == a.id
    check "nimium-ok" in plain(list[0].scrollback)
    check list[0].endAt == utf16Len(list[0].scrollback)   # nothing trimmed yet
    arrangeTerminals(@[b.id, a.id])
    list = listTerminals()
    check list[0].id == b.id and list[1].id == a.id
    resizeTerminal(a.id, 100, 20)

    # The trash button; then the lowest free number again.
    killTerminal(b.id)
    check waitFor(proc (): bool = seenOf(b.id).exited)
    check listTerminals().len == 1
    expect TerminalError: writeTerminal(b.id, "x")
    let c = startTerminal(dir, 80, 24, sink, ctx = 7)
    check c.title == "Terminal 2"
    check c.id != b.id

    # A shell's own exit.
    writeTerminal(a.id, "exit 3\r")
    check waitFor(proc (): bool = seenOf(a.id).exited)
    check seenOf(a.id).code == 3

    # Shutdown ends the rest.
    let t0 = getMonoTime()
    stopTerminals()
    check (getMonoTime() - t0).inMilliseconds < 5000
    check listTerminals().len == 0
    expect TerminalError: discard startTerminal(dir, 80, 24, sink, ctx = 7)
