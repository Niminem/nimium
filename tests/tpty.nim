## tests/tpty.nim - checks the PTY backend of the OS it runs on
## (src/nimium/pty.nim; spikes/terminal/FINDINGS.md has what passed where).
##
##   nim r tests/tpty.nim        (also run by `nimble test`)
##
## Each check starts the default shell (pty.nim's `defaultShell`) in a
## scratch folder, types into it as a user would and looks for the output.
## Typed commands are written so that their echo never contains the text
## looked for (`'ni'+'mium'` on Windows, `ni''mium` in sh). Output is
## matched with escape sequences, line breaks and spaces removed, since
## ConPTY moves the cursor instead of writing spaces and wraps long lines.
## Prints PASS / FAIL per check and a few measurements; exits 1 on a FAIL.
##
## `--hold` is the helper for the "Nimium dies" check: it starts a shell
## with a program left running in it, prints that program's pid and waits
## to be killed.

import std/[os, osproc, strutils, strtabs, locks, monotimes, times, streams]
import ../src/nimium/pty
when defined(windows):
  import std/winlean
else:
  import std/posix

type
  Term = object
    pty: Pty
    lock: Lock
    raw: string
    ended: bool
    exitCode: int
    thread: Thread[ptr Term]

proc readLoop(t: ptr Term) {.thread.} =
  while true:
    let s = t.pty.read()
    withLock t.lock:
      if s.len == 0:
        t.ended = true
        break
      t.raw.add s

proc openTerm(dir: string; cols = 200; rows = 30): ptr Term =
  result = createShared(Term)
  initLock(result.lock)
  let env = newStringTable(modeCaseSensitive)
  for k, v in envPairs(): env[k] = v
  when not defined(windows):
    env["TERM"] = "xterm-256color"
  result.pty = startPty(defaultShell(), cwd = dir, cols = cols, rows = rows, env = env)
  createThread(result.thread, readLoop, result)

proc finish(t: ptr Term): int =
  ## Waits for the reader to see the end, then closes.
  joinThread(t.thread)
  result = t.pty.close()
  deinitLock(t.lock)
  freeShared(t)

proc rawLen(t: ptr Term): int =
  withLock t.lock: result = t.raw.len

proc rawSince(t: ptr Term; mark: int): string =
  withLock t.lock: result = t.raw[min(mark, t.raw.len) .. ^1]

proc isEnded(t: ptr Term): bool =
  withLock t.lock: result = t.ended

proc plain(s: string): string =
  ## Without escape sequences, CR, LF and spaces.
  var i = 0
  while i < s.len:
    let c = s[i]
    if c == '\e':
      inc i
      if i < s.len and s[i] == '[':
        inc i
        while i < s.len and s[i] notin {'@'..'~'}: inc i
        inc i
      elif i < s.len and s[i] == ']':
        while i < s.len and s[i] != '\a' and not (s[i] == '\e' and i + 1 < s.len and s[i+1] == '\\'):
          inc i
        if i < s.len and s[i] == '\e': inc i
        inc i
      else:
        inc i
    elif c in {'\r', '\n', ' '}:
      inc i
    else:
      result.add c
      inc i

proc expect(t: ptr Term; mark: int; needle: string; timeoutMs = 10_000): bool =
  let until = getMonoTime() + initDuration(milliseconds = timeoutMs)
  let n = needle.replace(" ", "")
  while getMonoTime() < until:
    if n in plain(t.rawSince(mark)): return true
    sleep(20)
  false

proc run(t: ptr Term; winCmd, shCmd: string): int =
  ## Types a command and Enter; returns the mark to look for its output from.
  result = t.rawLen
  t.pty.write((when defined(windows): winCmd else: shCmd) & "\r")

var failed = 0
proc check(name: string; ok: bool; detail = "") =
  echo (if ok: "PASS  " else: "FAIL  "), name, (if detail.len > 0: "  (" & detail & ")" else: "")
  if not ok: inc failed

proc alive(pid: int): bool =
  when defined(windows):
    let h = openProcess(SYNCHRONIZE, 0, int32(pid))
    if h == 0: return false
    result = waitForSingleObject(h, 0) == WAIT_TIMEOUT
    discard closeHandle(h)
  else:
    result = kill(Pid(pid), 0) == 0

proc goneWithin(pid, ms: int): bool =
  let until = getMonoTime() + initDuration(milliseconds = ms)
  while getMonoTime() < until:
    if not alive(pid): return true
    sleep(50)
  not alive(pid)

proc pidAfter(t: ptr Term; mark: int; tag: string; timeoutMs = 10_000): int =
  ## The number printed right after `tag`, 0 if none came.
  let until = getMonoTime() + initDuration(milliseconds = timeoutMs)
  while getMonoTime() < until:
    let p = plain(t.rawSince(mark))
    var i = p.find(tag)
    while i >= 0:
      var j = i + tag.len
      var digits = ""
      while j < p.len and p[j] in Digits:
        digits.add p[j]
        inc j
      if digits.len > 0: return parseInt(digits)
      i = p.find(tag, i + 1)
    sleep(20)
  0

const
  # A program left running in the terminal, its pid printed after "child=".
  startChildWin = "$p = Start-Process ping -ArgumentList '-t','127.0.0.1' -NoNewWindow -PassThru; " &
                  "echo ('chi'+'ld=' + $p.Id)"
  # The `sleep 0.2` lets the job exec before its pid is printed: a job
  # still in the shell's fork loses the hangup under zsh (FINDINGS.md), and
  # no user closes a terminal within milliseconds of starting a job.
  startChildSh = "sleep 300 & sleep 0.2; echo chi''ld=$!"
  PromptMs = 100
    ## The pause after the pid before the terminal is closed, as a person
    ## would leave: bash 5.3 on Linux loses a SIGHUP that comes within
    ## about 5 ms of a command line ending, before its prompt, and then
    ## leaves its jobs running (22 of 30 at 0 ms, 0 of 20 at 20 ms;
    ## spikes/terminal/FINDINGS.md).

proc hold(dir: string) =
  let t = openTerm(dir)
  let m = t.run(startChildWin, startChildSh)
  let child = t.pidAfter(m, "child=")
  sleep(PromptMs)
  echo "child=", child, " shell=", t.pty.pid
  stdout.flushFile()
  while true: sleep(1000)

proc main() =
  # The real path, as Nimium gives its terminals (its workspace, see
  # `workspace` in nimium.nim): a shell reports the real path, and macOS's
  # temp folder is under `/var`, a symlink to `/private/var`.
  createDir(getTempDir() / "nimium-pty-check")
  let dir = expandFilename(getTempDir() / "nimium-pty-check")
  if paramCount() >= 1 and paramStr(1) == "--hold":
    hold(dir)
    return
  echo "shell: ", defaultShell().join(" ")

  # 1. A shell starts and runs a command.
  var t0 = getMonoTime()
  let t = openTerm(dir)
  var m = t.run("echo ('ni'+'mium-ok')", "echo ni''mium-ok")
  check "shell runs a command", t.expect(m, "nimium-ok", 20_000),
    "first output after " & $(getMonoTime() - t0).inMilliseconds & " ms"

  # 2. It sees a terminal, not pipes.
  m = t.run("echo ('tty-' + [Console]::IsOutputRedirected)", "test -t 1 && echo tty-''yes")
  check "stdout is a terminal", t.expect(m, when defined(windows): "tty-False" else: "tty-yes")

  # 3. It starts in the folder asked for.
  m = t.run("echo ('cw'+'d=' + (Get-Location).Path)", "echo cw''d=$(pwd)")
  check "starts in the folder", t.expect(m, "cwd=" & dir), dir

  # 4. UTF-8 both ways.
  m = t.run("echo ('un'+'i-é✓日本')", "echo un''i-é✓日本")
  check "UTF-8 in and out", t.expect(m, "uni-é✓日本")

  # 5. Colors arrive as escape sequences.
  m = t.run("Write-Host -ForegroundColor Red ('red-'+'text')",
            "printf '\\033[31m%s\\033[0m\\n' red-''text")
  var colored = false
  let until = getMonoTime() + initDuration(seconds = 10)
  while not colored and getMonoTime() < until:
    let raw = t.rawSince(m)
    var i = raw.find("red-text")
    while i >= 0 and not colored:
      let before = raw[max(0, i - 24) ..< i]
      # ConPTY sends PowerShell's Red as 256-color 9 (`ESC[38;5;9m`).
      colored = "\e[" in before and
        ("31" in before or "91" in before or "38;5;9m" in before or "38;5;1m" in before)
      i = raw.find("red-text", i + 1)
    sleep(20)
  check "colors as VT sequences", colored

  # 6. Resizing reaches the program.
  t.pty.resize(120, 40)
  sleep(200)
  m = t.run("echo ('si'+'ze=' + $Host.UI.RawUI.WindowSize.Width + 'x' + $Host.UI.RawUI.WindowSize.Height)",
            "echo si''ze=$(stty size)")
  check "resize", t.expect(m, when defined(windows): "size=120x40" else: "size=40120")

  # 7. Typing echo: time from a key to its echo.
  sleep(300)
  var total, worst: int64
  for i in 1..10:
    let mk = t.rawLen
    let s = getMonoTime()
    t.pty.write("x")
    # The first bytes back are often only a cursor hide; wait for the x.
    while 'x' notin t.rawSince(mk) and (getMonoTime() - s).inMilliseconds < 2000: sleep(0)
    let us = (getMonoTime() - s).inMicroseconds
    total += us
    worst = max(worst, us)
    sleep(30)
  t.pty.write(repeat("\x7f", 10))
  echo "INFO  key echo: avg ", formatFloat(total.float / 10_000, ffDecimal, 1), " ms, worst ",
    formatFloat(worst.float / 1000, ffDecimal, 1), " ms"

  # 8. Throughput.
  sleep(300)
  t0 = getMonoTime()
  m = t.run("1..20000 | % { 'line' + $_ }", "seq 1 20000 | sed 's/^/li''ne/'")
  let bulk = t.expect(m, "line20000", 60_000)
  let ms = (getMonoTime() - t0).inMilliseconds
  let bytes = t.rawLen - m
  check "20,000 lines arrive", bulk,
    $bytes & " bytes in " & $ms & " ms (" & formatFloat(bytes.float / 1e6 / (max(ms, 1).float / 1000), ffDecimal, 1) & " MB/s)"

  # 8b. Raw throughput: a 4 MB file printed by type / cat (PowerShell's
  # own pipeline above is the slow part there).
  block:
    var big = newStringOfCap(4_200_000)
    var i = 0
    while big.len < 4_000_000:
      big.add "row " & $i & " the quick brown fox jumps over the lazy dog 0123456789\n"
      inc i
    big.add "END-OF-BIG\n"
    writeFile(dir / "big.txt", big)
    sleep(300)
    t0 = getMonoTime()
    m = t.run("cmd /c type big.txt", "cat big.txt")
    let ok = t.expect(m, "END-OF-BIG", 120_000)
    let ms = (getMonoTime() - t0).inMilliseconds
    let bytes = t.rawLen - m
    check "4 MB file printed", ok,
      $bytes & " bytes in " & $ms & " ms (" & formatFloat(bytes.float / 1e6 / (max(ms, 1).float / 1000), ffDecimal, 1) & " MB/s)"

  # 9. Ctrl+C stops a running program, the shell lives on.
  m = t.run("ping -t 127.0.0.1", "sleep 30")
  sleep(1500)
  t.pty.write("\x03")
  sleep(500)
  m = t.run("echo ('after'+'-ctrlc')", "echo after''-ctrlc")
  check "Ctrl+C interrupts", t.expect(m, "after-ctrlc")

  # 10. `exit 3` ends the terminal with that code.
  discard t.run("exit 3", "exit 3")
  let until2 = getMonoTime() + initDuration(seconds = 10)
  while not t.isEnded and getMonoTime() < until2: sleep(20)
  let ended = t.isEnded
  let code = if ended: t.finish() else: -99
  check "exit ends the terminal, exit code", ended and code == 3, "code " & $code

  # 11. stop + close (the trash button) ends the shell and what runs in it.
  let k = openTerm(dir)
  m = k.run(startChildWin, startChildSh)
  let child = k.pidAfter(m, "child=")
  let shellPid = k.pty.pid
  sleep(PromptMs)
  t0 = getMonoTime()
  k.pty.stop()
  discard k.finish()
  let closeMs = (getMonoTime() - t0).inMilliseconds
  check "trash ends the shell and its programs",
    child > 0 and goneWithin(child, 3000) and not alive(shellPid),
    "child " & $child & ", close took " & $closeMs & " ms"

  # 12. Nimium dying ends them too.
  let helper = startProcess(getAppFilename(), args = ["--hold"], options = {poStdErrToStdOut})
  var line = ""
  let until3 = getMonoTime() + initDuration(seconds = 20)
  while getMonoTime() < until3 and not line.startsWith("child="):
    if not helper.outputStream.readLine(line): break
  var hChild, hShell: int
  for part in line.splitWhitespace:
    if part.startsWith("child="): hChild = parseInt(part[6..^1])
    if part.startsWith("shell="): hShell = parseInt(part[6..^1])
  helper.kill()
  discard helper.waitForExit(5000)
  helper.close()
  check "a killed parent leaves nothing running",
    hChild > 0 and goneWithin(hChild, 5000) and goneWithin(hShell, 5000),
    "child " & $hChild & ", shell " & $hShell

  try: removeDir(dir)   # a shell that just ended may still hold it on Windows
  except OSError: discard

  if failed > 0:
    echo failed, " FAILED"
    quit 1
  echo "all passed"

main()
