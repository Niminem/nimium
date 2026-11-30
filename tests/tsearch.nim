## Find in files (nimium/search). No network, no Neel.
##
##   nim r tests/tsearch.nim

import std/[os, strutils, unicode, unittest]
import ../src/nimium/search

let ws = getTempDir() / "nimium-tsearch-" & $getCurrentProcessId()

proc put(rel, data: string) =
  createDir((ws / rel).parentDir)
  writeFile(ws / rel, data)

proc find(query: string; matchCase = false; wholeWord = false; maxMatches = MaxSearchMatches;
          maxSize = 10 * 1024 * 1024): SearchResult =
  searchFiles(ws, query, matchCase, wholeWord, maxMatches, maxSize = maxSize)

proc paths(r: SearchResult): seq[string] =
  for f in r.files: result.add f.path

removeDir(ws)
put("a.nim", "proc fooBar() =\n  echo \"Foo\"\n  foo_bar(1)\n")
put("src/b.nim", "let foo = 1  # foo\n")
put("src/deep/c.txt", "nothing here\n")
put("nimcache/x.nim", "foo\n")
put(".git/y.nim", "foo\n")

suite "searchText":
  test "case insensitive by default, byte columns, excerpt":
    let m = searchText("ab FOO cd\nfoo", "foo", false, false, 10)
    check m.len == 2
    check (m[0].line, m[0].col, m[0].endCol) == (1, 4, 7)
    check (m[0].before, m[0].text, m[0].after) == ("ab ", "FOO", " cd")
    check (m[1].line, m[1].col, m[1].endCol) == (2, 1, 4)

  test "match case":
    let m = searchText("Foo foo FOO", "foo", true, false, 10)
    check m.len == 1
    check m[0].col == 5

  test "whole word":
    check searchText("foo foobar barfoo foo_x foo1 (foo)", "foo", false, true, 10).len == 2
    # Non-ASCII letters are word characters, as in Nim identifiers.
    check searchText("éfoo fooé foo", "foo", false, true, 10).len == 1
    # Edges where the query has no word character are not checked.
    let m = searchText("x(foo) a.foo", ".foo", false, true, 10)
    check m.len == 1
    check m[0].col == 9

  test "non-ASCII: columns count bytes, lowering on runes":
    let m = searchText("é = \"ÉTÉ\"", "été", false, false, 10)
    check m.len == 1
    check (m[0].col, m[0].endCol) == (7, 12)     # é and É are two bytes each
    check m[0].text == "ÉTÉ"
    # Ⱥ (2 bytes) lowers to ⱥ (3 bytes): columns still point into the line.
    let w = searchText("ȺȺ key", "key", false, false, 10)
    check (w[0].col, w[0].endCol) == (6, 9)
    check w[0].before == "ȺȺ "
    let u = searchText("x ȺB", "ⱥb", false, false, 10)
    check u.len == 1
    check (u[0].col, u[0].text) == (3, "ȺB")

  test "an ASCII query lowers the text as ASCII: same matches and columns":
    let m = searchText("É = \"Été FOO\" ẞ foo", "foo", false, false, 10)
    check m.len == 2
    check (m[0].col, m[0].endCol) == (13, 16)    # É, É and é are two bytes each
    check m[0].text == "FOO" and m[1].text == "foo"

  test "line endings: \\n, \\r\\n and a lone \\r":
    let m = searchText("a\r\nfoo\r\nb\rfoo\nfoo", "foo", false, false, 10)
    check m.len == 3
    check m[0].line == 2
    check m[0].after == ""                        # no \r in the excerpt
    check m[1].line == 4
    check m[2].line == 5

  test "matches on a line don't overlap; limit":
    check searchText("aaaa", "aa", false, false, 10).len == 2
    check searchText("foo foo foo", "foo", false, false, 2).len == 2
    check searchText("foo", "", false, false, 10).len == 0

  test "long lines are cut on whole runes, leading whitespace dropped":
    let line = "    " & "é".repeat(100) & "needle" & "ß".repeat(200)
    let m = searchText(line, "needle", false, false, 10)
    check m.len == 1
    check m[0].col == 4 + 200 + 1
    check m[0].before.startsWith("…")
    check m[0].after.endsWith("…")
    check m[0].before.len < 100 and m[0].after.len < 260
    check validateUtf8(m[0].before) < 0 and validateUtf8(m[0].after) < 0
    let short = searchText("\t\t  x = needle", "needle", false, false, 10)
    check short[0].before == "x = "

suite "searchFiles":
  test "walks like quick open: no dot-folders, no nimcache, root files first":
    let r = find("foo")
    check r.status == "done"
    check r.paths == @["a.nim", "src/b.nim"]
    check r.files[0].matches.len == 3              # fooBar, Foo, foo_bar
    check r.files[1].matches.len == 2
    check r.matchCount == 5
    check r.searched == 3
    check r.skipped == 0
    check not r.truncated and not r.listTruncated

  test "options":
    check find("Foo", matchCase = true).matchCount == 1
    let w = find("foo", wholeWord = true)       # "Foo" in a.nim, both in b.nim
    check w.matchCount == 3
    check w.files[0].matches[0].line == 2

  test "the cap stops the search and says so":
    let r = find("foo", maxMatches = 4)
    check r.matchCount == 4
    check r.truncated
    check r.files.len == 2 and r.files[1].matches.len == 1
    let exact = find("foo", maxMatches = 3)
    check exact.matchCount == 3
    check exact.truncated                          # src/b.nim was not searched

  test "skips binary and non-UTF-8 files; searches big ones in chunks; strips the BOM":
    put("bin.dat", "foo\0bar")
    put("latin1.txt", "foo \xE9t\xE9")
    put("big.txt", "foo " & "x".repeat(200))
    put("bom.nim", "\xEF\xBB\xBFfoo")
    let r = find("foo", maxSize = 100)
    check r.skipped == 2
    check "bin.dat" notin r.paths and "latin1.txt" notin r.paths and "big.txt" in r.paths
    check r.files[r.paths.find("bom.nim")].matches[0].col == 1
    for f in ["bin.dat", "latin1.txt", "big.txt", "bom.nim"]: removeFile(ws / f)

  test "bad queries":
    check find("").status == "error"
    check find("a\nb").status == "error"
    check searchFiles(ws / "missing", "foo").status == "error"

  test "cancelled: asked before each file":
    var asked = 0
    let r = searchFiles(ws, "foo", cancelled = proc (): bool =
      inc asked
      asked > 1)
    check r.status == "cancelled"
    check r.files.len == 0 and r.matchCount == 0

  test "searchIn: a lower number than one already started is cancelled":
    # Neel's workers may start the page's calls in either order.
    check searchIn(ws, "foo", seq = 5).matchCount == 5
    check searchIn(ws, "foo", seq = 3).status == "cancelled"
    check searchIn(ws, "foo", seq = 5).status == "done"      # the same number runs
    check searchIn(ws, "foo", seq = 6).status == "done"
    stopSearches()
    check searchIn(ws, "foo", seq = 7).status == "cancelled"

removeDir(ws)
