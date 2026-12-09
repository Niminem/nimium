# Nimium: notes for Claude

Nimium is a browser-based IDE for Nim with a Claude Code chat sidebar. Most
code in this project is written by AI agents through that chat, with only a
little hand-coding. The user wrote [Neel](https://github.com/Niminem/Neel),
the library that connects the two halves.

Nimium has to work on Windows, macOS and Linux, and the user has a machine
for each. **Windows is tested first, then macOS, then Linux** (decided
2026-12-02): Windows passed everything in [CHECKS.md](CHECKS.md) on
2026-12-02, macOS on 2026-12-07; Linux, which has never run, is next. New
features are checked on Windows; the other OSes check them in their next
full pass, and their code must keep compiling meanwhile (Conventions).

The user develops on more than one machine. Anything worth keeping
between sessions belongs in the repo (this file, README, module header
comments, `docs/`, `spikes/`), not in local Claude memory or notes folders.

## Layout

| Path | What it is |
|---|---|
| `src/nimium.nim` | Entry point: CLI args, workspace, page state in `<workspace>/.nimium/`, every `{.expose.}` proc, the two HTTP routes (`PUT /upload/<id>`, `GET /workspace/<path>` for preview images) |
| `src/nimium/claude.nim` | One `claude -p` stream-json child process per chat tab (owner thread, approvals, reload state, info requests for `/context` and `/usage` data, a fork's first start, renaming a running or idle session, read-only sessions for side questions through a PreToolUse hook, turn counting with the turns Claude Code starts itself), the chats' environment (Claude Code's task tools for chats, not asides), `claudeStatus` (installed, signed in) |
| `src/nimium/haiku.nim` | Short Haiku calls for read aloud and Tidy: one lean `claude -p` per call (low effort, our system prompt, no tools, no transcript) in an empty folder outside the workspace, text streamed to a sink, one call per kind, cancel and timeouts; the names Tidy gathers (declared `.nim` names, file and folder names) |
| `src/nimium/history.nim` | Reads Claude Code transcripts from `~/.claude/projects/` for the chat history list and replay, by size from the end of the file (Load earlier), with the task calls before the loaded part; free chat names (`freeTitle`: " (2)", " (3)", ...); deleting a chat (`trashChat`: the transcript and what else Claude Code keeps of the session, to the Recycle Bin / Trash); chats a running Claude Code has open (`openChats`, from `~/.claude/sessions/`); subagents' transcripts by their `Agent` call (`loadSubagent`, meta.json, read again from an offset) |
| `src/nimium/instance.nim` | One Nimium per workspace: OS lock on `.nimium/server.lock`, which holds the port |
| `src/nimium/files.nim` | Workspace file ops with path safety (pure, takes the root; Windows details inside), modified times for the page's 2 s disk check, the capped walk for quick open (leaving out what git ignores), chunked copies from the OS (temp file, clash modes), copies inside the workspace (Duplicate, paste: whole folders, links never followed), chunked saves of big files (replacing the file, keeping its permissions), images (by extension only) for the Markdown preview |
| `src/nimium/review.nim` | Reviewing Claude's edits, server side: one baseline per file from the Edit / Write results' `originalFile` (noted in `pushClaudeEvents`), kept in `.nimium/review/`, `+N −M` line counts, Keep / Undo (a created file to the Recycle Bin / Trash), per-change baselines, moves |
| `src/nimium/bigfile.nim` | The viewer for files over 50 MB, server side: a sparse line index per file, line ranges, find in chunks |
| `src/nimium/shell.nim` | The OS file manager: Reveal (Explorer / Finder / D-Bus), Open with Default App (`ShellExecuteExW` / `open` / `xdg-open`, which files may run), and finding a file dropped on the chat in the file manager's selection |
| `src/nimium/gitignore.nim` | What git ignores, read without git: `.gitignore` files (also those above a workspace inside a repository), `info/exclude`, nested repositories starting over, gitignore(5) patterns; used by the walk for quick open |
| `src/nimium/search.nim` | Find in files: plain-text search over quick open's file list (files over 50 MB in 16 MiB chunks), numbered searches so a newer one cancels older ones |
| `src/nimium/nimcheck.nim` | `nim check` on one file, the compiler-message parser, placing problems in the workspace, file stamps (the `.nim` files a turn changed, Bash included; problems kept across restarts) |
| `src/nimium/suggest.nim` | nimsuggest on demand: one process on an owner thread, `def` (and next `sug`), its limits, the external files it points to |
| `src/nimium/outside.nim` | Files outside the workspace the page may open: those a nimsuggest `def` pointed to or a chat named (tool calls' file paths, absolute and `~` paths in replies), canonical paths |
| `src/nimium/toolchain.nim` | The real `nim` / `nimsuggest` behind choosenim's shims (`nim dump`'s prefix dir), the stdlib folder |
| `src/nimium/terminal.nim` | The terminal panel's shells, server side: a PTY and a reader thread per terminal, one flusher thread batching output to the page (~16 ms), UTF-8 held back and cleaned, ~1 MB of scrollback for a reload, tab order, Mod+L snapshots in `.nimium/terminals/` |
| `src/nimium/pty.nim`, `pty/` | A program in a pseudo-terminal: one interface, one backend per OS (`pty/conpty.nim`: Windows, ConPTY; `pty/unixpty.nim`: macOS and Linux, never run on Linux yet; `pty/common.nim`) |
| `src/nimium/pipes.nim` | Non-blocking reads of a child's stdout (used by `claude`, `nimcheck` and `suggest`) |
| `src/nimium/spawn.nim` | Starting child processes from many threads (`startChild`, `spawnLock`): one spawn at a time, the pipe ends Nimium keeps close-on-exec |
| `src/web/index.html`, `style.css` | Page and styles (dark theme, CSS variables at the top) |
| `src/web/app.js` | Chat sidebar: tabs, forking a chat from a reply, side questions (asides: a throwaway read-only fork per chat, `/btw`, Keep as fork, Insert in chat), chat names (numbered when taken, renamed in the header), the model / effort and permission mode pickers, event rendering (Claude's replies as Markdown with markdown.js, live while streaming; Mermaid through a DiagramSet per chat; file links into the editor; copy buttons on code blocks), approvals, history dropdown, the speaker icon on replies and the `haikuText` push for speech.js and tidy.js, the task list panel above the message box (with tasklist.js; no cards for the task tools), the review bar above the message box (files Claude changed, Undo all / Keep all), subagents (Agent cards with live status, read-only "⤷" tabs from their transcripts, the background note), references inline in the message box ("(Reference: <path>, lines: 12-30)", from files and folders dropped on it from the OS or the tree and from Mod+L in the editor), the not-installed / not-signed-in banner; hidden chats empty their log, long chats load by size; the message box that grows with its text and its drag bar; the context meter and its details popover; the prompt cache clock |
| `src/web/tasklist.js` | The chat's task list: `TaskList` (built from Claude's TaskCreate / TaskUpdate calls and results, live or replayed), the panel above the message box (spinner, checks, folding), the done line in the log, which tool calls get no card |
| `src/web/speech.js` | Read aloud: plain or Haiku (rules on the drawn reply), the light clean-up (paths as file names), sentences one at a time through `speechSynthesis`, stop, following a redrawn reply, the voice bar and its voice / speed popover, `voice.json` |
| `src/web/tidy.js` | Tidy: the button left of Send, the names from code spans, the undo-safe replace (`execCommand("insertText")`), cancel |
| `src/web/review.js` | The list of files under review (`window.nimiumReview`, `nimium:review-changed`): refreshes, Keep / Undo calls, Undo all's confirm |
| `src/web/aside.js` | Side questions' panel over the editor (placing, dragging, Escape) and the button by a selection in a chat's log ("Ask aside") or an aside's ("Insert in chat"); the asides themselves are app.js's |
| `src/web/slashlist.js` | The `/` list over a chat's message box: Claude Code's commands and skills while the message starts with `/`, keys and clicks to pick one |
| `src/web/mentionlist.js` | The `@` list over a chat's message box: the workspace's files and folders while the cursor is in a word starting with `@`; a pick becomes "(Reference: <path>)" |
| `src/web/editor.js` | File tree (drag and drop, rows dragged onto the chat as references, copy and paste of rows and files copied in the OS, Duplicate, Copy Path, Collapse All, Mod+Z undoes moves and copies, copies dropped from the OS with the clash box, Reveal, Open with Default App) and CodeMirror 6 editor tabs (ES module) with one preview tab while browsing, read-only tabs for files outside the workspace and for one file dropped on the editor, image tabs, viewer tabs; Claude's edits under review (the merge view, Keep / Undo per change, the bar at the bottom, Alt+F5, green / amber names); Mod+L sends the selection to the chat as a reference; the memory budget, chunked saves |
| `src/web/bigview.js` | The read-only viewer for files over 50 MB (editor.js decides when): lines asked from the server as they scroll into view, a scaled scrollbar, find on the server, go to line |
| `src/web/definition.js` | Definition popup: Cmd/Ctrl+click and Mod+I (nimsuggest `def`) |
| `src/web/completion.js` | Ctrl+Space completion list (nimsuggest `sug`), never opens by itself |
| `src/web/findpanel.js` | The editor's find/replace bar (Mod+F): CodeMirror search with a compact panel at the top and a match counter |
| `src/web/chatfind.js` | Find in the chat (Mod+F with the focus in a chat): one `TextFinder` bar per chat pane |
| `src/web/textfind.js` | `TextFinder`, the find bar over rendered text shared by the chat and the Markdown preview: highlights through the CSS Custom Highlight API, a MutationObserver to follow streaming replies and re-renders |
| `src/web/markdown.js` | Markdown to DOM nodes (never HTML text): CommonMark blocks and inlines plus GitHub tables, task lists, strikethrough, bare URLs, raw HTML through an allowlist (a tag stack across blocks), `:emoji:` shortcodes; code blocks colored by fence language (languages.js); `data-line` on every block; options for the chat (`webImages: false`, `localLink`) |
| `src/web/mdpreview.js` | The Markdown preview over the editor (Mod+Shift+V, the tab's eye button; editor.js decides when): links into the editor and the tree, scroll sync (kept while diagrams arrive), double-click to source, its own find bar |
| `src/web/diagrams.js` | Mermaid diagrams for marked code blocks (`DiagramSet`): drawn in one sandboxed iframe (opaque origin, CSP `default-src 'none'`, Mermaid's text posted in by the page), shown as SVG images, cached by source; knows nothing of the editor or the chat (the preview and each chat have their own set) |
| `src/web/richcopy.js` | What a copy from the chat's log or the Markdown preview puts on the clipboard (`data-rich-copy`): plain semantic HTML with no dark-theme styles for Google Docs and Gmail, images as PNG data, the words as shown for plain text |
| `src/web/imageview.js` | The image viewer over the editor (editor.js decides when): image tabs and SVG tabs in preview; fit, Ctrl/Cmd+wheel zoom around the pointer, drag to pan, click / double-click, Mod+0 / Mod+= / Mod+- |
| `src/web/quickopen.js` | Quick open (Mod+P): file list from `listFiles` when it opens, fuzzy path match and ranking on the page |
| `src/web/search.js` | Find in files (Mod+Shift+F): the search view in place of the tree, results, focus handling |
| `src/web/tabdrag.js` | Dragging a tab along its bar to move it, for the editor's and the chat's tab bars (pointer events, a fixed last tab for the preview tab) |
| `src/web/layout.js` | Splitters between the panels, folding the tree and the chat away (handles, Ctrl+H / Ctrl+Alt+H, drag past the minimum), the bottom panel (Problems or the terminals: open, view, height; `showBottom` / `hideBottom`), the word wrap switch (Alt+Z, status bar) |
| `src/web/problems.js` | When `nim check` runs, the problems it found, the problems panel and status bar counts |
| `src/web/terminal.js` | The terminals in the bottom panel: tabs (+, trash, dragging), one xterm.js per terminal (loaded on first use), fitting and resizing, one write in flight per terminal, rebuilding after a reload (replay, then a redraw nudge), Ctrl+\`, the terminal's own keys (Ctrl+C copy or interrupt, Ctrl+V), links to compiler locations and paths (Mod+click), Mod+L snapshots as chat references |
| `src/web/power.js` | Power button (shut down) and the overlay shown when the server is gone |
| `src/web/nim-mode.js` | Nim syntax highlighting (a StreamLanguage) |
| `src/web/languages.js` | Which language colors a file (by name or extension) or a Markdown code block (by fence), loading the language bundle on first use; the `syn-*` highlighter shared by the editor and the preview |
| `src/web/vendor/codemirror.js` | Committed CodeMirror bundle (the core); rebuild via `tools/codemirror/README.md` |
| `src/web/vendor/codemirror-langs.js` | Committed CodeMirror languages besides Nim (477 KB), imported by languages.js on first use; built with the core by `tools/codemirror` |
| `src/web/vendor/gemoji.js` | GitHub's emoji shortcodes (name to emoji, from github/gemoji, MIT), loaded by markdown.js only when needed; remake via `tools/gemoji/README.md` |
| `src/web/vendor/xterm.js`, `xterm.css` | xterm.js 6 and its fit addon (MIT), one ES module, imported by terminal.js when the first terminal opens; rebuild via `tools/xterm/README.md` |
| `src/web/vendor/mermaid.js` | Mermaid 11.17.2's browser build (MIT, 3.6 MB), fetched by diagrams.js only when a preview has a diagram; update via `tools/mermaid/README.md` |
| `CHECKS.md` | Checks by hand: the full pass every OS must pass, Windows' still to check, and when each OS last passed |
| `docs/memory.md` | How memory works across Nimium (text tabs, the viewer, images, chats), the size limits and the memory budget, and measurements |
| `docs/chat.md`, `editor.md`, `markdown.md`, `code-intelligence.md`, `terminal.md` | The user's product decisions per area (see Product decisions below) |
| `docs/frontend.md`, `docs/open-ends.md` | Calls and events between the page's modules; known gaps |
| `spikes/claude-headless/FINDINGS.md` | Claude Code's stream-json protocol and transcript format (undocumented; verified on 2.1.330, `nimble testclaude` passing on 2.1.337) |
| `spikes/terminal/FINDINGS.md` | What each PTY backend does and why (ConPTY's Ctrl+C flag, closing order, echo, throughput), and what passed on which OS |
| `tests/manual/markdown-html.md` | A Markdown file to check the preview by hand: raw HTML, emoji, plain code blocks, hostile HTML (with `logo.png`) |
| `tests/manual/mermaid.md` | Mermaid diagrams to check the preview by hand: each diagram type, a big one, syntax errors, hostile diagrams (click callbacks, HTML labels, `%%{init}%%` directives) |
| `tests/` | `tbigfile`, `tclaudestatus`, `tfiles`, `tgitignore`, `thaiku`, `thistory`, `tinstance`, `tnimcheck`, `toutside`, `tpty` (the PTY backend, real shells), `treview`, `tsearch`, `tshell`, `tspawn`, `tsuggest`, `tterminal`, `ttoolchain` (offline), `tclaude` (real Claude sessions); `fakesuggest.nim`, `fakeclaude.nim`, `fakehaiku.nim`, `fakeopen.nim` and `fakeecho.nim` are fakes that `tsuggest`, `tclaudestatus`, `thaiku`, `tshell` and `tspawn` compile |

Every module starts with a header comment that explains its design. Read it
before you change the module, and keep it up to date.

## Build, run, test

```
nim c -o:nimium.exe src/nimium.nim        # no warnings allowed; -o:nimium on Linux/macOS
./nimium.exe <folder> --port:8765 --no-open   # dev: open http://127.0.0.1:8765
nimble test                               # offline tests (every tests/t*.nim but tclaude)
nimble testclaude                         # real Claude sessions on Haiku, costs a few cents
nim r tests/tfiles.nim                    # one file
```

- On Windows, a running `nimium.exe` locks the file. Stop the server before
  you rebuild. If another session's server is using it, build to a different
  output path instead (`-o:<scratch>/nimium-dev.exe`): Neel resolves `webDir`
  against the source folder at compile time, so the copy still serves `src/web/`.
- Nimium always runs in Neel's serve mode: one shared window, and it runs
  until the power button, Ctrl-C or a closed terminal, not until the tab
  closes. Without `--port` it takes 8765 or the next free port. Without
  `--no-open` it opens the user's default browser, so always pass
  `--no-open` when you start it yourself.
- Use `127.0.0.1`, not `localhost`: Neel checks `Host` and `Origin`.
- One Nimium process serves one workspace folder, and only one may: a second
  `nimium` on a folder that has one prints its URL, opens it (unless
  `--no-open`) and exits with 0. So if a start "does nothing", look for a
  running Nimium on that folder.
- The frontend has no build step. Edits to `src/web/` show up after a page
  reload. Nim changes need a rebuild and restart. A release build
  (`-d:release`) packs `src/web/` into the exe, so web edits need a rebuild
  there; develop on the debug build.
- Previews in the Claude desktop app use `.claude/launch.json`. That file is
  gitignored because it holds machine-specific paths, so create it on each
  machine. Example entry: `{"name": "nimium-serve", "runtimeExecutable":
  "<repo>\\nimium.exe", "runtimeArgs": ["<some test folder>", "--port:8765", "--no-open"],
  "port": 8765, "url": "http://127.0.0.1:8765"}`. Use a scratch folder as the
  workspace so test chats and `.nimium/` don't land in the repo. If a Nimium
  is already running on that folder, the preview's process exits at once and
  nothing listens on its port.
- macOS, repo under `~/Desktop` or `~/Documents`: a binary started by the
  preview may not read the repo at all (a privacy prompt): it hangs in
  `getcwd` with the repo as its working directory (`absolutePath` always
  calls `getCurrentDir`), and when serving `src/web/` files (seen
  2026-11-26). Copy `src/` to the scratch folder (`rsync -a --delete src/
  <scratch>/src/`), build from the copy so Neel's `webDir` points there,
  re-sync after each web edit, and start it through `/bin/sh` with
  `["-c", "cd <scratch> && exec ./nimium-dev ws --port:8791 --no-open"]`.

## Neel

- The API is in the header comments of `~/.nimble/pkgs2/neel-2.2.0-*/neel.nim`
  and `neel/*.nim`.
- Exposed procs are top-level `{.expose.}` procs. They run on a worker pool and
  must be gcsafe. Read globals inside `{.cast(gcsafe).}`, and guard shared
  state with a lock, as the existing code does.
- JS calls them as `neel.name(...)`, which returns a Promise. Nim pushes to the
  page with `jsSend(window(id).js, "name", args)`, where the page has called
  `neel.expose("name", fn)`.
- A page reload keeps the same window id, so pushes go to the reloaded page.
  Pushes sent while it is reconnecting are lost.
- The port, and so the origin, can change between runs, so don't rely on
  `localStorage`. Keep per-workspace state in `<workspace>/.nimium/<name>.json`
  with `loadState`/`saveState` (`chats.json`, `layout.json`,
  `chats/<chat id>.json`).
- In serve mode a second tab or device takes the window over, and the first
  gets close code 4000 (power.js shows an overlay).

## Conventions

- Windows is the main development platform. The user also uses Nimium
  heavily on macOS, and Linux must be supported too. Keep the POSIX branches
  compiling: check with `nim check --os:linux` and `--os:macosx`.
- Tests cover Windows, macOS and Linux. Don't skip a test on one OS
  because a helper is hard to write there (shell
  scripts don't run on Windows): write fakes and helpers in Nim and compile
  them in the test, as `tsuggest` does with `fakesuggest.nim`. Skip only what
  the OS itself doesn't have (`renameat2` on Windows).
- Files use LF line endings, enforced by `.gitattributes`. A checkout from
  before that may still have CRLF files; with a clean tree, fix it with
  `git rm -r -q --cached .` then `git reset --hard`.
- Start child processes with `startChild` (`nimium/spawn`), never
  `startProcess`, `execCmdEx` or a fork of your own: Nimium spawns from many
  threads, and plain `startProcess` lets children inherit each other's
  pipes (and, on macOS and Linux, start in another thread's folder).
- No `std/re` or `std/nre` in Nim code: they load PCRE1 (`libpcre.so.3`)
  at run time, which Nim doesn't ship on Linux and Ubuntu 26.04 no longer
  has (seen 2026-12-09). Use `std/strutils`, `std/strscans` or `std/pegs`
  (pure Nim).
- Put model output and file content into the DOM with `textContent`, never `innerHTML`.
- Anything foldable in the chat (tool output, thinking, long messages) uses
  `<details>` / `<summary>` and keeps its text on the page while closed,
  never built only on open, so the chat's find bar (`chatfind.js`, which
  opens a closed `<details>` around a match it jumps to) and Chrome's own
  find can reach it. Hidden text that isn't in a `<details>` is skipped.
- Don't reuse the chat's global CSS class names `.tab`, `.pane` and `.dot` for
  other components. Give new components their own prefix (`.doc-tab`, `.history-item`, ...).
- The page's modules (`app.js`, `editor.js`, `layout.js`, `problems.js`,
  ...) are loosely coupled through `window.nimiumEditor`, `nimiumChat`,
  `nimiumLayout` and `nimium:*` DOM events; app.js never imports
  editor.js. Who calls what is in [docs/frontend.md](docs/frontend.md):
  read it before you add a call or an event between modules.
- Claude child processes get Nimium's whole environment, like `claude` in a
  terminal. Only when a Claude app started Nimium (`CLAUDECODE` or
  `CLAUDE_AGENT_SDK_VERSION` set) are all `CLAUDE*`/`ANTHROPIC*` variables
  dropped, so they use the user's own `claude auth login`. That's the case
  whenever an agent starts Nimium (a Claude Code shell, the desktop preview).
  `claudeStatus` uses the same environment (`childEnv`).
- To test without Claude Code or signed out, without touching the real
  login: start Nimium with a `PATH` that leaves `claude` out, or with
  `USERPROFILE` / `HOME` pointing at an empty folder (`CLAUDE_CONFIG_DIR`
  doesn't reach the chats when a Claude app started Nimium). Keep that
  folder's path short: Windows' 260-character limit breaks transcripts.
- Claude Code's wire protocol and transcript format are undocumented. Parse
  them defensively, skip anything unknown, and update FINDINGS.md when you
  learn something new.

## Product decisions

The user's decisions, with their reasons and dates, live in a doc per
area. **Before you change or plan anything in an area, read its doc**
(module header comments say how the code works; the docs say what the
user chose and why). New decisions go into the area's doc, dated, not
into this file.

| Before you touch... | Read |
|---|---|
| The chat: replies as Markdown, file links and paths in replies, tool cards, the context meter, the prompt cache clock, the model / effort / mode pickers, the message box, forks and side questions, voice (read aloud, Tidy, dictation, the Haiku calls), the Claude-missing banner | [docs/chat.md](docs/chat.md) |
| The Markdown preview, raw HTML, emoji, Mermaid, copying into Google Docs / Gmail | [docs/markdown.md](docs/markdown.md) |
| Editor tabs and the preview tab, the tree, changes on disk, select all, folding the panels, word wrap, the image viewer, languages and colors, find in files, files from the OS, Open with Default App | [docs/editor.md](docs/editor.md) |
| `nim check`, nimsuggest, definitions, completion | [docs/code-intelligence.md](docs/code-intelligence.md) |
| File sizes, big files, the viewer over 50 MB, the memory budget, long chats | [docs/memory.md](docs/memory.md) |
| The terminal panel, PTYs per OS, the bottom panel's Problems / terminal switch | [docs/terminal.md](docs/terminal.md) |
| A call or event between the page's modules | [docs/frontend.md](docs/frontend.md) |
| Claude Code's stream-json protocol, transcripts, control requests | [spikes/claude-headless/FINDINGS.md](spikes/claude-headless/FINDINGS.md) |
| Known gaps and bugs | [docs/open-ends.md](docs/open-ends.md) |
| Checks by hand per OS | [CHECKS.md](CHECKS.md) |

The rules every session needs:

- **Light code intelligence only, never running in the background.**
  Nothing runs unless the user asks or saves: no checks while typing, no
  completion per keystroke, no hover queries. Agents write most of the code,
  so agent↔editor integration, file management and UX polish come first.
- **Changes on disk show up by themselves; no refresh button** (decided
  2026-11-28). The one exception to "nothing in the background": every 2 s
  while the page is visible, one `diskStamps` call stats the folders on
  screen and the open files (a folder's time changes when an entry is
  added, removed or renamed); what changed is re-listed or reloaded. It
  never asks: tabs with unsaved changes wait for focus or a turn's end.
  No file watcher (it would need code per OS). Find in files keeps its ⟳:
  searches run only when asked.
- **Errors come from `nim check`**, run on save and after each Claude turn
  for the Nim files it changed, never while typing.
- **nimsuggest only on demand** (decided 2026-11-26): only for explicit
  questions (Cmd/Ctrl+click, Mod+I, Ctrl+Space), at most one process,
  stopped when idle. No language server.
- Shortcuts use CodeMirror's `Mod` (Cmd on macOS, Ctrl elsewhere), except
  Ctrl+Space on every platform (macOS takes Cmd+Space for Spotlight) and
  Ctrl+G, go to line in text tabs and the viewer (decided 2026-11-30, as in
  VS Code; Cmd+G stays next match on macOS, Mod+Alt+G works too).

### Ruled out or left for later

The user decided these; don't propose them again unless they bring it up.
Each area's doc has the reasons.

- Anything that runs by itself: checks while typing, completion per
  keystroke, hover queries, a resident nimsuggest, a language server, a
  file watcher, a refresh button (code-intelligence.md, editor.md).
- Regex in find in files: not planned (editor.md).
- Web images in the chat: shown as links, never requested (chat.md).
- Fast mode; logging or alerts for unhandled CLI events (chat.md).
- Naming chats with Haiku: people rename them themselves (chat.md).
- Restoring files when forking a chat: forks copy the conversation only;
  undoing a fork's file changes waits for the diff with Accept / Revert
  (chat.md).
- The selected text or columns in a Mod+L reference: lines only (chat.md).
- Reviewing Claude's edits: a side-by-side view (inline only for now),
  telling Claude about an undo, tracking changes made through Bash
  (editor.md).
- A vendored Markdown renderer: `markdown.js` is ours (markdown.md).
- The Markdown source as the plain-text copy: it's the words as shown
  (markdown.md).
- A plain wheel zooming the image viewer; a click or the cursor in the text
  pinning the preview tab; a setting to turn the preview tab off
  (editor.md).
- Dragging files out of the browser: Reveal replaces it (editor.md).
- Editing files over 50 MB, ever (memory.md).
- A Build / Run button or build panel: the terminal replaces it; Claude
  seeing or typing into the terminals: only Mod+L snapshots
  (terminal.md).
- Speech: Chrome's Web Speech API (Nimium isn't Chrome-only); a mic
  button before it works the same on every OS (people use their OS's
  dictation); local speech models (Whisper, Piper): later, not on the
  roadmap (chat.md).
- **Extensions are much further out** (said 2026-11-30): hooks for user
  extensions (Vim bindings, for example). Not on the roadmap yet; until
  then the README tells people to fork the repo and point an agent at it.

## Next up

The plan as of 2026-11-26, in order. Remove an entry when it's done.
Discuss each step with the user before starting it.

1. The open ends in [docs/open-ends.md](docs/open-ends.md).

## Working with the user

- They work directly on `main`.
- Ask before committing and before pushing.
- Verify UI changes in the browser preview (`127.0.0.1`) before calling them done.
- They work in Chrome only (said 2026-11-27). Check by hand in Chrome; Safari
  and Firefox issues get discussed when they come up, not tested for.
- A new feature's checks go into `CHECKS.md`'s full pass; what you
  couldn't check on Windows (by hand in Chrome, say) goes under Windows'
  "Still to check". Nothing goes under macOS or Linux, and keep it out of
  this file.
- Use Haiku for any real Claude test chats, with harmless prompts.
