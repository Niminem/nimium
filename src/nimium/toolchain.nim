## nimium/toolchain.nim - the real Nim executables and the stdlib folder.
##
## choosenim puts proxy shims on PATH (`~/.nimble/bin/nim.exe`, ...). A shim
## starts the toolchain's real executable as its child, so killing the shim
## leaves the real one running, and the shim's memory is not the real one's.
## Verified on Windows 11 on 2026-11-26: a cancelled `nim check` killed
## `~/.nimble/bin/nim.exe`, and its child
## `~/.choosenim/toolchains/nim-2.2.12/bin/nim.exe` ran on until it finished.
##
## So `toolExe` takes the executable from `nim dump`'s prefix dir
## (`<prefixdir>/bin/<name>`) when it exists there, else from PATH.
## `nim dump` runs once per process, on the first call (about 0.1 s); it
## also gives the stdlib folder (`libPath`). Used by `nimcheck` (`nim`) and
## `suggest` (`nimsuggest`).

import std/[os, osproc, streams, strutils, json, locks]
import spawn

var
  lock: Lock
  known: bool              ## guarded by lock
  prefix, lib: string      ## guarded by lock: from `nim dump`, "" if unknown

initLock(lock)

proc dump() =
  ## Fills `prefix` and `lib` once. Call with `lock` held.
  if known: return
  known = true
  let nim = findExe("nim")
  if nim.len == 0: return
  try:
    # `startChild`, not `execCmdEx`: every spawn goes through spawn.nim.
    let p = startChild(nim, args = ["dump", "--dump.format:json", "--hints:off",
                                    "--colors:off", "."], options = {poStdErrToStdOut})
    let output = p.outputStream.readAll()
    let code = p.waitForExit()
    p.close()
    let start = output.find('{')
    if code == 0 and start >= 0:
      let j = parseJson(output[start .. ^1])
      prefix = j{"prefixdir"}.getStr
      lib = j{"libpath"}.getStr
  except CatchableError, OSError:
    discard

proc toolExe*(name: string): string {.gcsafe.} =
  ## The real executable `name` ("nim", "nimsuggest"): from the toolchain's
  ## `bin` folder, else from PATH; "" if neither has it.
  {.cast(gcsafe).}:
    withLock lock:
      dump()
      if prefix.len > 0:
        let exe = prefix / "bin" / addFileExt(name, ExeExt)
        if fileExists(exe): return exe
  findExe(name)

proc libPath*(): string {.gcsafe.} =
  ## The stdlib folder (`lib`), "" if `nim dump` didn't say.
  {.cast(gcsafe).}:
    withLock lock:
      dump()
      result = lib
