## nimium/haiku without a real Claude Code: the lean call's arguments, its
## working folder (outside the workspace), its environment, streamed text,
## cancel, the timeout and the errors, against a fake claude
## (tests/fakehaiku.nim, compiled here, so it runs on every OS); and the
## names Tidy gathers (`nimDeclNames`, `workspaceNames`). No network, no
## tokens.
##
##   nim r tests/thaiku.nim

import std/[os, osproc, json, locks, sequtils, strutils, times, unittest]
import ../src/nimium/[claude, haiku]

# The fakes live in tests/ (gitignored), not in the OS temp folder.
let work = currentSourcePath.parentDir / "thaiku-work-" & $getCurrentProcessId()
createDir(work)

proc fake(mode: string): string =
  result = work / addFileExt(mode, ExeExt)
  if fileExists(result): return
  let built = work / addFileExt("haikuok", ExeExt)
  if not fileExists(built):
    let (output, code) = execCmdEx("nim c --hints:off --verbosity:0 --nimcache:" &
      quoteShell(work / "nimcache") & " -o:" & quoteShell(built) & " " &
      quoteShell(currentSourcePath.parentDir / "fakehaiku.nim"))
    doAssert code == 0, output
  if mode != "haikuok": copyFileWithPermissions(built, result)

proc report(mode: string): JsonNode =
  parseJson(readFile(work / mode & ".report.json"))

type Push = tuple[id, text: string; done: bool; error, kind: string]

var
  pushLock: Lock
  pushes: seq[Push]
initLock(pushLock)

proc sink(ctx: int; id, text: string; done: bool; error, errorKind: string) {.nimcall, gcsafe.} =
  withLock pushLock:
    {.cast(gcsafe).}: pushes.add (id, text, done, error, errorKind)

proc pushesOf(id: string): seq[Push] =
  withLock pushLock:
    for p in pushes:
      if p.id == id: result.add p

proc waitFor(id: string; timeout = 10.0; done = true): seq[Push] =
  ## The pushes for `id` once its last one came (or, `done` false, its first).
  let deadline = epochTime() + timeout
  while epochTime() < deadline:
    result = pushesOf(id)
    if result.len > 0 and (not done or result[^1].done): return
    sleep 10
  result = pushesOf(id)

proc textOf(list: seq[Push]): string =
  for p in list: result.add p.text

let callDir = work / "calls"
let opts = proc (mode: string; timeoutMs = 0): HaikuOptions =
  HaikuOptions(claudePath: fake(mode), workDir: callDir, timeoutMs: timeoutMs)

suite "the lean call":
  test "arguments: Haiku, low effort, our system prompt, no tools, no transcript":
    let a = haikuArgs("Be brief.")
    check a[0] == "-p"
    check "--model haiku" in a.join(" ")
    check "--effort low" in a.join(" ")
    check "--effort medium" in haikuArgs("Be brief.", TidyEffort).join(" ")
    check a[a.find("--system-prompt") + 1] == "Be brief."
    check a[a.find("--tools") + 1] == ""
    for flag in ["--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence",
                 "--include-partial-messages", "--verbose"]:
      check flag in a
    check "--input-format stream-json" in a.join(" ")
    check "--output-format stream-json" in a.join(" ")

  test "streamed text arrives in batches, then done; the message is one user line on stdin":
    haikuStart("ok-1", hkSpeak, SpeakPrompt, speakMessage("Hello there."), sink, 7, opts("haikuok"))
    let got = waitFor("ok-1")
    check got.len >= 2           # the deltas come 80 ms apart: more than one push
    check got[^1].done
    check got[^1].error == ""
    check got.textOf == "Echo: <reply>\nHello there.\n</reply>"
    let r = report("haikuok")
    check r["lines"].getInt == 1  # one stream-json line, and stdin closed (the fake read to its end)
    check r["content"].getStr == speakMessage("Hello there.")
    var args: seq[string]
    for a in r["args"]: args.add a.getStr
    check args == haikuArgs(SpeakPrompt)

  test "the answer without deltas comes from the result":
    haikuStart("nodelta-1", hkSpeak, SpeakPrompt, "plain", sink, 0, opts("haikunodelta"))
    let got = waitFor("nodelta-1")
    check got.textOf == "Echo: plain"
    check got[^1].done and got[^1].error == ""

  test "working folder: Nimium's own, outside the workspace":
    check report("haikuok")["cwd"].getStr.normalizedPath == callDir.normalizedPath
    let def = haikuWorkDir()
    check def == getTempDir() / "nimium-haiku"
    check not def.isRelativeTo(currentSourcePath.parentDir.parentDir) or
          getTempDir().isRelativeTo(currentSourcePath.parentDir.parentDir)  # a TEMP moved into the repo

suite "environment":
  let markers = ["CLAUDECODE", "CLAUDE_AGENT_SDK_VERSION"]
  var saved: seq[(string, string)]
  for m in markers:
    if existsEnv(m): saved.add (m, getEnv(m))
  let savedKey = getEnv("ANTHROPIC_API_KEY")

  test "started by a Claude app: no CLAUDE* or ANTHROPIC* variable reaches the call":
    putEnv("CLAUDECODE", "1")
    putEnv("ANTHROPIC_API_KEY", "test-key")
    haikuStart("env-1", hkTidy, TidyPrompt, "x", sink, 0, opts("haikuok"))
    check waitFor("env-1")[^1].done
    let r = report("haikuok")
    check not r["apiKey"].getBool
    check not r["claudeCode"].getBool
    check r["path"].getBool
    var args: seq[string]
    for a in r["args"]: args.add a.getStr
    check args == haikuArgs(TidyPrompt, TidyEffort)   # Tidy thinks a little

  test "started from a terminal: the whole environment, as for a chat":
    for m in markers: delEnv(m)
    putEnv("ANTHROPIC_API_KEY", "test-key")
    haikuStart("env-2", hkTidy, TidyPrompt, "x", sink, 0, opts("haikuok"))
    check waitFor("env-2")[^1].done
    check report("haikuok")["apiKey"].getBool

  for m in markers: delEnv(m)
  for (k, v) in saved: putEnv(k, v)
  if savedKey.len > 0: putEnv("ANTHROPIC_API_KEY", savedKey) else: delEnv("ANTHROPIC_API_KEY")

suite "cancel, timeout, errors":
  test "cancel kills the call at once":
    haikuStart("slow-1", hkSpeak, SpeakPrompt, "x", sink, 0, opts("haikuslow"))
    check waitFor("slow-1", done = false).len > 0   # its first words came
    let t0 = epochTime()
    haikuCancel("slow-1")
    let got = waitFor("slow-1")
    check got[^1].done
    check got[^1].kind == "cancelled"
    check epochTime() - t0 < 3

  test "a new call of the same kind cancels the old one; another kind doesn't":
    haikuStart("slow-2", hkSpeak, SpeakPrompt, "x", sink, 0, opts("haikuslow"))
    haikuStart("slow-3", hkTidy, TidyPrompt, "x", sink, 0, opts("haikuslow"))
    check waitFor("slow-2", done = false).len > 0
    haikuStart("ok-2", hkSpeak, SpeakPrompt, "y", sink, 0, opts("haikuok"))
    check waitFor("slow-2")[^1].kind == "cancelled"
    check waitFor("ok-2")[^1].error == ""
    check not pushesOf("slow-3").anyIt(it.done)
    haikuCancel("slow-3")
    check waitFor("slow-3")[^1].kind == "cancelled"

  test "timeout":
    let t0 = epochTime()
    haikuStart("slow-4", hkTidy, TidyPrompt, "x", sink, 0, opts("haikuslow", timeoutMs = 600))
    let got = waitFor("slow-4")
    check got[^1].kind == "timeout"
    check got.textOf in ["", "Echo: "]   # only a batch sent before the timeout
    check epochTime() - t0 < 5

  test "signed out":
    haikuStart("out-1", hkSpeak, SpeakPrompt, "x", sink, 0, opts("haikusignedout"))
    let got = waitFor("out-1")
    check got[^1].kind == "signedOut"
    check "login" in got[^1].error

  test "no result: the output says why":
    haikuStart("fail-1", hkSpeak, SpeakPrompt, "x", sink, 0, opts("haikufail"))
    let got = waitFor("fail-1")
    check got[^1].done
    check "boom" in got[^1].error
    check "exit 2" in got[^1].error

  test "missing claude raises before any thread":
    expect ClaudeSessionError:
      haikuStart("none-1", hkSpeak, SpeakPrompt, "x", sink, 0,
                 HaikuOptions(claudePath: work / addFileExt("nope", ExeExt)))

  test "a bad or reused id is refused":
    expect ValueError:
      haikuStart("../x", hkSpeak, SpeakPrompt, "x", sink, 0, opts("haikuok"))
    haikuStart("slow-5", hkTidy, TidyPrompt, "x", sink, 0, opts("haikuslow"))
    expect ValueError:
      haikuStart("slow-5", hkTidy, TidyPrompt, "x", sink, 0, opts("haikuslow"))
    haikuCancel()
    check waitFor("slow-5")[^1].kind == "cancelled"

suite "names for Tidy":
  test "messages":
    check speakMessage("a") == "<reply>\na\n</reply>"
    check tidyMessage("um hi", ["foo", "bar"]) == "<names>\nfoo\nbar\n</names>\n\n<dictation>\num hi\n</dictation>"

  test "top-level declarations only":
    let src = """
import std/os

proc startSession*(id: string) =
  let inner = 1
  proc nested() = discard
func `+`(a, b: Foo): Foo = discard
template withReview(r, body: untyped) = body
iterator walkThings*(): int = discard
type
  ReviewFile* = object
    path*: string     # a field, not a name
  Baseline = ref object
  # a comment
  ClashMode* {.pure.} = enum
    cmAsk, cmReplace
const MaxNames* = 1500
const
  FlushMs = 50
  SpeakTimeoutMs* = 60_000
var notThis = 1
macro expose*(x: untyped): untyped = x
"""
    check nimDeclNames(src) == @["startSession", "withReview", "walkThings", "ReviewFile",
      "Baseline", "ClashMode", "MaxNames", "FlushMs", "SpeakTimeoutMs", "expose"]

  test "workspace names: the page's, the open files', file and folder names, then other .nim files":
    let ws = work / "ws"
    createDir(ws / "src" / "deep")
    writeFile(ws / "src" / "open.nim", "proc openOne*() = discard\n")
    writeFile(ws / "src" / "deep" / "other.nim", "proc otherOne*() = discard\ntype OtherType = int\n")
    writeFile(ws / "notes.md", "# notes\n")
    let names = workspaceNames(ws, ["fromPage", "openOne"], ["src/open.nim", "../outside.nim"])
    check names[0 .. 1] == @["fromPage", "openOne"]
    check "src" in names and "deep" in names and "notes.md" in names and "other.nim" in names
    check names.find("otherOne") > names.find("notes.md")
    check names[^2 .. ^1] == @["otherOne", "OtherType"]
    check workspaceNames(ws, ["aa", "bb", "cc"], [], cap = 2) == @["aa", "bb"]

haikuStopAll()
check haikuRunning() == 0
removeDir(work)
