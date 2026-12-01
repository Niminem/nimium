# Nimium: notes for Claude

Nimium is a browser-based IDE for Nim with a Claude Code chat sidebar. Most
code in this project is written by AI agents through that chat, with only a
little hand-coding. The user wrote [Neel](https://github.com/Niminem/Neel),
the library that connects the two halves.

The user develops on more than one machine. Anything worth keeping
between sessions belongs in the repo (this file, README, module header
comments, `spikes/`), not in local Claude memory or notes folders.

## Layout

| Path | What it is |
|---|---|
| `src/nimium.nim` | Entry point: CLI args, workspace, page state in `<workspace>/.nimium/`, every `{.expose.}` proc, the two HTTP routes (`PUT /upload/<id>`, `GET /workspace/<path>` for preview images) |
| `src/nimium/claude.nim` | One `claude -p` stream-json child process per chat tab (owner thread, approvals, reload state, info requests for `/context` and `/usage` data), the chats' environment, `claudeStatus` (installed, signed in) |
| `src/nimium/history.nim` | Reads Claude Code transcripts from `~/.claude/projects/` for the chat history list and replay, by size from the end of the file (Load earlier) |
| `src/nimium/instance.nim` | One Nimium per workspace: OS lock on `.nimium/server.lock`, which holds the port |
| `src/nimium/files.nim` | Workspace file ops with path safety (pure, takes the root; Windows details inside), modified times for the page's 2 s disk check, the capped walk for quick open, chunked copies from the OS (temp file, clash modes), chunked saves of big files (replacing the file, keeping its permissions), images (by extension only) for the Markdown preview |
| `src/nimium/bigfile.nim` | The viewer for files over 50 MB, server side: a sparse line index per file, line ranges, find in chunks |
| `src/nimium/shell.nim` | The OS file manager: Reveal (Explorer / Finder / D-Bus), Open with Default App (`ShellExecuteExW` / `open` / `xdg-open`, which files may run), and finding a file dropped on the chat in the file manager's selection |
| `src/nimium/search.nim` | Find in files: plain-text search over quick open's file list (files over 50 MB in 16 MiB chunks), numbered searches so a newer one cancels older ones |
| `src/nimium/nimcheck.nim` | `nim check` on one file, the compiler-message parser (reusable for build output), placing problems in the workspace |
| `src/nimium/suggest.nim` | nimsuggest on demand: one process on an owner thread, `def` (and next `sug`), its limits, the external files it points to |
| `src/nimium/outside.nim` | Files outside the workspace the page may open: those a nimsuggest `def` pointed to or a chat named (tool calls' file paths, absolute and `~` paths in replies), canonical paths |
| `src/nimium/toolchain.nim` | The real `nim` / `nimsuggest` behind choosenim's shims (`nim dump`'s prefix dir), the stdlib folder |
| `src/nimium/pipes.nim` | Non-blocking reads of a child's stdout (used by `claude`, `nimcheck` and `suggest`) |
| `src/web/index.html`, `style.css` | Page and styles (dark theme, CSS variables at the top) |
| `src/web/app.js` | Chat sidebar: tabs, the model / effort and permission mode pickers, event rendering (Claude's replies as Markdown with markdown.js, live while streaming; Mermaid through a DiagramSet per chat; file links into the editor; copy buttons on code blocks), approvals, history dropdown, files and folders dropped on it ("Reference: <path>"), the not-installed / not-signed-in banner; hidden chats empty their log, long chats load by size; the message box that grows with its text and its drag bar; the context meter and its details popover |
| `src/web/editor.js` | File tree (drag and drop, Mod+Z undoes moves, copies dropped from the OS with the clash box, Reveal, Open with Default App) and CodeMirror 6 editor tabs (ES module) with one preview tab while browsing, read-only tabs for files outside the workspace and for one file dropped on the editor, image tabs, viewer tabs; the memory budget, chunked saves |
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
| `src/web/layout.js` | Splitters between the panels, folding the tree and the chat away (handles, Ctrl+H / Ctrl+Alt+H, drag past the minimum), the problems panel's height and open state, the word wrap switch (Alt+Z, status bar) |
| `src/web/problems.js` | When `nim check` runs, the problems it found, the problems panel and status bar counts |
| `src/web/power.js` | Power button (shut down) and the overlay shown when the server is gone |
| `src/web/nim-mode.js` | Nim syntax highlighting (a StreamLanguage) |
| `src/web/languages.js` | Which language colors a file (by name or extension) or a Markdown code block (by fence), loading the language bundle on first use; the `syn-*` highlighter shared by the editor and the preview |
| `src/web/vendor/codemirror.js` | Committed CodeMirror bundle (the core); rebuild via `tools/codemirror/README.md` |
| `src/web/vendor/codemirror-langs.js` | Committed CodeMirror languages besides Nim (477 KB), imported by languages.js on first use; built with the core by `tools/codemirror` |
| `src/web/vendor/gemoji.js` | GitHub's emoji shortcodes (name to emoji, from github/gemoji, MIT), loaded by markdown.js only when needed; remake via `tools/gemoji/README.md` |
| `src/web/vendor/mermaid.js` | Mermaid 11.17.2's browser build (MIT, 3.6 MB), fetched by diagrams.js only when a preview has a diagram; update via `tools/mermaid/README.md` |
| `CHECKS.md` | Manual checks still to run on Windows, macOS and Linux, and when each OS last passed |
| `docs/memory.md` | How memory works across Nimium (text tabs, the viewer, images, chats), the size limits and the memory budget, and measurements |
| `spikes/claude-headless/FINDINGS.md` | Claude Code's stream-json protocol and transcript format (undocumented; verified on 2.1.330) |
| `tests/manual/markdown-html.md` | A Markdown file to check the preview by hand: raw HTML, emoji, plain code blocks, hostile HTML (with `logo.png`) |
| `tests/manual/mermaid.md` | Mermaid diagrams to check the preview by hand: each diagram type, a big one, syntax errors, hostile diagrams (click callbacks, HTML labels, `%%{init}%%` directives) |
| `tests/` | `tbigfile`, `tclaudestatus`, `tfiles`, `thistory`, `tinstance`, `tnimcheck`, `toutside`, `tsearch`, `tshell`, `tsuggest`, `ttoolchain` (offline), `tclaude` (real Claude sessions); `fakesuggest.nim`, `fakeclaude.nim` and `fakeopen.nim` are fakes that `tsuggest`, `tclaudestatus` and `tshell` compile |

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
  with `loadState`/`saveState` (`chats.json`, `layout.json`).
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
  the OS itself doesn't have (the Linux trash, `renameat2` on Windows).
- Files use LF line endings, enforced by `.gitattributes`. A checkout from
  before that may still have CRLF files; with a clean tree, fix it with
  `git rm -r -q --cached .` then `git reset --hard`.
- Put model output and file content into the DOM with `textContent`, never `innerHTML`.
- Anything foldable in the chat (tool output, thinking, long messages) uses
  `<details>` / `<summary>` and keeps its text on the page while closed,
  never built only on open, so the chat's find bar (`chatfind.js`, which
  opens a closed `<details>` around a match it jumps to) and Chrome's own
  find can reach it. Hidden text that isn't in a `<details>` is skipped.
- Don't reuse the chat's global CSS class names `.tab`, `.pane` and `.dot` for
  other components. Give new components their own prefix (`.doc-tab`, `.history-item`, ...).
- The chat (`app.js`) and the editor (`editor.js`) are loosely coupled:
  `window.nimiumEditor.openFile(rel, {focus, preview})` and `refreshTree()`
  (`openFile`, `reveal` and `openExternal` open in the preview tab unless
  passed `preview: false`), plus DOM events
  `nimium:file-changed` {path} and `nimium:turn-ended`. Links in Claude's
  replies use `nimiumEditor.reveal` / `openFile`, `showFolder(rel)` (a
  folder, in the tree) and `notice`; app.js is a classic script and
  imports `markdown.js` and `diagrams.js` itself (`import()`), never
  editor.js or mdpreview.js. `problems.js` listens
  to those and to the editor's `nimium:file-saved` {path},
  `nimium:path-moved` {from, to, isDir} and `nimium:path-deleted` {path}, and uses
  `nimiumEditor.setProblems`, `reveal`, `toRel` and `nimiumLayout.toggleProblems`.
  `layout.js` folds the side panels: it uses `nimiumEditor.focus()` (focus
  out of a panel that folds), `nimiumEditor.setWrap(on)` (word wrap), and
  marks the chat's handle on `nimium:approval-waiting` (app.js); `search.js` opens a folded tree with
  `nimiumLayout.showPanel("files")`.
  `definition.js` is imported by `editor.js`, which hands it the active
  doc and a way to open a location (`reveal`, `openExternal`).
  `completion.js` is imported by `editor.js` too and shares the definition
  popup for its notes (`showNote`). So is `quickopen.js`: `setupQuickOpen`
  gets the host element, `open(path)` (`openFile`) and the open tabs' paths.
  `chatfind.js` (find in the chat) uses `nimiumChat.active()` (the active
  chat's tab, pane and log) and `nimium:chat-activated` (app.js), and
  nothing from the renderers. Its bar is `textfind.js`'s `TextFinder`,
  which `mdpreview.js` uses too, with its own highlight names.
  `mdpreview.js` is imported by `editor.js`, which owns the tabs and the
  source/preview switch and hands it the pane, `open` (a linked file),
  `showFolder` (a linked folder, in the tree) and `onDoubleClick`; it
  renders with `markdown.js`, which knows nothing of the editor, and
  hands the marked Mermaid blocks to a `DiagramSet` (`diagrams.js`, which
  knows nothing of either) with `around(oldEl, swap)` to keep its scroll
  place when a drawing arrives.
  `imageview.js` is imported by `editor.js` the same way: it gets the pane
  and `onChange` (the status bar), editor.js hands it a source per tab and
  keeps each tab's zoom (`state`).
  `search.js` (find in files) stands alone, like `problems.js`: it uses
  `nimiumEditor.reveal(path, line, col, {toCol, focus, preview})` and
  `nimiumEditor.selectedText()`; app.js's Edit cards pass `toLine` (a
  range of lines) or `find` (the first match of a text) to `reveal` and
  `openExternal`. The power button
  (`power.js`) uses `nimiumChat.busyCount()`, `nimiumEditor.unsavedPaths()`
  and `nimium:stopped`.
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
- **nimsuggest only on demand** (decided 2026-11-26; the user finds a
  resident nimsuggest heavy, as in VS Code). Only for explicit questions:
  Cmd/Ctrl+click or Mod+I (definition popup) and Ctrl+Space. At most one
  process, started on the first question (measured 2026-11-26, macOS Intel,
  Nim 2.2.12: 1.8 s and 65 MB for a small file, 3.2-4.5 s and 180 MB for
  Nimium itself, then about 0.25 s per question, about +1 MB per question
  while editing). Project = the file asked about, kept for files in its
  folder or below and outside the workspace. Unsaved text goes as a dirty
  file in the temp folder, only when the tab is unsaved. Stopped after 5 min
  without a question, past 500 MB after an answer, on no answer in 30 s (first
  question) / 10 s, and always on shutdown. No language server.
- **Completion** (decided 2026-11-26): Ctrl+Space only, one `sug` question
  at the cursor. Rows show kind, name and signature; the info panel beside
  the list shows heading, module and doc. Lists are never capped (2086
  entries for an empty prefix in nimium.nim) and keep nimsuggest's order.
  Typing filters on the page; backspacing past the asked prefix asks once
  more; any other character closes it. Enter or Tab accepts. Parameter hints
  (`con`) are left for later.
- **Definitions outside the workspace** (stdlib, nimble packages) open in a
  read-only tab with a lock; clicking the lock unlocks editing after a
  confirm. The server reads and writes only files a nimsuggest answer
  pointed to or a chat named in this run (`outside.nim`). Cmd/Ctrl+click
  took over from CodeMirror's add-a-cursor, which is now Alt+click (as in
  VS Code).
- Shortcuts use CodeMirror's `Mod` (Cmd on macOS, Ctrl elsewhere), except
  Ctrl+Space on every platform (macOS takes Cmd+Space for Spotlight) and
  Ctrl+G, go to line in text tabs and the viewer (decided 2026-11-30, as in
  VS Code; Cmd+G stays next match on macOS, Mod+Alt+G works too).
- **Select all** (decided 2026-11-30): Mod+A never selects the whole page.
  In the editor area (the text, the tab bar, the preview; editor.js) it
  selects the active file: its text in a source tab, the rendered document
  in a Markdown preview, nothing in image tabs and SVG previews, and
  nothing in the viewer for files over 50 MB, with a notice (it only holds
  the lines on screen). In a chat (its tab, its messages; app.js) it
  selects that chat's messages. Inputs keep their own.
- **Folding the side panels** (decided 2026-11-28): the file tree and the
  chat fold away for the editor. A gold tab on each one's editor side
  (staying at the window edge while folded), literal Ctrl+H (tree) and
  Ctrl+Alt+H (chat) on every platform, never Mod: Cmd+H is macOS's Hide.
  Ctrl+H is taken from Chrome's History page (Windows) and CodeMirror's
  delete-backward (macOS), caught first on `window`; if that causes
  trouble, the fallback is Ctrl+B / Ctrl+Alt+B. Dragging a splitter 40 px
  past the panel's minimum folds it, dragging a folded one out opens it at
  its minimum. A panel opens at the width it had; folded state and widths
  live in `layout.json`.
- **Word wrap** (decided 2026-11-28): one switch for every tab, off by
  default, kept in `layout.json`: Alt+Z anywhere (as in VS Code; Option+Z
  on macOS, caught on `window` like Ctrl+H) or Wrap in the status bar.
  layout.js owns the setting and calls `nimiumEditor.setWrap`, which
  reconfigures each doc's `wrapping` compartment. Wrapped rows start at the
  line's own indentation (a line decoration per indented line; lines that
  indent with tabs are left alone).

- **Markdown preview** (decided 2026-11-30): a toggle per `.md` /
  `.markdown` tab, not side by side: Mod+Shift+V (Cmd+Shift+V on macOS,
  Ctrl+Shift+V elsewhere, only with the focus in the editor area so the
  chat keeps Chrome's paste-as-plain-text) or the eye button, shown on
  Markdown tabs only. Tabs open on the source. The preview renders the
  tab's text, unsaved changes included, and follows changes on disk.
  Our own renderer (`markdown.js`, DOM nodes, never innerHTML), not a
  vendored one. **Raw HTML as on GitHub** (decided 2026-11-30): an
  allowlist like GitHub's sanitizer (`details`, `div align`, `img`, `kbd`,
  `sub`, tables, ...; `href` and `src` go through the link and image
  rules), built with `createElement`, never parsed into the page; open tags
  hold the Markdown blocks after them (`<details>` around Markdown);
  `<script>`, `<style>` and the like show as text (GFM's tag filter), other
  tags vanish and keep their text. `:emoji:` shortcodes with GitHub's names
  (gemoji), never in code. Code blocks are colored by their fence's
  language, as in the editor (see "More languages" below); any other fence,
  or none, stays plain. **Mermaid diagrams are drawn** (decided 2026-11-30, since
  agents write them into docs a lot): Mermaid vendored (11.x; 12.4's
  build is 5.8 MB), loaded only when a preview has a diagram, run in a
  sandboxed iframe (Mermaid has had XSS bugs; GitHub does the same) with
  `securityLevel: "strict"`, which `%%{init}%%` can't change, and the
  drawing shown as an `<img>` of the SVG, so nothing in it runs or loads;
  plain SVG text labels (no `<foreignObject>`); a dark theme in Nimium's
  colors; a diagram Mermaid can't parse shows its code and Mermaid's
  message. Accepted limits: a diagram's text isn't found by the preview's
  find bar, no zoom or pan (a very wide diagram is scaled down to the
  preview's width). Relative links open workspace files in the editor
  (`#L12` at the line, other Markdown files in their preview) and reveal
  folders in the tree; web links open in a new tab; other schemes stay
  inert. Workspace images come from `GET /workspace/<path>` (image types
  only, sandboxed); web images load as they are. Going to the preview lands
  on the cursor's block at the cursor's height; back to the source follows
  the preview's top only if it was scrolled; double-click goes to the
  source at that word. Mod+F in the preview is its own find bar, like the
  chat's.

- **Chat replies as Markdown** (decided 2026-11-30): Claude's text replies
  in the chat go through `markdown.js`, like the preview (raw HTML through
  the same allowlist, emoji, code colored by fence language); user messages, tool cards, tool
  output, thinking and notes stay plain text (tool cards, tool output and
  thinking to be discussed later; to do as well: a subagent's output (the
  Task tool) is skipped entirely, only its card shows; approval cards show
  the command or new text raw, with no colors or diff). **Live while
  streaming**: the reply is drawn again
  from its whole text at most every 100 ms (longer for long replies), and
  once more when its block ends; an open code fence runs to the end; the
  log keeps today's scrolling. **Mermaid drawn once the reply ends** (a
  half-written diagram is an error), as code until then, by one
  DiagramSet per chat; a drawing that arrives keeps the log at its bottom
  if it was there, else the reader's place. **No web images in the chat**
  (an injected prompt could make Claude write an image URL that carries
  data out, and showing it would send it): http(s) images, Markdown or
  `<img>`, show as a link with their alt text, nothing is requested;
  workspace images (relative to the workspace root, or absolute inside
  it) load through `GET /workspace/<path>`, `data:image/` too. The
  preview keeps loading web images. **File links open in the editor**:
  relative to the workspace root or absolute inside it, in the preview
  tab, at the line for `:12`, `:12:3`, `:12-30` and `#L12`; a folder shows
  in the tree; web links open in a new tab; other schemes stay inert.
  **Files outside the workspace too** (decided 2026-12-01: scratch notes,
  plans, references): absolute and `~/` paths in links and the file paths
  on tool cards open read-only with the lock, like the stdlib's, if a chat
  in this run named them (a tool call's file path, or the path anywhere in
  a reply; replayed chats count). A link's `C:\...` keeps its backslashes
  (`\.claude` is no escaped dot). **Edit cards open at the edit**
  (decided 2026-12-01): the changed lines selected, from the first hunk
  of the result's `structuredPatch` (live `tool_use_result`, a trimmed
  copy in replays); until the result comes, or without one, the first
  match of `new_string`; not found, the top. Write and NotebookEdit cards
  open at the top. The lines are those right after the edit (later edits
  above shift them). **Paths in code spans and plain text**
  (decided 2026-12-01; Claude Code writes `` `src/app.js:42` `` far more
  than Markdown links) **link only once the server says they exist**
  (`chatPaths`, one stat each), so `std/os` or and/or never become dead
  links: code spans take absolute, `~/` and relative paths and bare file
  names (`app.js`, linked when one workspace file has that name, from quick
  open's list, walked at most once per turn); prose only takes clear ones
  (absolute, `~/`, relative with an extension, or a bare name with a
  line). Asked when a reply's block is finished, cached per page, the "no"
  answers dropped after each turn. Measured 2026-12-01 (Windows 11): the
  scan adds about a tenth of a 45 KB prose reply's render time, about as
  much as the render in a reply with 1,200 path-like spans (~5 ms); 20
  paths ask in ~12 ms; the walk took 17 ms for this repo and ~0.5 s for
  20,000 files.
  **A copy button on code blocks** (not on Mermaid blocks), icon-only
  with an `aria-label`, so neither the find bar nor a selection of the
  message picks it up; it shows on hover. Measured 2026-11-30 (Windows
  11): a 31 KB reply takes about 13 ms per drawing, so whole re-renders
  stay; no tail-only rendering.

- **Context and usage** (decided 2026-11-30): a context meter left of
  Send (where the session's cost used to be) shows how full the chat's
  context window is (`32k / 1M · 3%`), live from each API call's usage
  (and from the transcript for a reopened chat), amber from 80% of the
  compaction point (guessed as the window minus 33k until the details
  have told it, since they're never asked by themselves); the window and
  compaction point are kept in chats.json, so a reload shows the whole
  meter at once. A click opens a popover upward over the log, not the
  header or the status bar: Context (the `/context` breakdown by category;
  dotted leaders from name to number, and the row under the pointer is
  bold with its piece of the bar marked, so the eye can follow a row;
  lists folding open: skills, MCP, messages with each tool's calls and
  results; system tools by name only, loaded and deferred in one list,
  since Claude Code gives a headless session no per-tool counts, nor its
  memory files, nor which tools are deferred), This session (the conversation's cost at API list prices, shown
  on purpose although the user is on a subscription, for comparing costs
  later; model, lines, API time, last turn), Account (the plan's limits
  with reset times, as `/usage` shows them). Its data comes from the
  `get_context_usage` and `get_usage` control requests (FINDINGS.md):
  asked when the popover opens, never by themselves, no tokens. A reopened
  chat's process is started to answer; a new chat's isn't (it would fix
  the model). **Unhandled events stay unlogged** (the user's choice: the
  CLI has over 100 event subtypes; no console logging or alerts for them).

- **Model, effort and permission mode** (decided 2026-12-01): under the
  message box, after the context meter, split by faint dots: the model
  and its effort (`Opus 5.5 · High`), then the mode (`Auto`), then Send;
  each opens a popover like the meter's. The list comes from Claude Code
  itself (`list_models`, `get_settings` in a short-lived process at page
  load, no tokens), never hardcoded: aliases first, pinned older versions
  folded under "Older models", effort levels per model. **Changeable
  mid-chat** (control requests, from the next turn). **New chats follow
  Claude Code's settings** (model, effort, `defaultMode`), and start in
  Auto when no mode is set. **Every mode**, Bypass included (processes
  start with `--allow-dangerously-skip-permissions`, which only allows it).
  **No fast mode** (the user's choice; it's off headless anyway). The
  header shows the chat's title in the middle ("New chat", then the first
  message; headless sessions make no AI title).

- **Copy into Google Docs and Gmail** (decided 2026-11-30): a copy from
  a chat reply or the Markdown preview pastes into Docs and Gmail like a
  normal light document. Chrome's own copy writes each element's computed
  styles into the HTML (our dark background, pale text, fonts), so
  `richcopy.js` builds the clipboard's HTML again from the selection:
  plain tags (headings, lists, quotes, tables, links, bold, code), no
  colors or classes, a few inline styles that look right on white (code
  in Courier New on light gray, table borders, the quote's bar), no syntax
  colors; buttons, icons and hidden text left out; workspace images and
  Mermaid drawings as PNG data (a drawing keeps its dark colors, on the
  page's background). **The plain-text copy is the words as shown**, not
  the Markdown source (the user's choice). The editor's source view and
  inputs copy as before.

- **Image viewer** (decided 2026-11-30, modeled on VS Code): png, jpg,
  gif, webp, avif, bmp and ico open in a read-only image tab (no text, no
  dirty state), from `GET /workspace/<path>`, or from the File when
  dropped from the OS onto the editor. Centered on a checkerboard, fitted
  to the pane (never upscaled), pixelated above 100%. **Zoom is
  Ctrl+wheel (Cmd+wheel on macOS) only**, around the pointer, fit to
  3200%; a trackpad pinch arrives as ctrl+wheel and works too. **A plain
  wheel never zooms** (the user's choice, so Mac and Linux trackpads
  scroll as usual): it pans, as does a drag. A click toggles fit and
  100%; the second click of a double-click always fits (no click waits
  for a second one). Mod+0 / Mod+= / Mod+- in the viewer. The status bar
  shows `1920×1080 · 240 KB · 150%`. Images follow the disk like text tabs
  (zoom kept at the same size). **SVG opens as text** (it's source), with
  the Markdown preview's toggle (eye button, Mod+Shift+V) to the same
  viewer, rendering the tab's text, unsaved edits included, as an `<img>`
  blob, so no script in it runs. Other binary files (PDF, audio, video)
  and non-UTF-8 text stay refused for now.

- **Find in files** (decided 2026-11-27): Enter only, never while typing.
  Plain text, case insensitive unless Match case (Aa) is on; Whole word
  (ab). Capped at 2,000 matches. **No regex, not planned**: complex
  lookups go to an agent. (`std/re` would need a PCRE DLL that most
  machines lack; if it ever comes back, use the pure-Nim nim-regex
  package, not `std/pegs`, whose syntax isn't regex.)

- **Claude Code missing or signed out** (decided 2026-11-28): checked
  without tokens (`claude --version`, `claude auth status`) after the page
  loads, without holding it up, and again when a chat fails to start. A
  banner above the chats gives the fix (install guide, or `claude auth
  login` in a terminal) and Check again. A turn that fails with
  `authentication_failed` shows the banner too and stops its process, so
  the next message starts fresh after the sign-in. The editor never
  depends on Claude.

- **Files from the OS** (decided 2026-11-27). Chrome gives a dropped
  file's contents, never its path. On the tree: always a copy, sent in
  8 MiB chunks to `PUT /upload/<id>` (Neel reads whole bodies; no size
  cap), renamed into place at the end; dropped folders merge; a clash waits
  in a box that stays up (Replace for files only, Skip, Keep both as
  `foo (2).nim`, "Do this for the rest"); copies are not in tree undo. On
  the editor: one file opens read-only through a File System Access handle,
  the lock asks Chrome for write access, saves go to the original; nothing
  is copied. On the chat: "Reference: <path>" (files and folders), the path found in the
  file manager's selection; nothing is copied. Dragging out of the browser
  was ruled out (Chrome-only `DownloadURL`, single files); Reveal in File
  Explorer / Finder / Open Containing Folder replaces it.

- **Open with Default App** (decided 2026-11-30): for files the editor
  can't show (PDF, audio, video, Office, archives), the tree's menu (files
  only; a folder is Reveal's job) and the "Can't open" banner (binary or
  too large workspace files) hand the file to the OS, as a double-click
  would, the same on Windows, macOS and Linux. No Windows-only Open With…
  picker; Windows shows its own picker for a type with no app. Programs
  and scripts (`runsWhenOpened` in `shell.nim`: a fixed extension list,
  `PATHEXT`, execute bits) open only after a confirm. Previews of PDF,
  audio and video in the editor may come later; serving them would need
  byte ranges on the HTTP route.

- **Preview tab** (decided 2026-11-30, as in VS Code / Cursor): browsing
  files fills one preview tab (name in italics) instead of piling up tabs.
  Opens as preview: a single click in the tree, quick open, find in files,
  problems rows, go-to-definition (outside-the-workspace tabs too), file
  links in the chat's tool cards, links in the Markdown preview, images
  like any file. Opening another file as a preview replaces the one there,
  in the same place in the tab bar, dropping its tab state. **Pinned (a
  normal tab) by:** any edit (typing, paste, undo/redo that changes the
  text, a replace from the find bar; a reload from disk doesn't count),
  Mod+S, a double-click on its file in the tree (or Enter / Cmd+Down there,
  the keyboard's double-click; both still focus the editor), a
  double-click on the tab, and a new file made in the tree. **Not pinned
  by:** scrolling, **a click or the cursor in the text** (the user's
  choice), focus, Mod+F, the Markdown / SVG source-preview switch. An
  already open file just shows its tab (normal or preview). A file dropped
  from the OS opens in a normal tab. No setting to turn it off. Open tabs
  aren't saved across reloads, so neither is the flag. External tabs lost
  their italics (the lock marks them); italics now mean the preview tab.

- **The tree follows the active tab** (decided 2026-11-30, VS Code's auto
  reveal): whenever a tab becomes active, however it got there, its file
  becomes the tree's selection (the gold bar, which New File / New Folder
  use), the folders above it open, and its row scrolls into view if it is
  off screen (`followInTree` in editor.js). It never takes the focus or
  shows a folded tree, and a folder collapsed afterwards stays collapsed
  until another activation. Files outside the workspace leave the tree alone.

- **Big files and memory** (decided 2026-11-30; how it works, limits and
  measurements in [docs/memory.md](docs/memory.md)). Files up to 50 MB open
  in a normal editable tab; saves over 8 MB go in 8 MiB chunks and replace
  the file (keeping its permissions; written into it where replacing can't
  be done); Neel's message limit is 128 MiB. `nim check` skips files over
  5 MB, the Markdown preview is off over 1 MB. A memory budget estimated at
  3 bytes per character of the open text tabs: the status bar shows it from
  100 MB, amber from 400 MB; a file that would pass 500 MB waits behind a
  banner listing the biggest tabs to close (files under 1 MB always open;
  nothing closes by itself). Files over 50 MB open in a read-only viewer
  (no editing of files that big, ever): lines read from the server as they
  scroll into view, find on the server, find in files over them too.
  Files over 50 MB dropped on the editor from the OS stay refused (a
  page-side viewer may come later). Only the active chat keeps its messages
  on the page; long chats open on their last 3 MB of transcript, with Load
  earlier and Load all (asking above 50 MB).

- **More languages: colors only** (decided 2026-11-30). Editor tabs, and
  code blocks in the Markdown preview and in chat replies, color JavaScript, TypeScript (JSX,
  TSX), Python, JSON, CSS, HTML, Markdown, Shell, YAML, TOML, C, C++,
  Rust, WebAssembly text (`.wat` / `.wast`), XML (and SVG) and GDScript
  (`.gd`, ```` ```gdscript ```` / ```` ```gd ````), which uses the plain
  Python colors as they are: no mode or keywords of its own. The official
  `@codemirror/lang-*` packages where they exist, `@codemirror/legacy-modes`
  for Shell, TOML and WebAssembly text. They live in their own vendor file
  (`codemirror-langs.js`, 477 KB) loaded the first time a tab or code block
  needs one, like Mermaid; the core bundle stays (415 KB, +14 KB for the
  names the two share). Anything else is plain text, in the editor, the
  preview and the chat (no more Nim colors for other or unnamed fences).
  The same colors everywhere (`languages.js`'s `syn-*` classes, Nim's palette).
  Only highlighting, indentation and folding come along: no completion,
  checks or keymaps from the language packages; nimsuggest and `nim check`
  stay Nim only. The table of extensions and fence names is `LANGS` in
  `languages.js`; adding a language is in `tools/codemirror/README.md`.
- **The chat's message box** (decided 2026-11-30): it grows with its
  text, from 2 lines up to 16 or half the chat pane (whichever is less),
  then scrolls; no corner grip. A drag bar on its top edge makes it taller
  (up to 70% of the pane) for the message being written: each chat tab
  keeps the dragged height until Send, a double-click on the bar goes back
  to auto, and it isn't saved across reloads.

- **Extensions are much further out** (said 2026-11-30): hooks for user
  extensions (Vim bindings, for example). Not on the roadmap yet; until
  then the README tells people to fork the repo and point an agent at it.

## Next up

The plan as of 2026-11-26, in order. Remove an entry when it's done.
Discuss each step with the user before starting it.

1. Agent↔editor, in this order (suggested 2026-11-27):
   - Send the selection or the current file to the chat. Small; to decide:
     a `path:12-30` reference only, or the code pasted in.
   - Diff of each file Claude edits, with Accept / Revert. To discuss with
     the user before building: inline in the editor or side by side; one
     edit or everything a turn changed in the file; Revert needs the file
     as it was, so Nimium must keep a copy when the tool request arrives,
     before the edit runs; edits through Bash are never seen (the same gap
     as `nim check`).
2. Build/run panel: Build, Run, Stop for `nim c` / `nim r` on the current
   file or a chosen project file, output in a bottom panel, error lines
   clickable (reuse `parseMessages` in `nimcheck.nim`). When a build or run
   ends, call `syncWithDisk` (editor.js) so its output shows at once, not
   on the next 2 s disk check.
3. The open ends below.

## Open ends

Known gaps as of 2026-11-26. Remove an entry when it's fixed. What still
needs a check by hand on each OS (Windows, macOS, Linux), and when each last
passed, is in [CHECKS.md](CHECKS.md), not here.

- nimsuggest 2.2.12 crashes (SIGSEGV) on `sug` for a file outside the
  project's imports that imports Neel; the trigger is somewhere in
  `neel/browser.nim`'s code (found 2026-11-26). `suggest.nim` retries such a
  question once with the file as the project (decided with the user over a
  narrower project rule, which would restart nimsuggest for every
  `src/pkg/*.nim`). Worth a minimal repro for Nim's issue tracker.
  Parameter hints (`con`) are not built yet.

- `nim check` problems live only in the page: a reload empties the list
  until the next save. Files Claude changes through Bash are not checked
  (only Edit/Write/MultiEdit/NotebookEdit report paths).

- nimsuggest sees unsaved text only for the file asked about, not unsaved
  edits in other open files. `sug` on a blank line needs a workaround
  (`blankStatementAt` in `suggest.nim`). nimsuggest leaves out locals and
  parameters in some places, with or without it: after `let x =`, or with
  the cursor at the start of a word. On Windows nimsuggest writes a `> `
  prompt before each answer (`stripPrompt` in `suggest.nim`). `def` on an object
  type shows `type Obj = Obj`: nimsuggest gives the type's own name as its
  signature there.

- Continuing a chat that's still open in another Claude app (terminal,
  VS Code, desktop) makes both processes write to the same transcript. Nimium
  only shows a warning when the transcript changed in the last 10 minutes.
  `--fork-session` would avoid this, but Nimium would then need to adopt the
  new session id from the `init` event.
- The Markdown renderer leaves out footnotes and math formulas (shown as
  text), and follows lazy continuation lines and rare emphasis cases only
  roughly (see `markdown.js`). Raw HTML nests by a tag
  stack with a few of a browser's implied closes, so odd HTML (misnested
  inline tags across emphasis, `</div>` closing past a table) can come out
  differently from GitHub. Relative links and images don't
  resolve in files outside the workspace.
- Chats are named after their first message: headless sessions make no
  AI title. Later: name them with a short Haiku call after the first turn.
- Chat history has no way to hide or delete entries. After switching chats,
  answered approvals lose their "Allowed." mark and notes from before the
  switch are gone (the transcript has neither).
- `claudeSessionState` (reload replay of approvals and busy state) has been
  checked by hand in the browser but has no automated test. `tests/tclaude.nim`
  could cover it.
- Quick open and find in files list every file but dot-folders and
  `nimcache`; they don't read `.gitignore` yet (`node_modules`, `build/`
  etc. show up). The `listFiles` link test in `tfiles` only covers file symlinks where the OS
  lets the user make them (not on Windows without Developer Mode); folder
  links (junctions on Windows) are covered everywhere.
- Find in files has no replace across files and no include/exclude globs.
  Results don't follow later edits (⟳ searches again).
- A file dropped on the chat on Linux gets only the copy-the-path notice:
  Linux file managers have no interface to ask for their selection (unless
  Chrome there passes a `text/uri-list`, which is used; unverified).
- Deleting from the file tree goes to the Recycle Bin (Windows) or the Trash
  (macOS, `trashItemAtURL`). On Linux, `trashIn` in `files.nim` raises "not
  supported on this platform yet"; it needs the freedesktop trash (`gio
  trash`, or the spec's `~/.local/share/Trash` layout).
- The stream-json protocol and transcript format were only verified on Claude
  Code 2.1.330 and 2.1.325; what to run after a CLI upgrade is in `CHECKS.md`.

## Working with the user

- They work directly on `main`.
- Ask before committing and before pushing.
- Verify UI changes in the browser preview (`127.0.0.1`) before calling them done.
- They work in Chrome only (said 2026-11-27). Check by hand in Chrome; Safari
  and Firefox issues get discussed when they come up, not tested for.
- What you couldn't check (other OSes, other browsers, by hand) goes into
  `CHECKS.md` under that OS; keep it out of this file.
- Use Haiku for any real Claude test chats, with harmless prompts.
