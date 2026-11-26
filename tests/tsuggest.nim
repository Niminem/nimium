## nimium/suggest: the answer parser and helpers, and real nimsuggest runs
## in a temporary workspace (needs `nim` and `nimsuggest`, as installed with
## Nim). No network, no Neel.
##
##   nim r tests/tsuggest.nim

import std/[os, strutils, unittest, times, sequtils]
import ../src/nimium/[suggest, files]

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
    let ws = "/ws"
    check chooseProject("", "/ws/src/a.nim", ws) == "/ws/src/a.nim"
    check chooseProject("/ws/src/a.nim", "/ws/src/sub/b.nim", ws) == "/ws/src/a.nim"
    check chooseProject("/ws/src/a.nim", "/nim/lib/system.nim", ws) == "/ws/src/a.nim"
    check chooseProject("/ws/src/a.nim", "/ws/tests/t.nim", ws) == "/ws/tests/t.nim"
    check chooseProject("/ws/src/sub/b.nim", "/ws/src/a.nim", ws) == "/ws/src/a.nim"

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
    check isPointedTo(s.file)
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
    when not defined(windows):
      let fake = ws / "silent.sh"
      writeFile(fake, "#!/bin/sh\nexec sleep 30\n")
      setFilePermissions(fake, {fpUserRead, fpUserWrite, fpUserExec})
      let t = askIn(ws, "b.nim", "def", 1, 6,
                    opts = SuggestOptions(nimsuggestPath: fake, startMs: 500))
      check t.status == "timeout"
      check suggestPid() == 0

removeDir(ws)
