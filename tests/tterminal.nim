## tests/tterminal.nim - the terminal panel's server side (src/nimium/terminal.nim):
## UTF-8 held back and cleaned, the scrollback's trim, snapshots, the
## shell's locale on macOS, and real shells started through the module
## (output through the sink, zsh's folder reports through Nimium's
## startup files, the scrollback, size and active tab for a reload, the
## tab order, kill and `exit`, shutdown).
## The PTY backends themselves are tpty.nim's.

import std/[os, strutils, strtabs, unittest, locks, monotimes, times, tables]
import ../src/nimium/terminal

type Seen = object
  output: string
  exited: bool
  code: int
  events: int

var
  seenLock: Lock
  seen: Table[int, Seen]
initLock(seenLock)

proc sink(ctx, id: int; output: string; endAt: int; exited: bool; exitCode: int) {.nimcall, gcsafe.} =
  doAssert ctx == 7
  withLock seenLock:
    {.cast(gcsafe).}:
      var s = seen.getOrDefault(id)
      s.output.add output
      doAssert endAt == utf16Len(s.output), "endAt counts the whole output"
      if exited:
        doAssert not s.exited, "a second end"
        s.exited = true
        s.code = exitCode
      inc s.events
      seen[id] = s

proc seenOf(id: int): Seen =
  withLock seenLock:
    {.cast(gcsafe).}: result = seen.getOrDefault(id)

proc plain(s: string): string =
  ## Without escape sequences, CR, LF and spaces (ConPTY moves the cursor
  ## instead of writing spaces).
  var i = 0
  while i < s.len:
    if s[i] == '\e':
      inc i
      if i < s.len and s[i] == '[':
        inc i
        while i < s.len and s[i] notin {'@'..'~'}: inc i
        inc i
      elif i < s.len and s[i] == ']':
        while i < s.len and s[i] != '\a' and not (s[i] == '\e' and i + 1 < s.len and s[i+1] == '\\'): inc i
        inc i
        if i < s.len and s[i-1] == '\e': inc i
      else: inc i
    elif s[i] in {'\r', '\n', ' '}: inc i
    else:
      result.add s[i]
      inc i

proc waitFor(cond: proc (): bool; ms = 15_000): bool =
  let until = getMonoTime() + initDuration(milliseconds = ms)
  while getMonoTime() < until:
    if cond(): return true
    sleep(20)
  cond()

const Echo = when defined(windows): "echo ('ni'+'mium-' + 'ok')" else: "echo ni''mium-ok"

suite "text":
  test "whole characters pass, an unfinished one waits":
    var buf = "a\xC3\xA9b\xE2\x9C"   # a é b, then half of ✓
    check takeUtf8(buf) == "a\xC3\xA9b"
    check buf == "\xE2\x9C"
    buf.add "\x93z"
    check takeUtf8(buf) == "\xE2\x9C\x93z"
    check buf == ""

  test "bytes that aren't UTF-8 become U+FFFD":
    var buf = "x\xE9y"             # Latin-1 é
    check takeUtf8(buf) == "x\xEF\xBF\xBDy"
    buf = "\xC0\xAF\xED\xA0\x80\xFF"  # overlong, surrogate, 0xFF
    let s = takeUtf8(buf)
    check buf == ""
    check s.count("\xEF\xBF\xBD") == 6
    buf = "\xF0\x9F\x98"           # three of an emoji's four bytes
    check takeUtf8(buf) == ""
    check buf.len == 3

  test "lengths as JavaScript counts them":
    check utf16Len("abc") == 3
    check utf16Len("é✓") == 2
    check utf16Len("\xF0\x9F\x98\x80") == 2   # an emoji: a surrogate pair

  test "scrollback is trimmed at a line start":
    var s = repeat("0123456789\n", 200)   # 2200 bytes
    trimScrollback(s, max = 1000, keep = 500)
    check s.len <= 500
    check s.len > 480
    check s.startsWith("0123456789\n")
    var one = repeat("é", 1000)            # one long line, 2000 bytes
    trimScrollback(one, max = 1000, keep = 501)
    check one.len == 500                   # from a character start
    check one.startsWith("é")

suite "snapshots":
  let root = getTempDir() / "nimium-tterminal"
  removeDir(root)
  createDir(root)

  test "named by number and minute, never overwritten":
    let at = dateTime(2026, mDec, 3, 14, 30, 5, zone = local())
    check writeSnapshot(root, 2, "one\n", at) == ".nimium/terminals/2-1430.txt"
    check writeSnapshot(root, 2, "two\n", at) == ".nimium/terminals/2-1430-2.txt"
    check readFile(root / ".nimium/terminals/2-1430.txt") == "one\n"
    clearSnapshots(root)
    check not dirExists(root / ".nimium/terminals")

  removeDir(root)

suite "locale":
  test "a UTF-8 locale macOS has, else en_US.UTF-8":
    check utf8Lang("") == "en_US.UTF-8"
    check utf8Lang("en") == "en_US.UTF-8"        # no region
    check utf8Lang("xx_YY") == "en_US.UTF-8"     # no such locale
    when defined(macosx):
      check utf8Lang("en_GB") == "en_GB.UTF-8"
      check utf8Lang("de_DE@rg=chzzzz") == "de_DE.UTF-8"
      check utf8Lang("zh-Hans_CN") == "zh_CN.UTF-8"

  test "LANG only where no locale is set, only on macOS":
    var env = newStringTable(modeCaseSensitive)
    addLocale(env)
    when defined(macosx):
      check env.getOrDefault("LANG").endsWith(".UTF-8")
    else:
      check not env.hasKey("LANG")
    for (k, v) in [("LANG", "C"), ("LC_ALL", "fr_FR.UTF-8"), ("LC_CTYPE", "UTF-8")]:
      env = newStringTable(modeCaseSensitive)
      env[k] = v
      addLocale(env)
      check env[k] == v
      check k == "LANG" or not env.hasKey("LANG")

suite "shells":
  let dir = getTempDir() / "nimium-tterminal-ws"
  createDir(dir)

  test "a shell started without a locale gets UTF-8 (macOS)":
    when defined(macosx):
      var saved: seq[(string, string)]
      for k in ["LANG", "LC_ALL", "LC_CTYPE"]:
        if existsEnv(k): saved.add (k, getEnv(k))
        delEnv(k)
      let t = startTerminal(dir, 120, 30, sink, ctx = 7)
      for (k, v) in saved: putEnv(k, v)
      check waitFor(proc (): bool = seenOf(t.id).output.len > 0)
      writeTerminal(t.id, "locale charmap\r")
      check waitFor(proc (): bool = "UTF-8" in plain(seenOf(t.id).output))
      killTerminal(t.id)
      check waitFor(proc (): bool = seenOf(t.id).exited)

  test "the shell's folder, after a cd":
    createDir(dir / "sub 100%")
    let t = startTerminal(dir, 120, 30, sink, ctx = 7)
    proc reports(): seq[string] =
      ## The folders in the terminal's OSC 7 reports so far.
      for part in seenOf(t.id).output.split("\e]7;")[1..^1]:
        let stop = part.find("\e\\")
        if stop >= 0: result.add part[0 ..< stop]
    when defined(windows):
      # PowerShell's prompt hook, after each prompt.
      let start = "file://localhost/" & dir.replace('\\', '/')
      check waitFor(proc (): bool = reports().len >= 1)
      check reports()[0].cmpIgnoreCase(start) == 0
      writeTerminal(t.id, "cd 'sub 100%'\r")
      check waitFor(proc (): bool = reports().len >= 2)
      check reports()[^1].cmpIgnoreCase(start & "/sub 100%25") == 0
      writeTerminal(t.id, "cd HKCU:\\\r")   # not a folder: an empty report
      check waitFor(proc (): bool = reports().len >= 3)
      check reports()[^1] == ""
      check shellDir(t.id) == ""
    else:
      # The OS's answer, for any shell.
      check waitFor(proc (): bool = seenOf(t.id).output.len > 0)
      check waitFor(proc (): bool = sameFile(shellDir(t.id), dir))
      writeTerminal(t.id, "cd 'sub 100%'\r")
      check waitFor(proc (): bool = sameFile(shellDir(t.id), dir / "sub 100%"))
    killTerminal(t.id)
    check waitFor(proc (): bool = seenOf(t.id).exited)

  test "zsh reports its folder and runs the user's startup files":
    let zsh = findExe("zsh")
    if zsh.len > 0:   # macOS's shell; Linux may not have it
      let user = dir / "zdot"
      createDir(user)
      # HISTFILE in Nimium's folder, as macOS's /etc/zshrc sets it from ZDOTDIR.
      let ours = dir / ".nimium" / "zsh"
      for (name, line) in [(".zshenv", "export NIMIUM_T_ENV=e\nHISTFILE='" & ours & "/.zsh_history'"),
                           (".zprofile", "NIMIUM_T_PROFILE=p"),
                           (".zshrc", "NIMIUM_T_RC=r"), (".zlogin", "NIMIUM_T_LOGIN=l")]:
        writeFile(user / name, line & "\n")
      let saved = getEnv("ZDOTDIR")
      let had = existsEnv("ZDOTDIR")
      for (args, userDir, want) in [(@[zsh, "-l"], user, "eprl"), (@[zsh], user, "er"),
                                    (@[zsh, "-l"], "", "")]:
        if userDir.len > 0: putEnv("ZDOTDIR", userDir) else: delEnv("ZDOTDIR")
        let t = startTerminal(dir, 120, 30, sink, ctx = 7, command = args)
        if had: putEnv("ZDOTDIR", saved) else: delEnv("ZDOTDIR")
        proc reports(): seq[string] =
          for part in seenOf(t.id).output.split("\e]7;")[1..^1]:
            let stop = part.find("\e\\")
            if stop >= 0: result.add part[0 ..< stop]
        proc dirOf(report: string): string =
          report.replace("file://localhost", "").replace("%25", "%")
        check waitFor(proc (): bool = reports().len >= 1)
        check sameFile(dirOf(reports()[0]), dir)
        writeTerminal(t.id, "cd 'sub 100%'\r")
        check waitFor(proc (): bool = reports().len >= 2)
        check sameFile(dirOf(reports()[^1]), dir / "sub 100%")
        # A `cd` reports at once, before the output after it in the same
        # line; one in a subshell or a `$(...)` doesn't (nor lands in its output).
        writeTerminal(t.id, "cd ..; echo nimium-$((6*7)); v=$(cd 'sub 100%'; echo x); (cd 'sub 100%'); echo \"<$v>\"\r")
        check waitFor(proc (): bool = "<x>" in seenOf(t.id).output)
        block:
          let o = seenOf(t.id).output
          let i = o.find("nimium-42")
          let j = o.find("<x>")
          check i >= 0 and j > i
          let last = o[0 ..< i].rfind("\e]7;")
          check last >= 0
          check sameFile(dirOf(o[last + 4 ..< o.find("\e\\", last)]), dir)
          check "\e]7;" notin o[i ..< j]
        # The user's files ran, their ZDOTDIR is back for shells started
        # inside, and the history is theirs, not in Nimium's folder.
        writeTerminal(t.id, "echo \"<$NIMIUM_T_ENV$NIMIUM_T_PROFILE$NIMIUM_T_RC$NIMIUM_T_LOGIN|$ZDOTDIR|${NIMIUM_ZDOTDIR-none}>\"\r")
        let want2 = "<" & want & "|" & userDir & "|none>"
        check waitFor(proc (): bool = want2 in plain(seenOf(t.id).output))
        proc histfile(): string =   # what `echo "[hist:$HISTFILE]"` printed, or "$"
          let o = plain(seenOf(t.id).output)
          let at = o.rfind("[hist:") + 6
          let stop = o.find("]", at)
          if at < 6 or stop < 0: "$" else: o[at ..< stop]
        writeTerminal(t.id, "echo \"[hist:$HISTFILE]\"\r")
        check waitFor(proc (): bool = not histfile().startsWith("$"))
        check not histfile().startsWith(ours)
        if userDir.len > 0: check histfile() == userDir / ".zsh_history"
        killTerminal(t.id)
        check waitFor(proc (): bool = seenOf(t.id).exited)
      check readFile(dir / ".nimium/zsh/.zshrc") == ZshHook[2][1]

  test "bash reports its folder and runs the user's .bashrc":
    when not defined(windows):   # Linux's shell; macOS has bash 3.2 (the joined PROMPT_COMMAND)
      let bash = findExe("bash")
      if bash.len > 0:
        let home = dir / "bhome"
        createDir(home)
        writeFile(home / ".bashrc",
          "NIMIUM_T_RC=r\nPROMPT_COMMAND='NIMIUM_T_PC=$((NIMIUM_T_PC+1))'\n")
        let savedHome = getEnv("HOME")
        let vte = getEnv("VTE_VERSION")   # Ubuntu's own hook would report too
        putEnv("HOME", home)
        delEnv("VTE_VERSION")
        let t = startTerminal(dir, 120, 30, sink, ctx = 7, command = @[bash])
        putEnv("HOME", savedHome)
        if vte.len > 0: putEnv("VTE_VERSION", vte)
        proc reports(): seq[string] =
          for part in seenOf(t.id).output.split("\e]7;")[1..^1]:
            let stop = part.find("\e\\")
            if stop >= 0: result.add part[0 ..< stop]
        proc dirOf(report: string): string =
          report.replace("file://localhost", "").replace("%25", "%")
        check waitFor(proc (): bool = reports().len >= 1)
        check sameFile(dirOf(reports()[0]), dir)
        writeTerminal(t.id, "cd 'sub 100%'\r")
        check waitFor(proc (): bool = reports().len >= 2)
        check sameFile(dirOf(reports()[^1]), dir / "sub 100%")
        # The user's .bashrc ran, their PROMPT_COMMAND still runs, and
        # the history is theirs.
        writeTerminal(t.id, "echo \"<$NIMIUM_T_RC|${NIMIUM_T_PC:+pc}|$HISTFILE>\"\r")
        let want = "<r|pc|" & home / ".bash_history" & ">"
        check waitFor(proc (): bool = want in plain(seenOf(t.id).output))
        # A bash started inside is plain: no report at its prompts.
        writeTerminal(t.id, "bash\r")
        writeTerminal(t.id, "echo inner-$((6*7))\r")
        check waitFor(proc (): bool = "inner-42" in seenOf(t.id).output)
        writeTerminal(t.id, "echo inner-$((6*8))\r")
        check waitFor(proc (): bool = "inner-48" in seenOf(t.id).output)
        block:
          let o = seenOf(t.id).output
          check "\e]7;" notin o[o.find("inner-42") .. ^1]
        writeTerminal(t.id, "exit\r")
        writeTerminal(t.id, "echo outer-$((6*9))\r")
        check waitFor(proc (): bool = "outer-54" in seenOf(t.id).output)
        check waitFor(proc (): bool =
          let o = seenOf(t.id).output
          "\e]7;" in o[o.find("outer-54") .. ^1])
        killTerminal(t.id)
        check waitFor(proc (): bool = seenOf(t.id).exited)
        check readFile(dir / ".nimium/bash/bashrc") == BashHook

  test "output, scrollback, order, kill, exit":
    let a = startTerminal(dir, 120, 30, sink, ctx = 7)
    let b = startTerminal(dir, 120, 30, sink, ctx = 7)
    check a.title == "Terminal 1"
    check b.title == "Terminal 2"
    check waitFor(proc (): bool = seenOf(a.id).output.len > 0)
    writeTerminal(a.id, Echo & "\r")
    check waitFor(proc (): bool = "nimium-ok" in plain(seenOf(a.id).output))

    # What a reloaded page gets.
    var list = listTerminals()
    check list.len == 2
    check list[0].id == a.id
    check "nimium-ok" in plain(list[0].scrollback)
    check list[0].endAt == utf16Len(list[0].scrollback)   # nothing trimmed yet
    check list[0].cols == 120 and list[0].rows == 30
    arrangeTerminals(@[b.id, a.id])
    list = listTerminals()
    check list[0].id == b.id and list[1].id == a.id
    resizeTerminal(a.id, 100, 20)
    activateTerminal(a.id)
    list = listTerminals()
    check list[1].cols == 100 and list[1].rows == 20   # replayed at this size
    check list[1].active and not list[0].active

    # The trash button; then the lowest free number again.
    killTerminal(b.id)
    check waitFor(proc (): bool = seenOf(b.id).exited)
    check listTerminals().len == 1
    expect TerminalError: writeTerminal(b.id, "x")
    let c = startTerminal(dir, 80, 24, sink, ctx = 7)
    check c.title == "Terminal 2"
    check c.id != b.id

    # A shell's own exit.
    writeTerminal(a.id, "exit 3\r")
    check waitFor(proc (): bool = seenOf(a.id).exited)
    check seenOf(a.id).code == 3

    # Shutdown ends the rest.
    let t0 = getMonoTime()
    stopTerminals()
    check (getMonoTime() - t0).inMilliseconds < 5000
    check listTerminals().len == 0
    expect TerminalError: discard startTerminal(dir, 80, 24, sink, ctx = 7)

  try: removeDir(dir)   # a shell that just ended may still hold it on Windows
  except OSError: discard
