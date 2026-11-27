## nimium/search.nim - find in files: plain-text search over the workspace.
##
## Only when the page asks (Enter in the search view): no index, no
## watcher. The files are quick open's list (`listFilesIn` in `files.nim`:
## no dot-folders or `nimcache`, no `.gitignore`, at most `MaxListedFiles`),
## searched in that order (breadth first, so a capped search keeps the files
## nearest the root). Files over `MaxTextFileSize`, with a NUL byte, not
## valid UTF-8, or unreadable are skipped and counted.
##
## Matching. The query is plain text (no regex, by choice) and never spans
## a line (it may not contain a line break). Case insensitive unless
## `matchCase`: both sides are lowercased rune by rune (`unicode.toLower`,
## simple mappings), and a map from the lowered text back to the file keeps
## the columns right when lowering changes a rune's length. `wholeWord`: a
## match must not touch a word character (ASCII letters, digits, `_` and any
## non-ASCII rune, as in Nim identifiers) at an edge where the query itself
## has one. Matches on a line don't overlap.
##
## Results. One `SearchMatch` per match, grouped by file: 1-based line,
## 1-based byte columns (nim's convention, what `nimiumEditor.reveal`
## takes; after a UTF-8 BOM, which is not counted), and the line cut into
## `before` / `text` / `after` for display, trimmed to a few hundred bytes
## around the match on whole runes. Lines end at `\n`, `\r\n` or a lone `\r`,
## as in the editor. The search stops at `maxMatches` (`truncated`).
##
## Cancelling. The page numbers its searches (increasing; it takes them from
## the clock, so a reloaded page keeps counting up). `searchIn` cancels every
## search with a lower number, which returns "cancelled" at its next file
## (as `checkIn` does for checks). Numbers, not the order calls arrive in:
## Neel's worker pool may start two calls in either order. `stopSearches`
## cancels everything on shutdown. `searchFiles` is the pure part: it takes
## the root and a `cancelled` callback, touches no globals, and is safe on
## Neel's worker threads.

import std/[os, strutils, unicode, atomics]
import files

const
  MaxSearchMatches* = 2_000
    ## A search stops here, and says so.
  MaxBefore = 80     ## bytes of the line kept before a match (at most)
  MaxAfter = 240     ## bytes kept after it
  MaxText = 400      ## bytes of the match itself

type
  SearchMatch* = object
    line*: int              ## 1-based
    col*, endCol*: int      ## 1-based byte columns; `endCol` is just past the match
    before*, text*, after*: string
      ## the line around the match; `before` without its leading whitespace,
      ## "…" where `before` or `after` was cut

  SearchFile* = object
    path*: string           ## relative to the root, `/`-separated
    matches*: seq[SearchMatch]

  SearchResult* = object
    status*: string         ## "done", "cancelled" (a newer search started) or
                            ## "error" (see `message`)
    message*: string
    files*: seq[SearchFile] ## only files with matches, in walk order
    matchCount*: int
    searched*: int          ## files read
    skipped*: int           ## too large, binary, not UTF-8 or unreadable
    truncated*: bool        ## stopped at `maxMatches`: there may be more
    listTruncated*: bool    ## the walk stopped at `MaxListedFiles`

  CancelProc* = proc (): bool {.gcsafe, closure.}

proc isWordByte(c: char): bool {.inline.} =
  c in {'a'..'z', 'A'..'Z', '0'..'9', '_'} or ord(c) >= 0x80

proc lowered(s: string; map: var seq[int]): string =
  ## `s` lowercased rune by rune. When that changes the length, `map[i]` is
  ## the index in `s` of the rune that byte `i` of the result came from
  ## (with one entry past the end); otherwise `map` is left empty.
  var ascii = true
  for c in s:
    if ord(c) >= 0x80:
      ascii = false
      break
  if ascii: return s.toLowerAscii
  result = newStringOfCap(s.len)
  var i = 0
  var marks: seq[int]   # result length before each rune, and the rune's index
  while i < s.len:
    var r: Rune
    let start = i
    fastRuneAt(s, i, r, true)
    marks.add result.len
    marks.add start
    result.add toLower(r)
  if result.len == s.len: return
  map = newSeq[int](result.len + 1)
  var k = 0
  while k < marks.len:
    let fromAt = marks[k]
    let toAt = if k + 2 < marks.len: marks[k + 2] else: result.len
    for j in fromAt ..< toAt: map[j] = marks[k + 1]
    k += 2
  map[result.len] = s.len

proc runeStartAfter(s: string; i: int): int =
  ## The first rune start at or after byte `i`.
  result = i
  while result < s.len and (ord(s[result]) and 0xC0) == 0x80: inc result

proc runeStartBefore(s: string; i: int): int =
  ## The last rune start at or before byte `i` (or `s.len`).
  result = i
  while result > 0 and result < s.len and (ord(s[result]) and 0xC0) == 0x80: dec result

proc excerpt(data: string; lineStart, s, e, lineEnd: int): (string, string, string) =
  var a = lineStart
  while a < s and data[a] in {' ', '\t'}: inc a
  var before = ""
  if s - a > MaxBefore:
    before = "…"
    a = runeStartAfter(data, s - MaxBefore)
  before.add data[a ..< s]
  var text: string
  if e - s > MaxText:
    text = data[s ..< runeStartBefore(data, s + MaxText)] & "…"
  else:
    text = data[s ..< e]
  var after: string
  if lineEnd - e > MaxAfter:
    after = data[e ..< runeStartBefore(data, e + MaxAfter)] & "…"
  else:
    after = data[e ..< lineEnd]
  (before, text, after)

proc searchText*(data, query: string; matchCase, wholeWord: bool;
                 limit: int): seq[SearchMatch] =
  ## The matches of `query` in the UTF-8 text `data` (BOM already removed),
  ## at most `limit`.
  if query.len == 0 or limit <= 0: return
  var map: seq[int]
  let hay = if matchCase: data else: lowered(data, map)
  var unusedMap: seq[int]
  let needle = if matchCase: query else: lowered(query, unusedMap)
  let wordStart = isWordByte(query[0])
  let wordEnd = isWordByte(query[^1])
  var line = 1
  var lineStart = 0   # in `data`
  var scanned = 0     # line breaks are counted up to here
  var at = 0          # in `hay`
  while result.len < limit:
    let h = hay.find(needle, at)
    if h < 0: break
    at = h + needle.len
    let s = if map.len > 0: map[h] else: h
    let e = if map.len > 0: map[h + needle.len] else: h + needle.len
    if wholeWord and ((wordStart and s > 0 and isWordByte(data[s - 1])) or
                      (wordEnd and e < data.len and isWordByte(data[e]))):
      at = h + 1
      continue
    while scanned < s:
      let c = data[scanned]
      inc scanned
      if c == '\n' or (c == '\r' and (scanned >= data.len or data[scanned] != '\n')):
        inc line
        lineStart = scanned
    var lineEnd = e
    while lineEnd < data.len and data[lineEnd] notin {'\n', '\r'}: inc lineEnd
    let (before, text, after) = excerpt(data, lineStart, s, e, lineEnd)
    result.add SearchMatch(line: line, col: s - lineStart + 1, endCol: e - lineStart + 1,
                           before: before, text: text, after: after)

proc searchFiles*(root, query: string; matchCase = false; wholeWord = false;
                  maxMatches = MaxSearchMatches; maxFiles = MaxListedFiles;
                  maxSize = MaxTextFileSize; cancelled: CancelProc = nil): SearchResult =
  ## Searches every file `listFilesIn` lists for `query` (see the module
  ## header). `cancelled` is asked before each file; when it says yes the
  ## result is "cancelled" with nothing in it.
  if query.len == 0:
    return SearchResult(status: "error", message: "Type something to search for.")
  if '\n' in query or '\r' in query:
    return SearchResult(status: "error", message: "The search can't span lines.")
  let list = try: listFilesIn(root, maxFiles)
             except CatchableError as err:
               return SearchResult(status: "error", message: "Could not list the files: " & err.msg)
  result.status = "done"
  result.listTruncated = list.truncated
  for rel in list.paths:
    if cancelled != nil and cancelled():
      return SearchResult(status: "cancelled")
    if result.matchCount >= maxMatches:
      result.truncated = true
      break
    var data: string
    try:
      let path = resolveInside(root, rel)
      if getFileSize(path) > maxSize:
        inc result.skipped
        continue
      data = readFile(path)
    except CatchableError:
      inc result.skipped
      continue
    if '\0' in data or validateUtf8(data) >= 0:
      inc result.skipped
      continue
    inc result.searched
    if data.startsWith("\xEF\xBB\xBF"): data = data[3 .. ^1]
    let found = searchText(data, query, matchCase, wholeWord, maxMatches - result.matchCount + 1)
    if found.len == 0: continue
    var matches = found
    if result.matchCount + matches.len > maxMatches:
      matches.setLen(maxMatches - result.matchCount)
      result.truncated = true
    result.matchCount += matches.len
    result.files.add SearchFile(path: rel, matches: matches)
    if result.truncated: break

var newest: Atomic[int]
  ## The highest search number started so far.

proc searchIn*(root, query: string; matchCase = false; wholeWord = false; seq = 0): SearchResult =
  ## `searchFiles` for the page, which numbers its searches with `seq`
  ## (increasing). A search returns "cancelled" once one with a higher number
  ## has started, or at once if one already has.
  var cur = newest.load
  while seq > cur and not newest.compareExchange(cur, seq): discard
  if newest.load > seq: return SearchResult(status: "cancelled")
  searchFiles(root, query, matchCase, wholeWord,
              cancelled = proc (): bool = newest.load > seq)

proc stopSearches*() =
  ## Cancels every search, running or to come; for shutdown.
  newest.store(high(int))
