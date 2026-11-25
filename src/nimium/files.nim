## files.nim - workspace file access for the editor.
##
## Every path the page sends is relative to the workspace root and goes
## through `resolveInside`, which refuses anything that is absolute, names a
## Windows device or stream, or resolves (after `..` and symlinks / junctions)
## outside the root. The procs here take the root as a parameter and touch no
## globals, so they are safe on Neel's worker threads and testable without
## Neel; `src/nimium.nim` wraps them as `{.expose.}` procs.

import std/[os, strutils, algorithm, times, unicode]

when defined(windows):
  import std/winlean
else:
  import std/posix

const
  MaxTextFileSize* = 10 * 1024 * 1024
    ## Larger files are refused by `readTextIn` (a windowed viewer comes later).
  HiddenNames* = [".git", ".nimium"]
    ## Never listed by `listDirIn`.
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

  TextFile* = object
    text*: string     ## without the UTF-8 BOM, if there was one
    bom*: bool
    size*: int64
    mtime*: float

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
    var buf = newString(PATH_MAX)
    if posix.realpath(path.cstring, buf.cstring) == nil:
      raiseOSError(osLastError(), path)
    result = $buf.cstring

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

# --- operations ------------------------------------------------------------------

proc listDirIn*(root, rel: string): seq[DirEntry] =
  ## The entries of a workspace folder: folders first, then by name (case
  ## insensitive). `.git` and `.nimium` are left out.
  let dir = resolveInside(root, rel)
  if not dirExists(dir): raise newException(IOError, "not a folder: " & rel)
  let base = rel.replace('\\', '/').strip(chars = {'/'})
  for kind, name in walkDir(dir, relative = true):
    if name in HiddenNames: continue
    result.add DirEntry(name: name,
                        path: (if base.len == 0 or base == ".": name else: base & "/" & name),
                        isDir: kind in {pcDir, pcLinkToDir})
  result.sort(proc (a, b: DirEntry): int =
    result = cmp(b.isDir, a.isDir)
    if result == 0: result = cmpIgnoreCase(a.name, b.name)
    if result == 0: result = cmp(a.name, b.name))

proc statIn*(root, rel: string): FileStat =
  let path = resolveInside(root, rel)
  if not (fileExists(path) or dirExists(path)): return
  result.exists = true
  result.isDir = dirExists(path)
  let info = getFileInfo(path)
  result.size = info.size
  result.mtime = info.lastWriteTime.toUnixFloat

proc readTextIn*(root, rel: string; maxSize = MaxTextFileSize): TextFile =
  ## A UTF-8 text file. Raises `TooLargeError` above `maxSize` bytes and
  ## `BinaryFileError` for NUL bytes or invalid UTF-8.
  let path = resolveInside(root, rel)
  if dirExists(path): raise newException(IOError, "is a folder: " & rel)
  if not fileExists(path): raise newException(IOError, "no such file: " & rel)
  let info = getFileInfo(path)
  if info.size > maxSize:
    raise newException(TooLargeError, rel & " is " & formatSize(info.size) &
      "; files over " & formatSize(maxSize) & " cannot be opened yet")
  var data = readFile(path)
  if '\0' in data:
    raise newException(BinaryFileError, rel & " looks like a binary file")
  if validateUtf8(data) >= 0:
    raise newException(BinaryFileError, rel & " is not UTF-8 text")
  result.bom = data.startsWith(Bom)
  if result.bom: data = data[Bom.len .. ^1]
  result.text = move data
  result.size = info.size
  result.mtime = info.lastWriteTime.toUnixFloat

proc writeTextIn*(root, rel, text: string; bom = false): FileStat =
  ## Writes `text` (plus a BOM when `bom`) to an existing folder of the
  ## workspace and returns the file's new stat.
  let path = resolveInside(root, rel)
  if dirExists(path): raise newException(IOError, "is a folder: " & rel)
  if not dirExists(path.parentDir):
    raise newException(IOError, "folder does not exist for: " & rel)
  writeFile(path, if bom: Bom & text else: text)
  statIn(root, rel)
