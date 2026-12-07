## Tests for nimium/outside: the paths a chat names, and the list of files
## outside the workspace the page may open.

import std/[os, json, strutils, sequtils, unittest]
import ../src/nimium/[files, outside]

when defined(windows):
  const
    Home = r"C:\Users\someone"
    A = r"C:\Users\someone\.claude\plans\plan.md"
    B = r"C:\Temp\notes\a b.md"
else:
  const
    Home = "/home/someone"
    A = "/home/someone/.claude/plans/plan.md"
    B = "/tmp/notes/a b.md"

proc slashed(p: string): string = p.replace('\\', '/')

suite "canonical":
  test "absolute paths, ~ and relative ones":
    check canonical(A, Home) == A
    check canonical(slashed(A), Home) == A
    check canonical("~/.claude/plans/plan.md", Home) == A
    check canonical("~/.claude/x/../plans/./plan.md", Home) == A
    check canonical("notes/a.md", Home) == ""
    check canonical("", Home) == ""
    when defined(windows):
      check canonical("~\\.claude\\plans\\plan.md", Home) == A
      check canonical("/tmp/a.md", Home) == ""   # depends on the current drive
    else:
      # A backslash is part of a file name here: a relative path, not `~`.
      check canonical("~\\.claude\\plans\\plan.md", Home) == ""

suite "pathsIn":
  test "Markdown links, with and without angle brackets, escapes, %20":
    let text = "See [the plan](" & A & ") and [notes](<" & B & ">), " &
      "or [again](" & slashed(B).replace(" ", "%20") & ")."
    let ps = pathsIn(text, Home)
    check A in ps
    check B in ps
    check ps.count(B) == 1   # no repeats

  test "Markdown's backslash escapes are undone too":
    check A in pathsIn("[p](" & slashed(A).replace(".claude", "\\.claude") & ")", Home)

  test "code spans, bare words, line suffixes, punctuation, ~":
    let ps = pathsIn("Wrote `" & A & ":12` and " & slashed(A) & ":3:4, see ~/.claude/plans/plan.md.", Home)
    check ps == @[A]
    check pathsIn("**" & A & "**", Home) == @[A]
    check pathsIn("(" & A & "#L12)", Home) == @[A]
    check pathsIn("at " & A & ":12-30;", Home) == @[A]
    check B in pathsIn("a code span with spaces: `" & B & "`", Home)

  test "raw HTML links":
    check pathsIn("<a href=\"" & A & "\">plan</a>", Home) == @[A]

  test "relative paths and words that aren't paths name nothing":
    check pathsIn("Edited src/app.js:12 and [x](notes.md), see http://x.y/z, 3/4 done.", Home).len == 0
    check pathsIn("", Home).len == 0

  test "a code span across lines (a code block) is only read word by word":
    let ps = pathsIn("```\nfor f in " & B & "\n```", Home)
    check B notin ps    # the space splits it
    when defined(windows):
      check r"C:\Temp\notes\a" in ps

suite "namedPaths and the allowed list":
  test "tool calls and reply text of assistant events":
    let ev = %*{"type": "assistant", "message": {"content": [
      {"type": "tool_use", "id": "t1", "name": "Write", "input": {"file_path": A, "content": "x"}},
      {"type": "tool_use", "id": "t2", "name": "NotebookEdit", "input": {"notebook_path": B}},
      {"type": "tool_use", "id": "t3", "name": "Bash", "input": {"command": "cat " & A}},
      {"type": "text", "text": "Done: `" & A & "`"}]}}
    check namedPaths(ev) == @[A, B, A]
    check namedPaths(%*{"type": "user", "message": {"content": [
      {"type": "tool_result", "tool_use_id": "t1", "content": A}]}}).len == 0
    check namedPaths(%*"text").len == 0

  test "noted paths become allowed, in any spelling":
    let dir = getTempDir() / "toutside-" & $getCurrentProcessId()
    let file = dir / "named.md"
    let other = dir / "unnamed.md"
    createDir(dir)
    defer: removeDir(dir)
    writeFile(file, "hi")
    writeFile(other, "hi")
    check not isAllowedOutside(file)
    notePaths("""{"type":"assistant","message":{"content":[{"type":"text","text":"See """ &
              escapeJson(slashed(file)).strip(chars = {'"'}) & """ for it."}]}}""")
    check isAllowedOutside(file)
    check isAllowedOutside(slashed(file))
    when defined(windows) or defined(macosx):
      check isAllowedOutside(file.toUpperAscii)
    check not isAllowedOutside(other)
    # Stream deltas and broken lines are skipped.
    notePaths("""{"type":"stream_event","event":{"delta":{"text":"""" & escapeJson(other) & """"}}}""")
    notePaths("""{"type":"assistant", broken""")
    check not isAllowedOutside(other)

  test "namedFile: outside, inside, missing, refused":
    let made = getTempDir() / "toutside-nf-" & $getCurrentProcessId()
    createDir(made / "ws" / "src")
    defer: removeDir(made)
    let dir = expandFilename(made)   # links resolved, as namedFile gives them (macOS: /var -> /private/var)
    let ws = dir / "ws"
    writeFile(ws / "src" / "a.nim", "")
    writeFile(dir / "notes.md", "hi")
    allowOutside(dir / "notes.md")
    let f = namedFile(slashed(dir / "notes.md"), ws, home = ws)
    check f.path == dir / "notes.md"
    check not f.inside and f.exists and not f.isDir
    check f.display == f.path
    let inside = namedFile(ws / "src" / "a.nim", ws)
    check inside.inside and inside.rel == "src/a.nim" and inside.exists
    allowOutside(dir / "gone.md")
    check not namedFile(dir / "gone.md", ws).exists
    expect PathError:
      discard namedFile(dir / "never-named.md", ws)
    expect PathError:
      discard namedFile("relative.md", ws)
    # Under the home folder the tab's name starts with ~.
    let h = namedFile(dir / "notes.md", ws, home = dir)
    check h.display == "~/notes.md"

  test "one file named through a link and its target is one path":
    # macOS's /tmp is a link to /private/tmp (macOS pass, 2026-12-07).
    # Windows' links aren't resolved (outside.nim's header).
    when defined(windows):
      skip()
    else:
      let made = getTempDir() / "toutside-ln-" & $getCurrentProcessId()
      createDir(made / "real")
      defer: removeDir(made)
      let dir = expandFilename(made)
      createSymlink(dir / "real", dir / "link")
      writeFile(dir / "real" / "x.md", "hi")
      check resolved(dir / "link" / "x.md") == dir / "real" / "x.md"
      check resolved(dir / "link" / "new" / "y.md") == dir / "real" / "new" / "y.md"   # not there yet
      check resolved(dir / "real" / "x.md") == dir / "real" / "x.md"
      allowOutside(dir / "link" / "x.md")
      check isAllowedOutside(dir / "real" / "x.md")
      let ws = dir / "ws"
      check namedFile(dir / "real" / "x.md", ws).path == namedFile(dir / "link" / "x.md", ws).path
      check namedFile(dir / "link" / "x.md", ws).path == dir / "real" / "x.md"
      # A workspace reached through a link is still the workspace.
      createDir(dir / "real" / "ws")
      writeFile(dir / "real" / "ws" / "a.nim", "")
      let inside = namedFile(dir / "link" / "ws" / "a.nim", dir / "real" / "ws")
      check inside.inside and inside.rel == "a.nim"

  test "openable: what a path in a reply's text may link to":
    let dir = getTempDir() / "toutside-op-" & $getCurrentProcessId()
    let ws = dir / "ws"
    createDir(ws / "src")
    createDir(dir / "folder")
    defer: removeDir(dir)
    writeFile(ws / "src" / "a.nim", "")
    writeFile(dir / "named.md", "hi")
    writeFile(dir / "unnamed.md", "hi")
    allowOutside(dir / "named.md")
    allowOutside(dir / "folder")
    # In the workspace: relative or absolute, files and folders that exist.
    check openable("src/a.nim", ws)
    check openable("src\\a.nim", ws)
    check openable("src", ws)
    check openable(ws / "src" / "a.nim", ws)
    check not openable("src/b.nim", ws)
    check not openable("../named.md", ws)       # relative paths stay inside
    check not openable("", ws)
    check not openable("std/os", ws)
    # Outside: existing files a chat named; never folders.
    check openable(dir / "named.md", ws)
    check openable(slashed(dir / "named.md"), ws)
    check not openable(dir / "unnamed.md", ws)
    check not openable(dir / "folder", ws)
    allowOutside(dir / "gone.md")
    check not openable(dir / "gone.md", ws)
    # `~` against the given home folder.
    check openable("~/named.md", ws, home = dir)
    check openable("~/ws/src/a.nim", ws, home = dir)
    check not openable("~/unnamed.md", ws, home = dir)
    when defined(windows):
      check not openable("/tmp/a.md", ws)       # depends on the current drive
      check not openable("con", ws)
