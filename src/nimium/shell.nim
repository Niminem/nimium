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
## path. The chat wants the path ("Reference file: <path>"), so
## `managerSelection` asks the file manager what is selected (the item being
## dragged always is): Explorer through the Shell.Application COM object
## (PowerShell, every open window and tab) plus the Desktop folders, Finder
## through AppleScript (the first time, macOS asks whether nimium's terminal
## may control Finder). Linux file managers have no such interface, so there
## the list is empty and the page asks the user to paste the path. `locate`
## then matches the dropped items against those paths by name, kind, size
## and modification time; it is pure, so `tests/tshell.nim` covers it.

import std/[os, osproc, strutils, times]
when defined(windows):
  import std/base64
import pipes

type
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

proc runCapture(exe: string; args: seq[string]; timeoutMs: int): string =
  ## stdout of `exe`, killed after `timeoutMs`; "" if it can't be started.
  var p: Process
  try:
    p = startProcess(exe, args = args, options = {poUsePath, poDaemon, poStdErrToStdOut})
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

proc fileUri(path: string): string =
  ## `file://` URI of an absolute POSIX path, every byte but [A-Za-z0-9-._~/]
  ## percent-encoded (commas too: dbus-send splits arrays on them).
  result = "file://"
  for c in path:
    if c in {'A'..'Z', 'a'..'z', '0'..'9', '-', '.', '_', '~', '/'}: result.add c
    else: result.add '%' & toHex(ord(c), 2)

proc revealPath*(path: string) =
  ## Opens the file manager with `path` (absolute) selected. Returns at once.
  when defined(windows):
    # explorer parses its own command line: `/select,"<path>"` with the path
    # quoted (spaces, commas). Windows paths can't contain `"`.
    let p = startProcess("explorer.exe /select,\"" & path & "\"", options = {poEvalCommand, poParentStreams})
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
    let p = startProcess("/bin/sh", args = ["-c", "(" & cmd & ") >/dev/null 2>&1 &"],
                         options = {poParentStreams})
    discard p.waitForExit(5000)
    p.close()
