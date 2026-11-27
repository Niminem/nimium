## nimium - a browser-based IDE for Nim, with Claude Code chat built in.
##
##   nimium [folder] [--port:N] [--no-open]
##
## `folder` is the workspace (default: the current directory). nimium always
## runs as a server (Neel's serve mode) on http://127.0.0.1:<port> and keeps
## running until Ctrl-C, closing the terminal, or the power button in the
## page (`quitNimium`). Closing the browser tab does not stop it, so running
## chats survive a closed or discarded tab.
##
## Port: 8765, or the next free one up to `PortTries` ports on, so several
## workspaces can run at once. `--port:N` pins one and fails if it is taken.
## The port is probed before `startApp`, with the socket options Neel's own
## listener uses, because Neel's serve mode needs a fixed port.
##
## Once the server accepts connections, a helper thread opens the URL in the
## default browser (`std/browsers`). `--no-open` skips that: for dev previews
## that restart the server often, and for a machine nobody sits at.
##
## One nimium per workspace (`nimium/instance`): a second launch on a folder
## that already has one prints its URL, opens it (unless `--no-open`) and
## exits with 0, whatever `--port` says. The page then moves to the new tab,
## as for any second tab in serve mode.

import std/[os, strutils, locks, net, nativesockets, browsers, times]
when defined(windows):
  from std/winlean import SO_EXCLUSIVEADDRUSE
import neel
import nimium/[claude, files, history, instance, nimcheck, search, suggest]

const
  DefaultPort = 8765
  PortTries = 20
  Usage = "usage: nimium [folder] [--port:N] [--no-open]"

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
# localStorage, because the port (and so the origin) can change between runs.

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

proc listFiles(): FileList {.expose.} =
  ## Every file in the workspace for quick open, walked when it opens (see
  ## `listFilesIn`: no dot-folders or nimcache, capped at `MaxListedFiles`).
  listFilesIn(root())

proc findInFiles(query: string; matchCase = false; wholeWord = false; seq = 0): SearchResult {.expose.} =
  ## Find in files (see nimium/search): every match of `query` in the
  ## files quick open lists, at most `MaxSearchMatches`; "cancelled" once a
  ## search with a higher `seq` started.
  searchIn(root(), query, matchCase, wholeWord, seq)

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
  ## Moves a file or folder to the Recycle Bin (Windows) or Trash (macOS).
  trashIn(root(), relPath)

# --- nim check (see nimium/nimcheck) --------------------------------------------------

proc nimCheck(relPath: string): CheckResult {.expose.} =
  ## `nim check` on a workspace .nim file. Problems come with
  ## workspace-relative paths; "cancelled" when a newer check of the same
  ## file started.
  checkIn(root(), relPath)

# --- nimsuggest (see nimium/suggest) ------------------------------------------------
# `path` is workspace-relative, or the absolute path of a file outside the
# workspace that an earlier answer pointed to (the read-only tabs).

proc nimSuggest(command, path: string; line, col: int; text = ""; dirty = false): SuggestResult {.expose.} =
  ## nimsuggest's `command` ("def"; "sug" for completion; "con" unused) at a
  ## 1-based line and byte column. With `dirty`, `text` stands in for the
  ## file on disk.
  if command notin ["def", "sug", "con"]:
    return SuggestResult(status: "error", message: "unknown command: " & command)
  if path.isAbsolute: askExternal(root(), path, command, line, col, text, dirty)
  else: askIn(root(), path, command, line, col, text, dirty)

proc pointedTo(path: string): string =
  if not isPointedTo(path):
    raise newException(PathError, "not a file nimsuggest pointed to: " & path)
  path

proc readExternalFile(path: string): TextFile {.expose.} =
  readTextAt(pointedTo(path))

proc statExternalFile(path: string): FileStat {.expose.} =
  statAt(pointedTo(path))

proc writeExternalFile(path, text: string; bom = false): FileStat {.expose.} =
  ## Only after the user unlocked the tab (the page asks first).
  writeTextAt(pointedTo(path), text, bom)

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

# --- app -----------------------------------------------------------------------------

proc quitNimium() {.expose.} =
  ## The power button. `startApp` returns and `main` stops every chat
  ## (interrupt, then kill after a grace period), every `nim check` and
  ## nimsuggest.
  ## The page asks first.
  quitApp()

proc portFree(port: int): bool =
  ## Whether 127.0.0.1:`port` can be bound right now, probed with the
  ## options Neel's listener sets (exclusive use on Windows, SO_REUSEADDR
  ## elsewhere), so a port in TIME_WAIT counts as free, as it does for Neel.
  let s = newSocket()
  try:
    when defined(windows):
      s.getFd.setSockOptInt(SOL_SOCKET, SO_EXCLUSIVEADDRUSE, 1)
    else:
      s.setSockOpt(OptReuseAddr, true)
    s.bindAddr(Port(port), "127.0.0.1")
    result = true
  except OSError:
    result = false
  finally:
    s.close()

proc openWhenListening(port: int) {.thread.} =
  ## Opens the default browser once the server accepts connections; gives
  ## up after 10 s (the server failed to start, and said so on stderr).
  let deadline = epochTime() + 10
  while epochTime() < deadline:
    let s = newSocket()
    try:
      s.connect("127.0.0.1", Port(port), timeout = 500)
      s.close()
      openDefaultBrowser("http://127.0.0.1:" & $port)
      return
    except CatchableError:
      s.close()
      sleep(50)

proc handOver(open: bool) =
  ## Another nimium holds this workspace: point at it and return. It takes
  ## the lock before it picks a port, so wait a little for the port.
  var port = 0
  let deadline = epochTime() + 5
  while true:
    port = ownerPort(workspace)
    if port > 0 or epochTime() >= deadline: break
    sleep(100)
  if port == 0:
    quit "nimium: another nimium is starting on " & workspace &
         " but has not published its port; see " & lockPath(workspace), 1
  echo "nimium: already running for ", workspace, " on http://127.0.0.1:", port
  if open:
    openWhenListening(port)

proc main() =
  var port = 0
  var open = true
  var folder = ""
  for arg in commandLineParams():
    if arg == "--no-open":
      open = false
    elif arg.startsWith("--port:") or arg.startsWith("--port="):
      try: port = parseInt(arg["--port:".len .. ^1])
      except ValueError: quit Usage, 2
      if port notin 1 .. 65535: quit "nimium: not a port: " & $port, 2
    elif arg in ["-h", "--help"]:
      echo Usage
      return
    elif arg.startsWith("-") or folder.len > 0:
      quit Usage, 2
    else:
      folder = arg
  workspace = absolutePath(if folder.len > 0: folder else: getCurrentDir())
  if not dirExists(workspace):
    quit "nimium: not a folder: " & workspace, 2
  var lock: InstanceLock  # held until the process exits
  var locked = false
  try:
    if not tryLock(workspace, lock):
      handOver(open)
      return
    locked = true
  except OSError, IOError:
    let e = getCurrentException()
    stderr.writeLine "nimium: no workspace lock, a second nimium could start here: ", e.msg
  if port > 0:
    if not portFree(port):
      quit "nimium: port " & $port & " is in use (another nimium?)", 1
  else:
    for p in DefaultPort ..< DefaultPort + PortTries:
      if portFree(p):
        port = p
        break
    if port == 0:
      quit "nimium: ports " & $DefaultPort & "-" & $(DefaultPort + PortTries - 1) &
           " are all in use; pick one with --port:N", 1
  if locked:
    try: lock.publish(port)
    except OSError as e: stderr.writeLine "nimium: ", e.msg
  echo "nimium: ", workspace, " on http://127.0.0.1:", port,
       " (Ctrl-C or the power button stops it)"
  var opener: Thread[int]
  if open:
    createThread(opener, openWhenListening, port)
  try:
    # A 10 MB file grows when JSON-escaped; leave room for saving one.
    startApp(webDir = "web", serve = true, port = port,
             maxMessageSize = 48 * 1024 * 1024)
  finally:
    stopChecks()
    stopSearches()
    stopSuggest()
    stopAll()

when isMainModule:
  main()
