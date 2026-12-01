## nimium/suggest: the answer parser and helpers, and real nimsuggest runs
## in a temporary workspace (needs `nim` and `nimsuggest`, as installed with
## Nim). Timeouts and crashes use a fake nimsuggest (tests/fakesuggest.nim,
## compiled here, so they run on every OS). No network, no Neel.
##
##   nim r tests/tsuggest.nim

import std/[os, osproc, strutils, unittest, times, sequtils]
import ../src/nimium/[suggest, files, outside]

suite "parsing":
  test "a def line, doc unescaped, column made 1-based":
    var s: Suggestion
    check parseSuggestion("def\tskProc\tjsproxy.jsSend\tproc (p: JsProxy, name: string){.gcsafe.}\t" &
      "/pk/neel.nim\t605\t6\t\"Sends `name`.\\x0A\\\"quoted\\\" \\\\ done\"\t100\r", s)
    check s.section == "def"
    check s.kind == "skProc"
    check s.name == "jsproxy.jsSend"
    check s.file == "/pk/neel.nim"
    check (s.line, s.col) == (605, 7)
    check s.doc == "Sends `name`.\n\"quoted\" \\ done"
    check s.quality == 100
    check s.heading == "proc jsSend(p: JsProxy, name: string){.gcsafe.}"

  test "banner and unknown lines are skipped":
    let lines = ["usage: sug|con|def|use|dus|chk|mod|highlight|outline|known|project file.nim[;dirtyfile.nim]:line:col",
                 "type 'quit' to quit",
                 "def\tskLet\tm.win\tOption[Window]\t/a.nim\t46\t8\t\"\"\t100",
                 "def\tskLet\tbroken\tx\t/a.nim\tnotanumber\t8\t\"\"\t100"]
    let got = parseAnswer(lines)
    check got.len == 1
    check got[0].heading == "let win: Option[Window]"
    check got[0].doc == ""

  test "the prompt in front of a line (nimsuggest on Windows)":
    check stripPrompt("> def\tskProc\tm.p\r") == "def\tskProc\tm.p"
    check stripPrompt("> ") == ""
    check stripPrompt("> > ") == ""
    check stripPrompt("\r") == ""
    check stripPrompt("def\tskLet\tm.x") == "def\tskLet\tm.x"
    var s: Suggestion
    check parseSuggestion(stripPrompt("> def\tskLet\tm.win\tint\t/a.nim\t46\t8\t\"\"\t100"), s)

  test "a sug line: the trailing match kind is ignored":
    var s: Suggestion
    check parseSuggestion("sug\tskMacro\texpose.expose\tmacro (def: untyped): untyped\t" &
      "/pk/expose.nim\t12\t6\t\"\"\t50\tPrefix", s)
    check s.section == "sug"
    check s.quality == 50
    check s.heading == "macro expose(def: untyped): untyped"

  test "blank lines where a statement starts":
    let text = "proc p() =\n  echo o.count\n  \n\nfoo(a,\n   \n  x\r\n\r\n"
    check blankStatementAt(text, 3, 3)       # indented blank line after a statement
    check blankStatementAt(text, 3, 1)
    check blankStatementAt(text, 4, 1)       # empty line, the line above is blank too
    check not blankStatementAt(text, 6, 4)   # after `foo(a,`: inside the call
    check not blankStatementAt(text, 7, 3)   # not blank
    check blankStatementAt(text, 8, 1)       # CRLF
    check not blankStatementAt(text, 3, 9)   # past the line's end
    check not blankStatementAt(text, 20, 1)
    check blankStatementAt("", 1, 1)

  test "headings":
    check formatHeading("skMacro", "neel.startApp", "macro (args: varargs[untyped]): untyped") ==
      "macro startApp(args: varargs[untyped]): untyped"
    check formatHeading("skType", "m.Window", "object") == "type Window = object"
    check formatHeading("skConst", "m.Port", "int") == "const Port: int"
    check formatHeading("skModule", "strutils", "") == "module strutils"
    check formatHeading("skField", "m.Obj.x", "int") == "field x: int"

  test "command lines quote paths and use 0-based columns":
    check commandLine("def", "C:\\ws\\a.nim", "", 3, 1) == "def \"C:\\ws\\a.nim\":3:0"
    check commandLine("sug", "/ws/a b.nim", "/tmp/1_a b.nim", 10, 7) ==
      "sug \"/ws/a b.nim\";\"/tmp/1_a b.nim\":10:6"
    expect ValueError:
      discard commandLine("def", "/ws/a\"b.nim", "", 1, 1)

  test "the project stays for its folder and for files outside the workspace":
    # Normalized like the real paths (`\` on Windows), as `parentDir` returns them.
    proc n(p: string): string = normalizedPath(p)
    let ws = n"/ws"
    check chooseProject("", n"/ws/src/a.nim", ws) == n"/ws/src/a.nim"
    check chooseProject(n"/ws/src/a.nim", n"/ws/src/sub/b.nim", ws) == n"/ws/src/a.nim"
    check chooseProject(n"/ws/src/a.nim", n"/nim/lib/system.nim", ws) == n"/ws/src/a.nim"
    check chooseProject(n"/ws/src/a.nim", n"/ws/tests/t.nim", ws) == n"/ws/tests/t.nim"
    check chooseProject(n"/ws/src/sub/b.nim", n"/ws/src/a.nim", ws) == n"/ws/src/a.nim"

  test "display names":
    check displayName("/nim/lib/pure/strutils.nim", "/nim/lib") == "lib/pure/strutils.nim"
    check displayName("C:\\nim\\lib\\system.nim", "C:\\nim\\lib\\") == "lib/system.nim"
    check displayName("/h/.nimble/pkgs2/neel-2.2.0-2a98e5e272c8316a93569f264a78e79c44cbb65b/neel/server.nim",
                      "/nim/lib") == "neel-2.2.0/neel/server.nim"
    check displayName("/h/.nimble/pkgs/jester-0.6.0/jester.nim", "") == "jester-0.6.0/jester.nim"
    check displayName("/elsewhere/x.nim", "/nim/lib") == "/elsewhere/x.nim"

# --- real nimsuggest ---------------------------------------------------------------

let ws = getTempDir() / "tsuggest-" & $getCurrentProcessId()
removeDir(ws)
createDir(ws / "sub")
createDir(ws / "other")
writeFile(ws / "a.nim", """import b

proc double*(x: int): int =
  ## Doubles `x`.
  x * 2

echo double(bar())
""")
writeFile(ws / "b.nim", "proc bar*(): int = 1\n")
writeFile(ws / "sub" / "c.nim", "import ../b\necho bar()\n")
writeFile(ws / "other" / "d.nim", "import ../b\necho bar()\n")
writeFile(ws / "e.nim", """type Obj* = object
  count*: int
  name: string

proc grow*(o: var Obj) = inc o.count
proc greet*(o: Obj): string = "hi " & o.name

var o = Obj()
echo o.count
""")

# A fake nimsuggest (tests/fakesuggest.nim), compiled once on first use and
# copied under the names that pick its behavior.
let fakeDir = ws / "fake"

proc fake(mode: string): string =
  result = fakeDir / addFileExt(mode, ExeExt)
  if fileExists(result): return
  let built = fakeDir / addFileExt("answers", ExeExt)
  if not fileExists(built):
    createDir(fakeDir)
    let (output, code) = execCmdEx("nim c --hints:off --verbosity:0 -o:" & quoteShell(built) &
      " " & quoteShell(currentSourcePath.parentDir / "fakesuggest.nim"))
    doAssert code == 0, output
  if mode != "answers": copyFileWithPermissions(built, result)

proc fakeStarts(): int =
  ## How often a fake has started so far.
  if fileExists(fakeDir / "starts.log"):
    result = readFile(fakeDir / "starts.log").splitLines.countIt(it == "start")

proc waitFor(cond: proc (): bool; ms = 3000): bool =
  let deadline = epochTime() + ms / 1000
  while epochTime() < deadline:
    if cond(): return true
    sleep(50)
  cond()

suite "nimsuggest":
  teardown: resetSuggest()

  test "def in the workspace: location, heading, doc":
    let r = askIn(ws, "a.nim", "def", 7, 6)   # echo double(...): on `double`
    check r.status == "done"
    check r.suggestions.len == 1
    let s = r.suggestions[0]
    check s.path == "a.nim"
    check (s.line, s.col) == (3, 6)
    check s.heading.startsWith("proc double(x: int): int")
    check s.doc == "Doubles `x`."
    check s.display == ""

  test "def of an imported proc and of the stdlib, which becomes readable":
    let r = askIn(ws, "a.nim", "def", 7, 13)  # bar
    check r.status == "done"
    check r.suggestions.len == 1 and r.suggestions[0].path == "b.nim"
    let e = askIn(ws, "a.nim", "def", 7, 1)   # echo
    check e.status == "done"
    check e.suggestions.len >= 1
    let s = e.suggestions[0]
    check s.path == ""
    check s.display.startsWith("lib/")
    check isAllowedOutside(s.file)
    check readTextAt(s.file).text.len > 0
    # Asking inside that file keeps the project and works.
    let inner = askExternal(ws, s.file, "def", s.line, s.col)
    check inner.status == "done"
    expect PathError:
      discard askExternal(ws, ws / "b.nim", "def", 1, 6)

  test "unsaved text is used instead of the file":
    let text = readFile(ws / "a.nim") & "proc triple(x: int): int = x * 3\necho triple(1)\n"
    let r = askIn(ws, "a.nim", "def", 9, 6, text, dirty = true)
    check r.status == "done"
    check r.suggestions.len == 1
    check r.suggestions[0].path == "a.nim"
    check r.suggestions[0].line == 8
    # Without it, the saved file has no such line.
    check askIn(ws, "a.nim", "def", 9, 6).suggestions.len == 0
    check toSeq(walkFiles(dirtyDir() / "*")).len == 0

  test "sug after a dot: fields and procs that take it, filtered by the prefix":
    proc names(r: SuggestResult): seq[string] =
      for s in r.suggestions: result.add s.name
    let text = readFile(ws / "e.nim") & "o.\n"
    let r = askIn(ws, "e.nim", "sug", 10, 3, text, dirty = true)
    check r.status == "done"
    let all = names(r)
    for n in ["count", "name", "e.grow", "e.greet"]:   # fields come unqualified
      check n in all
    check r.suggestions.allIt(it.section == "sug")
    let field = r.suggestions.filterIt(it.name == "count")[0]
    check field.kind == "skField" and field.path == "e.nim" and field.line == 2
    # Entries from the stdlib don't make their files readable (only `def` does).
    let outside = r.suggestions.filterIt(it.path == "")
    check outside.len > 0
    check outside.allIt(it.display.len > 0 and not isAllowedOutside(it.file))
    # A prefix filters on nimsuggest's side.
    let gr = askIn(ws, "e.nim", "sug", 10, 5, text.replace("o.\n", "o.gr\n"), dirty = true)
    check gr.status == "done"
    check "e.grow" in names(gr) and "e.greet" in names(gr)
    check "count" notin names(gr)

  test "sug sees unsaved procs, and a bare prefix lists what's in scope":
    let text = readFile(ws / "e.nim") & "proc grind*(o: Obj) = discard\no.gri\n"
    let r = askIn(ws, "e.nim", "sug", 11, 6, text, dirty = true)
    check r.status == "done"
    check r.suggestions.anyIt(it.name == "e.grind" and it.line == 10)
    let bare = askIn(ws, "e.nim", "sug", 10, 3, readFile(ws / "e.nim") & "Ob\n", dirty = true)
    check bare.status == "done"
    check bare.suggestions.anyIt(it.name == "e.Obj" and it.kind == "skType")
    check not bare.suggestions.anyIt(it.name == "count")

  test "sug on a blank line lists the scope, not the last dot expression's members":
    let text = readFile(ws / "e.nim") & "proc q(param: int) =\n  let local = 1\n  echo o.count\n  \n"
    let r = askIn(ws, "e.nim", "sug", 13, 3, text, dirty = true)
    check r.status == "done"
    check r.suggestions.anyIt(it.name == "local") and r.suggestions.anyIt(it.name == "param")
    check r.suggestions.anyIt(it.name == "e.Obj")
    check not r.suggestions.anyIt(it.name == "count")
    # The same on the saved file: the placeholder goes into a copy.
    writeFile(ws / "f.nim", text)
    let saved = askIn(ws, "f.nim", "sug", 13, 3)
    check saved.suggestions.anyIt(it.name == "local")
    check readFile(ws / "f.nim") == text

  test "one process per project folder":
    check askIn(ws, "sub/c.nim", "def", 2, 6).status == "done"
    let first = suggestPid()
    check first != 0
    check askIn(ws, "sub/c.nim", "def", 2, 6).suggestions[0].path == "b.nim"
    check suggestPid() == first
    check askIn(ws, "a.nim", "def", 7, 13).status == "done"   # outside sub/: restart
    let second = suggestPid()
    check second notin [0, first]
    check askIn(ws, "other/d.nim", "def", 2, 6).status == "done"  # a.nim's folder: same
    check suggestPid() == second

  test "stops after the idle time and past the memory cap":
    check askIn(ws, "b.nim", "def", 1, 6, opts = SuggestOptions(idleMs: 300)).status == "done"
    check suggestPid() != 0
    check waitFor(proc (): bool = suggestPid() == 0)
    let r = askIn(ws, "b.nim", "def", 1, 6, opts = SuggestOptions(maxMemory: 1))
    check r.status == "done" and r.suggestions.len == 1
    check waitFor(proc (): bool = suggestPid() == 0)

  test "shutdown stops it, and later questions are refused":
    check askIn(ws, "b.nim", "def", 1, 6).status == "done"
    stopSuggest()
    check suggestPid() == 0
    check askIn(ws, "b.nim", "def", 1, 6).status == "stopped"

  test "errors: no nimsuggest, paths outside, no answer":
    let r = askIn(ws, "b.nim", "def", 1, 6,
                  opts = SuggestOptions(nimsuggestPath: ws / "missing-nimsuggest"))
    check r.status == "error"
    expect PathError:
      discard askIn(ws, "../x.nim", "def", 1, 1)
    let t = askIn(ws, "b.nim", "def", 1, 6,
                  opts = SuggestOptions(nimsuggestPath: fake("silent"), startMs: 500))
    check t.status == "timeout"
    check suggestPid() == 0

  test "a crash on a file outside the project asks once more with that file":
    # `answers` crashes, like nimsuggest on `sug` for some files outside its
    # project, when asked about any file but its project.
    let opts = SuggestOptions(nimsuggestPath: fake("answers"))
    let before = fakeStarts()
    check askIn(ws, "a.nim", "sug", 1, 1, opts = opts).status == "done"
    check fakeStarts() == before + 1
    # other/d.nim is below a.nim's folder, so it goes to a.nim's process,
    # which crashes; the retry starts one with d.nim as the project.
    let r = askIn(ws, "other/d.nim", "sug", 1, 1, opts = opts)
    check r.status == "done"
    check r.suggestions.len == 1 and r.suggestions[0].path == "other/d.nim"
    check fakeStarts() == before + 2
    check suggestPid() != 0
    # The next question about it stays with that process.
    check askIn(ws, "other/d.nim", "sug", 2, 1, opts = opts).status == "done"
    check fakeStarts() == before + 2
    # A crash on the project itself is reported, not retried.
    resetSuggest()
    let e = askIn(ws, "b.nim", "sug", 1, 1,
                  opts = SuggestOptions(nimsuggestPath: fake("crashes")))
    check e.status == "error" and e.message.startsWith("nimsuggest exited")
    check fakeStarts() == before + 3

removeDir(ws)
