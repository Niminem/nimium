## nimium/instance.nim - one nimium per workspace.
##
## The running nimium holds an OS lock on `<workspace>/.nimium/server.lock`
## and writes `{"port": N, "pid": N}` into it once it has picked a port. A
## second `nimium` on the same folder fails to take the lock, reads the port
## and hands over to the running one (`src/nimium.nim` opens its URL and
## exits) instead of starting a second server that would write the same
## `.nimium/*.json` and run `claude` in the same folder.
##
## The lock belongs to the process, so the OS drops it when nimium exits or
## crashes; a leftover file never blocks a start, and its old port is simply
## overwritten by the next owner.
## - Windows: the file is opened without FILE_SHARE_WRITE, so a second open
##   for writing fails with a sharing violation, while readers (`readFile`,
##   which shares read and write) can still read the port. The handle is not
##   inheritable, so `claude` children don't keep the lock alive.
## - POSIX: `flock(LOCK_EX | LOCK_NB)` on a descriptor opened with
##   O_CLOEXEC, for the same reason. flock locks belong to the open file, so
##   a second open in the same process conflicts too (the tests rely on it).

import std/[os, json]

when defined(windows):
  import std/winlean
else:
  import std/posix

  # <sys/file.h>; the same values on Linux, macOS and the BSDs.
  proc flock(fd, op: cint): cint {.importc, header: "<sys/file.h>".}
  const
    LockEx = cint(2)
    LockNb = cint(4)

type
  InstanceLock* = object
    when defined(windows):
      handle: Handle
    else:
      fd: cint
    held: bool

const LockName* = "server.lock"

proc lockPath*(workspace: string): string =
  workspace / ".nimium" / LockName

proc tryLock*(workspace: string; lock: var InstanceLock): bool =
  ## Takes the workspace lock. False when another process (or another
  ## `tryLock` in this one) holds it. Raises `OSError` or `IOError` (from
  ## `createDir`) for other failures, such as a read-only workspace.
  let path = lockPath(workspace)
  createDir(path.parentDir)
  when defined(windows):
    const ErrorSharingViolation = 32
    let h = createFileW(newWideCString(path), GENERIC_READ or GENERIC_WRITE,
                        FILE_SHARE_READ, nil, CREATE_ALWAYS,
                        FILE_ATTRIBUTE_NORMAL, 0)
    if h == INVALID_HANDLE_VALUE:
      let err = osLastError()
      if err.int32 == ErrorSharingViolation: return false
      raiseOSError(err, path)
    lock = InstanceLock(handle: h, held: true)
  else:
    let fd = posix.open(path.cstring, O_RDWR or O_CREAT or O_CLOEXEC, 0o644)
    if fd < 0: raiseOSError(osLastError(), path)
    if flock(fd, LockEx or LockNb) != 0:
      let err = osLastError()
      discard posix.close(fd)
      if err.cint == EWOULDBLOCK: return false
      raiseOSError(err, path)
    # Clear the last owner's port, as CREATE_ALWAYS does on Windows, so a
    # second launch waits for ours instead of handing over to a dead one.
    if ftruncate(fd, 0) != 0:
      let err = osLastError()
      discard posix.close(fd)
      raiseOSError(err, path)
    lock = InstanceLock(fd: fd, held: true)
  true

proc publish*(lock: InstanceLock; port: int) =
  ## Writes the port (and pid) into the lock file for a second launch to read.
  doAssert lock.held
  let data = $(%*{"port": port, "pid": getCurrentProcessId()}) & "\n"
  when defined(windows):
    var written: int32
    if setFilePointer(lock.handle, 0, nil, FILE_BEGIN) == -1 or
       setEndOfFile(lock.handle) == 0 or
       writeFile(lock.handle, data.cstring, data.len.int32, addr written, nil) == 0:
      raiseOSError(osLastError(), "server.lock")
  else:
    if ftruncate(lock.fd, 0) != 0 or
       pwrite(lock.fd, data.cstring, data.len, 0) != data.len:
      raiseOSError(osLastError(), "server.lock")

proc release*(lock: var InstanceLock) =
  ## Drops the lock. Exiting does the same; this is for tests.
  if not lock.held: return
  when defined(windows):
    discard closeHandle(lock.handle)
  else:
    discard posix.close(lock.fd)
  lock.held = false

proc ownerPort*(workspace: string): int =
  ## The port the lock holder published, or 0 if it hasn't yet (it takes the
  ## lock before it picks a port) or the file can't be read.
  try:
    let j = parseJson(readFile(lockPath(workspace)))
    result = j{"port"}.getInt(0)
  except CatchableError:
    result = 0
