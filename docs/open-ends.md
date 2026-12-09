# Open ends

Known gaps as of 2026-11-26. Remove an entry when it's fixed. What still
needs a check by hand on each OS (Windows, macOS, Linux), and when each last
passed, is in [CHECKS.md](../CHECKS.md), not here.

- nimsuggest 2.2.12 crashes (SIGSEGV) on `sug` for a file outside the
  project's imports that imports Neel; the trigger is somewhere in
  `neel/browser.nim`'s code (found 2026-11-26). `suggest.nim` retries such a
  question once with the file as the project (decided with the user over a
  narrower project rule, which would restart nimsuggest for every
  `src/pkg/*.nim`). Worth a minimal repro for Nim's issue tracker.
  Parameter hints (`con`) are not built yet.

- Terminals (2026-12-03): the PTY backend for macOS and Linux passes on
  macOS (2026-12-05) but has never run on Linux (`tests/tpty.nim` there
  first). Files outside the workspace are never
  linked in a terminal. A shell started inside a terminal (`cmd`, a
  second `powershell`) doesn't report its folder, so relative links count
  from the last folder its parent reported. PowerShell reports its folder
  only before a prompt, so in `cd src; git status` in one line a name in
  both folders (`main.nim`) opens the top one; zsh reports after each `cd`
  (`chpwd`), PowerShell 7's `LocationChangedAction` might do the same,
  untried. Once, right
  after a shell started, widening the panel dropped part of the first
  prompt line (ConPTY's repaint against xterm.js's reflow); it didn't
  happen again.

- The task list (2026-12-03): a fork whose tab was closed and that is
  reopened from the history list no longer knows where it was forked
  (that's in `chats.json` only), so a list unfinished at that point
  shows again, still, until the fork's first own task replaces it. A task Claude
  adds in the same turn right after finishing every other one starts a
  new list instead of joining it. The panel's fold isn't kept across a
  reload.

- Subagents (2026-12-04): continuing one with `SendMessage` is for later
  (chat.md). A card stopped while running may show "Stopped" without its
  counts after a reload (a foreground one's result has none, nor has a
  background one stopped by Stop, which no turn follows). Commands
  Claude runs in the background show only in the status line ("1
  command running in the background"), with no stop button of their
  own; Stop stops them with everything else. The card's time moves only with
  `task_progress` events, so a subagent in one long command shows the
  same seconds until its next step. An `Agent` card from a Claude Code
  that wrote no `.meta.json` files, or whose files are gone, opens a tab
  that says its transcript wasn't found.

- `nim check` after a turn sees `.nim` files changed while the turn ran
  (docs/code-intelligence.md). A background Bash command that changes
  files after its turn ended is not seen, nor are files over quick open's
  cap (20,000 files) or ones git ignores.

- nimsuggest sees unsaved text only for the file asked about, not unsaved
  edits in other open files. `sug` on a blank line needs a workaround
  (`blankStatementAt` in `suggest.nim`). nimsuggest leaves out locals and
  parameters in some places, with or without it: after `let x =`, or with
  the cursor at the start of a word. On Windows nimsuggest writes a `> `
  prompt before each answer (`stripPrompt` in `suggest.nim`). `def` on an object
  type shows `type Obj = Obj`: nimsuggest gives the type's own name as its
  signature there.

- Forks: a fork not sent yet shows and copies its parent's transcript, so
  deleting the parent (or moving its transcript) first leaves the fork
  with a note and nothing to start from. An unsent fork has no transcript
  yet, so it isn't in the history list, and closing its tab discards it
  (the user is fine with that, 2026-12-02). The fork icon shows on hover and
  keyboard focus only; there's no menu or shortcut for it.
- The Markdown renderer leaves out footnotes and math formulas (shown as
  text), and follows lazy continuation lines and rare emphasis cases only
  roughly (see `markdown.js`). Raw HTML nests by a tag
  stack with a few of a browser's implied closes, so odd HTML (misnested
  inline tags across emphasis, `</div>` closing past a table) can come out
  differently from GitHub. Relative links and images don't
  resolve in files outside the workspace.
- Slash commands: `/config model=<name>` (and other `/config` keys)
  changes Claude Code's settings without the pickers following; not
  handled like `/model` (chat.md), since it's unclear whether it changes
  the session only or the settings file. A `/model` name Nimium doesn't
  list, typed in a chat that isn't running, is only checked at the next
  message.
- Chat names ("Chat names" in chat.md): two chats started at the same
  moment could get the same number (the check and the name being stored
  aren't one step).
- Deleting a chat from the history list leaves its prompts in Claude
  Code's shared `~/.claude/history.jsonl` (the terminal's up-arrow
  history, with the session id; FINDINGS.md). Hidden ids of chats deleted
  outside Nimium stay in `.nimium/hidden-chats.json` (harmless). A delete
  that fails after the tab was closed leaves the tab closed (the chat is
  still in the list).
- A saved approval or note whose transcript entry isn't on the current
  branch (a rewind) shows at the end of the chat, and in a chat longer than
  one chunk only after Load all. A note made in a chat hidden since the
  page loaded is placed after the transcript's newest entry, read when the
  note is made; a live event arriving in that moment can put it one entry
  late.
- `claudeSessionState` (reload replay of approvals and busy state) has been
  checked by hand in the browser but has no automated test. `tests/tclaude.nim`
  could cover it.
- Quick open and find in files leave out what git ignores, but not from
  the user's global excludes file, and a tracked file that matches a
  pattern is left out too (git would show it; `gitignore.nim`). The
  `listFiles` link test in `tfiles` only covers file symlinks where the OS
  lets the user make them (not on Windows without Developer Mode); folder
  links (junctions on Windows) are covered everywhere.
- Find in files has no replace across files and no include/exclude globs.
  Results don't follow later edits (⟳ searches again).
- A file dropped on the chat on Linux gets only the copy-the-path notice:
  Linux file managers have no interface to ask for their selection (unless
  Chrome there passes a `text/uri-list`, which is used; unverified).
- The Linux trash (`trashIn`, 2026-12-09) neither copies across devices
  into the home trash nor keeps the spec's optional `directorysizes`
  cache (files.nim's header). A file on a mount where no trash can be
  made (a read-only one, a network share that refuses `.Trash-$uid`)
  can't be deleted from Nimium at all; the error says so.
- The stream-json protocol and transcript format were verified on Claude
  Code 2.1.325 to 2.1.339 (most of FINDINGS.md on 2.1.330; `nimble
  testclaude` passing on 2.1.337, Windows, 2026-12-07); what to run after
  a CLI upgrade is in `CHECKS.md`.

The Linux pass (2026-12-09, Ubuntu 26.04, GNOME on Wayland, branch
`linux-pass`), so far:

- Done: the build (no warnings), `tests/tpty.nim` (FINDINGS.md "Linux":
  bash drops a SIGHUP within ~5 ms of a command line ending, so the test
  now waits 100 ms; dash never hangs up its jobs), `nimble test` (whole),
  the freedesktop trash (`trashIn`), `.GIT` refused for copies on every OS.
- Terminal links after a `cd` under bash: Ubuntu's `/etc/bash.bashrc`
  sources `/etc/profile.d/vte-2.91.sh` for `TERM=xterm*` (Nimium's), and
  that sends OSC 7 before each prompt, but only when `VTE_VERSION` is set:
  a Nimium started from GNOME Terminal passes it on, one started from the
  app launcher doesn't. Checked in Chrome both ways:
  - With `VTE_VERSION` (8400): the page takes VTE's report
    (`file://ubuntu/...`, any host, `sub%20100%25` decoded). After `cd src`,
    `ls` links `src/main.nim`; that output still opens `src/main.nim`
    after a `cd '../sub 100%'` and after a reload; `notes.md` there opens
    `sub 100%/notes.md`. `cd src; ls` in one line opens the top-level
    `main.nim` (the report comes only before the prompt, as PowerShell's).
  - Without it (the launcher's case): no report. `ls` in `src` links
    `src/main.nim` (the OS's answer, `terminalDir`), but `ls main.nim`
    printed at the top before the `cd` opens `src/main.nim` too: older
    lines take the shell's folder now, as the CHECKS terminal item says
    they mustn't. So the pass's "output printed before the `cd`" check
    passes only for a Nimium started with `VTE_VERSION`.
  - Seen in passing (any OS): the link provider is async (`terminalDir`,
    `statFile`), so a Ctrl+click that lands with the mouse's first move
    over a word does nothing; a person's pointer gets there first.
  - What a bash hook like zsh's would take (not built; the user decides):
    on Linux bash runs as a plain interactive shell (no `-l`), so start it
    as `bash --rcfile <ws>/.nimium/bash/bashrc`. Debian's and Ubuntu's
    bash still read `/etc/bash.bashrc` first with `--rcfile` (checked:
    VTE's hook still loads); Fedora's and Arch's system files come from
    the user's own `~/.bashrc`. Our file sources `~/.bashrc` if there is
    one, then appends an OSC 7 sender to `PROMPT_COMMAND` (an array in
    bash 5.1+, else `;`-joined), `%` as `%25` as for zsh; with VTE's
    hook also there it is a harmless second report. History is
    untouched (bash's `HISTFILE` is home-based), and a bash started
    inside is plain (`--rcfile` and `PROMPT_COMMAND` aren't passed on).
    zsh's `chpwd` (a report right after a `cd`) has no bash equivalent:
    it would need `cd` / `pushd` / `popd` wrapped as functions (clashing
    with users' own, rvm or autoenv) or a DEBUG trap (clashing with
    users' traps, run before every command); without either, `cd src;
    ls` in one line stays as now. Cost: `addBashHook` beside
    `addZshHook`, a `tterminal` check (bash is on every Linux; macOS's
    bash would be a login shell, where `--rcfile` is ignored, so Linux
    only). Gain: the same per-line folders whether Nimium was started
    from a terminal or the launcher, on every distro. The other way,
    setting `VTE_VERSION` in Nimium's shells, would get VTE's hook on
    Ubuntu and Fedora only, and tells programs the terminal is VTE.
- `nimble testclaude` passes (Claude Code 2.1.340), no
  `*nimium-tclaude-*` folder left.
- The VM (VirtualBox, 6 CPUs, 6.6 GiB): six busy loops, one per CPU,
  froze it for 24 to 33 s at a time (kernel soft lockups on every CPU)
  and Chrome closed with them. Never load every CPU here.
- Reveal ("Open Containing Folder" on Linux) and Open with Default App
  pass, from the tree's menu in Chrome. Reveal D-Bus-activates Nautilus
  (`OpenWindowsWithLocations` names the folder; `sub 100%` arrives as
  `sub%20100%25`); the item's selection needs eyes. Open with Default
  App: `doc.pdf` in Papers, from the menu and from a binary PDF's "Can't
  open" banner (which closes); `notes & 100% ^x.txt` reaches Text Editor
  whole (`gio open` in the journal); a binary `.zzq` gives "no default app
  is set for this type of file."; a folder has no such item; the server
  refuses a missing file, a folder, `..` and an absolute path; `run.sh`
  asks first, and Cancel runs nothing. OK runs nothing either: Ubuntu
  maps `.sh` to `vim.desktop` (`Terminal=true`, `Exec=vim`), only
  `vim.tiny` is installed, so the terminal's launch fails and `gio open`
  still exits 0; Nimium can't see that failure (the machine's own
  association, the same from Files). No process of Nimium's is left
  behind by either.
- The full pass in Chrome (driven by Claude in Chrome; scratch workspace
  `~/nscratch/ws`, Nimium on port 8765 without `VTE_VERSION`), so far:
  the editor and Ctrl+S; the tree (create, a case-only rename, delete
  to the freedesktop Trash with its `.trashinfo`, Shift+F10, Enter,
  drag and drop through dispatched drag events: into a folder, onto a
  file, to the top level, beside `A.nim` (no clash on Linux), a refused
  clash, a held folder opening, a folder with an open tab, problems
  following a move and a delete, Ctrl+Z); Collapse All; Duplicate
  (4,000 files in 0.2 s, too quick for "Copying…") and Ctrl+Z to the
  Trash; files from the OS as `File`s dropped by the page (progress,
  the clash box, Replace reloading the tab, Keep both for the rest);
  the chat's drop (the notice without a path, a reference from a
  `text/uri-list`); tree rows onto the chat; `nim check` on save, after
  a reload and restarts; definitions (workspace and stdlib, unlock
  asks), Ctrl+Space, the crash retry, Alt+click; quick open and find in
  files with the gitignore setup; the editor's find bar; folding; Alt+Z;
  changes on disk; `markdown-html.md` and `mermaid.md` (emoji in colour,
  every diagram, nothing loaded it shouldn't, also a release build's
  compile with no warnings); a Haiku chat's Markdown reply and its
  links; files outside the workspace from a chat (an absolute and a `~`
  link to `~/nscratch/out1.md:3`: one read-only tab at line 3; the Read
  card); Edit cards selecting their lines (the outside one read-only);
  approvals in Ask (allow two, deny one) whole after a chat switch, a
  reload mid-turn (the pending one came back), closing and reopening
  from history, and a restart; `claude` killed from the OS ("Claude
  exited (code 143)", no zombie); a restart keeps an open tab's mode (a
  tab closed and reopened from history starts from the defaults, by
  design); `/model haiku`; reviewing edits (the list's `+N −M`, green
  and amber in the tree, Undo of a created file to the Trash closing
  its tab, Undo all asking first); deleting a chat from the history list
  (open in a tab: the tab closes first, the transcript to the Trash,
  `chats.json` cleaned); the terminal's `pwd`, UTF-8 both ways, a `nim c`
  error in red, `stty size` following a fold of the chat.
  - Found and fixed: deleting said "Recycle Bin" on Linux (the tree and
    the chat history; now "Trash" everywhere but Windows).
  - Can't be driven here: the clipboard. With the extension driving,
    Chrome's clipboard writes report success but don't land (Wayland:
    the window doesn't have the keyboard focus), and a paste event
    then carries empty text; so the tree's Ctrl+C / Ctrl+V and Copy
    Path are for a person. A real drag from Files, too.
  - Left out on purpose: the task list (it needs a Sonnet chat; the user
    said Haiku only); a chat open in another app (a terminal `claude`
    in the workspace stops at Claude Code's folder-trust prompt, which
    Claude doesn't answer for the user); the Chrome-only page logic
    already passed on Windows and macOS is only spot-checked (Linux
    differs in keys, fonts, files, processes, the clipboard, drags).
- Second session, same day: the terminals (Ctrl+click on
  `err.nim(2, 16)` to Ln 2, Col 16; Ctrl+C on `sleep 30`, rc 130;
  Ctrl+A / Ctrl+F / Ctrl+L to bash; the up arrow showing a line added
  to `~/.bash_history` from outside, and `exit` writing a Nimium
  terminal's commands there; three terminals, a tab dragged to the
  front, a reload keeping the order, the active second tab, each one's
  output and `less` in a hidden tab; the trash ending `sleep 300 &`;
  `exit` closing its tab; `cat` of 4 MB in 0.35 s; `git status --short`
  in `src` linking `"../sub 100%/notes.md"`, `nim c` in `sub 100%`
  linking its error at Ln 1, Col 14, `echo see main.nim` opening
  `src/main.nim`; a Ctrl+L snapshot of two lines read by a Haiku chat;
  the power button ending both shells, a background and a foreground
  `sleep` and `claude`; the restart emptying `.nimium/terminals/`); big
  files (10, 20 and 49 MB open, type and save, the 20 MB one keeping
  mode 600 on a new inode; 237 MB in tabs, amber at 414 MB, the "not
  enough room" banner at 561 MB, Close there opening the waiting file;
  an 80 MB log in the viewer: Ctrl+End, appended lines showing, Ctrl+G
  to 700,000, find with Aa on and off (it searches again on Enter, by
  design), the scrollbar dragged to the middle (line 697,122), the
  wheel, find in files reaching a copy (`*.log` is ignored here));
  Ctrl+G and Ctrl+Alt+G in a text tab; the image viewer (fitted on the
  checkerboard, a click to 100%, the wheel and a drag panning, the file
  replaced on disk keeping 100% at the same size and fitting a new
  size, deleted from a shell giving the notice, a 16×16 sprite
  pixelated at 3200% through dispatched Ctrl+wheel events, `fake.png`'s
  message, a GIF, an SVG's Ctrl+Shift+V preview following disk and
  keeping the last good drawing under a message for broken XML);
  select all in a text tab (the file only); an editor tab dragged to
  the front; the preview tab reused in place, last; `@.log` listing
  only `keep.log` (`debug.log` and `bigf/huge.log` ignored), a pick
  becoming `(Reference: keep.log)`; the `/` list; `/model haiku` in a
  new chat; the log staying put when scrolled up while a reply streams;
  find in the chat; a rename in the header reaching the transcript's
  `custom-title`; a fork from a reply answering its first message; an
  aside by `/btw`, its PreToolUse hook refusing a Write on Linux (no
  file made); the context popover; an Agent card, its "⤷" tab, and
  Stop on a running Agent card ("Stopped · 5 tools · 12s", the chat
  going on); the banner without `claude` on `PATH` ("isn't installed")
  and with `HOME` at an empty folder ("isn't signed in", the
  missing-transcript note); read aloud starting (`speechSynthesis`
  speaking, the voice bar, Stop; Chrome on Linux lists 19 voices, all
  Google's network ones) and Tidy with typed text (and Ctrl+Z back).
  - Found and fixed: a reload replayed a terminal's old output with the
    queries of a program that ran there (`claude`'s `OSC 11 ;?` and
    `CSI c`), xterm.js answered them again and bash got
    `11;rgb:1d1d/2020/2727 1;2c 1;2c` as typed text. terminal.js now
    drops what xterm.js sends while it writes a replay (any OS).
  - Seen in passing (any OS): `tests/tpty.nim` and `tterminal.nim`
    leave `nimium-pty-check` (with a 4 MB `big.txt`),
    `nimium-tterminal` and `nimium-tterminal-ws` in the temp folder.
    Claude Code itself blocks a subagent's foreground `sleep 45`, so a
    long Agent for the Stop check is easiest as many small Reads.
  - Not driven: a mouse drag in a terminal selects nothing when the
    extension drags (a triple-click and Shift+click do), and the
    extension refuses Ctrl+= / Ctrl+- / Ctrl+0 (page zoom keys).
- **Hand-off (2026-12-09, for the next session).** The driven part of
  the pass is done. Left: the person's list (below), then recording
  the pass in CHECKS.md's Linux "Last verified" (and dropping its
  "no trash" note: the Trash is built). How to drive what's left:
  - Restart Nimium without `VTE_VERSION`: `kill -INT $(pgrep -x
    nimium)`, then from `~/nscratch` `env -u VTE_VERSION setsid
    ~/nimium/nimium ws --port:8765 --no-open > server.log 2>&1 &`.
  - The page's `confirm()` and `prompt()` (go to line) freeze the
    extension: stub both after every load. Tree drags and OS drops
    work as dispatched `DragEvent`s with a `DataTransfer` (rows are
    `.row`, `title` = workspace path; the chat's box is the visible
    `textarea` whose placeholder starts "Ask Claude");
    `nimiumEditor.openFile(path, {preview})` opens a file.
  - Screenshot coordinates are the page's CSS pixels times 1568 /
    `innerWidth` (0.746 here). Terminal links need a hover and a second's
    wait before the Ctrl+click (the provider is async).
  - Left in the scratch workspace by the checks: `A.nim`, `a.nim`
    (moved up from `src/`), `src/dragdir/` (moved from the top),
    `many/` (4,000 files), `blob.zzq`, `real.pdf`, `uni.txt`,
    `edit_me.txt`, `deny_me.txt`, `err.nim`, `neeltest.nim`,
    `sub 100%/bad.nim` (a type error); chats "Please do these in
    order…", "Sea creatures" and its fork are open.
- The person's list: the tree's Ctrl+C / Ctrl+V and Copy Path pasted
  into another app; dragging files and folders from Files onto the
  tree, onto the chat (whether Chrome passes a `text/uri-list`) and an
  image onto the editor (a read-only tab); Ctrl+C on a file in Files,
  then Ctrl+V in the chat box (does it paste the path?); whether Reveal
  selects the item in Nautilus; in a terminal, a mouse-drag selection,
  Ctrl+C copying it and Ctrl+V pasting; read aloud by ear; Ctrl+= /
  Ctrl+- / Ctrl+0, Ctrl+wheel and a touchpad pinch in the image viewer
  without the page zooming; optionally trusting `~/nscratch/ws` in a
  terminal `claude` for the "chat open in another app" check.
- Waiting for the user: a bash OSC 7 hook (above: without one, output
  printed before a `cd` opens the wrong file in a Nimium started from
  the launcher), and the SIGHUP sweep for background jobs left running
  after the terminal's trash button (FINDINGS.md "Linux").
