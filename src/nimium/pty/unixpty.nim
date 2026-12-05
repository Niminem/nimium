## nimium/pty/unixpty.nim - the PTY backend for macOS and Linux.
##
## Run on macOS since 2026-12-05 (`tests/tpty.nim` passes); NOT YET RUN on
## Linux, only checked to compile with `nim check --os:linux`. Running
## `tests/tpty.nim` is the first job when Linux is tested.
##
## The terminal is a POSIX pseudo-terminal pair: we keep the master, the
## shell gets the slave as its stdin, stdout, stderr and controlling
## terminal. `posix_openpt`, `grantpt`, `unlockpt`, `ptsname` are declared
## here without a header (glibc hides them behind feature macros).
##
## Starting. Everything the child needs (argv, envp, the paths) is made
## before `fork`: between `fork` and `execve` the child only makes
## async-signal-safe calls, since only the forking thread exists there. It
## resets the signal mask and the signals a shell expects at default,
## `setsid` (its own session, so it gets SIGHUP when the terminal goes),
## takes the slave as controlling terminal (TIOCSCTTY), and execs. Our fds
## are close-on-exec (Nim opens sockets and files that way; the master and
## the stop pipe are set here), so the shell inherits none of Nimium's.
## `ptsname` isn't thread-safe (a static buffer), so `ptsnameLock` guards it:
## Neel's workers may start two terminals at once. Opening the terminal and
## the fork happen under `spawnLock` (nimium/spawn), so no other child
## inherits the slave and the shell inherits no other child's pipes.
##
## Reading. `read` polls the master and a stop pipe. While the shell runs
## it wakes every `ExitCheckMs` to see whether the shell exited (waitpid
## WNOHANG); that's the one wake-up while idle (pidfd_open on Linux and a
## kqueue EVFILT_PROC on macOS would avoid it, if it ever matters). The
## usual end is simpler: when every program has closed the terminal, the
## master reads EIO (Linux) or 0 (macOS).
##
## Ending. `close` closes the master, so the kernel hangs up the terminal
## (SIGHUP to the shell, and the shell passes it to its jobs). Only if the
## shell is still running `HangupFallbackMs` later does `close` send its
## own SIGHUP; after `CloseGraceMs` it SIGKILLs the shell and its process
## group. Never the SIGHUP at once: a second hangup on top of the kernel's
## made macOS's bash 3.2 leave 15-30% of its background jobs running
## (2026-12-05, spikes/terminal/FINDINGS.md). If Nimium dies, the master
## closes with it: the same hangup. Programs started with `nohup` or
## `disown` live on, as after closing a real terminal window. A job closed
## within milliseconds of its start can live on too: until it has exec'd,
## it is the shell's own fork, and zsh's fork loses the SIGHUP.
##
## macOS: the shell is a login shell (`-l`), so a Nimium started from Finder
## (no PATH from .zprofile) still gets the user's PATH, as Terminal.app does.

import std/[os, posix, strtabs, monotimes, times, locks]
import common, ../spawn
export common

type
  Pty* = object
    pid*: int
    master: cint
    stopRead, stopWrite: cint  # `stop` writes a byte here
    shellExited: bool
    exitedAt: MonoTime
    reaped: bool
    exitCode: int
    ended: bool

  Winsize {.importc: "struct winsize", header: "<sys/ioctl.h>".} = object
    ws_row, ws_col, ws_xpixel, ws_ypixel: cushort

const
  ExitCheckMs = 250
  HangupFallbackMs = 500
    ## `close` sends its own SIGHUP only if the shell is still running this
    ## long after the hangup (see "Ending").

var ptsnameLock: Lock
initLock(ptsnameLock)

proc posixOpenpt(flags: cint): cint {.importc: "posix_openpt", cdecl.}
proc grantpt(fd: cint): cint {.importc, cdecl.}
proc unlockpt(fd: cint): cint {.importc, cdecl.}
proc ptsname(fd: cint): cstring {.importc, cdecl.}
proc cIoctl(fd: cint; request: culong): cint {.importc: "ioctl",
  header: "<sys/ioctl.h>", varargs.}
var
  TIOCSCTTY {.importc, header: "<sys/ioctl.h>".}: culong
  TIOCSWINSZ {.importc, header: "<sys/ioctl.h>".}: culong
  SIGWINCH {.importc, header: "<signal.h>".}: cint

proc fail(what: string) {.noreturn.} =
  raise newException(PtyError, what & ": " & osErrorMsg(osLastError()))

proc setCloexec(fd: cint) =
  discard fcntl(fd, F_SETFD, fcntl(fd, F_GETFD) or FD_CLOEXEC)

proc backendInfo*(): tuple[name: string; build: int] =
  ## Only Windows' ConPTY needs the page to know (see conpty.nim).
  ("unix", 0)

proc defaultShell*(): seq[string] =
  ## `$SHELL`; else zsh on macOS, bash or sh on Linux. macOS: a login shell.
  var sh = getEnv("SHELL")
  if sh.len == 0 or not fileExists(sh):
    when defined(macosx):
      sh = "/bin/zsh"
    else:
      sh = if fileExists("/bin/bash"): "/bin/bash" else: "/bin/sh"
  when defined(macosx): @[sh, "-l"] else: @[sh]

proc startPty*(command: openArray[string]; cwd = ""; cols = 80; rows = 24;
               env: StringTableRef = nil): Pty =
  if command.len == 0: raise newException(PtyError, "no command")
  let exe = if '/' in command[0]: command[0] else: findExe(command[0])
  if exe.len == 0: raise newException(PtyError, "not found: " & command[0])

  # All the child needs, made now: no allocation after fork.
  var args = @[exe]
  for i in 1 ..< command.len: args.add command[i]
  var envList: seq[string]
  if env == nil:
    for k, v in envPairs(): envList.add k & "=" & v
  else:
    for k, v in env: envList.add k & "=" & v
  let argv = allocCStringArray(args)
  let envp = allocCStringArray(envList)
  defer:
    deallocCStringArray(argv)
    deallocCStringArray(envp)
  let exeC = exe.cstring
  let cwdC = cwd.cstring
  let hasCwd = cwd.len > 0
  let dfl = [SIGINT, SIGQUIT, SIGTERM, SIGHUP, SIGPIPE, SIGCHLD, SIGALRM,
             SIGTSTP, SIGTTIN, SIGTTOU, SIGWINCH]

  # Under `spawnLock` (nimium/spawn) from the first fd to the fork: no other
  # thread's child may inherit the slave (it would keep the terminal from
  # hanging up), and the shell inherits no other child's pipe ends.
  var master, slave: cint
  var stopFds: array[0..1, cint]
  var pid: Pid
  var err: OSErrorCode
  withSpawnLock:
    master = posixOpenpt(O_RDWR or O_NOCTTY)
    if master < 0: fail("posix_openpt")
    setCloexec(master)
    if grantpt(master) != 0 or unlockpt(master) != 0:
      discard posix.close(master)
      fail("grantpt/unlockpt")
    var slaveName: string
    withLock ptsnameLock:
      slaveName = $ptsname(master)
    slave = posix.open(slaveName.cstring, O_RDWR or O_NOCTTY)
    if slave < 0:
      discard posix.close(master)
      fail("open " & slaveName)
    var ws = Winsize(ws_row: cushort(clamp(rows, 1, 65535)), ws_col: cushort(clamp(cols, 1, 65535)))
    discard cIoctl(slave, TIOCSWINSZ, addr ws)
    if pipe(stopFds) != 0:
      discard posix.close(master); discard posix.close(slave)
      fail("pipe")
    setCloexec(stopFds[0])
    setCloexec(stopFds[1])

    pid = fork()
    if pid == 0:
      var none, old: Sigset
      discard sigemptyset(none)
      discard sigprocmask(SIG_SETMASK, none, old)
      for s in dfl: discard signal(s, SIG_DFL)
      discard setsid()
      discard cIoctl(slave, TIOCSCTTY, 0)
      discard dup2(slave, 0)
      discard dup2(slave, 1)
      discard dup2(slave, 2)
      if slave > 2: discard posix.close(slave)
      if hasCwd: discard chdir(cwdC)
      discard execve(exeC, argv, envp)
      exitnow(127)

    err = osLastError()
    discard posix.close(slave)
  if pid < 0:
    for fd in [master, stopFds[0], stopFds[1]]: discard posix.close(fd)
    raise newException(PtyError, "fork: " & osErrorMsg(err))
  Pty(pid: int(pid), master: master, stopRead: stopFds[0], stopWrite: stopFds[1])

proc reap(p: var Pty; wait: bool): bool =
  ## True once the shell has exited (and been waited for).
  if p.reaped: return true
  var status: cint
  let r = waitpid(Pid(p.pid), status, if wait: 0 else: WNOHANG)
  if r == Pid(p.pid):
    p.reaped = true
    p.exitCode = if WIFEXITED(status): int(WEXITSTATUS(status))
                 elif WIFSIGNALED(status): 128 + int(WTERMSIG(status))
                 else: -1
  elif r < 0 and errno == ECHILD:
    p.reaped = true
    p.exitCode = -1
  p.reaped

proc read*(p: var Pty; maxBytes = 65536): string =
  if p.ended: return ""
  var buf = newString(maxBytes)
  while true:
    var fds = [TPollfd(fd: p.master, events: POLLIN), TPollfd(fd: p.stopRead, events: POLLIN)]
    var timeout = ExitCheckMs
    if p.shellExited:
      let left = DrainMs - int((getMonoTime() - p.exitedAt).inMilliseconds)
      if left <= 0:
        p.ended = true
        return ""
      timeout = min(left, QuietMs)
    let r = poll(addr fds[0], Tnfds(2), cint(timeout))
    if r < 0:
      if errno == EINTR: continue
      p.ended = true
      return ""
    if fds[1].revents != 0:
      p.ended = true
      return ""
    if fds[0].revents != 0:
      let n = posix.read(p.master, addr buf[0], maxBytes)
      if n > 0:
        buf.setLen(n)
        return buf
      if n < 0 and (errno == EINTR or errno == EAGAIN): continue
      p.ended = true  # EIO / 0: nobody has the terminal open any more
      return ""
    if p.shellExited:  # quiet after the exit
      p.ended = true
      return ""
    if p.reap(wait = false):
      p.shellExited = true
      p.exitedAt = getMonoTime()

proc write*(p: Pty; data: string) =
  var off = 0
  while off < data.len:
    let n = posix.write(p.master, unsafeAddr data[off], data.len - off)
    if n < 0:
      if errno == EINTR or errno == EAGAIN: continue
      fail("write")
    off += n

proc resize*(p: Pty; cols, rows: int) =
  var ws = Winsize(ws_row: cushort(clamp(rows, 1, 65535)), ws_col: cushort(clamp(cols, 1, 65535)))
  if cIoctl(p.master, TIOCSWINSZ, addr ws) != 0: fail("TIOCSWINSZ")

when defined(macosx):
  type
    VnodeInfoPath {.importc: "struct vnode_info_path", header: "<sys/proc_info.h>".} = object
      vip_path: array[1024, char]   # MAXPATHLEN
    ProcVnodePathInfo {.importc: "struct proc_vnodepathinfo",
                        header: "<sys/proc_info.h>".} = object
      pvi_cdir: VnodeInfoPath
  var PROC_PIDVNODEPATHINFO {.importc, header: "<sys/proc_info.h>".}: cint
  proc procPidinfo(pid, flavor: cint; arg: uint64; buffer: pointer; size: cint): cint {.
    importc: "proc_pidinfo", header: "<libproc.h>".}

proc dirOf(pid: int): string =
  ## A process's current folder, or "".
  when defined(macosx):
    var info: ProcVnodePathInfo
    let size = cint(sizeof(info))
    if procPidinfo(cint(pid), PROC_PIDVNODEPATHINFO, 0, addr info, size) == size:
      result = $cast[cstring](addr info.pvi_cdir.vip_path[0])
  else:
    try: result = expandSymlink("/proc/" & $pid & "/cwd")
    except OSError: result = ""

proc foregroundDir*(p: Pty): string =
  ## The current folder of the terminal's foreground program: the shell at
  ## its prompt, a shell started in it (`bash` typed in zsh), or the
  ## program running; the shell's own when the OS can't tell which that is.
  ## "" when neither is known.
  let fg = tcgetpgrp(p.master)
  if fg > 0: result = dirOf(int(fg))
  if result.len == 0: result = dirOf(p.pid)

proc stop*(p: Pty) =
  var b = 'x'
  discard posix.write(p.stopWrite, addr b, 1)

proc close*(p: var Pty): int =
  ## See "Ending" above: the kernel's hangup, our SIGHUP only if the shell
  ## outlives `HangupFallbackMs`, SIGKILL after `CloseGraceMs`.
  discard posix.close(p.master)  # hangs up the terminal: the kernel's SIGHUP
  if not p.reaped:
    let start = getMonoTime()
    let fallback = start + initDuration(milliseconds = HangupFallbackMs)
    let until = start + initDuration(milliseconds = CloseGraceMs)
    var hupSent = false
    while not p.reap(wait = false) and getMonoTime() < until:
      if not hupSent and getMonoTime() >= fallback:
        discard kill(Pid(p.pid), SIGHUP)
        hupSent = true
      sleep(20)
    if not p.reaped:
      discard kill(Pid(-p.pid), SIGKILL)
      discard kill(Pid(p.pid), SIGKILL)
      discard p.reap(wait = true)
  discard posix.close(p.stopRead)
  discard posix.close(p.stopWrite)
  p.ended = true
  p.exitCode
