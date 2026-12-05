## Nimium - a browser-based IDE for Nim, with Claude Code chat built in.
##
##   nimium [folder] [--port:N] [--no-open]
##
## `folder` is the workspace (default: the current directory). Nimium always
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
## Besides Neel's WebSocket calls (the `{.expose.}` procs below), two custom
## routes: `PUT /upload/<id>?offset=N`, the chunks of files dropped into the
## tree from the OS (see "copies from the OS") and of big saves (see
## "chunked saves"; `maxBodySize` is set just above the page's 8 MiB
## chunks), and `GET /workspace/<path>`, images for
## the Markdown preview and the image tabs (`workspaceImage`).
##
## One Nimium per workspace (`nimium/instance`): a second launch on a folder
## that already has one prints its URL, opens it (unless `--no-open`) and
## exits with 0, whatever `--port` says. The page then moves to the new tab,
## as for any second tab in serve mode.

import std/[os, strutils, locks, net, nativesockets, browsers, times, tables, sets, sysrand]
when defined(windows):
  from std/winlean import SO_EXCLUSIVEADDRUSE
import neel
import nimium/[bigfile, claude, files, haiku, history, instance, nimcheck, outside, pty, review,
               search, shell, spawn, suggest, terminal]

const
  DefaultPort = 8765
  PortTries = 20
  ChunkSize = 8 * 1024 * 1024
    ## What the page sends per `PUT /upload/<id>` (editor.js, `CHUNK`).
  UploadIdleSecs = 600.0
    ## An upload with no chunk for this long is dropped (a closed tab).
  Usage = "usage: nimium [folder] [--port:N] [--no-open]"

var workspace: string
  ## Absolute workspace path; written once in main before `startApp`. It is
  ## the folder's real path (`expandFilename`): symlinks resolved on macOS
  ## and Linux (`realpath`; macOS's `/var` is `/private/var`), the OS's full
  ## form on Windows (`GetFullPathNameW`: backslashes, no `..`; junctions
  ## kept). That is the path Claude Code sees as its working directory and
  ## names its transcript folder after, the path in its tool calls, and the
  ## path a terminal's folder is read as, so they all compare equal to it.

proc root(): string =
  {.cast(gcsafe).}: workspace

# Reviewing Claude's edits (see nimium/review): the one review of this
# workspace, used by chats' owner threads (`pushClaudeEvents`) and Neel's
# workers (the `review*` procs below), so always under `reviewLock`.
var
  reviewLock: Lock
  theReview: Review
initLock(reviewLock)

template withReview(r, body: untyped) =
  withLock reviewLock:
    {.cast(gcsafe).}:
      if theReview.root.len == 0: theReview = initReview(workspace)
      template r: untyped = theReview
      body

# The `.nim` files changed during a turn, by any means (Bash included; see
# "Stamps" in nimium/nimcheck, decided 2026-12-04): each chat's files as its
# turn started, by session id, taken on the turn's `system` / `init` and
# compared on its `result`. An `init` while a snapshot is open (a turn that
# never ended: the process stopped) keeps the older one, so nothing is lost.
# Asides only read, so they get none.
var
  turnLock: Lock
  turnStamps: Table[string, NimStamps]   ## guarded by turnLock
initLock(turnLock)

proc asideIds(): HashSet[string]

proc turnEvent(line: string): string =
  ## "init" for the event that starts every turn, "result" for the one that
  ## ends it, else "". Key order varies: a match is confirmed by parsing.
  if "\"subtype\":\"init\"" in line and "\"type\":\"system\"" in line:
    try:
      let ev = parseJson(line)
      if ev{"type"}.getStr == "system" and ev{"subtype"}.getStr == "init": return "init"
    except CatchableError: discard
  elif "\"type\":\"result\"" in line:
    try:
      if parseJson(line){"type"}.getStr == "result": return "result"
    except CatchableError: discard
  ""

proc turnStarted(sessionId: string) =
  {.cast(gcsafe).}:
    withLock turnLock:
      if sessionId in turnStamps: return
  {.cast(gcsafe).}:   # forward-declared, so not inferred; it is (stateLock)
    if sessionId in asideIds(): return
  let stamps = nimStampsIn(root())
  {.cast(gcsafe).}:
    withLock turnLock:
      if sessionId notin turnStamps: turnStamps[sessionId] = stamps

proc turnEnded(sessionId: string): string =
  ## A `nimium` / `nim-files` event with the `.nim` files the turn changed
  ## and deleted, or "" when there are none (or no snapshot).
  var before: NimStamps
  var had = false
  {.cast(gcsafe).}:
    withLock turnLock:
      if sessionId in turnStamps:
        had = true
        before = move turnStamps[sessionId]
        turnStamps.del sessionId
  if not had: return ""
  let ch = changedNimFiles(before, nimStampsIn(root()))
  if ch.changed.len == 0 and ch.deleted.len == 0: return ""
  $(%*{"type": "nimium", "subtype": "nim-files", "changed": ch.changed, "deleted": ch.deleted})

proc pushClaudeEvents(ctx: int; sessionId: string; lines: seq[string]) {.nimcall, gcsafe.} =
  ## `EventSink` for every chat session: forwards a batch of event lines to
  ## the window that started the session (`ctx` is its id). Events for a
  ## window that has gone away are dropped. The files the events name
  ## outside the workspace become readable first (`nimium/outside`), so a
  ## link the page shows always opens, and an Edit or Write result starts
  ## its file's review (`nimium/review`) before the page hears of the edit,
  ## whether or not a page is connected. A turn's `result` comes after a
  ## `nim-files` event when the turn changed `.nim` files (see above).
  var sent = newSeqOfCap[string](lines.len)
  for line in lines:
    notePaths(line)
    if "\"originalFile\"" in line:
      try:
        withReview r: discard r.noteLine(line)
      except CatchableError as e:
        stderr.writeLine "Nimium: could not note an edit for review: ", e.msg
    case turnEvent(line)
    of "init": turnStarted(sessionId)
    of "result":
      let ev = turnEnded(sessionId)
      if ev.len > 0: sent.add ev
    else: discard
    sent.add line
  let win = window(ctx)
  if win.isSome:
    try:
      jsSend(win.get.js, "claudeEvents", @[%sessionId, %sent])
    except CatchableError:
      discard  # disconnected between the lookup and the send

proc workspaceRoot(): string {.expose.} =
  {.cast(gcsafe).}: workspace

# --- page state in <workspace>/.nimium/ --------------------------------------------
# The page's own data; Nimium only stores it. Kept in the workspace, not in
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

proc dropFromState(name, id: string; hasId: proc (n: JsonNode; id: string): bool {.nimcall, gcsafe.}) =
  ## Removes the entries `hasId` matches from the JSON list in `name`, read
  ## and written under one lock (a save from the page can't fall between).
  withLock stateLock:
    let path = root() / ".nimium" / name
    if not fileExists(path): return
    var list: JsonNode
    try: list = parseJson(readFile(path))
    except CatchableError: return
    if list.kind != JArray: return
    var kept = newJArray()
    for n in list:
      if not hasId(n, id): kept.add n
    if kept.len != list.len: writeFile(path, pretty(kept))

proc loadChatList(): JsonNode {.expose.} =
  ## The chat tabs saved for this workspace.
  loadState("chats.json", newJArray())

proc saveChatList(list: JsonNode) {.expose.} =
  saveState("chats.json", list)

proc chatItemsName(sessionId: string): string =
  ## `chats/<id>.json`; a session id is a UUID, so anything else is refused
  ## (it becomes part of a path).
  if sessionId.len == 0 or sessionId.len > 64 or
      not sessionId.allCharsInSet({'a'..'z', 'A'..'Z', '0'..'9', '-'}):
    raise newException(ValueError, "not a chat id: " & sessionId)
  "chats" / sessionId & ".json"

proc loadChatItems(sessionId: string): JsonNode {.expose.} =
  ## What a chat showed that its transcript doesn't have: answered approval
  ## cards and Nimium's own notes, in order (see "page-only items" in
  ## web/app.js). An empty list for a chat that has none.
  loadState(chatItemsName(sessionId), newJArray())

proc saveChatItems(sessionId: string; items: JsonNode) {.expose.} =
  ## Replaces the chat's list (the page caps it). `deleteChat` deletes it.
  saveState(chatItemsName(sessionId), items)

proc loadVoice(): JsonNode {.expose.} =
  ## Read aloud's voice and speed (web/speech.js): per workspace, since
  ## Nimium has no per-user state yet.
  loadState("voice.json", newJObject())

proc saveVoice(settings: JsonNode) {.expose.} =
  saveState("voice.json", settings)

proc loadLayout(): JsonNode {.expose.} =
  ## Panel widths and the like (see web/layout.js).
  loadState("layout.json", newJObject())

proc saveLayout(layout: JsonNode) {.expose.} =
  saveState("layout.json", layout)

# --- files (see nimium/files: every path is relative to the workspace) ----------------

proc listDir(relPath: string): DirListing {.expose.} =
  ## A folder's entries and its modified time (`listDirStampedIn`).
  listDirStampedIn(root(), relPath)

proc diskStamps(relPaths: seq[string]): seq[float] {.expose.} =
  ## Modified times of the tree's open folders and the open files, -1 for
  ## a missing one: the page's disk check every 2 s (`stampsIn`).
  stampsIn(root(), relPaths)

proc listFiles(): FileList {.expose.} =
  ## Every file in the workspace for quick open, walked when it opens (see
  ## `listFilesIn`: no dot-folders, nimcache or files git ignores, capped at
  ## `MaxListedFiles`).
  listFilesIn(root())

proc findInFiles(query: string; matchCase = false; wholeWord = false; seq = 0): SearchResult {.expose.} =
  ## Find in files (see nimium/search): every match of `query` in the
  ## files quick open lists, at most `MaxSearchMatches`; "cancelled" once a
  ## search with a higher `seq` started.
  searchIn(root(), query, matchCase, wholeWord, seq)

proc statFile(relPath: string): FileStat {.expose.} =
  statIn(root(), relPath)

proc readTextFile(relPath: string): TextFile {.expose.} =
  ## Refused with `TooLargeError` over 50 MB and `BinaryFileError` for
  ## binary or non-UTF-8 files; `PathError` for paths outside the workspace.
  readTextIn(root(), relPath)

proc writeTextFile(relPath, text: string; bom = false): FileStat {.expose.} =
  writeTextIn(root(), relPath, text, bom)

# Files over 50 MB, which the editor shows in its viewer (see nimium/bigfile).

proc bigOpen(relPath: string): BigInfo {.expose.} =
  ## Indexes the file's lines (once; later calls only catch up with changes)
  ## and says how big it is. `BinaryFileError` for binary files.
  bigOpenIn(root(), relPath)

proc bigLines(relPath: string; first, count: int): BigLines {.expose.} =
  ## Lines `first` .. `first + count - 1` (1-based), long ones cut.
  bigLinesIn(root(), relPath, first, count)

proc bigFind(relPath, query: string; matchCase, wholeWord: bool;
             fromByte: int64; fromLine: int): BigFind {.expose.} =
  ## One chunk of a find in the file; call again from `nextByte` until -1.
  bigFindIn(root(), relPath, query, matchCase, wholeWord, fromByte, fromLine)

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

proc revealEntry(relPath: string) {.expose.} =
  ## Shows the entry in Explorer / Finder / the Linux file manager (see
  ## nimium/shell). A link is shown itself, not its target.
  revealPath(resolveEntry(root(), relPath, "reveal"))

proc openWithDefaultApp(relPath: string; confirmed = false): bool {.expose.} =
  ## Opens a workspace file with the OS's default app (see nimium/shell);
  ## true once it was handed to the OS. A file that may run when opened
  ## (`runsWhenOpened`) is opened only when `confirmed`: false means the
  ## page should ask the user and call again.
  let path = defaultAppTarget(root(), relPath)
  if not confirmed and runsWhenOpened(path): return false
  openWithDefault(path)
  true

proc locateDropped(items: seq[DroppedItem]): seq[string] {.expose.} =
  ## Absolute paths of items dropped on the chat, from the file manager's
  ## selection (see nimium/shell); "" for each one not found.
  let (selected, folders) = managerSelection()
  locate(items, selected, folders)

# --- copies from the OS (see nimium/files, "copies from the OS") ---------------------
# The page starts a copy with `uploadBegin` (or `copyFolder` for a dropped
# folder), sends the bytes in `ChunkSize` slices to `PUT /upload/<id>?offset=N`,
# then calls `uploadFinish` (or `uploadCancel`). Neel's custom routes don't
# check the launch token, so the id, 128 random bits handed out over the
# WebSocket, is what lets a chunk in.

type
  UploadReply = object
    clash: string   ## "" (started), or "file" / "folder" holding the name
    id: string
    path: string    ## the target (its final name, with Keep both)

  PendingUpload = object
    upload: Upload
    lastUsed: float
    save: bool       ## a chunked save (`saveBegin`), not a copy
    external: bool   ## ... of a file outside the workspace
    path: string     ## ... as the page named it

var
  uploadLock: Lock
  uploads: Table[string, PendingUpload]
initLock(uploadLock)

proc clashMode(mode: string): ClashMode =
  case mode
  of "": cmAsk
  of "replace": cmReplace
  of "keepBoth": cmKeepBoth
  else: raise newException(ValueError, "unknown clash mode: " & mode)

proc dropIdleUploads() =
  ## Under `uploadLock`.
  {.cast(gcsafe).}:
    let now = epochTime()
    var idle: seq[string]
    for id, u in uploads:
      if now - u.lastUsed > UploadIdleSecs: idle.add id
    for id in idle:
      try: cancelUpload(uploads[id].upload) except OSError: discard
      uploads.del id

proc newUploadId(): string =
  var bytes: array[16, byte]
  if not urandom(bytes): raise newException(OSError, "no random source")
  for b in bytes: result.add toHex(b.int, 2).toLowerAscii

proc addUpload(id: string; pending: PendingUpload) =
  withLock uploadLock:
    dropIdleUploads()
    {.cast(gcsafe).}:
      uploads[id] = pending

proc uploadBegin(relPath: string; size: int64; mode = ""): UploadReply {.expose.} =
  ## Starts copying a dropped file of `size` bytes to `relPath`. `mode`: ""
  ## reports a taken name in `clash` and writes nothing; "replace" or
  ## "keepBoth" (the server picks `foo (2).nim`).
  let id = newUploadId()
  let start = beginUploadIn(root(), relPath, size, clashMode(mode), id)
  if start.clash.len > 0: return UploadReply(clash: start.clash)
  addUpload(id, PendingUpload(upload: start.upload, lastUsed: epochTime()))
  UploadReply(id: id, path: start.upload.rel)

proc takeUpload(id: string): PendingUpload =
  withLock uploadLock:
    {.cast(gcsafe).}:
      if id notin uploads: raise newException(IOError, "no such copy or save in progress")
      result = uploads[id]
      uploads.del id

proc uploadFinish(id: string): DirEntry {.expose.} =
  ## Renames the complete copy into place (see `finishUpload`). On an error
  ## the partial copy is removed.
  let pending = takeUpload(id)
  var u = pending.upload
  try:
    if pending.save: raise newException(ValueError, "not a copy: " & id)
    result = finishUpload(root(), u)
  except CatchableError:
    try: cancelUpload(u) except OSError: discard
    raise

proc uploadCancel(id: string) {.expose.} =
  ## Drops a copy or a chunked save; the target is untouched.
  try: cancelUpload(takeUpload(id).upload)
  except IOError: discard  # already gone

proc copyFolder(relPath: string; mode = ""): UploadReply {.expose.} =
  ## A dropped folder: merged into an existing one, else created; `clash`
  ## is "file" when a file holds the name and `mode` is "".
  let f = prepareFolderIn(root(), relPath, clashMode(mode))
  UploadReply(clash: f.clash, path: f.entry.path)

proc copyEntry(src, dst: string; mode = ""): CopyResult {.expose.} =
  ## Copies a file or folder inside the workspace, all on the server (the
  ## tree's Duplicate and paste; see nimium/files, "copies inside the
  ## workspace"). `mode` as for `uploadBegin`.
  copyEntryIn(root(), src, dst, clashMode(mode), newUploadId())

proc uploadChunk(req: HttpRequest): HttpResponse {.nimcall, gcsafe.} =
  ## `PUT /upload/<id>?offset=N`: the body is the next slice of the file.
  ## 200 with the bytes received so far; 404 for an unknown id, 409 for a
  ## wrong offset or a failed write (the page then cancels).
  let id = req.param("id")
  var offset: BiggestInt
  try: offset = parseBiggestInt(req.queryParam("offset"))
  except ValueError: return textResponse("bad offset", 400)
  withLock uploadLock:
    {.cast(gcsafe).}:
      if id notin uploads: return textResponse("no such copy in progress", 404)
      try:
        appendUpload(uploads[id].upload, offset, req.body)
      except CatchableError as e:
        return textResponse(e.msg, 409)
      uploads[id].lastUsed = epochTime()
      result = textResponse($uploads[id].upload.written)

proc workspaceImage(req: HttpRequest): HttpResponse {.nimcall, gcsafe.} =
  ## `GET /workspace/<path>`: an image of the workspace for the Markdown
  ## preview and the editor's image tabs (`readImageIn`: image types only,
  ## inside the workspace; the page adds `?v=<mtime>`, ignored here). Neel
  ## has already refused other hosts and cross-site requests, so another
  ## site's `<img>` gets a 403. A cross-site top-level navigation still
  ## passes, so `sandbox` keeps an opened SVG from running scripts in
  ## Nimium's origin. `no-cache`: an image changed on disk shows on the next
  ## render.
  try:
    let img = readImageIn(root(), req.param("path"))
    result = initResponse(200, img.data, img.mime)
  except PathError, IOError, OSError, TooLargeError:
    return textResponse("not found", 404)
  result.setHeader("X-Content-Type-Options", "nosniff")
  result.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'")
  result.setHeader("Cache-Control", "no-cache")

proc cancelAllUploads() =
  withLock uploadLock:
    {.cast(gcsafe).}:
      for u in uploads.values:
        try: cancelUpload(u.upload) except OSError: discard
      uploads.clear()

# --- reviewing Claude's edits (see nimium/review) ------------------------------------
# Paths are workspace-relative, as the tree has them.

proc reviewList(): seq[ReviewFile] {.expose.} =
  ## The files under review with their line counts; files back at their
  ## baseline or deleted drop out here.
  withReview r: result = r.listReview()

proc reviewBaseline(path: string): Baseline {.expose.} =
  ## What `path` was before Claude's edits (LF line ends, no BOM).
  withReview r: result = r.baselineOf(path)

proc reviewKeep(path: string) {.expose.} =
  withReview r: r.keepFile(path)

proc reviewKeepAll() {.expose.} =
  withReview r: r.keepAll()

proc reviewUndo(path: string) {.expose.} =
  ## Writes the baseline back (a file Claude created goes to the Recycle
  ## Bin / Trash) and ends the file's review.
  withReview r: r.undoFile(path)

proc reviewUndoAll(): seq[string] {.expose.} =
  ## `reviewUndo` for every file; what failed comes back (those stay).
  withReview r: result = r.undoAll()

proc reviewSetBaseline(path, text: string): int {.expose.} =
  ## A per-change Keep: the page's new baseline for the file; returns its
  ## revision.
  withReview r: result = r.setBaseline(path, text)

proc reviewMove(src, dst: string; isDir: bool) {.expose.} =
  ## The tree moved or renamed `src`: its review (a folder's: every one in
  ## it) follows to `dst`.
  withReview r: r.moveReview(src, dst, isDir)

# --- nim check (see nimium/nimcheck) --------------------------------------------------

var
  problemsLock: Lock
  pageProblems = "null"
    ## The page's list of problems as JSON text, from `saveProblems`.
  problemsRead = false
    ## `.nimium/problems.json` was read (`loadProblems`, once per run).
  checkStamps: Table[string, FileStamp]
    ## Each file's stamp when a check last involved it: the checked file's
    ## from before the check, the files its problems are in from after.
initLock(problemsLock)

proc nimCheck(relPath: string): CheckResult {.expose.} =
  ## `nim check` on a workspace .nim file. Problems come with
  ## workspace-relative paths; "cancelled" when a newer check of the same
  ## file started. Notes the stamps `saveProblems` writes.
  let before = fileStampIn(root(), relPath)
  result = checkIn(root(), relPath)
  if result.status notin ["done", "skipped"]: return
  var stamps = {relPath: before}.toTable
  for p in result.problems:
    if p.path notin stamps: stamps[p.path] = fileStampIn(root(), p.path)
  withLock problemsLock:
    {.cast(gcsafe).}:
      for path, s in stamps: checkStamps[path] = s

proc saveProblems(list: JsonNode) {.expose.} =
  ## Keeps the page's list of `nim check` problems (web/problems.js sends
  ## it after every change) so a reloaded page, or a tab that takes the
  ## window over, shows them again at once; and in `.nimium/problems.json`
  ## with the stamps of the files they involve, for the next run (decided
  ## 2026-12-04; see "Stamps" in nimium/nimcheck). A problem whose file has
  ## no stamp here is written without one and dropped on the next start.
  let text = $list
  let problems = if list{"problems"} != nil and list{"problems"}.kind == JArray:
                   list{"problems"} else: newJArray()
  withLock problemsLock:
    {.cast(gcsafe).}:
      pageProblems = text
      var stamps = newJObject()
      for p in problems:
        for key in [p{"path"}.getStr, p{"source"}.getStr]:
          if key.len > 0 and key notin stamps and key in checkStamps:
            stamps[key] = checkStamps[key].toJson
      try:
        saveState("problems.json", %*{"checked": list{"checked"}.getBool,
                                      "problems": problems, "stamps": stamps})
      except CatchableError as e:
        stderr.writeLine "Nimium: could not save the problems list: ", e.msg

proc loadProblems(): JsonNode {.expose.} =
  ## What `saveProblems` last kept. At the first call of a run, what
  ## `.nimium/problems.json` kept that still holds (`keptProblems`).
  var text: string
  withLock problemsLock:
    {.cast(gcsafe).}:
      if not problemsRead:
        problemsRead = true
        if pageProblems == "null":
          let kept = keptProblems(workspace, loadState("problems.json", newJNull()))
          for path, s in kept["stamps"]: checkStamps[path] = s.toStamp
          pageProblems = $(%*{"checked": kept["checked"], "problems": kept["problems"]})
      text = pageProblems
  parseJson(text)

# --- nimsuggest (see nimium/suggest) ------------------------------------------------
# `path` is workspace-relative, or the absolute path of a file outside the
# workspace that an earlier answer pointed to or a chat named (the read-only
# tabs; see nimium/outside).

proc nimSuggest(command, path: string; line, col: int; text = ""; dirty = false): SuggestResult {.expose.} =
  ## nimsuggest's `command` ("def"; "sug" for completion; "con" unused) at a
  ## 1-based line and byte column. With `dirty`, `text` stands in for the
  ## file on disk.
  if command notin ["def", "sug", "con"]:
    return SuggestResult(status: "error", message: "unknown command: " & command)
  if path.isAbsolute: askExternal(root(), path, command, line, col, text, dirty)
  else: askIn(root(), path, command, line, col, text, dirty)

proc pointedTo(path: string): string =
  if not isAllowedOutside(path):
    raise newException(PathError, "not a file Nimium may open: " & path)
  path

proc readExternalFile(path: string): TextFile {.expose.} =
  readTextAt(pointedTo(path))

proc statExternalFile(path: string): FileStat {.expose.} =
  statAt(pointedTo(path))

proc writeExternalFile(path, text: string; bom = false): FileStat {.expose.} =
  ## Only after the user unlocked the tab (the page asks first).
  writeTextAt(pointedTo(path), text, bom)

# --- chunked saves (see nimium/files, "chunked saves") -------------------------------
# Saves of big files (editor.js decides) send the file's bytes, BOM included,
# through the copies' chunk route: `saveBegin`, `PUT /upload/<id>?offset=N`,
# then `saveFinish` (or `uploadCancel`). Smaller saves use `writeTextFile` /
# `writeExternalFile`.

proc savePath(path: string; external: bool): string =
  if external: pointedTo(path) else: resolveInside(root(), path)

proc saveBegin(path: string; size: int64; external = false): string {.expose.} =
  ## Starts a chunked save of `size` bytes over a workspace file (`path`
  ## relative), or with `external` over a file outside the workspace that
  ## nimsuggest pointed to or a chat named (the page asked before unlocking
  ## it). Returns the id for the chunks.
  let id = newUploadId()
  let u = beginSaveAt(savePath(path, external), size, id, path)
  addUpload(id, PendingUpload(upload: u, lastUsed: epochTime(), save: true,
                              external: external, path: path))
  id

proc saveFinish(id: string): FileStat {.expose.} =
  ## Puts the complete save in place of the file (see `finishSave`) and
  ## returns its new stat, as `writeTextFile` does. On an error the partial
  ## save is removed and the file is as it was.
  let pending = takeUpload(id)
  var u = pending.upload
  try:
    if not pending.save: raise newException(ValueError, "not a save: " & id)
    # The path is checked again, as copies are: a folder above it may have
    # become a link meanwhile.
    let path = savePath(pending.path, pending.external)
    if (if fileExists(path): realPath(path) else: path) != u.target:
      raise newException(PathError, "the folder of " & pending.path & " changed during the save")
    result = finishSave(u)
  except CatchableError:
    try: cancelUpload(u) except OSError: discard
    raise

# --- chat ----------------------------------------------------------------------------

# Side questions ("asides", decided 2026-12-03; docs/chat.md): a throwaway
# read-only fork of a chat (`readOnly` in nimium/claude). The ids of the
# asides not yet closed or kept are in `.nimium/asides.json`, so the
# history list and chat names leave them out even after a crash, and the
# page discards them all when it loads (a reload closes the panel).
# Discarding one deletes its transcript outright: Nimium made it and never
# lists it, so the Recycle Bin / Trash would only fill up with them.

proc asideIds(): HashSet[string] =
  for n in loadState("asides.json", newJArray()).getElems:
    if n.kind == JString: result.incl n.getStr

proc sameId(n: JsonNode; id: string): bool = n.kind == JString and n.getStr == id

proc noteAside(sessionId: string) =
  withLock stateLock:
    let path = root() / ".nimium" / "asides.json"
    var list = newJArray()
    if fileExists(path):
      try: list = parseJson(readFile(path))
      except CatchableError: discard
    if list.kind != JArray: list = newJArray()
    for n in list:
      if sameId(n, sessionId): return
    list.add %sessionId
    createDir(path.parentDir)
    writeFile(path, pretty(list))

proc removeEntry(root, rel: string) {.nimcall, gcsafe.} =
  ## `trashChat`'s `TrashProc` for asides: deletes instead of moving to the trash.
  let path = root / rel
  if dirExists(path): removeDir(path)
  elif fileExists(path): removeFile(path)

proc discardOne(sessionId: string) =
  ## Stops an aside and deletes what Claude Code keeps of it. Raises when
  ## the transcript can't be deleted; it then stays in asides.json.
  discard chatItemsName(sessionId)   # refuses what isn't a session id
  stopSession(sessionId)
  let path = findTranscript(defaultProjectsDir(), root(), sessionId)
  if path.len > 0:
    try:
      discard trashChat(defaultProjectsDir(), root(), sessionId, removeEntry)
    except HistoryError:
      removeFile(path)   # not listed: no prompt in it yet
  dropFromState("asides.json", sessionId, sameId)

proc claudeStart(sessionId = ""; resume = false; model = ""; effort = "";
                 mode = ""; forkFrom = ""; forkAt = ""; name = "";
                 aside = false): string {.expose.} =
  ## Starts a chat session in the workspace and returns its id (a new one
  ## when `sessionId` is empty). Events arrive through `claudeEvents`.
  ## `model`, `effort`, `mode`: "" = the user's Claude Code settings.
  ## `name`: the chat's title, stored with `--name` when the session is new
  ## (see "Names" in nimium/claude); a resumed one keeps what it has.
  ## A fork (decided 2026-12-02; see nimium/claude) gives `forkFrom`, the
  ## chat it copies, and `forkAt`, the parent's transcript entry it stops
  ## at. It is started as a fork until its own transcript exists (Claude
  ## Code writes it with the first message), then resumed like any chat;
  ## `resume` is ignored.
  ## `aside`: a side question (see above): read-only, noted in asides.json
  ## until `discardAside` or `keepAside`; usually a fork too.
  ## Every chat but an aside gets Claude Code's task tools (`taskTools`; see
  ## "Task lists" in nimium/claude).
  result = if sessionId.len > 0: sessionId else: newSessionId()
  let root = block:
    {.cast(gcsafe).}: workspace
  var opts = SessionOptions(cwd: root, resume: resume, model: model,
                            effort: effort, permissionMode: mode, allowBypass: true,
                            readOnly: aside, taskTools: not aside)
  if aside:
    discard chatItemsName(result)   # refuses what isn't a session id
    noteAside(result)
  if forkFrom.len > 0:
    discard chatItemsName(forkFrom)   # refuses what isn't a session id
    if forkAt.len > 0: discard chatItemsName(forkAt)
    if sessionId.len == 0 or sessionId == forkFrom:
      raise newException(ValueError, "a fork needs an id of its own")
    if findTranscript(defaultProjectsDir(), root, result).len > 0:
      opts.resume = true
    else:
      opts.forkFrom = forkFrom
      opts.forkAt = forkAt
      opts.name = name.strip
  elif not resume:
    opts.name = name.strip
  startSession(result, opts, pushClaudeEvents, currentWindowId())

proc chatTitle(title, sessionId: string; openTitles: seq[string]): string {.expose.} =
  ## `title`, or `title (2)`, ... when another chat of the workspace has it
  ## (`freeTitle`, decided 2026-12-02): the open tabs' names (`openTitles`,
  ## this chat's left out by the page) and every chat in the history list,
  ## hidden ones too, but `sessionId` ("" for a chat not made yet).
  var taken = openTitles
  let asides = asideIds()
  for s in listChats(defaultProjectsDir(), root()):
    if s.id != sessionId and s.id notin asides: taken.add s.title
  freeTitle(title, taken)

proc claudeRename(sessionId, title: string) {.expose.} =
  ## Stores a chat's new title in Claude Code (see "Names" in
  ## nimium/claude): `rename_session` while its process runs, else a
  ## short-lived claude when it has a transcript. A chat that hasn't started
  ## has nothing to rename yet: its title goes with `--name` when it starts.
  discard chatItemsName(sessionId)   # refuses what isn't a session id
  let t = title.strip
  if t.len == 0: raise newException(ValueError, "a chat needs a name")
  if isRunning(sessionId):
    renameSession(sessionId, t)
  elif findTranscript(defaultProjectsDir(), root(), sessionId).len > 0:
    renameStored(root(), sessionId, t)

proc claudeSet(sessionId, requestId, kind, value: string) {.expose.} =
  ## Changes a running chat's `model`, `effort` or `mode` for its next turn;
  ## the answer comes back as a `control_response` event with `requestId`.
  changeSetting(sessionId, requestId, kind, value)

proc claudeChoices(): JsonNode {.expose.} =
  ## The models (with their effort levels) and the defaults the chat's
  ## pickers show, and the slash commands for the message box's `/` list,
  ## from a short-lived claude in the workspace (no tokens).
  let root = block:
    {.cast(gcsafe).}: workspace
  claudeOptions(root)

proc claudeSend(sessionId, text: string) {.expose.} =
  sendUserMessage(sessionId, text)

proc claudeInterrupt(sessionId: string) {.expose.} =
  ## Stop: ends the turn and everything running in the background.
  interrupt(sessionId)

proc claudeStopTask(sessionId, requestId, taskId: string) {.expose.} =
  ## Stops one subagent (its agent id) of a running chat; the answer comes
  ## back as a `control_response` event with `requestId`.
  stopTask(sessionId, requestId, taskId)

proc claudeRespond(sessionId, requestId: string; allow: bool; message = "") {.expose.} =
  respondPermission(sessionId, requestId, allow, message)

proc claudeInfo(sessionId, requestId, subtype: string) {.expose.} =
  ## Asks a running chat for `get_context_usage` or `get_usage` (no tokens);
  ## the answer comes back as a `control_response` event with `requestId`.
  requestInfo(sessionId, requestId, subtype)

proc claudeStop(sessionId: string) {.expose.} =
  stopSession(sessionId)

proc claudeSessions(): seq[string] {.expose.} =
  sessionIds()

proc claudeAvailability(): ClaudeStatus {.expose.} =
  ## Whether Claude Code is installed and signed in (`claude --version`,
  ## `claude auth status`; no tokens). The page asks once after it loads and
  ## again from the banner's "Check again".
  claudeStatus()

proc claudeSessionState(sessionId: string): SessionState {.expose.} =
  ## For a reloaded page: `running`, `openTurns`, the `pending` approval
  ## request lines and the `background` tasks of a session.
  sessionState(sessionId)

proc discardAside(sessionId: string) {.expose.} =
  ## Closes a side question: stops it and deletes its session (see "Side
  ## questions" above).
  discardOne(sessionId)

proc keepAside(sessionId: string) {.expose.} =
  ## "Keep as fork": the aside becomes a chat like any other. Its read-only
  ## process is stopped; the page resumes it with every tool on its next
  ## message, and it shows in the history list from now on.
  discard chatItemsName(sessionId)   # refuses what isn't a session id
  stopSession(sessionId)
  dropFromState("asides.json", sessionId, sameId)

proc discardAsides(): seq[string] {.expose.} =
  ## Discards every aside left (the page calls it when it loads: a reload
  ## closes the panel). Returns why some couldn't be deleted.
  for id in asideIds():
    try: discardOne(id)
    except CatchableError as e: result.add e.msg

# --- read aloud and Tidy (see nimium/haiku; docs/chat.md "Voice") ----------------------
# One lean Haiku call each, never in the workspace. The text streams to the
# page as `haikuText({id, text, done, error, kind})` pushes; the page picks
# the id and matches the pushes to it, as it does `info` answers.

proc pushHaiku(ctx: int; id, text: string; done: bool; error, errorKind: string) {.nimcall, gcsafe.} =
  ## `HaikuSink`: to the window that asked; dropped when it is gone.
  let win = window(ctx)
  if win.isNone: return
  try:
    jsSend(win.get.js, "haikuText", @[%*{"id": id, "text": text, "done": done,
                                         "error": error, "kind": errorKind}])
  except CatchableError:
    discard  # disconnected between the lookup and the send

proc haikuSpeak(id, text: string) {.expose.} =
  ## Read aloud: Haiku rewrites a reply for speaking. A read-aloud call
  ## still running is cancelled. `ClaudeSessionError` when claude is missing.
  if text.runeCount > MaxSpeakChars:
    raise newException(ValueError, "the reply is too long to read aloud (over " &
      $MaxSpeakChars & " characters)")
  haikuStart(id, hkSpeak, SpeakPrompt, speakMessage(text), pushHaiku, currentWindowId())

proc tidyText(id, text: string; names, openPaths: seq[string]) {.expose.} =
  ## Tidy: Haiku cleans up dictated text. `names` are the page's (code
  ## spans of the chat's last replies); the server adds the open `.nim`
  ## files' declared names, the workspace's file and folder names and its
  ## other `.nim` files' names (`workspaceNames`, scanned on this call only).
  if text.runeCount > MaxTidyChars:
    raise newException(ValueError, "the text is too long to tidy (over " &
      $MaxTidyChars & " characters)")
  let all = workspaceNames(root(), names, openPaths)
  haikuStart(id, hkTidy, TidyPrompt, tidyMessage(text, all), pushHaiku, currentWindowId())

proc haikuCancel(id: string) {.expose.} =
  ## Stops a read-aloud or Tidy call ("" = all of them: the page loaded).
  haiku.haikuCancel(id)

# --- earlier chats (see nimium/history) -----------------------------------------------

proc hiddenChats(): HashSet[string] =
  ## The chats hidden in the history list (`hidden-chats.json`, a list of
  ## ids): Nimium's own, never shown to Claude Code or other apps.
  for n in loadState("hidden-chats.json", newJArray()).getElems:
    if n.kind == JString: result.incl n.getStr

proc chatHistory(): seq[ChatSummary] {.expose.} =
  ## Every earlier Claude Code chat in this workspace, newest first,
  ## including ones started outside nimium, with `hidden` set for those
  ## hidden in the list. Side questions are left out.
  let asides = asideIds()
  let hidden = hiddenChats()
  for s in listChats(defaultProjectsDir(), root()):
    if s.id in asides: continue
    var s = s
    s.hidden = s.id in hidden
    result.add s

proc chatOpenIn(sessionId: string): JsonNode {.expose.} =
  ## `place`: where another running Claude Code has this chat open right
  ## now ("a terminal", "the Claude desktop app", ... from `openPlace`), or
  ## "". The page then opens it as a fork (decided 2026-12-04, chat.md
  ## "Chats open in another app"). The process this Nimium runs for it
  ## doesn't count. `known`: false when Claude Code keeps no sessions folder
  ## (older than these files), so "" says nothing.
  discard chatItemsName(sessionId)   # refuses what isn't a session id
  let dir = defaultSessionsDir()
  var places = openChats(dir).getOrDefault(sessionId)
  if sessionId in sessionIds():
    let mine = places.find("sdk-cli")
    if mine >= 0: places.delete(mine)
  %*{"place": (if places.len > 0: openPlace(places[0]) else: ""), "known": dirExists(dir)}

proc chatOf(n: JsonNode; id: string): bool = n.kind == JObject and n{"id"}.getStr == id

proc setChatHidden(sessionId: string; hidden: bool) {.expose.} =
  ## Hides a chat in the history list or shows it again (decided
  ## 2026-12-02). Its tab, if open, stays.
  discard chatItemsName(sessionId)   # refuses what isn't a session id
  if hidden:
    withLock stateLock:
      let path = root() / ".nimium" / "hidden-chats.json"
      var list = newJArray()
      if fileExists(path):
        try: list = parseJson(readFile(path))
        except CatchableError: discard
      if list.kind != JArray: list = newJArray()
      for n in list:
        if sameId(n, sessionId): return
      list.add %sessionId
      createDir(path.parentDir)
      writeFile(path, pretty(list))
  else:
    dropFromState("hidden-chats.json", sessionId, sameId)

proc deleteChat(sessionId: string): seq[string] {.expose.} =
  ## Deletes a chat for Claude Code everywhere (decided 2026-12-02; the page
  ## asks first and closes its tab): stops its process here, moves its
  ## transcript and the rest Claude Code keeps of it to the Recycle Bin /
  ## Trash (`trashChat`: only a chat listed for this workspace, by id), then
  ## deletes Nimium's own state for it (`chats/<id>.json`, the hidden list,
  ## chats.json). Returns what couldn't be moved besides the transcript.
  ## Raises when the transcript can't be moved (on Linux: not supported yet);
  ## Nimium's state is then left as it was.
  let items = chatItemsName(sessionId)   # refuses what isn't a session id
  stopSession(sessionId)   # a running process would write the transcript again
  result = trashChat(defaultProjectsDir(), root(), sessionId)
  withLock stateLock:
    let path = root() / ".nimium" / items
    if fileExists(path): removeFile(path)
  dropFromState("hidden-chats.json", sessionId, sameId)
  dropFromState("chats.json", sessionId, chatOf)

proc chatTranscript(sessionId, before: string; maxBytes: int; through = "";
                    cut = ""): JsonNode {.expose.} =
  ## About `maxBytes` of a chat's transcript (0: all of it) as page events,
  ## read back from its end, from the event `before` or from the event
  ## `through`, included (a fork not sent yet shows its parent up to there;
  ## see `loadTranscript`), or no events and `"missing": true` when it has
  ## no transcript (not written yet, or moved or deleted). `cut`: where the
  ## chat was forked, for its task list (history.nim "Task lists").
  ## The files the events name outside the workspace become readable, as
  ## for live events.
  ## `agents`: the session's subagents' final states, by `Agent` call id
  ## (history.nim "Subagents").
  let path = findTranscript(defaultProjectsDir(), root(), sessionId)
  if path.len == 0: return %*{"events": [], "at": [], "rest": 0, "total": 0, "missing": true}
  result = loadTranscript(path, before, maxBytes, through, cut)
  result["agents"] = subagentStates(path)
  for ev in result{"events"}.getElems: notePaths(ev)

proc subagentTranscript(sessionId, toolUseId: string; after = 0): JsonNode {.expose.} =
  ## A subagent of chat `sessionId` (nested ones too), found by the id of
  ## the `Agent` call that started it, for its read-only tab (decided
  ## 2026-12-04, docs/chat.md "Subagents"): its transcript's events from
  ## byte `after` on, whether it has finished, and `next`, where the next
  ## read starts (`loadSubagent`). `found: false` when it has no files (yet).
  let path = findTranscript(defaultProjectsDir(), root(), sessionId)
  if path.len == 0: return %*{"found": false, "events": [], "at": [], "next": after}
  result = loadSubagent(path, toolUseId, after.int64)
  for ev in result{"events"}.getElems: notePaths(ev)

proc chatFile(path: string): NamedFile {.expose.} =
  ## A path in a chat (absolute, or starting with `~`) that the page wants to
  ## open: its canonical form, `inside` with `rel` for a workspace file, and
  ## whether it exists. Refused outside the workspace unless a chat named it
  ## (see nimium/outside).
  namedFile(path, root())

proc chatPaths(paths: seq[string]): seq[bool] {.expose.} =
  ## For each path the page found in a reply's text (code spans, plain
  ## text; workspace-relative, absolute or `~`, no line suffix): whether a
  ## click would open it (`openable` in nimium/outside). Only those become
  ## links. One stat each.
  let r = root()
  for p in paths: result.add openable(p, r)

# --- terminals (see nimium/terminal; docs/terminal.md) ---------------------------------
# Shells in the bottom panel. They live in this process, so they survive a
# page reload (the page rebuilds them from `terminalList`), and end with
# Nimium. Output goes to the page as `terminalOutput(id, text, endAt)` pushes,
# about one per terminal every 16 ms while it prints (`endAt`: see
# "Scrollback" in nimium/terminal); `terminalExit(id, code)` is
# the last push of a terminal. The page keeps one `terminalWrite` in flight
# per terminal, since Neel's workers could swap two.

type
  TerminalList = object
    backend: string   ## "conpty" or "unix" (pty.nim's `backendInfo`)
    build: int        ## Windows' build number, for xterm.js's `windowsPty`
    terminals: seq[TerminalInfo]

proc pushTerminal(ctx, id: int; output: string; endAt: int; exited: bool;
                  exitCode: int) {.nimcall, gcsafe.} =
  ## `TerminalSink`: to the window that started the terminal; dropped when
  ## it is gone (the scrollback has it for the next page).
  let win = window(ctx)
  if win.isNone: return
  try:
    if output.len > 0: jsSend(win.get.js, "terminalOutput", @[%id, %output, %endAt])
    if exited: jsSend(win.get.js, "terminalExit", @[%id, %exitCode])
  except CatchableError:
    discard  # disconnected between the lookup and the send

proc terminalStart(cols, rows: int): TerminalInfo {.expose.} =
  ## A new shell in the workspace (terminal.nim's `shellCommand`), `cols` x `rows`.
  startTerminal(root(), cols, rows, pushTerminal, currentWindowId())

proc terminalWrite(id: int; data: string) {.expose.} =
  ## Keys and pastes, as xterm.js sends them.
  writeTerminal(id, data)

proc terminalResize(id, cols, rows: int) {.expose.} =
  resizeTerminal(id, cols, rows)

proc terminalDir(id: int): string {.expose.} =
  ## The folder the terminal's shell is in, from the OS, for its links;
  ## "" on Windows (the shell reports it with OSC 7) or when unknown.
  shellDir(id)

proc terminalKill(id: int) {.expose.} =
  ## The trash button; `terminalExit` follows.
  killTerminal(id)

proc terminalList(): TerminalList {.expose.} =
  ## The running terminals in tab order, each with its recent output to
  ## replay, and what the page's xterm.js needs to know of the PTY.
  let (backend, build) = backendInfo()
  TerminalList(backend: backend, build: build, terminals: listTerminals())

proc terminalArrange(ids: seq[int]) {.expose.} =
  ## The page's tab order, for the next `terminalList`.
  arrangeTerminals(ids)

proc terminalActivate(id: int) {.expose.} =
  ## The page's active tab, for the next `terminalList`.
  activateTerminal(id)

proc terminalSnapshot(id: int; text: string): string {.expose.} =
  ## Mod+L in a terminal: saves its text (the page's plain-text copy of the
  ## whole buffer) to `.nimium/terminals/` and returns the path for the
  ## chat's reference, workspace-relative.
  writeSnapshot(root(), terminalNumber(id), text)

# --- app -----------------------------------------------------------------------------

proc quitNimium() {.expose.} =
  ## The power button. `startApp` returns and `main` stops every chat
  ## (interrupt, then kill after a grace period), every terminal, every
  ## `nim check` and nimsuggest.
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
      withSpawnLock:   # see nimium/spawn
        openDefaultBrowser("http://127.0.0.1:" & $port)
      return
    except CatchableError:
      s.close()
      sleep(50)

proc handOver(open: bool) =
  ## Another Nimium holds this workspace: point at it and return. It takes
  ## the lock before it picks a port, so wait a little for the port.
  var port = 0
  let deadline = epochTime() + 5
  while true:
    port = ownerPort(workspace)
    if port > 0 or epochTime() >= deadline: break
    sleep(100)
  if port == 0:
    quit "Nimium: another Nimium is starting on " & workspace &
         " but has not published its port; see " & lockPath(workspace), 1
  echo "Nimium: already running for ", workspace, " on http://127.0.0.1:", port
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
      if port notin 1 .. 65535: quit "Nimium: not a port: " & $port, 2
    elif arg in ["-h", "--help"]:
      echo Usage
      return
    elif arg.startsWith("-") or folder.len > 0:
      quit Usage, 2
    else:
      folder = arg
  workspace = absolutePath(if folder.len > 0: folder else: getCurrentDir())
  if not dirExists(workspace):
    quit "Nimium: not a folder: " & workspace, 2
  try: workspace = expandFilename(workspace)
  except OSError: discard   # keep the absolute path; dirExists said it's there
  var lock: InstanceLock  # held until the process exits
  var locked = false
  try:
    if not tryLock(workspace, lock):
      handOver(open)
      return
    locked = true
  except OSError, IOError:
    let e = getCurrentException()
    stderr.writeLine "Nimium: no workspace lock, a second Nimium could start here: ", e.msg
  if port > 0:
    if not portFree(port):
      quit "Nimium: port " & $port & " is in use (another Nimium?)", 1
  else:
    for p in DefaultPort ..< DefaultPort + PortTries:
      if portFree(p):
        port = p
        break
    if port == 0:
      quit "Nimium: ports " & $DefaultPort & "-" & $(DefaultPort + PortTries - 1) &
           " are all in use; pick one with --port:N", 1
  if locked:
    try: lock.publish(port)
    except OSError as e: stderr.writeLine "Nimium: ", e.msg
  echo "Nimium: ", workspace, " on http://127.0.0.1:", port,
       " (Ctrl-C or the power button stops it)"
  clearSnapshots(workspace)
  var opener: Thread[int]
  if open:
    createThread(opener, openWhenListening, port)
  try:
    # Saves over 8 MB go in chunks; this is headroom for the rest that
    # carries a whole file as JSON: a save just under that, `readTextFile`
    # of a 50 MB file, nimsuggest's dirty text.
    startApp(webDir = "web", serve = true, port = port,
             maxMessageSize = 128 * 1024 * 1024,
             routes = @[put("/upload/@id", uploadChunk),
                        get("/workspace/*path", workspaceImage)],
             maxBodySize = ChunkSize + 1024 * 1024)
  finally:
    cancelAllUploads()
    stopChecks()
    stopSearches()
    stopSuggest()
    stopTerminals()
    haikuStopAll()
    stopAll()

when isMainModule:
  main()
