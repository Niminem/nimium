## Reading Claude Code transcripts (nimium/history) from a fake projects
## folder. No network, no claude, no Neel.
##
##   nim r tests/thistory.nim

import std/[os, json, strutils, times, unittest]
import ../src/nimium/history

# A `\\?\` path on Windows: the long-folder test goes past MAX_PATH, as
# Claude Code's own folders for such workspaces do.
let base = (when defined(windows): r"\\?\" else: "") &
           getTempDir() / "nimium-thistory-" & $getCurrentProcessId()
let projects = base / "projects"
let ws = when defined(windows): r"C:\work\demo" else: "/work/demo"

proc rec(n: JsonNode): string = $n

proc writeTranscript(dir, id: string; records: openArray[JsonNode]) =
  createDir(dir)
  var s = ""
  for r in records: s.add rec(r) & "\n"
  writeFile(dir / id & ".jsonl", s)

proc user(uuid, parent: string; content: string | JsonNode; extra: JsonNode = nil): JsonNode =
  result = %*{"parentUuid": (if parent.len == 0: newJNull() else: %parent),
              "isSidechain": false, "type": "user", "uuid": uuid,
              "message": {"role": "user", "content": content},
              "entrypoint": "cli", "cwd": ws}
  if not extra.isNil:
    for k, v in extra: result[k] = v

proc withCwd(n: JsonNode; cwd: string): JsonNode =
  n["cwd"] = %cwd
  n

proc assistant(uuid, parent: string; blocks: JsonNode): JsonNode =
  %*{"parentUuid": parent, "isSidechain": false, "type": "assistant", "uuid": uuid,
     "message": {"model": "claude-haiku-5-5", "role": "assistant", "content": blocks}}

const
  idA = "11111111-1111-4111-8111-111111111111"
  idB = "22222222-2222-4222-8222-222222222222"

suite "history":
  setup:
    removeDir(base)
  teardown:
    removeDir(base)

  test "encodeCwd replaces everything but letters and digits":
    check encodeCwd(r"C:\Users\a b\x.y") == "C--Users-a-b-x-y"

  test "list: title, origin, prompts, model; context tags and tool results skipped":
    let dir = projects / encodeCwd(ws)
    writeTranscript(dir, idA, [
      %*{"type": "queue-operation", "operation": "enqueue"},
      user("u1", "", "<system-reminder>\nnoise\n</system-reminder>\nFix the build"),
      assistant("a1", "u1", %*[{"type": "tool_use", "id": "t1", "name": "Bash",
                                 "input": {"command": "nim c x"}}]),
      user("u2", "a1", %*[{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]),
      user("u3", "u2", "Caveat: meta", %*{"isMeta": true}),
      user("u4", "u2", "And add a test"),
    ])
    writeTranscript(dir, idB, [user("v1", "", "Second chat"),
                               %*{"type": "ai-title", "aiTitle": "Named by AI"}])
    setLastModificationTime(dir / idA & ".jsonl", fromUnix(1_000_000))
    let l = listChats(projects, ws)
    check l.len == 2
    check l[0].id == idB and l[0].title == "Named by AI"
    check l[1].id == idA
    check l[1].title == "Fix the build"
    check l[1].prompts == 2
    check l[1].origin == "terminal"
    check l[1].model == "claude-haiku-5-5"

  test "a long folder name matches by prefix only when the records' cwd agrees":
    let longWs = ws / repeat("deep", 60)
    let enc = encodeCwd(longWs)
    writeTranscript(projects / enc[0 ..< 200] & "-abc123", idA,
                    [user("u1", "", "mine").withCwd(longWs)])
    writeTranscript(projects / enc[0 ..< 200] & "-zzz999", idB,
                    [user("u1", "", "someone else's").withCwd(longWs & "x")])
    let l = listChats(projects, longWs)
    check l.len == 1
    check l[0].id == idA

  test "transcript: current branch only, across a compaction":
    let dir = projects / encodeCwd(ws)
    writeTranscript(dir, idA, [
      user("u1", "", "first"),
      assistant("a1", "u1", %*[{"type": "thinking", "thinking": "", "signature": "x"}]),
      assistant("a2", "a1", %*[{"type": "text", "text": "answer one"}]),
      user("old", "a2", "abandoned branch"),           # rewound: not on the branch
      assistant("oldA", "old", %*[{"type": "text", "text": "abandoned answer"}]),
      %*{"parentUuid": newJNull(), "logicalParentUuid": "a2", "isSidechain": false,
         "type": "system", "subtype": "compact_boundary", "uuid": "cb"},
      user("sum", "cb", "summary text", %*{"isCompactSummary": true}),
      user("u2", "sum", %*[{"type": "text", "text": "<ide_opened_file>f</ide_opened_file>"},
                           {"type": "text", "text": "second"}]),
      assistant("a3", "u2", %*[{"type": "tool_use", "id": "t1", "name": "Read",
                                 "input": {"file_path": "x"}}]),
      user("u3", "a3", %*[{"type": "tool_result", "tool_use_id": "t1", "is_error": true,
                           "content": repeat("e", 5000)}]),
      %*{"isSidechain": true, "type": "assistant", "uuid": "side", "parentUuid": "u3",
         "message": {"content": [{"type": "text", "text": "subagent"}]}},
    ])
    let tr = loadTranscript(findTranscript(projects, ws, idA))
    let evs = tr["events"].getElems
    var texts: seq[string]
    for e in evs: texts.add $e
    let all = texts.join("\n")
    check "abandoned" notin all
    check "subagent" notin all
    check "signature" notin all
    check evs[0]["message"]["content"][0]["text"].getStr == "first"
    check evs[1]["message"]["content"][0]["text"].getStr == "answer one"
    check evs[2]["subtype"].getStr == "compact_boundary"
    check evs[3]["compactSummary"].getBool
    check evs[4]["message"]["content"][0] == %*{"type": "prompt", "text": "second"}
    check evs[5]["message"]["content"][0]["name"].getStr == "Read"
    let res = evs[6]["message"]["content"][0]
    check res["is_error"].getBool
    check res["content"].getStr.len < 2100
    check evs.len == 7
    check tr["omitted"].getInt == 0

  test "transcript: only the newest events beyond the limit":
    var recs: seq[JsonNode]
    var parent = ""
    for i in 1..10:
      recs.add user("u" & $i, parent, "prompt " & $i)
      parent = "u" & $i
    writeTranscript(projects / encodeCwd(ws), idA, recs)
    let tr = loadTranscript(findTranscript(projects, ws, idA), maxEvents = 4)
    check tr["omitted"].getInt == 6
    check tr["events"].len == 4
    check tr["events"][0]["message"]["content"][0]["text"].getStr == "prompt 7"

  test "ids that are not session ids are refused":
    expect HistoryError:
      discard findTranscript(projects, ws, r"..\..\secrets")
