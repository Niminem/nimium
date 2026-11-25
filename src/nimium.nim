## nimium - a browser-based IDE for Nim, with Claude Code chat built in.
##
##   nimium [folder] [--serve[:port]]
##
## `folder` is the workspace (default: the current directory). `--serve`
## runs without launching a browser window, for development: open
## http://127.0.0.1:<port> yourself (default port 8765).

import std/[os, strutils, locks]
import neel
import nimium/claude

var workspace: string
  ## Absolute workspace path; written once in main before `startApp`.

proc pushClaudeEvents(ctx: int; sessionId: string; lines: seq[string]) {.nimcall, gcsafe.} =
  ## `EventSink` for every chat session: forwards a batch of event lines to
  ## the window that started the session (`ctx` is its id). Events for a
  ## window that has gone away are dropped.
  let win = window(ctx)
  if win.isSome:
    try:
      jsSend(win.get.js, "claudeEvents", @[%sessionId, %lines])
    except CatchableError:
      discard  # disconnected between the lookup and the send

proc workspaceRoot(): string {.expose.} =
  {.cast(gcsafe).}: workspace

var chatListLock: Lock
initLock(chatListLock)

proc chatListPath(): string =
  {.cast(gcsafe).}: workspace / ".nimium" / "chats.json"

proc loadChatList(): JsonNode {.expose.} =
  ## The chat tabs saved for this workspace (the page's own data; nimium
  ## only stores it). Kept in the workspace, not in localStorage, because
  ## Neel serves each run on a new port, which is a new origin.
  withLock chatListLock:
    let path = chatListPath()
    result = newJArray()
    if fileExists(path):
      try: result = parseJson(readFile(path))
      except CatchableError: discard

proc saveChatList(list: JsonNode) {.expose.} =
  withLock chatListLock:
    let path = chatListPath()
    createDir(path.parentDir)
    writeFile(path, pretty(list))

proc claudeStart(sessionId = ""; resume = false; model = ""): string {.expose.} =
  ## Starts a chat session in the workspace and returns its id (a new one
  ## when `sessionId` is empty). Events arrive through `claudeEvents`.
  result = if sessionId.len > 0: sessionId else: newSessionId()
  let root = block:
    {.cast(gcsafe).}: workspace
  startSession(result, SessionOptions(cwd: root, resume: resume, model: model),
               pushClaudeEvents, currentWindowId())

proc claudeSend(sessionId, text: string) {.expose.} =
  sendUserMessage(sessionId, text)

proc claudeInterrupt(sessionId: string) {.expose.} =
  interrupt(sessionId)

proc claudeRespond(sessionId, requestId: string; allow: bool; message = "") {.expose.} =
  respondPermission(sessionId, requestId, allow, message)

proc claudeStop(sessionId: string) {.expose.} =
  stopSession(sessionId)

proc claudeSessions(): seq[string] {.expose.} =
  sessionIds()

proc main() =
  var serve = false
  var port = 0
  var folder = ""
  for arg in commandLineParams():
    if arg == "--serve":
      serve = true
      port = 8765
    elif arg.startsWith("--serve:"):
      serve = true
      port = parseInt(arg["--serve:".len .. ^1])
    elif folder.len == 0:
      folder = arg
    else:
      quit "usage: nimium [folder] [--serve[:port]]", 2
  workspace = absolutePath(if folder.len > 0: folder else: getCurrentDir())
  if not dirExists(workspace):
    quit "nimium: not a folder: " & workspace, 2
  try:
    startApp(webDir = "web", serve = serve, port = port,
             size = some((1280, 820)))
  finally:
    stopAll()

when isMainModule:
  main()
