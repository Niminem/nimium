## Path safety and text-file rules of nimium/files. No network, no Neel.
##
##   nim r tests/tfiles.nim

import std/[os, strutils, unittest, times]
when defined(windows):
  import std/osproc  # mklink /J for junctions
  import std/winlean # file attributes and sharing for chunked saves
when defined(linux):
  from std/posix import Stat, stat, getuid, chmod, access, W_OK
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

  test "images for the Markdown preview":
    createDir(ws / "img")
    writeFile(ws / "img" / "a.PNG", "\x89PNG\0data")
    writeFile(ws / "img" / "b.svg", "<svg/>")
    writeFile(ws / "img" / "big.gif", repeat('x', 2000))
    let png = readImageIn(ws, "img/a.PNG")
    check png.mime == "image/png" and png.data == "\x89PNG\0data"
    check readImageIn(ws, "img/b.svg").mime == "image/svg+xml"
    check imageType("x/y.jpeg") == "image/jpeg" and imageType("x.nim") == ""
    expect PathError: discard readImageIn(ws, "src/b.nim")       # not an image type
    expect PathError: discard readImageIn(ws, "../outside/x.png")
    expect IOError: discard readImageIn(ws, "img/missing.png")
    expect TooLargeError: discard readImageIn(ws, "img/big.gif", maxSize = 1000)

  test "statFile":
    check not statIn(ws, "nope").exists
    check statIn(ws, "src").isDir
    check statIn(ws, "README.md").size == 2

  test "stamps: a folder's time follows its entries, not their contents":
    let dir = ws / "stamped"
    createDir(dir)
    writeFile(dir / "a.txt", "1")
    let old = fromUnix(1_000_000_000)
    proc age() = setLastModificationTime(dir, old)   # so any change shows
    age()
    let first = stampIn(ws, "stamped")
    check first == old.toUnixFloat
    let listing = listDirStampedIn(ws, "stamped")
    check listing.mtime == first and listing.entries.len == 1
    check stampsIn(ws, ["stamped", "stamped/a.txt", "nope", ".."]) ==
      @[first, statIn(ws, "stamped/a.txt").mtime, -1.0, -1.0]
    writeFile(dir / "a.txt", "22")             # contents: same folder time
    check stampIn(ws, "stamped") == first
    writeFile(dir / "b.txt", "")               # added
    check stampIn(ws, "stamped") != first
    age()
    moveFile(dir / "b.txt", dir / "c.txt")     # renamed
    check stampIn(ws, "stamped") != first
    age()
    removeFile(dir / "c.txt")                  # removed
    check stampIn(ws, "stamped") != first
    removeDir(dir)
    check stampIn(ws, "stamped") == -1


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

  when defined(linux):
    # The freedesktop trash, in scratch folders: XDG_DATA_HOME points the
    # home trash at `base/xdg`, on the same device as `ws`.
    proc infoOf(trash, name: string): string =
      readFile(trash / "info" / (name & ".trashinfo"))

    test "delete moves to the home trash (freedesktop)":
      let saved = getEnv("XDG_DATA_HOME")
      putEnv("XDG_DATA_HOME", base / "xdg")
      defer: putEnv("XDG_DATA_HOME", saved)
      let trash = base / "xdg" / "Trash"
      check homeTrashDir() == trash
      createDir(ws / "bin")
      writeFile(ws / "bin" / "notes.txt", "one")
      trashIn(ws, "bin/notes.txt")
      check not fileExists(ws / "bin" / "notes.txt")
      check readFile(trash / "files" / "notes.txt") == "one"
      let info = infoOf(trash, "notes.txt").splitLines
      check info[0] == "[Trash Info]"
      check info[1] == "Path=" & realPath(ws) & "/bin/notes.txt"
      check info[2].startsWith("DeletionDate=") and info[2].len == "DeletionDate=".len + 19
      discard parse(info[2]["DeletionDate=".len .. ^1], "yyyy-MM-dd'T'HH:mm:ss")
      # A second file of the same name: the next free name, the extension kept.
      writeFile(ws / "bin" / "notes.txt", "two")
      trashIn(ws, "bin/notes.txt")
      check readFile(trash / "files" / "notes.2.txt") == "two"
      check infoOf(trash, "notes.2.txt").contains("/bin/notes.txt\n")
      # A folder with its contents; an odd name, URL-escaped in Path=.
      createDir(ws / "bin" / "dir 100%é" / "deep")
      writeFile(ws / "bin" / "dir 100%é" / "deep" / "x.nim", "x")
      trashIn(ws, "bin/dir 100%é")
      check not dirExists(ws / "bin" / "dir 100%é")
      check readFile(trash / "files" / "dir 100%é" / "deep" / "x.nim") == "x"
      check infoOf(trash, "dir 100%é").contains("/bin/dir%20100%25%C3%A9\n")
      # A link goes itself; its target stays.
      if tryLink(ws / "src", ws / "bin" / "lnk", dir = true):
        trashIn(ws, "bin/lnk")
        check not symlinkExists(ws / "bin" / "lnk") and symlinkExists(trash / "files" / "lnk")
        check fileExists(ws / "src" / "a.nim")
      # Refused (a read-only folder): an error, the file kept, no info left.
      writeFile(ws / "bin" / "kept.txt", "k")
      setFilePermissions(ws / "bin", {fpUserRead, fpUserExec})
      defer: setFilePermissions(ws / "bin", {fpUserRead, fpUserWrite, fpUserExec})
      expect IOError: trashIn(ws, "bin/kept.txt")
      check readFile(ws / "bin" / "kept.txt") == "k"
      check not fileExists(trash / "info" / "kept.txt.trashinfo")

    test "the trash at the top of a mount (freedesktop)":
      let uid = getuid()
      let top = base / "top"
      createDir(top)
      # No .Trash: .Trash-$uid, made with files/ and info/, mode 700.
      check topTrashDir(top, uid) == top / (".Trash-" & $uid)
      check dirExists(top / (".Trash-" & $uid) / "files") and
            dirExists(top / (".Trash-" & $uid) / "info")
      check getFilePermissions(top / (".Trash-" & $uid)) == {fpUserRead, fpUserWrite, fpUserExec}
      # An administrator's .Trash with the sticky bit: .Trash/$uid.
      createDir(top / ".Trash")
      discard chmod((top / ".Trash").cstring, 0o1777)
      check topTrashDir(top, uid) == top / ".Trash" / $uid
      # Without the sticky bit, or a link: not used.
      let top2 = base / "top2"
      createDir(top2 / ".Trash")
      check topTrashDir(top2, uid) == top2 / (".Trash-" & $uid)
      let top3 = base / "top3"
      createDir(top3)
      if tryLink(top / ".Trash", top3 / ".Trash", dir = true):
        check topTrashDir(top3, uid) == top3 / (".Trash-" & $uid)
      # Someone else's .Trash-$uid (here: a file in its place) is never used.
      let top4 = base / "top4"
      createDir(top4)
      writeFile(top4 / (".Trash-" & $uid), "")
      check topTrashDir(top4, uid) == ""

    test "delete on another device goes to that mount's trash":
      # /dev/shm is a tmpfs of its own on Linux; skipped if this machine's
      # temp folder shares its device.
      var a, b: Stat
      let shm = "/dev/shm"
      if stat(shm.cstring, a) != 0 or stat(base.cstring, b) != 0 or a.st_dev == b.st_dev or
          access(shm.cstring, W_OK) != 0:
        skip()
      else:
        let saved = getEnv("XDG_DATA_HOME")
        putEnv("XDG_DATA_HOME", base / "xdg")
        defer: putEnv("XDG_DATA_HOME", saved)
        let trash = shm / (".Trash-" & $getuid())
        let hadTrash = dirExists(trash)
        let name = "nimium-tfiles-" & $getCurrentProcessId()
        let ws2 = shm / name
        createDir(ws2)
        defer:
          removeDir(ws2)
          removeFile(trash / "files" / (name & ".txt"))
          removeFile(trash / "info" / (name & ".txt.trashinfo"))
          if not hadTrash: removeDir(trash)
        writeFile(ws2 / (name & ".txt"), "far")
        trashIn(ws2, name & ".txt")
        check not fileExists(ws2 / (name & ".txt"))
        check readFile(trash / "files" / (name & ".txt")) == "far"
        # Path= relative to the mount's top folder.
        check infoOf(trash, name & ".txt").contains("\nPath=" & name & "/" & name & ".txt\n")

  when defined(windows) or defined(macosx):
    test "delete moves to the Recycle Bin / Trash":
      # Puts one small file in the real Recycle Bin or Trash per run.
      writeFile(ws / "nimium-tfiles-recycled.txt", "x")
      trashIn(ws, "nimium-tfiles-recycled.txt")
      check not fileExists(ws / "nimium-tfiles-recycled.txt")
      if tryLink(ws / "src", ws / "inner2", dir = true):
        trashIn(ws, "inner2")  # a link: removed itself, target untouched
        check not symlinkExists(ws / "inner2") and fileExists(ws / "src" / "a.nim")

suite "copies from the OS (chunked uploads)":
  proc parts(dir: string): seq[string] =
    for kind, name in walkDir(dir, relative = true):
      if name.endsWith(PartSuffix): result.add name

  proc upload(rel, data: string; mode = cmAsk; chunk = 3; tag = "t1"): DirEntry =
    var s = beginUploadIn(ws, rel, data.len, mode, tag)
    doAssert s.clash.len == 0, "clash: " & s.clash
    var off = 0
    while off < data.len:
      let n = min(chunk, data.len - off)
      appendUpload(s.upload, off, data[off ..< off + n])
      off += n
    finishUpload(ws, s.upload)

  test "chunks are appended to a hidden temp file, renamed into place at the end":
    var s = beginUploadIn(ws, "up/deep/a.bin", 10, cmAsk, "abc1")
    check s.clash == "" and s.upload.rel == "up/deep/a.bin"
    check not fileExists(ws / "up" / "deep" / "a.bin")
    check parts(ws / "up" / "deep") == @[".a.bin.abc1" & PartSuffix]
    var names: seq[string]
    for e in listDirIn(ws, "up/deep"): names.add e.name
    check names.len == 0                                 # the temp file isn't listed
    check "up/deep/.a.bin.abc1" & PartSuffix notin listFilesIn(ws).paths
    appendUpload(s.upload, 0, "01234")
    expect ValueError: appendUpload(s.upload, 0, "01234")      # sent twice
    expect ValueError: appendUpload(s.upload, 7, "789")        # a gap
    expect ValueError: appendUpload(s.upload, 5, "567890")     # past the size
    expect IOError: discard finishUpload(ws, s.upload)         # incomplete
    appendUpload(s.upload, 5, "5\x00789")
    let e = finishUpload(ws, s.upload)
    check e.path == "up/deep/a.bin" and not e.isDir
    check readFile(ws / "up" / "deep" / "a.bin") == "012345\x00789"
    check parts(ws / "up" / "deep").len == 0

  test "empty files, and a file in one chunk":
    check upload("up/empty.txt", "").path == "up/empty.txt"
    check readFile(ws / "up" / "empty.txt") == ""
    discard upload("up/one.txt", "hello", chunk = 100)
    check readFile(ws / "up" / "one.txt") == "hello"

  test "cancel removes the temp file and leaves the target alone":
    writeFile(ws / "up" / "keep.txt", "old")
    var s = beginUploadIn(ws, "up/keep.txt", 3, cmReplace, "c2")
    appendUpload(s.upload, 0, "ne")
    cancelUpload(s.upload)
    check parts(ws / "up").len == 0
    check readFile(ws / "up" / "keep.txt") == "old"
    var t = beginUploadIn(ws, "up/fresh.txt", 2, cmAsk, "c3")
    cancelUpload(t.upload)
    check not fileExists(ws / "up" / "fresh.txt") and parts(ws / "up").len == 0

  test "a taken name is reported, never overwritten without asking":
    writeFile(ws / "up" / "x.nim", "mine")
    let s = beginUploadIn(ws, "up/x.nim", 5, cmAsk, "d1")
    check s.clash == "file" and s.upload.part == ""
    check parts(ws / "up").len == 0 and readFile(ws / "up" / "x.nim") == "mine"
    check beginUploadIn(ws, "up/deep", 1, cmAsk, "d2").clash == "folder"
    # Taken between the start and the end: refused, the temp file is kept for cancel.
    var late = beginUploadIn(ws, "up/late.txt", 1, cmAsk, "d3")
    appendUpload(late.upload, 0, "n")
    writeFile(ws / "up" / "late.txt", "first")
    expect ExistsError: discard finishUpload(ws, late.upload)
    check readFile(ws / "up" / "late.txt") == "first"
    cancelUpload(late.upload)
    check parts(ws / "up").len == 0

  test "replace overwrites a file, never a folder":
    check upload("up/x.nim", "theirs", cmReplace).path == "up/x.nim"
    check readFile(ws / "up" / "x.nim") == "theirs"
    expect ExistsError: discard beginUploadIn(ws, "up/deep", 1, cmReplace, "e1")
    check dirExists(ws / "up" / "deep")

  test "keep both picks the next free name":
    check keepBothName("foo.nim", 2, false) == "foo (2).nim"
    check keepBothName("foo (2).nim", 3, false) == "foo (3).nim"
    check keepBothName("a.tar.gz", 2, false) == "a.tar (2).gz"
    check keepBothName(".gitignore", 2, false) == ".gitignore (2)"
    check keepBothName("Makefile", 4, false) == "Makefile (4)"
    check keepBothName("v1.2", 2, true) == "v1.2 (2)"
    check keepBothName("x (old)", 2, true) == "x (old) (2)"
    check keepBothName("x ()", 2, true) == "x () (2)"
    check upload("up/x.nim", "2", cmKeepBoth).path == "up/x (2).nim"
    check upload("up/x.nim", "3", cmKeepBoth).path == "up/x (3).nim"
    check upload("up/x (2).nim", "4", cmKeepBoth).path == "up/x (4).nim"
    check readFile(ws / "up" / "x.nim") == "theirs" and readFile(ws / "up" / "x (3).nim") == "3"
    check upload("up/deep", "f", cmKeepBoth).path == "up/deep (2)"   # a file beside the folder
    check fileExists(ws / "up" / "deep (2)") and dirExists(ws / "up" / "deep")
    # The free name was taken between the start and the end: the next one.
    var s = beginUploadIn(ws, "up/k.txt", 1, cmKeepBoth, "f1")
    check s.upload.rel == "up/k.txt"
    appendUpload(s.upload, 0, "k")
    writeFile(ws / "up" / "k.txt", "first")
    check finishUpload(ws, s.upload).path == "up/k (2).txt"
    check readFile(ws / "up" / "k (2).txt") == "k" and readFile(ws / "up" / "k.txt") == "first"

  test "dropped folders merge into existing ones":
    let f = prepareFolderIn(ws, "up/deep", cmAsk)
    check f.clash == "" and f.entry.path == "up/deep" and f.entry.isDir
    check prepareFolderIn(ws, "up/new/sub", cmAsk).entry.path == "up/new/sub"
    check dirExists(ws / "up" / "new" / "sub")
    check prepareFolderIn(ws, "up/x.nim", cmAsk).clash == "file"     # a file holds the name
    expect ExistsError: discard prepareFolderIn(ws, "up/x.nim", cmReplace)
    let k = prepareFolderIn(ws, "up/x.nim", cmKeepBoth)
    check k.entry.path == "up/x.nim (2)" and dirExists(ws / "up" / "x.nim (2)")
    check readFile(ws / "up" / "x.nim") == "theirs"

  test "copies stay inside the workspace and out of .git / .nimium":
    proc refusedUp(rel: string): bool =
      try:
        discard beginUploadIn(ws, rel, 1, cmKeepBoth, "g1")
        false
      except PathError: true
    proc refusedDir(rel: string): bool =
      try:
        discard prepareFolderIn(ws, rel, cmKeepBoth)
        false
      except PathError: true
    for rel in ["../outside/x.txt", outside / "x.txt", "up/../../evil.txt", "", ".",
                ".git/config", ".GIT/hooks/pre-commit", ".nimium/chats.json", "./.git/x"]:
      check refusedUp(rel)
    for rel in ["../outside/d", "", ".git", ".nimium/d", "up/../../evil"]:
      check refusedDir(rel)
    when defined(windows):
      check refusedUp("CON") and refusedUp("a.txt:stream") and refusedUp("dir. /x")
    expect ValueError: discard beginUploadIn(ws, "up/t.txt", 1, cmAsk, "../x")
    expect ValueError: discard beginUploadIn(ws, "up/t.txt", 1, cmAsk, "")
    check not fileExists(outside / "x.txt") and not fileExists(base / "evil.txt")
    check not dirExists(outside / "d") and not dirExists(base / "evil")
    check parts(ws).len == 0 and parts(ws / ".git").len == 0
    check upload("up/.github/ci.yml", "ok").path == "up/.github/ci.yml"  # only the top level
    if tryLink(outside, ws / "escape3", dir = true):
      check refusedUp("escape3/x.txt") and refusedDir("escape3/d")
      check not fileExists(outside / "x.txt")
      when defined(windows): discard execCmdEx("cmd /c rmdir \"" & ws / "escape3" & "\"")
      else: removeFile(ws / "escape3")

suite "copies inside the workspace":
  let cp = ws / "cp"
  createDir(cp / "src" / "sub")
  writeFile(cp / "src" / "x.nim", "x\n")
  writeFile(cp / "src" / "sub" / "y.nim", "y\n")
  writeFile(cp / "a.nim", "a\n")
  createDir(cp / "other")

  proc parts(dir: string): seq[string] =
    for kind, name in walkDir(dir, relative = true):
      if name.endsWith(PartSuffix): result.add name

  proc copy(src, dst: string; mode = cmAsk): CopyResult =
    copyEntryIn(ws, src, dst, mode, "k1")

  test "duplicate: a file or a whole folder beside the original, the next free name":
    let f = copy("cp/a.nim", "cp/a.nim", cmKeepBoth)
    check f.clash == "" and f.entry.path == "cp/a (2).nim" and not f.entry.isDir
    check readFile(cp / "a (2).nim") == "a\n" and readFile(cp / "a.nim") == "a\n"
    check copy("cp/a.nim", "cp/a.nim", cmKeepBoth).entry.path == "cp/a (3).nim"
    check copy("cp/a (2).nim", "cp/a (2).nim", cmKeepBoth).entry.path == "cp/a (4).nim"
    let d = copy("cp/src", "cp/src", cmKeepBoth)
    check d.entry.path == "cp/src (2)" and d.entry.isDir and d.leftOut == 0
    check readFile(cp / "src (2)" / "x.nim") == "x\n"
    check readFile(cp / "src (2)" / "sub" / "y.nim") == "y\n"
    check readFile(cp / "src" / "sub" / "y.nim") == "y\n"
    check parts(cp).len == 0

  test "copy and paste elsewhere: a taken name is asked about, replaced or kept":
    check copy("cp/a.nim", "cp/other/a.nim").entry.path == "cp/other/a.nim"
    check copy("cp/src", "cp/other/src").entry.path == "cp/other/src"
    check readFile(cp / "other" / "src" / "sub" / "y.nim") == "y\n"
    check copy("cp/a.nim", "cp/new/deeper/a.nim").entry.path == "cp/new/deeper/a.nim"
    writeFile(cp / "other" / "a.nim", "mine")
    check copy("cp/a.nim", "cp/other/a.nim").clash == "file"
    check readFile(cp / "other" / "a.nim") == "mine"
    check copy("cp/src", "cp/other/src").clash == "folder"
    check copy("cp/src", "cp/other/a.nim").clash == "file"
    let r = copy("cp/a.nim", "cp/other/a.nim", cmReplace)
    check r.replaced and r.entry.path == "cp/other/a.nim" and readFile(cp / "other" / "a.nim") == "a\n"
    expect ExistsError: discard copy("cp/a.nim", "cp/other/src", cmReplace)    # a folder
    expect ExistsError: discard copy("cp/src", "cp/other/a.nim", cmReplace)    # by a folder
    expect ValueError: discard copy("cp/a.nim", "cp/a.nim", cmReplace)
    check dirExists(cp / "other" / "src") and readFile(cp / "a.nim") == "a\n"
    check copy("cp/src", "cp/other/src", cmKeepBoth).entry.path == "cp/other/src (2)"
    check copy("cp/a.nim", "cp/other/a.nim", cmKeepBoth).entry.path == "cp/other/a (2).nim"
    check parts(cp / "other").len == 0

  test "a folder is never copied into itself; the paths stay inside":
    expect PathError: discard copy("cp/src", "cp/src/sub/src")
    expect PathError: discard copy("cp/src", "cp/src/src", cmKeepBoth)
    check not dirExists(cp / "src" / "sub" / "src") and parts(cp / "src" / "sub").len == 0
    check copy("cp/src/sub", "cp/src/sub2").entry.path == "cp/src/sub2"   # a sibling is fine
    for (src, dst) in [("cp/a.nim", "../outside/a.nim"), ("cp/a.nim", outside / "a.nim"),
                       ("cp/a.nim", ".git/a.nim"), ("cp/a.nim", ".nimium/a.nim"),
                       ("cp/a.nim", ""), ("", "cp/whole"), ("../outside/secret.txt", "cp/s.txt")]:
      expect PathError: discard copy(src, dst)
    expect IOError: discard copy("cp/missing.nim", "cp/m.nim")
    expect ValueError: discard copyEntryIn(ws, "cp/a.nim", "cp/t.nim", cmAsk, "../x")
    check not fileExists(outside / "a.nim") and not fileExists(ws / "cp" / "s.txt")

  test "links inside a folder are never followed":
    createDir(cp / "withlink")
    writeFile(cp / "withlink" / "plain.txt", "p")
    let link = cp / "withlink" / "out"
    if tryLink(outside, link, dir = true):
      let c = copy("cp/withlink", "cp/withlink", cmKeepBoth)
      check readFile(cp / "withlink (2)" / "plain.txt") == "p"
      expect PathError: discard copy("cp/withlink/out", "cp/out2")   # points outside
      when defined(windows):
        check c.leftOut == 1 and not symlinkExists(cp / "withlink (2)" / "out")
        let inLink = cp / "inlink"
        if tryLink(cp / "src", inLink, dir = true):
          expect IOError: discard copy("cp/inlink", "cp/inlink2")      # a link itself
          discard execCmdEx("cmd /c rmdir \"" & inLink & "\"")
      else:
        check c.leftOut == 0 and symlinkExists(cp / "withlink (2)" / "out")
        check expandSymlink(cp / "withlink (2)" / "out") == outside
        removeFile(cp / "withlink (2)" / "out")
      check readFile(outside / "secret.txt") == "secret"
      when defined(windows): discard execCmdEx("cmd /c rmdir \"" & link & "\"")
      else: removeFile(link)

  when not defined(windows):
    test "the execute bit comes along":
      writeFile(cp / "run.sh", "#!/bin/sh\n")
      setFilePermissions(cp / "run.sh", {fpUserRead, fpUserWrite, fpUserExec})
      check fpUserExec in getFilePermissions(ws / copy("cp/run.sh", "cp/run.sh", cmKeepBoth).entry.path)

suite "chunked saves":
  let dir = ws / "saves"
  createDir(dir)

  proc parts(): seq[string] =
    for kind, name in walkDir(dir, relative = true):
      if name.endsWith(PartSuffix): result.add name

  proc save(path, data: string; chunk = 3; tag = "s1"): FileStat =
    var u = beginSaveAt(path, data.len, tag)
    var off = 0
    while off < data.len:
      let n = min(chunk, data.len - off)
      appendUpload(u, off, data[off ..< off + n])
      off += n
    finishSave(u)

  test "the saved bytes take the file's place, with its new stat":
    let f = dir / "a.nim"
    writeFile(f, "old text\n")
    var u = beginSaveAt(f, 9, "s1")
    check parts() == @[".a.nim.s1" & PartSuffix]
    appendUpload(u, 0, "\xEF\xBB\xBFnew")   # the page sends the BOM itself
    expect IOError: discard finishSave(u)    # incomplete
    check readFile(f) == "old text\n"
    appendUpload(u, 6, "!\n\n")
    let s = finishSave(u)
    check readFile(f) == "\xEF\xBB\xBFnew!\n\n"
    check s.exists and s.size == 9 and s.mtime == statAt(f).mtime
    check parts().len == 0
    let t = readTextIn(ws, "saves/a.nim")
    check t.bom and t.text == "new!\n\n"

  test "a missing file is created; a folder is refused":
    discard save(dir / "fresh.txt", "made")
    check readFile(dir / "fresh.txt") == "made"
    discard save(dir / "empty.txt", "")
    check readFile(dir / "empty.txt") == ""
    createDir(dir / "sub")
    expect IOError: discard beginSaveAt(dir / "sub", 1, "s2")
    expect IOError: discard beginSaveAt(dir / "nofolder" / "x.txt", 1, "s3")
    expect ValueError: discard beginSaveAt(dir / "x.txt", 1, "../x")
    # The file was deleted while the chunks came in: the save creates it.
    writeFile(dir / "gone.txt", "x")
    var u = beginSaveAt(dir / "gone.txt", 2, "s4")
    appendUpload(u, 0, "ok")
    removeFile(dir / "gone.txt")
    discard finishSave(u)
    check readFile(dir / "gone.txt") == "ok" and parts().len == 0

  test "cancel leaves the file as it was":
    writeFile(dir / "keep.txt", "old")
    var u = beginSaveAt(dir / "keep.txt", 3, "s5")
    appendUpload(u, 0, "ne")
    cancelUpload(u)
    check readFile(dir / "keep.txt") == "old" and parts().len == 0

  test "a file with another hard link is written into":
    writeFile(dir / "linked.txt", "one")
    createHardlink(dir / "linked.txt", dir / "linked2.txt")
    discard save(dir / "linked.txt", "two")
    check readFile(dir / "linked.txt") == "two" and readFile(dir / "linked2.txt") == "two"
    check getFileInfo(dir / "linked.txt").linkCount == 2 and parts().len == 0

  test "a symlink is followed, and stays a link":
    writeFile(dir / "real.txt", "one")
    if tryLink(dir / "real.txt", dir / "link.txt", dir = false):
      discard save(dir / "link.txt", "two")
      check symlinkExists(dir / "link.txt") and readFile(dir / "real.txt") == "two"
      check parts().len == 0
      removeFile(dir / "link.txt")

  when defined(windows):
    test "Windows: the file's attributes are kept (ReplaceFileW)":
      let f = dir / "hidden.txt"
      writeFile(f, "one")
      const Hidden = 0x2'i32
      check setFileAttributesW(newWideCString(f), Hidden) != 0
      discard save(f, "two")
      check readFile(f) == "two" and (getFileAttributesW(newWideCString(f)) and Hidden) != 0

    test "Windows: a file open without delete sharing is written into":
      let f = dir / "busy.txt"
      writeFile(f, "one")
      let h = createFileW(newWideCString(f), GENERIC_READ,
                          FILE_SHARE_READ or FILE_SHARE_WRITE, nil, OPEN_EXISTING, 0, 0)
      check h != INVALID_HANDLE_VALUE
      try:
        discard save(f, "two")
      finally:
        discard closeHandle(h)
      check readFile(f) == "two" and parts().len == 0
  else:
    test "POSIX: the file's mode bits are kept":
      let f = dir / "run.sh"
      writeFile(f, "echo 1\n")
      setFilePermissions(f, {fpUserRead, fpUserWrite, fpUserExec, fpGroupRead, fpOthersRead})
      discard save(f, "echo 2\n")
      check readFile(f) == "echo 2\n"
      check getFilePermissions(f) == {fpUserRead, fpUserWrite, fpUserExec, fpGroupRead, fpOthersRead}

    test "POSIX: a file in a folder we can't write is written into":
      let sub = dir / "locked"
      createDir(sub)
      writeFile(sub / "f.txt", "one")
      setFilePermissions(sub, {fpUserRead, fpUserExec})
      try:
        # The temp file goes to the temp folder (root ignores the folder's
        # mode, and then it goes next to the file as usual).
        discard save(sub / "f.txt", "two", tag = "s6")
        check readFile(sub / "f.txt") == "two"
        check not fileExists(getTempDir() / ("nimium-save-s6" & PartSuffix))
      finally:
        setFilePermissions(sub, {fpUserRead, fpUserWrite, fpUserExec})

cleanup()
