## nimium/spawn.nim - starting child processes from many threads.
##
## Nimium starts processes from many threads at once: chats' claude, the
## Haiku calls, `nim check`, nimsuggest, `nim dump`, the file manager and
## the default app, the terminals' shells. `std/osproc`'s `startProcess`
## isn't safe for that (found 2026-12-05 on macOS, `tests/thaiku.nim`):
##
## - macOS and Linux: its pipes are made with plain `pipe()`, not
##   close-on-exec, so a process started from another thread inherits
##   them. Two Haiku calls started together each held the write end of the
##   other's stdin, so neither saw EOF and both hung. The ends Nimium keeps
##   (a chat's stdin, every stdout) stayed inheritable for good, and every
##   terminal's shell got a copy.
## - macOS and Linux: it changes the whole process's current folder to
##   `workingDir` around `posix_spawn` and back, so a spawn on another
##   thread could start in the wrong folder (a chat's claude in Haiku's
##   empty folder).
## - Windows: its parent ends are not inheritable, but the child's ends
##   are until `CreateProcess` returns; a spawn on another thread in that
##   window inherits them (a stdout write end held elsewhere delays EOF).
##
## So every process Nimium starts goes through `startChild` (or holds
## `spawnLock` around its own spawn: `pty/unixpty.nim`'s fork, the browser
## at startup). Under the lock only one spawn runs at a time, and on macOS
## and Linux the ends Nimium keeps are made close-on-exec before the lock
## is released, so no later child inherits them either. A spawn takes
## about a millisecond; nothing waits for a child under the lock.
## ConPTY (`pty/conpty.nim`) needs neither: its pipes aren't inheritable
## and its shell inherits nothing.

import std/[osproc, locks, strtabs]
when not defined(windows):
  import std/posix
export osproc

var spawnLock*: Lock
  ## Held while a child process is started. Never held while waiting for one.
initLock(spawnLock)

template withSpawnLock*(body: untyped) =
  ## Runs `body` (which starts a process and returns at once) under `spawnLock`.
  {.cast(gcsafe).}:
    withLock spawnLock:
      body

proc startChild*(command: string; workingDir = ""; args: openArray[string] = [];
                 env: StringTableRef = nil;
                 options: set[ProcessOption] = {poStdErrToStdOut}): Process {.gcsafe.} =
  ## `startProcess` under `spawnLock`; on macOS and Linux the pipe ends we
  ## keep are close-on-exec afterwards (see the header).
  withSpawnLock:
    result = startProcess(command, workingDir, args, env, options)
    when not defined(windows):
      if poParentStreams notin options:
        for fd in [result.inputHandle, result.outputHandle, result.errorHandle]:
          discard fcntl(fd, F_SETFD, fcntl(fd, F_GETFD) or FD_CLOEXEC)
