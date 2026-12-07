## nimium/outside.nim - the files outside the workspace the page may open.
##
## `files.nim` refuses paths outside the workspace on purpose. The page may
## still open (read, and write after the user unlocks the tab) the exact
## files this run has seen named:
## - by a nimsuggest `def` answer (`suggest.nim`: the stdlib, nimble
##   packages);
## - by a chat (`notePaths`): the `file_path` / `notebook_path` of a tool
##   call (Read, Write, Edit, ...; plan mode's plan file is a Write), and the
##   absolute paths in a reply's text. Live events are noted as they pass
##   (`pushClaudeEvents` in nimium.nim, before the page gets them), replayed
##   ones when a transcript is loaded (`chatTranscript`).
## Nothing is kept between runs: a reloaded page loads its chats'
## transcripts again, which names their files again.
##
## Reply text is scanned more generously than the page links (`pathsIn`):
## Markdown link destinations (`](<...>)` and `](...)`, as written and with
## backslash escapes and `%` escapes undone), `href="..."` of raw HTML, code
## spans and whitespace-separated words. A candidate counts when, with quotes
## and punctuation around it trimmed, a `#L12` or `?...` cut, a `:12`,
## `:12:3` or `:12-30` cut and `~` expanded, it is an absolute path. Claude
## can read any file anyway; the list only keeps the page from reading files
## nobody named.
##
## Paths in a reply's code spans and plain text become links only when
## `openable` says a click would open them (`chatPaths` in nimium.nim): a
## workspace file or folder that exists, or an existing outside file on the
## list. The page picks the candidates (app.js, "paths in replies' text").
##
## Paths are compared in `canonical` form (`~` expanded, `..` resolved,
## native separators), then with links resolved on macOS and Linux
## (`resolved`: macOS's `/tmp` is a link to `/private/tmp`, so a chat that
## read `/tmp/x` and a reply naming `/private/tmp/x` are one file; macOS
## pass, 2026-12-07), without case on Windows and macOS. The page opens a
## chat's file under that form, so the same file named two ways opens one
## tab. Windows' links (junctions, symlinks) are not resolved: they are rare
## there, and it has no `realpath`.

import std/[os, strutils, json, sets, locks, uri]
import files

type
  NamedFile* = object
    ## What the page needs to open a path a chat named (`namedFile`).
    path*: string     ## canonical, links resolved (`resolved`)
    rel*: string      ## workspace-relative with `/`, when inside the workspace
    inside*: bool     ## inside the workspace: open `rel` as usual
    display*: string  ## the tab's name: `~/notes/a.md` under the home folder, else `path`
    exists*, isDir*: bool

var
  lock: Lock
  allowed: HashSet[string]  ## guarded by lock: `keyOf` of each allowed path

initLock(lock)

proc canonical*(path: string; home = getHomeDir()): string =
  ## `path` with `~` expanded, `.` and `..` resolved and native separators,
  ## or "" when it is not absolute. `~\` is the home folder only on Windows:
  ## on macOS and Linux a backslash is part of a file name.
  var p = path.strip
  if p == "~" or p.startsWith("~/") or (defined(windows) and p.startsWith("~\\")):
    p = home.strip(leading = false, chars = {'/', '\\'}) & DirSep & p.substr(2)
  if p.len == 0 or not p.isAbsolute: return ""
  # Only `C:\...` on Windows: `/x` there would depend on the current drive.
  when defined(windows):
    if not (p.len >= 3 and p[0] in Letters and p[1] == ':' and p[2] in {'/', '\\'}):
      return ""
  normalizedPath(p)

proc resolved*(canon: string): string =
  ## A canonical path with its links resolved, as far as it exists (`realpath`
  ## of its longest existing part, the rest added as named). Unchanged on
  ## Windows (see the header).
  when defined(windows):
    canon
  else:
    var head = canon
    var tail = ""
    while head.len > 1:
      try:
        let real = expandFilename(head)
        return if tail.len == 0: real else: real / tail
      except CatchableError:
        discard
      let name = head.extractFilename
      tail = if tail.len == 0: name else: name / tail
      head = head.parentDir
    canon

proc keyOf(canon: string): string =
  let r = resolved(canon)
  when defined(windows) or defined(macosx): r.toLowerAscii
  else: r

proc allowOutside*(path: string) {.gcsafe.} =
  ## Lets the page open `path` (absolute, or starting with `~`) from now on.
  let c = canonical(path)
  if c.len == 0: return
  {.cast(gcsafe).}:
    withLock lock: allowed.incl keyOf(c)

proc isAllowedOutside*(path: string): bool {.gcsafe.} =
  ## Whether this run has seen `path` named (see the header).
  let c = canonical(path)
  if c.len == 0: return false
  {.cast(gcsafe).}:
    withLock lock: result = keyOf(c) in allowed

proc displayOf(canon, home: string): string =
  let h = normalizedPath(home)
  if canon.isInside(h) and canon.len > h.len + 1:
    "~/" & canon[h.len + 1 .. ^1].replace('\\', '/')
  else: canon

proc namedFile*(path, root: string; home = getHomeDir()): NamedFile =
  ## For a path in a chat (absolute or `~`): its canonical form, whether it
  ## is in the workspace `root`, and whether it exists. Raises `PathError`
  ## for a path outside the workspace that this run hasn't seen named.
  result.path = canonical(path, home)
  if result.path.len == 0: raise newException(PathError, "not an absolute path: " & path)
  result.path = resolved(result.path)
  let r = resolved(normalizedPath(root))   # the server's is already; callers' may not be
  if result.path.isInside(r):
    result.inside = true
    result.rel = result.path.substr(r.len).replace('\\', '/').strip(trailing = false, chars = {'/'})
  elif not isAllowedOutside(result.path):
    raise newException(PathError, "not a file a chat named: " & path)
  result.display = displayOf(result.path, home)
  let st = statAt(result.path)
  result.exists = st.exists
  result.isDir = st.isDir

proc openable*(path, root: string; home = getHomeDir()): bool =
  ## Whether a path the page found in a reply's text (relative to the
  ## workspace `root`, absolute, or `~`; no line suffix) is something a
  ## click would open: an existing file or folder in the workspace, or an
  ## existing file outside it that this run has seen named. Never raises.
  try:
    if path.strip.len == 0: return false
    if canonical(path, home).len > 0:
      let f = namedFile(path, root, home)
      result = f.exists and (f.inside or not f.isDir)
    elif path.isAbsolute or path.startsWith("~"):
      result = false
    else:
      result = statIn(root, path).exists
  except CatchableError:
    result = false

# --- paths in a chat's events ------------------------------------------------------

const
  LeadTrim = {'"', '\'', '`', '<', '(', '[', '{', '*', '_'}
  TailTrim = {'"', '\'', '`', '>', ')', ']', '}', '*', '_', ',', ';', ':', '.', '!', '?'}
  MaxCandidate = 4096   ## longer "paths" are something else
  AsciiPunct = {'!' .. '/', ':' .. '@', '[' .. '`', '{' .. '~'}

proc cutLine(s: string): string =
  ## `a.nim:12`, `a.nim:12:3`, `a.nim:12-30` -> `a.nim`.
  proc digitsFrom(s: string; e: int): int =
    result = e
    while result > 0 and s[result - 1] in Digits: dec result
  let b = digitsFrom(s, s.len)
  if b == s.len or b == 0: return s
  if s[b - 1] in {':', '-'}:
    let b2 = digitsFrom(s, b - 1)
    if b2 < b - 1 and b2 > 0 and s[b2 - 1] == ':': return s[0 ..< b2 - 1]
  if s[b - 1] == ':': return s[0 ..< b - 1]
  s

proc unescaped(s: string): string =
  ## Markdown's backslash escapes undone (as markdown.js does for links
  ## that don't start with a drive letter).
  var i = 0
  while i < s.len:
    if s[i] == '\\' and i + 1 < s.len and s[i + 1] in AsciiPunct:
      inc i
    result.add s[i]
    inc i

proc pathOf(candidate, home: string): string =
  ## The canonical path a candidate names, or "".
  var s = candidate.strip(chars = Whitespace + LeadTrim, trailing = false)
  s = s.strip(chars = Whitespace + TailTrim, leading = false)
  if s.len == 0 or s.len > MaxCandidate: return ""
  if not (s[0] in {'/', '\\', '~'} or (s.len >= 3 and s[1] == ':')): return ""
  for c in ['#', '?']:
    let i = s.find(c)
    if i > 0: s = s[0 ..< i]
  canonical(cutLine(s), home)

proc candidates(text: string): seq[string] =
  # Markdown link destinations.
  var i = 0
  while (i = text.find("](", i); i >= 0):
    var j = i + 2
    while j < text.len and text[j] in {' ', '\t'}: inc j
    var dest = ""
    if j < text.len and text[j] == '<':
      let e = text.find('>', j + 1)
      if e > 0: dest = text[j + 1 ..< e]
    else:
      var e = j
      while e < text.len and text[e] notin Whitespace + {')'}: inc e
      dest = text[j ..< e]
    if dest.len > 0:
      result.add dest
      result.add unescaped(dest)
      result.add decodeUrl(unescaped(dest), decodePlus = false)
    i = j
  # Raw HTML links.
  for q in ["href=\"", "href='"]:
    var k = 0
    while (k = text.find(q, k); k >= 0):
      let e = text.find(q[^1], k + q.len)
      if e < 0: break
      result.add decodeUrl(text[k + q.len ..< e], decodePlus = false)
      k = e
  # Code spans (the odd pieces between backticks), one line each.
  let pieces = text.split('`')
  for n in countup(1, pieces.len - 2, 2):
    if '\n' notin pieces[n]: result.add pieces[n]
  # Words.
  for w in text.splitWhitespace: result.add w

proc pathsIn*(text: string; home = getHomeDir()): seq[string] =
  ## The absolute paths (canonical, no repeats) a reply's text names.
  var seen: HashSet[string]
  for c in candidates(text):
    let p = pathOf(c, home)
    if p.len > 0 and not seen.containsOrIncl(p): result.add p

proc namedPaths*(event: JsonNode): seq[string] =
  ## The paths a chat event names: an `assistant` event's tool calls
  ## (`file_path`, `notebook_path`) and text (`pathsIn`). Other events (tool
  ## results, the user's own messages, stream deltas) name none.
  if event.kind != JObject or event{"type"}.getStr != "assistant": return
  for b in event{"message", "content"}.getElems:
    case b{"type"}.getStr
    of "tool_use":
      for key in ["file_path", "notebook_path"]:
        let v = b{"input", key}
        if v != nil and v.kind == JString:
          let c = canonical(v.getStr)
          if c.len > 0: result.add c
    of "text":
      result.add pathsIn(b{"text"}.getStr)
    else: discard

proc notePaths*(event: JsonNode) {.gcsafe.} =
  ## Allows every path `event` names (see `namedPaths`).
  {.cast(gcsafe).}:
    for p in namedPaths(event): allowOutside(p)

proc notePaths*(line: string) {.gcsafe.} =
  ## `notePaths` for a raw stream-json line. Only `assistant` lines are
  ## parsed; the many stream deltas are skipped by a quick look first.
  if not line.contains("\"assistant\""): return
  try:
    notePaths(parseJson(line))
  except CatchableError:
    discard
