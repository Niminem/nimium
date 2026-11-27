## nimium/toolchain: the real executables behind choosenim's shims (needs
## `nim` and `nimsuggest`, as installed with Nim).
##
##   nim r tests/ttoolchain.nim

import std/[os, osproc, strutils, json, unittest]
import ../src/nimium/toolchain

suite "toolchain":
  test "nim and nimsuggest come from nim dump's prefix dir, not a shim on PATH":
    let (output, code) = execCmdEx("nim dump --dump.format:json --hints:off --colors:off .")
    check code == 0
    let prefix = parseJson(output[output.find('{') .. ^1]){"prefixdir"}.getStr
    for name in ["nim", "nimsuggest"]:
      let exe = toolExe(name)
      check fileExists(exe)
      if prefix.len > 0 and fileExists(prefix / "bin" / addFileExt(name, ExeExt)):
        check cmpPaths(exe.parentDir, prefix / "bin") == 0
    check execCmdEx(quoteShell(toolExe("nim")) & " -v").output.startsWith("Nim Compiler")

  test "the stdlib folder, and unknown tools":
    check fileExists(libPath() / "system.nim")
    check toolExe("no-such-tool-for-nimium") == ""
