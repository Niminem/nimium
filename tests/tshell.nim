## nimium/shell: matching a dropped item to a path the file manager has
## selected, and Open with Default App's rules. No file manager or app is
## driven here (Reveal, Finder's automation prompt and real default apps are
## checked by hand: see CHECKS.md), except Explorer's Desktop folders on
## Windows, which need no permission. On macOS and Linux the opener runs as
## a fake (tests/fakeopen.nim); Windows has no opener program
## (`ShellExecuteExW`). Links out of the workspace are `resolveInside`'s
## job, covered by tfiles.
##
##   nim r tests/tshell.nim

import std/[os, strutils, times, unittest]
when not defined(windows):
  import std/osproc  # compiles the fake opener
import ../src/nimium/[files, shell]

let base = getTempDir() / "nimium-tshell-" & $getCurrentProcessId()
removeDir(base)
createDir(base / "sel" / "Lib")
createDir(base / "desk")
writeFile(base / "sel" / "a.nim", "12345")
writeFile(base / "desk" / "notes.txt", "hi")
let t = fromUnix(1_700_000_000)
setLastModificationTime(base / "sel" / "a.nim", t)

proc item(name: string; size = 0'i64; mtime = 0.0; isDir = false): DroppedItem =
  DroppedItem(name: name, size: size, mtime: mtime, isDir: isDir)

suite "locate":
  let a = base / "sel" / "a.nim"
  let lib = base / "sel" / "Lib"

  test "a selected file matches by name, size and date":
    check locate(@[item("a.nim", 5, 1_700_000_000.0)], @[a], @[]) == @[a]
    check locate(@[item("a.nim", 5, 1_700_000_001.5)], @[a], @[]) == @[a]   # within 2 s
    check locate(@[item("a.nim", 5)], @[a], @[]) == @[a]                    # date unknown
    check locate(@[item("a.nim", 6, 1_700_000_000.0)], @[a], @[]) == @[""]  # other size
    check locate(@[item("a.nim", 5, 1_700_000_100.0)], @[a], @[]) == @[""]  # other date
    check locate(@[item("b.nim", 5)], @[a], @[]) == @[""]

  test "folders match by name and kind; trailing separators are ignored":
    check locate(@[item("Lib", isDir = true)], @[lib & "/"], @[]) == @[lib]
    check locate(@[item("Lib", isDir = true)], @[a], @[]) == @[""]
    check locate(@[item("a.nim", isDir = true)], @[a], @[]) == @[""]
    check locate(@[item("Lib", 0)], @[lib], @[]) == @[""]   # a file named like the folder

  test "names: case follows the platform":
    when defined(windows) or defined(macosx):
      check locate(@[item("A.NIM", 5)], @[a], @[]) == @[a]
    else:
      check locate(@[item("A.NIM", 5)], @[a], @[]) == @[""]

  test "several items, each found on its own; the Desktop folders count":
    let notes = base / "desk" / "notes.txt"
    check locate(@[item("notes.txt", 2), item("a.nim", 5), item("gone.txt", 1)],
                 @[a, base / "sel" / "missing.txt"], @[base / "nope", base / "desk"]) ==
          @[notes, a, ""]
    check locate(@[], @[a], @[]).len == 0

when defined(windows):
  suite "Explorer":
    test "the selection query runs and names the Desktop folders":
      let (selected, folders) = managerSelection()
      check folders.len == 2
      check dirExists(folders[0])
      for p in selected: check p.len > 0

suite "Open with Default App":
  let ws = base / "ws"
  createDir(ws / "docs")
  writeFile(ws / "docs" / "report.pdf", "%PDF")
  writeFile(ws / "notes.txt", "hi")
  writeFile(base / "outside.pdf", "%PDF")

  proc openErr(rel: string): string =
    ## The exception's type name, or "" if `rel` is a file to open.
    try:
      discard defaultAppTarget(ws, rel)
      ""
    except OpenError: "OpenError"
    except PathError: "PathError"

  test "workspace files resolve to their absolute path":
    check defaultAppTarget(ws, "docs/report.pdf") == expandFilename(ws / "docs" / "report.pdf")
    check defaultAppTarget(ws, "docs\\report.pdf") == expandFilename(ws / "docs" / "report.pdf")

  test "folders, missing files and paths outside the workspace are refused":
    check openErr("docs") == "OpenError"
    check openErr("") == "OpenError"        # the workspace itself
    check openErr("gone.pdf") == "OpenError"
    check openErr("../outside.pdf") == "PathError"
    check openErr("docs/../../outside.pdf") == "PathError"
    check openErr(base / "outside.pdf") == "PathError"

  test "programs and scripts may run when opened; documents don't":
    for name in ["setup.exe", "run.BAT", "tool.sh", "app.js", "Go.Command", "x.AppImage",
                 "launch.desktop", "s.py", "short.lnk"]:
      check runsWhenOpened(ws / name)
    writeFile(ws / "plain", "no extension")
    for name in ["report.pdf", "notes.txt", "a.nim", "photo.png", "plain"]:
      check not runsWhenOpened(ws / name)

  when defined(windows):
    test "Windows: PATHEXT counts too":
      let saved = getEnv("PATHEXT")
      putEnv("PATHEXT", ".COM;.EXE;.FOO;")
      check runsWhenOpened(ws / "thing.foo")
      check not runsWhenOpened(ws / "thing.bar")
      putEnv("PATHEXT", saved)
  else:
    test "macOS and Linux: any execute bit counts too":
      writeFile(ws / "tool", "#!/bin/sh")
      check not runsWhenOpened(ws / "tool")
      setFilePermissions(ws / "tool", {fpUserRead, fpUserWrite, fpUserExec})
      check runsWhenOpened(ws / "tool")
      setFilePermissions(ws / "tool", {fpUserRead, fpUserWrite, fpOthersExec})
      check runsWhenOpened(ws / "tool")

  test "the opener's exit codes become messages":
    check openFailure("xdg-open", 127) == "xdg-open was not found (it comes with xdg-utils)."
    check openFailure("/usr/bin/open", 127) == "open was not found."
    check "no default app" in openFailure("xdg-open", 4)
    check "no default app" in openFailure("open", 1)
    check "desktop environment" in openFailure("xdg-open", 3)
    check openFailure("xdg-open", 2) == "xdg-open failed (exit code 2)."

  when not defined(windows):
    # The fake opener (tests/fakeopen.nim), compiled once and copied under
    # the names that pick its behavior.
    let fakeDir = base / "fake"
    proc fake(mode: string): string =
      result = fakeDir / mode
      if fileExists(result): return
      let built = fakeDir / "opens"
      if not fileExists(built):
        createDir(fakeDir)
        let (output, code) = execCmdEx("nim c --hints:off --verbosity:0 -o:" & quoteShell(built) &
          " " & quoteShell(currentSourcePath.parentDir / "fakeopen.nim"))
        doAssert code == 0, output
      if mode != "opens": copyFileWithPermissions(built, result)

    proc opened(): string = readFile(fakeDir / "opened.log")

    test "POSIX: the path reaches the opener as one argument, whatever it holds":
      let odd = ws / "it's a \"$HOME\" & `x` ; %PATH% ^.pdf"
      writeFile(odd, "%PDF")
      runOpener(fake("opens"), odd)
      check opened() == odd

    test "POSIX: a failing opener raises with its message":
      expect OpenError:
        runOpener(fake("exit4"), ws / "notes.txt")
      try:
        runOpener(fake("exit4"), ws / "notes.txt")
      except OpenError as e:
        # The fake is named `exit4`, not `xdg-open` or `open`, so the message
        # is the generic one (the named ones: `openFailure` above).
        check e.msg == "exit4 failed (exit code 4)."
      expect OpenError:
        runOpener(base / "no-such-opener", ws / "notes.txt")

    test "POSIX: an opener that keeps running is left to run":
      let t0 = epochTime()
      runOpener(fake("slow"), ws / "notes.txt", waitMs = 1000)
      check epochTime() - t0 < 3.0
      check opened() == ws / "notes.txt"

removeDir(base)
