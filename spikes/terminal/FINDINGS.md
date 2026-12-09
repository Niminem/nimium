# Terminal spike: a shell in a pseudo-terminal, per OS

The PTY layer the terminal panel ([docs/terminal.md](../../docs/terminal.md))
stands on. The code has moved into Nimium (2026-12-03):
[src/nimium/pty.nim](../../src/nimium/pty.nim) is the interface (start, read, write,
resize, stop, close), and each OS has its own backend:

| OS | Backend | Status |
|---|---|---|
| Windows | [pty/conpty.nim](../../src/nimium/pty/conpty.nim): ConPTY | **All checks pass** (2026-12-03, Windows 11 build 26300, Windows PowerShell 5.1; no `pwsh` on that machine) |
| macOS | [pty/unixpty.nim](../../src/nimium/pty/unixpty.nim): `posix_openpt`, login shell | **All checks pass** (2026-12-05, macOS 13.7 Intel, zsh 5.9) |
| Linux | [pty/unixpty.nim](../../src/nimium/pty/unixpty.nim): `posix_openpt` | **`tests/tpty.nim` passes** (2026-12-09, Ubuntu 26.04, bash 5.3; the full pass's checks: CHECKS.md) |

macOS and Linux share one file because the API is the same; the few
differences are `when` branches. When an OS gets tested, getting
`tests/tpty.nim` to pass there is the first job, and this table gets its row.

```
nim r tests/tpty.nim     # also part of `nimble test`
```

[tests/tpty.nim](../../tests/tpty.nim) starts the default shell in a scratch folder and
types into it as a user would. Its checks: a command runs; the shell's
stdout is a terminal; it starts in the folder asked for; UTF-8 both ways
(`é✓日本`); colors arrive as VT sequences; resize reaches the program;
20,000 lines and a 4 MB file arrive whole; Ctrl+C stops a running program
and the shell lives on; `exit 3` ends the terminal with code 3; stop +
close (the trash button) ends the shell and a program left running in it;
a killed parent (Nimium dying) leaves nothing running. It also measures
key echo and throughput.

## Windows (ConPTY), 2026-12-03

- **Ctrl+C was dead at first.** Windows hands "ignore Ctrl+C"
  (`SetConsoleCtrlHandler(NULL, TRUE)`) down to every child process, and
  the test was started from a shell that had it set: `ping -t` ignored the
  Ctrl+C ConPTY generated. Clearing it in our process before the first
  shell starts fixed it. Nimium quits on Ctrl-C anyway, so clearing it is
  right for Nimium too; a Nimium started by a Claude app or Git Bash would
  have had the same dead Ctrl+C.
- **Redirected stdio.** The checks ran with our stdout a pipe (as when a
  Claude app starts Nimium). The shell's std handles are set to "invalid"
  with `STARTF_USESTDHANDLES` so it uses the console; with that, all output
  came through ConPTY. Not tried without it.
- **Key echo: 16 ms**, every time (10 keys, 15.7 to 16.1 ms). ConPTY paints
  at about 60 frames a second; the first bytes back after a key are often
  only a cursor hide (`ESC[?25l`), the echo follows in the next frame. The
  overlapped read itself adds nothing (no polling).
- **Throughput: 2.4 MB/s** for a 4 MB file through `cmd /c type`, so about
  40 KB per 16 ms batch at most. PowerShell's own pipeline
  (`1..20000 | % {...}`) is far slower, 0.1 MB/s: that's PowerShell, not
  the PTY.
- **Colors**: ConPTY re-encodes them. PowerShell's `Red` arrived as
  256-color `ESC[38;5;9m`, its syntax colors as `ESC[93m` and so on.
- **First output** about 450 ms after the start (Windows PowerShell 5.1).
  ConPTY opens with `ESC[?9001h` (win32-input-mode: asks the terminal to
  send keys as Windows key events), `ESC[?1004h` (focus events), a clear
  screen and an OSC 0 window title (the shell's path). xterm.js ignores
  9001 unless it's told; check its `windowsPty` option when building.
- **OSC 7** (the shell's folder, 2026-12-04, build 26300, Windows
  PowerShell 5.1): ConPTY passes it through as the shell wrote it, after
  the output written before it (a command's lines, then the next
  prompt's report). The very first one comes before ConPTY's opening
  clear screen. PowerShell's `-NoExit -EncodedCommand` runs after the
  profile, so the prompt hook in `terminal.nim` wraps a custom prompt.
- **Ending**: stop + close took about 80 ms; the shell's exit code is then
  `0xC000013A` (STATUS_CONTROL_C_EXIT, from CTRL_CLOSE_EVENT). A `ping -t`
  started with `Start-Process -NoNewWindow` (left running, attached to the
  console) ended with it. A killed parent: conhost loses its pipes and
  ends, and the shell and the ping end with it, within the 5 s the check
  allows.
- **`exit 3`**: `read` returns "" (after `QuietMs` of quiet, at most
  `DrainMs`), `close` returns 3.
- Not checked: `pwsh` (not installed here), Windows before 11 24H2, where
  `ClosePseudoConsole` waits for its last output to be read (`close` shuts
  our end of the output first so it can't hang), and Windows 10 1809's
  older ConPTY in general.

## macOS, 2026-12-05

macOS 13.7 (Intel), zsh 5.9 as a login shell (`/bin/bash` 3.2.57 for the
comparisons below). `tests/tpty.nim` passes, `tests/tterminal.nim` too.

- **Starts in the folder, as its real path.** The shell reports its folder
  as the real path: `/var/folders/…` (macOS's temp folder) comes back as
  `/private/var/folders/…`, because `/var` is a symlink and zsh only keeps
  a symlinked spelling when `PWD` already names it. Nimium's workspace is
  the real path (`expandFilename`, see `workspace` in `src/nimium.nim`),
  so its terminals start there and the test compares with the real path.
- **No LANG from a macOS app: typed UTF-8 shows as bytes.** A Nimium
  started from the Claude desktop app (also Finder, launchd) has no
  `LANG` / `LC_*`, so its shells ran in the C locale: `echo é✓日本`
  printed right, but zsh's line editor drew what was typed as
  `é?<009c><0093>…`. With `LANG=en_US.UTF-8` it's right. `terminal.nim`
  now gives the shell a UTF-8 `LANG` from the user's region setting when
  no locale is set ("Locale" in its header), as Terminal.app does.
- **zsh sends no OSC 7 by itself** (only Apple's `/etc/zshrc_Apple_Terminal`
  does, for Terminal.app), so links in lines printed before a `cd`
  counted from the shell's current folder and broke. `terminal.nim` now
  starts zsh with `ZDOTDIR` at its own startup files ("Folder" in its
  header); `tterminal` checks the reports and that the user's
  `.zshenv`, `.zprofile`, `.zshrc` and `.zlogin` still run.
- **Key echo 0.2 ms; throughput** 2.5 MB/s for 20,000 lines, 25 MB/s for
  a 4 MB file. First output about 70 ms after the start.
- **Ending: stop + close takes about 25 ms**; zsh exits with 1 (its
  read of the hung-up terminal fails), bash with 129 (SIGHUP).
- **A second SIGHUP made bash leave jobs running.** `close` used to send
  the shell its own SIGHUP right after closing the master, on top of the
  kernel's. With bash 3.2, a `sleep 300 &` then survived the trash button
  in 3 to 7 of 20 tries, whether it had run 0.2 s or 2 s; a killed parent
  (the kernel's hangup alone) left nothing, 0 of 40. Without our SIGHUP:
  0 of 40 with bash, 0 of 20 with zsh. SIGHUP first and the master closed
  after the shell exits was worse for zsh (19 of 20 jobs survived). So
  `close` relies on the kernel's hangup and sends its own SIGHUP only if
  the shell still runs 500 ms later (`HangupFallbackMs`).
- **A job closed within milliseconds of its start lives on under zsh.**
  Hung up right after `sleep 300 & echo $!` printed, the job survived 20
  of 20 times, with the trash button and with a killed parent, `zsh -f`
  too; 100 ms later, 0 of 20; with `sleep 300 & sleep 0.2; echo $!`, 0 of
  30. zsh 5.9's `killrunjobs` does SIGHUP every running job on both of
  its exits (the hangup signal and a failed terminal read), so the job
  must still have been zsh's own fork, before its `exec`: zsh's handler
  takes the signal into its queue and the `exec` drops it. No `close`
  order helps; no person closes a terminal that fast. The test's job now
  sleeps 0.2 s before printing its pid. bash and sh didn't show it.

## Linux, 2026-12-09

Ubuntu 26.04 (GNOME on Wayland, kernel 7.0, x86-64 VM), bash 5.3 as
`$SHELL`, `/bin/sh` is dash 0.5. `tests/tpty.nim` passed on its first run
with no change to the backend; `tests/tterminal.nim` too.

- **Key echo 0.8 to 1.3 ms; throughput** 2.1 to 3.2 MB/s for 20,000 lines,
  25 to 29 MB/s for a 4 MB file. First output 40 to 60 ms after the start.
- **Ending: stop + close takes about 20 ms**; the end of output is EIO, as
  expected.
- **bash loses a SIGHUP in the moment after a command line ends.** The
  trash check, and the killed-parent one, failed in about 1 run of 3:
  `sleep 300 &` lived on. Closed the instant the job's pid was printed (the
  last command of the line), the job survived 22 of 30 times; 5 ms later
  1 of 20, 20 ms and 100 ms later 0 of 20. Sending bash SIGHUP ourselves
  first, before closing the master, changed nothing (23 of 30), nor did
  waiting 100 ms after that SIGHUP before closing (21 of 30): bash itself
  drops a SIGHUP that comes before it is back at its prompt, and no order
  in `close` helps. With a program still running in front (`...; sleep
  0.3` or `sleep 30` after the pid), 0 of 20. No person closes a terminal
  within 5 ms of a command ending, so the test now waits 100 ms after the
  pid (`PromptMs`), as it waits for zsh's fork on macOS; `close` is
  unchanged.
- **dash never hangs up its jobs**: 30 of 30 `sleep 300 &` lived on after
  close. That's dash (POSIX sh has no such feature; its jobs are in their
  own process groups, so the kernel's hangup misses them), the same in any
  terminal. A user whose `$SHELL` is dash or another shell that doesn't
  pass SIGHUP on keeps such jobs after the trash button. Not handled: a
  SIGHUP to every process left in the shell's session would end them, but
  also jobs the user `disown`ed, which a real terminal leaves running.
- No zsh, fish or ksh on this machine: `tterminal`'s zsh checks skipped
  themselves (zsh is macOS's shell; on Linux it may not be there).

- Answered on Linux (2026-12-09): the end of output (EIO) and the
  `ExitCheckMs` wake-up work; the shell's folder (`foregroundDir`:
  `tcgetpgrp` on the master, then `/proc/<pid>/cwd`) passes
  `tests/tterminal.nim`'s "the shell's folder, after a cd". `ptsname`
  still needs its lock (glibc's isn't thread-safe; `ptsname_r` would do
  without it).
