## nimium/pipes.nim - non-blocking reads from a child process's stdout.
##
## Shared by `claude` (chat sessions) and `nimcheck` (`nim check` runs). Both
## poll: they read whatever the pipe has, then go on with other work (commands
## from the page, a newer check that cancels this one) instead of blocking in
## `outputStream.readLine`.

import std/osproc
when defined(windows):
  import std/[os, winlean]
else:
  import std/posix

proc readAvailable*(p: Process; waitMs: int): tuple[data: string; eof: bool] =
  ## Whatever stdout has ready, without blocking on a partial line. Waits up
  ## to `waitMs` when nothing is ready. `eof` once the pipe is closed and empty.
  when defined(windows):
    let h = Handle(p.outputHandle)
    var avail: int32
    if not peekNamedPipe(h, lpTotalBytesAvail = addr avail):
      return ("", true)  # ERROR_BROKEN_PIPE: writer gone, nothing left
    if avail == 0:
      sleep(waitMs)
      return ("", false)
    var buf = newString(min(int(avail), 1 shl 20))
    var got: int32
    if readFile(h, addr buf[0], int32(buf.len), addr got, nil) == 0:
      return ("", true)
    buf.setLen(got)
    (buf, false)
  else:
    let fd = cint(p.outputHandle)
    var rd: TFdSet
    FD_ZERO(rd)
    FD_SET(fd, rd)
    var tv = Timeval(tv_sec: posix.Time(waitMs div 1000),
                     tv_usec: Suseconds((waitMs mod 1000) * 1000))
    if select(fd + 1, addr rd, nil, nil, addr tv) <= 0:
      return ("", false)  # timeout or EINTR
    var buf = newString(1 shl 16)
    let n = posix.read(fd, addr buf[0], buf.len)
    if n <= 0:
      return ("", true)
    buf.setLen(n)
    (buf, false)
