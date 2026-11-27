## Path safety and text-file rules of nimium/files. No network, no Neel.
##
##   nim r tests/tfiles.nim

import std/[os, strutils, unittest]
when defined(windows):
  import std/osproc  # mklink /J for junctions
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
  for link in [ws / "escape", ws / "inner", ws / "secret-link.txt",
               base / "walk" / "srclink", base / "walk" / "outlink.txt", base / "walk" / "inlink.nim"]:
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

  test "listFiles walks breadth first, skips dot-folders and nimcache":
    # Its own folder, since the other tests keep changing `ws`.
    let walk = base / "walk"
    for dir in [".git", ".nimium", ".hidden", "nimcache", "src/nimcache",
                "src/nimium", "docs/deep/er", "empty"]:
      createDir(walk / dir)
    for file in ["b.txt", "A.nim", ".git/config", ".nimium/chats.json", ".hidden/x.nim",
                 "nimcache/x.c", "src/nimcache/y.c", "src/main.nim", "src/.gitignore",
                 "src/nimium/nimcheck.nim", "docs/deep/er/z.md"]:
      writeFile(walk / file, "")
    let all = @["A.nim", "b.txt", "src/.gitignore", "src/main.nim",
                "src/nimium/nimcheck.nim", "docs/deep/er/z.md"]
    var r = listFilesIn(walk)
    check r.paths == all
    check not r.truncated
    r = listFilesIn(walk, maxFiles = all.len)
    check r.paths == all and not r.truncated
    r = listFilesIn(walk, maxFiles = 3)
    check r.paths == all[0 ..< 3] and r.truncated
    check listFilesIn(walk / "src").paths == @[".gitignore", "main.nim", "nimium/nimcheck.nim"]

    # Links: a folder link isn't followed, a file link only inside the workspace.
    var expected = all
    if tryLink(walk / "src", walk / "srclink", dir = true):
      check listFilesIn(walk).paths == expected
    if tryLink(walk / "A.nim", walk / "inlink.nim", dir = false):
      expected.insert("inlink.nim", 2)
      check listFilesIn(walk).paths == expected
      discard tryLink(outside / "secret.txt", walk / "outlink.txt", dir = false)
      check listFilesIn(walk).paths == expected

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


  test "refusal messages are readable":
    writeFile(ws / "huge.txt", repeat('x', 1_100_000))
    try:
      discard readTextIn(ws, "huge.txt", maxSize = 1024 * 1024)
      check false
    except TooLargeError as e:
      check e.msg == "huge.txt is 1 MiB. Files over 1 MiB aren't supported yet."
    removeFile(ws / "huge.txt")

suite "create, rename, delete":
  proc refusedOp(op: proc ()): bool =
    try: op(); false
    except PathError: true

  test "create file and folder":
    let f = createFileIn(ws, "new/deep/n.nim")
    check f.path == "new/deep/n.nim" and f.name == "n.nim" and not f.isDir
    check fileExists(ws / "new" / "deep" / "n.nim")
    check readFile(ws / "new" / "deep" / "n.nim") == ""
    let d = createDirIn(ws, r"new\d2")
    check d.path == "new/d2" and d.isDir and dirExists(ws / "new" / "d2")
    expect ExistsError: discard createFileIn(ws, "README.md")
    expect ExistsError: discard createFileIn(ws, "src")
    expect ExistsError: discard createDirIn(ws, "new/deep/n.nim")
    check readFile(ws / "README.md") == "hi"  # not truncated

  test "create refuses paths outside the workspace":
    check refusedOp(proc () = discard createFileIn(ws, "../outside/x.txt"))
    check refusedOp(proc () = discard createFileIn(ws, outside / "x.txt"))
    check refusedOp(proc () = discard createDirIn(ws, "src/../../evil"))
    check refusedOp(proc () = discard createDirIn(ws, ""))
    check refusedOp(proc () = discard createFileIn(ws, "."))
    when defined(windows):
      check refusedOp(proc () = discard createFileIn(ws, "a.txt:stream"))
      check refusedOp(proc () = discard createFileIn(ws, "CON"))
      check refusedOp(proc () = discard createDirIn(ws, "dir. "))
    check not fileExists(outside / "x.txt") and not dirExists(base / "evil")

  test "rename and move":
    writeFile(ws / "r1.txt", "one")
    let r = renameIn(ws, "r1.txt", "new/r2.txt")
    check r.path == "new/r2.txt" and readFile(ws / "new" / "r2.txt") == "one"
    check not fileExists(ws / "r1.txt")
    discard renameIn(ws, "new/d2", "moved/d3")  # creates `moved`
    check dirExists(ws / "moved" / "d3") and not dirExists(ws / "new" / "d2")
    expect ExistsError: discard renameIn(ws, "new/r2.txt", "README.md")
    check readFile(ws / "README.md") == "hi" and fileExists(ws / "new" / "r2.txt")
    expect PathError: discard renameIn(ws, "new", "new/inner")  # into itself
    expect IOError: discard renameIn(ws, "missing.txt", "m2.txt")
    when defined(windows):
      discard renameIn(ws, "new/r2.txt", "new/R2.TXT")  # case only
      var names: seq[string]
      for e in listDirIn(ws, "new"): names.add e.name
      check "R2.TXT" in names and "r2.txt" notin names

  when defined(linux) or defined(macosx):
    test "no-replace rename (renameat2 / renamex_np)":
      # renameIn's `checkFree` catches an existing target first, so call the
      # atomic step directly. A false return would mean the fallback was
      # taken, which a local temp folder should never need.
      writeFile(ws / "nr1.txt", "a")
      writeFile(ws / "nr2.txt", "b")
      expect ExistsError: discard renameNoReplace(ws / "nr1.txt", ws / "nr2.txt", "nr2.txt")
      check readFile(ws / "nr1.txt") == "a" and readFile(ws / "nr2.txt") == "b"
      createDir(ws / "nrd1" / "x")
      createDir(ws / "nrd2" / "y")
      expect ExistsError: discard renameNoReplace(ws / "nrd1", ws / "nrd2", "nrd2")
      check dirExists(ws / "nrd1" / "x") and dirExists(ws / "nrd2" / "y")
      check renameNoReplace(ws / "nr1.txt", ws / "nr3.txt", "nr3.txt")
      check readFile(ws / "nr3.txt") == "a" and not fileExists(ws / "nr1.txt")

  test "rename refuses the root and paths outside":
    check refusedOp(proc () = discard renameIn(ws, "", "x"))
    check refusedOp(proc () = discard renameIn(ws, ".", "x"))
    check refusedOp(proc () = discard renameIn(ws, "src/..", "x"))
    check refusedOp(proc () = discard renameIn(ws, "README.md", ""))
    check refusedOp(proc () = discard renameIn(ws, "README.md", "../outside/r.md"))
    check refusedOp(proc () = discard renameIn(ws, "README.md", outside / "r.md"))
    check refusedOp(proc () = discard renameIn(ws, "../outside/secret.txt", "s.txt"))
    check refusedOp(proc () = discard renameIn(ws, outside / "secret.txt", "s.txt"))
    check fileExists(ws / "README.md") and fileExists(outside / "secret.txt")
    if tryLink(outside, ws / "escape2", dir = true):
      check refusedOp(proc () = discard renameIn(ws, "README.md", "escape2/r.md"))
      check refusedOp(proc () = discard renameIn(ws, "escape2/secret.txt", "s.txt"))
      check fileExists(outside / "secret.txt") and not fileExists(outside / "r.md")
      when defined(windows): discard execCmdEx("cmd /c rmdir \"" & ws / "escape2" & "\"")
      else: removeFile(ws / "escape2")

  test "delete refuses the root and paths outside":
    check refusedOp(proc () = trashIn(ws, ""))
    check refusedOp(proc () = trashIn(ws, "."))
    check refusedOp(proc () = trashIn(ws, "src/.."))
    check refusedOp(proc () = trashIn(ws, ".."))
    check refusedOp(proc () = trashIn(ws, "../outside/secret.txt"))
    check refusedOp(proc () = trashIn(ws, outside / "secret.txt"))
    check fileExists(outside / "secret.txt") and dirExists(ws)
    expect IOError: trashIn(ws, "missing.txt")

  when defined(windows) or defined(macosx):
    test "delete moves to the Recycle Bin / Trash":
      # Puts one small file in the real Recycle Bin or Trash per run.
      writeFile(ws / "nimium-tfiles-recycled.txt", "x")
      trashIn(ws, "nimium-tfiles-recycled.txt")
      check not fileExists(ws / "nimium-tfiles-recycled.txt")
      if tryLink(ws / "src", ws / "inner2", dir = true):
        trashIn(ws, "inner2")  # a link: removed itself, target untouched
        check not symlinkExists(ws / "inner2") and fileExists(ws / "src" / "a.nim")

cleanup()
