## nimium/nimcheck: the message parser, placing, and real `nim check` runs
## (needs `nim` on PATH, as every test does). No network, no Neel.
##
##   nim r tests/tnimcheck.nim

import std/[os, strutils, unittest, json, tables, times]
import ../src/nimium/[nimcheck, files]

const sample = """
/ws/a.nim(1, 12) Warning: imported and not used: 'strutils' [UnusedImport]
/ws/sub/lib.nim(1, 30) Error: undeclared identifier: 'undefinedThing'
candidates (edit distance, scope distance); see '--spellSuggest':
 (7, 6): 'defined'
/ws/a.nim(5, 4) Error: type mismatch
Expression: bar(3)
  [1] 3: int literal(3)

Expected one of (first mismatch at [position]):
[1] proc bar(s: string)

/ws/a.nim(3, 5) Hint: 'unused' is declared but not used [XDeclaredButNotUsed]
/ws/b.nim(7, 12) template/generic instantiation of `mapIt` from here
/nim/lib/pure/collections/sequtils.nim(1100, 25) Error: expression has no type
.........
Error: execution of an external program failed: 'cc'
"""

suite "parseMessages":
  let msgs = parseMessages(sample)

  test "every message, in order":
    check msgs.len == 6
    check msgs[0].severity == "warning"
    check msgs[0].file == "/ws/a.nim"
    check (msgs[0].line, msgs[0].col) == (1, 12)
    check msgs[0].text == "imported and not used: 'strutils' [UnusedImport]"

  test "continuation lines, trailing blank lines dropped":
    check msgs[1].text == "undeclared identifier: 'undefinedThing'\n" &
      "candidates (edit distance, scope distance); see '--spellSuggest':\n (7, 6): 'defined'"
    check msgs[2].text.startsWith("type mismatch\nExpression: bar(3)\n")
    check msgs[2].text.endsWith("[1] proc bar(s: string)")
    check "\n\nExpected one of" in msgs[2].text

  test "hints are single lines":
    check msgs[3].severity == "hint"
    check msgs[3].text == "'unused' is declared but not used [XDeclaredButNotUsed]"

  test "instantiation lines become the next message's trace":
    check msgs[4].trace.len == 1
    check msgs[4].trace[0].file == "/ws/b.nim"
    check (msgs[4].trace[0].line, msgs[4].trace[0].col) == (7, 12)
    check msgs[4].text == "expression has no type"   # the dots are not continuation

  test "messages without a location":
    check msgs[5].severity == "error"
    check msgs[5].file == ""
    check msgs[5].text == "execution of an external program failed: 'cc'"

  test "Windows paths, parentheses in paths, CRLF":
    let m = parseMessages("C:\\Program Files (x86)\\p\\a.nim(3, 7) Error: bad\r\nmore\r\n")
    check m.len == 1
    check m[0].file == "C:\\Program Files (x86)\\p\\a.nim"
    check (m[0].line, m[0].col) == (3, 7)
    check m[0].text == "bad\nmore"

  test "nothing to report":
    check parseMessages("").len == 0
    check parseMessages("CC: stdlib_system.nim\n....\n").len == 0

let base = getTempDir() / "nimium-tnimcheck-" & $getCurrentProcessId()
let ws = base / "ws"
createDir(ws / "sub")
let realWs = realPath(ws)   # macOS: /var/... is a link to /private/var/...

suite "placeMessages":
  proc msg(sev, file: string; line, col: int; text: string; trace: seq[Location] = @[]): Message =
    Message(severity: sev, file: file, line: line, col: col, text: text, trace: trace)

  test "errors where they are, warnings only in the checked file, no hints":
    let p = placeMessages(@[
      msg("error", realWs / "sub" / "lib.nim", 1, 30, "e1"),
      msg("warning", realWs / "sub" / "lib.nim", 2, 1, "w-imported"),
      msg("warning", realWs / "a.nim", 1, 12, "w1"),
      msg("hint", realWs / "a.nim", 3, 5, "h1"),
    ], ws, "a.nim")
    check p.len == 2
    check (p[0].severity, p[0].path, p[0].line, p[0].col, p[0].message) ==
      ("error", "sub/lib.nim", 1, 30, "e1")
    check (p[1].severity, p[1].path) == ("warning", "a.nim")

  test "outside the workspace: pinned to the innermost workspace trace line":
    let p = placeMessages(@[
      msg("error", "/nim/lib/sequtils.nim", 1100, 25, "no type", @[
        Location(file: realWs / "a.nim", line: 7, col: 12),
        Location(file: realWs / "sub" / "lib.nim", line: 4, col: 2),
        Location(file: "/nim/lib/system.nim", line: 9, col: 9)]),
    ], ws, "a.nim")
    check p.len == 1
    check (p[0].path, p[0].line, p[0].col) == ("sub/lib.nim", 4, 2)
    check p[0].message == "In sequtils.nim(1100, 25): no type"

  test "outside without a trace: errors on line 1, warnings dropped":
    let p = placeMessages(@[
      msg("error", "/elsewhere/x.nim", 3, 4, "boom"),
      msg("warning", "/elsewhere/x.nim", 5, 6, "meh"),
      msg("error", "", 0, 0, "no location"),
    ], ws, "sub/lib.nim")
    check p.len == 2
    check (p[0].path, p[0].line, p[0].col) == ("sub/lib.nim", 1, 1)
    check p[0].message == "/elsewhere/x.nim(3, 4): boom"
    check p[1].message == "no location"

suite "checkIn (runs nim)":
  writeFile(ws / "ok.nim", "echo 1\n")
  writeFile(ws / "sub" / "lib.nim", "proc foo*(x: int): int = x + undefinedThing\n")
  writeFile(ws / "a.nim", "import std/strutils\nimport sub/lib\nlet s = \"ééé\"; let y: int = \"x\"\necho foo(1)\n")
  writeFile(ws / "slow.nim",
    "import std/[strutils, sequtils, tables, json, os, times, strformat, sets, algorithm]\necho 1\n")

  test "a clean file":
    let r = checkIn(ws, "ok.nim")
    check r.status == "done"
    check r.exitCode == 0
    check r.problems.len == 0

  test "errors in the file and in an imported workspace file":
    let r = checkIn(ws, "a.nim")
    check r.status == "done"
    check r.exitCode != 0
    var seen: seq[string]
    for p in r.problems: seen.add p.severity & " " & p.path & " " & $p.line & ":" & $p.col
    check "error sub/lib.nim 1:30" in seen
    check "error a.nim 3:32" in seen        # byte column: "ééé" is 6 bytes
    check "warning a.nim 1:12" in seen      # unused import

  test "refusals":
    check checkIn(ws, "nope.nim").status == "error"
    writeFile(ws / "notes.txt", "hi")
    check checkIn(ws, "notes.txt").status == "error"
    expect PathError: discard checkIn(ws, "../outside.nim")

  test "files over MaxCheckedSize are skipped":
    writeFile(ws / "huge.nim", repeat("echo 1\n", MaxCheckedSize div 7 + 1))
    let r = checkIn(ws, "huge.nim")
    check r.status == "skipped" and "huge.nim" in r.message
    removeFile(ws / "huge.nim")

  test "timeout":
    let r = checkIn(ws, "slow.nim", timeoutMs = 1)
    check r.status == "timeout"

  test "a newer check of the same file cancels the older one":
    var t: Thread[string]
    var older {.global.}: CheckResult
    proc run(w: string) {.thread.} =
      {.cast(gcsafe).}: older = checkIn(w, "slow.nim")
    createThread(t, run, ws)
    sleep(150)
    let newer = checkIn(ws, "slow.nim")
    joinThread(t)
    check older.status == "cancelled"
    check newer.status == "done"
    check newer.exitCode == 0

suite "stamps":
  let sws = base / "stamps"
  createDir(sws / "src")
  createDir(sws / "nimcache")
  createDir(sws / ".hidden")
  writeFile(sws / "a.nim", "echo 1\n")
  writeFile(sws / "src" / "b.nim", "echo 2\n")
  writeFile(sws / "src" / "notes.txt", "not nim\n")
  writeFile(sws / "nimcache" / "c.nim", "skipped\n")
  writeFile(sws / ".hidden" / "d.nim", "skipped\n")
  writeFile(sws / "src" / "gen.nim", "ignored\n")
  writeFile(sws / ".gitignore", "src/gen.nim\n")

  proc touchLater(path, text: string) =
    ## Writes `text` with a modified time 10 s later than before, so the
    ## change shows whatever the file system's time resolution.
    let t = getLastModificationTime(path)
    writeFile(path, text)
    setLastModificationTime(path, t + initDuration(seconds = 10))

  test "the .nim files quick open would list":
    let s = nimStampsIn(sws)
    check s.len == 2
    check "a.nim" in s
    check "src/b.nim" in s
    check s["a.nim"].size == 7

  test "changed, added and deleted files":
    let before = nimStampsIn(sws)
    touchLater(sws / "a.nim", "echo 10\n")
    writeFile(sws / "src" / "new.nim", "echo 3\n")
    removeFile(sws / "src" / "b.nim")
    writeFile(sws / "src" / "notes.txt", "changed, but not nim\n")
    let ch = changedNimFiles(before, nimStampsIn(sws))
    check ch.changed == @["a.nim", "src/new.nim"]
    check ch.deleted == @["src/b.nim"]
    check changedNimFiles(before, before).changed.len == 0

  test "a stamp survives JSON":
    let s = fileStampIn(sws, "a.nim")
    check s.mtime > 0
    check s.toJson.toStamp == s
    check parseJson($s.toJson).toStamp == s
    check fileStampIn(sws, "nope.nim") == Missing
    check fileStampIn(sws, "../outside.nim") == Missing
    check newJString("x").toStamp == Missing

  test "kept problems are those whose files haven't changed":
    writeFile(sws / "src" / "b.nim", "echo 2\n")
    writeFile(sws / "c.nim", "echo 4\n")
    let a = fileStampIn(sws, "a.nim")
    let b = fileStampIn(sws, "src/b.nim")
    let c = fileStampIn(sws, "c.nim")
    let saved = %*{
      "checked": true,
      "problems": [
        {"severity": "error", "path": "a.nim", "line": 1, "col": 1, "message": "x", "source": "a.nim"},
        {"severity": "error", "path": "src/b.nim", "line": 1, "col": 1, "message": "y", "source": "a.nim"},
        {"severity": "error", "path": "c.nim", "line": 1, "col": 1, "message": "z", "source": "c.nim"},
        {"severity": "error", "path": "src/new.nim", "line": 1, "col": 1, "message": "no stamp", "source": "src/new.nim"},
        {"severity": "error", "path": "", "line": 1, "col": 1, "message": "no path", "source": "a.nim"}],
      "stamps": {"a.nim": a.toJson, "src/b.nim": b.toJson, "c.nim": c.toJson}}
    var kept = keptProblems(sws, saved)
    check kept["checked"].getBool
    check kept["problems"].len == 3
    check kept["stamps"].len == 3
    # b.nim changed: a.nim's problem in b.nim goes, its own stays.
    touchLater(sws / "src" / "b.nim", "echo 20\n")
    kept = keptProblems(sws, saved)
    check kept["problems"].len == 2
    check kept["problems"][0]["message"].getStr == "x"
    check "src/b.nim" notin kept["stamps"]
    # c.nim deleted, a.nim changed: nothing is left.
    removeFile(sws / "c.nim")
    touchLater(sws / "a.nim", "echo 100\n")
    kept = keptProblems(sws, saved)
    check kept["problems"].len == 0
    check not kept["checked"].getBool

  test "nothing kept, or something that isn't a list":
    for saved in [newJNull(), newJArray(), %*{"problems": 3}, %*{"problems": [], "stamps": 1}]:
      let kept = keptProblems(sws, saved)
      check kept["problems"].len == 0
      check not kept["checked"].getBool

removeDir(base)
