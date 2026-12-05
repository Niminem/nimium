## shell.nim - the OS's file manager: Reveal, and where a dropped file came from.
##
## `revealPath` shows a file or folder in Explorer (`explorer.exe /select,`),
## Finder (`open -R`) or the Linux file manager (D-Bus
## `org.freedesktop.FileManager1.ShowItems`, which Nautilus, Dolphin, Nemo
## and others implement; `xdg-open` on the parent folder when that fails).
## It is started detached and never waited for: Explorer exits with 1 even
## when it worked, and on POSIX a `sh -c '... &'` that exits at once leaves
## the file manager to init, so no zombie is left behind.
##
## Chrome gives a page the name, size and date of a dropped file, never its
## path. The chat wants the path ("(Reference: <path>)"), so
## `managerSelection` asks the file manager what is selected (the item being
## dragged always is): Explorer through the Shell.Application COM object
## (PowerShell, every open window and tab) plus the Desktop folders, Finder
## through AppleScript (the first time, macOS asks whether Nimium's terminal
## may control Finder). Linux file managers have no such interface, so there
## the list is empty and the page asks the user to paste the path. `locate`
## then matches the dropped items against those paths by name, kind, size
## and modification time; it is pure, so `tests/tshell.nim` covers it.
##
## `openWithDefault` opens a file with the OS's default app, as a
## double-click in the file manager does: `ShellExecuteExW` with the type's
## default verb on Windows (no shell, so nothing to quote: `&`, `^`, `%`
## are plain characters; a type with no app gets Windows' own "How do you
## want to open this file?" picker, the `openas` verb), `open` on macOS,
## `xdg-open` on Linux. Files only: a folder would open in the file
## manager, which is Reveal's job. It works the same on every OS; a
## Windows-only Open With… picker was ruled out. `defaultAppTarget`
## resolves the workspace path (`resolveInside`, so a link counts only if
## its target is in the workspace too) and refuses folders.
##
## Opening a program or a script with its default app runs it, so Nimium
## never does that unasked: `runsWhenOpened` names the files that may run
## (one extension list on every OS, `RunExtensions`, plus `PATHEXT` on
## Windows and any execute bit on macOS and Linux) and the page asks the
## user first. Some of them only open in an editor on a given machine
## (`.js`, `.py`): asking costs a click, running something by surprise
## costs more.
##
## On POSIX the opener runs in an orphaned subshell that prints its exit
## code. Nimium waits up to `OpenWaitMs` for it, so a missing `xdg-open` or
## a type with no app is reported (`openFailure`), and otherwise moves on
## (the generic `xdg-open` waits for the app to exit) without leaving a
## zombie behind. `tests/tshell.nim` drives that with a fake opener.

import std/[os, osproc, strutils, times]
when defined(windows):
  import std/[base64, widestrs, winlean]
import files, pipes, spawn

type
  OpenError* = object of CatchableError
    ## The OS could not open a file with its default app.

  DroppedItem* = object
    ## What the page knows about a dropped item.
    name*: string
    isDir*: bool
    size*: int64      ## files only
    mtime*: float     ## seconds since the epoch, files only; 0 = unknown

const
  SelectionTimeoutMs* = when defined(macosx): 20_000 else: 10_000
    ## The first AppleScript call waits for the user to answer macOS's
    ## automation prompt.
  MtimeSlack = 2.0
    ## FAT and some network drives keep times to 2 s.

proc sameName(a, b: string): bool =
  when defined(windows) or defined(macosx): cmpIgnoreCase(a, b) == 0
  else: a == b

proc matches*(path: string; item: DroppedItem): bool =
  ## Whether `path` is plausibly the dropped `item`.
  if not sameName(path.extractFilename, item.name): return false
  if item.isDir: return dirExists(path)
  if not fileExists(path): return false
  let info = try: getFileInfo(path) except OSError: return false
  if info.size != item.size: return false
  item.mtime <= 0 or abs(info.lastWriteTime.toUnixFloat - item.mtime) <= MtimeSlack

proc locate*(items: seq[DroppedItem]; selected, folders: seq[string]): seq[string] =
  ## For each item, the first of `selected` (paths the file manager has
  ## selected) or `folders / item.name` (the Desktop) that matches it, else "".
  for item in items:
    var found = ""
    for p in selected:
      let path = p.strip(leading = false, chars = {'/', '\\'})
      if path.len > 0 and path.matches(item):
        found = path
        break
    if found.len == 0:
      for dir in folders:
        if dir.len > 0 and (dir / item.name).matches(item):
          found = dir / item.name
          break
    result.add found

when defined(windows) or defined(macosx):
  proc runCapture(exe: string; args: seq[string]; timeoutMs: int): string =
    ## stdout of `exe`, killed after `timeoutMs`; "" if it can't be started.
    ## Windows and macOS only: asking the file manager for its selection.
    var p: Process
    try:
      p = startChild(exe, args = args, options = {poUsePath, poDaemon, poStdErrToStdOut})
    except OSError:
      return ""
    defer: p.close()
    let deadline = epochTime() + timeoutMs / 1000
    while true:
      let (data, eof) = p.readAvailable(50)
      result.add data
      if eof: break
      if epochTime() > deadline:
        p.kill()
        break
    discard p.waitForExit(1000)

when defined(windows):
  const SelectionScript = """
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$sh = New-Object -ComObject Shell.Application
foreach ($w in @($sh.Windows())) {
  try { foreach ($i in @($w.Document.SelectedItems())) { "S`t" + $i.Path } } catch {}
}
"D`t" + [Environment]::GetFolderPath('Desktop')
"D`t" + [Environment]::GetFolderPath('CommonDesktopDirectory')
"""

  proc encodedCommand(script: string): string =
    ## PowerShell's `-EncodedCommand`: base64 of UTF-16LE, so no quoting.
    ## `script` is ASCII.
    var bytes = newStringOfCap(script.len * 2)
    for c in script:
      bytes.add c
      bytes.add char(0)
    encode(bytes)
elif defined(macosx):
  const SelectionScript = [
    "set out to \"\"",
    "tell application \"Finder\" to set sel to selection as alias list",
    "repeat with i in sel",
    "  set out to out & \"S\" & tab & POSIX path of i & linefeed",
    "end repeat",
    "return out"]

proc managerSelection*(timeoutMs = SelectionTimeoutMs): tuple[selected, folders: seq[string]] =
  ## The paths selected in the file manager's windows, and folders (the
  ## Desktop) whose files count as selected too. Empty on Linux and when
  ## the file manager can't be asked.
  var output = ""
  when defined(windows):
    output = runCapture("powershell.exe", @["-NoProfile", "-NonInteractive",
      "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodedCommand(SelectionScript)], timeoutMs)
  elif defined(macosx):
    var args: seq[string]
    for line in SelectionScript: args.add ["-e", line]
    output = runCapture("osascript", args, timeoutMs)
    result.folders.add getHomeDir() / "Desktop"
  for line in output.splitLines:
    let line = line.strip(leading = false, chars = {'\r'})
    if line.len < 3 or line[1] != '\t': continue
    case line[0]
    of 'S': result.selected.add line[2 .. ^1]
    of 'D': result.folders.add line[2 .. ^1]
    else: discard

when not defined(windows) and not defined(macosx):
  proc fileUri(path: string): string =
    ## `file://` URI of an absolute POSIX path, every byte but [A-Za-z0-9-._~/]
    ## percent-encoded (commas too: dbus-send splits arrays on them). Linux
    ## only: Reveal's D-Bus call.
    result = "file://"
    for c in path:
      if c in {'A'..'Z', 'a'..'z', '0'..'9', '-', '.', '_', '~', '/'}: result.add c
      else: result.add '%' & toHex(ord(c), 2)

proc revealPath*(path: string) =
  ## Opens the file manager with `path` (absolute) selected. Returns at once.
  when defined(windows):
    # explorer parses its own command line: `/select,"<path>"` with the path
    # quoted (spaces, commas). Windows paths can't contain `"`.
    let p = startChild("explorer.exe /select,\"" & path & "\"", options = {poEvalCommand, poParentStreams})
    p.close()
  else:
    let cmd =
      when defined(macosx):
        "open -R " & quoteShell(path)
      else:
        "dbus-send --session --print-reply --dest=org.freedesktop.FileManager1 " &
          "--type=method_call /org/freedesktop/FileManager1 " &
          "org.freedesktop.FileManager1.ShowItems " &
          quoteShell("array:string:" & fileUri(path)) & " string: || xdg-open " &
          quoteShell(path.parentDir)
    let p = startChild("/bin/sh", args = ["-c", "(" & cmd & ") >/dev/null 2>&1 &"],
                         options = {poParentStreams})
    discard p.waitForExit(5000)
    p.close()

# --- Open with Default App ----------------------------------------------------------

const
  RunExtensions* = [
    # Windows: programs, installers, shortcuts and what Windows Script Host runs
    ".exe", ".com", ".bat", ".cmd", ".ps1", ".vbs", ".vbe", ".js", ".jse", ".wsf",
    ".wsh", ".msc", ".msi", ".msp", ".scr", ".pif", ".cpl", ".hta", ".reg", ".inf",
    ".lnk", ".url", ".scf", ".appref-ms", ".application",
    # macOS and Linux: scripts and packages
    ".command", ".tool", ".sh", ".bash", ".zsh", ".csh", ".ksh", ".fish", ".run",
    ".appimage", ".desktop", ".pkg", ".mpkg", ".workflow", ".scpt", ".applescript",
    ".terminal",
    # interpreters a machine may have associated
    ".py", ".pyw", ".pl", ".rb", ".jar"]
    ## Lower case. Files that may run when opened with their default app.
  OpenWaitMs* = 3000
    ## POSIX: how long to wait for the opener's exit code.

proc runsWhenOpened*(path: string): bool =
  ## Whether opening the file `path` with its default app may run it
  ## (see the module header). The page asks before opening such a file.
  let ext = path.splitFile.ext.toLowerAscii
  if ext in RunExtensions: return true
  when defined(windows):
    if ext.len > 0:
      for e in getEnv("PATHEXT").split(';'):
        if cmpIgnoreCase(e.strip, ext) == 0: return true
  else:
    let perms = try: getFilePermissions(path) except OSError: {}
    if perms * {fpUserExec, fpGroupExec, fpOthersExec} != {}: return true

proc defaultAppTarget*(root, rel: string): string =
  ## The absolute path of the workspace file `rel` to open with its default
  ## app. Raises `PathError` outside the workspace (a link whose target is
  ## outside too) and `OpenError` for folders and missing files. Messages
  ## don't name the file: the page does.
  result = resolveInside(root, rel)
  if dirExists(result):
    raise newException(OpenError, "it is a folder; only files open with their default app.")
  if not fileExists(result):
    raise newException(OpenError, "no such file.")

proc openFailure*(opener: string; code: int): string =
  ## The message for a POSIX opener (`open`, `xdg-open`) that exited with
  ## `code`.
  let tool = opener.extractFilename
  if code == 127:
    result = tool & " was not found"
    if tool == "xdg-open": result.add " (it comes with xdg-utils)"
    result.add "."
  elif tool == "xdg-open" and code == 3:
    result = "xdg-open found no tool to open files with (is a desktop environment set up?)."
  elif (tool == "xdg-open" and code == 4) or (tool == "open" and code == 1):
    result = "no default app is set for this type of file."
  else:
    result = tool & " failed (exit code " & $code & ")."

when defined(windows):
  type ShellExecuteInfoW = object
    cbSize: uint32
    fMask: uint32
    hwnd: Handle
    lpVerb, lpFile, lpParameters, lpDirectory: WideCString
    nShow: int32
    hInstApp: Handle
    lpIDList: pointer
    lpClass: WideCString
    hkeyClass: Handle
    dwHotKey: uint32
    hIconOrMonitor: Handle
    hProcess: Handle

  proc shellExecuteExW(info: ptr ShellExecuteInfoW): WINBOOL
    {.stdcall, dynlib: "shell32", importc: "ShellExecuteExW".}
  proc coInitializeEx(reserved: pointer; coInit: uint32): int32
    {.stdcall, dynlib: "ole32", importc: "CoInitializeEx".}
  proc coUninitialize() {.stdcall, dynlib: "ole32", importc: "CoUninitialize".}

  const
    SeeMaskNoAsync = 0x100'u32       # return only once the launch is done (a pool thread)
    SeeMaskFlagNoUi = 0x400'u32      # errors come back to us, not as a message box
    CoinitApartmentThreaded = 0x2'u32
    CoinitDisableOle1Dde = 0x4'u32
    SwShowNormal = 1'i32
    ErrorNoAssociation = 1155'i32
    ErrorCancelled = 1223'i32        # the user said no (UAC, the picker)

  proc shellExecute(verb, path: string; mask: uint32): int32 =
    ## 0, or the Windows error code. `verb` "" is the type's default verb,
    ## what a double-click runs.
    let wverb = newWideCString(verb)
    let wpath = newWideCString(path)
    let wdir = newWideCString(path.parentDir)
    var info = ShellExecuteInfoW(fMask: mask, nShow: SwShowNormal)
    info.cbSize = uint32(sizeof(info))
    info.lpFile = wpath
    info.lpDirectory = wdir
    if verb.len > 0: info.lpVerb = wverb
    if shellExecuteExW(addr info) != 0: 0'i32 else: getLastError()

else:
  proc runOpener*(opener, path: string; waitMs = OpenWaitMs) =
    ## Runs `opener path` in an orphaned subshell that prints its exit code;
    ## raises `OpenError` if that is not 0 within `waitMs`. Returns as soon
    ## as the opener succeeded, or after `waitMs` if it is still running.
    const script = "( \"$0\" \"$1\" </dev/null >/dev/null 2>&1; echo \"$?\" ) &"
    var p: Process
    try:
      p = startChild("/bin/sh", args = ["-c", script, opener, path], options = {})
    except OSError as e:
      raise newException(OpenError, "could not start " & opener & ": " & e.msg)
    defer: p.close()
    discard p.waitForExit(5000)  # the outer sh, which exits at once
    var output = ""
    let deadline = epochTime() + waitMs / 1000
    while '\n' notin output and epochTime() < deadline:
      let (data, eof) = p.readAvailable(50)
      output.add data
      if eof: break
    let code = try: parseInt(output.strip) except ValueError: 0  # still running
    if code != 0:
      raise newException(OpenError, openFailure(opener, code))

proc openWithDefault*(path: string) =
  ## Opens the file `path` (absolute) with the OS's default app, without
  ## waiting for the app. Raises `OpenError` when the OS reports a failure.
  ## Callers check `runsWhenOpened` first.
  when defined(windows):
    let hr = coInitializeEx(nil, CoinitApartmentThreaded or CoinitDisableOle1Dde)
    defer:
      if hr >= 0: coUninitialize()
    var err = shellExecute("", path, SeeMaskNoAsync or SeeMaskFlagNoUi)
    if err == ErrorNoAssociation:
      err = shellExecute("openas", path, SeeMaskNoAsync)
    if err != 0 and err != ErrorCancelled:
      raise newException(OpenError, osErrorMsg(OSErrorCode(err)).strip)
  elif defined(macosx):
    runOpener("open", path)
  else:
    runOpener("xdg-open", path)
