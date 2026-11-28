## nimium/shell: matching a dropped item to a path the file manager has
## selected. No file manager is driven here (Reveal, and Finder's automation
## prompt, are checked by hand: see CHECKS.md), except Explorer's Desktop
## folders on Windows, which need no permission.
##
##   nim r tests/tshell.nim

import std/[os, times, unittest]
import ../src/nimium/shell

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

removeDir(base)
