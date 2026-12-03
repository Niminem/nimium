# Terminal: decisions

What the user decided for the terminal panel, with dates and reasons.
Read this before you change or plan anything here, so a choice the user
already made isn't undone or proposed again. How the code does it will be
in each module's header comment. The rules for every session in
CLAUDE.md's Product decisions apply here too.

Add new decisions here, dated. Anything that rules something out also gets
a line in CLAUDE.md's "Ruled out or left for later".

Status (2026-12-03): designed, not built. The PTY layer is proven on
Windows in [spikes/terminal/](../spikes/terminal/FINDINGS.md); the macOS
and Linux backend there compiles but has never run.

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
  macOS and Linux.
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
- **Security.** Anything that reaches the page's websocket gets a shell.
  That's no new kind of hole (chats can already run Bash) and Neel only
  takes `127.0.0.1` with its Host and Origin checks, but keep it in mind
  for anything that would open Nimium to other hosts.

## Building it

The plan as of 2026-12-03, in order. Each step leaves Nimium working.

1. **Move the PTY layer in.** `spikes/terminal/pty.nim` and `pty/` go to
   `src/nimium/pty.nim` and `src/nimium/pty/` (`conpty.nim`, `unixpty.nim`,
   `common.nim`), `tpty.nim` to `tests/tpty.nim` (offline: real shells,
   no Claude, so `nimble test` runs it). Add a lock around `ptsname` in
   `unixpty.nim` (not thread-safe). Point FINDINGS.md at the new paths;
   it stays in `spikes/terminal/` as the record of what passed where.
2. **The server: `src/nimium/terminal.nim`**, built like `claude.nim`
   (sessions in a table under a lock, gcsafe procs, Neel's rules in
   CLAUDE.md):
   - one terminal = a `Pty` plus a reader thread that loops `read`; the
     pattern is `tpty.nim`'s `Term` / `readLoop`. When `read` returns "",
     the reader calls `close`, pushes the end, and the terminal is
     dropped (a shell's own `exit` and the trash button end the same way);
   - the reader adds output to the terminal's scrollback (a ring of about
     1 MB, trimmed at a line start) and to a pending batch, holding back
     an unfinished UTF-8 tail. One flusher thread sends the pending
     batches every ~16 ms (`jsSend(..., "terminalOutput", [id, text])`, as
     `pushClaudeEvents` in nimium.nim does for chats) and waits on a
     condition while nothing is pending, so nothing runs while terminals
     are idle. ConPTY gives at most ~40 KB per 16 ms (FINDINGS.md);
   - the shell: `defaultShell()`, the workspace as `cwd`, `childEnv()`
     (claude.nim) plus `TERM=xterm-256color` on macOS and Linux;
   - `stopTerminals()` in `main`'s `finally` in nimium.nim, next to
     `stopAll()`: `stop` every terminal, join the readers (they `close`).
   - Exposed procs in nimium.nim: `terminalStart(cols, rows)` → id;
     `terminalWrite(id, data)`; `terminalResize(id, cols, rows)`;
     `terminalKill(id)` (`stop`; the reader does the rest);
     `terminalList()` → each terminal's id, title and scrollback, for
     the page to rebuild them after a reload; `terminalSnapshot(id, text)`
     → the workspace-relative path of the Mod+L snapshot it wrote.
     `.nimium/terminals/` is emptied when Nimium starts.
   - **Keys must arrive in order.** Neel runs exposed procs on a worker
     pool, so two `terminalWrite` calls in flight can swap. The page keeps
     one write in flight per terminal and joins what's typed meanwhile
     into the next one.
3. **xterm.js, vendored**: `tools/xterm/` like `tools/mermaid/` (a
   README and a `build.mjs`): `@xterm/xterm` and `@xterm/addon-fit`
   bundled into `src/web/vendor/xterm.js`, its CSS copied to
   `src/web/vendor/xterm.css`. Loaded with `import()` when the first
   terminal opens, as languages.js loads the language bundle, so a page
   without terminals doesn't pay for it. On Windows set xterm's
   `windowsPty` option (ConPTY and the build number, which the server
   can tell the page). Colors from style.css's variables.
4. **The bottom panel.** Today `#problems` and `#split-problems`
   (index.html) are the problems panel; layout.js keeps its open state and
   height in layout.json (`toggleProblems`), problems.js fills it and the
   `#sb-problems` button. They become one bottom panel with two views:
   layout.js keeps `{open, view: "problems" | "terminal", height}` (read
   the old problems keys once), `nimiumLayout` gets a call to show or
   toggle a view, the status bar gets the dot and `#sb-terminal`.
   Problems keep working as now.
5. **The page: `src/web/terminal.js`**: the tabs (+, trash, tabdrag.js),
   one xterm per terminal, fit on resize (a ResizeObserver, then
   `terminalResize`), rebuilding from `terminalList()` on load, the
   ordered writes (step 2), Ctrl+\` (caught on `window` in the capture
   phase, as layout.js catches Ctrl+H), the link provider (compiler
   locations and paths into `nimiumEditor.openFile`), and Mod+L: the
   selection's rows and the whole buffer as plain text from xterm,
   `terminalSnapshot`, then `nimiumChat.addReferences([{path, lines}])`
   (docs/frontend.md), as the editor's Mod+L does.
6. **Docs and checks.** Module header comments; the new files in
   CLAUDE.md's Layout table; the calls between modules in
   docs/frontend.md; the terminal's checks in CHECKS.md's full pass (a
   shell starts in the workspace; colors, resize, UTF-8; Ctrl+C; several
   terminals; hide and show keeps them; reload keeps them with their
   output; trash ends what runs in it; power button ends them all; `exit`
   closes the tab; Ctrl+\`; links open the editor; Mod+L makes a
   reference Claude can read); remove the "Next up" entry in CLAUDE.md.

## To settle while building

- Which page shortcuts win over the shell while the focus is in a
  terminal (VS Code's "commands to skip shell"): surely Mod+P, Mod+Shift+F,
  Ctrl+\`, Ctrl+H / Ctrl+Alt+H; Ctrl+C copies when there is a selection
  and interrupts otherwise; Ctrl+V pastes.
- Replaying scrollback that starts in the middle of an escape sequence,
  and full-screen programs (vim, less) after a reload.
- Knowing when a command ends (shell integration, OSC 133) is left out:
  the 2 s disk check already shows new files, and nothing else needs it.
