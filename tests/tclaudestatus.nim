## nimium/claude without a real Claude Code: `claudeStatus` (installed,
## signed in) against a fake claude (tests/fakeclaude.nim, compiled here, so
## it runs on every OS), the chats' environment rule (`childEnv`),
## `startSession` refusing a missing executable, the read-only hook's
## answers (`readOnlyDecision`), and reading and stopping background work
## (`backgroundTasks`, `leftByInterrupt`, `stopTaskLine`). No network, no
## tokens.
##
##   nim r tests/tclaudestatus.nim

import std/[os, osproc, json, strtabs, strutils, times, unittest]
import ../src/nimium/claude

let work = getTempDir() / "tclaudestatus-" & $getCurrentProcessId()
createDir(work)

# The fake, compiled once and copied under the names that pick its behavior.
proc fake(mode: string): string =
  result = work / addFileExt(mode, ExeExt)
  if fileExists(result): return
  let built = work / addFileExt("signedin", ExeExt)
  if not fileExists(built):
    let (output, code) = execCmdEx("nim c --hints:off --verbosity:0 -o:" & quoteShell(built) &
      " " & quoteShell(currentSourcePath.parentDir / "fakeclaude.nim"))
    doAssert code == 0, output
  if mode != "signedin": copyFileWithPermissions(built, result)

proc noSink(ctx: int; sessionId: string; lines: seq[string]) {.nimcall, gcsafe.} = discard

suite "claudeStatus":
  test "signed in":
    let s = claudeStatus(fake("signedin"))
    check s.installed
    check s.version == "9.9.9"
    check s.authKnown
    check s.loggedIn
    check s.authMethod == "claude.ai"
    check s.error == ""

  test "signed out: auth status exits 1 with loggedIn false":
    let s = claudeStatus(fake("signedout"))
    check s.installed
    check s.authKnown
    check not s.loggedIn
    check s.authMethod == "none"

  test "no auth status command: sign-in unknown, not signed out":
    let s = claudeStatus(fake("noauth"))
    check s.installed
    check not s.authKnown
    check "unknown command" in s.error

  test "not installed":
    let s = claudeStatus(work / addFileExt("nope", ExeExt))
    check not s.installed
    check not s.authKnown
    check "not found" in s.error

  test "--version fails":
    let s = claudeStatus(fake("broken"))
    check not s.installed
    check "exit 2" in s.error
    check "something went wrong" in s.error

  test "no answer: killed after the timeout":
    let t0 = epochTime()
    let s = claudeStatus(fake("hangs"), timeoutMs = 500)
    check not s.installed
    check "no answer" in s.error
    check epochTime() - t0 < 5

suite "chat environment":
  # The test itself may run under a Claude app: save and restore its markers.
  let markers = ["CLAUDECODE", "CLAUDE_AGENT_SDK_VERSION"]
  var saved: seq[(string, string)]
  for m in markers:
    if existsEnv(m): saved.add (m, getEnv(m))
  let savedKey = getEnv("ANTHROPIC_API_KEY")

  setup:
    for m in markers: delEnv(m)
    putEnv("ANTHROPIC_API_KEY", "test-key")
    putEnv("NIMIUM_TEST_OTHER", "kept")

  teardown:
    for m in markers: delEnv(m)
    for (k, v) in saved: putEnv(k, v)
    if savedKey.len > 0: putEnv("ANTHROPIC_API_KEY", savedKey) else: delEnv("ANTHROPIC_API_KEY")
    delEnv("NIMIUM_TEST_OTHER")

  test "started from a terminal: everything is inherited":
    check not startedByClaudeApp()
    check childEnv().isNil

  for m in markers:
    test "started by a Claude app (" & m & "): CLAUDE*/ANTHROPIC* dropped":
      putEnv(m, "1")
      check startedByClaudeApp()
      let env = childEnv()
      check not env.isNil
      for k, _ in env:
        check not k.toUpperAscii.startsWith("CLAUDE")
        check not k.toUpperAscii.startsWith("ANTHROPIC")
      check env.getOrDefault("NIMIUM_TEST_OTHER") == "kept"
      check childEnv(keepHost = true).isNil

  test "a chat's session gets the task tools, an aside's doesn't (sessionEnv)":
    check sessionEnv(SessionOptions()).isNil
    let env = sessionEnv(SessionOptions(taskTools: true))
    check not env.isNil
    check env.getOrDefault(TaskToolsVar) == "1"
    check env.getOrDefault("NIMIUM_TEST_OTHER") == "kept"   # the rest is inherited
    putEnv(markers[0], "1")
    let fromApp = sessionEnv(SessionOptions(taskTools: true))
    check fromApp.getOrDefault(TaskToolsVar) == "1"
    check fromApp.getOrDefault("ANTHROPIC_API_KEY") == ""
    check not sessionEnv(SessionOptions(readOnly: true)).hasKey(TaskToolsVar)

suite "startSession":
  test "a missing claude raises at once":
    let id = newSessionId()
    expect ClaudeSessionError:
      startSession(id, SessionOptions(claudePath: work / addFileExt("nope", ExeExt)), noSink)
    check not isRunning(id)
    check id notin sessionIds()

suite "read-only sessions (side questions)":
  proc callback(tool: string): JsonNode =
    %*{"subtype": "hook_callback", "callback_id": "nimium-read-only",
       "input": {"hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": {}}}

  test "reading tools get no decision: the user's permission rules apply":
    for tool in ["Read", "Grep", "Glob", "ToolSearch"]:
      check readOnlyDecision(callback(tool)) == newJObject()

  test "every other tool is denied, with a reason Claude sees":
    for tool in ["Edit", "Write", "Bash", "PowerShell", "NotebookEdit", "WebFetch",
                 "Agent", "mcp__github__create_issue", ""]:
      let d = readOnlyDecision(callback(tool))
      check d{"hookSpecificOutput", "permissionDecision"}.getStr == "deny"
      check d{"hookSpecificOutput", "hookEventName"}.getStr == "PreToolUse"
      check "read-only" in d{"hookSpecificOutput", "permissionDecisionReason"}.getStr

  test "a malformed request is denied":
    check readOnlyDecision(newJObject()){"hookSpecificOutput", "permissionDecision"}.getStr == "deny"
    check readOnlyDecision(%*{"input": "x"}){"hookSpecificOutput", "permissionDecision"}.getStr == "deny"

suite "background work":
  test "background_tasks_changed: the tasks, entries without an id skipped":
    let ev = %*{"type": "system", "subtype": "background_tasks_changed", "tasks": [
      {"task_id": "a1", "run_id": "r", "task_type": "local_agent",
       "subagent_type": "general-purpose", "description": "Read files"},
      {"task_id": "b2", "task_type": "local_bash", "description": "Sleep",
       "parent_task_id": "a1"},
      {"task_type": "local_bash"}, "x"]}
    let tasks = backgroundTasks(ev)
    check tasks.len == 2
    check tasks[0] == BackgroundTask(taskId: "a1", kind: "local_agent", description: "Read files")
    check tasks[1].parentTaskId == "a1" and tasks[1].kind == "local_bash"
    check backgroundTasks(%*{"type": "system", "subtype": "background_tasks_changed",
                             "tasks": []}).len == 0
    check backgroundTasks(newJObject()).len == 0

  test "what the interrupt leaves: Claude's own commands, and orphans":
    let tasks = @[
      BackgroundTask(taskId: "a1", kind: "local_agent"),
      BackgroundTask(taskId: "b1", kind: "local_bash", parentTaskId: "a1"),  # goes with a1
      BackgroundTask(taskId: "b2", kind: "local_bash"),                      # Claude's own
      BackgroundTask(taskId: "b3", kind: "local_bash", parentTaskId: "gone"), # its subagent ended
      BackgroundTask(taskId: "w1", kind: "local_workflow")]
    check leftByInterrupt(tasks) == @["b2", "b3", "w1"]
    check leftByInterrupt([]).len == 0

  test "stop_task's control request":
    let n = parseJson(stopTaskLine("nimium-info-3", "a1"))
    check n == %*{"type": "control_request", "request_id": "nimium-info-3",
                  "request": {"subtype": "stop_task", "task_id": "a1"}}

  test "stopTask refuses an empty task id and an unknown session":
    expect ValueError: stopTask("nope", "r", "")
    expect ClaudeSessionError: stopTask("nope", "r", "a1")

removeDir(work)
