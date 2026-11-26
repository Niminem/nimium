## nimium/suggest.nim - nimsuggest on demand: definitions and completion.
##
## The product rule (CLAUDE.md): nimsuggest runs only for an explicit
## question (Cmd/Ctrl+click and Mod+I for `def`, Ctrl+Space for `sug`),
## never in the background. Measured on 2026-11-26 (macOS 13, Intel i7, Nim
## 2.2.12): the first answer takes 1.8 s for a small stdlib-only file and
## 3.2-4.5 s for nimium's own sources (180 MB), then about 0.25 s per question.
## Memory grows about 1 MB per question while editing.
##
## Lifecycle. At most one nimsuggest process (`--stdin`), owned by one thread
## that alone touches its `Process` (osproc refs are not safe to share, as in
## `claude.nim`). `askIn` sends a `Request` over the owner's channel and
## blocks on a reply channel; the owner always replies. The owner thread
## starts with the first question and ends, after stopping the process, when:
## - no question came for `idleMs` (5 min);
## - an answer took longer than `answerMs` (`startMs` while the process has
##   not answered yet: it compiles the project first), reported as "timeout";
## - the process's resident memory passed `maxMemory` (500 MB) after an
##   answer (the answer is still returned);
## - the process exited, or `stopSuggest` was called (shutdown).
## The next question just starts it again: nimsuggest holds no state we need.
##
## Crashes. nimsuggest 2.2.12 crashes (SIGSEGV) on `sug` for a file outside
## the project's imports that imports Neel (something in `neel/browser.nim`;
## `def` on the same file works, and so do other packages; found 2026-11-26).
## Whatever the cause, when the process exits during a question about a file
## that isn't the project, `askAt` asks once more with that file as the
## project (a new process, so one more startup).
##
## Project. nimsuggest compiles one project file and its imports. The project
## is the file asked about; it stays while later questions are about files in
## that file's folder or below, or outside the workspace (stdlib, nimble
## packages: already part of its graph). Any other file restarts it with that
## file as the project (`chooseProject`). nimsuggest could answer for such a
## file itself (it adds it to the graph), but with the first project's config.
##
## Unsaved text. When the page has unsaved changes for the file asked about,
## `askIn` writes them to a dirty file in `<temp>/nimium-<pid>/`, which the
## command names after the real file (`def "file";"dirty":line:col`) and is
## deleted after the answer. nimsuggest forgets a dirty file on the next
## command for the same file without one. Unsaved edits in other files are
## not seen.
##
## Wire format (nimsuggest 2.2.12, `--stdin`, verified 2026-11-26). Commands
## are `cmd "file"[;"dirty"]:line:col`, quoted because Windows paths contain
## `:`. Lines are 1-based, columns 0-based in both directions (this module
## takes and returns 1-based byte columns, as `nimcheck` does). The process
## first prints a few banner lines ("usage: ...", "type 'quit' ..."); every
## answer is zero or more tab-separated lines ended by an empty line:
##
##   def <tab> skProc <tab> jsproxy.jsSend <tab> proc (p: JsProxy, ...){.gcsafe.}
##       <tab> /abs/file.nim <tab> 605 <tab> 6 <tab> "doc as a Nim string literal" <tab> 100
##
## Only lines with a known section and enough fields count; anything else
## (banner, stray compiler output) is skipped.
##
## On Windows (verified 2026-11-26, Windows 11, the same 2.2.12) the banner
## has two more lines ("type 'debug' ...", "type 'terse' ...") and nimsuggest
## writes a `> ` prompt before reading each command. The prompt lands in
## front of the next answer's first line, so an empty answer arrives as
## `> ` + newline. `stripPrompt` drops it from every line; answer lines start
## with a section name, so nothing real is lost.
##
## `sug` answers (completion) have the same line format; nimsuggest filters
## them by the identifier at the position (prefix, also substring and
## abbreviation matches) and appends a tenth field with the match kind
## ("Prefix"), which is ignored. Field docs are always "". Measured
## 2026-11-26: 19 entries after `r.` on an object, 254-361 after `s.` on a
## string, 2086 (~600 KB as JSON) for an empty prefix in nimium.nim, 0.25-0.4 s.
##
## External files. Answers may point outside the workspace. `files.nim`
## refuses those on purpose, so the page may only read (and, after unlocking,
## write) the exact paths a `def` answer pointed to in this run: `pointedTo`.
## Completion entries don't open files, so `sug` answers add none.
##
## Blank lines. A `sug` with nothing but whitespace on its line, after a
## statement that ends in a dot expression (`echo o.count`), answers with the
## members of `o` instead of what's in scope (nimsuggest 2.2.12, verified
## 2026-11-26). Asking after `discard ` at the cursor gives the scope with
## locals and parameters, inside a routine and at the top level. So for such a
## line (`blankStatementAt`) the question goes to a copy of the text with
## `discard ` inserted at the cursor. Not after a line ending in `,` `(` `[`
## `{`: inside brackets `discard` would lose the locals, and nimsuggest
## answers right there anyway.
##
## Executable. choosenim puts proxy shims on PATH; killing a shim on Windows
## would leave the real nimsuggest running, and its memory would be the
## shim's. So the binary comes from `nim dump`'s prefix dir when it has one
## (`toolchain`), else from PATH.

import std/[os, osproc, streams, strutils, json, locks, sets, times, atomics]
import files, pipes

when defined(windows):
  import std/winlean
elif defined(macosx):
  discard
else:
  import std/posix

const
  PollMs = 50

type
  SuggestOptions* = object
    idleMs*: int = 5 * 60_000         ## stop after this long without a question
    maxMemory*: int64 = 500 * 1024 * 1024  ## stop after an answer past this RSS
    startMs*: int = 30_000            ## longest wait for the first answer
    answerMs*: int = 10_000           ## longest wait for later answers
    nimsuggestPath*: string           ## "" = from the toolchain, else PATH

  Suggestion* = object
    section*: string     ## "def", "sug", "con", ...
    kind*: string        ## "skProc", "skType", ...
    name*: string        ## qualified: "jsproxy.jsSend"
    signature*: string   ## nimsuggest's type text: "proc (p: JsProxy){.gcsafe.}"
    heading*: string     ## for display: "proc jsSend(p: JsProxy){.gcsafe.}"
    file*: string        ## absolute, as nimsuggest printed it
    path*: string        ## workspace-relative, `/`-separated; "" if outside
    display*: string     ## short name for files outside: "neel-2.2.0/neel.nim"
    line*, col*: int     ## 1-based; `col` counts bytes
    doc*: string
    quality*: int

  SuggestResult* = object
    status*: string      ## "done", "timeout", "stopped" or "error" (see `message`)
    suggestions*: seq[Suggestion]
    message*: string

# --- parsing (pure) ----------------------------------------------------------------

const Sections = ["def", "sug", "con", "use", "dus", "chk", "highlight", "outline",
                  "known", "mod", "globalUsages", "declaration", "expand", "type"]

proc unquoteDoc(s: string): string =
  ## nimsuggest writes the doc comment as a Nim string literal ("" when empty).
  if s.len >= 2 and s[0] == '"' and s[^1] == '"':
    try: return unescape(s)
    except ValueError: return s[1 ..< ^1]
  s

const RoutineKinds = ["skProc", "skFunc", "skMethod", "skIterator", "skConverter",
                      "skMacro", "skTemplate"]

proc formatHeading*(kind, name, signature: string): string =
  ## A declaration-like line: `proc jsSend(p: JsProxy)`, `let x: int`,
  ## `type Window = object`. `name` may be qualified.
  let short = name.rsplit('.', maxsplit = 1)[^1]
  if kind in RoutineKinds:
    let sp = signature.find(' ')
    if sp > 0 and signature.continuesWith("(", sp + 1):
      return signature[0 ..< sp] & " " & short & signature[sp + 1 .. ^1]
    return signature & " " & short
  let word = case kind
    of "skLet": "let"
    of "skVar", "skForVar", "skResult": "var"
    of "skConst": "const"
    of "skType": "type"
    of "skField": "field"
    of "skParam": "param"
    of "skEnumField": "enum"
    of "skModule": "module"
    of "skPackage": "package"
    of "skLabel": "label"
    of "skGenericParam": "generic"
    else: kind.replace("sk", "").toLowerAscii
  if kind in ["skModule", "skPackage"]: return word & " " & short
  if signature.len == 0: return word & " " & short
  if kind == "skType": return word & " " & short & " = " & signature
  word & " " & short & ": " & signature

proc parseSuggestion*(line: string; s: var Suggestion): bool =
  ## One answer line. False for banner lines and anything else unknown.
  let f = line.strip(leading = false, chars = {'\r'}).split('\t')
  if f.len < 8 or f[0] notin Sections: return false
  var ln, col, quality: int
  try:
    ln = parseInt(f[5])
    col = parseInt(f[6])
    if f.len > 8: quality = parseInt(f[8])
  except ValueError:
    return false
  s = Suggestion(section: f[0], kind: f[1], name: f[2], signature: f[3], file: f[4],
                 line: ln, col: col + 1, doc: unquoteDoc(f[7]), quality: quality)
  s.heading = formatHeading(s.kind, s.name, s.signature)
  true

proc stripPrompt*(line: string): string =
  ## One output line without its `\r` and the `> ` prompts in front of it
  ## (see "Wire format"): "" means the answer ended.
  result = line.strip(leading = false, chars = {'\r'})
  while result.startsWith(">"):
    result = result[1 .. ^1].strip(trailing = false, chars = {' '})

proc parseAnswer*(lines: openArray[string]): seq[Suggestion] =
  for l in lines:
    var s: Suggestion
    if parseSuggestion(l, s): result.add s

proc commandLine*(command, file, dirty: string; line, col: int): string =
  ## `def "file";"dirty":line:col` with nimsuggest's 0-based column.
  ## Raises `ValueError` for paths nimsuggest cannot quote.
  if '"' in file or '"' in dirty or '\n' in file or '\n' in dirty:
    raise newException(ValueError, "path contains a quote or newline: " & file)
  result = command & " \"" & file & "\""
  if dirty.len > 0: result.add ";\"" & dirty & "\""
  result.add ":" & $line & ":" & $max(0, col - 1)

const
  Placeholder = "discard "
  ExitedMsg = "nimsuggest exited"

proc blankStatementAt*(text: string; line, col: int): bool =
  ## Whether a 1-based line and byte column is on a blank line where a
  ## statement starts (see "Blank lines" above).
  var start = 0
  for i in 1 ..< line:
    start = text.find('\n', start)
    if start < 0: return false
    inc start
  var stop = text.find('\n', start)
  if stop < 0: stop = text.len
  let here = text[start ..< stop]
  if here.strip.len > 0 or col - 1 > here.len: return false
  var lineEnd = start - 1        # the '\n' that ends the line above
  while lineEnd > 0:
    let lineStart = text.rfind('\n', last = lineEnd - 1) + 1
    let above = text[lineStart ..< lineEnd].strip
    if above.len > 0: return above[^1] notin {',', '(', '[', '{'}
    lineEnd = lineStart - 1
  true

proc samePath(a, b: string): bool =
  when defined(windows) or defined(macosx): cmpIgnoreCase(a, b) == 0
  else: a == b

proc chooseProject*(current, file, root: string): string =
  ## The project for a question about `file` while `current` runs ("" when
  ## nothing runs). All paths absolute and normalized.
  if current.len == 0: return file
  if samePath(current, file): return current
  if file.isInside(current.parentDir) or not file.isInside(root): return current
  file

proc displayName*(file, libPath: string): string =
  ## A short name for a file outside the workspace: `lib/pure/strutils.nim`
  ## for the stdlib, `neel-2.2.0/neel.nim` for a nimble package, else the
  ## path itself.
  let f = file.replace('\\', '/')
  if libPath.len > 0:
    let lib = libPath.replace('\\', '/').strip(leading = false, chars = {'/'})
    if f.len > lib.len and samePath(f[0 ..< lib.len], lib) and f[lib.len] == '/':
      return "lib" & f[lib.len .. ^1]
  for marker in ["/pkgs2/", "/pkgs/"]:
    let i = f.rfind(marker)
    if i >= 0:
      let rest = f[i + marker.len .. ^1]
      let slash = rest.find('/')
      if slash > 0:
        var pkg = rest[0 ..< slash]
        let dash = pkg.rfind('-')
        if dash > 0 and pkg.len - dash - 1 == 40 and
            pkg[dash + 1 .. ^1].allCharsInSet(HexDigits):
          pkg = pkg[0 ..< dash]   # pkgs2 adds the checksum
        return pkg & rest[slash .. ^1]
  file

# --- toolchain ---------------------------------------------------------------------

var
  toolLock: Lock
  toolKnown: bool          ## guarded by toolLock
  toolExe, toolLib: string ## guarded by toolLock

initLock(toolLock)

proc toolchain(): tuple[exe, lib: string] {.gcsafe.} =
  ## The real nimsuggest and the stdlib folder, from `nim dump` (once).
  {.cast(gcsafe).}:
    withLock toolLock:
      if not toolKnown:
        toolKnown = true
        let nim = findExe("nim")
        if nim.len > 0:
          try:
            let (output, code) = execCmdEx(quoteShell(nim) &
              " dump --dump.format:json --hints:off --colors:off .", options = {poUsePath})
            let start = output.find('{')
            if code == 0 and start >= 0:
              let j = parseJson(output[start .. ^1])
              toolLib = j{"libpath"}.getStr
              let exe = j{"prefixdir"}.getStr / "bin" / addFileExt("nimsuggest", ExeExt)
              if j{"prefixdir"}.getStr.len > 0 and fileExists(exe): toolExe = exe
          except CatchableError, OSError:
            discard
        if toolExe.len == 0: toolExe = findExe("nimsuggest")
      result = (toolExe, toolLib)

# --- memory ------------------------------------------------------------------------

when defined(windows):
  type ProcessMemoryCounters = object
    cb, pageFaultCount: int32
    peakWorkingSetSize, workingSetSize, quotaPeakPagedPoolUsage, quotaPagedPoolUsage,
      quotaPeakNonPagedPoolUsage, quotaNonPagedPoolUsage, pagefileUsage,
      peakPagefileUsage: uint
  proc getProcessMemoryInfo(h: Handle; c: ptr ProcessMemoryCounters; cb: int32): WINBOOL
    {.stdcall, dynlib: "kernel32", importc: "K32GetProcessMemoryInfo".}
elif defined(macosx):
  type RusageInfoV0 = object
    uuid: array[16, uint8]
    userTime, systemTime, pkgIdleWkups, interruptWkups, pageins, wiredSize,
      residentSize, physFootprint, procStartAbstime, procExitAbstime: uint64
  proc procPidRusage(pid: cint; flavor: cint; buf: ptr RusageInfoV0): cint
    {.importc: "proc_pid_rusage", cdecl.}

proc residentBytes*(p: Process): int64 =
  ## The process's resident memory (working set on Windows); -1 if unknown.
  when defined(windows):
    var c: ProcessMemoryCounters
    c.cb = int32(sizeof(c))
    let h = openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, DWORD(p.processID))
    if h == 0: return -1
    defer: discard closeHandle(h)
    if getProcessMemoryInfo(h, addr c, c.cb) == 0: return -1
    int64(c.workingSetSize)
  elif defined(macosx):
    var info: RusageInfoV0
    if procPidRusage(cint(p.processID), 0, addr info) != 0: return -1
    int64(info.residentSize)
  else:
    try:
      let f = readFile("/proc/" & $p.processID & "/statm").splitWhitespace
      int64(parseInt(f[1])) * int64(sysconf(SC_PAGESIZE))
    except CatchableError, OSError:
      -1

# --- owner thread ------------------------------------------------------------------

type
  Request = object
    command, project, file, dirty: string
    line, col: int
    opts: SuggestOptions
    reply: ptr Channel[SuggestResult]

  Owner = object
    requests: Channel[Request]
    thread: Thread[ptr Owner]
    done: Atomic[bool]   ## set under ownerLock once the thread reads no more requests
    pid: Atomic[int]     ## of the running nimsuggest, 0 when none (for tests)

var
  ownerLock: Lock
  owner: ptr Owner       ## guarded by ownerLock
  stopping: Atomic[bool]
  pointLock: Lock
  pointed: HashSet[string]  ## guarded by pointLock: external files answers named
  dirtyCount: Atomic[int]

initLock(ownerLock)
initLock(pointLock)

proc isStopping(): bool =
  {.cast(gcsafe).}: stopping.load

proc readAnswer(p: Process; timeoutMs: int; lines: var seq[string]): string =
  ## Reads until the empty line that ends an answer: "" when it came,
  ## else "timeout", "stopped" or "exited".
  var buf = ""
  let deadline = epochTime() + timeoutMs / 1000
  while true:
    let (data, eof) = readAvailable(p, PollMs)
    buf.add data
    var nl = buf.find('\n')
    while nl >= 0:
      let line = stripPrompt(buf[0 ..< nl])
      buf = buf[nl + 1 .. ^1]
      if line.len == 0: return ""
      lines.add line
      nl = buf.find('\n')
    if eof: return "exited"
    if isStopping(): return "stopped"
    if epochTime() > deadline: return "timeout"

proc stopProcess(p: var Process) =
  if p == nil: return
  try:
    if p.running:
      try:
        p.inputStream.write("quit\n")
        p.inputStream.flush()
      except CatchableError, OSError: discard
      if p.waitForExit(500) == -1 or p.running:
        p.kill()
        discard p.waitForExit()
  except CatchableError, OSError:
    discard
  p.close()
  p = nil

proc reply(r: Request; res: SuggestResult) =
  r.reply[].send(res)

proc drain(p: Process) =
  ## Drops output left from an earlier answer (a stray empty line would
  ## otherwise shift every later answer by one).
  while true:
    let (data, eof) = readAvailable(p, 0)
    if data.len == 0 or eof: break

proc ownerLoop(o: ptr Owner) {.thread.} =
  var p: Process = nil
  var project = ""
  var answered = false
  var lastUsed = epochTime()
  var idleMs = SuggestOptions().idleMs
  while true:
    var (ok, req) = o.requests.tryRecv()
    if not ok:
      let idle = p == nil or (epochTime() - lastUsed) * 1000 > float(idleMs)
      if idle or isStopping():
        stopProcess(p)
        o.pid.store(0)
        var last = false
        {.cast(gcsafe).}:
          withLock ownerLock:
            if o.requests.peek == 0:
              o.done.store(true)
              last = true
        if last: return
        continue
      sleep(PollMs)
      continue
    if isStopping():
      reply(req, SuggestResult(status: "stopped"))
      continue
    idleMs = req.opts.idleMs
    lastUsed = epochTime()
    # Exactly one reply: the asker frees the channel once it has one.
    var replied = false
    template answer(res: SuggestResult) =
      if not replied:
        replied = true
        reply(req, res)
    try:
      if p != nil and not p.running:
        stopProcess(p)
      if p != nil and not samePath(project, req.project):
        stopProcess(p)
      if p == nil:
        let exe = if req.opts.nimsuggestPath.len > 0: req.opts.nimsuggestPath
                  else: toolchain().exe
        if exe.len == 0:
          answer(SuggestResult(status: "error", message: "nimsuggest not found on PATH"))
          continue
        p = startProcess(exe, workingDir = req.project.parentDir,
                         args = ["--stdin", req.project], options = {poStdErrToStdOut})
        project = req.project
        answered = false
        o.pid.store(p.processID)
      if answered: drain(p)
      p.inputStream.write(commandLine(req.command, req.file, req.dirty, req.line, req.col) & "\n")
      p.inputStream.flush()
      var lines: seq[string]
      let waited = if answered: req.opts.answerMs else: req.opts.startMs
      let outcome = readAnswer(p, waited, lines)
      case outcome
      of "":
        answered = true
        answer(SuggestResult(status: "done", suggestions: parseAnswer(lines)))
        let rss = residentBytes(p)
        if req.opts.maxMemory > 0 and rss > req.opts.maxMemory:
          stopProcess(p)
          o.pid.store(0)
      of "stopped":
        answer(SuggestResult(status: "stopped"))
      of "timeout":
        stopProcess(p)
        o.pid.store(0)
        answer(SuggestResult(status: "timeout",
          message: "nimsuggest gave no answer within " & $(waited div 1000) & " s"))
      else:
        let tail = lines[max(0, lines.len - 10) .. ^1].join("\n")
        stopProcess(p)
        o.pid.store(0)
        answer(SuggestResult(status: "error",
          message: ExitedMsg & (if tail.len > 0: ":\n" & tail else: "")))
      lastUsed = epochTime()
    except CatchableError, OSError:
      let e = getCurrentException()
      stopProcess(p)
      o.pid.store(0)
      answer(SuggestResult(status: "error", message: "nimsuggest failed: " & e.msg))

proc send(req: Request) {.gcsafe.} =
  ## Hands `req` to the owner thread, starting one when none runs.
  {.cast(gcsafe).}:
    var old: ptr Owner = nil
    withLock ownerLock:
      if stopping.load:
        reply(req, SuggestResult(status: "stopped"))
        return
      if owner != nil and owner.done.load:
        old = owner
        owner = nil
      if owner == nil:
        owner = createShared(Owner)
        owner.requests.open()
        createThread(owner.thread, ownerLoop, owner)
      owner.requests.send(req)
    if old != nil:
      joinThread(old.thread)
      old.requests.close()
      freeShared(old)

proc dirtyDir*(): string =
  ## Where unsaved text goes for nimsuggest; removed by `stopSuggest`.
  getTempDir() / "nimium-" & $getCurrentProcessId()

proc ask(command, file, project, root: string; line, col: int; text: string;
         dirty: bool; opts: SuggestOptions): SuggestResult {.gcsafe.} =
  if isStopping(): return SuggestResult(status: "stopped")
  var (text, dirty, col) = (text, dirty, col)
  if command == "sug":
    if not dirty:
      try: text = readFile(file)
      except CatchableError, IOError: text = ""
    if blankStatementAt(text, line, col):
      var at = 0
      for i in 1 ..< line: at = text.find('\n', at) + 1
      text.insert(Placeholder, at + col - 1)
      (dirty, col) = (true, col + Placeholder.len)
  var dirtyFile = ""
  if dirty:
    let n = block:
      {.cast(gcsafe).}: dirtyCount.fetchAdd(1)
    dirtyFile = dirtyDir() / $n & "_" & file.extractFilename
    try:
      createDir(dirtyDir())
      writeFile(dirtyFile, text)
    except CatchableError, OSError:
      return SuggestResult(status: "error", message: "could not write unsaved text: " &
                           getCurrentExceptionMsg())
  defer:
    if dirtyFile.len > 0: discard tryRemoveFile(dirtyFile)
  var reply = createShared(Channel[SuggestResult])
  reply[].open()
  defer:
    reply[].close()
    freeShared(reply)
  send(Request(command: command, project: project, file: file, dirty: dirtyFile,
               line: line, col: col, opts: opts, reply: reply))
  result = reply[].recv()
  # Remember external files the answer points to, and place the others.
  let (_, lib) = toolchain()
  let absRoot = normalizedPath(absolutePath(root))
  let realRoot = try: realPath(absRoot) except OSError: absRoot
  for s in result.suggestions.mitems:
    let f = normalizedPath(s.file)
    for r in [realRoot, absRoot]:
      if f.isAbsolute and f.isInside(r) and f.len > r.len:
        s.path = f[r.len .. ^1].replace('\\', '/').strip(trailing = false, chars = {'/'})
        break
    if s.path.len == 0 and s.file.len > 0:
      s.display = displayName(s.file, lib)
      if command == "def":
        {.cast(gcsafe).}:
          withLock pointLock: pointed.incl s.file

var lastProject: string  ## guarded by ownerLock: the project last asked for

proc askAt(command, file, root: string; line, col: int; text: string; dirty: bool;
           opts: SuggestOptions): SuggestResult {.gcsafe.} =
  var project: string
  {.cast(gcsafe).}:
    withLock ownerLock:
      let running = owner != nil and not owner.done.load and owner.pid.load != 0
      # `file` has its links resolved (`resolveInside`), so the root must too.
      let absRoot = normalizedPath(absolutePath(root))
      let realRoot = try: realPath(absRoot) except OSError: absRoot
      project = chooseProject(if running: lastProject else: "", file, realRoot)
      lastProject = project
  result = ask(command, file, project, root, line, col, text, dirty, opts)
  # The process crashed on a file outside its project ("Crashes" above):
  # once more with the file as the project.
  if result.status == "error" and result.message.startsWith(ExitedMsg) and
      not samePath(project, file):
    {.cast(gcsafe).}:
      withLock ownerLock: lastProject = file
    result = ask(command, file, file, root, line, col, text, dirty, opts)

proc askIn*(root, rel, command: string; line, col: int; text = ""; dirty = false;
            opts = SuggestOptions()): SuggestResult {.gcsafe.} =
  ## Asks nimsuggest `command` ("def", "sug", ...) at a 1-based line and
  ## byte column of the workspace file `rel`. With `dirty`, `text` is used
  ## instead of the file on disk. Raises `PathError` for paths outside the
  ## workspace. Blocks until the answer (see `SuggestOptions` for limits).
  let path = resolveInside(root, rel)
  if not fileExists(path):
    return SuggestResult(status: "error", message: "no such file: " & rel)
  askAt(command, path, root, line, col, text, dirty, opts)

proc isPointedTo*(file: string): bool {.gcsafe.} =
  ## Whether an answer in this run named `file` (outside the workspace).
  {.cast(gcsafe).}:
    withLock pointLock: result = file in pointed

proc askExternal*(root, file, command: string; line, col: int; text = ""; dirty = false;
                  opts = SuggestOptions()): SuggestResult {.gcsafe.} =
  ## `askIn` for a file outside the workspace that an answer pointed to.
  if not isPointedTo(file):
    raise newException(PathError, "not a file nimsuggest pointed to: " & file)
  askAt(command, file, root, line, col, text, dirty, opts)

proc suggestPid*(): int {.gcsafe.} =
  ## The running nimsuggest's process id, 0 when none (for tests).
  {.cast(gcsafe).}:
    withLock ownerLock:
      if owner != nil and not owner.done.load: result = owner.pid.load

proc stopSuggest*() {.gcsafe.} =
  ## Stops nimsuggest and waits for it; for shutdown. Later questions
  ## return "stopped".
  {.cast(gcsafe).}:
    stopping.store(true)
    var o: ptr Owner = nil
    withLock ownerLock:
      o = owner
      owner = nil
    if o != nil:
      joinThread(o.thread)
      o.requests.close()
      freeShared(o)
  try: removeDir(dirtyDir())
  except CatchableError, OSError: discard

proc resetSuggest*() {.gcsafe.} =
  ## Stops nimsuggest and allows new questions again (for tests).
  stopSuggest()
  {.cast(gcsafe).}: stopping.store(false)
