## The viewer's server side (nimium/bigfile): line index, range reads, find,
## and files.nim's `toValidUtf8`. Small files stand in for big ones: nothing
## here depends on the size. No network, no Neel.
##
##   nim r tests/tbigfile.nim

import std/[os, strutils, unittest, times]
import ../src/nimium/[bigfile, files, search]

let base = getTempDir() / "nimium-tbigfile-" & $getCurrentProcessId()
removeDir(base)
createDir(base)

proc numbered(n: int; crlf = false): string =
  ## "line 1\nline 2\n...line n" (no break after the last).
  for i in 1 .. n:
    result.add "line " & $i
    if i < n: result.add(if crlf: "\r\n" else: "\n")

proc texts(b: BigLines): seq[string] =
  for l in b.lines: result.add l.text

proc touchLater(path: string) =
  ## A modified time the index can't mistake for the old one.
  setLastModificationTime(path, getLastModificationTime(path) + initDuration(seconds = 2))

suite "toValidUtf8":
  test "valid text is returned as it is":
    check toValidUtf8("") == ""
    check toValidUtf8("plain") == "plain"
    check toValidUtf8("é漢😀") == "é漢😀"

  test "each invalid byte becomes U+FFFD":
    const R = "\xEF\xBF\xBD"
    check toValidUtf8("caf\xE9!") == "caf" & R & "!"           # Latin-1
    check toValidUtf8("\xC0\x80") == R & R                      # overlong
    check toValidUtf8("\xED\xA0\x80") == R & R & R              # a surrogate
    check toValidUtf8("\xF4\x90\x80\x80") == R & R & R & R      # past U+10FFFF
    check toValidUtf8("ab\xE6\xBC") == "ab" & R & R             # cut short
    check toValidUtf8("\x80é") == R & "é"

suite "line index and range reads":
  test "lines across index marks":
    let f = base / "n.txt"
    writeFile(f, numbered(2500) & "\n")
    let info = bigOpenAt(f)
    check info.lines == 2501       # the empty line after the last break
    check info.size == getFileSize(f) and not info.bom
    check bigLinesAt(f, 1, 3).texts == @["line 1", "line 2", "line 3"]
    check bigLinesAt(f, 999, 3).texts == @["line 999", "line 1000", "line 1001"]
    check bigLinesAt(f, 2001, 1).texts == @["line 2001"]
    let tail = bigLinesAt(f, 2499, 10)
    check tail.first == 2499 and tail.texts == @["line 2499", "line 2500", ""]
    check bigLinesAt(f, 9999, 5).first == 2501       # clamped to the file
    check bigLinesAt(f, 0, 1).texts == @["line 1"]
    check bigLinesAt(f, 5, 0).lines.len == 0

  test "CRLF, a BOM, no break at the end, empty files":
    let f = base / "crlf.txt"
    writeFile(f, "\xEF\xBB\xBF" & numbered(1200, crlf = true))
    let info = bigOpenAt(f)
    check info.lines == 1200 and info.bom
    check bigLinesAt(f, 1, 1).texts == @["line 1"]
    check bigLinesAt(f, 1001, 2).lines[0].bytes == "line 1001".len
    check bigLinesAt(f, 1200, 1).texts == @["line 1200"]
    writeFile(base / "empty.txt", "")
    check bigOpenAt(base / "empty.txt").lines == 1
    check bigLinesAt(base / "empty.txt", 1, 5).texts == @[""]
    writeFile(base / "cr.txt", "a\rb\n")   # a lone CR is not a break
    check bigLinesAt(base / "cr.txt", 1, 5).texts == @["a\rb", ""]

  test "long lines are cut on a rune boundary":
    let f = base / "long.txt"
    let long = repeat("é", MaxLineBytes)          # 2 bytes each
    writeFile(f, "short\n" & long & "\r\nafter")
    let b = bigLinesAt(f, 1, 3)
    check b.texts[0] == "short" and not b.lines[0].cut
    check b.lines[1].cut and b.lines[1].bytes == long.len
    check b.lines[1].text.len <= MaxLineBytes and b.lines[1].text == repeat("é", MaxLineBytes div 2)
    check b.texts[2] == "after"

  test "invalid UTF-8 shows as U+FFFD; binary files are refused":
    writeFile(base / "latin1.txt", "caf\xE9\nok")
    check bigLinesAt(base / "latin1.txt", 1, 2).texts == @["caf\xEF\xBF\xBD", "ok"]
    writeFile(base / "bin.dat", "abc\0def\n")
    expect BinaryFileError: discard bigOpenAt(base / "bin.dat")
    expect IOError: discard bigOpenAt(base / "missing.txt")
    expect IOError: discard bigOpenAt(base)

  test "one answer stops at MaxReadBytes":
    let f = base / "wide.txt"
    var data = ""
    for i in 1 .. 400: data.add repeat('x', 9_000) & "\n"
    writeFile(f, data)
    let b = bigLinesAt(f, 1, 400)
    check b.lines.len > 1 and b.lines.len < 400
    check b.lines.len * 9_000 >= MaxReadBytes

  test "a growing file is scanned on; a rewritten one again from the top":
    let f = base / "log.txt"
    writeFile(f, numbered(1500) & "\n")
    check bigOpenAt(f).lines == 1501
    let more = open(f, fmAppend)
    for i in 1501 .. 2600: more.write "line " & $i & "\n"
    more.close()
    touchLater(f)
    check bigOpenAt(f).lines == 2601
    check bigLinesAt(f, 2000, 2).texts == @["line 2000", "line 2001"]
    check bigLinesAt(f, 2600, 1).texts == @["line 2600"]
    # Rewritten (shorter, other text): the index starts over.
    writeFile(f, "x\n" & numbered(1200))
    touchLater(f)
    check bigOpenAt(f).lines == 1201
    check bigLinesAt(f, 1001, 1).texts == @["line 1000"]
    # Same size and the same last bytes, other lines: not an append.
    writeFile(f, "y" & numbered(1200).replace("line 5\n", "line 5\n\n"))
    touchLater(f)
    check bigOpenAt(f).lines == 1201
    check bigLinesAt(f, 6, 2).texts == @["", "line 6"]

suite "find":
  test "chunks follow lines and numbers across chunks":
    let f = base / "find.txt"
    writeFile(f, "\xEF\xBB\xBF" & numbered(3000))
    var at = 0'i64
    var line = 1
    var found: seq[int]
    var chunks = 0
    while at >= 0:
      let c = searchChunk(f, at, line, "line 2", false, false, 10_000, maxBytes = 1000)
      for m in c.matches:
        check m.col == 1
        found.add m.line
      at = c.nextByte
      line = c.nextLine
      inc chunks
    check chunks > 10
    var expected: seq[int]
    for n in 1 .. 3000:
      if ($n).startsWith("2"): expected.add n   # line n holds "line n"
    check found == expected

  test "bigFindAt: Aa, whole word, the end":
    let f = base / "words.txt"
    writeFile(f, "Foo foo\nfoobar\nx FOO\n")
    let all = bigFindAt(f, "foo", false, false, 0, 1)
    check all.nextByte == -1 and all.matches.len == 4
    check all.matches[3] == BigMatch(line: 3, col: 3, endCol: 6)
    check bigFindAt(f, "foo", true, false, 0, 1).matches.len == 2
    check bigFindAt(f, "foo", false, true, 0, 1).matches.len == 3
    check bigFindAt(f, "", false, false, 0, 1).nextByte == -1
    check bigFindAt(f, "foo", false, false, -1, 1).matches.len == 0

  test "find in files reads big files in chunks":
    let ws = base / "ws"
    createDir(ws)
    writeFile(ws / "small.txt", "needle\n")
    writeFile(ws / "big.log", "\xEF\xBB\xBF" & numbered(2000) & "\nneedle caf\xE9\n")
    writeFile(ws / "big.bin", "needle\0" & repeat('x', 5000))
    let r = searchFiles(ws, "needle", maxSize = 1000, chunkBytes = 512)
    check r.status == "done" and r.searched == 2 and r.skipped == 1
    check r.matchCount == 2
    for file in r.files:
      if file.path == "big.log":
        check file.matches[0].line == 2001 and file.matches[0].col == 1
        check file.matches[0].after == " caf\xEF\xBF\xBD"
    var calls = 0
    let cancelled = searchFiles(ws, "needle", maxSize = 1000, chunkBytes = 512,
                                cancelled = proc (): bool = inc calls; calls > 3)
    check cancelled.status == "cancelled"

removeDir(base)
