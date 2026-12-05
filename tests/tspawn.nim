## Tests for nimium/spawn: processes started from many threads at once get
## only their own pipes and start in their own folder. With plain
## `startProcess`, a child could hold another's stdin open (neither ends)
## or start in another thread's folder (macOS and Linux). The child is
## tests/fakeecho.nim, compiled here, so this runs on every OS.
##
##   nim r tests/tspawn.nim

import std/[os, osproc, streams, strutils, times, locks, unittest]
when not defined(windows):
  import std/posix
import ../src/nimium/spawn

const
  Threads = 8
  Rounds = 10

let base = getTempDir() / "nimium-tspawn-" & $getCurrentProcessId()
createDir(base)
let fakeExe = base / addFileExt("fakeecho", ExeExt)
block:
  let (output, code) = execCmdEx("nim c --hints:off --verbosity:0 --nimcache:" &
    quoteShell(base / "nimcache") & " -o:" & quoteShell(fakeExe) & " " &
    quoteShell(currentSourcePath.parentDir / "fakeecho.nim"))
  doAssert code == 0, output

proc samePath(a, b: string): bool =
  when defined(windows): cmpIgnoreCase(a, b) == 0
  else: a == b

proc runOne(dir, text: string): string =
  ## Starts the fake in `dir`, sends `text`, closes its stdin; "" if it
  ## ended within 10 s and answered with `dir` and `text`, else what went wrong.
  let p = startChild(fakeExe, workingDir = dir, options = {})
  p.inputStream.write(text)
  p.inputStream.close()
  let deadline = epochTime() + 10
  while p.peekExitCode() == -1 and epochTime() < deadline: sleep(5)
  if p.peekExitCode() == -1:
    p.kill()
    discard p.waitForExit()
    p.close()
    return text & ": still waiting for the end of its stdin after 10 s"
  let lines = p.outputStream.readAll().splitLines()
  p.close()
  if lines.len < 2 or lines[1] != text:
    return text & ": read " & $lines
  if not samePath(lines[0], expandFilename(dir)):
    return text & ": started in " & lines[0] & ", not " & dir

var
  failLock: Lock
  failures: seq[string]
initLock(failLock)

proc worker(n: int) {.thread.} =
  {.cast(gcsafe).}:   # base, fakeExe, failures: set before the threads start
    let dir = base / ("w" & $n)
    for round in 1 .. Rounds:
      let why = runOne(dir, "t" & $n & "r" & $round)
      if why.len > 0:
        withLock failLock: failures.add why

suite "spawn":
  test "one child, its folder and its pipes":
    createDir(base / "one")
    check runOne(base / "one", "hello") == ""

  when not defined(windows):
    test "the ends we keep are close-on-exec":
      let p = startChild(fakeExe, options = {})
      for fd in [p.inputHandle, p.outputHandle, p.errorHandle]:
        check (fcntl(fd, F_GETFD) and FD_CLOEXEC) != 0
      p.inputStream.close()
      discard p.waitForExit()
      p.close()

  test "children started from many threads at once: own pipes, own folder":
    for n in 0 ..< Threads: createDir(base / ("w" & $n))
    var ts: array[Threads, Thread[int]]
    for n in 0 ..< Threads: createThread(ts[n], worker, n)
    joinThreads(ts)
    check failures.len == 0
    for f in failures[0 ..< min(failures.len, 5)]: echo "    ", f

removeDir(base)
