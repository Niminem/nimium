## Reading Claude Code transcripts (nimium/history) from a fake projects
## folder. No network, no claude, no Neel.
##
##   nim r tests/thistory.nim

import std/[os, json, strutils, times, unittest, algorithm]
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
    check tr["rest"].getInt == 0
    check tr["at"].len == 7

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
