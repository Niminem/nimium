## nimium/nimcheck.nim - `nim check` on one file, and a parser for the
## compiler's messages.
##
## Parser. `parseMessages` turns compiler output into `Message`s. It knows
## the shapes nim 2.2 prints:
##
##   /abs/a.nim(12, 5) Error: type mismatch          <- a message
##   Expression: bar(3)                               <- continuation lines,
##                                                       blank ones included
##   /abs/a.nim(6, 2) template/generic instantiation of `g` from here
##                                                    <- trace, collected and
##                                                       attached to the next message
##   Error: execution of an external program failed   <- message, no location
##   Hint: used config file '...' [Conf]              <- single line, no continuation
##   ........  /  CC: stdlib_system.nim               <- progress, skipped
##
## Lines are 1-based and columns are 1-based byte offsets (a column after
## "é" counts two). Paths are whatever nim printed; run it with
## `--listFullPaths:on` to get absolute ones. The parser is pure and reads
## output with hints on too.
##
## Placing. `placeMessages` decides where each message shows in the
## workspace (the user's choices, 2026-11-26):
## - hints are dropped;
## - errors are shown in the workspace file they are in, even when that is
##   an imported file and not the checked one;
## - warnings only when they are in the checked file;
## - a message outside the workspace (stdlib, nimble packages) is pinned to
##   the innermost "instantiation from here" line inside the workspace, with
##   its real location prefixed to the text; with no such line, an error goes
##   to line 1 of the checked file and a warning is dropped.
##
## Running. `checkIn` runs `nim check --hints:off` on the file, in the file's
## folder; files over `MaxCheckedSize` are skipped. Each file has at most one check: starting one marks any older
## check of the same file as superseded, and the older one kills its
## process and returns "cancelled". The child is polled (`pipes`), so a
## check also gives up after `CheckTimeoutMs` and on `stopChecks`. `nim` is
## the real compiler, not choosenim's shim on PATH: killing the shim would
## leave the real one running (`toolchain.nim`). The procs take the
## workspace root and are safe on Neel's worker threads.
##
## Stamps. A `FileStamp` (modified time in ns, size) tells that a file
## changed. Two uses, both decided 2026-12-04 (docs/code-intelligence.md):
## - Changes through Bash. Only Edit/Write/... report the files they change,
##   so `nimium.nim` takes `nimStampsIn` (every `.nim` file quick open would
##   list) when a chat's turn starts and again when it ends;
##   `changedNimFiles` gives what the turn changed or deleted, by any means.
## - Kept across restarts. The page's problems are written to
##   `.nimium/problems.json` with the stamp of every file they involve,
##   taken when the check ran. `keptProblems` brings back on start only the
##   problems whose file and checked file still have that stamp: nothing
##   runs, and nothing changed while Nimium was stopped shows. A problem
##   can still be stale through an import that changed, the same as during
##   a run (saving a.nim doesn't check b.nim that imports it).

import std/[os, osproc, strutils, parseutils, sequtils, locks, tables, times, atomics,
            json, algorithm]
import files, pipes, spawn, toolchain

const
  CheckTimeoutMs* = 60_000
  MaxCheckedSize* = 5 * 1024 * 1024
    ## Bigger files are not checked ("skipped"): generated code or data, where
    ## a check could take long (decided 2026-11-30).
  PollMs = 50

type
  Location* = object
    file*: string      ## as nim printed it
    line*, col*: int   ## 1-based; `col` counts bytes

  Message* = object
    severity*: string      ## "error", "warning" or "hint"
    file*: string          ## "" when the message has no location
    line*, col*: int
    text*: string          ## first line and continuation lines, `\n`-joined
    trace*: seq[Location]  ## instantiation lines before it, outermost first

  Problem* = object
    ## A message placed in the workspace, for the page.
    severity*: string  ## "error" or "warning"
    path*: string      ## relative to the workspace, `/`-separated
    line*, col*: int   ## 1-based; `col` counts bytes
    message*: string

  CheckResult* = object
    status*: string    ## "done", "cancelled" (a newer check of the file
                       ## started), "skipped" (over `MaxCheckedSize`),
                       ## "timeout" or "error" (see `message`)
    exitCode*: int
    problems*: seq[Problem]
    message*: string

# --- parser ------------------------------------------------------------------------

proc parseLocation(line: string; loc: var Location; rest: var string): bool =
  ## `path(12, 5) rest`. Tries every `(`, so paths that contain parentheses
  ## (`C:\Program Files (x86)\...`) still work.
  var start = 0
  while true:
    let i = line.find('(', start)
    if i < 0: return false
    start = i + 1
    if i == 0: continue
    var ln, col: int
    var j = i + 1
    let a = parseInt(line, ln, j)
    if a == 0: continue
    j += a
    if not line.continuesWith(", ", j): continue
    j += 2
    let b = parseInt(line, col, j)
    if b == 0: continue
    j += b
    if not line.continuesWith(") ", j): continue
    loc = Location(file: line[0 ..< i], line: ln, col: col)
    rest = line[j + 2 .. ^1]
    return true

proc severityOf(rest: string; text: var string): string =
  ## "error" / "warning" / "hint" when `rest` starts a message, else "".
  for (prefix, sev) in [("Error: ", "error"), ("Warning: ", "warning"), ("Hint: ", "hint")]:
    if rest.startsWith(prefix):
      text = rest[prefix.len .. ^1]
      return sev
  ""

proc isProgress(line: string): bool =
  line.startsWith("CC: ") or (line.len > 0 and line.allCharsInSet({'.'}))

proc parseMessages*(output: string): seq[Message] =
  var trace: seq[Location]
  var open = false   # the last message may take continuation lines
  proc finish(msgs: var seq[Message]) =
    if msgs.len > 0: msgs[^1].text = msgs[^1].text.strip(leading = false)
  for raw in output.splitLines:
    let line = raw.strip(leading = false, chars = {'\r', ' '})
    var loc: Location
    var rest, text: string
    if parseLocation(line, loc, rest):
      let sev = severityOf(rest, text)
      if sev.len > 0:
        finish(result)
        result.add Message(severity: sev, file: loc.file, line: loc.line, col: loc.col,
                           text: text, trace: move trace)
        trace = @[]
        open = sev != "hint"
        continue
      if rest.startsWith("template/generic instantiation"):
        finish(result)
        trace.add loc
        open = false
        continue
    let sev = severityOf(line, text)
    if sev.len > 0:
      finish(result)
      result.add Message(severity: sev, text: text, trace: move trace)
      trace = @[]
      open = sev != "hint"
    elif isProgress(line):
      finish(result)
      open = false
    elif open:
      result[^1].text.add "\n" & line
  finish(result)

# --- placing -----------------------------------------------------------------------

proc placeMessages*(msgs: seq[Message]; root, checked: string): seq[Problem] =
  ## Problems for the page (see the header for the rules). `checked` is the
  ## checked file, relative to `root`.
  let absRoot = normalizedPath(absolutePath(root))
  let realRoot = try: realPath(absRoot) except OSError: absRoot
  let checkedRel = checked.replace('\\', '/')
  proc rel(file: string): string =
    ## Workspace-relative path of `file`, or "" if it is outside.
    if file.len == 0 or not file.isAbsolute: return ""
    let f = normalizedPath(file)
    for r in [realRoot, absRoot]:
      if f.isInside(r) and f.len > r.len:
        return f[r.len .. ^1].replace('\\', '/').strip(leading = true, trailing = false, chars = {'/'})
    ""
  proc samePath(a, b: string): bool =
    when defined(windows) or defined(macosx): cmpIgnoreCase(a, b) == 0
    else: a == b
  for m in msgs:
    if m.severity notin ["error", "warning"]: continue
    var p = Problem(severity: m.severity, path: rel(m.file), line: m.line, col: m.col,
                    message: m.text)
    if p.path.len == 0:
      var pinned = false
      for i in countdown(m.trace.high, 0):
        let r = rel(m.trace[i].file)
        if r.len > 0:
          let where = if m.file.len > 0: "In " & m.file.extractFilename & "(" & $m.line & ", " &
                                        $m.col & "): " else: ""
          p = Problem(severity: m.severity, path: r, line: m.trace[i].line,
                      col: m.trace[i].col, message: where & m.text)
          pinned = true
          break
      if not pinned:
        if m.severity != "error": continue
        let where = if m.file.len > 0: m.file & "(" & $m.line & ", " & $m.col & "): " else: ""
        p = Problem(severity: "error", path: checkedRel, line: 1, col: 1, message: where & m.text)
    if p.severity == "warning" and not samePath(p.path, checkedRel): continue
    result.add p

# --- running -----------------------------------------------------------------------

var
  genLock: Lock
  generations: Table[string, int]  ## guarded by genLock: the newest check of each file
  lastGen: int                     ## guarded by genLock
  stopping: Atomic[bool]

initLock(genLock)

proc isCurrent(path: string; gen: int): bool =
  {.cast(gcsafe).}:
    withLock genLock:
      result = generations.getOrDefault(path) == gen

proc stopChecks*() {.gcsafe.} =
  ## Kills every running check (they return "cancelled"); for shutdown.
  {.cast(gcsafe).}: stopping.store(true)

proc checkIn*(root, rel: string; nimPath = ""; timeoutMs = CheckTimeoutMs): CheckResult {.gcsafe.} =
  ## `nim check` on the workspace file `rel` (a `.nim` file). Raises
  ## `PathError` for paths outside the workspace.
  let path = resolveInside(root, rel)
  if not path.toLowerAscii.endsWith(".nim"):
    return CheckResult(status: "error", message: "only .nim files are checked: " & rel)
  if not fileExists(path):
    return CheckResult(status: "error", message: "no such file: " & rel)
  if getFileSize(path) > MaxCheckedSize:
    return CheckResult(status: "skipped", message: rel & " is over " &
      $(MaxCheckedSize div (1024 * 1024)) & " MB; nim check skips files that big")
  let exe = if nimPath.len > 0: nimPath else: toolExe("nim")
  if exe.len == 0:
    return CheckResult(status: "error", message: "nim not found on PATH")
  var gen: int
  {.cast(gcsafe).}:
    withLock genLock:
      inc lastGen
      gen = lastGen
      generations[path] = gen
  defer:
    {.cast(gcsafe).}:
      withLock genLock:
        if generations.getOrDefault(path) == gen: generations.del(path)
  var p: Process
  try:
    p = startChild(exe, workingDir = path.parentDir,
                     args = ["check", "--hints:off", "--colors:off", "--listFullPaths:on", path],
                     options = {poStdErrToStdOut})
  except OSError as e:
    return CheckResult(status: "error", message: "could not start nim: " & e.msg)
  defer: p.close()
  var output = ""
  let deadline = epochTime() + timeoutMs / 1000
  while true:
    let (data, eof) = readAvailable(p, PollMs)
    output.add data
    if eof: break
    let stop = block:
      {.cast(gcsafe).}: stopping.load
    if stop or not isCurrent(path, gen):
      p.kill()
      discard p.waitForExit()
      return CheckResult(status: "cancelled")
    if epochTime() > deadline:
      p.kill()
      discard p.waitForExit()
      return CheckResult(status: "timeout",
                         message: "nim check took longer than " & $(timeoutMs div 1000) & " s")
  let code = p.waitForExit()
  let checked = relOf(root, rel)
  result = CheckResult(status: "done", exitCode: code,
                       problems: placeMessages(parseMessages(output), root, checked))
  if code != 0 and not result.problems.anyIt(it.severity == "error"):
    # Failed without a message we understand: show the end of the output.
    let tail = output.strip.splitLines
    result.problems.add Problem(severity: "error", path: checked, line: 1, col: 1,
      message: "nim check failed (exit code " & $code & ")" &
               (if tail.len > 0 and tail[^1].len > 0: ":\n" & tail[max(0, tail.len - 10) .. ^1].join("\n") else: ""))

# --- stamps (see the header) -------------------------------------------------------

type
  FileStamp* = object
    ## What a file looked like on disk: enough to tell that it changed.
    mtime*: int64   ## modified time in ns since the epoch; -1 when missing
    size*: int64

  NimStamps* = Table[string, FileStamp]
    ## Workspace-relative `/`-separated path -> its stamp.

  NimChanges* = object
    changed*: seq[string]   ## added or modified, sorted
    deleted*: seq[string]   ## sorted

const Missing* = FileStamp(mtime: -1, size: -1)

proc stampAt(path: string): FileStamp =
  try:
    if not fileExists(path): return Missing
    let info = getFileInfo(path)
    let t = info.lastWriteTime
    FileStamp(mtime: t.toUnix * 1_000_000_000 + t.nanosecond, size: info.size)
  except CatchableError:
    Missing

proc fileStampIn*(root, rel: string): FileStamp =
  ## The stamp of a workspace file; `Missing` when it is gone or the path is
  ## refused. Never raises.
  try: stampAt(resolveInside(root, rel))
  except CatchableError: Missing

proc nimStampsIn*(root: string): NimStamps =
  ## Every `.nim` file quick open would list (`listFilesIn`: no dot-folders,
  ## nimcache or what git ignores, the same cap), with its stamp. Never
  ## raises: an unreadable workspace gives none.
  try:
    let top = resolveInside(root, "")
    for rel in listFilesIn(root).paths:
      if rel.toLowerAscii.endsWith(".nim"):
        let s = stampAt(top / rel)
        if s.mtime >= 0: result[rel] = s
  except CatchableError:
    discard

proc changedNimFiles*(before, after: NimStamps): NimChanges =
  ## What changed between two `nimStampsIn`.
  for rel, s in after:
    if before.getOrDefault(rel, Missing) != s: result.changed.add rel
  for rel in before.keys:
    if rel notin after: result.deleted.add rel
  result.changed.sort
  result.deleted.sort

proc toJson*(s: FileStamp): JsonNode = %[%s.mtime, %s.size]

proc toStamp*(n: JsonNode): FileStamp =
  ## The other way round; `Missing` for anything else.
  if n == nil or n.kind != JArray or n.len != 2 or n[0].kind != JInt or n[1].kind != JInt:
    return Missing
  FileStamp(mtime: n[0].getBiggestInt, size: n[1].getBiggestInt)

proc keptProblems*(root: string; saved: JsonNode): JsonNode =
  ## What `.nimium/problems.json` held (`{"checked", "problems", "stamps"}`)
  ## minus the problems that may no longer hold: those whose file or
  ## checked file (`path`, `source`) has no stamp, or a different one now.
  ## Same shape; `checked` only when a problem is left, `stamps` only for
  ## the files still involved.
  var stamps = newJObject()
  var kept = newJArray()
  let savedStamps = if saved != nil and saved.kind == JObject: saved{"stamps"} else: nil
  var seen: Table[string, bool]   # path -> unchanged since it was stamped
  proc unchanged(rel: string): bool =
    if rel in seen: return seen[rel]
    let was = if savedStamps != nil and savedStamps.kind == JObject: savedStamps{rel}.toStamp
              else: Missing
    result = was.mtime >= 0 and fileStampIn(root, rel) == was
    seen[rel] = result
    if result: stamps[rel] = was.toJson
  let problems = if saved != nil and saved.kind == JObject: saved{"problems"} else: nil
  if problems != nil and problems.kind == JArray:
    for p in problems:
      if p.kind != JObject: continue
      let path = p{"path"}.getStr
      let source = p{"source"}.getStr
      if path.len == 0 or source.len == 0: continue
      if unchanged(path) and unchanged(source): kept.add p
  %*{"checked": kept.len > 0, "problems": kept, "stamps": stamps}
