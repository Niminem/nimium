## nimium/gitignore.nim - which files git ignores, for the workspace walk.
##
## `listFilesIn` (files.nim) leaves out what git ignores, so quick open,
## find in files, `@` mentions, file links in replies and Tidy's names
## don't fill up with `node_modules`, `build/` and the like (decided
## 2026-12-04, docs/editor.md "Quick open and find in files"). The tree
## still shows everything. Nimium reads the ignore files itself, without
## git: no git needed, nothing started per listing.
##
## What is read: every `.gitignore` in the workspace (each one applies to
## its own folder and below), the repository's `info/exclude`, and, when
## the workspace is a folder inside a repository, the `.gitignore` files of
## the folders above it up to the repository's top. Not read: the user's
## global excludes file (`core.excludesFile`), and git's index, so a file
## that is tracked but matches a pattern is still left out (git would show
## it). A folder inside the workspace holding its own `.git` (a submodule,
## a cloned library) starts over with its own rules, as git does. If the
## workspace folder itself (or a folder above it) is ignored by the
## repository around it, that repository's rules are dropped: the user
## opened it, so it isn't empty (a dotfiles repo in the home folder whose
## `.gitignore` is `*` would otherwise hide every project under it).
##
## Patterns follow gitignore(5): `#` comments, `!` to re-include, a
## trailing `/` for folders only, a `/` at the start or in the middle
## anchors the pattern to its file's folder (otherwise it matches a name at
## any depth), `*`, `?`, `[...]` (`[!...]`, ranges), `\` escapes, `**/`,
## `/**/` and a trailing `/**`. The last matching pattern wins, a deeper
## `.gitignore` over a higher one, `info/exclude` below them all. A file in
## an ignored folder can't be re-included: the walk never enters the
## folder. Matching ignores case on Windows and macOS (git's
## `core.ignorecase` there), ASCII letters only, and works on bytes (`?`
## is one byte; POSIX classes like `[[:alpha:]]` aren't supported).
##
## Paths here are "keys": `/`-separated and relative to the repository's
## top (the workspace's root when there is none), so a rule's folder is a
## prefix of the keys it applies to.

import std/[os, strutils]

const
  MaxIgnoreFileSize* = 1024 * 1024
    ## A bigger `.gitignore` (or `info/exclude`) is not read.
  IgnoreCase = defined(windows) or defined(macosx)

type
  Rule = object
    segs: seq[string]        ## the pattern split at `/`
    negated, dirOnly, anchored: bool

  IgnoreFile* = ref object
    dir: string              ## the key of its folder, "" for the top
    rules: seq[Rule]

  Ignores* = seq[IgnoreFile]
    ## The files that apply to a folder, outermost first.

proc fold(s: string): string {.inline.} =
  when IgnoreCase: s.toLowerAscii else: s

# --- matching ----------------------------------------------------------------------

proc matchClass(p: string; i: int; c: char): tuple[ok: bool, next: int] =
  ## `p[i]` is `[`. `next` is the index after the closing `]`, or -1 when
  ## there is none (the `[` is then a plain character).
  var j = i + 1
  var neg = false
  if j < p.len and p[j] in {'!', '^'}:
    neg = true
    inc j
  var first = true
  var matched = false
  while j < p.len:
    if p[j] == ']' and not first:
      return (matched xor neg, j + 1)
    first = false
    var lo = p[j]
    if lo == '\\' and j + 1 < p.len:
      inc j
      lo = p[j]
    inc j
    if j + 1 < p.len and p[j] == '-' and p[j + 1] != ']':
      var hi = p[j + 1]
      j += 2
      if hi == '\\' and j < p.len:
        hi = p[j]
        inc j
      if c >= lo and c <= hi: matched = true
    elif c == lo:
      matched = true
  (false, -1)

proc wildMatch(p, s: string): bool =
  ## One path segment `s` against one pattern segment `p` (no `/` in
  ## either). `**` inside a segment is `*`.
  var pi, si = 0
  var starP = -1
  var starS = 0
  while si < s.len:
    if pi < p.len:
      case p[pi]
      of '*':
        while pi < p.len and p[pi] == '*': inc pi
        starP = pi
        starS = si
        continue
      of '?':
        inc pi
        inc si
        continue
      of '[':
        let (ok, next) = matchClass(p, pi, s[si])
        if next > 0:
          if ok:
            pi = next
            inc si
            continue
        elif s[si] == '[':
          inc pi
          inc si
          continue
      of '\\':
        if pi + 1 < p.len and p[pi + 1] == s[si]:
          pi += 2
          inc si
          continue
      else:
        if p[pi] == s[si]:
          inc pi
          inc si
          continue
    if starP < 0: return false
    inc starS
    si = starS
    pi = starP
  while pi < p.len and p[pi] == '*': inc pi
  pi == p.len

proc matchSegs(p: seq[string]; pi: int; s: seq[string]; si: int): bool =
  ## A whole path against an anchored pattern, segment by segment: `**`
  ## matches any number of segments, at the end one or more ("everything
  ## inside", not the folder itself).
  if pi == p.len: return si == s.len
  if p[pi] == "**":
    if pi == p.high: return si < s.len
    for k in si .. s.len:
      if matchSegs(p, pi + 1, s, k): return true
    return false
  si < s.len and wildMatch(p[pi], s[si]) and matchSegs(p, pi + 1, s, si + 1)

proc isIgnored*(ign: Ignores; key: string; isDir: bool): bool =
  ## Whether the file or folder at `key` is ignored.
  let key = fold(key)
  let name = key[key.rfind('/') + 1 .. ^1]
  for fi in countdown(ign.high, 0):
    let f = ign[fi]
    var sub = key
    if f.dir.len > 0:
      if not (key.len > f.dir.len and key.startsWith(f.dir) and key[f.dir.len] == '/'):
        continue
      sub = key[f.dir.len + 1 .. ^1]
    var parts: seq[string]
    for ri in countdown(f.rules.high, 0):
      let r = f.rules[ri]
      if r.dirOnly and not isDir: continue
      let hit =
        if r.anchored:
          if parts.len == 0: parts = sub.split('/')
          matchSegs(r.segs, 0, parts, 0)
        else: wildMatch(r.segs[0], name)
      if hit: return not r.negated
  false

# --- reading ignore files ------------------------------------------------------------

proc parseIgnore*(text, dir: string): IgnoreFile =
  ## The rules of one ignore file whose folder is at key `dir`; nil when it
  ## has none.
  var rules: seq[Rule]
  for raw in text.splitLines:
    var line = raw
    if line.len == 0 or line[0] == '#': continue
    var e = line.len
    while e > 0 and line[e - 1] in {' ', '\t'} and not (e >= 2 and line[e - 2] == '\\'):
      dec e
    line.setLen e
    var r = Rule()
    if line.startsWith('!'):
      r.negated = true
      line = line[1 .. ^1]
    if line.endsWith('/'):
      r.dirOnly = true
      line.setLen line.len - 1
    if line.startsWith('/'):
      r.anchored = true
      line = line[1 .. ^1]
    elif '/' in line:
      r.anchored = true
    for seg in fold(line).split('/'):
      if seg.len > 0: r.segs.add seg
    if r.segs.len > 0: rules.add r
  if rules.len > 0: result = IgnoreFile(dir: fold(dir), rules: rules)

proc readIgnore(path: string): string =
  ## The file's text, "" when it's missing, too big or unreadable.
  try:
    if getFileSize(path) <= MaxIgnoreFileSize: result = readFile(path)
  except CatchableError: discard

proc withIgnoreFile*(ign: Ignores; path, dir: string): Ignores =
  ## `ign` plus the rules of the ignore file at `path` (absolute), whose
  ## folder is at key `dir`.
  result = ign
  let f = parseIgnore(readIgnore(path), dir)
  if f != nil: result.add f

proc gitDirOf(folder: string): string =
  ## The repository folder of a working tree at `folder`: `.git` itself, or
  ## where a `.git` file points (`gitdir: ...`), then its `commondir` (a
  ## linked worktree keeps `info/` there). "" if none.
  let dotGit = folder / ".git"
  if dirExists(dotGit): return dotGit
  let text = readIgnore(dotGit)
  for line in text.splitLines:
    if line.startsWith("gitdir:"):
      var g = line["gitdir:".len .. ^1].strip
      if not g.isAbsolute: g = folder / g
      let common = readIgnore(g / "commondir").strip
      if common.len > 0:
        return if common.isAbsolute: common else: g / common
      return g

proc isRepoTop*(folder: string): bool =
  ## Whether `folder` holds a `.git` folder or file.
  dirExists(folder / ".git") or fileExists(folder / ".git")

proc repoIgnores*(folder, dir: string): Ignores =
  ## A repository's own `info/exclude`, for the working tree at `folder`
  ## (key `dir`).
  let g = gitDirOf(folder)
  if g.len > 0: result = withIgnoreFile(@[], g / "info" / "exclude", dir)

proc workspaceIgnores*(top: string): tuple[ign: Ignores, lead: string] =
  ## What applies at the workspace's root `top` (absolute, resolved) before
  ## its own `.gitignore`, and `lead`, the root's key: "" unless the root is
  ## a folder inside a repository (see the module comment).
  if isRepoTop(top): return (repoIgnores(top, ""), "")
  var chain: seq[string]          # names from the repository's top down to `top`
  var p = top
  while true:
    let parent = p.parentDir
    if parent.len == 0 or parent == p: return
    chain.insert(p.extractFilename, 0)
    p = parent
    if isRepoTop(p): break
  var ign = repoIgnores(p, "")
  var key = ""
  for i, name in chain:
    ign = withIgnoreFile(ign, p / ".gitignore", key)
    p = p / name
    key = if key.len == 0: name else: key & "/" & name
    if isIgnored(ign, key, isDir = true): return
  (ign, key)
