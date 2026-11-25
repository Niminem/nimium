## nimium - a browser-based IDE for Nim, with Claude Code chat built in.
##
##   nimium [folder] [--serve[:port]]
##
## `folder` is the workspace (default: the current directory). `--serve`
## runs without launching a browser window, for development: open
## http://127.0.0.1:<port> yourself (default port 8765).

import std/[os, strutils, locks]
import neel
import nimium/[claude, files, history]

var workspace: string
  ## Absolute workspace path; written once in main before `startApp`.

proc root(): string =
  {.cast(gcsafe).}: workspace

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

# --- page state in <workspace>/.nimium/ --------------------------------------------
# The page's own data; nimium only stores it. Kept in the workspace, not in
# localStorage, because Neel serves each run on a new port (a new origin).

var stateLock: Lock
initLock(stateLock)

proc loadState(name: string; default: JsonNode): JsonNode =
  withLock stateLock:
    let path = root() / ".nimium" / name
    result = default
    if fileExists(path):
      try: result = parseJson(readFile(path))
      except CatchableError: discard

proc saveState(name: string; data: JsonNode) =
  withLock stateLock:
    let path = root() / ".nimium" / name
    createDir(path.parentDir)
    writeFile(path, pretty(data))

proc loadChatList(): JsonNode {.expose.} =
  ## The chat tabs saved for this workspace.
  loadState("chats.json", newJArray())

proc saveChatList(list: JsonNode) {.expose.} =
  saveState("chats.json", list)

proc loadLayout(): JsonNode {.expose.} =
  ## Panel widths and the like (see web/layout.js).
  loadState("layout.json", newJObject())

proc saveLayout(layout: JsonNode) {.expose.} =
  saveState("layout.json", layout)

# --- files (see nimium/files: every path is relative to the workspace) ----------------

proc listDir(relPath: string): seq[DirEntry] {.expose.} =
  listDirIn(root(), relPath)

proc statFile(relPath: string): FileStat {.expose.} =
  statIn(root(), relPath)

proc readTextFile(relPath: string): TextFile {.expose.} =
  ## Refused with `TooLargeError` over 10 MB and `BinaryFileError` for
  ## binary or non-UTF-8 files; `PathError` for paths outside the workspace.
  readTextIn(root(), relPath)

proc writeTextFile(relPath, text: string; bom = false): FileStat {.expose.} =
  writeTextIn(root(), relPath, text, bom)

proc createFile(relPath: string): DirEntry {.expose.} =
  ## `ExistsError` if something is already there.
  createFileIn(root(), relPath)

proc createFolder(relPath: string): DirEntry {.expose.} =
  createDirIn(root(), relPath)

proc renameEntry(src, dst: string): DirEntry {.expose.} =
  ## Rename or move; never overwrites. The workspace folder is refused.
  renameIn(root(), src, dst)

proc trashEntry(relPath: string) {.expose.} =
  ## Moves a file or folder to the Recycle Bin.
  trashIn(root(), relPath)

# --- chat ----------------------------------------------------------------------------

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

proc claudeSessionState(sessionId: string): SessionState {.expose.} =
  ## For a reloaded page: `running`, `openTurns` and the `pending` approval
  ## request lines of a session.
  sessionState(sessionId)

# --- earlier chats (see nimium/history) -----------------------------------------------

proc chatHistory(): seq[ChatSummary] {.expose.} =
  ## Every earlier Claude Code chat in this workspace, newest first,
  ## including ones started outside nimium.
  listChats(defaultProjectsDir(), root())

proc chatTranscript(sessionId: string): JsonNode {.expose.} =
  ## `{"events": [...], "omitted": n}` for an earlier chat, or `{"events": []}`
  ## when it has no transcript (yet).
  let path = findTranscript(defaultProjectsDir(), root(), sessionId)
  if path.len == 0: %*{"events": [], "omitted": 0}
  else: loadTranscript(path)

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
    # A 10 MB file grows when JSON-escaped; leave room for saving one.
    startApp(webDir = "web", serve = serve, port = port,
             size = some((1280, 820)), maxMessageSize = 48 * 1024 * 1024)
  finally:
    stopAll()

when isMainModule:
  main()
