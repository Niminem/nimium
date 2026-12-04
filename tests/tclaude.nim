## Drives real Claude Code sessions through nimium/claude, without Neel.
## Needs `claude` on PATH and signed in. Uses Haiku; costs a few cents.
## When it exits, passed or failed, it stops its sessions and removes its
## temporary folder and the transcript folder Claude Code made for it in
## `~/.claude/projects/`.
##
##   nim r tests/tclaude.nim

import std/[os, json, locks, strutils, sequtils, times, exitprocs]
import ../src/nimium/[claude, haiku, history]

var
  evLock: Lock
  events {.guard: evLock.}: seq[(string, JsonNode)]
  haikuText {.guard: evLock.}: string
  haikuDone {.guard: evLock.}: (bool, string)
initLock(evLock)

proc haikuSink(ctx: int; id, text: string; done: bool; error, errorKind: string) {.nimcall, gcsafe.} =
  withLock evLock:
    {.cast(gcsafe).}:
      haikuText.add text
      if done: haikuDone = (true, error)

proc haikuCall(kind: HaikuKind; prompt, message: string): (string, string, float) =
  ## The text, the error and the seconds a real lean call took.
  withLock evLock:
    haikuText = ""
    haikuDone = (false, "")
  let t0 = epochTime()
  haikuStart("tclaude-" & $kind, kind, prompt, message, haikuSink)
  while epochTime() - t0 < 90:
    withLock evLock:
      if haikuDone[0]: return (haikuText, haikuDone[1], epochTime() - t0)
    sleep 20
  raise newException(AssertionDefect, "timed out waiting for Haiku")

proc collect(ctx: int; sessionId: string; lines: seq[string]) {.nimcall, gcsafe.} =
  doAssert ctx == 42
  withLock evLock:
    {.cast(gcsafe).}:
      for l in lines:
        events.add (sessionId, parseJson(l))

proc snapshot(id: string): seq[JsonNode] =
  withLock evLock:
    for (sid, ev) in events:
      if sid == id: result.add ev

proc waitFor(id: string; what: string; pred: proc(e: JsonNode): bool;
             after = 0; timeoutS = 120.0): (JsonNode, int) =
  ## The first event at index >= `after` matching `pred`, and its index.
  let deadline = epochTime() + timeoutS
  while epochTime() < deadline:
    let evs = snapshot(id)
    for i in after ..< evs.len:
      if pred(evs[i]): return (evs[i], i)
    sleep 20
  raise newException(AssertionDefect, "timed out waiting for " & what)

proc isType(t: string; sub = ""): proc(e: JsonNode): bool =
  result = proc(e: JsonNode): bool =
    e{"type"}.getStr == t and (sub.len == 0 or e{"subtype"}.getStr == sub)

proc isPermissionRequest(e: JsonNode): bool =
  e{"type"}.getStr == "control_request" and
    e{"request", "subtype"}.getStr == "can_use_tool"

proc check(name: string; cond: bool; detail = "") =
  echo (if cond: "  ok   " else: "  FAIL "), name, (if detail.len > 0: "  (" & detail & ")" else: "")
  if not cond: quit 1

let work = getTempDir() / "nimium-tclaude-" & $getCurrentProcessId()
createDir work
let opts = SessionOptions(cwd: work, model: "haiku", taskTools: true)

proc cleanUp() =
  ## The work folder and its transcripts. Claude Code names the transcript
  ## folder after the cwd it sees, which may be the resolved path (macOS:
  ## `/var/folders/...` is `/private/var/folders/...`), so both are tried.
  stopAll()
  var cwds = @[work]
  try:
    let real = expandFilename(work)
    if real != work: cwds.add real
  except OSError: discard
  for cwd in cwds:
    for (dir, exact) in transcriptDirs(defaultProjectsDir(), cwd):
      if exact:
        try: removeDir(dir)
        except OSError: echo "could not remove ", dir, ": ", getCurrentExceptionMsg()
  try: removeDir(work)
  except OSError: echo "could not remove ", work, ": ", getCurrentExceptionMsg()

# `check` quits, which runs exit procs. An uncaught exception (a `waitFor`
# timeout) doesn't, and cleaning up from `onUnhandledException` is too late
# (`stopAll` dies there), so the `finally` below cleans up for those.
var cleaned = false
addExitProc(proc () =
  if not cleaned: cleanUp())

try:
  # A missing binary is covered offline by tests/tclaudestatus.nim.
  echo "options (no tokens)"
  let choices = claudeOptions(work)
  check "models listed", choices["models"].len > 0
  let commands = choices["commands"].getElems
  let compact = commands.filterIt(it["name"].getStr == "compact")
  check "slash commands listed", compact.len == 1 and compact[0]["description"].getStr.len > 0,
    $commands.len & " commands"
  check "internal commands left out", not commands.anyIt(it["name"].getStr.startsWith("__"))
  # The page handles /clear and its aliases itself (app.js, "slash commands").
  let clear = commands.filterIt(it["name"].getStr == "clear")
  check "aliases listed", clear.len == 1 and "new" in clear[0]["aliases"].getElems.mapIt(it.getStr),
    if clear.len == 1: $clear[0]["aliases"] else: "no clear"

  let id = newSessionId()
  echo "session ", id
  startSession(id, opts, collect, 42)
  discard waitFor(id, "started", isType("nimium", "started"))
  check "listed", id in sessionIds()

  echo "plain turn"
  sendUserMessage(id, "Reply with exactly the word: pong")
  var (res, at) = waitFor(id, "result 1", isType("result"))
  check "pong", res["result"].getStr.strip == "pong", res["result"].getStr
  check "streamed", snapshot(id).anyIt(it{"type"}.getStr == "stream_event")
  proc offered(sid: string; tool: string): bool =
    snapshot(sid).anyIt(it{"type"}.getStr == "system" and it{"subtype"}.getStr == "init" and
                        it{"tools"}.getElems.anyIt(it.getStr == tool))
  check "task tools offered", offered(id, "TaskCreate") and offered(id, "TaskUpdate")

  echo "approve a tool"
  sendUserMessage(id, "Use the Write tool to create hello.txt containing hi. Do nothing else.")
  var (req, reqAt) = waitFor(id, "permission request", isPermissionRequest, at + 1)
  respondPermission(id, req["request_id"].getStr, allow = true)
  (res, at) = waitFor(id, "result 2", isType("result"), reqAt + 1)
  check "file written", fileExists(work / "hello.txt") and
    readFile(work / "hello.txt").strip == "hi"

  echo "deny a tool"
  sendUserMessage(id, "Use the Write tool to create bye.txt containing bye. Do nothing else.")
  (req, reqAt) = waitFor(id, "permission request", isPermissionRequest, at + 1)
  respondPermission(id, req["request_id"].getStr, allow = false, message = "Declined in test.")
  (res, at) = waitFor(id, "result 3", isType("result"), reqAt + 1)
  check "file not written", not fileExists(work / "bye.txt")
  check "denial recorded", res["permission_denials"].len == 1

  echo "interrupt"
  sendUserMessage(id, "Count from 1 to 400, one number per line, no other text.")
  discard waitFor(id, "streaming", isType("stream_event"), at + 1)
  sleep 1000
  interrupt(id)
  (res, at) = waitFor(id, "interrupted result", isType("result"), at + 1)
  check "aborted", res["subtype"].getStr == "error_during_execution", res["subtype"].getStr
  sendUserMessage(id, "Reply with exactly the word: alive")
  (res, at) = waitFor(id, "result after interrupt", isType("result"), at + 1)
  check "still usable", res["result"].getStr.strip == "alive", res["result"].getStr

  echo "stop"
  let t0 = epochTime()
  stopSession(id)
  let evs = snapshot(id)
  check "exited is last", evs[^1]{"subtype"}.getStr == "exited", $evs[^1]
  check "exit code 0", evs[^1]["code"].getInt == 0, $evs[^1]["code"]
  check "stopped quickly", epochTime() - t0 < 5, $(epochTime() - t0) & "s"
  check "not listed", id notin sessionIds()

  echo "resume"
  let before = snapshot(id).len
  startSession(id, SessionOptions(cwd: work, model: "haiku", resume: true), collect, 42)
  sendUserMessage(id, "What exact word did you reply with first in this conversation? Answer with just that word.")
  (res, at) = waitFor(id, "resumed result", isType("result"), before)
  check "remembers", "pong" in res["result"].getStr.toLowerAscii, res["result"].getStr

  echo "stop while a turn is running"
  sendUserMessage(id, "Count from 1 to 400, one number per line, no other text.")
  discard waitFor(id, "streaming", isType("stream_event"), at + 1)
  let t1 = epochTime()
  stopAll()
  check "stopAll returns", sessionIds().len == 0
  check "stopped quickly", epochTime() - t1 < 6, $(epochTime() - t1) & "s"
  check "exited", snapshot(id)[^1]{"subtype"}.getStr == "exited"

  echo "fork from the first reply"
  var pongUuid = ""
  for ev in snapshot(id):
    if ev{"type"}.getStr == "assistant" and ev{"uuid"}.getStr.len > 0 and
        ev{"message", "content"}.getElems.anyIt(it{"type"}.getStr == "text" and
                                                it{"text"}.getStr.strip == "pong"):
      pongUuid = ev["uuid"].getStr
      break
  check "reply has a uuid", pongUuid.len > 0
  let parentPath = findTranscript(defaultProjectsDir(), work, id)
  let parentSize = getFileSize(parentPath)
  let fork = newSessionId()
  startSession(fork, SessionOptions(cwd: work, model: "haiku", forkFrom: id, forkAt: pongUuid,
                                    name: "Fork test"), collect, 42)
  sendUserMessage(fork, "List every word you have replied with so far in this conversation, " &
                        "separated by spaces, nothing else.")
  (res, at) = waitFor(fork, "fork result", isType("result"))
  let said = res["result"].getStr.toLowerAscii
  check "fork remembers up to the fork point", "pong" in said and "alive" notin said, said
  check "fork keeps its id", res{"session_id"}.getStr == fork, res{"session_id"}.getStr
  let forkPath = findTranscript(defaultProjectsDir(), work, fork)
  check "fork has its own transcript", forkPath.len > 0 and forkPath != parentPath
  check "fork is named", "\"customTitle\":\"Fork test\"" in readFile(forkPath)
  check "parent untouched", getFileSize(parentPath) == parentSize

  echo "rename"
  proc titled(t: string): proc(e: JsonNode): bool =
    result = proc(e: JsonNode): bool =
      e{"type"}.getStr == "system" and e{"subtype"}.getStr == "session_title_changed" and
        e{"title"}.getStr == t
  renameSession(fork, "Renamed live")
  discard waitFor(fork, "title changed", titled("Renamed live"), at + 1, timeoutS = 20)
  proc stored(t: string): bool =
    for _ in 1 .. 50:   # written soon after the event
      if listChats(defaultProjectsDir(), work).anyIt(it.id == fork and it.title == t): return true
      sleep 100
  check "running chat renamed", stored("Renamed live")
  stopAll()
  let t2 = epochTime()
  renameStored(work, fork, "Renamed idle")
  check "idle chat renamed", stored("Renamed idle")
  check "idle rename is quick", epochTime() - t2 < 10, $(epochTime() - t2) & "s"
  check "idle rename starts nothing", sessionIds().len == 0

  echo "read-only fork (a side question)"
  let aside = newSessionId()
  startSession(aside, SessionOptions(cwd: work, model: "haiku", forkFrom: id, readOnly: true),
               collect, 42)
  sendUserMessage(aside, "Use the Write tool to create aside.txt containing hi, then use the " &
                         "Read tool to read hello.txt. Then say what each tool returned.")
  (res, at) = waitFor(aside, "aside result", isType("result"), timeoutS = 180)
  let asideEvs = snapshot(aside)
  var toolOf: seq[(string, string)]   # tool_use id, tool name
  for ev in asideEvs:
    if ev{"type"}.getStr == "assistant":
      for b in ev{"message", "content"}.getElems:
        if b{"type"}.getStr == "tool_use": toolOf.add (b{"id"}.getStr, b{"name"}.getStr)
  proc resultOf(tool: string): JsonNode =
    for (tid, name) in toolOf:
      if name != tool: continue
      for ev in asideEvs:
        if ev{"type"}.getStr == "user":
          for b in ev{"message", "content"}.getElems:
            if b{"type"}.getStr == "tool_result" and b{"tool_use_id"}.getStr == tid: return b
  let wrote = resultOf("Write")
  check "write tried and refused", wrote != nil and wrote{"is_error"}.getBool and
    "read-only" in $wrote{"content"}, $wrote
  check "no file written", not fileExists(work / "aside.txt")
  let read = resultOf("Read")
  check "read allowed", read != nil and not read{"is_error"}.getBool, $read
  check "no task tools in an aside", not offered(aside, "TaskCreate")
  check "hook callbacks not passed on",
    not asideEvs.anyIt(it{"request", "subtype"}.getStr == "hook_callback")
  var firstUsage: JsonNode
  for ev in asideEvs:
    if ev{"type"}.getStr == "stream_event" and ev{"event", "type"}.getStr == "message_start":
      firstUsage = ev{"event", "message", "usage"}
      break
  check "reads the parent's prompt cache", firstUsage != nil and
    firstUsage{"cache_read_input_tokens"}.getInt > 0, $firstUsage
  stopSession(aside)

  echo "a background subagent (its approval, the turn it starts, its transcript)"
  writeFile(work / "sub-in.txt", "alpha\n")
  let sub = newSessionId()
  startSession(sub, opts, collect, 42)
  sendUserMessage(sub, "Use your Agent tool once, leaving run_in_background at its default, " &
    "model haiku. Tell the subagent to Read sub-in.txt, then use the Write tool to create " &
    "sub-out.txt containing the word gamma, then reply with the word it read. " &
    "Then tell me it is running; do nothing else.")
  let isAgentCall = proc(e: JsonNode): bool =
    e{"type"}.getStr == "assistant" and e{"parent_tool_use_id"}.kind != JString and
      e{"message", "content"}.getElems.anyIt(it{"type"}.getStr == "tool_use" and it{"name"}.getStr == "Agent")
  let (agentEv, _) = waitFor(sub, "Agent call", isAgentCall)
  var callId = ""
  for b in agentEv{"message", "content"}.getElems:
    if b{"name"}.getStr == "Agent": callId = b{"id"}.getStr
  let (started, _) = waitFor(sub, "task_started", isType("system", "task_started"))
  check "task_started names the call", started{"tool_use_id"}.getStr == callId, $started
  let (subReq, subReqAt) = waitFor(sub, "the subagent's approval", isPermissionRequest)
  check "a subagent's approval carries its agent id",
    subReq{"request", "agent_id"}.getStr == started{"task_id"}.getStr and
    subReq{"request", "tool_name"}.getStr == "Write", $subReq{"request"}
  respondPermission(sub, subReq["request_id"].getStr, allow = true)
  let (_, done1) = waitFor(sub, "the first result", isType("result"))
  let (_, noteAt) = waitFor(sub, "task_notification", isType("system", "task_notification"),
                            max(done1, subReqAt))
  # The turn Claude Code starts by itself counts as open until its result.
  let (_, initAt) = waitFor(sub, "the unprompted turn", isType("system", "init"), noteAt)
  var openSeen = 0
  let deadline = epochTime() + 120
  while epochTime() < deadline:
    openSeen = max(openSeen, sessionState(sub).openTurns)
    if snapshot(sub)[initAt + 1 .. ^1].anyIt(it{"type"}.getStr == "result"): break
    sleep 20
  discard waitFor(sub, "the second result", isType("result"), initAt)
  check "unprompted turn counted", openSeen == 1, $openSeen
  check "and closed by its result", sessionState(sub).openTurns == 0
  check "the subagent wrote", fileExists(work / "sub-out.txt")
  let subPath = findTranscript(defaultProjectsDir(), work, sub)
  let subRead = loadSubagent(subPath, callId)
  check "subagent transcript found", subRead{"found"}.getBool and subRead{"finished"}.getBool and
    subRead{"background"}.getBool, $subRead{"agentId"}
  let subTools = subRead{"events"}.getElems.filterIt(it{"type"}.getStr == "assistant")
    .mapIt(it{"message", "content"}.getElems).concat.filterIt(it{"type"}.getStr == "tool_use")
    .mapIt(it{"name"}.getStr)
  check "its tools are there", "Read" in subTools and "Write" in subTools, $subTools
  let mainEvs = loadTranscript(subPath, maxBytes = 0)["events"].getElems
  check "the notification is in the main transcript", mainEvs.anyIt(
    it{"message", "content"}.getElems.anyIt(it{"type"}.getStr == "task_notification" and
                                            it{"tool_use_id"}.getStr == callId))
  stopSession(sub)

  echo "stopping background work (stop_task for one subagent, Stop for the rest)"
  let stp = newSessionId()
  startSession(stp, opts, collect, 42)
  sendUserMessage(stp, "Use your Agent tool twice, both with run_in_background true and " &
    "model haiku. Tell the first subagent to use the Write tool to create stop-1.txt containing " &
    "the word delta, and the second to create stop-2.txt the same way. After launching both, " &
    "reply with the word ok and do nothing else.")
  # Both subagents wait at their Write's approval, which is never answered:
  # running in the background for as long as the test needs.
  discard waitFor(stp, "the launching turn's result", isType("result"))
  var asks: seq[JsonNode]
  let askDeadline = epochTime() + 120
  while asks.len < 2 and epochTime() < askDeadline:
    asks = snapshot(stp).filterIt(isPermissionRequest(it) and it{"request", "agent_id"}.getStr.len > 0)
    sleep 20
  check "both subagents ask", asks.len == 2, $asks.len
  let firstAgent = asks[0]{"request", "agent_id"}.getStr
  let secondAgent = asks[1]{"request", "agent_id"}.getStr
  let bg = sessionState(stp).background
  check "sessionState lists both", bg.anyIt(it.taskId == firstAgent and it.kind == "local_agent") and
    bg.anyIt(it.taskId == secondAgent), $bg
  let beforeStop = snapshot(stp).len
  stopTask(stp, "tclaude-stop-1", firstAgent)
  let isStopAnswer = proc(e: JsonNode): bool =
    e{"type"}.getStr == "control_response" and e{"response", "request_id"}.getStr == "tclaude-stop-1"
  let (stopAnswer, _) = waitFor(stp, "stop_task's answer", isStopAnswer, beforeStop)
  check "stop_task answered with success", stopAnswer{"response", "subtype"}.getStr == "success", $stopAnswer
  let isStoppedNote = proc(agent: string): proc(e: JsonNode): bool =
    result = proc(e: JsonNode): bool =
      isType("system", "task_notification")(e) and e{"task_id"}.getStr == agent and
        e{"status"}.getStr == "stopped"
  discard waitFor(stp, "the first subagent's end", isStoppedNote(firstAgent), beforeStop)
  # Claude Code starts a turn to report it; let it end.
  let (_, reportInit) = waitFor(stp, "the report turn", isType("system", "init"), beforeStop)
  discard waitFor(stp, "the report turn's result", isType("result"), reportInit)
  let left = sessionState(stp).background
  check "only the second is left", left.allIt(it.taskId != firstAgent) and
    left.anyIt(it.taskId == secondAgent), $left
  let beforeInt = snapshot(stp).len
  interrupt(stp)
  discard waitFor(stp, "the second subagent's end", isStoppedNote(secondAgent), beforeInt)
  var emptied = false
  let emptyDeadline = epochTime() + 30
  while not emptied and epochTime() < emptyDeadline:
    emptied = sessionState(stp).background.len == 0
    sleep 20
  check "Stop with no turn open stops it, and the list empties", emptied
  sleep 3000
  check "no turn follows Stop", not snapshot(stp)[beforeInt .. ^1].anyIt(isType("system", "init")(it))
  let cancels = snapshot(stp).filterIt(it{"type"}.getStr == "control_cancel_request")
    .mapIt(it{"request_id"}.getStr)
  check "both approvals cancelled", asks.allIt(it["request_id"].getStr in cancels), $cancels
  check "and no longer waiting", sessionState(stp).pending.len == 0, $sessionState(stp).pending.len
  check "nothing was written", not fileExists(work / "stop-1.txt") and not fileExists(work / "stop-2.txt")
  let stopStates = subagentStates(findTranscript(defaultProjectsDir(), work, stp))
  check "meta.json says stopped", toSeq(stopStates.pairs).len == 2 and
    toSeq(stopStates.pairs).allIt(it[1]{"stopped"}.getBool and not it[1]{"finished"}.getBool),
    $stopStates
  stopSession(stp)

  echo "Stop and a command Claude runs in the background (the interrupt leaves it)"
  let bsh = newSessionId()
  startSession(bsh, opts, collect, 42)
  sendUserMessage(bsh, "Run the Bash command `for i in $(seq 1 60); do echo $i; sleep 1; done` " &
    "with run_in_background true, then reply with ok and do nothing else.")
  var cmdTask = ""
  let cmdDeadline = epochTime() + 120
  var answered: seq[string]
  while cmdTask.len == 0 and epochTime() < cmdDeadline:
    for e in snapshot(bsh):
      if isPermissionRequest(e) and e["request_id"].getStr notin answered:
        answered.add e["request_id"].getStr
        respondPermission(bsh, e["request_id"].getStr, allow = true)
    for t in sessionState(bsh).background:
      if t.kind == "local_bash": cmdTask = t.taskId
    sleep 20
  check "the command runs in the background", cmdTask.len > 0
  discard waitFor(bsh, "the turn's result", isType("result"))
  let beforeBashStop = snapshot(bsh).len
  interrupt(bsh)
  discard waitFor(bsh, "the command's end", isStoppedNote(cmdTask), beforeBashStop, timeoutS = 20)
  check "Stop stops it", sessionState(bsh).background.len == 0
  sleep 3000
  check "no turn follows", not snapshot(bsh)[beforeBashStop .. ^1].anyIt(isType("system", "init")(it))
  stopSession(bsh)

  echo "Haiku helper (nimium/haiku)"
  let haikuFiles = toSeq(walkDirRec(haikuWorkDir())).len
  let (spoken, speakErr, speakSecs) = haikuCall(hkSpeak, SpeakPrompt, speakMessage(
    "Build it with `nim c src/app.nim`:\n\n```nim\nfor i in 1..3:\n  echo i\n```\n\nThat prints 1 to 3."))
  echo "  spoken in ", speakSecs.formatFloat(ffDecimal, 1), " s: ", spoken
  check "read aloud: an answer", speakErr == "" and spoken.strip.len > 0, speakErr
  check "read aloud: no Markdown", '`' notin spoken and "```" notin spoken, spoken
  check "read aloud: under 15 s", speakSecs < 15, $speakSecs
  let (tidied, tidyErr, _) = haikuCall(hkTidy, TidyPrompt, tidyMessage(
    "um so open the uh review dot nim file and um add a a keep all button there", ["review.nim", "keepAll"]))
  echo "  tidied: ", tidied
  check "tidy: an answer", tidyErr == "" and tidied.strip.len > 0, tidyErr
  check "tidy: fillers out", " um " notin " " & tidied.toLowerAscii & " ", tidied
  check "tidy: names written as given", "review.nim" in tidied, tidied
  check "tidy: no tags", "<dictation>" notin tidied, tidied
  check "the working folder stays empty", toSeq(walkDirRec(haikuWorkDir())).len == haikuFiles

  echo "all passed"
finally:
  cleanUp()
  cleaned = true
