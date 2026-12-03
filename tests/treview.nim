## The baselines of nimium/review (reviewing Claude's edits). No network,
## no Neel, no Claude: edits are made by hand and noted through the same
## stream-json lines Claude Code sends.
##
##   nim r tests/treview.nim

import std/[os, strutils, unittest, json, times]
import ../src/nimium/[review, files]

let base = getTempDir() / "nimium-treview-" & $getCurrentProcessId()
let ws = base / "ws"
let outside = base / "outside"

var trashed: seq[string]
proc fakeTrash(root, rel: string) {.nimcall, gcsafe.} =
  {.cast(gcsafe).}: trashed.add rel
  removeFile(root / rel)

proc editLine(path: string; original: JsonNode; create = false): string =
  ## A `user` event as Claude Code sends it after an Edit (or a Write with `create`).
  var res = %*{"filePath": path, "structuredPatch": [], "userModified": false}
  res["originalFile"] = original
  if create: res["type"] = %"create"
  $(%*{"type": "user", "message": {"role": "user", "content": [
    {"type": "tool_result", "tool_use_id": "toolu_1", "content": "ok"}]},
    "tool_use_result": res})

proc claudeEdits(r: var Review; rel, newText: string): bool =
  ## Writes `newText` over the file as Claude would and notes the result.
  let path = ws / rel
  let old = if fileExists(path): %readFile(path).replace("\r\n", "\n") else: newJNull()
  createDir(path.parentDir)
  writeFile(path, newText)
  r.noteLine(editLine(path, old, create = old.kind == JNull))

proc touch(path: string) =
  ## Moves the modified time on, so the counts' cache sees the change.
  setLastModificationTime(path, getLastModificationTime(path) + initDuration(seconds = 2))

proc paths(list: seq[ReviewFile]): seq[string] =
  for f in list: result.add f.path

removeDir(base)
createDir(ws)
createDir(outside)

suite "lineCounts":
  test "counts lines added and removed":
    check lineCounts("a\nb\nc\n", "a\nb\nc\n") == (0, 0)
    check lineCounts("a\nb\nc\n", "a\nB\nc\n") == (1, 1)
    check lineCounts("a\nb\nc\n", "a\nb\nx\ny\nc\n") == (2, 0)
    check lineCounts("a\nb\nc\n", "c\n") == (0, 2)
    check lineCounts("", "a\nb\n") == (2, 0)
    check lineCounts("a\nb\n", "") == (0, 2)
    # A missing last line end changes that line.
    check lineCounts("a\nb", "a\nb\n") == (1, 1)
    # Moved lines: the shortest script, not a whole rewrite.
    check lineCounts("1\n2\n3\n4\n5\n", "2\n3\n4\n5\n1\n") == (1, 1)

  test "big rewrites are counted":
    var a, b: string
    for i in 0 ..< 3000:
      a.add "old " & $i & "\n"
      b.add "new " & $i & "\n"
    check lineCounts(a, b) == (3000, 3000)

suite "review":
  setup:
    removeDir(ws)
    createDir(ws)
    trashed = @[]

  test "an edit starts a review with the file before it":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "one\ntwo\nthree\n")
    check r.claudeEdits("a.nim", "one\nTWO\nthree\n")
    let list = r.listReview()
    check list.len == 1
    check list[0].path == "a.nim"
    check not list[0].created
    check (list[0].added, list[0].removed) == (1, 1)
    check list[0].rev == 1
    check r.baselineOf("a.nim").text == "one\ntwo\nthree\n"
    # Kept on disk: a new Review (a restart) has it too.
    var again = initReview(ws)
    check again.listReview().paths == @["a.nim"]
    check fileExists(ws / ".nimium" / "review" / "index.json")

  test "later edits pile up on the first baseline":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "one\ntwo\n")
    check r.claudeEdits("a.nim", "one\nTWO\n")
    check not r.claudeEdits("a.nim", "ONE\nTWO\n")
    check r.baselineOf("a.nim").text == "one\ntwo\n"
    let list = r.listReview()
    check (list[0].added, list[0].removed) == (2, 2)

  test "a file Write created":
    var r = initReview(ws)
    check r.claudeEdits("src/new.nim", "echo 1\necho 2\n")
    let list = r.listReview()
    check list.len == 1
    check list[0].path == "src/new.nim"
    check list[0].created
    check (list[0].added, list[0].removed) == (2, 0)
    check r.baselineOf("src/new.nim").text == ""

  test "an empty created file stays under review":
    var r = initReview(ws)
    check r.claudeEdits("empty.txt", "")
    check r.listReview().paths == @["empty.txt"]

  test "a file back at its baseline drops out":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "one\ntwo\n")
    check r.claudeEdits("a.nim", "one\nTWO\n")
    writeFile(ws / "a.nim", "one\r\ntwo\r\n")   # the user typed it back, with CRLF
    touch(ws / "a.nim")
    check r.listReview().len == 0
    expect ReviewError: discard r.baselineOf("a.nim")

  test "a file deleted on disk drops out":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "one\n")
    check r.claudeEdits("a.nim", "ONE\n")
    check r.claudeEdits("b.nim", "new\n")
    removeFile(ws / "a.nim")
    removeFile(ws / "b.nim")
    check r.listReview().len == 0

  test "the counts follow the file on disk":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "one\ntwo\n")
    check r.claudeEdits("a.nim", "one\nTWO\n")
    check r.listReview()[0].added == 1
    writeFile(ws / "a.nim", "one\nTWO\nthree\nfour\n")
    touch(ws / "a.nim")
    let f = r.listReview()[0]
    check (f.added, f.removed) == (3, 1)

  test "files outside the workspace, in .nimium and .git aren't reviewed":
    var r = initReview(ws)
    writeFile(outside / "x.txt", "new\n")
    check not r.noteLine(editLine(outside / "x.txt", %"old\n"))
    createDir(ws / ".git")
    writeFile(ws / ".git" / "config", "new\n")
    check not r.noteLine(editLine(ws / ".git" / "config", %"old\n"))
    check not r.claudeEdits(".nimium/layout.json", "{}")
    check r.listReview().len == 0

  test "files over 50 MB aren't reviewed":
    var r = initReview(ws)
    writeFile(ws / "small.txt", "new\n")
    check not r.noteLine(editLine(ws / "small.txt", %repeat('x', MaxTextFileSize + 1)))
    check r.listReview().len == 0

  test "other lines are skipped":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "x\n")
    check not r.noteLine("""{"type":"assistant","message":{"content":[]}}""")
    check not r.noteLine("not json \"originalFile\"")
    check not r.noteLine($(%*{"type": "user", "tool_use_result": "Error: \"originalFile\""}))
    check not r.noteLine($(%*{"type": "user", "tool_use_result": {"type": "text", "file": {"originalFile": "x"}}}))
    check not r.noteLine(editLine("a.nim", %"old"))   # not absolute
    check r.listReview().len == 0

  test "BOM and CRLF: baselines in \\n, Undo keeps the file's line ends and BOM":
    var r = initReview(ws)
    let path = ws / "w.txt"
    # Claude Code gives originalFile with `\n` and the BOM as U+FEFF.
    writeFile(path, "\xEF\xBB\xBFred\r\nGREEN\r\n")
    check r.noteLine(editLine(path, %"﻿red\ngreen\n"))
    check r.baselineOf("w.txt").text == "red\ngreen\n"
    let f = r.listReview()[0]
    check (f.added, f.removed) == (1, 1)
    r.undoFile("w.txt", fakeTrash)
    check readFile(path) == "\xEF\xBB\xBFred\r\ngreen\r\n"
    # A Write left the file LF and without a BOM: Undo keeps it so.
    writeFile(path, "red\nBLUE\n")
    check r.noteLine(editLine(path, %"﻿red\ngreen\n"))
    r.undoFile("w.txt", fakeTrash)
    check readFile(path) == "red\ngreen\n"
    check r.listReview().len == 0

  test "keep file and keep all":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "1\n")
    writeFile(ws / "b.nim", "1\n")
    check r.claudeEdits("a.nim", "2\n")
    check r.claudeEdits("b.nim", "2\n")
    check r.claudeEdits("c.nim", "new\n")
    r.keepFile("a.nim")
    check r.listReview().paths == @["b.nim", "c.nim"]
    check readFile(ws / "a.nim") == "2\n"
    expect ReviewError: r.keepFile("a.nim")
    r.keepAll()
    check r.listReview().len == 0
    check readFile(ws / "b.nim") == "2\n"
    check fileExists(ws / "c.nim")
    # The baselines are gone from disk.
    var left = 0
    for f in walkFiles(ws / ".nimium" / "review" / "*.txt"): inc left
    check left == 0

  test "undo file: changed files get their baseline, created ones go to the trash":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "one\ntwo\n")
    check r.claudeEdits("a.nim", "one\nTWO\n")
    check r.claudeEdits("sub/new.nim", "new\n")
    r.undoFile("a.nim", fakeTrash)
    check readFile(ws / "a.nim") == "one\ntwo\n"
    r.undoFile("sub/new.nim", fakeTrash)
    check trashed == @["sub/new.nim"]
    check not fileExists(ws / "sub" / "new.nim")
    check r.listReview().len == 0

  test "undo all, the user's later typing included":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "one\n")
    check r.claudeEdits("a.nim", "ONE\n")
    check r.claudeEdits("b.nim", "new\n")
    writeFile(ws / "a.nim", "ONE\nmine\n")
    check r.undoAll(fakeTrash).len == 0
    check readFile(ws / "a.nim") == "one\n"
    check not fileExists(ws / "b.nim")
    check r.listReview().len == 0

  test "undo all goes on past a failure":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "one\n")
    check r.claudeEdits("a.nim", "ONE\n")
    check r.claudeEdits("b.nim", "new\n")
    proc failingTrash(root, rel: string) {.nimcall, gcsafe.} =
      raise newException(IOError, "no trash here")
    let errors = r.undoAll(failingTrash)
    check errors.len == 1
    check "b.nim" in errors[0]
    check readFile(ws / "a.nim") == "one\n"
    check r.listReview().paths == @["b.nim"]

  test "a per-change keep sets a new baseline":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "1\n2\n3\n")
    check r.claudeEdits("a.nim", "1\nTWO\n3\nfour\n")
    check r.listReview()[0].rev == 1
    r.setBaseline("a.nim", "1\nTWO\n3\n")
    let f = r.listReview()[0]
    check f.rev == 2
    check (f.added, f.removed) == (1, 0)
    check r.baselineOf("a.nim").text == "1\nTWO\n3\n"
    # The last change kept too: back at the baseline, so out of the review.
    r.setBaseline("a.nim", "1\r\nTWO\r\n3\r\nfour\r\n")
    check r.listReview().len == 0

  test "a per-change keep in a created file makes it a changed one":
    var r = initReview(ws)
    check r.claudeEdits("n.nim", "a\nb\n")
    r.setBaseline("n.nim", "a\n")
    let f = r.listReview()[0]
    check not f.created
    r.undoFile("n.nim", fakeTrash)
    check trashed.len == 0
    check readFile(ws / "n.nim") == "a\n"

  test "moves and renames take the review along":
    var r = initReview(ws)
    writeFile(ws / "a.nim", "1\n")
    check r.claudeEdits("a.nim", "2\n")
    check r.claudeEdits("src/x.nim", "x\n")
    check r.claudeEdits("src/deep/y.nim", "y\n")
    check r.claudeEdits("srcs.nim", "s\n")
    moveFile(ws / "a.nim", ws / "b.nim")
    r.moveReview("a.nim", "b.nim", isDir = false)
    moveDir(ws / "src", ws / "lib")
    r.moveReview("src", "lib", isDir = true)
    check r.listReview().paths == @["b.nim", "lib/x.nim", "lib/deep/y.nim", "srcs.nim"]
    check r.baselineOf("b.nim").text == "1\n"
    var again = initReview(ws)
    check again.listReview().paths == @["b.nim", "lib/x.nim", "lib/deep/y.nim", "srcs.nim"]

  when defined(windows) or defined(macosx):
    test "paths match without case":
      var r = initReview(ws)
      writeFile(ws / "Readme.md", "a\n")
      check r.claudeEdits("Readme.md", "b\n")
      check not r.noteLine(editLine(ws / "README.md", %"b\n"))
      check r.baselineOf("readme.md").text == "a\n"

removeDir(base)
