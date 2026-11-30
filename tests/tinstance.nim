## Tests for nimium/instance.nim (the one-Nimium-per-workspace lock).
##
##   nim r tests/tinstance.nim
##
## A second `tryLock` in the same process conflicts like a second Nimium
## would: a second open on Windows, a second open file for flock on POSIX.

import std/[os, unittest]
import ../src/nimium/instance

let ws = getTempDir() / "nimium-tinstance-" & $getCurrentProcessId()
removeDir(ws)
createDir(ws)

suite "workspace lock":
  test "a second lock is refused until the first is released":
    var a, b: InstanceLock
    check tryLock(ws, a)
    check fileExists(lockPath(ws))
    check not tryLock(ws, b)
    release(a)
    check tryLock(ws, b)
    release(b)

  test "the port is readable while the lock is held":
    var a: InstanceLock
    check tryLock(ws, a)
    check ownerPort(ws) == 0  # locked, port not picked yet
    a.publish(8790)
    check ownerPort(ws) == 8790
    a.publish(8765)           # shorter or equal text replaces it whole
    check ownerPort(ws) == 8765
    release(a)

  test "a leftover file does not block, and its port is cleared":
    var a: InstanceLock
    check ownerPort(ws) == 8765  # from the test above; nobody holds it
    check tryLock(ws, a)
    check ownerPort(ws) == 0     # cleared, so nobody hands over to 8765
    a.publish(8800)
    check ownerPort(ws) == 8800
    release(a)

  test "no .nimium folder possible: an error, not a false 'already running'":
    writeFile(ws / "afile", "")
    var a: InstanceLock
    expect OSError, IOError:
      discard tryLock(ws / "afile", a)  # .nimium can't go inside a file

removeDir(ws)
