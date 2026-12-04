## nimium/pty/conpty.nim - the PTY backend for Windows: ConPTY.
##
## A pseudo console (`CreatePseudoConsole`, Windows 10 1809 or later) runs
## conhost without a window: programs attached to it write to a console as
## usual, and conhost turns the screen into UTF-8 text and VT sequences on
## an output pipe; what we write to its input pipe arrives as key presses.
## The functions are looked up at run time, so an older Windows gets a
## PtyError instead of an exe that won't start.
##
## Pipes. Input is an anonymous pipe. Output is a named pipe whose read end
## (ours) is overlapped, so `read` can wait for output, `stop` and the
## shell's exit at once (WaitForMultipleObjects) without polling: no delay
## on typing echo, no wake-ups while idle. Conhost gets synchronous ends,
## and `close` shuts our output end before `ClosePseudoConsole`, because
## before Windows 11 24H2 that call waits until its last output was read
## and would hang with nobody reading.
##
## Starting. The shell is created with the pseudo console as a process
## attribute (STARTUPINFOEX). Its std handles are set to "invalid" with
## STARTF_USESTDHANDLES, or a parent whose own stdout is redirected (Nimium
## started by a Claude app, a service, a pipe) would hand those down and the
## shell would write past the console. No handles are inherited.
##
## Ctrl+C. Windows hands "ignore Ctrl+C" (`SetConsoleCtrlHandler(NULL,
## TRUE)`) down to child processes, and a Nimium started by something that
## set it (Git Bash, a Claude tool) would start shells where Ctrl+C does
## nothing. The first `startPty` clears it for this process.
##
## Ending. `ClosePseudoConsole` ends conhost, and every program still
## attached to it gets CTRL_CLOSE_EVENT, as when a console window closes;
## `close` waits `CloseGraceMs`, then TerminateProcess on the shell. If
## Nimium itself dies, conhost loses its pipes and ends the same way.
## Programs started into their own window (`start notepad`) live on, as
## they would after closing a real console.

import std/[os, strtabs, strutils, algorithm, monotimes, times, winlean, widestrs]
import common
export common

type
  Pty* = object
    pid*: int
    pc: Handle          # HPCON
    process: Handle
    input: Handle       # we write keys here
    output: Handle      # we read the screen here (overlapped)
    readEvent: Handle   # the overlapped read's event (manual reset)
    stopEvent: Handle   # `stop` sets it (manual reset)
    shellExited: bool   # `read` saw the shell exit; draining what's left
    exitedAt: MonoTime
    ended: bool

  StartupInfoW = object
    cb: int32
    lpReserved, lpDesktop, lpTitle: pointer
    dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars: int32
    dwFillAttribute, dwFlags: int32
    wShowWindow, cbReserved2: uint16
    lpReserved2: pointer
    hStdInput, hStdOutput, hStdError: Handle

  StartupInfoExW = object
    info: StartupInfoW
    attributeList: pointer

  ProcessInformation = object
    hProcess, hThread: Handle
    dwProcessId, dwThreadId: int32

  # COORD {SHORT X; SHORT Y} by value: 4 bytes, passed like a uint32 (X low).
  CreatePseudoConsoleFn = proc (size: uint32; input, output: Handle;
    flags: uint32; pc: ptr Handle): int32 {.stdcall, gcsafe.}
  ResizePseudoConsoleFn = proc (pc: Handle; size: uint32): int32 {.stdcall, gcsafe.}
  ClosePseudoConsoleFn = proc (pc: Handle) {.stdcall, gcsafe.}

const
  ProcThreadAttributePseudoConsole = 0x00020016
  ExtendedStartupInfoPresent = 0x00080000'i32
  CreateUnicodeEnvironment = 0x00000400'i32
  StartfUseStdHandles = 0x00000100'i32
  FileFlagFirstPipeInstance = 0x00080000'i32
  PipeRejectRemoteClients = 0x00000008'i32
  ErrorIoPending = 997'i32

proc getModuleHandleW(name: WideCString): Handle {.stdcall, dynlib: "kernel32",
  importc: "GetModuleHandleW".}
proc getProcAddr(m: Handle; name: cstring): pointer {.stdcall, dynlib: "kernel32",
  importc: "GetProcAddress".}
proc initializeProcThreadAttributeList(list: pointer; count, flags: int32;
  size: ptr csize_t): WINBOOL {.stdcall, dynlib: "kernel32",
  importc: "InitializeProcThreadAttributeList".}
proc updateProcThreadAttribute(list: pointer; flags: int32; attribute: csize_t;
  value: pointer; size: csize_t; prev, retSize: pointer): WINBOOL {.stdcall,
  dynlib: "kernel32", importc: "UpdateProcThreadAttribute".}
proc deleteProcThreadAttributeList(list: pointer) {.stdcall, dynlib: "kernel32",
  importc: "DeleteProcThreadAttributeList".}
proc createProcessW(app, cmd: WideCString; pa, ta: pointer; inherit: WINBOOL;
  flags: int32; env: pointer; cwd: WideCString; si: ptr StartupInfoExW;
  pi: ptr ProcessInformation): WINBOOL {.stdcall, dynlib: "kernel32",
  importc: "CreateProcessW".}
proc cancelIoEx(h: Handle; ov: pointer): WINBOOL {.stdcall, dynlib: "kernel32",
  importc: "CancelIoEx".}
proc setConsoleCtrlHandler(handler: pointer; add: WINBOOL): WINBOOL {.stdcall,
  dynlib: "kernel32", importc: "SetConsoleCtrlHandler".}

var
  createPC: CreatePseudoConsoleFn
  resizePC: ResizePseudoConsoleFn
  closePC: ClosePseudoConsoleFn
  pipeCount: int

proc fail(what: string) {.noreturn.} =
  raise newException(PtyError, what & ": " & osErrorMsg(osLastError()))

proc loadConPty() =
  {.cast(gcsafe).}:
    if createPC != nil: return
    let k = getModuleHandleW(newWideCString("kernel32.dll"))
    let c = getProcAddr(k, "CreatePseudoConsole")
    if c == nil:
      raise newException(PtyError, "this Windows has no ConPTY (needs Windows 10 1809 or later)")
    resizePC = cast[ResizePseudoConsoleFn](getProcAddr(k, "ResizePseudoConsole"))
    closePC = cast[ClosePseudoConsoleFn](getProcAddr(k, "ClosePseudoConsole"))
    createPC = cast[CreatePseudoConsoleFn](c)
    # "Ignore Ctrl+C" is passed down to every child; a parent that set it
    # (seen: started from Git Bash / a Claude tool) would make Ctrl+C in
    # the terminal do nothing. Nimium quits on Ctrl-C anyway.
    discard setConsoleCtrlHandler(nil, 0)

proc coord(cols, rows: int): uint32 =
  (uint32(clamp(cols, 1, 32767)) and 0xFFFF'u32) or (uint32(clamp(rows, 1, 32767)) shl 16)

proc envBlock(env: StringTableRef): seq[Utf16Char] =
  ## "K=V\0K=V\0\0" in UTF-16, sorted by name as Windows expects.
  var entries: seq[string]
  for k, v in env: entries.add k & "=" & v
  entries.sort(proc (a, b: string): int = cmpIgnoreCase(a, b))
  for e in entries:
    let wo = newWideCString(e)
    let w = toWideCString(wo)
    var i = 0
    while int16(w[i]) != 0:
      result.add w[i]
      inc i
    result.add Utf16Char(0)
  result.add Utf16Char(0)

type OsVersionInfoW = object
  size, major, minor, build, platform: uint32
  csd: array[128, uint16]

proc rtlGetVersion(info: ptr OsVersionInfoW): int32 {.stdcall, dynlib: "ntdll",
  importc: "RtlGetVersion".}

proc backendInfo*(): tuple[name: string; build: int] =
  ## ("conpty", Windows' build number): xterm.js's `windowsPty` option wants
  ## both. RtlGetVersion, since GetVersionEx lies to an exe without a manifest.
  var info = OsVersionInfoW(size: uint32(sizeof(OsVersionInfoW)))
  result = ("conpty", 0)
  if rtlGetVersion(addr info) == 0: result.build = int(info.build)

proc defaultShell*(): seq[string] =
  ## pwsh when it's on PATH, else Windows PowerShell.
  let pwsh = findExe("pwsh")
  if pwsh.len > 0: return @[pwsh, "-NoLogo"]
  @[getEnv("SystemRoot", r"C:\Windows") / r"System32\WindowsPowerShell\v1.0\powershell.exe",
    "-NoLogo"]

proc startPty*(command: openArray[string]; cwd = ""; cols = 80; rows = 24;
               env: StringTableRef = nil): Pty =
  if command.len == 0: raise newException(PtyError, "no command")
  loadConPty()
  let exe = if command[0].contains({'/', '\\'}): command[0] else: findExe(command[0])
  if exe.len == 0: raise newException(PtyError, "not found: " & command[0])

  # Input: anonymous pipe. Output: named pipe, our end overlapped.
  var sa = SECURITY_ATTRIBUTES(nLength: int32(sizeof(SECURITY_ATTRIBUTES)))
  var inRead, inWrite: Handle
  if createPipe(inRead, inWrite, sa, 0) == 0: fail("CreatePipe")
  var n: int
  {.cast(gcsafe).}:
    n = atomicInc(pipeCount)
  let name = newWideCString(r"\\.\pipe\nimium-pty-" & $getCurrentProcessId() & "-" & $n)
  let outRead = createNamedPipe(name,
    PIPE_ACCESS_INBOUND or FILE_FLAG_OVERLAPPED or FileFlagFirstPipeInstance,
    PipeRejectRemoteClients, 1, 0, 65536, 0, nil)
  if outRead == INVALID_HANDLE_VALUE:
    discard closeHandle(inRead); discard closeHandle(inWrite)
    fail("CreateNamedPipe")
  let outWrite = createFileW(name, GENERIC_WRITE, 0, nil, OPEN_EXISTING, 0, 0)
  if outWrite == INVALID_HANDLE_VALUE:
    for h in [inRead, inWrite, outRead]: discard closeHandle(h)
    fail("CreateFile (pipe)")

  var pc: Handle
  let hr = createPC(coord(cols, rows), inRead, outWrite, 0, addr pc)
  # Conhost has its own copies now.
  discard closeHandle(inRead)
  discard closeHandle(outWrite)
  if hr != 0:
    discard closeHandle(inWrite); discard closeHandle(outRead)
    raise newException(PtyError, "CreatePseudoConsole failed: 0x" & toHex(hr))

  var size: csize_t
  discard initializeProcThreadAttributeList(nil, 1, 0, addr size)
  let attrs = alloc0(int size)
  var si = StartupInfoExW(attributeList: attrs)
  si.info.cb = int32(sizeof(StartupInfoExW))
  si.info.dwFlags = StartfUseStdHandles
  si.info.hStdInput = INVALID_HANDLE_VALUE
  si.info.hStdOutput = INVALID_HANDLE_VALUE
  si.info.hStdError = INVALID_HANDLE_VALUE
  var pi: ProcessInformation
  var ok = initializeProcThreadAttributeList(attrs, 1, 0, addr size) != 0 and
    updateProcThreadAttribute(attrs, 0, csize_t(ProcThreadAttributePseudoConsole),
      cast[pointer](pc), csize_t(sizeof(Handle)), nil, nil) != 0
  if ok:
    var cmdLine = ""
    for i, a in command:
      if i > 0: cmdLine.add ' '
      cmdLine.add quoteShellWindows(if i == 0: exe else: a)
    var envW: seq[Utf16Char]
    var flags = ExtendedStartupInfoPresent
    if env != nil:
      envW = envBlock(env)
      flags = flags or CreateUnicodeEnvironment
    let cmdW = newWideCString(cmdLine)  # CreateProcessW may write to it
    var cwdW: WideCStringObj  # nil data: the shell starts in our folder
    if cwd.len > 0: cwdW = newWideCString(cwd)
    ok = createProcessW(nil, cmdW, nil, nil, 0, flags,
      (if env != nil: addr envW[0] else: nil), cwdW, addr si, addr pi) != 0
  let err = osLastError()
  deleteProcThreadAttributeList(attrs)
  dealloc(attrs)
  if not ok:
    closePC(pc)
    discard closeHandle(inWrite); discard closeHandle(outRead)
    raise newException(PtyError, "could not start " & exe & ": " & osErrorMsg(err))
  discard closeHandle(pi.hThread)

  result = Pty(pid: int(pi.dwProcessId), pc: pc, process: pi.hProcess,
    input: inWrite, output: outRead,
    readEvent: createEvent(nil, 1, 0, nil), stopEvent: createEvent(nil, 1, 0, nil))

proc read*(p: var Pty; maxBytes = 65536): string =
  if p.ended: return ""
  var buf = newString(maxBytes)
  while true:
    if waitForSingleObject(p.stopEvent, 0) == WAIT_OBJECT_0:
      p.ended = true
      return ""
    var ov = OVERLAPPED(hEvent: p.readEvent)
    var got: int32
    if readFile(p.output, addr buf[0], int32(maxBytes), addr got, addr ov) != 0:
      if got > 0:
        buf.setLen(got)
        return buf
      continue
    if getLastError() != ErrorIoPending:  # broken pipe: conhost is gone
      p.ended = true
      return ""
    var hs: WOHandleArray
    hs[0] = p.readEvent
    hs[1] = p.stopEvent
    hs[2] = p.process
    var count = 3'i32
    var timeout = INFINITE
    if p.shellExited:
      count = 2
      let left = DrainMs - int((getMonoTime() - p.exitedAt).inMilliseconds)
      timeout = int32(clamp(left, 0, QuietMs))
    let w = waitForMultipleObjects(count, addr hs, 0, timeout)
    var done: int32
    if w == WAIT_OBJECT_0:
      if getOverlappedResult(p.output, addr ov, done, 0) == 0:
        p.ended = true
        return ""
    else:
      # Stop, the shell's exit, or quiet after it: cancel the read and wait
      # for it to finish, since `ov` and `buf` live in this frame.
      discard cancelIoEx(p.output, addr ov)
      if getOverlappedResult(p.output, addr ov, done, 1) == 0: done = 0
      if done == 0:
        if w == WAIT_OBJECT_0 + 2:
          p.shellExited = true
          p.exitedAt = getMonoTime()
          continue
        p.ended = true
        return ""
    if done > 0:
      buf.setLen(done)
      return buf

proc write*(p: Pty; data: string) =
  var off = 0
  while off < data.len:
    var n: int32
    if writeFile(p.input, unsafeAddr data[off], int32(data.len - off), addr n, nil) == 0:
      fail("write")
    off += n

proc resize*(p: Pty; cols, rows: int) =
  let hr = resizePC(p.pc, coord(cols, rows))
  if hr != 0: raise newException(PtyError, "ResizePseudoConsole failed: 0x" & toHex(hr))

proc foregroundDir*(p: Pty): string =
  ## Always "": PowerShell's `cd` doesn't change its process's folder, and
  ## another process's folder can't be read without its memory. The shell
  ## reports its folder itself (terminal.nim's prompt hook, OSC 7).
  ""

proc stop*(p: Pty) =
  discard setEvent(p.stopEvent)

proc close*(p: var Pty): int =
  discard closeHandle(p.output)  # conhost's last writes fail instead of waiting for us
  closePC(p.pc)                  # CTRL_CLOSE_EVENT to everything still attached
  if waitForSingleObject(p.process, CloseGraceMs) != WAIT_OBJECT_0:
    discard terminateProcess(p.process, 1)
    discard waitForSingleObject(p.process, 1000)
  var code: int32
  result = if getExitCodeProcess(p.process, code) != 0: int(code) else: -1
  for h in [p.process, p.input, p.readEvent, p.stopEvent]: discard closeHandle(h)
  p.ended = true
