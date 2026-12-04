## nimium/gitignore: gitignore(5) patterns, and `listFilesIn` leaving out
## what they ignore. No git, no network.
##
##   nim r tests/tgitignore.nim

import std/[os, unittest, algorithm]
import ../src/nimium/[gitignore, files]

proc ignored(patterns, key: string; isDir = false): bool =
  let f = parseIgnore(patterns, "")
  f != nil and isIgnored(@[f], key, isDir)

suite "patterns":
  test "comments, blanks and spaces":
    check parseIgnore("", "") == nil
    check parseIgnore("# just a comment\n\n   \n", "") == nil
    check ignored("\\#hash", "#hash")
    check ignored("trail   ", "trail")
    check ignored("trail\\ ", "trail ")
    check not ignored("trail\\ ", "trail")
    check ignored("crlf.log\r\n", "crlf.log")

  test "a name matches at any depth":
    check ignored("node_modules", "node_modules", isDir = true)
    check ignored("node_modules", "web/app/node_modules", isDir = true)
    check ignored("*.log", "a.log")
    check ignored("*.log", "deep/er/b.log")
    check not ignored("*.log", "a.log.txt")
    check not ignored("*.log", "logs")

  test "a slash at the start or in the middle anchors":
    check ignored("/build", "build", isDir = true)
    check not ignored("/build", "src/build", isDir = true)
    check ignored("doc/*.txt", "doc/a.txt")
    check not ignored("doc/*.txt", "doc/sub/a.txt")
    check not ignored("doc/*.txt", "x/doc/a.txt")

  test "a trailing slash is for folders only":
    check ignored("out/", "out", isDir = true)
    check ignored("out/", "src/out", isDir = true)
    check not ignored("out/", "out")
    check ignored("/out/", "out", isDir = true)

  test "wildcards and classes":
    check ignored("?.c", "a.c")
    check not ignored("?.c", "ab.c")
    check not ignored("a*", "a/b")                 # no `*` across a slash (anchored or not)
    check ignored("[abc].nim", "b.nim")
    check not ignored("[abc].nim", "d.nim")
    check ignored("[!abc].nim", "d.nim")
    check ignored("[^abc].nim", "d.nim")
    check ignored("file[0-9].txt", "file7.txt")
    check not ignored("file[0-9].txt", "filex.txt")
    check ignored("[]x].md", "].md")
    check ignored("a[.md", "a[.md")                # no closing bracket: plain
    check ignored("\\*star", "*star")
    check not ignored("\\*star", "xstar")
    check ignored("*.min.*", "app.min.js")

  test "double stars":
    check ignored("**/logs", "logs", isDir = true)
    check ignored("**/logs", "a/b/logs", isDir = true)
    check ignored("**/logs/debug.log", "x/logs/debug.log")
    check ignored("a/**/b", "a/b")
    check ignored("a/**/b", "a/x/y/b")
    check not ignored("a/**/b", "c/a/b")
    check ignored("abc/**", "abc/x")
    check ignored("abc/**", "abc/x/y")
    check not ignored("abc/**", "abc", isDir = true)  # inside, not the folder
    check ignored("foo**bar", "fooxbar")              # `**` in a segment is `*`

  test "the last match wins, ! re-includes":
    check not ignored("*.log\n!keep.log", "keep.log")
    check ignored("*.log\n!keep.log", "other.log")
    check ignored("!keep.log\n*.log", "keep.log")
    check ignored("\\!bang", "!bang")

  test "case":
    when defined(windows) or defined(macosx):
      check ignored("*.LOG", "a.log")
      check ignored("Build/", "build", isDir = true)
    else:
      check not ignored("*.LOG", "a.log")

  test "a deeper file wins, rules apply below their folder only":
    let top = parseIgnore("*.tmp", "")
    let sub = parseIgnore("!keep.tmp\n/local", "pkg")
    check isIgnored(@[top, sub], "pkg/x.tmp", false)
    check not isIgnored(@[top, sub], "pkg/keep.tmp", false)
    check isIgnored(@[top], "keep.tmp", false)
    check isIgnored(@[top, sub], "pkg/local", false)
    check not isIgnored(@[top, sub], "local", false)
    check not isIgnored(@[top, sub], "pkg2/local", false)
    check not isIgnored(@[top, sub], "pkgx", false)

let base = getTempDir() / "nimium-tgitignore-" & $getCurrentProcessId()

proc make(root: string; files: openArray[(string, string)]) =
  for (rel, text) in files:
    createDir(parentDir(root / rel))
    writeFile(root / rel, text)

proc sortedList(root: string): seq[string] =
  sorted(listFilesIn(root).paths)

removeDir(base)

suite "listFilesIn":
  test "a repository's .gitignore files and info/exclude":
    let ws = base / "repo"
    createDir(ws / ".git" / "info")
    make(ws, {
      ".git/info/exclude": "secret.txt\n",
      ".gitignore": "node_modules/\n/build\n*.log\n!keep.log\n",
      "main.nim": "", "secret.txt": "", "a.log": "", "keep.log": "",
      "node_modules/x/index.js": "", "build/out.c": "",
      "src/build/kept.nim": "",
      "src/.gitignore": "gen/\n!*.log\n",
      "src/gen/g.nim": "", "src/b.log": "", "src/c.nim": "",
      "web/node_modules/y.js": "", "web/app.js": ""})
    check sortedList(ws) == sorted(@[".gitignore", "main.nim", "keep.log",
      "src/.gitignore", "src/build/kept.nim", "src/b.log", "src/c.nim", "web/app.js"])

  test "a file in an ignored folder can't come back":
    let ws = base / "noback"
    createDir(ws / ".git")
    make(ws, {".gitignore": "dist/\n!dist/keep.js\n", "dist/keep.js": "", "a.nim": ""})
    check sortedList(ws) == @[".gitignore", "a.nim"]

  test "abc/** ignores what's inside, so a ! brings a file back":
    let ws = base / "inside"
    createDir(ws / ".git")
    make(ws, {".gitignore": "abc/**\n!abc/keep.txt\n", "abc/keep.txt": "", "abc/drop.txt": ""})
    check sortedList(ws) == @[".gitignore", "abc/keep.txt"]

  test "no repository: .gitignore files still apply":
    let ws = base / "plain"
    make(ws, {".gitignore": "*.o\n", "a.o": "", "a.c": ""})
    check sortedList(ws) == @[".gitignore", "a.c"]

  test "a workspace inside a repository follows the folders above":
    let repo = base / "outer"
    createDir(repo / ".git" / "info")
    make(repo, {
      ".git/info/exclude": "*.bak\n",
      ".gitignore": "*.tmp\n/proj/top-only.txt\nproj/vendor/\n",
      "proj/.gitignore": "*.o\n",
      "proj/a.nim": "", "proj/a.tmp": "", "proj/a.o": "", "proj/a.bak": "",
      "proj/top-only.txt": "", "proj/vendor/v.nim": "", "proj/sub/top-only.txt": ""})
    check sortedList(repo / "proj") == @[".gitignore", "a.nim", "sub/top-only.txt"]

  test "a workspace the repository around it ignores keeps its files":
    let home = base / "home"
    createDir(home / ".git")
    make(home, {".gitignore": "*\n!.gitignore\n", "proj/a.nim": "", "proj/b.nim": ""})
    check sortedList(home / "proj") == @["a.nim", "b.nim"]

  test "a nested repository starts over":
    let ws = base / "nested"
    createDir(ws / ".git")
    createDir(ws / "lib" / ".git" / "info")
    make(ws, {
      ".gitignore": "*.txt\n",
      "lib/.git/info/exclude": "*.dat\n",
      "lib/notes.txt": "", "lib/x.dat": "", "lib/lib.nim": "", "top.txt": ""})
    check sortedList(ws) == @[".gitignore", "lib/lib.nim", "lib/notes.txt"]

  test "a worktree's .git file points to its exclude":
    let main = base / "wt-main"
    createDir(main / ".git" / "info")
    createDir(main / ".git" / "worktrees" / "wt")
    writeFile(main / ".git" / "info" / "exclude", "*.dat\n")
    writeFile(main / ".git" / "worktrees" / "wt" / "commondir", "../..\n")
    let wt = base / "wt"
    make(wt, {".git": "gitdir: " & main / ".git" / "worktrees" / "wt" & "\n",
              "x.dat": "", "x.nim": ""})
    check "x.dat" notin listFilesIn(wt).paths
    check "x.nim" in listFilesIn(wt).paths

removeDir(base)
