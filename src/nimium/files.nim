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
## skips dot-folders and `nimcache`, doesn't read `.gitignore`, and stops at
## `MaxListedFiles`.
##
## `statAt`, `readTextAt` and `writeTextAt` do the same for an absolute path
## with no workspace check. They are only for files outside the workspace
## that the caller has vetted (nimsuggest's answers, see `suggest.nim`).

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
  MaxListedFiles* = 20_000
    ## `listFilesIn` stops here, and says so.
  SkippedFolders* = ["nimcache"]
    ## Never walked by `listFilesIn`, besides every folder whose name starts
    ## with a dot (`.git`, `.nimium`, ...).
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

proc resolveEntry(root, rel, what: string): string =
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

proc cmpName(a, b: string): int =
  result = cmpIgnoreCase(a, b)
  if result == 0: result = cmp(a, b)

proc listFilesIn*(root: string; maxFiles = MaxListedFiles): FileList =
  ## Every file in the workspace, for quick open. Breadth first (a folder's
  ## files by name, case insensitive, then its subfolders), so a list cut at
  ## `maxFiles` keeps the files nearest the root; `truncated` says it was
  ## cut. Folders whose name starts with a dot and `SkippedFolders` are not
  ## walked. Links to folders are not followed (no loops, nothing outside);
  ## links to files are listed when they resolve inside the workspace.
  let top = resolveInside(root, "")
  var queue = @[""]
  var head = 0
  while head < queue.len:
    let rel = queue[head]
    inc head
    var files, dirs: seq[string]
    for kind, name in walkDir(if rel.len == 0: top else: top / rel, relative = true):
      let path = if rel.len == 0: name else: rel & "/" & name
      case kind
      of pcFile: files.add name
      of pcDir:
        if not name.startsWith('.') and name notin SkippedFolders: dirs.add name
      of pcLinkToFile:
        try:
          discard resolveInside(root, path)
          files.add name
        except PathError: discard
      of pcLinkToDir: discard
    files.sort(cmpName)
    dirs.sort(cmpName)
    for name in files:
      if result.paths.len >= maxFiles:
        result.truncated = true
        return
      result.paths.add(if rel.len == 0: name else: rel & "/" & name)
    for name in dirs:
      queue.add(if rel.len == 0: name else: rel & "/" & name)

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

proc readTextIn*(root, rel: string; maxSize = MaxTextFileSize): TextFile =
  ## A UTF-8 text file. Raises `TooLargeError` above `maxSize` bytes and
  ## `BinaryFileError` for NUL bytes or invalid UTF-8.
  readTextAt(resolveInside(root, rel), rel, maxSize)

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

proc createFileIn*(root, rel: string): DirEntry =
  ## Creates an empty file (and any missing folders above it). Raises
  ## `ExistsError` when something is already there.
  let path = resolveEntry(root, rel, "create")
  checkFree(path, rel)
  createDir(path.parentDir)
  when defined(windows):
    # CREATE_NEW fails if the file appeared since the check: never truncates.
    let h = createFileW(newWideCString(path), GENERIC_WRITE, 0, nil, CREATE_NEW,
                        FILE_ATTRIBUTE_NORMAL, 0)
    if h == INVALID_HANDLE_VALUE: raiseOSError(osLastError(), rel)
    discard closeHandle(h)
  else:
    let fd = posix.open(path.cstring, O_WRONLY or O_CREAT or O_EXCL, 0o666)
    if fd < 0: raiseOSError(osLastError(), rel)
    discard posix.close(fd)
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
  when defined(windows):
    # No MOVEFILE_REPLACE_EXISTING: fails rather than overwrite.
    if moveFileExW(newWideCString(a), newWideCString(b), 0) == 0:
      raiseOSError(osLastError(), src & " -> " & dst)
  else:
    if not renameNoReplace(a, b, dst):
      # Plain rename(2), which overwrites: only `checkFree` above guards it.
      if isDir: moveDir(a, b) else: moveFile(a, b)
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

proc trashIn*(root, rel: string) =
  ## Moves a file or folder to the Recycle Bin (Windows; the Shell shows its
  ## own warning if the item is too big to be recycled) or the Trash (macOS).
  ## Not supported on Linux yet.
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
  else:
    raise newException(IOError, "moving to the trash is not supported on this platform yet")
