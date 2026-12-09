# Terminal: decisions

What the user decided for the terminal panel, with dates and reasons.
Read this before you change or plan anything here, so a choice the user
already made isn't undone or proposed again. How the code does it will be
in each module's header comment. The rules for every session in
CLAUDE.md's Product decisions apply here too.

Add new decisions here, dated. Anything that rules something out also gets
a line in CLAUDE.md's "Ruled out or left for later".

Status (2026-12-03): built and checked on Windows, in the Claude desktop
browser pane (CHECKS.md has what still needs a pass by hand in Chrome).
The code: `src/nimium/pty.nim` and `pty/` (one backend per OS), the
shells in `src/nimium/terminal.nim`, the exposed `terminal*` procs in
`src/nimium.nim`, the page's `src/web/terminal.js`, the bottom panel in
`layout.js`, xterm.js from `tools/xterm/`; tests in `tests/tpty.nim` and
`tests/tterminal.nim`. The macOS and Linux backend passes on both
(macOS 2026-12-05, Linux 2026-12-09;
[spikes/terminal/FINDINGS.md](../spikes/terminal/FINDINGS.md)), and the
terminals passed each OS's full pass in Chrome (CHECKS.md).

## Decisions

- **A terminal instead of a build/run panel** (decided 2026-12-03). Real
  terminals in the page, one or several, as in VS Code and Cursor, take
  the place of the planned Build / Run / Stop panel. The user works on
  many projects in many ways (nimble tasks, `config.nims`, custom flags,
  several entry files), so a Build button would guess wrong; a terminal
  runs whatever they run, and covers `nimble test`, git, a dev server and
  `claude` too, so they don't leave Nimium for those.
- **No Build / Run button at all** (decided 2026-12-03), not even one that
  types `nim r <file>` into a terminal. Per-project commands bound to
  keys (a `.nimium` file in the project, say) may be discussed later as
  their own idea.
- **A real pseudo-terminal, never pipes.** With pipes there is no prompt,
  no colors, no line editing, and interactive programs hang or misbehave.
  The shell runs in a PTY: ConPTY on Windows (`CreatePseudoConsole`,
  Windows 10 1809 or later), `posix_openpt` on macOS and Linux.
- **Each OS has its own PTY code behind one interface** (decided
  2026-12-03). The rest of Nimium (sessions, scrollback, the page) sees
  only that interface (`pty.nim`): start a program in a PTY, read, write,
  resize, stop, close. Windows has its own backend (`pty/conpty.nim`,
  ConPTY); macOS and Linux have theirs (one POSIX file today,
  `pty/unixpty.nim`, since the API is the same and the differences are a
  few `when` branches; split it if they grow). **Each OS's backend is
  built and checked on that OS**: Windows now, and getting the PTY
  working is the first job when macOS and Linux are tested. The spike's [FINDINGS.md](../spikes/terminal/FINDINGS.md)
  says what each backend does and what was checked where.
- **The page uses xterm.js** (MIT), vendored like CodeMirror and Mermaid,
  with a `tools/` folder to rebuild it. No terminal emulator of our own.
- **The bottom panel** (decided 2026-12-03). The status bar reads `✕ 0 ⚠ 0
  · [terminal icon]`: the problems counts, a dot, then a terminal button.
  The area under the editor is one slot that shows either Problems or the
  terminals:
  - a click on an icon shows its view; a click on the icon of the view
    already showing hides the panel;
  - both views share one height and one splitter; layout.json keeps which
    view was showing, and the height;
  - the terminal view has a thin header: one tab per terminal (Terminal 1,
    Terminal 2, ...; tabs dragged along it like the other tab bars), a
    **+** for a new one, and a trash button that kills one.
- **Hiding never kills.** A terminal keeps running while the panel is
  hidden or shows Problems, until the trash button, or Nimium shuts down
  (the power button, Ctrl-C, a closed terminal). A shell that exits by
  itself (`exit`) closes its tab, as in VS Code.
- **Ctrl+\` opens and closes the terminal** (decided 2026-12-03; VS Code's
  key). Ctrl+T can't be used: Chrome keeps Ctrl+T, Ctrl+N and Ctrl+W for
  itself in a normal tab and the page never sees them. Literal Ctrl on
  every platform, like Ctrl+Space. Hidden: Ctrl+\` shows the terminal and
  focuses it (and starts a shell when there is none); focus in the
  terminal: it hides the panel; panel showing, focus elsewhere: the
  focus goes back to the terminal. Matched by `e.code` ("Backquote"), so
  keyboard layouts where \` is elsewhere still work.
- **Shells survive a page reload**, like chats: they live in the Nimium
  process. Each terminal keeps its recent output on the server (about
  1 MB) and the page replays it after a reload, since pushes sent while the
  page reconnects are lost. They don't survive a Nimium restart.
- **Which shell**: on Windows `pwsh` when it's on PATH, else Windows
  PowerShell; on macOS the user's `$SHELL` as a login shell (so a Nimium
  started from Finder still gets the PATH from `.zprofile`), else zsh;
  on Linux `$SHELL`, else bash, else sh. Each starts in the workspace
  folder, with the chats' environment (`childEnv`: a `claude` run in the
  terminal uses the user's own login), plus `TERM=xterm-256color` on
  macOS and Linux. On macOS, a shell with no locale set (a Nimium started
  from an app gets no `LANG`) gets a UTF-8 `LANG` from the user's region
  setting, as Terminal.app does (2026-12-05: without it zsh showed typed
  `é✓日本` as bytes); a locale the user set is kept.
- **Output goes to the page in batches** (about every 16 ms, with a size
  cap), so a command that prints a lot doesn't flood the websocket. UTF-8
  sequences split across reads are held back until complete.
- **Links in the output**: compiler locations (`foo.nim(12, 5) Error: ...`,
  the shapes `nimcheck.nim`'s parser knows) and plain file paths open in
  the editor, through an xterm.js link provider.
- **Claude never sees or types into the terminals** (decided 2026-12-03).
  Claude Code has its own Bash. What it learns from a terminal is what the
  user hands it with Mod+L (next).
- **Mod+L in the terminal** (decided 2026-12-03). With text selected in a
  terminal, Mod+L saves that terminal's whole scrollback as plain text
  (colors stripped, wrapped lines joined) to a snapshot file in
  `.nimium/terminals/`, and adds the usual reference to the chat:
  `(Reference: .nimium/terminals/1-1430.txt, lines: 212-240)`. Claude reads
  those lines with its own Read tool, and can read above them or grep the
  snapshot for more, so it can "query" the terminal's history without any
  new tool or skill. The snapshot is frozen when Mod+L is pressed: Claude
  never sees the live terminal, nor anything the user didn't hand it.
  Lines only, as for the editor (chat.md). Old snapshots are deleted when
  Nimium starts. With nothing selected, Ctrl+L goes to the shell (clear
  screen) as usual; that's why a selection is needed (on macOS Cmd+L and
  the shell's Ctrl+L never clash).
- **Shortcuts in a terminal: the VS Code-like set** (decided 2026-12-03).
  While the focus is in a terminal, the page keeps Ctrl+\`, Mod+P,
  Mod+Shift+F, Ctrl+H / Ctrl+Alt+H, Alt+Z, and Mod+L with a selection.
  Ctrl+C copies when text is selected and interrupts otherwise; Ctrl+V
  pastes. Every other key goes to the shell, so bash loses Ctrl+P and
  Ctrl+H there, as in VS Code, and Ctrl+A is the shell's, not the
  editor's select all.
- **After a reload: replay, then nudge a redraw** (decided 2026-12-03).
  The page writes each terminal's kept output, which starts at a line
  start (never inside an escape sequence), then resizes the shell one row
  smaller and back, so a full-screen program (vim, less, `edit`) repaints
  itself; a plain shell looks the same.
- Chosen while building (2026-12-03), not asked:
  - **Links open with Mod+click**, as a definition does in the editor and
    links do in VS Code's terminal; a plain click stays the terminal's
    (focus, selection). Only files and folders in the workspace are
    links; the editor opens files outside it only when a chat or
    nimsuggest named them.
- **Relative paths in a terminal count from the shell's folder**
  (decided 2026-12-04), the one it was in when the line was printed, so
  `git status` or `ls` after a `cd` link the right files, and older
  output keeps its own folder. The shell reports its folder before each
  prompt (OSC 7, as VS Code's and macOS Terminal's shell integrations
  do): Nimium starts PowerShell with a small hook around the user's own
  prompt (PowerShell's `cd` doesn't change its process's folder, so
  nothing else can tell). zsh gets the same (decided 2026-12-05, the
  macOS pass: with only the OS's answer, paths printed before a `cd`
  stopped linking): Nimium starts it with `ZDOTDIR` at its own startup
  files in `.nimium/zsh/`, which run the user's own files and then add
  the OSC 7 report, as VS Code's terminal does. The shell keeps the user's
  history file (2026-12-05, the macOS pass: macOS's `/etc/zshrc` names
  it after `ZDOTDIR`, so Nimium's terminals had a history of their own
  in `.nimium/zsh/`; the up arrow didn't show the user's commands).
  bash gets it too (decided 2026-12-09, the Linux pass, left to Claude
  by the user: Ubuntu's own VTE hook reports only for a Nimium started
  from GNOME Terminal, so one started from the app launcher linked
  output from before a `cd` to the wrong file): a bash that isn't a
  login shell (Linux's) starts with `--rcfile .nimium/bash/bashrc`,
  which sources the user's `~/.bashrc` and then adds the report to
  `PROMPT_COMMAND`; the history file stays the user's. For other shells on
  macOS and Linux (a login bash, fish) Nimium asks the OS for the shell's
  current folder, which works without changing their startup but gives
  older lines today's folder; one that sends OSC 7 itself gets the
  per-line folders too. A path not found from its line's folder is tried from the
  folder reported after it, the one the command ended in (`cd src; git
  status` in one line). zsh also reports right after each `cd`
  (2026-12-05, the macOS pass: in `cd src; git status`, `main.nim`
  opened the top-level `main.nim`, found from the folder before the
  `cd`), so git's lines count from `src`; PowerShell and bash have no
  such hook (bash has no `chpwd`: it would take wrapping `cd`, `pushd`
  and `popd`, or a DEBUG trap, both clashing with users' own). Lines above the first report (`clear` / `cls` before the output
  drop the marks above) count from that report's folder first, then the
  workspace (2026-12-05, the same `main.nim` in `clear; git status` in
  `src`). A relative path that leads outside the workspace is no link
  (outside files stay unlinked), from wherever the shell is.
- **Paths with spaces link** (decided 2026-12-04): a quoted path is tried
  whole (`git status --short`, PowerShell's errors), and an unquoted one
  also with the words before it, the longest that exists on disk
  winning (`../sub 100%/notes.md` in `git status`, a `nim` error under
  `C:\Users\John Smith\`); `see src/a.nim` still links only `src/a.nim`.
  Names may hold `%`, `#` and `!`. A name with parentheses
  (`foo (2).nim`) links only in quotes.
  - **The last terminal gone hides the panel**, whether by the trash or
    `exit`, as in VS Code: an empty panel has nothing to show.
  - **A reload keeps the tabs' order and the active tab** (the server
    keeps them, `terminalArrange` and `terminalActivate`; 2026-12-05, the
    first tab was active after a reload before, while CHECKS.md expected
    the active one kept).
  - **Titles** are "Terminal N" with the lowest free N, as VS Code
    numbers them; a shell's own window title (OSC 0) isn't shown.
  - **Snapshots** are named `<N>-<hhmm>.txt`, with `-2`, `-3`, ... for
    a second one in the same minute, so a reference never points at lines
    that a later snapshot replaced.
- **Security.** Anything that reaches the page's websocket gets a shell.
  That's no new kind of hole (chats can already run Bash) and Neel only
  takes `127.0.0.1` with its Host and Origin checks, but keep it in mind
  for anything that would open Nimium to other hosts.

## Left out

- Knowing when a command ends (shell integration, OSC 133): the 2 s disk
  check already shows new files, and nothing else needs it.
- Ending what a shell left in the background after the trash button
  (decided 2026-12-09, the Linux pass, left to Claude by the user). The
  trash closes the PTY and the kernel hangs up the shell, which hangs
  up its jobs, as closing a real terminal does. Two cases slip through
  (spikes/terminal/FINDINGS.md "Linux"): bash drops the hangup within
  about 5 ms of a command line ending (no person is that quick), and
  dash never passes it on. A sweep sending SIGHUP to everything left in
  the shell's session would also end jobs the user `disown`ed on
  purpose, which a real terminal leaves running, so Nimium behaves as
  a terminal does instead.
