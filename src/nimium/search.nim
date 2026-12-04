## nimium/search.nim - find in files: plain-text search over the workspace.
##
## Only when the page asks (Enter in the search view): no index, no
## watcher. The files are quick open's list (`listFilesIn` in `files.nim`:
## no dot-folders, `nimcache` or files git ignores, at most `MaxListedFiles`),
## searched in that order (breadth first, so a capped search keeps the files
## nearest the root). Files with a NUL byte, not valid UTF-8, or unreadable
## are skipped and counted.
##
## Files over `MaxTextFileSize` (the ones the editor shows in its viewer,
## bigfile.nim) are never read whole: `searchChunk` reads `SearchChunkBytes`
## of whole lines at a time, and the cancel check runs between chunks. As
## the viewer does, they count as text when their first `SniffBytes` have
## no NUL byte, invalid UTF-8 is searched as it is (and made valid in the
## excerpts), and their lines are counted at `\n` only. The viewer's find
## (Mod+F) uses `searchChunk` too, one chunk per call.
##
## Matching. The query is plain text (no regex, by choice) and never spans
## a line (it may not contain a line break). Case insensitive unless
## `matchCase`: both sides are lowercased rune by rune (`unicode.toLower`,
## simple mappings), and a map from the lowered text back to the file keeps
## the columns right when lowering changes a rune's length. A query of
## ASCII only lowers the text as ASCII instead, about 50x faster on text
## with any non-ASCII rune (measured 2026-11-30: 0.1 s instead of 6 s per
## 16 MB, debug build); it misses only the two non-ASCII runes whose lower
## case is ASCII (the Kelvin sign and a dotted capital I). `wholeWord`: a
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
  SearchChunkBytes* = 16 * 1024 * 1024
    ## What one `searchChunk` reads of a big file (more to end on a line).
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

  ChunkResult* = object
    ## One `searchChunk`.
    matches*: seq[SearchMatch]
    nextByte*: int64        ## where the next chunk starts, -1 at the end
    nextLine*: int          ## the line number there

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
  let hay = if matchCase: data
            elif query.allCharsInSet({'\0' .. '\x7F'}): data.toLowerAscii   # see "Matching"
            else: lowered(data, map)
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

proc readWholeLines(f: File; fromByte: int64; maxBytes: int): string =
  ## About `maxBytes` from `fromByte` on, carried on to just past the next
  ## `\n` (or the end of the file), so a chunk ends where a line does.
  f.setFilePos(fromByte)
  result = newString(maxBytes)
  result.setLen(readBuffer(f, addr result[0], maxBytes))
  if result.len < maxBytes or result[^1] == '\n': return
  var piece = newString(1024 * 1024)
  while true:
    let n = readBuffer(f, addr piece[0], piece.len)
    if n <= 0: return
    let nl = piece.find('\n', 0, n - 1)
    if nl >= 0:
      result.addBytes(piece, 0, nl + 1)
      return
    result.addBytes(piece, 0, n)

proc searchChunk*(path: string; fromByte: int64; fromLine: int; query: string;
                  matchCase, wholeWord: bool; limit: int;
                  maxBytes = SearchChunkBytes): ChunkResult =
  ## `searchText` over one chunk of a file too big to read whole: whole
  ## lines from `fromByte` (the start of line `fromLine`; 0 skips a BOM),
  ## about `maxBytes` of them. Lines are numbered from `fromLine`; the
  ## excerpts are made valid UTF-8 (the file was never checked). Line
  ## numbers follow `\n` only, as the viewer's index does (bigfile.nim).
  var f: File
  if not open(f, path): raise newException(IOError, "cannot read " & path)
  defer: close(f)
  let size = getFileSize(f)
  var data = readWholeLines(f, fromByte, maxBytes)
  let read = data.len
  if fromByte == 0 and data.startsWith("\xEF\xBB\xBF"): data = data[3 .. ^1]
  result.matches = searchText(data, query, matchCase, wholeWord, limit)
  for m in result.matches.mitems:
    m.line += fromLine - 1
    m.before = toValidUtf8(m.before)
    m.text = toValidUtf8(m.text)
    m.after = toValidUtf8(m.after)
  let next = fromByte + read
  result.nextByte = if next >= size: -1 else: next
  result.nextLine = fromLine + data.count('\n')

proc searchFiles*(root, query: string; matchCase = false; wholeWord = false;
                  maxMatches = MaxSearchMatches; maxFiles = MaxListedFiles;
                  maxSize = MaxTextFileSize; cancelled: CancelProc = nil;
                  chunkBytes = SearchChunkBytes): SearchResult =
  ## Searches every file `listFilesIn` lists for `query` (see the module
  ## header). `cancelled` is asked before each file and each chunk of a big
  ## one; when it says yes the result is "cancelled" with nothing in it.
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
    var found: seq[SearchMatch]
    let limit = maxMatches - result.matchCount + 1
    try:
      let path = resolveInside(root, rel)
      if getFileSize(path) > maxSize:
        # A big file (the editor's viewer): read in chunks, never whole.
        if looksBinary(path):
          inc result.skipped
          continue
        var at = 0'i64
        var line = 1
        while at >= 0 and found.len < limit:
          if cancelled != nil and cancelled():
            return SearchResult(status: "cancelled")
          let c = searchChunk(path, at, line, query, matchCase, wholeWord,
                              limit - found.len, chunkBytes)
          found.add c.matches
          at = c.nextByte
          line = c.nextLine
        inc result.searched
      else:
        data = readFile(path)
        if '\0' in data or validateUtf8(data) >= 0:
          inc result.skipped
          continue
        inc result.searched
        if data.startsWith("\xEF\xBB\xBF"): data = data[3 .. ^1]
        found = searchText(data, query, matchCase, wholeWord, limit)
    except CatchableError:
      inc result.skipped
      continue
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
