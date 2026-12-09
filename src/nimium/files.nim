## files.nim - workspace file access for the editor.
##
## Every path the page sends is relative to the workspace root and goes
## through `resolveInside`, which refuses anything that is absolute, names a
## Windows device or stream, or resolves (after `..` and symlinks / junctions)
## outside the root. The procs here take the root as a parameter and touch no
## globals, so they are safe on Neel's worker threads and testable without
## Neel; `src/nimium.nim` wraps them as `{.expose.}` procs.
##
## `listFilesIn` walks the whole workspace for quick open and find in files
## (`search.nim`), only when the page asks (no index kept, no watcher). It
## skips dot-folders, `nimcache` and what git ignores (`.gitignore` files
## read by `gitignore.nim`, no git needed), and stops at `MaxListedFiles`.
## The tree (`listDirIn`) still lists ignored files.
##
## There is no watcher for the tree either: the page asks every 2 s for the
## modified times of the folders it shows and the files it has open
## (`stampsIn`, cheap: one stat each) and re-lists or reloads what changed.
##
## `readImageIn` reads an image (by extension only: png, jpg, gif, webp,
## avif, bmp, ico, svg) for the Markdown preview and the editor's image
## tabs (imageview.js keeps the same list, minus svg); nothing else is ever
## served over plain HTTP.
##
## Files too big to read whole (the viewer, bigfile.nim; find in files) are
## told from text by their first bytes (`looksBinary`), and what is read of
## them is made valid UTF-8 (`toValidUtf8`) before it goes to the page.
##
## `statAt`, `readTextAt` and `writeTextAt` do the same for an absolute path
## with no workspace check. They are only for files outside the workspace
## that the caller has vetted (nimsuggest's answers, see `suggest.nim`).
##
## Copies from the OS (files dragged in from Explorer / Finder, see the
## section at the end) arrive in chunks: `beginUploadIn` settles the name
## (a clash is refused, replaced, or given the next free `foo (2).nim`
## name), `appendUpload` adds a chunk at an exact offset to a dot-named temp
## file next to the target (`.foo.nim.<tag>.nimium-part`, never listed), and
## `finishUpload` renames it into place, so an interrupted copy never leaves
## a half file under the real name. `prepareFolderIn` does the same for a
## dropped folder, which merges into an existing one. Nothing is copied into
## the top-level `.git` or `.nimium`. Copies inside the workspace (the tree's
## Duplicate, copy and paste) use the same temp names and clash modes but run
## whole on the server (`copyEntryIn`, see "copies inside the workspace").
##
## Saves of big files use the same chunks (`beginSaveAt`, `finishSave`; see
## "chunked saves" at the end): the temp file takes the place of the file,
## keeping its permissions, or is written into it where that can't be done.
##
## `trashIn` deletes (the tree, chats through history.nim, a file Claude
## created through review.nim) to the Recycle Bin (Windows, the Shell), the
## Trash (macOS, `trashItemAtURL`) or, on Linux, the freedesktop.org trash
## (Trash spec 1.0), written here in Nim, with no `gio`: an entry on the
## same device as the home trash (`$XDG_DATA_HOME/Trash`, else
## `~/.local/share/Trash`, made when missing) goes there with an absolute
## `Path=`; one on another mount (a USB drive, a tmpfs `/tmp`) goes to the
## trash at the top of that mount, with `Path=` relative to it:
## `$top/.Trash/$uid` when an administrator made `$top/.Trash` (a real
## folder with the sticky bit), else `$top/.Trash-$uid` (mode 700, made
## when missing, never used when it isn't our own folder). Each move first
## creates `info/<name>.trashinfo` with O_EXCL, which reserves the name
## (`notes.txt`, then `notes.2.txt`, ...), then renames the entry to
## `files/<name>` without replacing; if the rename fails the info file
## goes. GNOME's Files and KDE's Dolphin list and restore what lands
## there. No copies across devices (the spec allows one into the home
## trash) and no `directorysizes` cache (optional; file managers measure a
## trashed folder without it). When no trash can take an entry, `trashIn`
## raises, as Windows and macOS do when theirs fails: it never deletes for
## good. A link goes to the trash itself, on Linux as a link; on Windows
## and macOS it's removed, since their trash calls could act on its target.

import std/[os, strutils, algorithm, times, unicode]
import gitignore

when defined(windows):
  import std/winlean
else:
  import std/posix

const
  MaxTextFileSize* = 50 * 1024 * 1024
    ## Larger files are refused by `readTextIn` (`TooLargeError`); the
    ## editor then shows them in its viewer (bigfile.nim). editor.js's
    ## `MAX_TEXT_SIZE` is the same limit.
  HiddenNames* = [".git", ".nimium"]
    ## Never listed by `listDirIn`.
  MaxImageSize* = 32 * 1024 * 1024
    ## Larger images are refused by `readImageIn`.
  MaxListedFiles* = 20_000
    ## `listFilesIn` stops here, and says so.
  SkippedFolders* = ["nimcache"]
    ## Never walked by `listFilesIn`, besides every folder whose name starts
    ## with a dot (`.git`, `.nimium`, ...).
  PartSuffix* = ".nimium-part"
    ## Temp files of copies in progress (`beginUploadIn`); never listed.
  SniffBytes* = 64 * 1024
    ## `looksBinary` reads this much of a file.
  Bom = "\xEF\xBB\xBF"

type
  PathError* = object of CatchableError
    ## The path is malformed or leaves the workspace.
  TooLargeError* = object of CatchableError
  BinaryFileError* = object of CatchableError
    ## Contains NUL bytes or is not valid UTF-8.

  DirEntry* = object
    name*: string
    path*: string     ## relative to the root, `/`-separated
    isDir*: bool

  FileStat* = object
    exists*, isDir*: bool
    size*: int64
    mtime*: float     ## seconds since the epoch

  DirListing* = object
    mtime*: float     ## the folder's (see `stampIn`), -1 if unknown
    entries*: seq[DirEntry]

  TextFile* = object
    text*: string     ## without the UTF-8 BOM, if there was one
    bom*: bool
    size*: int64
    mtime*: float

  FileList* = object
    paths*: seq[string]   ## relative to the root, `/`-separated
    truncated*: bool      ## the walk stopped at the cap: there are more files

# --- path safety -------------------------------------------------------------------

proc samePathText(a, b: string): bool =
  when defined(windows) or defined(macosx): cmpIgnoreCase(a, b) == 0
  else: a == b

proc isInside*(path, root: string): bool =
  ## `path` is `root` or below it. Both must be absolute and normalized.
  let r = if root.len > 1 and root[^1] in {DirSep, AltSep}: root[0 ..< ^1] else: root
  if path.len == r.len: return samePathText(path, r)
  path.len > r.len and path[r.len] in {DirSep, AltSep} and
    samePathText(path[0 ..< r.len], r)

when defined(windows):
  proc getFinalPathNameByHandleW(h: Handle; buf: WideCString; len, flags: int32): int32
    {.stdcall, dynlib: "kernel32", importc: "GetFinalPathNameByHandleW".}

proc realPath*(path: string): string =
  ## `path` with every symlink / junction resolved; it must exist.
  when defined(windows):
    let h = createFileW(newWideCString(path), 0,
                        FILE_SHARE_READ or FILE_SHARE_WRITE or FILE_SHARE_DELETE,
                        nil, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, 0)
    if h == INVALID_HANDLE_VALUE: raiseOSError(osLastError(), path)
    defer: discard closeHandle(h)
    var buf = newSeq[Utf16Char](1024)
    var n = getFinalPathNameByHandleW(h, cast[WideCString](addr buf[0]), buf.len.int32, 0)
    if n >= buf.len:
      buf.setLen(n + 1)
      n = getFinalPathNameByHandleW(h, cast[WideCString](addr buf[0]), buf.len.int32, 0)
    if n <= 0 or n >= buf.len: raiseOSError(osLastError(), path)
    result = $cast[WideCString](addr buf[0])
    if result.startsWith(r"\\?\UNC\"): result = r"\\" & result[8 .. ^1]
    elif result.startsWith(r"\\?\"): result = result[4 .. ^1]
  else:
    # realpath(path, nil) underneath; std/posix has no PATH_MAX for a buffer.
    result = expandFilename(path)

when defined(windows):
  const DeviceNames = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"]

proc checkRelative(rel: string) =
  if '\0' in rel: raise newException(PathError, "path contains a NUL byte")
  if rel.len > 0 and (rel[0] in {'/', '\\'} or isAbsolute(rel)):
    raise newException(PathError, "path must be relative to the workspace: " & rel)
  when defined(windows):
    # `C:foo` is drive-relative, `a.txt:s` an alternate data stream.
    if ':' in rel: raise newException(PathError, "path may not contain ':': " & rel)
    for part in rel.split({'/', '\\'}):
      # Bare names only: Windows 11 treats `nul.txt` as an ordinary file (and
      # where older versions map it to the device, it cannot be resolved by
      # `realPath`, so it is refused there).
      if part.toUpperAscii in DeviceNames:
        raise newException(PathError, "path names a device: " & rel)
      # Windows drops trailing dots and spaces, so `.. ` would mean `..`.
      if part notin [".", ".."] and part.len > 0 and part[^1] in {'.', ' '}:
        raise newException(PathError, "path part ends in a dot or space: " & rel)

proc resolveInside*(root, rel: string): string =
  ## The absolute, symlink-free path of `rel` (relative to `root`, `/` or `\`
  ## separated; "" or "." is the root itself). It need not exist: the deepest
  ## existing ancestor is resolved and the rest appended. Raises `PathError`
  ## when `rel` is malformed or the result is not inside the resolved `root`.
  checkRelative(rel)
  let absRoot = normalizedPath(absolutePath(root))
  let joined = normalizedPath(absRoot / rel.replace('\\', '/'))
  if not joined.isInside(absRoot):
    raise newException(PathError, "path is outside the workspace: " & rel)
  let realRoot = try: realPath(absRoot)
                 except OSError: raise newException(PathError, "workspace is not accessible")
  var existing = joined
  var tail: seq[string]
  while not (fileExists(existing) or dirExists(existing) or symlinkExists(existing)):
    if existing.isInside(absRoot) and existing.len <= absRoot.len:
      raise newException(PathError, "workspace is not accessible")
    tail.add existing.extractFilename
    existing = existing.parentDir
  let real = try: realPath(existing)
             except OSError:  # e.g. a dangling symlink
               raise newException(PathError, "cannot resolve path: " & rel)
  result = real
  for i in countdown(tail.high, 0): result = result / tail[i]
  if not result.isInside(realRoot):
    raise newException(PathError, "path is outside the workspace: " & rel)

proc mib(size: int64): string =
  ## "10 MiB", "10.6 MiB", "0.4 MiB".
  let s = formatFloat(size.float / (1024 * 1024), ffDecimal, 1)
  (if s.endsWith(".0"): s[0 ..< ^2] else: s) & " MiB"

proc relOf*(root, rel: string): string =
  ## `rel` normalized: `/`-separated, no `.` / `..` parts, "" for the root.
  let absRoot = normalizedPath(absolutePath(root))
  let joined = normalizedPath(absRoot / rel.replace('\\', '/'))
  if joined.len <= absRoot.len: return ""
  result = joined[absRoot.len .. ^1].replace('\\', '/').strip(chars = {'/'})

proc resolveEntry*(root, rel, what: string): string =
  ## The path of the workspace entry `rel` itself: like `resolveInside`, but
  ## a symlink / junction named by `rel` is not followed (renaming or
  ## deleting a link acts on the link, not on its target). The workspace
  ## root is refused, since it may not be renamed or deleted.
  discard resolveInside(root, rel)  # all the checks, including link escapes
  let norm = relOf(root, rel)
  if norm.len == 0:
    raise newException(PathError, "cannot " & what & " the workspace folder itself")
  let slash = norm.rfind('/')
  let parent = if slash < 0: "" else: norm[0 ..< slash]
  result = resolveInside(root, parent) / norm[slash + 1 .. ^1]

proc entryExists(path: string): bool =
  fileExists(path) or dirExists(path) or symlinkExists(path)

proc isPart(name: string): bool =
  name.startsWith('.') and name.endsWith(PartSuffix)

# --- operations ------------------------------------------------------------------

proc listDirIn*(root, rel: string): seq[DirEntry] =
  ## The entries of a workspace folder: folders first, then by name (case
  ## insensitive). `.git` and `.nimium` are left out.
  let dir = resolveInside(root, rel)
  if not dirExists(dir): raise newException(IOError, "not a folder: " & rel)
  let base = rel.replace('\\', '/').strip(chars = {'/'})
  for kind, name in walkDir(dir, relative = true):
    if name in HiddenNames or name.isPart: continue
    result.add DirEntry(name: name,
                        path: (if base.len == 0 or base == ".": name else: base & "/" & name),
                        isDir: kind in {pcDir, pcLinkToDir})
  result.sort(proc (a, b: DirEntry): int =
    result = cmp(b.isDir, a.isDir)
    if result == 0: result = cmpIgnoreCase(a.name, b.name)
    if result == 0: result = cmp(a.name, b.name))

proc cmpName(a, b: string): int =
  result = cmpIgnoreCase(a, b)
  if result == 0: result = cmp(a, b)

proc listFilesIn*(root: string; maxFiles = MaxListedFiles): FileList =
  ## Every file in the workspace, for quick open. Breadth first (a folder's
  ## files by name, case insensitive, then its subfolders), so a list cut at
  ## `maxFiles` keeps the files nearest the root; `truncated` says it was
  ## cut. Folders whose name starts with a dot and `SkippedFolders` are not
  ## walked, nor is anything git ignores (`gitignore.nim`). Links to folders
  ## are not followed (no loops, nothing outside); links to files are listed
  ## when they resolve inside the workspace.
  let top = resolveInside(root, "")
  let (rootIgn, lead) = workspaceIgnores(top)
  proc keyOf(rel: string): string =
    if lead.len == 0: rel elif rel.len == 0: lead else: lead & "/" & rel
  var queue = @[(rel: "", ign: rootIgn)]
  var head = 0
  while head < queue.len:
    let (rel, outer) = queue[head]
    inc head
    let dir = if rel.len == 0: top else: top / rel
    var files, dirs: seq[string]
    var hasGitignore, isRepo = false
    for kind, name in walkDir(dir, relative = true):
      let path = if rel.len == 0: name else: rel & "/" & name
      case kind
      of pcFile:
        if not name.isPart: files.add name
        if name == ".gitignore": hasGitignore = true
        elif name == ".git": isRepo = true
      of pcDir:
        if name == ".git": isRepo = true
        elif not name.startsWith('.') and name notin SkippedFolders: dirs.add name
      of pcLinkToFile:
        try:
          discard resolveInside(root, path)
          files.add name
          if name == ".gitignore": hasGitignore = true
        except PathError: discard
      of pcLinkToDir: discard
    # A folder with its own `.git` inside the workspace starts over.
    var ign = if isRepo and rel.len > 0: repoIgnores(dir, keyOf(rel)) else: outer
    if hasGitignore: ign = withIgnoreFile(ign, dir / ".gitignore", keyOf(rel))
    files.sort(cmpName)
    dirs.sort(cmpName)
    for name in files:
      let path = if rel.len == 0: name else: rel & "/" & name
      if ign.len > 0 and isIgnored(ign, keyOf(path), isDir = false): continue
      if result.paths.len >= maxFiles:
        result.truncated = true
        return
      result.paths.add path
    for name in dirs:
      let path = if rel.len == 0: name else: rel & "/" & name
      if ign.len > 0 and isIgnored(ign, keyOf(path), isDir = true): continue
      queue.add((path, ign))

proc statAt*(path: string): FileStat =
  ## `statIn` for an absolute path (no workspace check; see `suggest.nim`).
  if not (fileExists(path) or dirExists(path)): return
  result.exists = true
  result.isDir = dirExists(path)
  let info = getFileInfo(path)
  result.size = info.size
  result.mtime = info.lastWriteTime.toUnixFloat

proc statIn*(root, rel: string): FileStat =
  statAt(resolveInside(root, rel))

proc stampIn*(root, rel: string): float =
  ## The modified time of a workspace file or folder, as `statIn` gives it,
  ## or -1 when it is missing or the path is refused. Never raises. A
  ## folder's time changes when an entry in it is added, removed or renamed
  ## (not when a file in it is written), which is what the page's disk check
  ## watches (editor.js, "changes on disk").
  try:
    let path = resolveInside(root, rel)
    if not (fileExists(path) or dirExists(path)): return -1
    getFileInfo(path).lastWriteTime.toUnixFloat
  except CatchableError:
    -1

proc stampsIn*(root: string; rels: openArray[string]): seq[float] =
  ## `stampIn` for each path, in order.
  for rel in rels: result.add stampIn(root, rel)

proc listDirStampedIn*(root, rel: string): DirListing =
  ## `listDirIn` with the folder's `stampIn`, read before the entries: a
  ## change made while they are read gives a newer time later, so it is
  ## never missed.
  result.mtime = stampIn(root, rel)
  result.entries = listDirIn(root, rel)

proc readTextAt*(path: string; label = path; maxSize = MaxTextFileSize): TextFile =
  ## `readTextIn` for an absolute path, with no workspace check: the caller
  ## decides which paths are allowed. `label` names the file in errors.
  if dirExists(path): raise newException(IOError, "is a folder: " & label)
  if not fileExists(path): raise newException(IOError, "no such file: " & label)
  let info = getFileInfo(path)
  if info.size > maxSize:
    raise newException(TooLargeError, label & " is " & mib(info.size) &
      ". Files over " & mib(maxSize) & " aren't supported yet.")
  var data = readFile(path)
  if '\0' in data:
    raise newException(BinaryFileError, label &
      " looks like a binary file. Only text files can be opened.")
  if validateUtf8(data) >= 0:
    raise newException(BinaryFileError, label &
      " is not UTF-8 text. Only UTF-8 files can be opened.")
  result.bom = data.startsWith(Bom)
  if result.bom: data = data[Bom.len .. ^1]
  result.text = move data
  result.size = info.size
  result.mtime = info.lastWriteTime.toUnixFloat

proc looksBinary*(path: string): bool =
  ## A NUL byte in the first `SniffBytes`: how files too big to check whole
  ## (the viewer, find in files) are told from text.
  var f: File
  if not open(f, path): raise newException(IOError, "cannot read " & path)
  defer: close(f)
  var buf = newString(SniffBytes)
  buf.setLen(readBuffer(f, addr buf[0], SniffBytes))
  '\0' in buf

proc addBytes*(dst: var string; src: string; a, b: int) =
  ## Appends `src[a ..< b]` without a temporary string.
  if b <= a: return
  let old = dst.len
  dst.setLen(old + b - a)
  copyMem(addr dst[old], unsafeAddr src[a], b - a)

proc utf8Len(s: string; i: int): int =
  ## The length of the valid UTF-8 sequence at `s[i]`, 0 if there is none
  ## (strict, as a browser decodes: no overlong forms, surrogates or code
  ## points past U+10FFFF).
  let c = ord(s[i])
  if c < 0x80: return 1
  var lo = 0x80
  var hi = 0xBF
  case c
  of 0xC2 .. 0xDF: result = 2
  of 0xE0: result = 3; lo = 0xA0
  of 0xE1 .. 0xEC, 0xEE .. 0xEF: result = 3
  of 0xED: result = 3; hi = 0x9F
  of 0xF0: result = 4; lo = 0x90
  of 0xF1 .. 0xF3: result = 4
  of 0xF4: result = 4; hi = 0x8F
  else: return 0
  if i + result > s.len or ord(s[i + 1]) notin lo .. hi: return 0
  for k in 2 ..< result:
    if (ord(s[i + k]) and 0xC0) != 0x80: return 0

proc toValidUtf8*(s: string): string =
  ## `s` with each byte that isn't part of valid UTF-8 replaced by U+FFFD,
  ## so text from a file that was never checked (the viewer's big files)
  ## can go into a WebSocket text frame, which must be valid UTF-8.
  var i = 0
  while i < s.len:
    let n = utf8Len(s, i)
    if n == 0: break
    i += n
  if i == s.len: return s
  result = newStringOfCap(s.len + 16)
  result.addBytes(s, 0, i)
  while i < s.len:
    let n = utf8Len(s, i)
    if n == 0:
      result.add "\xEF\xBF\xBD"
      inc i
    else:
      result.addBytes(s, i, i + n)
      i += n

proc readTextIn*(root, rel: string; maxSize = MaxTextFileSize): TextFile =
  ## A UTF-8 text file. Raises `TooLargeError` above `maxSize` bytes and
  ## `BinaryFileError` for NUL bytes or invalid UTF-8.
  readTextAt(resolveInside(root, rel), rel, maxSize)

const ImageTypes = [
  (".png", "image/png"), (".jpg", "image/jpeg"), (".jpeg", "image/jpeg"),
  (".gif", "image/gif"), (".webp", "image/webp"), (".avif", "image/avif"),
  (".bmp", "image/bmp"), (".ico", "image/x-icon"), (".svg", "image/svg+xml")]

proc imageType*(rel: string): string =
  ## The MIME type of an image file by its extension, "" for anything else.
  let ext = rel.splitFile.ext.toLowerAscii
  for (e, mime) in ImageTypes:
    if e == ext: return mime

proc readImageIn*(root, rel: string; maxSize = MaxImageSize): tuple[data, mime: string] =
  ## An image file of the workspace, for the Markdown preview's `<img>` and
  ## the image tabs (`GET /workspace/<path>` in nimium.nim). Only the types `imageType`
  ## knows; anything else raises `PathError`, so the route never serves
  ## source files or secrets. Raises `TooLargeError` above `maxSize` bytes.
  result.mime = imageType(rel)
  if result.mime.len == 0: raise newException(PathError, "not an image: " & rel)
  let path = resolveInside(root, rel)
  if not fileExists(path): raise newException(IOError, "no such file: " & rel)
  let size = getFileSize(path)
  if size > maxSize:
    raise newException(TooLargeError, rel & " is " & mib(size) & ", over " & mib(maxSize))
  result.data = readFile(path)

proc writeTextAt*(path, text: string; bom = false; label = path): FileStat =
  ## `writeTextIn` for an absolute path, with no workspace check.
  if dirExists(path): raise newException(IOError, "is a folder: " & label)
  if not dirExists(path.parentDir):
    raise newException(IOError, "folder does not exist for: " & label)
  writeFile(path, if bom: Bom & text else: text)
  statAt(path)

proc writeTextIn*(root, rel, text: string; bom = false): FileStat =
  ## Writes `text` (plus a BOM when `bom`) to an existing folder of the
  ## workspace and returns the file's new stat.
  writeTextAt(resolveInside(root, rel), text, bom, rel)

# --- create, rename, delete ------------------------------------------------------
# Every source and destination goes through `resolveEntry` (and so through
# `resolveInside`). Nothing here overwrites an existing entry, and the
# workspace folder itself can be neither renamed nor deleted.

type ExistsError* = object of CatchableError
  ## The destination of a create or rename already exists.

when defined(windows):
  type ShFileOpStruct {.pure.} = object
    hwnd: Handle
    wFunc: uint32
    pFrom, pTo: WideCString
    fFlags: uint16
    fAnyOperationsAborted: WINBOOL
    hNameMappings: pointer
    lpszProgressTitle: WideCString

  proc shFileOperationW(op: var ShFileOpStruct): cint
    {.stdcall, dynlib: "shell32", importc: "SHFileOperationW".}

  const
    FO_DELETE = 3'u32
    FOF_SILENT = 0x4'u16
    FOF_NOCONFIRMATION = 0x10'u16
    FOF_ALLOWUNDO = 0x40'u16
    FOF_NOERRORUI = 0x400'u16
    FOF_WANTNUKEWARNING = 0x4000'u16

proc newEntry(root, rel: string; isDir: bool): DirEntry =
  let norm = relOf(root, rel)
  DirEntry(name: norm[norm.rfind('/') + 1 .. ^1], path: norm, isDir: isDir)

proc checkFree(path, rel: string) =
  if entryExists(path):
    raise newException(ExistsError, rel & " already exists")

proc createNew(path, rel: string) =
  ## Creates an empty file that must not exist yet: fails rather than
  ## truncate one that appeared since a check.
  when defined(windows):
    let h = createFileW(newWideCString(path), GENERIC_WRITE, 0, nil, CREATE_NEW,
                        FILE_ATTRIBUTE_NORMAL, 0)
    if h == INVALID_HANDLE_VALUE: raiseOSError(osLastError(), rel)
    discard closeHandle(h)
  else:
    let fd = posix.open(path.cstring, O_WRONLY or O_CREAT or O_EXCL, 0o666)
    if fd < 0: raiseOSError(osLastError(), rel)
    discard posix.close(fd)

proc createFileIn*(root, rel: string): DirEntry =
  ## Creates an empty file (and any missing folders above it). Raises
  ## `ExistsError` when something is already there.
  let path = resolveEntry(root, rel, "create")
  checkFree(path, rel)
  createDir(path.parentDir)
  createNew(path, rel)
  newEntry(root, rel, isDir = false)

proc createDirIn*(root, rel: string): DirEntry =
  ## Creates a folder (and any missing folders above it).
  let path = resolveEntry(root, rel, "create")
  checkFree(path, rel)
  createDir(path)
  newEntry(root, rel, isDir = true)

when not defined(windows):
  when defined(linux):
    # glibc >= 2.28; nimbase.h defines _GNU_SOURCE, which <stdio.h> needs.
    proc renameat2(olddirfd: cint; oldpath: cstring; newdirfd: cint;
                   newpath: cstring; flags: cuint): cint
      {.importc, header: "<stdio.h>".}
    const
      AtFdCwd = cint(-100)         # <fcntl.h>
      RenameNoReplace = cuint(1)   # <linux/fs.h>
  elif defined(macosx):
    # macOS 10.12+.
    proc renamex_np(src, dst: cstring; flags: cuint): cint
      {.importc, header: "<stdio.h>".}
    const RenameExcl = cuint(4)    # <sys/stdio.h>

  proc renameNoReplace*(a, b, rel: string): bool =
    ## Renames `a` to `b` in one step that fails rather than replace `b`,
    ## closing the gap between a `checkFree` and a plain rename(2). Raises
    ## `ExistsError` (naming `rel`) if `b` exists. Returns false, having done
    ## nothing, when the system or file system can't refuse (or `a` and `b`
    ## are on different devices); the caller then falls back to a plain move.
    when not (defined(linux) or defined(macosx)):
      return false  # other BSDs: plain rename only
    else:
      when defined(linux):
        let r = renameat2(AtFdCwd, a.cstring, AtFdCwd, b.cstring, RenameNoReplace)
      else:
        let r = renamex_np(a.cstring, b.cstring, RenameExcl)
      if r == 0: return true
      let err = osLastError()
      let code = err.cint
      if code == EEXIST or code == ENOTEMPTY:
        raise newException(ExistsError, rel & " already exists")
      # EINVAL / ENOTSUP: the file system has no no-replace rename (some
      # network ones); ENOSYS: kernel before 3.15 or a sandbox; EXDEV: a
      # mount point in between, which moveFile/moveDir handle by copying.
      if code == EINVAL or code == ENOSYS or code == ENOTSUP or code == EXDEV:
        return false
      raiseOSError(err, a & " -> " & b)

when defined(windows):
  const
    MOVEFILE_REPLACE_EXISTING = 0x1'i32
    ERROR_FILE_EXISTS = 80
    ERROR_ALREADY_EXISTS = 183

proc moveNoReplace(a, b, rel: string; isDir: bool; what: string) =
  ## Renames `a` to `b`, raising `ExistsError` (naming `rel`) rather than
  ## overwrite `b`. `what` names the move in other errors.
  when defined(windows):
    # No MOVEFILE_REPLACE_EXISTING: fails rather than overwrite.
    if moveFileExW(newWideCString(a), newWideCString(b), 0) == 0:
      let err = osLastError()
      if err.int in [ERROR_FILE_EXISTS, ERROR_ALREADY_EXISTS]:
        raise newException(ExistsError, rel & " already exists")
      raiseOSError(err, what)
  else:
    if not renameNoReplace(a, b, rel):
      # Plain rename(2), which overwrites: only this check guards it.
      checkFree(b, rel)
      if isDir: moveDir(a, b) else: moveFile(a, b)

proc renameIn*(root, src, dst: string): DirEntry =
  ## Renames or moves `src` to `dst` (missing folders above `dst` are
  ## created). Refuses to overwrite, and to move a folder into itself. On
  ## Windows, a change of case only (`readme.md` -> `README.md`) is allowed.
  let a = resolveEntry(root, src, "rename")
  let b = resolveEntry(root, dst, "rename")
  if not entryExists(a): raise newException(IOError, "no such file or folder: " & src)
  let isDir = dirExists(a)
  if a == b: return newEntry(root, dst, isDir)
  let caseOnly = samePathText(a, b)
  if not caseOnly:
    checkFree(b, dst)
    if isDir and b.isInside(a):
      raise newException(PathError, "cannot move a folder into itself: " & dst)
  createDir(b.parentDir)
  moveNoReplace(a, b, dst, isDir, src & " -> " & dst)
  newEntry(root, dst, isDir)

when defined(macosx):
  # NSFileManager's trashItemAtURL (macOS 10.8+, what Finder uses) through the
  # Objective-C runtime's C API. objc_msgSend must be cast to each call's
  # exact type (Apple Silicon requires it). No autorelease pool: the two
  # autoreleased objects per call stay on Neel's long-lived worker thread.
  {.passL: "-framework Foundation".}
  proc objc_getClass(name: cstring): pointer {.importc, header: "<objc/runtime.h>".}
  proc sel_registerName(name: cstring): pointer {.importc, header: "<objc/runtime.h>".}
  proc objc_msgSend() {.importc, header: "<objc/message.h>".}

  proc trashMac(path: string): bool =
    type
      Msg0 = proc (obj, sel: pointer): pointer {.cdecl, gcsafe.}
      Msg1 = proc (obj, sel, arg: pointer): pointer {.cdecl, gcsafe.}
      Trash = proc (fm, sel, url, resultUrl, error: pointer): int8 {.cdecl, gcsafe.}
    let
      str = cast[Msg1](objc_msgSend)(objc_getClass("NSString"),
        sel_registerName("stringWithUTF8String:"), path.cstring)
      url = cast[Msg1](objc_msgSend)(objc_getClass("NSURL"), sel_registerName("fileURLWithPath:"), str)
      fm = cast[Msg0](objc_msgSend)(objc_getClass("NSFileManager"), sel_registerName("defaultManager"))
    cast[Trash](objc_msgSend)(fm, sel_registerName("trashItemAtURL:resultingItemURL:error:"),
      url, nil, nil) != 0

when defined(linux):
  # The freedesktop.org Trash spec (1.0), what GNOME's Files, KDE's Dolphin
  # and `gio trash` use; see "the trash on Linux" in this file's header.
  proc c_rename(a, b: cstring): cint {.importc: "rename", header: "<stdio.h>".}

  proc homeTrashDir*(): string =
    ## `$XDG_DATA_HOME/Trash`, `~/.local/share/Trash` when that isn't set
    ## (or isn't absolute, which the spec says to ignore).
    var data = getEnv("XDG_DATA_HOME")
    if not data.isAbsolute: data = getHomeDir() / ".local" / "share"
    data / "Trash"

  proc devOf(path: string): Dev =
    var st: Stat
    if stat(path.cstring, st) != 0: raiseOSError(osLastError(), path)
    st.st_dev

  proc isOwnDir(path: string; uid: Uid): bool =
    ## A real folder (not a link) owned by `uid`.
    var st: Stat
    lstat(path.cstring, st) == 0 and S_ISDIR(st.st_mode) and st.st_uid == uid

  proc makeDir700(path: string): bool =
    mkdir(path.cstring, 0o700) == 0 or errno == EEXIST

  proc makeTopTrash(dir: string; uid: Uid): bool =
    ## Creates a top-directory trash with its `files/` and `info/` (mode
    ## 700) where missing. False when it can't, or when what is there isn't
    ## a folder of ours: someone else's `.Trash-1000` in a shared folder
    ## must never receive our files.
    if not makeDir700(dir) or not isOwnDir(dir, uid): return false
    for sub in ["files", "info"]:
      if not makeDir700(dir / sub) or not isOwnDir(dir / sub, uid): return false
    true

  proc topTrashDir*(top: string; uid: Uid): string =
    ## The trash for files under the mount point `top`, "" if none can be
    ## used: `$top/.Trash/$uid` when an administrator made `$top/.Trash`
    ## (a real folder, not a link, with the sticky bit), else
    ## `$top/.Trash-$uid`, created when missing.
    let shared = top / ".Trash"
    var st: Stat
    if lstat(shared.cstring, st) == 0 and S_ISDIR(st.st_mode) and
        (st.st_mode.cint and S_ISVTX) != 0:
      let d = shared / $uid
      if makeTopTrash(d, uid): return d
    let d = top / (".Trash-" & $uid)
    if makeTopTrash(d, uid): return d
    ""

  proc mountTop(path: string): string =
    ## The mount point the entry `path` is on: the highest folder above it
    ## on its parent's device.
    result = path.parentDir
    let dev = devOf(result)
    while result != "/":
      let up = result.parentDir
      if devOf(up) != dev: break
      result = up

  proc trashUrl(path: string): string =
    ## `Path=` is URL-escaped (RFC 2396): bytes outside the unreserved set
    ## and `/` as `%XX`, so any name, UTF-8 or not, round-trips.
    for c in path:
      if c in {'a'..'z', 'A'..'Z', '0'..'9', '-', '_', '.', '!', '~', '*', '\'', '(', ')', '/'}:
        result.add c
      else:
        result.add '%' & toHex(ord(c), 2)

  proc trashName(name: string; n: int): string =
    ## `notes.txt`, then `notes.2.txt`, `notes.3.txt`, ... (the extension
    ## kept, so the file manager's Trash still shows the file's kind).
    if n == 1: return name
    let dot = name.rfind('.')
    if dot <= 0: name & "." & $n
    else: name[0 ..< dot] & "." & $n & name[dot .. ^1]

  proc trashInto(path, trash, infoPath: string): OSErrorCode =
    ## Moves `path` into `trash` as the spec says: first `info/<name>.trashinfo`
    ## is created with O_EXCL, which reserves the name, then the entry is
    ## renamed to `files/<name>`; if that fails the info file goes again.
    ## Never copies. Returns 0, or the error of the step that failed
    ## (EXDEV: `trash` is on another device).
    let info = "[Trash Info]\nPath=" & trashUrl(infoPath) & "\nDeletionDate=" &
               now().format("yyyy-MM-dd'T'HH:mm:ss") & "\n"
    let name = path.extractFilename
    for n in 1 .. 10_000:
      let cand = trashName(name, n)
      let infoFile = trash / "info" / (cand & ".trashinfo")
      let fd = posix.open(infoFile.cstring, O_WRONLY or O_CREAT or O_EXCL or O_CLOEXEC, 0o600)
      if fd < 0:
        if errno == EEXIST: continue
        return osLastError()
      let wrote = posix.write(fd, unsafeAddr info[0], info.len)
      let werr = osLastError()
      if posix.close(fd) != 0 or wrote != info.len:
        discard unlink(infoFile.cstring)
        return (if wrote < 0: werr else: OSErrorCode(EIO))
      let dst = trash / "files" / cand
      if renameat2(AtFdCwd, path.cstring, AtFdCwd, dst.cstring, RenameNoReplace) == 0:
        return OSErrorCode(0)
      var err = osLastError()
      if err.cint in [EINVAL, ENOSYS, ENOTSUP]:
        # No no-replace rename on this file system: the name was free a
        # moment ago (its info file is ours), so a plain rename(2).
        err = if entryExists(dst): OSErrorCode(EEXIST)
              elif c_rename(path.cstring, dst.cstring) == 0: OSErrorCode(0)
              else: osLastError()
        if err.int == 0: return err
      discard unlink(infoFile.cstring)
      if err.cint notin [EEXIST, ENOTEMPTY]: return err
    OSErrorCode(EEXIST)

  proc trashLinux(path, rel: string) =
    ## The home trash for an entry on its device, else the trash at the top
    ## of the entry's mount. Raises when neither can take it; never
    ## deletes for good.
    proc fail(why: string) =
      raise newException(IOError, "could not move " & rel & " to the Trash (" & why & ")")
    let uid = getuid()
    let dev = devOf(path.parentDir)
    let home = homeTrashDir()
    var homeErr = ""
    try:
      createDir(home / "files")
      createDir(home / "info")
      if devOf(home) == dev:
        let err = trashInto(path, home, path)
        if err.int == 0: return
        if err.cint != EXDEV: fail(osErrorMsg(err))
    except OSError as e:
      homeErr = e.msg
    let top = mountTop(path)
    let trash = topTrashDir(top, uid)
    if trash.len == 0:
      fail("no trash folder can be used on " & top &
           (if homeErr.len > 0: ", and the home trash: " & homeErr else: ""))
    # Path= relative to the mount point, as the spec asks of these trashes.
    let err = trashInto(path, trash, if top == "/": path[1 .. ^1] else: path[top.len + 1 .. ^1])
    if err.int != 0: fail(osErrorMsg(err))

proc trashIn*(root, rel: string) =
  ## Moves a file or folder to the Recycle Bin (Windows; the Shell shows its
  ## own warning if the item is too big to be recycled) or the Trash (macOS;
  ## Linux: the freedesktop.org trash, see this file's header). Raises
  ## rather than delete for good when that fails.
  let path = resolveEntry(root, rel, "delete")
  if not entryExists(path): raise newException(IOError, "no such file or folder: " & rel)
  when defined(windows):
    if symlinkExists(path):
      # A link (or junction) is removed itself, never recycled: the Shell
      # could act on what it points to. Removing a link loses no data.
      let ok = if dirExists(path): removeDirectoryW(newWideCString(path))
               else: deleteFileW(newWideCString(path))
      if ok == 0: raiseOSError(osLastError(), rel)
      return
    let src = newWideCString(path & "\0")  # a double-NUL-terminated list
    var op = ShFileOpStruct(wFunc: FO_DELETE, pFrom: src,
      fFlags: FOF_ALLOWUNDO or FOF_NOCONFIRMATION or FOF_SILENT or
              FOF_NOERRORUI or FOF_WANTNUKEWARNING)
    let code = shFileOperationW(op)
    if op.fAnyOperationsAborted != 0:
      raise newException(IOError, "deleting " & rel & " was cancelled")
    if code != 0:
      raise newException(IOError, "could not move " & rel &
        " to the Recycle Bin (error 0x" & toHex(code.int, 4) & ")")
    if entryExists(path):
      raise newException(IOError, "could not move " & rel & " to the Recycle Bin")
  elif defined(macosx):
    if symlinkExists(path):
      removeFile(path)  # the link itself, as on Windows
      return
    if not trashMac(path) or entryExists(path):
      raise newException(IOError, "could not move " & rel & " to the Trash")
  elif defined(linux):
    # A link goes to the Trash itself (rename(2) never follows it), so it
    # can be restored; what it points to is untouched.
    trashLinux(path, rel)
  else:
    raise newException(IOError, "moving to the trash is not supported on this platform yet")

# --- copies from the OS (drag and drop) ------------------------------------------
# The page reads a dropped file and sends it in chunks (`nimium.nim` keeps
# the uploads in progress and serves the chunk route). Targets go through
# `resolveEntry` like every other path, twice: at the start and again just
# before the rename. A clash is never settled silently: `cmAsk` reports it
# and the page asks the user.

type
  ClashMode* = enum
    cmAsk       ## a taken name is reported (`clash`), nothing is written
    cmReplace   ## an existing file is replaced; a folder never is
    cmKeepBoth  ## the next free name: `foo (2).nim`, `lib (2)`

  Upload* = object
    rel*: string        ## the target, relative to the root (its final name)
    target*: string     ## the target's absolute path
    part*: string       ## the temp file the chunks go to
    mode*: ClashMode
    size*: int64        ## bytes announced
    written*: int64     ## bytes received so far

  UploadStart* = object
    clash*: string      ## "" (started), or what holds the name: "file" / "folder"
    upload*: Upload

  FolderStart* = object
    clash*: string      ## "" (created or merged), or "file" (a file holds the name)
    entry*: DirEntry    ## the folder (renamed with `cmKeepBoth`)

proc kindAt(path: string): string =
  if dirExists(path): "folder"
  elif entryExists(path): "file"
  else: ""

proc keepBothName*(name: string; n: int; isDir: bool): string =
  ## `name` with ` (n)` before its extension: `foo.nim` -> `foo (2).nim`,
  ## `lib` -> `lib (2)`, `.gitignore` -> `.gitignore (2)`. A folder has no
  ## extension (`v1.2` -> `v1.2 (2)`). A ` (k)` already there is replaced,
  ## so `foo (2).nim` -> `foo (3).nim`, not `foo (2) (3).nim`.
  var stem = name
  var ext = ""
  let dot = name.rfind('.')
  if not isDir and dot > 0:
    stem = name[0 ..< dot]
    ext = name[dot .. ^1]
  let open = stem.rfind(" (")
  if open > 0 and stem.endsWith(')') and open + 2 < stem.len - 1 and
      stem[open + 2 ..< stem.len - 1].allCharsInSet(Digits):
    stem = stem[0 ..< open]
  stem & " (" & $n & ")" & ext

proc freePath(path: string; isDir: bool): string =
  ## The first `keepBothName` next to `path` that nothing holds.
  let (dir, name) = (path.parentDir, path.extractFilename)
  for n in 2 .. 100_000:
    result = dir / keepBothName(name, n, isDir)
    if not entryExists(result): return
  raise newException(IOError, "no free name for " & name)

proc withName(rel, name: string): string =
  let slash = rel.rfind('/')
  if slash < 0: name else: rel[0 .. slash] & name

proc checkCopyTarget(root, rel: string): string =
  ## `rel` normalized, refused inside the top-level `.git` / `.nimium`, in
  ## any case on every OS: on Linux the workspace may be on a drive that
  ## ignores case (exFAT, NTFS, an ext4 casefold folder), where `.GIT` is
  ## `.git`.
  discard resolveInside(root, rel)  # every check first: `relOf` assumes a path inside
  result = relOf(root, rel)
  let top = result.split('/')[0]
  for hidden in HiddenNames:
    if cmpIgnoreCase(top, hidden) == 0:
      raise newException(PathError, "Nimium doesn't copy into " & hidden)

proc makeParents(path, rel: string) =
  try: createDir(path.parentDir)
  except OSError as e:
    raise newException(IOError, "cannot create the folders for " & rel & " (" & e.msg & ")")

proc checkUploadArgs(size: int64; tag: string) =
  if tag.len notin 1 .. 64 or not tag.allCharsInSet(Letters + Digits):
    raise newException(ValueError, "bad upload tag")
  if size < 0: raise newException(ValueError, "negative size")

proc partFor(target, tag: string): string =
  target.parentDir / ("." & target.extractFilename & "." & tag & PartSuffix)

proc beginUploadIn*(root, rel: string; size: int64; mode: ClashMode; tag: string): UploadStart =
  ## Starts copying a file of `size` bytes to `rel`, creating missing
  ## folders above it. With `cmAsk`, a taken name only fills `clash`.
  ## `cmReplace` refuses a folder (`ExistsError`). `tag` (letters and
  ## digits) makes the temp file's name unique.
  checkUploadArgs(size, tag)
  var rel = checkCopyTarget(root, rel)
  var path = resolveEntry(root, rel, "copy over")
  let clash = kindAt(path)
  if clash.len > 0:
    case mode
    of cmAsk: return UploadStart(clash: clash)
    of cmReplace:
      if clash == "folder":
        raise newException(ExistsError, rel & " is a folder; it can't be replaced by a file")
    of cmKeepBoth:
      path = freePath(path, isDir = false)
      rel = rel.withName(path.extractFilename)
  makeParents(path, rel)
  let part = partFor(path, tag)
  createNew(part, rel)
  UploadStart(upload: Upload(rel: rel, target: path, part: part, mode: mode, size: size))

proc appendUpload*(u: var Upload; offset: int64; data: string) =
  ## Adds a chunk. `offset` must be exactly what was written so far (a
  ## chunk sent twice or out of order is refused), and the total may not
  ## pass the announced size.
  if offset != u.written:
    raise newException(ValueError, "chunk at " & $offset & ", expected " & $u.written)
  if u.written + data.len > u.size:
    raise newException(ValueError, "more data than announced for " & u.rel)
  if not fileExists(u.part) or getFileSize(u.part) != u.written:
    raise newException(IOError, "the partial copy of " & u.rel & " was changed or removed")
  var f: File
  if not open(f, u.part, fmAppend): raise newException(IOError, "cannot write " & u.rel)
  try:
    if data.len > 0 and writeBuffer(f, unsafeAddr data[0], data.len) != data.len:
      raise newException(IOError, "cannot write " & u.rel & " (disk full?)")
  finally:
    close(f)
  u.written += data.len

proc cancelUpload*(u: Upload) =
  ## Removes the temp file; the target is untouched.
  if u.part.len > 0 and fileExists(u.part): removeFile(u.part)

proc finishUpload*(root: string; u: var Upload): DirEntry =
  ## Renames the complete temp file into place. `cmAsk`: `ExistsError` if
  ## the name was taken meanwhile; `cmKeepBoth`: the next free name then.
  ## The temp file stays for `cancelUpload` when this raises.
  if u.written != u.size:
    raise newException(IOError, u.rel & " is incomplete: " & $u.written & " of " & $u.size & " bytes")
  if resolveEntry(root, u.rel, "copy over") != u.target:
    raise newException(PathError, "the folder of " & u.rel & " changed during the copy")
  case u.mode
  of cmReplace:
    if dirExists(u.target):
      raise newException(ExistsError, u.rel & " is a folder; it can't be replaced by a file")
    when defined(windows):
      if moveFileExW(newWideCString(u.part), newWideCString(u.target), MOVEFILE_REPLACE_EXISTING) == 0:
        raiseOSError(osLastError(), u.rel)
    else:
      moveFile(u.part, u.target)  # rename(2): replaces in one step
  of cmAsk:
    moveNoReplace(u.part, u.target, u.rel, false, u.rel)
  of cmKeepBoth:
    while true:
      try:
        moveNoReplace(u.part, u.target, u.rel, false, u.rel)
        break
      except ExistsError:
        u.target = freePath(u.target, isDir = false)
        u.rel = u.rel.withName(u.target.extractFilename)
  u.part = ""
  newEntry(root, u.rel, isDir = false)

proc prepareFolderIn*(root, rel: string; mode: ClashMode): FolderStart =
  ## A dropped folder: an existing folder of that name is merged into (its
  ## files are asked about one by one), a missing one is created. A file of
  ## that name is a clash (`cmAsk`), refused (`cmReplace`, `ExistsError`), or
  ## avoided with the next free name (`cmKeepBoth`).
  var rel = checkCopyTarget(root, rel)
  var path = resolveEntry(root, rel, "copy over")
  case kindAt(path)
  of "folder": discard
  of "file":
    case mode
    of cmAsk: return FolderStart(clash: "file")
    of cmReplace: raise newException(ExistsError, rel & " is a file; it can't be replaced by a folder")
    of cmKeepBoth:
      path = freePath(path, isDir = true)
      rel = rel.withName(path.extractFilename)
      createDir(path)
  else:
    makeParents(path, rel)
    createDir(path)
  FolderStart(entry: newEntry(root, rel, isDir = true))

# --- copies inside the workspace (Duplicate, copy and paste in the tree) ----------
# `copyEntryIn` copies a file or a whole folder to another place in the
# workspace, all on the server, in one call (the page shows "Copying…" until
# it returns; there is no progress or cancel). Like a copy from the OS it is
# made under a hidden temp name next to the target (`.<name>.<tag>.nimium-part`,
# never listed) and renamed into place at the end, so a copy cut short never
# shows under the real name, and what was made of it is removed. The clash
# modes are the same: `cmAsk` reports a taken name, `cmKeepBoth` picks
# `foo (2).nim` / `src (2)` (Duplicate always does), `cmReplace` replaces a
# file with a file, never a folder or with one. A folder is never copied into
# itself. Links (symlinks, junctions) are never followed: inside a copied
# folder they are copied as links on macOS and Linux and left out on Windows
# (making one there may need admin rights), as `std/os.copyDir` does; a link
# named directly is refused on Windows. FIFOs, sockets and devices are left
# out too (reading a FIFO would hang). `leftOut` counts what was left out.
# Files keep their permissions (the execute bit).

type
  CopyResult* = object
    clash*: string     ## "" (copied), or "file" / "folder" holding the name (`cmAsk`)
    entry*: DirEntry   ## the copy, under its final name
    replaced*: bool    ## an existing file was replaced (`cmReplace`)
    leftOut*: int      ## links and special files inside a folder that weren't copied

proc removePart(path: string) =
  ## Removes a temp copy that failed. `removeDir` unlinks the links in it
  ## (only macOS / Linux copies have any), never what they point to.
  try:
    if symlinkExists(path) or fileExists(path): removeFile(path)
    elif dirExists(path): removeDir(path)
  except OSError: discard

proc copyTree(src, dst: string; leftOut: var int) =
  ## Copies `src` (a file, folder or link) to `dst`, which must not exist.
  if symlinkExists(src):
    when defined(windows): inc leftOut
    else: createSymlink(expandSymlink(src), dst)
  elif dirExists(src):
    createDir(dst)
    for kind, name in walkDir(src, relative = true, checkDir = true):
      if not name.isPart: copyTree(src / name, dst / name, leftOut)
  else:
    when not defined(windows):
      var st: Stat
      if lstat(src.cstring, st) == 0 and not S_ISREG(st.st_mode):
        inc leftOut
        return
    copyFileWithPermissions(src, dst, ignorePermissionErrors = true)

proc copyEntryIn*(root, src, dst: string; mode: ClashMode; tag: string): CopyResult =
  ## Copies the file or folder `src` to `dst`, creating missing folders above
  ## `dst`. `tag` (letters and digits) makes the temp name unique. Duplicate
  ## is `dst` = `src` with `cmKeepBoth`. See the section comment.
  checkUploadArgs(0, tag)
  let a = resolveEntry(root, src, "copy")
  if not entryExists(a): raise newException(IOError, "no such file or folder: " & src)
  let isLink = symlinkExists(a)
  when defined(windows):
    if isLink: raise newException(IOError, src & " is a link; Nimium doesn't copy links on Windows")
  let isDir = dirExists(a)
  var rel = checkCopyTarget(root, dst)
  var b = resolveEntry(root, rel, "copy to")
  let clash = kindAt(b)
  if clash.len > 0:
    case mode
    of cmAsk: return CopyResult(clash: clash)
    of cmReplace:
      if clash == "folder": raise newException(ExistsError, rel & " is a folder; Nimium doesn't replace folders")
      if isDir: raise newException(ExistsError, rel & " is a file; it can't be replaced by a folder")
      if samePathText(a, b): raise newException(ValueError, "cannot replace " & src & " with itself")
      result.replaced = true
    of cmKeepBoth:
      b = freePath(b, isDir)
      rel = rel.withName(b.extractFilename)
  if isDir and not isLink and b.isInside(a):
    raise newException(PathError, "cannot copy a folder into itself: " & rel)
  makeParents(b, rel)
  let part = partFor(b, tag)
  if entryExists(part): raise newException(IOError, "a copy to " & rel & " is already running")
  try:
    copyTree(a, part, result.leftOut)
    if resolveEntry(root, rel, "copy to") != b:
      raise newException(PathError, "the folder of " & rel & " changed during the copy")
    if result.replaced:
      if dirExists(b): raise newException(ExistsError, rel & " is a folder; Nimium doesn't replace folders")
      when defined(windows):
        if moveFileExW(newWideCString(part), newWideCString(b), MOVEFILE_REPLACE_EXISTING) == 0:
          raiseOSError(osLastError(), rel)
      else:
        moveFile(part, b)  # rename(2): replaces in one step
    else:
      while true:
        try:
          moveNoReplace(part, b, rel, isDir, rel)
          break
        except ExistsError:
          if mode != cmKeepBoth: raise   # taken during the copy
          b = freePath(b, isDir)
          rel = rel.withName(b.extractFilename)
  except CatchableError:
    removePart(part)
    raise
  result.entry = newEntry(root, rel, isDir)

# --- chunked saves ------------------------------------------------------------
# Saves of big text files (the page decides: over 8 MB, editor.js "saving big
# files") reuse the upload machinery: `beginSaveAt` makes the hidden temp file
# next to the file, the chunks arrive through `appendUpload`, and
# `finishSave` puts the result in place of the file. Raw bytes skip the JSON
# step of `writeTextAt`, and a save cut off midway leaves the file as it was.
#
# Putting a new file in place of the old one is not the same as writing into
# it, so `finishSave` keeps what it can and otherwise writes into the file
# as `writeTextAt` does:
# - Windows: `ReplaceFileW`, which keeps the old file's attributes, ACL,
#   creation time and alternate streams. It fails when another program has
#   the file open without sharing delete (where writing into it may work).
# - macOS / Linux: the old file's mode bits (an execute bit) are copied to
#   the temp file before a rename(2) over it. A file owned by another user
#   is written into, since a rename would make it ours.
# - A file with more than one hard link is written into: a rename would
#   split it from its other names.
# - In a folder that can't take a new file, the temp file goes to the temp
#   folder and is written into the file.
# A symlink is followed: the temp file goes next to the file it points to.

proc beginSaveAt*(path: string; size: int64; tag: string; label = path): Upload =
  ## Starts a chunked save of `size` bytes (a BOM included: the page sends
  ## the file's bytes as they go to disk) over the text file at `path`,
  ## absolute and already vetted by the caller (`resolveInside`, or a file
  ## nimsuggest pointed to). The file may be missing: the save creates it,
  ## as `writeTextAt` would. `label` names it in errors.
  checkUploadArgs(size, tag)
  if dirExists(path): raise newException(IOError, "is a folder: " & label)
  if not dirExists(path.parentDir):
    raise newException(IOError, "folder does not exist for: " & label)
  let target = if fileExists(path): realPath(path) else: path
  var part = partFor(target, tag)
  try:
    createNew(part, label)
  except OSError:
    # A folder we may not add files to (the file itself may still be
    # writable): the temp file goes to the temp folder, and `finishSave`
    # writes into the file.
    part = getTempDir() / ("nimium-save-" & tag & PartSuffix)
    createNew(part, label)
  Upload(rel: label, target: target, part: part, mode: cmReplace, size: size)

proc writeInto(src, dst, label: string) =
  ## Copies `src` into the existing `dst`, truncating it first.
  var a, b: File
  if not open(a, src, fmRead): raise newException(IOError, "cannot read the saved copy of " & label)
  try:
    if not open(b, dst, fmWrite): raise newException(IOError, "cannot write " & label)
    try:
      var buf = newString(1 shl 20)
      while true:
        let n = readBuffer(a, addr buf[0], buf.len)
        if n <= 0: break
        if writeBuffer(b, addr buf[0], n) != n:
          raise newException(IOError, "cannot write " & label & " (disk full?)")
    finally:
      close(b)
  finally:
    close(a)

when defined(windows):
  proc replaceFileW(replaced, replacement, backup: WideCString; flags: int32;
                    exclude, reserved: pointer): int32
    {.stdcall, dynlib: "kernel32", importc: "ReplaceFileW".}
  const
    REPLACEFILE_IGNORE_MERGE_ERRORS = 0x2'i32
    REPLACEFILE_IGNORE_ACL_ERRORS = 0x4'i32

proc swapIn(u: Upload): bool =
  ## Puts the temp file in place of the existing target; false, having done
  ## nothing, when it should be written into instead (see above).
  when defined(windows):
    if getFileInfo(u.target).linkCount > 1: return false
    # Without a backup name, a failure after the old file was removed
    # (ERROR_UNABLE_TO_MOVE_REPLACEMENT) leaves no file there: writing into
    # it then creates it again.
    replaceFileW(newWideCString(u.target), newWideCString(u.part), nil,
                 REPLACEFILE_IGNORE_MERGE_ERRORS or REPLACEFILE_IGNORE_ACL_ERRORS,
                 nil, nil) != 0
  else:
    var st: Stat
    if stat(u.target.cstring, st) != 0: return false
    if st.st_nlink > 1 or st.st_uid != getuid(): return false
    if chmod(u.part.cstring, Mode(st.st_mode.int and 0o7777)) != 0: return false
    try:
      moveFile(u.part, u.target)  # rename(2) in the same folder
      true
    except OSError:
      false

proc finishSave*(u: var Upload): FileStat =
  ## Puts the complete save in place of the file (see above) and returns
  ## the file's new stat. The temp file stays for `cancelUpload` when this
  ## raises.
  if u.written != u.size:
    raise newException(IOError, u.rel & " is incomplete: " & $u.written & " of " & $u.size & " bytes")
  if dirExists(u.target): raise newException(IOError, "is a folder: " & u.rel)
  if not fileExists(u.target):
    moveFile(u.part, u.target)  # deleted meanwhile: the save creates it
  elif not swapIn(u):
    writeInto(u.part, u.target, u.rel)
    removeFile(u.part)
  u.part = ""
  statAt(u.target)
