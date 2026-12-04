## A stand-in for the `claude` CLI in a lean Haiku call (nimium/haiku),
## compiled by tests/thaiku.nim (a real executable, so the same tests run on
## Windows, macOS and Linux). It reads stdin to its end first, as `claude
## -p` does with stream-json input, so a caller that never closes stdin
## hangs it. It then writes `<mode>.report.json` beside itself (its
## arguments, working folder, a few environment variables and the message it
## got) and answers as its file name says:
##
## - `haikuok`: the message's text echoed back as "Echo: <text>", in three
##   `text_delta`s 80 ms apart, then `assistant` and `result`;
## - `haikunodelta`: the same answer with no `stream_event`s;
## - `haikuslow`: one delta, then nothing for 30 s;
## - `haikusignedout`: `authentication_failed`, as an expired sign-in gives;
## - `haikufail`: a line of plain text and exit 2, no `result`.

import std/[os, json, strutils]

let mode = getAppFilename().extractFilename.changeFileExt("")
let input = stdin.readAll()

var content = ""
for line in input.splitLines:
  if line.strip.len == 0: continue
  try:
    let n = parseJson(line)
    if n{"type"}.getStr == "user": content = n{"message", "content"}.getStr
  except CatchableError: discard

writeFile(getAppFilename().parentDir / mode & ".report.json", $(%*{
  "args": commandLineParams(), "cwd": getCurrentDir(),
  "apiKey": existsEnv("ANTHROPIC_API_KEY"), "claudeCode": existsEnv("CLAUDECODE"),
  "path": existsEnv("PATH"), "content": content, "lines": input.strip.splitLines.len}))

proc emit(n: JsonNode) =
  stdout.write $n & "\n"
  stdout.flushFile

proc delta(t: string) =
  emit %*{"type": "stream_event", "event": {"type": "content_block_delta", "index": 0,
          "delta": {"type": "text_delta", "text": t}}}

let answer = "Echo: " & content
emit %*{"type": "system", "subtype": "init", "model": "claude-haiku-5-5"}
case mode
of "haikuok":
  let third = answer.len div 3
  for part in [answer[0 ..< third], answer[third ..< 2 * third], answer[2 * third .. ^1]]:
    delta part
    sleep 80
  emit %*{"type": "assistant", "message": {"content": [{"type": "text", "text": answer}]}}
  emit %*{"type": "result", "subtype": "success", "is_error": false, "result": answer}
of "haikunodelta":
  emit %*{"type": "assistant", "message": {"content": [{"type": "text", "text": answer}]}}
  emit %*{"type": "result", "subtype": "success", "is_error": false, "result": answer}
of "haikuslow":
  delta "Echo: "
  sleep 30_000
of "haikusignedout":
  emit %*{"type": "assistant", "error": "authentication_failed",
          "message": {"content": [{"type": "text", "text": "Not logged in · Please run /login"}]}}
  emit %*{"type": "result", "subtype": "success", "is_error": true,
          "result": "Not logged in · Please run /login"}
  quit 1
of "haikufail":
  stdout.write "Error: boom\n"
  quit 2
else:
  stdout.write "fakehaiku: unknown mode " & mode & "\n"
  quit 3
