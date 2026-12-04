## Reading Claude Code transcripts (nimium/history) from a fake projects
## folder. No network, no claude, no Neel.
##
##   nim r tests/thistory.nim

import std/[os, osproc, json, strutils, times, unittest, algorithm, sequtils, tables]
from std/unicode import validateUtf8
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

# A fake Recycle Bin for trashChat: moves `root / rel` to `base/bin/<n>`
# and notes where it came from (`<root's name>/<rel>`).
var binLog: seq[string]

proc fakeTrash(root, rel: string) {.nimcall, gcsafe.} =
  {.cast(gcsafe).}:
    let src = root / rel
    let dst = base / "bin" / $binLog.len
    createDir(base / "bin")
    if dirExists(src): moveDir(src, dst)
    elif fileExists(src): moveFile(src, dst)
    else: raise newException(IOError, "no such file or folder: " & rel)
    binLog.add root.lastPathPart & "/" & rel

proc failingTrash(root, rel: string) {.nimcall, gcsafe.} =
  raise newException(IOError, "moving to the trash is not supported on this platform yet")

proc transcriptOnlyTrash(root, rel: string) {.nimcall, gcsafe.} =
  if rel.endsWith(".jsonl"): fakeTrash(root, rel)
  else: raise newException(IOError, "in use")

proc binned(): seq[string] = binLog.sorted

suite "history":
  setup:
    removeDir(base)
    binLog.setLen(0)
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
    check tr["rest"].getInt == 0
    check tr["at"].len == 7

  test "transcript: thinking summaries are kept, cut, with their duration":
    let dir = projects / encodeCwd(ws)
    var withTime = assistant("a1", "u1", %*[{"type": "thinking", "thinking": "Adding them up.",
                                              "signature": "sig-secret"}])
    withTime["thinkingDurationMs"] = %1234
    writeTranscript(dir, idA, [
      user("u1", "", "think"),
      withTime,
      assistant("a2", "a1", %*[{"type": "thinking", "thinking": repeat("é", 30_000),
                                 "signature": "x"}]),
      assistant("a3", "a2", %*[{"type": "thinking", "thinking": " \n", "signature": "x"}]),
      assistant("a4", "a3", %*[{"type": "text", "text": "done"}]),
    ])
    let evs = loadTranscript(findTranscript(projects, ws, idA))["events"].getElems
    check evs.len == 4   # the blank one is skipped
    check evs[1]["message"]["content"][0] == %*{"type": "thinking", "thinking": "Adding them up."}
    check evs[1]["thinking_duration_ms"].getInt == 1234
    check "sig-secret" notin $evs[1]
    let long = evs[2]["message"]["content"][0]["thinking"].getStr
    check long.len < 20_010
    check long.endsWith("…")
    check validateUtf8(long) == -1
    check not evs[2].hasKey("thinking_duration_ms")
    check evs[3]["message"]["content"][0]["text"].getStr == "done"

  test "transcript: an edit's structuredPatch is passed on, trimmed":
    let dir = projects / encodeCwd(ws)
    let patch = %*[
      {"oldStart": 1, "oldLines": 3, "newStart": 1, "newLines": 3,
       "lines": [" same", " same"]},                      # no change: kept, not used
      {"oldStart": 4, "oldLines": 7, "newStart": 4, "newLines": 7,
       "lines": [" four", " five", " six", "-seven", "+SEVEN", " nine", ""]},
      {"oldStart": 40, "oldLines": 1, "newStart": 40, "newLines": 1,
       "lines": ["-x", "+y"]}]                            # after the first change: dropped
    writeTranscript(dir, idA, [
      user("u1", "", "edit it"),
      assistant("a1", "u1", %*[{"type": "tool_use", "id": "t1", "name": "Edit",
                                 "input": {"file_path": "a.txt"}}]),
      user("u2", "a1", %*[{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}],
           %*{"toolUseResult": {"filePath": "a.txt", "originalFile": "secret whole file",
                                "structuredPatch": patch}}),
      assistant("a2", "u2", %*[{"type": "tool_use", "id": "t2", "name": "Read",
                                 "input": {"file_path": "a.txt"}}]),
      user("u3", "a2", %*[{"type": "tool_result", "tool_use_id": "t2", "content": "x"}],
           %*{"toolUseResult": "Error: no"}),
      assistant("a3", "u3", %*[{"type": "tool_use", "id": "t3", "name": "Write",
                                 "input": {"file_path": "b.txt"}}]),
      user("u4", "a3", %*[{"type": "tool_result", "tool_use_id": "t3", "content": "ok"}],
           %*{"toolUseResult": {"type": "create", "structuredPatch": []}}),
    ])
    let evs = loadTranscript(findTranscript(projects, ws, idA))["events"].getElems
    check evs.len == 7
    check "secret" notin $evs
    check evs[2]["tool_use_result"] == %*{"structuredPatch": [
      {"newStart": 1, "lines": [" ", " "]},
      {"newStart": 4, "lines": [" ", " ", " ", "-", "+", " ", " "]}]}
    check not evs[4].hasKey("tool_use_result")
    check not evs[6].hasKey("tool_use_result")

  test "transcript: a task tool's result passes on its id, or whether it worked":
    let dir = projects / encodeCwd(ws)
    writeTranscript(dir, idA, [
      user("u1", "", "plan it"),
      assistant("a1", "u1", %*[{"type": "tool_use", "id": "t1", "name": "TaskCreate",
                                 "input": {"subject": "Write it", "description": "all of it"}}]),
      user("u2", "a1", %*[{"type": "tool_result", "tool_use_id": "t1",
                            "content": "Task #3 created successfully: Write it"}],
           %*{"toolUseResult": {"task": {"id": "3", "subject": "Write it", "description": "all of it"}}}),
      assistant("a2", "u2", %*[{"type": "tool_use", "id": "t2", "name": "TaskUpdate",
                                 "input": {"taskId": "7", "status": "completed"}}]),
      user("u3", "a2", %*[{"type": "tool_result", "tool_use_id": "t2", "content": "Task not found"}],
           %*{"toolUseResult": {"success": false, "taskId": "7", "updatedFields": [],
                                "error": "Task not found"}}),
    ])
    let evs = loadTranscript(findTranscript(projects, ws, idA))["events"].getElems
    check evs.len == 5
    check evs[2]["tool_use_result"] == %*{"task": {"id": "3"}}
    check evs[4]["tool_use_result"] == %*{"success": false, "taskId": "7"}
    check not loadTranscript(findTranscript(projects, ws, idA)).hasKey("taskEvents")

  test "transcript: task calls before the part loaded come as taskEvents":
    # Only main-chain task calls and their results, small; not a subagent's,
    # nor the tool lists of api-request and attachment records, nor other
    # tools' results. A line longer than the scan's 1 MiB blocks between.
    let dir = projects / encodeCwd(ws)
    var side = assistant("s1", "u1", %*[{"type": "tool_use", "id": "ts", "name": "TaskCreate",
                                          "input": {"subject": "a subagent's"}}])
    side["isSidechain"] = %true
    var recs = @[
      user("u1", "", "plan it"),
      %*{"type": "api-request-shape", "shape": {"tools": [{"name": "TaskCreate"}]}},
      assistant("a1", "u1", %*[{"type": "tool_use", "id": "t1", "name": "TaskCreate",
                                 "input": {"subject": "Write it", "description": "long " & repeat("d", 500),
                                           "active_form": "Writing it"}}]),
      side,
      user("u2", "a1", %*[{"type": "tool_result", "tool_use_id": "t1",
                            "content": "Task #1 created successfully: Write it"}],
           %*{"toolUseResult": {"task": {"id": "1", "subject": "Write it"}}}),
      %*{"parentUuid": "u2", "isSidechain": false, "type": "attachment", "uuid": "x1",
         "attachment": {"type": "deferred_tools_record", "entries": [{"name": "TaskUpdate"}]}},
      assistant("a2", "u2", %*[{"type": "tool_use", "id": "t2", "name": "TaskUpdate",
                                 "input": {"taskId": "1", "status": "in_progress"}},
                                {"type": "tool_use", "id": "t3", "name": "Read",
                                 "input": {"file_path": "a.txt"}}]),
      user("u3", "a2", %*[{"type": "tool_result", "tool_use_id": "t2", "content": "Updated task #1 status"}],
           %*{"toolUseResult": {"success": true, "taskId": "1", "updatedFields": ["status"]}}),
      user("u4", "u3", %*[{"type": "tool_result", "tool_use_id": "t3", "content": "x"}],
           %*{"toolUseResult": {"success": true, "taskId": "9"}}),
      user("u5", "u4", "a long one " & repeat("y", 1_500_000)),
    ]
    var parent = "u5"
    for i in 6..12:
      recs.add user("u" & $i, parent, "prompt " & $i)
      parent = "u" & $i
    writeTranscript(dir, idA, recs)
    let path = findTranscript(projects, ws, idA)
    let tr = loadTranscript(path, maxBytes = 200)
    check tr["rest"].getInt > 1_500_000
    check tr["events"][0]["uuid"].getStr != "u5"
    let tasks = tr["taskEvents"]
    check tasks == %*[
      {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1",
        "name": "TaskCreate", "input": {"subject": "Write it", "active_form": "Writing it"}}]}},
      {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1",
        "is_error": false, "content": "Task #1 created successfully: Write it"}]},
       "tool_use_result": {"task": {"id": "1"}}},
      {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t2",
        "name": "TaskUpdate", "input": {"status": "in_progress", "taskId": "1"}}]}},
      {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t2",
        "is_error": false, "content": "Updated task #1 status"}]},
       "tool_use_result": {"success": true, "taskId": "1"}}]
    # Up to an earlier line's end: only what's before it.
    let upToU2 = rec(recs[0]).len + rec(recs[1]).len + rec(recs[2]).len + 3
    check taskEvents(path, upToU2).len == 1
    check taskEvents(path, 0).len == 0
    # A fork point (`cut`) in the part scanned is marked after its record,
    # one in a subagent's or past the part isn't, and its child's
    # `parentUuid` doesn't count.
    let cutTr = loadTranscript(path, maxBytes = 200, cut = "u2")
    check cutTr["taskEvents"].len == 5
    check cutTr["taskEvents"][2] == %*{"type": "task-cut"}
    check taskEvents(path, tr["rest"].getInt, "u3")[4] == %*{"type": "task-cut"}
    check taskEvents(path, tr["rest"].getInt, "s1").len == 4
    check taskEvents(path, tr["rest"].getInt, "u12").len == 4
    check taskEvents(path, upToU2, "u2").len == 1

  test "transcript: results of parallel tool calls, off the parent chain, are kept":
    # As Claude Code 2.1.330 writes two Edits in one message: each result is
    # the child of its own tool_use, the second tool_use the child of the
    # first.
    let dir = projects / encodeCwd(ws)
    writeTranscript(dir, idA, [
      user("u1", "", "edit both"),
      assistant("e1", "u1", %*[{"type": "tool_use", "id": "t1", "name": "Edit",
                                 "input": {"file_path": "a.txt"}}]),
      assistant("e2", "e1", %*[{"type": "tool_use", "id": "t2", "name": "Edit",
                                 "input": {"file_path": "b.txt"}}]),
      user("r1", "e1", %*[{"type": "tool_result", "tool_use_id": "t1", "content": "ok 1"}]),
      user("r2", "e2", %*[{"type": "tool_result", "tool_use_id": "t2", "content": "ok 2"}]),
      user("old", "e1", "a rewound prompt: not on the branch"),
      assistant("a1", "r2", %*[{"type": "text", "text": "done"}]),
    ])
    let tr = loadTranscript(findTranscript(projects, ws, idA))
    var ids: seq[string]
    for e in tr["events"]: ids.add e["uuid"].getStr
    check ids == @["u1", "e1", "e2", "r1", "r2", "a1"]
    var ats: seq[int]
    for a in tr["at"]: ats.add a.getInt
    check ats == sorted(ats)

  test "transcript: assistant events keep the input token counts and the model":
    let dir = projects / encodeCwd(ws)
    var a = assistant("a1", "u1", %*[{"type": "text", "text": "hi"}])
    a["message"]["usage"] = %*{"input_tokens": 2, "cache_creation_input_tokens": 10985,
                               "cache_read_input_tokens": 17425, "output_tokens": 4,
                               "service_tier": "standard",
                               "cache_creation": {"ephemeral_1h_input_tokens": 10985,
                                                  "ephemeral_5m_input_tokens": 0, "other": 3}}
    a["message"]["id"] = %"msg_01"
    a["timestamp"] = %"2026-12-02T17:14:14.217Z"
    var b = assistant("a2", "u2", %*[{"type": "text", "text": "no usage"}])
    b["timestamp"] = %"2026-12-02T17:15:00.000Z"
    writeTranscript(dir, idA, [user("u1", "", "hello"), a, user("u2", "a1", "again"), b])
    let evs = loadTranscript(findTranscript(projects, ws, idA))["events"].getElems
    check evs[1]["message"]["usage"] == %*{"input_tokens": 2,
      "cache_creation_input_tokens": 10985, "cache_read_input_tokens": 17425,
      "cache_creation": {"ephemeral_1h_input_tokens": 10985, "ephemeral_5m_input_tokens": 0}}
    check evs[1]["message"]["model"].getStr == "claude-haiku-5-5"
    check evs[1]["message"]["id"].getStr == "msg_01"
    check evs[1]["timestamp"].getStr == "2026-12-02T17:14:14.217Z"
    check not evs[3]["message"].hasKey("usage")
    check not evs[3]["message"].hasKey("model")
    check not evs[3].hasKey("timestamp")

  test "transcript: a usage with only some token counts, or odd values, keeps what's there":
    let dir = projects / encodeCwd(ws)
    var a = assistant("a1", "u1", %*[{"type": "text", "text": "hi"}])
    a["message"]["usage"] = %*{"input_tokens": 7, "output_tokens": 1}
    var b = assistant("a2", "u2", %*[{"type": "text", "text": "odd"}])
    b["message"]["usage"] = %*{"input_tokens": nil, "cache_read_input_tokens": "12"}
    var c = assistant("a3", "u3", %*[{"type": "text", "text": "not an object"}])
    c["message"]["usage"] = %"none"
    writeTranscript(dir, idA, [user("u1", "", "hello"), a, user("u2", "a1", "again"), b,
                               user("u3", "a2", "more"), c])
    let evs = loadTranscript(findTranscript(projects, ws, idA))["events"].getElems
    check evs[1]["message"]["usage"] == %*{"input_tokens": 7}
    check not evs[3]["message"].hasKey("usage")
    check not evs[5]["message"].hasKey("usage")

  test "transcript: by size, from the end, then earlier from an event":
    var recs: seq[JsonNode]
    var parent = ""
    for i in 1..10:
      recs.add user("u" & $i, parent, "prompt " & $i & " " & repeat("x", 100))
      parent = "u" & $i
    writeTranscript(projects / encodeCwd(ws), idA, recs)
    let path = findTranscript(projects, ws, idA)
    let lineLen = rec(recs[0]).len + 1
    let tr = loadTranscript(path, maxBytes = 3 * lineLen)
    check tr["events"].len == 3
    check tr["events"][0]["message"]["content"][0]["text"].getStr.startsWith("prompt 8 ")
    check tr["total"].getInt == getFileSize(path)
    let rest = tr["rest"].getInt
    check rest > 0 and rest == tr["at"][0].getInt
    # Load earlier: from the first event shown.
    let more = loadTranscript(path, before = "u8", maxBytes = 3 * lineLen)
    check more["events"].len == 3
    check more["events"][2]["uuid"].getStr == "u7"
    check more["events"][0]["uuid"].getStr == "u5"
    # Load all: the rest, down to the first record.
    let all = loadTranscript(path, before = "u5", maxBytes = 0)
    check all["events"].len == 4
    check all["events"][0]["uuid"].getStr == "u1"
    check all["rest"].getInt == 0
    check loadTranscript(path, before = "u1")["events"].len == 0
    check loadTranscript(path)["events"].len == 10   # small: all of it
    expect HistoryError:
      discard loadTranscript(path, before = "nope")

  test "transcript: abandoned branches across chunks, long lines, a half-written last line":
    let big = repeat("y", 1_500_000)   # longer than the 1 MiB read blocks
    writeTranscript(projects / encodeCwd(ws), idA, [
      user("u1", "", "first"),
      assistant("a1", "u1", %*[{"type": "text", "text": "answer " & big}]),
      user("old", "a1", "abandoned"),
      assistant("oldA", "old", %*[{"type": "text", "text": "abandoned answer"}]),
      user("u2", "a1", "second"),
      assistant("a2", "u2", %*[{"type": "text", "text": "answer two"}]),
    ])
    let path = findTranscript(projects, ws, idA)
    var f = open(path, fmAppend)
    f.write("{\"type\":\"user\",\"uuid\":\"half")   # still being written
    f.close()
    let tr = loadTranscript(path, maxBytes = 100)
    check tr["events"].len == 1
    check tr["events"][0]["uuid"].getStr == "a2"
    var uuids: seq[string]
    var before = "a2"
    var answer = ""
    while true:
      let more = loadTranscript(path, before = before, maxBytes = 100)
      for i in countdown(more["events"].len - 1, 0):
        uuids.add more["events"][i]["uuid"].getStr
        if more["events"][i]["uuid"].getStr == "a1":
          answer = more["events"][i]["message"]["content"][0]["text"].getStr
      if more["rest"].getInt == 0: break
      before = more["events"][0]["uuid"].getStr
    check uuids == @["u2", "a1", "u1"]
    check answer.len == "answer ".len + big.len

  test "transcript: a fork's view, through an entry on an abandoned branch too":
    let dir = projects / encodeCwd(ws)
    writeTranscript(dir, idA, [
      user("u1", "", "first"),
      assistant("a1", "u1", %*[{"type": "text", "text": "answer one"}]),
      user("old", "a1", "rewound"),
      assistant("oldA", "old", %*[{"type": "text", "text": "rewound answer"}]),
      user("u2", "a1", "second " & repeat("x", 300)),
      assistant("a2", "u2", %*[{"type": "text", "text": "answer two"}]),
      user("u3", "a2", "third"),
      assistant("a3", "u3", %*[{"type": "text", "text": "answer three"}]),
    ])
    let path = findTranscript(projects, ws, idA)
    proc uuidsOf(tr: JsonNode): seq[string] =
      for e in tr["events"]: result.add e["uuid"].getStr
    let tr = loadTranscript(path, through = "a2")
    check uuidsOf(tr) == @["u1", "a1", "u2", "a2"]
    check tr["rest"].getInt == 0
    # `total` ends with a2's line, so its size is its own.
    let a2Line = rec(assistant("a2", "u2", %*[{"type": "text", "text": "answer two"}])) & "\n"
    check tr["total"].getInt == tr["at"][3].getInt + a2Line.len
    check uuidsOf(loadTranscript(path, through = "oldA")) == @["u1", "a1", "old", "oldA"]
    # By size: the newest part, then earlier from the first event as usual.
    let part = loadTranscript(path, through = "a2", maxBytes = 100)   # a2's line is longer
    check uuidsOf(part) == @["a2"]
    check part["rest"].getInt > 0
    check uuidsOf(loadTranscript(path, before = "a2", maxBytes = 0)) == @["u1", "a1", "u2"]
    check uuidsOf(loadTranscript(path, before = "u2", through = "a3")) == @["u1", "a1"]   # before wins
    expect HistoryError:
      discard loadTranscript(path, through = "nope")

  test "transcript: a link to a missing record shows what's before it":
    writeTranscript(projects / encodeCwd(ws), idA, [
      user("u1", "", "first"),
      user("old", "u1", "kept: the link below is broken"),
      user("u2", "gone", "after the break"),
    ])
    let tr = loadTranscript(findTranscript(projects, ws, idA))
    var uuids: seq[string]
    for e in tr["events"]: uuids.add e["uuid"].getStr
    check uuids == @["u1", "old", "u2"]
    check tr["rest"].getInt == 0

  test "ids that are not session ids are refused":
    expect HistoryError:
      discard findTranscript(projects, ws, r"..\..\secrets")

  test "open chats: live processes' files only, by session id":
    let dir = base / "sessions"
    createDir(dir)
    # A process that has exited: its file stays behind, as after a crash.
    let p = startProcess(getCurrentCompilerExe(), args = ["--version"], options = {poStdErrToStdOut})
    let gone = p.processID
    discard p.waitForExit
    p.close
    check not processAlive(gone)
    let me = getCurrentProcessId()
    check processAlive(me)
    check not processAlive(0) and not processAlive(-1)
    writeFile(dir / $me & ".json", $ %*{"pid": me, "sessionId": idA, "entrypoint": "cli", "kind": "interactive"})
    writeFile(dir / "1.json", $ %*{"pid": me, "sessionId": idA, "entrypoint": "sdk-cli"})
    writeFile(dir / $gone & ".json", $ %*{"pid": gone, "sessionId": idB, "entrypoint": "claude-desktop"})
    writeFile(dir / "2.json", $ %*{"pid": me, "sessionId": "../not-an-id"})
    writeFile(dir / "3.json", "{\"pid\": ")   # half written
    writeFile(dir / "4.json", $ %*[me, idB])
    writeFile(dir / $me & ".abc.key", $ %*{"pid": me, "sessionId": idB})
    let open = openChats(dir)
    check open.len == 1
    check open.getOrDefault(idA).sorted == @["cli", "sdk-cli"]
    check idB notin open
    check openChats(base / "no-such-folder").len == 0
    check openPlace("cli") == "a terminal"
    check openPlace("claude-desktop") == "the Claude desktop app"
    check openPlace("sdk-cli") == "another program"

  test "names: free as they are, else the next free number":
    check freeTitle("Fix the parser", ["Other"]) == "Fix the parser"
    check freeTitle("  Fix   the\nparser ", []) == "Fix the parser"
    check freeTitle("   ", []) == ""
    check freeTitle("↳ Fix", ["↳ Fix"]) == "↳ Fix (2)"
    check freeTitle("↳ Fix", ["↳ Fix", "↳ Fix (2)", "↳ Fix (4)"]) == "↳ Fix (3)"
    # Forking a numbered fork again: its number is replaced, not added to.
    check freeTitle("↳ Fix (2)", ["↳ Fix", "↳ Fix (2)"]) == "↳ Fix (3)"
    check freeTitle("fix", ["Fix"]) == "fix"   # compared exactly
    check freeTitle("Notes (draft)", ["Notes (draft)"]) == "Notes (draft) (2)"

  test "names: long ones are cut so the number shows and the list keeps them":
    let long = "é".repeat(60)   # 120 bytes
    let first = freeTitle(long, [])
    check first.len <= 80 and first.endsWith("…") and first.validateUtf8 == -1
    let second = freeTitle(long, [first])
    check second.len <= 80 and second.endsWith("… (2)") and second.validateUtf8 == -1
    # The history list reads stored names back unchanged.
    writeTranscript(projects / encodeCwd(ws), idA, [
      user("n1", "", "hi"),
      %*{"type": "custom-title", "customTitle": second, "sessionId": idA}])
    check listChats(projects, ws).anyIt(it.title == second)

  # --- deleting (trashChat), with a fake trash: `base/bin` ---

  test "delete: the transcript, its folder and file history go to the trash":
    let dir = projects / encodeCwd(ws)
    writeTranscript(dir, idA, [user("u1", "", "doomed")])
    writeTranscript(dir, idB, [user("u1", "", "kept")])
    createDir(dir / idA / "subagents")
    writeFile(dir / idA / "subagents" / "agent-1.jsonl", "{}\n")
    writeFile(dir / idA / "custom-title.json", "{}")
    createDir(base / "file-history" / idA)
    writeFile(base / "file-history" / idA / "abc@v1", "backup")
    createDir(base / "session-env" / idA)                # empty: removed
    let left = trashChat(projects, ws, idA, fakeTrash)
    check left.len == 0
    check binned() == sorted(@["file-history/" & idA, encodeCwd(ws) & "/" & idA,
                               encodeCwd(ws) & "/" & idA & ".jsonl"])
    check not fileExists(dir / idA & ".jsonl")
    check not dirExists(dir / idA)
    check not dirExists(base / "session-env" / idA)
    check fileExists(dir / idB & ".jsonl")
    let l = listChats(projects, ws)
    check l.len == 1 and l[0].id == idB

  test "delete: only a chat listed for the workspace, by a valid id":
    let dir = projects / encodeCwd(ws)
    writeTranscript(dir, idA, [user("u1", "", "mine")])
    writeTranscript(projects / encodeCwd(ws & "2"), idB, [user("u1", "", "other").withCwd(ws & "2")])
    expect HistoryError: discard trashChat(projects, ws, r"..\..\secrets", fakeTrash)
    expect HistoryError: discard trashChat(projects, ws, idA & "/../x", fakeTrash)
    expect HistoryError: discard trashChat(projects, ws, idB, fakeTrash)   # another workspace's
    writeTranscript(dir, "33333333-3333-4333-8333-333333333333",
                    [assistant("a1", "", %*[{"type": "text", "text": "no prompt"}])])
    expect HistoryError:   # not listed: no prompt
      discard trashChat(projects, ws, "33333333-3333-4333-8333-333333333333", fakeTrash)
    check binned().len == 0
    check fileExists(dir / idA & ".jsonl")

  test "delete: a long folder name shared by prefix keeps the other workspace's transcript":
    let longWs = ws / repeat("deep", 60)
    let enc = encodeCwd(longWs)
    writeTranscript(projects / enc[0 ..< 200] & "-abc123", idA, [user("u1", "", "mine").withCwd(longWs)])
    writeTranscript(projects / enc[0 ..< 200] & "-zzz999", idA, [user("u1", "", "theirs").withCwd(longWs & "x")])
    discard trashChat(projects, longWs, idA, fakeTrash)
    check not fileExists(projects / enc[0 ..< 200] & "-abc123" / idA & ".jsonl")
    check fileExists(projects / enc[0 ..< 200] & "-zzz999" / idA & ".jsonl")

  test "delete: a transcript that can't be moved raises; the rest is best effort":
    let dir = projects / encodeCwd(ws)
    writeTranscript(dir, idA, [user("u1", "", "stuck")])
    expect IOError: discard trashChat(projects, ws, idA, failingTrash)
    check fileExists(dir / idA & ".jsonl")
    createDir(dir / idA)
    createDir(base / "session-env" / idA)
    writeFile(base / "session-env" / idA / "x", "")      # not empty: kept
    let left = trashChat(projects, ws, idA, transcriptOnlyTrash)
    check left.len == 1 and "folder" in left[0]
    check not fileExists(dir / idA & ".jsonl")
    check fileExists(base / "session-env" / idA / "x")

  # --- subagents (history.nim "Subagents") -----------------------------------------

  proc side(n: JsonNode; agentId: string): JsonNode =
    ## `n` as a subagent's record.
    n["isSidechain"] = %true
    n["agentId"] = %agentId
    n

  proc writeSubagent(dir, session, agentId: string; meta: JsonNode;
                     records: openArray[JsonNode]) =
    let sub = dir / session / "subagents"
    createDir(sub)
    writeFile(sub / "agent-" & agentId & ".meta.json", $meta)
    var s = ""
    for r in records: s.add rec(side(r, agentId)) & "\n"
    writeFile(sub / "agent-" & agentId & ".jsonl", s)

  test "subagent: found by its Agent call, read as its own conversation":
    let dir = projects / encodeCwd(ws)
    let transcript = dir / idA & ".jsonl"
    writeTranscript(dir, idA, [user("u1", "", "start one")])
    writeSubagent(dir, idA, "a1b2c3", %*{"agentType": "general-purpose", "description": "Read notes",
      "toolUseId": "toolu_A", "spawnDepth": 1, "requestShape": "foreground", "finished": true}, [
      user("s1", "", "Read notes.txt and say what it says."),
      %*{"type": "attachment", "uuid": "s2", "parentUuid": "s1", "isSidechain": true},
      assistant("s3", "s2", %*[{"type": "thinking", "thinking": "Reading the file."}]),
      assistant("s4", "s3", %*[{"type": "tool_use", "id": "tr", "name": "Read",
                                "input": {"file_path": "notes.txt"}}]),
      user("s5", "s4", %*[{"type": "tool_result", "tool_use_id": "tr", "content": "hello"}]),
      assistant("s6", "s5", %*[{"type": "text", "text": "It says hello."}])])
    check subagentDir(transcript) == dir / idA / "subagents"
    let r = loadSubagent(transcript, "toolu_A")
    check r["found"].getBool and r["finished"].getBool and not r["background"].getBool
    check r["agentId"].getStr == "a1b2c3" and r["description"].getStr == "Read notes"
    let evs = r["events"].getElems
    check evs.mapIt(it["uuid"].getStr) == @["s1", "s3", "s4", "s5", "s6"]
    check evs[0]["message"]["content"][0]["type"].getStr == "prompt"
    check evs[0]["message"]["content"][0]["text"].getStr == "Read notes.txt and say what it says."
    check evs[1]["message"]["content"][0]["thinking"].getStr == "Reading the file."
    check r["next"].getInt == getFileSize(dir / idA / "subagents" / "agent-a1b2c3.jsonl")
    check r["agents"]["toolu_A"]["finished"].getBool
    # The main transcript never shows a subagent's records, nor does a
    # subagent's read show the main chain's.
    check loadTranscript(transcript)["events"].len == 1
    check not loadSubagent(transcript, "toolu_other")["found"].getBool
    check not loadSubagent(transcript, "")["found"].getBool

  test "subagent: read again from an offset, a half-written last line left for later":
    let dir = projects / encodeCwd(ws)
    let transcript = dir / idA & ".jsonl"
    writeTranscript(dir, idA, [user("u1", "", "go")])
    writeSubagent(dir, idA, "aa11", %*{"description": "Count", "toolUseId": "toolu_B",
      "requestShape": "background"}, [
      user("s1", "", "Count the files."),
      assistant("s2", "s1", %*[{"type": "tool_use", "id": "t1", "name": "Glob", "input": {"pattern": "*"}},
                               ])])
    let path = dir / idA / "subagents" / "agent-aa11.jsonl"
    var r = loadSubagent(transcript, "toolu_B")
    check r["found"].getBool and not r["finished"].getBool and r["background"].getBool
    check r["events"].len == 2
    let first = r["next"].getInt
    # Parallel calls: the second call's result is off the parent chain.
    var more = ""
    more.add rec(side(assistant("s3", "s2", %*[{"type": "tool_use", "id": "t2", "name": "Glob",
                                                "input": {"pattern": "*.nim"}}]), "aa11")) & "\n"
    more.add rec(side(user("s4", "s2", %*[{"type": "tool_result", "tool_use_id": "t1", "content": "a"}]), "aa11")) & "\n"
    more.add rec(side(user("s5", "s3", %*[{"type": "tool_result", "tool_use_id": "t2", "content": "b"}]), "aa11")) & "\n"
    more.add """{"type":"assistant","uuid":"s6","parentUuid":"s5","isSidechain":true,"message":{"content":[{"type":"te"""
    let f = open(path, fmAppend)
    f.write more
    f.close()
    r = loadSubagent(transcript, "toolu_B", first)
    check r["events"].getElems.mapIt(it["uuid"].getStr) == @["s3", "s4", "s5"]
    check r["next"].getInt == getFileSize(path) - ("""{"type":"assistant","uuid":"s6","parentUuid":"s5","isSidechain":true,"message":{"content":[{"type":"te""").len
    # Nothing new: no events, the same offset.
    let again = loadSubagent(transcript, "toolu_B", r["next"].getInt)
    check again["events"].len == 0 and again["next"].getInt == r["next"].getInt
    # The record ends: it comes in the next read.
    let g = open(path, fmAppend)
    g.write "xt\",\"text\":\"Two.\"}]}}\n"
    g.close()
    let last = loadSubagent(transcript, "toolu_B", r["next"].getInt)
    check last["events"].getElems.mapIt(it["uuid"].getStr) == @["s6"]
    check last["events"][0]["message"]["content"][0]["text"].getStr == "Two."

  test "subagent: nested ones share the folder; meta files that don't parse are skipped":
    let dir = projects / encodeCwd(ws)
    let transcript = dir / idA & ".jsonl"
    writeTranscript(dir, idA, [user("u1", "", "go")])
    writeSubagent(dir, idA, "top1", %*{"description": "Outer", "toolUseId": "toolu_O",
      "spawnDepth": 1, "finished": true}, [user("s1", "", "Start a nested one.")])
    writeSubagent(dir, idA, "inner2", %*{"description": "Inner", "toolUseId": "toolu_I",
      "spawnDepth": 2, "parentAgentId": "top1"}, [user("n1", "", "Read b.txt.")])
    writeFile(dir / idA / "subagents" / "agent-broken.meta.json", "{not json")
    writeFile(dir / idA / "subagents" / "agent-..%2f.meta.json", $(%*{"toolUseId": "toolu_X"}))
    let metas = subagentMetas(transcript).sortedByIt(it.agentId)
    check metas.mapIt(it.agentId) == @["inner2", "top1"]
    check metas[0].parentAgentId == "top1" and not metas[0].finished
    check findSubagent(transcript, "toolu_I").description == "Inner"
    let r = loadSubagent(transcript, "toolu_I")
    check r["found"].getBool and r["events"][0]["message"]["content"][0]["text"].getStr == "Read b.txt."
    let states = subagentStates(transcript)
    check states["toolu_O"]["finished"].getBool and not states["toolu_I"]["finished"].getBool
    check states["toolu_I"]["agentId"].getStr == "inner2"
    check not states["toolu_O"]["stopped"].getBool
    check subagentStates(dir / idB & ".jsonl").len == 0   # no folder

  test "subagent: one stopped by the user never finishes":
    let dir = projects / encodeCwd(ws)
    let transcript = dir / idA & ".jsonl"
    writeTranscript(dir, idA, [user("u1", "", "go")])
    writeSubagent(dir, idA, "st0p", %*{"description": "Sleep", "toolUseId": "toolu_S",
      "requestShape": "background", "stoppedByUser": true}, [user("s1", "", "Sleep.")])
    check subagentStates(transcript)["toolu_S"]["stopped"].getBool
    let r = loadSubagent(transcript, "toolu_S")
    check r["stopped"].getBool and not r["finished"].getBool

  test "transcript: an Agent result and a background subagent's notification":
    let dir = projects / encodeCwd(ws)
    let note = "<task-notification>\n<task-id>a88</task-id>\n<tool-use-id>toolu_BG</tool-use-id>\n" &
      "<output-file>C:\\x.output</output-file>\n<status>completed</status>\n" &
      "<summary>Agent \"Read a.txt\" finished</summary>\n<result>alpha</result>\n" &
      "<usage><subagent_tokens>22509</subagent_tokens><tool_uses>2</tool_uses>" &
      "<duration_ms>2943</duration_ms></usage>\n</task-notification>"
    writeTranscript(dir, idA, [
      user("u1", "", "Start one in the background."),
      assistant("a1", "u1", %*[{"type": "tool_use", "id": "toolu_BG", "name": "Agent",
                                "input": {"description": "Read a.txt", "prompt": "Read a.txt"}}]),
      user("u2", "a1", %*[{"type": "tool_result", "tool_use_id": "toolu_BG",
                           "content": "Async agent launched successfully."}],
           %*{"toolUseResult": {"isAsync": true, "status": "async_launched", "agentId": "a88",
                                "description": "Read a.txt", "prompt": "Read a.txt",
                                "outputFile": "C:\\x.output"}}),
      assistant("a2", "u2", %*[{"type": "text", "text": "It's running."}]),
      user("u3", "a2", note, %*{"origin": {"kind": "task-notification"}, "promptSource": "system"}),
      assistant("a3", "u3", %*[{"type": "text", "text": "It said alpha."}])])
    let evs = loadTranscript(dir / idA & ".jsonl")["events"].getElems
    check evs.mapIt(it["uuid"].getStr) == @["u1", "a1", "u2", "a2", "u3", "a3"]
    check evs[2]["tool_use_result"] == %*{"agentId": "a88", "status": "async_launched", "isAsync": true}
    let n = evs[4]["message"]["content"][0]
    check n["type"].getStr == "task_notification" and n["tool_use_id"].getStr == "toolu_BG"
    check n["status"].getStr == "completed" and n["summary"].getStr == "Agent \"Read a.txt\" finished"
    check n["tool_uses"].getInt == 2 and n["duration_ms"].getInt == 2943
    # Not a prompt in the history list.
    check listChats(projects, ws)[0].prompts == 1

  test "transcript: a foreground Agent result passes its counts":
    let dir = projects / encodeCwd(ws)
    writeTranscript(dir, idA, [
      user("u1", "", "One in the foreground."),
      assistant("a1", "u1", %*[{"type": "tool_use", "id": "toolu_FG", "name": "Agent",
                                "input": {"description": "Read", "prompt": "Read a.txt"}}]),
      user("u2", "a1", %*[{"type": "tool_result", "tool_use_id": "toolu_FG", "content": "alpha"}],
           %*{"toolUseResult": {"status": "completed", "agentId": "fg1", "totalDurationMs": 7813,
                                "totalToolUseCount": 3, "totalTokens": 24738, "prompt": "Read a.txt",
                                "content": [{"type": "text", "text": "alpha"}]}})])
    let evs = loadTranscript(dir / idA & ".jsonl")["events"].getElems
    check evs[2]["tool_use_result"] == %*{"agentId": "fg1", "status": "completed",
                                          "totalToolUseCount": 3, "totalDurationMs": 7813}
