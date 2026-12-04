## nimium/pty.nim - a program (a shell) in a pseudo-terminal: one
## interface, one backend per OS.
##
## Every OS has its own code for this, and only this module knows which:
##
## - Windows: `pty/conpty.nim`, ConPTY (Windows 10 1809 or later).
## - macOS and Linux: `pty/unixpty.nim`, `posix_openpt`. The two share one
##   file because the API is the same; the differences (the login shell on
##   macOS, the end of output) are `when` branches inside. Split it if they
##   grow.
##
## Each backend is checked on its own OS (`tests/tpty.nim`;
## `spikes/terminal/FINDINGS.md` says what passed where). The terminal panel
## (`terminal.nim`) is built on it. The rest of Nimium sees only this interface:
##
##   startPty(command, cwd, cols, rows, env): Pty
##       Starts `command` (`defaultShell()` for a shell) in a new
##       pseudo-terminal. `env` nil: this process's environment.
##   read(p): string
##       Blocks until the terminal has output: raw bytes, UTF-8 text and VT
##       escape sequences, for xterm.js as they are. A UTF-8 character can
##       be split across two reads. "" once the terminal is over: the shell
##       exited and its last output was read, or `stop` was called. One
##       thread reads.
##   write(p, data)
##       Keys and pastes, as a terminal sends them ("\r" for Enter, "\x03"
##       for Ctrl+C).
##   resize(p, cols, rows)
##   stop(p)
##       Wakes a blocked `read`, which then returns "". Any thread.
##   close(p): int
##       After `read` returned "": ends whatever still runs in the terminal
##       (as closing a terminal window does), frees it, returns the shell's
##       exit code.
##   p.pid
##       The shell's process id.
##   foregroundDir(p): string
##       The current folder of what runs in the terminal's foreground (the
##       shell, at its prompt), or "": always "" on Windows, where the shell
##       reports it itself (terminal.nim).
##   backendInfo(): (name, build)
##       "conpty" and Windows' build number, or "unix" and 0: the page's
##       xterm.js handles ConPTY's output a little differently.
##
## So trashing a terminal is `stop`, and the reader thread, seeing "", calls
## `close`; a shell that exits by itself ends the same way.

when defined(windows):
  import pty/conpty
  export conpty
else:
  import pty/unixpty
  export unixpty
