## Spike: subagents' approvals and a background subagent's unprompted turn
## (2026-12-04). Runs real Haiku sessions through nimium/claude in a temp
## folder, logs every line to `logs/subagents-<case>.jsonl`, allows every
## approval and prints a summary. Findings in FINDINGS.md "Subagents".
##
##   nim r spikes/claude-headless/subagent_spike.nim [fg|bg|nested]

import std/[os, json, locks, strutils, sequtils, times]
import ../../src/nimium/claude

var
  lk: Lock
  lines {.guard: lk.}: seq[string]
initLock(lk)

proc show(n: JsonNode): string = (if n.isNil: "-" else: $n)

proc sink(ctx: int; sid: string; batch: seq[string]) {.nimcall, gcsafe.} =
  withLock lk:
    {.cast(gcsafe).}: lines.add batch

let which = if paramCount() > 0: paramStr(1) else: "fg"
let work = getTempDir() / "nimium-subspike-" & which
createDir work
writeFile(work / "a.txt", "alpha\n")
writeFile(work / "b.txt", "beta\n")
let logPath = currentSourcePath().parentDir / "logs" / ("subagents-" & which & ".jsonl")
createDir logPath.parentDir

let prompt = case which
  of "fg": "Use your Agent tool once, with run_in_background false and model haiku. " &
           "Tell the subagent to Read a.txt, then use the Write tool to create c.txt " &
           "containing the word gamma, then reply with what a.txt said. Do nothing else yourself."
  of "bg": "Use your Agent tool once, leaving run_in_background at its default, model haiku. " &
           "Tell the subagent to Read a.txt and b.txt and reply with their words. " &
           "Then tell me it is running; do nothing else."
  else: "Use your Agent tool once, with run_in_background false and model haiku. Tell that " &
        "subagent to use its own Agent tool once (run_in_background false, model haiku) to " &
        "Read b.txt and report the word, then to reply with that word. Do nothing else yourself."

let id = newSessionId()
startSession(id, SessionOptions(cwd: work, model: "haiku", taskTools: true), sink)
sendUserMessage(id, prompt)
var seen = 0
var results = 0
let wantResults = if which == "bg": 2 else: 1
let deadline = epochTime() + 240
var log = open(logPath, fmWrite)
while epochTime() < deadline and results < wantResults:
  var fresh: seq[string]
  withLock lk:
    fresh = lines[seen .. ^1]
    seen = lines.len
  for l in fresh:
    log.writeLine l
    var ev: JsonNode
    try: ev = parseJson(l) except CatchableError: continue
    let t = ev{"type"}.getStr
    if t == "control_request" and ev{"request", "subtype"}.getStr == "can_use_tool":
      echo "APPROVAL ", ev{"request", "tool_name"}.getStr, " tool_use_id=",
        ev{"request", "tool_use_id"}.getStr, " agent_id=", show(ev{"request", "agent_id"}), " keys=",
        toSeq(ev["request"].keys).join(",")
      respondPermission(id, ev["request_id"].getStr, allow = true)
    elif t == "system":
      echo "system ", ev{"subtype"}.getStr, " parent=", show(ev{"parent_tool_use_id"}),
        " openTurns=", sessionState(id).openTurns
    elif t == "result":
      inc results
      echo "RESULT ", results, " openTurns=", sessionState(id).openTurns
    elif t in ["assistant", "user"] and ev{"parent_tool_use_id"}.getStr.len > 0:
      echo "  sub ", t, " uuid=", ev{"uuid"}.getStr
  sleep 50
log.close()
if which == "bg": sleep 3000
echo "files: ", toSeq(walkDir(work)).len, " c.txt=", fileExists(work / "c.txt")
stopAll()
echo "session ", id, " cwd ", work
