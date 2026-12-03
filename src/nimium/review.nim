## review.nim - the baselines for reviewing Claude's edits (decided
## 2026-12-03, docs/editor.md "Reviewing Claude's edits").
##
## Claude Code writes its edits to disk itself; Nimium only remembers what
## each file was before them, so the page can show the changes inline and
## keep or undo them. **One baseline per file**: the file as it was before
## Claude's first edit not yet reviewed. It comes from the `originalFile` of
## the Edit / Write tool's result (`tool_use_result`, FINDINGS.md item 6;
## `null` for a file Write created), noted by `noteLine` as every chat's
## event lines pass through `pushClaudeEvents` (nimium.nim), before the page
## gets them, so edits made while no page is connected are reviewed too.
## Later edits pile up on the existing baseline. **One review per
## workspace**, whichever chat made the edit. Only workspace files up to
## `MaxTextFileSize` (50 MB, what the editor opens) are reviewed; files
## outside the workspace, in `.nimium` / `.git`, or bigger are not.
##
## Kept in `<workspace>/.nimium/review/`: `index.json` (the files, whether
## Claude created them, each baseline's revision) and one `<id>.txt` per
## baseline, so the review survives reloads and restarts until kept or
## undone. Baselines are stored as `originalFile` gives them with the
## BOM dropped and line ends as `\n`: Claude Code reads CRLF as `\n` anyway
## (FINDINGS.md), and the page's editor works in `\n` too.
##
## `listReview` is what the page shows: each file with its `+N −M` line
## counts against the file on disk now (`lineCounts`, Myers' diff on whole
## lines; cached per file by modified time, size and baseline revision). A
## file that is back at its baseline (not one Claude created) and a file
## deleted on disk drop out of the review by themselves there.
##
## Keep only forgets the baseline (`keepFile`, `keepAll`). Undo writes the
## baseline back (`undoFile`, `undoAll`) with the file's current line ends
## and BOM (a Write over a CRLF file leaves it LF, so its Undo stays LF), or
## sends a file Claude created to the Recycle Bin / Trash (`TrashProc`, as
## the tree's delete; not supported on Linux yet). A per-change Keep in the
## page moves that change into the baseline (`setBaseline`); a move or
## rename in the tree moves the baseline along (`moveReview`).
##
## Pure like files.nim: a `Review` holds the root and an in-memory copy of
## the index, touches no globals and is testable without Neel. The caller
## (nimium.nim) guards its one `Review` with a lock: chats' owner threads
## and Neel's workers both use it.

import std/[os, strutils, json, tables, times]
import files

type
  TrashProc* = proc (root, rel: string) {.nimcall, gcsafe.}
    ## Moves `root / rel` to the Recycle Bin / Trash (`trashIn`; tests pass a fake).

  ReviewError* = object of CatchableError
    ## The file is not under review.

  ReviewEntry = object
    path: string      ## workspace-relative, `/`-separated, as on disk
    created: bool     ## Claude created the file (the baseline is empty)
    rev: int          ## raised each time the baseline changes
    id: int           ## the baseline is `<id>.txt`

  Counts = object
    mtime: float
    size: int64
    rev: int
    added, removed: int
    same: bool        ## the file equals its baseline

  ReviewFile* = object
    ## One file in the page's list (`listReview`).
    path*: string
    created*: bool
    added*, removed*: int   ## lines, against the baseline
    mtime*: float           ## the file's, for the page's disk check
    rev*: int               ## the baseline's revision: the page reloads it when it changes

  Baseline* = object
    text*: string     ## line ends `\n`, no BOM
    created*: bool
    rev*: int

  Review* = object
    root*: string
    loaded: bool
    nextId: int
    entries: seq[ReviewEntry]
    counts: Table[string, Counts]

const
  ReviewDir* = ".nimium" / "review"
  Bom = "\xEF\xBB\xBF"
  MaxDiffEdits = 20_000
    ## `lineCounts` stops looking for the shortest diff past this many
    ## changed lines and counts every line between the common head and tail.

proc initReview*(root: string): Review =
  Review(root: root)

# --- storage ------------------------------------------------------------------------

proc dir(r: Review): string = r.root / ReviewDir
proc baselinePath(r: Review; id: int): string = r.dir / $id & ".txt"

proc load(r: var Review) =
  if r.loaded: return
  r.loaded = true
  r.nextId = 1
  let path = r.dir / "index.json"
  if not fileExists(path): return
  var data: JsonNode
  try: data = parseJson(readFile(path))
  except CatchableError: return
  r.nextId = max(1, data{"next"}.getInt(1))
  for n in data{"files"}.getElems:
    let e = ReviewEntry(path: n{"path"}.getStr, created: n{"created"}.getBool,
                        rev: n{"rev"}.getInt(1), id: n{"id"}.getInt)
    if e.path.len > 0 and e.id > 0 and fileExists(r.baselinePath(e.id)):
      r.entries.add e
      r.nextId = max(r.nextId, e.id + 1)

proc save(r: Review) =
  var files = newJArray()
  for e in r.entries:
    files.add %*{"path": e.path, "created": e.created, "rev": e.rev, "id": e.id}
  createDir(r.dir)
  writeFile(r.dir / "index.json", pretty(%*{"next": r.nextId, "files": files}))

proc normalized(text: string): string =
  ## No BOM, `\n` line ends (`\r\n` and a lone `\r` alike, as the page reads them).
  var t = if text.startsWith(Bom): text[Bom.len .. ^1]
          elif text.startsWith("﻿"): text["﻿".len .. ^1]
          else: text
  if '\r' in t: t = t.replace("\r\n", "\n").replace('\r', '\n')
  t

proc samePath(a, b: string): bool =
  when defined(windows) or defined(macosx): cmpIgnoreCase(a, b) == 0
  else: a == b

proc under(path, dir: string): bool =
  ## `path` is `dir` or inside it (workspace-relative, `/`-separated).
  samePath(path, dir) or (path.len > dir.len and path[dir.len] == '/' and
                          samePath(path[0 ..< dir.len], dir))

proc find(r: Review; rel: string): int =
  for i, e in r.entries:
    if samePath(e.path, rel): return i
  -1

proc drop(r: var Review; i: int) =
  ## Forgets entry `i` and deletes its baseline (the index is saved by the caller).
  try: removeFile(r.baselinePath(r.entries[i].id)) except OSError: discard
  r.counts.del r.entries[i].path
  r.entries.delete i

proc entryOf(r: var Review; rel: string): int =
  r.load()
  result = r.find(relOf(r.root, rel))
  if result < 0: raise newException(ReviewError, rel & " has no changes to review")

proc relInside*(root, path: string): string =
  ## The workspace-relative path (as on disk, `/`-separated) of the file
  ## `path` (absolute), or "" when it lies outside the workspace, once links
  ## are resolved.
  try:
    let real = if fileExists(path): realPath(path) else: normalizedPath(path)
    let realRoot = realPath(absolutePath(root))
    if not real.isInside(realRoot) or real.len <= realRoot.len + 1: return ""
    result = real[realRoot.len .. ^1].replace('\\', '/').strip(chars = {'/'})
  except CatchableError:
    return ""

# --- noting Claude's edits ----------------------------------------------------------

proc noteEdit*(r: var Review; path: string; original: string; created: bool): bool =
  ## Claude's Edit or Write changed the file at `path` (absolute); `original`
  ## is the file before it (`originalFile`), or `created`. Starts the file's
  ## review with that baseline unless it is under review already (later
  ## edits pile up on the first baseline). True when a review started.
  let rel = relInside(r.root, path)
  if rel.len == 0: return false
  let top = rel.split('/')[0]
  for hidden in HiddenNames:
    if samePath(top, hidden): return false
  if original.len > MaxTextFileSize: return false
  try:
    if getFileSize(r.root / rel) > MaxTextFileSize: return false
  except OSError:
    return false   # gone already
  r.load()
  if r.find(rel) >= 0: return false
  let e = ReviewEntry(path: rel, created: created, rev: 1, id: r.nextId)
  inc r.nextId
  createDir(r.dir)
  writeFile(r.baselinePath(e.id), if created: "" else: normalized(original))
  r.entries.add e
  r.save()
  true

proc noteLine*(r: var Review; line: string): bool =
  ## One stream-json event line of a chat: an Edit or Write result (a `user`
  ## event whose `tool_use_result` has `filePath` and `originalFile`) goes
  ## to `noteEdit`. Anything else, malformed lines included, is skipped.
  if "\"originalFile\"" notin line: return false   # cheap: most lines aren't edits
  var ev: JsonNode
  try: ev = parseJson(line)
  except CatchableError: return false
  if ev.kind != JObject or ev{"type"}.getStr != "user": return false
  let res = ev{"tool_use_result"}
  if res == nil or res.kind != JObject or not res.hasKey("originalFile"): return false
  let path = res{"filePath"}.getStr
  if path.len == 0 or not path.isAbsolute: return false
  let orig = res["originalFile"]
  case orig.kind
  of JNull: r.noteEdit(path, "", created = true)
  of JString: r.noteEdit(path, orig.getStr, created = false)
  else: false

# --- the page's list ----------------------------------------------------------------

proc tokens(text: string): seq[string] =
  ## Lines with their `\n` (the last one may have none), so equal token
  ## lists mean equal texts.
  var start = 0
  while start < text.len:
    let nl = text.find('\n', start)
    if nl < 0:
      result.add text[start .. ^1]
      break
    result.add text[start .. nl]
    start = nl + 1

proc lineCounts*(old, now: string): tuple[added, removed: int] =
  ## Lines added and removed from `old` to `now`, by the shortest edit
  ## script on whole lines (Myers' greedy algorithm: only its length D is
  ## needed, so no trace is kept; added + removed = D, added - removed =
  ## the change in line count). Past `MaxDiffEdits` every line between the
  ## common head and tail counts as changed.
  let a0 = tokens(old)
  let b0 = tokens(now)
  var head = 0
  while head < a0.len and head < b0.len and a0[head] == b0[head]: inc head
  var tail = 0
  while tail < a0.len - head and tail < b0.len - head and
        a0[a0.len - 1 - tail] == b0[b0.len - 1 - tail]: inc tail
  let n = a0.len - head - tail
  let m = b0.len - head - tail
  if n == 0 or m == 0: return (m, n)
  # Lines as numbers, so the inner loop compares ints.
  var ids = initTable[string, int]()
  var a = newSeq[int](n)
  var b = newSeq[int](m)
  for i in 0 ..< n: a[i] = ids.mgetOrPut(a0[head + i], ids.len)
  for j in 0 ..< m: b[j] = ids.mgetOrPut(b0[head + j], ids.len)
  let maxD = min(n + m, MaxDiffEdits)
  let off = maxD + 1
  var v = newSeq[int](2 * maxD + 3)
  for d in 0 .. maxD:
    var k = -d
    while k <= d:
      var x = if k == -d or (k != d and v[off + k - 1] < v[off + k + 1]): v[off + k + 1]
              else: v[off + k - 1] + 1
      var y = x - k
      while x < n and y < m and a[x] == b[y]:
        inc x
        inc y
      v[off + k] = x
      if x >= n and y >= m:
        return ((d + m - n) div 2, (d - (m - n)) div 2)
      k += 2
  (m, n)

proc fileCounts(r: var Review; e: ReviewEntry; path: string): Counts =
  ## The file's counts against its baseline, from the cache while the file
  ## and the baseline are unchanged. Raises when the file can't be read as text.
  let info = getFileInfo(path)
  let mtime = info.lastWriteTime.toUnixFloat
  let known = r.counts.getOrDefault(e.path, Counts(rev: -1))
  if known.rev == e.rev and known.mtime == mtime and known.size == info.size: return known
  let now = normalized(readTextIn(r.root, e.path).text)
  let base = readFile(r.baselinePath(e.id))
  result = Counts(mtime: mtime, size: info.size, rev: e.rev, same: now == base)
  if not result.same: (result.added, result.removed) = lineCounts(base, now)
  r.counts[e.path] = result

proc listReview*(r: var Review): seq[ReviewFile] =
  ## Every file under review, in the order their reviews started. Files
  ## deleted on disk, grown past 50 MB or no longer text, and changed files
  ## back at their baseline, drop out of the review here.
  r.load()
  var gone = false
  var i = 0
  while i < r.entries.len:
    let e = r.entries[i]
    let path = r.root / e.path
    var keep = false
    var c: Counts
    if fileExists(path):
      try:
        c = r.fileCounts(e, path)
        keep = e.created or not c.same
      except CatchableError:
        keep = false
    if not keep:
      r.drop(i)
      gone = true
      continue
    result.add ReviewFile(path: e.path, created: e.created, added: c.added,
                          removed: c.removed, mtime: c.mtime, rev: e.rev)
    inc i
  if gone: r.save()

proc baselineOf*(r: var Review; rel: string): Baseline =
  ## The baseline the page compares the file with.
  let e = r.entries[r.entryOf(rel)]
  Baseline(text: readFile(r.baselinePath(e.id)), created: e.created, rev: e.rev)

# --- keep and undo ------------------------------------------------------------------

proc keepFile*(r: var Review; rel: string) =
  ## Keeps the file as it is: its review ends.
  r.drop(r.entryOf(rel))
  r.save()

proc keepAll*(r: var Review) =
  r.load()
  while r.entries.len > 0: r.drop(0)
  r.save()

proc restore(r: Review; e: ReviewEntry; trash: TrashProc) =
  ## Puts the file back as its baseline: a created file goes to the trash,
  ## any other gets the baseline's text with the line ends and BOM the file
  ## has now. A changed file deleted on disk is left deleted.
  let path = r.root / e.path
  if e.created:
    if fileExists(path): trash(r.root, e.path)
    return
  if not fileExists(path): return
  var head = newString(SniffBytes)
  block:
    var f: File
    if not open(f, path): raise newException(IOError, "cannot read " & e.path)
    defer: close(f)
    head.setLen(readBuffer(f, addr head[0], SniffBytes))
  var text = readFile(r.baselinePath(e.id))
  if "\r\n" in head: text = text.replace("\n", "\r\n")
  discard writeTextIn(r.root, e.path, text, bom = head.startsWith(Bom))

proc undoFile*(r: var Review; rel: string; trash: TrashProc = trashIn) =
  ## Undoes Claude's changes (and any other) to the file: its baseline goes
  ## back on disk and its review ends. Raises when that fails; the review
  ## then stays.
  let i = r.entryOf(rel)
  r.restore(r.entries[i], trash)
  r.drop(i)
  r.save()

proc undoAll*(r: var Review; trash: TrashProc = trashIn): seq[string] =
  ## `undoFile` for every file. The ones that fail stay under review; their
  ## errors come back.
  r.load()
  var i = 0
  while i < r.entries.len:
    try:
      r.restore(r.entries[i], trash)
      r.drop(i)
    except CatchableError as err:
      result.add r.entries[i].path & ": " & err.msg
      inc i
  r.save()

proc setBaseline*(r: var Review; rel, text: string): int {.discardable.} =
  ## A per-change Keep in the page: `text` (the old baseline with that
  ## change in it) becomes the baseline; returns its revision. A file Claude
  ## created is a changed one from then on (Undo writes the baseline back
  ## instead of trashing it).
  let i = r.entryOf(rel)
  if text.len > MaxTextFileSize:
    raise newException(TooLargeError, rel & ": the baseline is over 50 MB")
  writeFile(r.baselinePath(r.entries[i].id), normalized(text))
  r.entries[i].created = false
  inc r.entries[i].rev
  r.counts.del r.entries[i].path
  r.save()
  r.entries[i].rev

proc moveReview*(r: var Review; src, dst: string; isDir: bool) =
  ## The tree moved or renamed `src` to `dst`: the reviews of the file, or
  ## of every file in the folder, move along.
  r.load()
  let a = relOf(r.root, src)
  let b = relOf(r.root, dst)
  if a.len == 0 or b.len == 0: return
  var moved = false
  for e in r.entries.mitems:
    let hit = if isDir: e.path.under(a) else: samePath(e.path, a)
    if hit:
      r.counts.del e.path
      e.path = b & e.path[a.len .. ^1]
      moved = true
  if moved: r.save()
