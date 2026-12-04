## nimium/history.nim - earlier Claude Code chats of a workspace, read from disk.
##
## Claude Code keeps one transcript per session at
## `~/.claude/projects/<encoded cwd>/<session id>.jsonl`, where the encoded cwd
## is the folder path with every character outside `[A-Za-z0-9]` replaced by
## `-` (a long result is cut to 200 characters plus a hash, so such folders
## are matched by prefix and confirmed with the records' `cwd`). The drive
## letter keeps the case it was started with, so on Windows `c--Users-...`
## and `C--Users-...` can both exist and both belong to the workspace.
## `--resume` finds a session started with the other case and keeps writing
## to its folder (Claude Code 2.1.325, Windows 11, verified 2026-11-26).
##
## The format is Claude Code's own and undocumented (notes for 2.1.330 in
## `spikes/claude-headless/FINDINGS.md`). This module reads it defensively:
## a line that does not parse or a record type it does not know is skipped.
## What it relies on:
## - `user` / `assistant` records carry `uuid`, `parentUuid`, `isSidechain`,
##   `isMeta` and a `message` shaped like the live stream-json events (one
##   assistant record per content block), so the page renders them with the
##   same code as live events;
## - a tool result's record has the tool's own result as `toolUseResult`;
##   from an Edit's `structuredPatch` the page gets a trimmed copy as
##   `tool_use_result`, the live event's name for it, to open the card's
##   file at the edit (`editPatch`);
## - `system` records with `subtype: "compact_boundary"` start a compacted
##   part; their `logicalParentUuid` links back to the part before it;
## - titles come from `custom-title` (`customTitle`, the last one wins) and
##   `ai-title` (`aiTitle`) records; `entrypoint` on user records names the client
##   (`sdk-cli` is Nimium or another SDK host, `cli` a terminal).
##
## Task lists (decided 2026-12-03, docs/chat.md "Task list"). The page
## builds a chat's task list from Claude's `TaskCreate` / `TaskUpdate` calls
## and their results. A task's id is only in its `TaskCreate` result, so
## `pageEvent` passes that result's `toolUseResult` on as `tool_use_result`
## (`{task: {id}}`; a `TaskUpdate`'s `{success, taskId}`, since an update of
## an unknown task is no `is_error`). A list can begin before the part of
## the transcript a load returns, so `loadTranscript` adds the task calls
## and results before it (`taskEvents`): one pass from the start of the
## file, parsing only lines that name a task tool or carry a task result
## (`TaskMarks`), on every branch (a rewind doesn't undo Claude Code's
## task store either). A fork's Claude Code starts with no tasks, so the
## page drops an unfinished list at the place the fork was made (its
## `cut`); when that place is in the part scanned, `taskEvents` marks it
## with a `{"type": "task-cut"}` event.
##
## Subagents (decided 2026-12-04, docs/chat.md "Subagents"). Each subagent
## of a session, nested ones too, writes
## `<session>/subagents/agent-<agentId>.jsonl` (every record `isSidechain`)
## and `agent-<agentId>.meta.json` (`toolUseId`: the `Agent` call that
## started it; `finished: true` once done, missing before; `stoppedByUser:
## true` instead when Stop or the card's stop button ended it;
## `parentAgentId` for a nested one), as it runs (FINDINGS.md "Subagents").
## The page opens
## a subagent by its `Agent` call's id: `loadSubagent` finds the meta file
## with that `toolUseId` and reads the transcript with `loadTranscript`
## (`sidechain`, so the same branch walk and `pageEvent`), from a byte
## offset the page passes back (`next`) so a running one is read again
## for only what's new. `subagentStates` gives the replay each `Agent`
## card's final state. In the main transcript, `pageEvent` turns the prompt
## of the turn Claude Code starts when a background subagent ends (`origin:
## {kind: "task-notification"}`, the text a `<task-notification>` block)
## into a `task_notification` block, and passes an `Agent` result's status,
## agent id and counts on as `tool_use_result` (`agentResult`).
##
## Long chats load by size, not by event count: records range from about
## 100 bytes to megabytes (a tool result with a whole file in it).
## `loadTranscript` reads back from the end of the file (or from an event the
## page already shows, for Load earlier) until it has about
## `DefaultChunkBytes` of the transcript, so a chat opens at the same speed
## whatever its length. The page (app.js) passes its own chunk size (see
## docs/memory.md).
##
## Chat names (decided 2026-12-02): `freeTitle` gives a name no other chat
## has, numbering it " (2)", " (3)", ... as copies in the tree are
## (`keepBothName`), at most `MaxTitle` bytes so the list reads it back
## unchanged. Storing it in Claude Code is claude.nim's ("Names").
##
## Deleting a chat (`trashChat`, decided 2026-12-02) moves what Claude Code
## keeps of the session to the Recycle Bin / Trash (`trashIn` in files.nim;
## not on Linux yet): the transcript, the `<session id>/` folder beside it
## (subagent transcripts, big tool results, `custom-title.json`) and
## `~/.claude/file-history/<session id>/` (the file backups for rewinding),
## and removes the empty `~/.claude/session-env/<session id>/` (FINDINGS.md,
## "What Claude Code keeps per session"). Only a session `listChats` lists
## for the workspace is touched, found by its id; no path comes from the page.
##
## Chats open elsewhere (decided 2026-12-04, docs/chat.md "Chats open in
## another app"). Every running Claude Code process, `claude -p` included,
## keeps `~/.claude/sessions/<pid>.json` with its `pid`, the `sessionId` it
## is on (the resumed one for `--resume`, a fork's own for
## `--fork-session`) and its `entrypoint`, and removes it when it exits
## (2.1.330, FINDINGS.md "Live sessions"). `openChats` reads those files and
## keeps the ones whose process is still alive (`processAlive`), so a
## crashed process's file doesn't count; a reused pid can make a closed
## chat count as open, which only costs a fork. Nimium's own chats are in
## there too (`sdk-cli`): nimium.nim leaves out the one it runs itself.
##
## Everything here is pure: it takes the projects folder and the workspace
## path, so tests can point it at a temporary folder.

import std/[os, strutils, json, tables, sets, times, locks, algorithm]
import files
when defined(windows):
  import std/winlean
else:
  import std/posix

type
  ChatSummary* = object
    id*: string
    title*: string
    origin*: string      ## "Nimium", "terminal", "VS Code", "desktop app", or the raw entrypoint
    modified*: float     ## transcript mtime, Unix seconds
    prompts*: int        ## user prompts in the transcript (not tool results)
    model*: string       ## model of the last answer, e.g. "claude-haiku-5-5"; "" if none
    hidden*: bool        ## hidden in Nimium's history list; filled in by nimium.nim, not here

  HistoryError* = object of CatchableError

const
  MaxEncodedLen = 200     ## Claude Code cuts longer encoded folder names (plus a hash)
  MaxToolOutput = 2000    ## characters of a tool result sent to the page
  MaxThinking = 20_000    ## characters of a thinking summary sent to the page
  MaxTitle = 80
  DefaultChunkBytes* = 3_000_000   ## transcript bytes per load (see loadTranscript)
  TaskTools = ["TaskCreate", "TaskUpdate"]
  TaskMarks = ["\"name\":\"TaskCreate\"", "\"name\":\"TaskUpdate\"",
               "\"toolUseResult\":{\"task\":{", "\"toolUseResult\":{\"success\":"]
    ## What a line with a task call or result has (see "Task lists"); a
    ## line without one isn't parsed by `taskEvents`.
  TaskScanBytes = 1 shl 20         ## `taskEvents` reads the file in blocks of this size

proc defaultProjectsDir*(): string =
  ## Where Claude Code keeps transcripts. Nimium starts claude without the
  ## host's `CLAUDE*` variables (see claude.nim), so `CLAUDE_CONFIG_DIR` is
  ## not honoured here either.
  getHomeDir() / ".claude" / "projects"

proc encodeCwd*(cwd: string): string =
  result = newString(cwd.len)
  for i, c in cwd:
    result[i] = if c in {'a'..'z', 'A'..'Z', '0'..'9'}: c else: '-'

proc samePath(a, b: string): bool =
  when defined(windows): cmpIgnoreCase(a, b) == 0
  else: a == b

proc normPath(p: string): string =
  result = p.replace('\\', '/')
  while result.len > 1 and result.endsWith('/'): result.setLen(result.len - 1)

proc transcriptDirs*(projects, cwd: string): seq[tuple[dir: string; exact: bool]] =
  ## The project folders that may hold this workspace's transcripts. `exact`
  ## is false for a long name matched only by its first 200 characters; its
  ## records must be checked against `cwd`.
  let enc = encodeCwd(cwd)
  if not dirExists(projects): return
  for kind, path in walkDir(projects):
    if kind notin {pcDir, pcLinkToDir}: continue
    let name = path.lastPathPart
    if samePath(name, enc):
      result.add (path, true)
    elif enc.len > MaxEncodedLen and name.len > MaxEncodedLen and
        samePath(name[0 ..< MaxEncodedLen], enc[0 ..< MaxEncodedLen]):
      result.add (path, false)

proc isSessionId(s: string): bool =
  s.len in 8..64 and allCharsInSet(s, {'0'..'9', 'a'..'f', 'A'..'F', '-'})

proc originName(entrypoint: string): string =
  case entrypoint
  of "sdk-cli", "sdk-ts", "sdk-py": "Nimium"
  of "cli": "terminal"
  of "claude-vscode": "VS Code"
  of "claude-desktop": "desktop app"
  of "": "unknown"
  else: entrypoint

proc textBlocks(content: JsonNode): seq[string] =
  ## The text parts of a message's content (a string or a list of blocks).
  if content.isNil: return
  case content.kind
  of JString: result.add content.getStr
  of JArray:
    for b in content:
      if b.kind == JObject and b{"type"}.getStr == "text":
        result.add b{"text"}.getStr
  else: discard

proc stripContextTags(s: string): string =
  ## `s` without the context blocks clients put before a prompt
  ## (`<system-reminder>…</system-reminder>`, `<ide_opened_file>…`, ...).
  result = s.strip
  while result.len > 2 and result[0] == '<':
    let close = result.find('>')
    if close < 2: break
    let tag = result[1 ..< close]
    if not allCharsInSet(tag, {'a'..'z', 'A'..'Z', '0'..'9', '_', '-'}): break
    let endTag = "</" & tag & ">"
    let e = result.find(endTag, close)
    if e < 0: break
    result = result[e + endTag.len .. ^1].strip

proc promptText(content: JsonNode): string =
  ## What the user typed, or "" when the record is not a prompt (a tool
  ## result, a slash command's output, an interruption marker, ...).
  ## Context blocks that clients add (see `stripContextTags`) are left out.
  var parts: seq[string]
  for t in textBlocks(content):
    let raw = t.strip
    if raw.startsWith("[Request interrupted") or raw.startsWith("<local-command") or
        raw.startsWith("Caveat:"):
      continue
    if raw.startsWith("<command-name>"):
      let a = raw.find("</command-name>")
      if a > 0:
        var cmd = raw["<command-name>".len ..< a]
        let x = raw.find("<command-args>")
        let y = raw.find("</command-args>")
        if x >= 0 and y > x: cmd = (cmd & " " & raw[x + "<command-args>".len ..< y]).strip
        parts.add cmd
      continue
    let s = stripContextTags(raw)
    if s.len > 0: parts.add s
  parts.join("\n\n")

proc clip(s: string; n: int): string =
  if s.len <= n: s
  else:
    var cut = n
    while cut > 0 and (s[cut].ord and 0xC0) == 0x80: dec cut  # don't split a UTF-8 sequence
    s[0 ..< cut] & "…"

proc shortTitle(s: string): string =
  clip(s.splitWhitespace.join(" "), MaxTitle)

proc fitTitle(s: string): string =
  ## `s` as a stored title: spaces collapsed and at most `MaxTitle` bytes
  ## with its "…", so `shortTitle` gives it back unchanged.
  result = s.splitWhitespace.join(" ")
  if result.len > MaxTitle: result = clip(result, MaxTitle - "…".len)

proc freeTitle*(title: string; taken: openArray[string]): string =
  ## A chat name no other chat has (decided 2026-12-02): `title`, else the
  ## first free `title (2)`, `title (3)`, ... as for copies in the tree
  ## (`keepBothName`: a ` (k)` already there is replaced, so forking
  ## "↳ Fix (2)" again gives "↳ Fix (3)"). `taken`: the other chats' names,
  ## compared exactly. Long names are cut so the number stays visible.
  ## "" for a name with nothing but spaces.
  result = fitTitle(title)
  if result.len == 0: return
  let used = taken.toHashSet
  if result notin used: return
  for n in 2 .. 100_000:
    var name = keepBothName(result, n, isDir = true)
    if name.len > MaxTitle:
      let suffix = " (" & $n & ")"
      name = clip(name[0 ..< name.len - suffix.len], MaxTitle - suffix.len - "…".len) & suffix
    if name notin used: return name
  raise newException(HistoryError, "no free name for " & title)

proc isUserLine(line: string): bool {.inline.} =
  "\"type\":\"user\"" in line and "\"isSidechain\":true" notin line and
    "\"isMeta\":true" notin line and "\"type\":\"tool_result\"" notin line

proc summarize(path: string; cwd: string; checkCwd: bool): ChatSummary =
  ## Scans a transcript for its title, origin and prompt count. Only lines
  ## that can matter are parsed (records are compact JSON, one per line).
  result.id = path.splitFile.name
  var custom, ai, first, entrypoint, model = ""
  var cwdChecked = not checkCwd
  for line in lines(path):
    if line.len < 2 or line[0] != '{': continue
    if "\"type\":\"custom-title\"" in line or "\"type\":\"ai-title\"" in line:
      try:
        let n = parseJson(line)
        if n{"type"}.getStr == "custom-title": custom = n{"customTitle"}.getStr(custom)
        elif n{"type"}.getStr == "ai-title": ai = n{"aiTitle"}.getStr(ai)
      except CatchableError: discard
    elif "\"type\":\"assistant\"" in line and "\"isSidechain\":true" notin line:
      # Not parsed (assistant records can be large): the message's model
      # is the first "model" key of the line.
      let k = line.find("\"model\":\"")
      if k >= 0:
        let start = k + "\"model\":\"".len
        let stop = line.find('"', start)
        if stop > start and stop - start < 100 and line[start] != '<':
          model = line[start ..< stop]   # skips "<synthetic>" (local error messages)
    elif isUserLine(line):
      var n: JsonNode
      try: n = parseJson(line)
      except CatchableError: continue
      if n{"type"}.getStr != "user": continue
      if not cwdChecked:
        let c = n{"cwd"}.getStr
        if c.len > 0:
          if not samePath(normPath(c), normPath(cwd)): return ChatSummary()
          cwdChecked = true
      let p = promptText(n{"message", "content"})
      if p.len == 0: continue
      inc result.prompts
      if first.len == 0: first = p
      if entrypoint.len == 0: entrypoint = n{"entrypoint"}.getStr
  if not cwdChecked: return ChatSummary()  # never saw a cwd: can't confirm it's ours
  result.title = shortTitle(
    if custom.len > 0: custom elif ai.len > 0: ai elif first.len > 0: first else: "Untitled chat")
  result.origin = originName(entrypoint)
  result.model = model

# --- listing (cached by path, mtime and size) --------------------------------------

type CacheEntry = object
  mtime: float
  size: int64
  summary: ChatSummary

var
  cacheLock: Lock
  cache {.guard: cacheLock.}: Table[string, CacheEntry]

initLock(cacheLock)

proc listChats*(projects, cwd: string): seq[ChatSummary] {.gcsafe.} =
  ## Every earlier chat of the workspace with at least one prompt, newest
  ## first. Transcripts that changed since the last call are re-read.
  for (dir, exact) in transcriptDirs(projects, cwd):
    for kind, path in walkDir(dir):
      if kind != pcFile or not path.endsWith(".jsonl"): continue
      if not isSessionId(path.splitFile.name): continue
      var mtime: float
      var size: int64
      try:
        let info = getFileInfo(path)
        mtime = info.lastWriteTime.toUnixFloat
        size = info.size
      except OSError: continue
      var s: ChatSummary
      var hit = false
      withLock cacheLock:
        {.cast(gcsafe).}:
          let e = cache.getOrDefault(path)
          if path in cache and e.mtime == mtime and e.size == size:
            s = e.summary
            hit = true
      if not hit:
        try: s = summarize(path, cwd, checkCwd = not exact)
        except IOError, OSError: continue
        s.modified = mtime
        withLock cacheLock:
          {.cast(gcsafe).}:
            cache[path] = CacheEntry(mtime: mtime, size: size, summary: s)
      if s.id.len > 0 and s.prompts > 0:
        result.add s
  result.sort(proc (a, b: ChatSummary): int = cmp(b.modified, a.modified))
  # The same session in two folders (drive-letter case): keep the newest.
  var seen = initHashSet[string]()
  var unique: seq[ChatSummary]
  for s in result:
    if not seen.containsOrIncl(s.id): unique.add s
  result = unique

# --- chats open in a running Claude Code ---------------------------------------------

proc defaultSessionsDir*(): string =
  ## Where Claude Code keeps a file per running process (see "Chats open
  ## elsewhere"); like `defaultProjectsDir`, `CLAUDE_CONFIG_DIR` isn't honoured.
  getHomeDir() / ".claude" / "sessions"

proc processAlive*(pid: int): bool =
  ## Whether a process with this id exists (one we may not query counts).
  if pid <= 0: return false
  when defined(windows):
    const ErrorAccessDenied = 5
    let h = openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, DWORD(pid))
    if h == 0: return getLastError() == ErrorAccessDenied
    defer: discard closeHandle(h)
    var code: int32
    getExitCodeProcess(h, code) != 0 and code == STILL_ACTIVE
  else:
    posix.kill(Pid(pid), 0) == 0 or errno == EPERM

proc openChats*(sessionsDir: string): Table[string, seq[string]] =
  ## The sessions running Claude Code processes have open, by session id,
  ## with each process's entrypoint (`cli`, `claude-desktop`, `sdk-cli`,
  ## ...; one per process, so a session open twice has two). Files that
  ## don't parse, or whose process is gone, are skipped.
  if not dirExists(sessionsDir): return
  for kind, path in walkDir(sessionsDir):
    if kind != pcFile or not path.endsWith(".json"): continue
    var n: JsonNode
    try: n = parseFile(path)
    except CatchableError: continue   # being written or removed, or not ours
    if n.kind != JObject: continue
    let id = n{"sessionId"}.getStr
    let pid = n{"pid"}.getInt(-1)
    if not isSessionId(id) or not processAlive(pid): continue
    result.mgetOrPut(id, @[]).add n{"entrypoint"}.getStr

proc openPlace*(entrypoint: string): string =
  ## Where a chat is open, for the page's sentences ("open in <place>").
  case entrypoint
  of "cli": "a terminal"
  of "claude-vscode": "VS Code"
  of "claude-desktop": "the Claude desktop app"
  of "sdk-cli", "sdk-ts", "sdk-py": "another program"
  of "": "another app"
  else: entrypoint

proc findTranscript*(projects, cwd, id: string): string =
  ## The transcript file of session `id`, newest if there are several, or "".
  if not isSessionId(id):
    raise newException(HistoryError, "not a session id: " & id)
  var best = -1.0
  for (dir, _) in transcriptDirs(projects, cwd):
    let path = dir / id & ".jsonl"
    if fileExists(path):
      let t = getLastModificationTime(path).toUnixFloat
      if t > best:
        best = t
        result = path

# --- deleting a chat -----------------------------------------------------------------

type TrashProc* = proc (root, rel: string) {.nimcall, gcsafe.}
  ## Moves `root / rel` to the Recycle Bin / Trash (`trashIn`; tests pass a fake).

proc trashChat*(projects, cwd, id: string; trash: TrashProc = trashIn): seq[string] =
  ## Moves session `id`'s transcripts (every folder of the workspace that
  ## has one: both drive-letter cases) to the Recycle Bin / Trash, then the
  ## rest Claude Code keeps of it (see the header). Raises `HistoryError`
  ## for an id `listChats` doesn't list for `cwd`, and `IOError` when a
  ## transcript can't be moved (on Linux: not supported yet). The rest is
  ## best effort: what couldn't be moved comes back as messages.
  if not isSessionId(id):
    raise newException(HistoryError, "not a session id: " & id)
  var listed = false
  for s in listChats(projects, cwd):
    if s.id == id: listed = true
  if not listed:
    raise newException(HistoryError, "not a chat of this workspace: " & id)
  var folders: seq[string]   # transcript folders that held it
  for (dir, exact) in transcriptDirs(projects, cwd):
    let path = dir / id & ".jsonl"
    if not fileExists(path): continue
    # A long folder name is shared by prefix: its transcript must be ours.
    if not exact and summarize(path, cwd, checkCwd = true).id.len == 0: continue
    trash(dir, id & ".jsonl")
    folders.add dir
    withLock cacheLock:
      {.cast(gcsafe).}: cache.del path
  for dir in folders:
    if dirExists(dir / id):
      try: trash(dir, id)
      except CatchableError as e: result.add "the chat's folder " & (dir / id) & ": " & e.msg
  let home = projects.parentDir   # ~/.claude
  if dirExists(home / "file-history" / id):
    try: trash(home / "file-history", id)
    except CatchableError as e: result.add "its file history: " & e.msg
  let env = home / "session-env" / id
  if dirExists(env):
    var empty = true
    for _ in walkDir(env):
      empty = false
      break
    if empty:
      try: removeDir(env)
      except OSError: discard   # an empty folder: nothing lost

# --- transcript -> events for the page ---------------------------------------------

proc toolResultText(content: JsonNode): string =
  if content.isNil: return ""
  case content.kind
  of JString: content.getStr
  of JArray:
    var parts: seq[string]
    for b in content:
      if b.kind == JString: parts.add b.getStr
      elif b.kind == JObject:
        if b{"type"}.getStr == "text": parts.add b{"text"}.getStr
        elif b{"type"}.getStr == "image": parts.add "[image]"
    parts.join("\n")
  else: ""

proc editPatch(patch: JsonNode): JsonNode =
  ## The part of a tool result's `structuredPatch` the page uses to open an
  ## Edit card's file at the edit (app.js `patchPlace`): the hunks up to the
  ## first one that changes a line, each line cut to its `+`/`-`/` ` marker.
  ## nil when there's no change in it.
  if patch.isNil or patch.kind != JArray: return nil
  result = newJArray()
  for hunk in patch:
    if hunk.kind != JObject: continue
    let start = hunk{"newStart"}
    if start.isNil or start.kind != JInt: continue
    var lines = newJArray()
    var changed = false
    for l in hunk{"lines"}.getElems:
      let marker = if l.kind == JString and l.getStr.len > 0: l.getStr[0 .. 0] else: " "
      if marker in ["+", "-"]: changed = true
      lines.add %marker
    result.add %*{"newStart": start, "lines": lines}
    if changed: return
  result = nil

proc taskResult(r: JsonNode): JsonNode =
  ## What the page needs of a task tool's result (see "Task lists"): a
  ## `TaskCreate`'s `{task: {id}}`, a `TaskUpdate`'s `{success, taskId}`;
  ## nil for any other result.
  if r.isNil or r.kind != JObject: return nil
  let id = r{"task", "id"}
  if not id.isNil and id.kind in {JString, JInt}:
    return %*{"task": {"id": id}}
  let ok = r{"success"}
  let taskId = r{"taskId"}
  if not ok.isNil and ok.kind == JBool and not taskId.isNil and taskId.kind in {JString, JInt}:
    return %*{"success": ok, "taskId": taskId}

proc agentResult(r: JsonNode): JsonNode =
  ## What the page needs of an `Agent` call's result (see "Subagents"): its
  ## `status` ("completed", "async_launched", ...), `agentId`, `isAsync`,
  ## and for a finished one its tool count and time; nil for any other result.
  if r.isNil or r.kind != JObject or r{"agentId"}.isNil or r{"agentId"}.kind != JString: return nil
  result = %*{"agentId": r["agentId"]}
  for k in ["status", "isAsync", "totalToolUseCount", "totalDurationMs"]:
    let v = r{k}
    if not v.isNil and v.kind in {JString, JInt, JBool}: result[k] = v

proc tagText(s, tag: string): string =
  ## The text of the first `<tag>…</tag>` in `s`, or "".
  let a = s.find("<" & tag & ">")
  if a < 0: return
  let start = a + tag.len + 2
  let b = s.find("</" & tag & ">", start)
  if b > start: result = s[start ..< b]

proc taskNotification(n: JsonNode): JsonNode =
  ## The prompt of the turn Claude Code starts by itself when a background
  ## subagent ends (see "Subagents"), as a `task_notification` block: the
  ## `Agent` call's id, the status, the summary line and the usage; nil for
  ## any other record.
  let content = n{"message", "content"}
  if content.isNil or content.kind != JString: return nil
  let text = content.getStr
  if n{"origin", "kind"}.getStr != "task-notification" and
      not text.strip.startsWith("<task-notification>"): return nil
  result = %*{"type": "task_notification", "tool_use_id": tagText(text, "tool-use-id"),
              "status": tagText(text, "status"), "summary": tagText(text, "summary")}
  for (tag, key) in [("tool_uses", "tool_uses"), ("duration_ms", "duration_ms")]:
    try: result[key] = %parseInt(tagText(text, tag).strip)
    except ValueError: discard

proc pageEvent(n: JsonNode): JsonNode =
  ## The event the page renders for a kept record, or nil to skip it. Shaped
  ## like the live stream-json events, with large or private parts dropped
  ## (thinking signatures, tool-result payloads beyond `MaxToolOutput`, most
  ## of the usage, ...). Assistant events keep their input token counts and
  ## model, and for the cache clock their cache lifetimes, message id and
  ## timestamp.
  ##
  ## Thinking (decided 2026-12-03, docs/chat.md "Thinking blocks"): a
  ## thinking block with text (a summary: claude.nim asks every session for
  ## them, "Thinking" in its header) is kept, cut to `MaxThinking`, with the
  ## record's `thinkingDurationMs` as the live event's `thinking_duration_ms`.
  ## Empty ones (sessions from before, or started elsewhere) are skipped.
  let kind = n{"type"}.getStr
  let uuid = n{"uuid"}.getStr
  case kind
  of "assistant":
    var blocks = newJArray()
    for b in n{"message", "content"}.getElems:
      let t = b{"type"}.getStr
      if t == "text" and b{"text"}.getStr.len > 0:
        blocks.add %*{"type": "text", "text": b{"text"}.getStr}
      elif t == "thinking" and b{"thinking"}.getStr.strip.len > 0:
        blocks.add %*{"type": "thinking", "thinking": clip(b{"thinking"}.getStr, MaxThinking)}
      elif t == "tool_use":
        blocks.add %*{"type": "tool_use", "id": b{"id"}.getStr, "name": b{"name"}.getStr,
                      "input": (if b.hasKey("input"): b["input"] else: newJObject())}
    if blocks.len == 0: return nil
    result = %*{"type": "assistant", "uuid": uuid, "message": {"content": blocks}}
    let thought = n{"thinkingDurationMs"}
    if not thought.isNil and thought.kind == JInt and thought.getInt > 0:
      result["thinking_duration_ms"] = thought
    if n{"isApiErrorMessage"}.getBool: result["error"] = %"api_error"
    # The input side of the call's usage: how full the context was (the
    # chat's context meter), and the model it was measured for. For the
    # cache clock: the cache writes' lifetimes (`cache_creation`), the call's
    # message id (one call is several records) and when it was written.
    let usage = n{"message", "usage"}
    if not usage.isNil and usage.kind == JObject:
      var u = newJObject()
      for k in ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"]:
        let v = usage{k}   # nil when the key is missing
        if not v.isNil and v.kind == JInt: u[k] = v
      if u.len > 0:
        var lives = newJObject()
        for k in ["ephemeral_1h_input_tokens", "ephemeral_5m_input_tokens"]:
          let v = usage{"cache_creation", k}
          if not v.isNil and v.kind == JInt: lives[k] = v
        if lives.len > 0: u["cache_creation"] = lives
        result["message"]["usage"] = u
        let model = n{"message", "model"}.getStr
        if model.len > 0: result["message"]["model"] = %model
        let id = n{"message", "id"}.getStr
        if id.len > 0: result["message"]["id"] = %id
        let at = n{"timestamp"}.getStr
        if at.len > 0: result["timestamp"] = %at
  of "user":
    if n{"isMeta"}.getBool: return nil
    if n{"isCompactSummary"}.getBool:
      return %*{"type": "user", "uuid": uuid, "compactSummary": true}
    let content = n{"message", "content"}
    if content.isNil: return nil
    let note = taskNotification(n)
    if not note.isNil:
      return %*{"type": "user", "uuid": uuid, "message": {"content": [note]}}
    var blocks = newJArray()
    if content.kind == JString:
      let p = promptText(content)
      if p.len > 0: blocks.add %*{"type": "prompt", "text": p}
    elif content.kind == JArray:
      var prompt = false
      for b in content:
        let t = b{"type"}.getStr
        if t == "tool_result":
          blocks.add %*{"type": "tool_result", "tool_use_id": b{"tool_use_id"}.getStr,
                        "is_error": b{"is_error"}.getBool,
                        "content": clip(toolResultText(b{"content"}), MaxToolOutput)}
        elif t == "text" and b{"text"}.getStr.startsWith("[Request interrupted"):
          blocks.add %*{"type": "text", "text": b{"text"}.getStr}
        elif t in ["text", "image"] and not prompt:
          prompt = true
          let p = promptText(content)
          if p.len > 0: blocks.add %*{"type": "prompt", "text": p}
    if blocks.len == 0: return nil
    result = %*{"type": "user", "uuid": uuid, "message": {"content": blocks}}
    # Where an edit landed, as the live event's `tool_use_result` has it
    # (whose `originalFile` is the whole file: left out).
    var results = 0
    for b in blocks:
      if b{"type"}.getStr == "tool_result": inc results
    if results == 1:
      let patch = editPatch(n{"toolUseResult", "structuredPatch"})
      if not patch.isNil: result["tool_use_result"] = %*{"structuredPatch": patch}
      let task = taskResult(n{"toolUseResult"})
      if not task.isNil: result["tool_use_result"] = task
      let agent = agentResult(n{"toolUseResult"})
      if not agent.isNil: result["tool_use_result"] = agent
  of "system":
    if n{"subtype"}.getStr == "compact_boundary":
      result = %*{"type": "system", "subtype": "compact_boundary", "uuid": uuid}
  else: discard

proc taskInput(input: JsonNode): JsonNode =
  ## A task call's input, only the fields the page reads (the spellings
  ## besides Claude Code's own too: docs/chat.md "Task list").
  result = newJObject()
  if input.isNil or input.kind != JObject: return
  for k in ["subject", "activeForm", "active_form", "status", "taskId", "task_id", "id"]:
    let v = input{k}
    if not v.isNil and v.kind in {JString, JInt}: result[k] = v

proc taskEvent(n: JsonNode; calls: var HashSet[string]): JsonNode =
  ## A main-chain record's task calls, or the results of calls in `calls`,
  ## as a small page event; nil when it has none. `calls` gains the calls'
  ## ids and loses the answered ones.
  if n.isNil or n.kind != JObject or n{"isSidechain"}.getBool: return nil
  var blocks = newJArray()
  case n{"type"}.getStr
  of "assistant":
    for b in n{"message", "content"}.getElems:
      if b{"type"}.getStr == "tool_use" and b{"name"}.getStr in TaskTools:
        calls.incl b{"id"}.getStr
        blocks.add %*{"type": "tool_use", "id": b{"id"}.getStr, "name": b{"name"}.getStr,
                      "input": taskInput(b{"input"})}
    if blocks.len > 0: result = %*{"type": "assistant", "message": {"content": blocks}}
  of "user":
    for b in n{"message", "content"}.getElems:
      let id = b{"tool_use_id"}.getStr
      if b{"type"}.getStr == "tool_result" and id in calls:
        calls.excl id
        blocks.add %*{"type": "tool_result", "tool_use_id": id, "is_error": b{"is_error"}.getBool,
                      "content": clip(toolResultText(b{"content"}), 200)}
    if blocks.len > 0:
      result = %*{"type": "user", "message": {"content": blocks}}
      let task = taskResult(n{"toolUseResult"})
      if blocks.len == 1 and not task.isNil: result["tool_use_result"] = task
  else: discard

proc taskEvents*(path: string; upTo: int64; cut = ""): JsonNode =
  ## The task calls and their results in the transcript's first `upTo`
  ## bytes (which end at a line's end), as small page events, oldest first
  ## (see "Task lists"), with `{"type": "task-cut"}` after the main-chain
  ## record whose uuid is `cut` (where a fork was made). Blocks without a
  ## `TaskMarks` text (or the cut's uuid) aren't split into lines; lines
  ## without one aren't parsed.
  result = newJArray()
  if upTo <= 0: return
  let cutMark = if cut.len > 0: "\"uuid\":\"" & cut & "\"" else: ""
  var f: File
  if not open(f, path): return
  defer: f.close()
  var calls = initHashSet[string]()
  var buf = newString(TaskScanBytes)
  var carry = ""                   # a line the last block cut off
  var pos = 0'i64
  while pos < upTo:
    let got = f.readBuffer(addr buf[0], int(min(TaskScanBytes.int64, upTo - pos)))
    if got <= 0: break
    pos += got
    let text = carry & buf[0 ..< got]
    let last = if pos >= upTo: text.len else: text.rfind('\n') + 1   # whole lines end here
    carry = text[last .. ^1]
    if last == 0: continue        # (`find` reads a `last` of -1 as the end)
    var marked = cutMark.len > 0 and text.find(cutMark, 0, last - 1) >= 0
    for m in TaskMarks:
      if text.find(m, 0, last - 1) >= 0:
        marked = true
        break
    if not marked: continue
    var start = 0
    while start < last:
      var stop = text.find('\n', start, last - 1)
      if stop < 0: stop = last
      block line:
        if text[start] != '{' or text.continuesWith("{\"type\":\"api-request", start): break line
        if stop == start: break line
        let atCut = cutMark.len > 0 and text.find(cutMark, start, stop - 1) >= 0
        var hit = atCut
        if not hit:
          for m in TaskMarks:
            if text.find(m, start, stop - 1) >= 0:
              hit = true
              break
        if not hit: break line
        var n: JsonNode
        try: n = parseJson(text[start ..< stop])
        except CatchableError: break line
        let ev = taskEvent(n, calls)
        if not ev.isNil: result.add ev
        if atCut and n{"uuid"}.getStr == cut and not n{"isSidechain"}.getBool:
          result.add %*{"type": "task-cut"}
      start = stop + 1

iterator linesBackward(f: File; endPos: int64): tuple[at: int64; line: string] =
  ## The lines of `f` that start before `endPos`, newest first, with the byte
  ## offset each starts at. The last line need not end with a newline (a
  ## record still being written then fails to parse and is skipped).
  const Block = 1024 * 1024
  var pos = endPos
  var tail = ""     # the start of `data` past the last newline handled
  while pos > 0:
    let n = int(min(pos, Block.int64))
    pos -= n
    var data = newString(n)
    f.setFilePos(pos)
    if readBuffer(f, addr data[0], n) != n: break
    data.add tail
    var stop = data.len   # the line being cut out ends here
    var i = data.len - 1
    while i >= 0:
      if data[i] == '\n':
        if stop > i + 1: yield (pos + i + 1, data[i + 1 ..< stop])
        stop = i
      dec i
    tail = data[0 ..< stop]
  if tail.len > 0 and pos == 0: yield (0'i64, tail)

proc isToolResult(n: JsonNode): bool =
  ## A user record carrying a tool's result rather than a prompt.
  for b in n{"message", "content"}.getElems:
    if b{"type"}.getStr == "tool_result": return true

proc linkOf(n: JsonNode): string =
  ## The record before `n` on its branch (`logicalParentUuid` across a compaction).
  result = n{"parentUuid"}.getStr
  if result.len == 0: result = n{"logicalParentUuid"}.getStr

proc loadTranscript*(path: string; before = ""; maxBytes = DefaultChunkBytes;
                     through = ""; cut = ""; sidechain = false; after = 0'i64;
                     upTo = -1'i64): JsonNode =
  ## `{"events": [...], "at": [...], "rest": n, "total": n}`: the records
  ## on the conversation's current branch as page events, oldest first, read
  ## back from the end of the transcript (or from the record `before`, left
  ## out, or from the record `through`, included: the branch a fork copies;
  ## `before` wins when both are given) until they span about `maxBytes` of
  ## it (`maxBytes <= 0`: all).
  ## `at` is each event's byte offset in the file, `rest` the bytes before
  ## the first event that may hold more of the branch (0: none), `total`
  ## the file's size (with `through`: where that record ends, so the last
  ## event's size is its own).
  ## With `rest` > 0, `taskEvents` holds the task calls and results in
  ## those first `rest` bytes, and the fork point `cut` when it's there
  ## (`taskEvents`, see "Task lists").
  ## A subagent's transcript (see "Subagents") is read with `sidechain`: its
  ## records, all `isSidechain`, are then the conversation (and a main
  ## chain's would be skipped). `after` leaves out the records that start
  ## before it (the page has them), `upTo` reads the file only that far.
  ##
  ## The current branch is found by walking `parentUuid` back from the last
  ## main-chain message (and across compactions through
  ## `logicalParentUuid`), so abandoned branches (rewinds, edits) are left
  ## out. A parent is always written before its child, so one pass from the
  ## end finds the branch. When a link leads to no record in the file, the
  ## records before the last one found are shown in file order.
  ##
  ## Parallel tool calls are not one chain: each `tool_use` record is the
  ## child of the one before, and each result the child of its own
  ## `tool_use`, so only the last result is on the branch (Claude Code
  ## 2.1.330, seen 2026-12-01). Results off the branch are kept
  ## (`offResults`) until their parent turns up on it and shown in file
  ## order; a rewind starts its branch with a prompt, never a result. One
  ## whose parent falls in an earlier chunk than itself is left out.
  let total = if upTo >= 0: min(upTo, getFileSize(path)) else: getFileSize(path)
  var f = open(path)
  defer: f.close()
  var events: seq[JsonNode]          # newest first
  var offsets: seq[int64]
  var skipped: seq[(int64, JsonNode)]  # main-chain records off the branch, newest first
  var offResults: seq[(int64, JsonNode)]  # tool results off the branch (parallel calls)
  var want = ""                      # the next record on the branch
  var started = false                # the branch's newest record is found
  var endPos = total
  var shownEnd = total
  var rest = 0'i64
  let inclusive = before.len == 0 and through.len > 0
  var lookingFor = if inclusive: through else: before
  var reachedAfter = false           # stopped at `after`: the rest is the page's
  for (at, line) in linesBackward(f, total):
    if at < after:
      reachedAfter = true
      break
    if line.len < 2 or line[0] != '{' or "\"uuid\":\"" notin line: continue
    if lookingFor.len > 0:
      if ("\"uuid\":\"" & lookingFor & "\"") notin line: continue
      var n: JsonNode
      try: n = parseJson(line)
      except CatchableError: continue
      if n{"uuid"}.getStr != lookingFor: continue
      lookingFor = ""
      started = true
      if inclusive:                 # handled below as the branch's newest record
        want = n{"uuid"}.getStr
        endPos = min(at + line.len + 1, total)
        shownEnd = endPos
      else:
        want = linkOf(n)
        endPos = at
        if want.len == 0: break     # the branch's first record: nothing before it
        continue
    if line.startsWith("{\"type\":\"api-request") or
        line.startsWith("{\"type\":\"file-history"): continue
    var n: JsonNode
    try: n = parseJson(line)
    except CatchableError: continue
    let uuid = n{"uuid"}.getStr
    if uuid.len == 0: continue
    let kind = n{"type"}.getStr
    let mainChain = kind in ["user", "assistant", "system"] and n{"isSidechain"}.getBool == sidechain
    let onBranch = if started: uuid == want
                   else: mainChain and kind != "system"   # the newest message
    if not onBranch:
      if started and mainChain:
        skipped.add (at, n)
        if kind == "user" and isToolResult(n): offResults.add (at, n)
      continue
    started = true
    want = linkOf(n)
    skipped.setLen(0)                # newer than this record: abandoned branches
    var i = offResults.high          # this record's parallel results, oldest first
    while i >= 0:
      let (rAt, r) = offResults[i]
      if r{"parentUuid"}.getStr == uuid:
        offResults.delete i
        let ev = pageEvent(r)
        if not ev.isNil:
          var k = events.len         # events are newest first: keep file order
          while k > 0 and offsets[k - 1] < rAt: dec k
          events.insert(ev, k)
          offsets.insert(rAt, k)
      dec i
    if mainChain:
      let ev = pageEvent(n)
      if not ev.isNil:
        events.add ev
        offsets.add at
        if maxBytes > 0 and endPos - at >= maxBytes and want.len > 0:
          rest = at
          break
    if want.len == 0: break
  if lookingFor.len > 0:
    raise newException(HistoryError, "message not in the transcript: " & lookingFor)
  if rest == 0 and want.len > 0 and not reachedAfter:
    # The branch leads to a record that isn't in the file: show what's before.
    for (at, n) in skipped:
      let ev = pageEvent(n)
      if not ev.isNil:
        events.add ev
        offsets.add at
  if reachedAfter:
    # Parallel calls' results whose call the page has already: in file order.
    for (rAt, r) in offResults:
      let ev = pageEvent(r)
      if ev.isNil: continue
      var k = events.len
      while k > 0 and offsets[k - 1] < rAt: dec k
      events.insert(ev, k)
      offsets.insert(rAt, k)
  var evs = newJArray()
  var ats = newJArray()
  for i in countdown(events.high, 0):
    evs.add events[i]
    ats.add %offsets[i]
  result = %*{"events": evs, "at": ats, "rest": rest, "total": shownEnd}
  if rest > 0: result["taskEvents"] = taskEvents(path, rest, cut)

# --- subagents ------------------------------------------------------------------------

type SubagentMeta* = object
  ## One subagent of a session, from its `agent-<id>.meta.json` (see "Subagents").
  agentId*: string
  toolUseId*: string       ## the `Agent` call that started it (in its parent's transcript)
  description*: string
  parentAgentId*: string   ## the subagent that started it; "" for the chat's own
  background*: bool        ## `requestShape: "background"`
  finished*: bool          ## `finished: true` (missing while it runs)
  stopped*: bool           ## `stoppedByUser: true`: stopped, it never finishes

proc subagentDir*(transcript: string): string =
  ## `<project>/<session>/subagents` for `<project>/<session>.jsonl`.
  transcript.changeFileExt("") / "subagents"

proc isAgentId(s: string): bool =
  s.len in 1..64 and allCharsInSet(s, {'0'..'9', 'a'..'z', 'A'..'Z', '_', '-'})

proc readMeta(path, agentId: string): SubagentMeta =
  ## A meta file's fields; `agentId` "" when it doesn't parse.
  var n: JsonNode
  try: n = parseFile(path)
  except CatchableError: return
  if n.kind != JObject: return
  result.agentId = agentId
  result.toolUseId = n{"toolUseId"}.getStr
  result.description = n{"description"}.getStr
  result.parentAgentId = n{"parentAgentId"}.getStr
  result.background = n{"requestShape"}.getStr == "background"
  result.finished = n{"finished"}.getBool
  result.stopped = n{"stoppedByUser"}.getBool

proc subagentMetas*(transcript: string): seq[SubagentMeta] =
  ## Every subagent of the session whose transcript is `transcript`, nested
  ## ones too (they share the folder), in no particular order.
  let dir = subagentDir(transcript)
  if not dirExists(dir): return
  for kind, path in walkDir(dir):
    let name = path.extractFilename
    if kind != pcFile or not name.startsWith("agent-") or not name.endsWith(".meta.json"): continue
    let id = name["agent-".len ..< name.len - ".meta.json".len]
    if not isAgentId(id): continue
    let m = readMeta(path, id)
    if m.agentId.len > 0 and m.toolUseId.len > 0: result.add m

proc findSubagent*(transcript, toolUseId: string): SubagentMeta =
  ## The subagent the `Agent` call `toolUseId` started; `agentId` "" when
  ## its meta file isn't there (not started yet, an old Claude Code, a fork's
  ## copied call: the parent session's folder has it).
  if toolUseId.len == 0: return
  for m in subagentMetas(transcript):
    if m.toolUseId == toolUseId: return m

proc completeEnd(path: string): int64 =
  ## Where the last complete line of `path` ends: a record still being
  ## written is left for the next read.
  var f: File
  if not open(f, path): return 0
  defer: f.close()
  var pos = getFileSize(f)
  const Block = 64 * 1024
  var buf = newString(Block)
  while pos > 0:
    let n = int(min(pos, Block.int64))
    f.setFilePos(pos - n)
    if f.readBuffer(addr buf[0], n) != n: return 0
    for i in countdown(n - 1, 0):
      if buf[i] == '\n': return pos - n + i + 1
    pos -= n
  0

proc subagentStates*(transcript: string): JsonNode =
  ## For the page's replay (see "Subagents"): `{toolUseId: {agentId,
  ## background, finished, stopped}}` for the session's own subagents.
  result = newJObject()
  for m in subagentMetas(transcript):
    result[m.toolUseId] = %*{"agentId": m.agentId, "background": m.background,
                             "finished": m.finished, "stopped": m.stopped}

proc loadSubagent*(transcript, toolUseId: string; after = 0'i64): JsonNode =
  ## The subagent started by the `Agent` call `toolUseId`, for its tab:
  ## `{"found", "agentId", "description", "background", "finished",
  ## "stopped", "events", "at", "next", "agents"}`. `events` are its transcript's
  ## records that start at or after `after` (0: all) as page events, read
  ## with `loadTranscript` (`sidechain`); `next` is where the next read
  ## starts (the end of the last complete line); `agents` is
  ## `subagentStates`, for its nested subagents' cards. `finished` comes
  ## from the meta file, which Claude Code marks about 0.1 s before the
  ## subagent's last record is written (seen 2026-12-04): read once more
  ## after it.
  let m = findSubagent(transcript, toolUseId)
  result = %*{"found": m.agentId.len > 0, "agentId": m.agentId, "description": m.description,
              "background": m.background, "finished": m.finished, "stopped": m.stopped,
              "events": [], "at": [], "next": after}
  if m.agentId.len == 0: return
  result["agents"] = subagentStates(transcript)
  let path = subagentDir(transcript) / "agent-" & m.agentId & ".jsonl"
  if not fileExists(path): return
  let stop = completeEnd(path)
  if stop <= after: return
  let data = loadTranscript(path, maxBytes = 0, sidechain = true, after = after, upTo = stop)
  result["events"] = data["events"]
  result["at"] = data["at"]
  result["next"] = %stop
