## nimium/bigfile.nim - the server side of the editor's viewer for files over
## `MaxTextFileSize` (bigview.js): they are read by lines, never whole.
##
## Line index. `bigOpenIn` scans the file once for its line breaks and keeps
## where every `IndexStep`th line starts (`marks`), so a range of lines is
## read by seeking to the mark at or before it and skipping at most
## `IndexStep - 1` lines. Sparse on purpose: a 500 MB file of 10M lines
## needs 10k marks (80 KB), where a full index would be 80 MB. The scan reads
## `ScanBytes` at a time and finds `\n` with `find` (memchr), about a second
## for 500 MB on a warm disk cache. Lines end at `\n`; a `\r` before it is
## dropped (CRLF files show right), a lone `\r` (old Mac files) is not a
## break. As in the editor, a file has one line more than it has `\n`s.
## A UTF-8 BOM is skipped (line 1 starts after it).
##
## Changes on disk. Every call stats the file and compares its size and
## modified time with the index's. A file that only grew, with the
## `TailBytes` before its old end unchanged (a log being written), is
## scanned on from the start of its old last line; anything else is scanned
## again from the top. Indexes are kept for the `MaxIndexes` files used
## last, in a table under a lock (Neel's worker threads); the lock is held
## while an index is built or read, so two calls never scan the same file
## at once.
##
## Text checks. A file is refused as binary (`BinaryFileError`) when its
## first `SniffBytes` hold a NUL byte (`looksBinary`), at every scan from
## the top. Nothing else is checked: invalid UTF-8 comes out as U+FFFD
## (`toValidUtf8`), which also keeps the WebSocket's text frames valid.
##
## Long lines. A line sends at most `MaxLineBytes` (cut on a rune boundary,
## `cut` set, `bytes` its full length), so one 100 MB line of minified JSON
## costs the page 10 KB. One answer stops at `MaxLinesPerRead` lines or
## `MaxReadBytes` of text, whichever comes first; the page asks again.
##
## Find. `bigFindIn` is one chunk of `searchChunk` (search.nim: plain text,
## Aa, whole word, no regex) per call; the page calls again from `nextByte`
## while the search is still the newest, so the count fills in as the scan
## goes and a newer search cancels an older one by not asking further.
##
## The procs take the workspace root, as files.nim's do. How the viewer
## fits with the rest of Nimium's memory use: docs/memory.md.

import std/[os, strutils, tables, locks, times]
import files, search

const
  IndexStep* = 1000
    ## Every this many lines, the index keeps where the line starts.
  MaxLineBytes* = 10_000
    ## Bytes of one line sent to the page; the rest is cut.
  MaxLinesPerRead* = 5_000
  MaxReadBytes* = 2 * 1024 * 1024
    ## Text per `bigLinesIn` answer, at most (at least one line).
  MaxIndexes = 16
  ScanBytes = 4 * 1024 * 1024
  TailBytes = 4096
  Bom = "\xEF\xBB\xBF"

type
  BigInfo* = object
    size*: int64
    mtime*: float
    lines*: int         ## at least 1
    bom*: bool

  BigLine* = object
    text*: string       ## without its line break; valid UTF-8
    cut*: bool          ## longer than `MaxLineBytes`: `text` is its start
    bytes*: int64       ## the line's full length in the file

  BigLines* = object
    info*: BigInfo      ## the file as read (it may have changed since the last call)
    first*: int         ## the 1-based number of `lines[0]`
    lines*: seq[BigLine]

  BigMatch* = object
    line*: int              ## 1-based
    col*, endCol*: int      ## 1-based byte columns, `endCol` just past the match

  BigFind* = object
    matches*: seq[BigMatch]
    nextByte*: int64        ## where the next call starts, -1 when done
    nextLine*: int

  LineIndex = object
    info: BigInfo
    marks: seq[int64]   ## marks[k]: where line k * IndexStep + 1 starts
    lastStart: int64    ## where the last line starts
    tail: string        ## the bytes just before `info.size`
    used: float         ## for dropping the least recently used

var
  indexLock: Lock
  indexes: Table[string, LineIndex]
initLock(indexLock)

# --- the index ---------------------------------------------------------------------

proc scanFrom(f: File; idx: var LineIndex; pos: int64; line: int) =
  ## Counts the lines from `pos`, the start of line `line`, to the end.
  var buf = newString(ScanBytes)
  var at = pos
  var line = line
  f.setFilePos(at)
  while true:
    let n = readBuffer(f, addr buf[0], ScanBytes)
    if n <= 0: break
    var i = 0
    while i < n:
      let j = buf.find('\n', i, n - 1)
      if j < 0: break
      inc line
      idx.lastStart = at + j + 1
      if (line - 1) mod IndexStep == 0: idx.marks.add idx.lastStart
      i = j + 1
    at += n
  idx.info.lines = line

proc readTail(f: File; size: int64): string =
  let n = int(min(size, TailBytes))
  result = newString(n)
  if n == 0: return
  f.setFilePos(size - n)
  result.setLen(readBuffer(f, addr result[0], n))

proc refresh(idx: var LineIndex; path: string) =
  ## Brings the index up to date with the file (see "changes on disk").
  if dirExists(path): raise newException(IOError, "is a folder: " & path)
  if not fileExists(path): raise newException(IOError, "no such file: " & path)
  let fi = getFileInfo(path)
  let size = fi.size
  let mtime = fi.lastWriteTime.toUnixFloat
  if idx.marks.len > 0 and size == idx.info.size and mtime == idx.info.mtime: return
  var f: File
  if not open(f, path): raise newException(IOError, "cannot read " & path)
  defer: close(f)
  let grew = idx.marks.len > 0 and size > idx.info.size and idx.tail.len > 0 and
             readTail(f, idx.info.size) == idx.tail
  if grew:
    scanFrom(f, idx, idx.lastStart, idx.info.lines)
  else:
    if looksBinary(path):
      raise newException(BinaryFileError, path.extractFilename &
        " looks like a binary file. Only text files can be opened.")
    var head = newString(3)
    head.setLen(readBuffer(f, addr head[0], 3))
    let start = if head == Bom: 3'i64 else: 0'i64
    idx = LineIndex(marks: @[start], lastStart: start)
    idx.info.bom = start > 0
    scanFrom(f, idx, start, 1)
  idx.info.size = size
  idx.info.mtime = mtime
  idx.tail = readTail(f, size)

template withIndex(path: string; idx, body: untyped) =
  ## Runs `body` with `idx` the up-to-date index of `path`, under the lock.
  withLock indexLock:
    {.cast(gcsafe).}:
      if path notin indexes:
        if indexes.len >= MaxIndexes:
          var oldest = ""
          var at = Inf
          for p, i in indexes:
            if i.used < at: (oldest, at) = (p, i.used)
          indexes.del oldest
        indexes[path] = LineIndex()
      try:
        refresh(indexes[path], path)
      except CatchableError:
        indexes.del path
        raise
      indexes[path].used = epochTime()
      template idx: untyped = indexes[path]
      body

proc bigOpenAt*(path: string): BigInfo =
  ## Indexes the file (or brings its index up to date) and says how big it
  ## is. `BinaryFileError` for a binary file.
  withIndex(path, idx):
    result = idx.info

proc bigOpenIn*(root, rel: string): BigInfo =
  bigOpenAt(resolveInside(root, rel))

# --- reading lines -----------------------------------------------------------------

type Reader = object
  f: File
  buf: string
  i, n: int

proc more(r: var Reader): bool =
  r.n = readBuffer(r.f, addr r.buf[0], r.buf.len)
  r.i = 0
  if r.n < 0: r.n = 0
  r.n > 0

proc skipLine(r: var Reader): bool =
  ## Moves past the next `\n`; false at the end of the file.
  while true:
    if r.i >= r.n and not r.more: return false
    let j = r.buf.find('\n', r.i, r.n - 1)
    if j >= 0:
      r.i = j + 1
      return true
    r.i = r.n

proc takeLine(r: var Reader): BigLine =
  ## The line at the reader, at most `MaxLineBytes` of it kept.
  var last = '\0'   # the line's last byte, for a `\r` before the `\n`
  var ended = false
  while true:
    if r.i >= r.n and not r.more: break
    let j = r.buf.find('\n', r.i, r.n - 1)
    let e = if j >= 0: j else: r.n
    let room = MaxLineBytes + 1 - result.text.len   # one byte more: a `\r` to drop
    if room > 0: result.text.addBytes(r.buf, r.i, r.i + min(e - r.i, room))
    if e > r.i: last = r.buf[e - 1]
    result.bytes += e - r.i
    r.i = if j >= 0: j + 1 else: r.n
    if j >= 0:
      ended = true
      break
  if ended and last == '\r':
    dec result.bytes
    if result.text.len > result.bytes: result.text.setLen(result.bytes)
  if result.bytes > MaxLineBytes:
    result.cut = true
    var cut = MaxLineBytes
    while cut > 0 and (ord(result.text[cut]) and 0xC0) == 0x80: dec cut
    result.text.setLen(cut)
  result.text = toValidUtf8(result.text)

proc bigLinesAt*(path: string; first, count: int): BigLines =
  ## Lines `first` .. `first + count - 1` (1-based; clamped to the file), at
  ## most `MaxLinesPerRead` of them or `MaxReadBytes` of text.
  withIndex(path, idx):
    result.info = idx.info
    result.first = max(1, min(first, idx.info.lines))
    let count = max(0, min(min(count, MaxLinesPerRead), idx.info.lines - result.first + 1))
    if count == 0: return
    let k = (result.first - 1) div IndexStep
    var r = Reader(buf: newString(1024 * 1024))
    if not open(r.f, path): raise newException(IOError, "cannot read " & path)
    defer: close(r.f)
    r.f.setFilePos(idx.marks[k])
    for _ in k * IndexStep + 1 ..< result.first:
      if not r.skipLine: return
    var text = 0
    while result.lines.len < count and (result.lines.len == 0 or text < MaxReadBytes):
      let line = r.takeLine
      text += line.text.len
      result.lines.add line

proc bigLinesIn*(root, rel: string; first, count: int): BigLines =
  bigLinesAt(resolveInside(root, rel), first, count)

# --- find ----------------------------------------------------------------------------

proc bigFindAt*(path, query: string; matchCase, wholeWord: bool;
                fromByte: int64; fromLine: int; limit = 100_000): BigFind =
  ## One chunk of a search through the file: start with `fromByte` 0 and
  ## `fromLine` 1, then pass the answer's `nextByte` / `nextLine` until
  ## `nextByte` is -1.
  if query.len == 0 or '\n' in query or '\r' in query: return BigFind(nextByte: -1)
  if fromByte < 0: return BigFind(nextByte: -1)
  let c = searchChunk(path, fromByte, fromLine, query, matchCase, wholeWord, limit)
  for m in c.matches:
    result.matches.add BigMatch(line: m.line, col: m.col, endCol: m.endCol)
  result.nextByte = c.nextByte
  result.nextLine = c.nextLine

proc bigFindIn*(root, rel, query: string; matchCase, wholeWord: bool;
                fromByte: int64; fromLine: int): BigFind =
  bigFindAt(resolveInside(root, rel), query, matchCase, wholeWord, fromByte, fromLine)
