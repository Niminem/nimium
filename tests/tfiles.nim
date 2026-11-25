## Path safety and text-file rules of nimium/files. No network, no Neel.
##
##   nim r tests/tfiles.nim

import std/[os, strutils, unittest, osproc]
import ../src/nimium/files

let base = getTempDir() / "nimium-tfiles-" & $getCurrentProcessId()
let ws = base / "ws"
let outside = base / "outside"

proc refused(rel: string): bool =
  try:
    discard resolveInside(ws, rel)
    false
  except PathError:
    true

proc tryLink(target, link: string; dir: bool): bool =
  ## A symlink, or on Windows a junction when symlinks need privileges.
  try:
    createSymlink(target, link)
    return true
  except OSError:
    when defined(windows):
      if dir:
        return execCmdEx("cmd /c mklink /J \"" & link & "\" \"" & target & "\"").exitCode == 0
    return false

proc cleanup() =
  # Remove links first: removeDir must never recurse through a junction.
  for link in [ws / "escape", ws / "inner", ws / "secret-link.txt"]:
    if symlinkExists(link):
      when defined(windows):
        if dirExists(link): discard execCmdEx("cmd /c rmdir \"" & link & "\"")
        else: removeFile(link)
      else: removeFile(link)
  removeDir(base)
cleanup()
createDir(ws / "src" / "sub")
createDir(ws / ".git")
createDir(outside)
writeFile(ws / "src" / "a.nim", "echo 1\n")
writeFile(ws / "README.md", "hi")
writeFile(ws / "src" / "Zeta.nim", "")
writeFile(outside / "secret.txt", "secret")

suite "resolveInside":
  test "plain paths stay inside":
    check resolveInside(ws, "src/a.nim").isInside(realPath(ws))
    check resolveInside(ws, "src\\a.nim").endsWith("a.nim")
    check resolveInside(ws, "").isInside(realPath(ws))
    check resolveInside(ws, ".") == realPath(ws)
    check resolveInside(ws, "src/sub/../a.nim").endsWith("a.nim")
    check resolveInside(ws, "src/new/deeper.nim").endsWith("deeper.nim")  # need not exist

  test "traversal is refused":
    check refused("..")
    check refused("../outside/secret.txt")
    check refused("src/../../outside/secret.txt")
    check refused("src/../..")
    check refused("missing/../../outside/x")
    check refused("..\\outside\\secret.txt")

  test "absolute and malformed paths are refused":
    check refused(outside / "secret.txt")
    check refused("/etc/passwd")
    check refused("\\x")
    check refused("a\0b")
    when defined(windows):
      check refused("C:\\Windows\\win.ini")
      check refused("C:x")
      check refused("README.md:stream")
      check refused("\\\\server\\share\\x")
      check refused("NUL")
      check refused("src/con")
      check refused("Aux/x.nim")
      check refused(".. /outside/secret.txt")
      check refused("src. /a.nim")

  test "symlinks / junctions out of the workspace are refused":
    if tryLink(outside, ws / "escape", dir = true):
      check refused("escape")
      check refused("escape/secret.txt")
      check refused("escape/new.txt")
      expect PathError: discard readTextIn(ws, "escape/secret.txt")
      expect PathError: discard writeTextIn(ws, "escape/new.txt", "x")
      check not fileExists(outside / "new.txt")
    else:
      skip()
    if tryLink(outside / "secret.txt", ws / "secret-link.txt", dir = false):
      check refused("secret-link.txt")
    if tryLink(ws / "src", ws / "inner", dir = true):
      check resolveInside(ws, "inner/a.nim").endsWith("a.nim")  # stays inside: fine

suite "operations":
  test "listDir hides .git, sorts folders first":
    var names: seq[string]
    for e in listDirIn(ws, ""):
      names.add e.name
    check ".git" notin names
    check names.find("src") < names.find("README.md")
    let src = listDirIn(ws, "src")
    check src[0].name == "sub" and src[0].isDir and src[0].path == "src/sub"
    check src[1].name == "a.nim" and src[2].name == "Zeta.nim"
    expect PathError: discard listDirIn(ws, "..")

  test "read and write text":
    let s = writeTextIn(ws, "src/b.nim", "let x = 1\n")
    check s.exists and s.size == 10
    check readTextIn(ws, "src/b.nim").text == "let x = 1\n"
    discard writeTextIn(ws, "bom.txt", "x", bom = true)
    check readFile(ws / "bom.txt") == "\xEF\xBB\xBFx"
    let t = readTextIn(ws, "bom.txt")
    check t.bom and t.text == "x"
    expect IOError: discard writeTextIn(ws, "nofolder/x.nim", "")
    expect IOError: discard readTextIn(ws, "src")

  test "binary and large files are refused":
    writeFile(ws / "bin.dat", "ab\0cd")
    writeFile(ws / "latin1.txt", "caf\xE9")
    writeFile(ws / "big.txt", repeat('x', 2000))
    expect BinaryFileError: discard readTextIn(ws, "bin.dat")
    expect BinaryFileError: discard readTextIn(ws, "latin1.txt")
    expect TooLargeError: discard readTextIn(ws, "big.txt", maxSize = 1000)
    check readTextIn(ws, "big.txt").text.len == 2000

  test "statFile":
    check not statIn(ws, "nope").exists
    check statIn(ws, "src").isDir
    check statIn(ws, "README.md").size == 2

cleanup()
