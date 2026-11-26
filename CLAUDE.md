# nimium: notes for Claude

nimium is a browser-based IDE for Nim with a Claude Code chat sidebar. Most
code in this project is written by AI agents through that chat, with only a
little hand-coding. The user wrote [Neel](https://github.com/Niminem/Neel),
the library that connects the two halves.

The user develops on more than one Windows machine. Anything worth keeping
between sessions belongs in the repo (this file, README, module header
comments, `spikes/`), not in local Claude memory or notes folders.

## Layout

| Path | What it is |
|---|---|
| `src/nimium.nim` | Entry point: CLI args, workspace, page state in `<workspace>/.nimium/`, every `{.expose.}` proc |
| `src/nimium/claude.nim` | One `claude -p` stream-json child process per chat tab (owner thread, approvals, reload state) |
| `src/nimium/history.nim` | Reads Claude Code transcripts from `~/.claude/projects/` for the chat history list and replay |
| `src/nimium/instance.nim` | One nimium per workspace: OS lock on `.nimium/server.lock`, which holds the port |
| `src/nimium/files.nim` | Workspace file ops with path safety (pure, takes the root; Windows details inside) |
| `src/web/index.html`, `style.css` | Page and styles (dark theme, CSS variables at the top) |
| `src/web/app.js` | Chat sidebar: tabs, event rendering, approvals, history dropdown |
| `src/web/editor.js` | File tree and CodeMirror 6 editor tabs (ES module) |
| `src/web/layout.js` | Splitters between the panels |
| `src/web/power.js` | Power button (shut down) and the overlay shown when the server is gone |
| `src/web/nim-mode.js` | Nim syntax highlighting |
| `src/web/vendor/codemirror.js` | Committed CodeMirror bundle; rebuild via `tools/codemirror/README.md` |
| `spikes/claude-headless/FINDINGS.md` | Claude Code's stream-json protocol and transcript format (undocumented; verified on 2.1.330) |
| `tests/` | `tfiles`, `thistory`, `tinstance` (offline), `tclaude` (real Claude sessions) |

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
- nimium always runs in Neel's serve mode: one shared window, and it runs
  until the power button, Ctrl-C or a closed terminal, not until the tab
  closes. Without `--port` it takes 8765 or the next free port. Without
  `--no-open` it opens the user's default browser, so always pass
  `--no-open` when you start it yourself.
- Use `127.0.0.1`, not `localhost`: Neel checks `Host` and `Origin`.
- One nimium process serves one workspace folder, and only one may: a second
  `nimium` on a folder that has one prints its URL, opens it (unless
  `--no-open`) and exits with 0. So if a start "does nothing", look for a
  running nimium on that folder.
- The frontend has no build step. Edits to `src/web/` show up after a page
  reload. Nim changes need a rebuild and restart.
- Previews in the Claude desktop app use `.claude/launch.json`. That file is
  gitignored because it holds machine-specific paths, so create it on each
  machine. Example entry: `{"name": "nimium-serve", "runtimeExecutable":
  "<repo>\\nimium.exe", "runtimeArgs": ["<some test folder>", "--port:8765", "--no-open"],
  "port": 8765, "url": "http://127.0.0.1:8765"}`. Use a scratch folder as the
  workspace so test chats and `.nimium/` don't land in the repo. If a nimium
  is already running on that folder, the preview's process exits at once and
  nothing listens on its port.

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

- Windows 11 is the main platform. Keep the POSIX branches compiling: check
  with `nim check --os:linux` and `--os:macosx`.
- Files use LF line endings, enforced by `.gitattributes`. A checkout from
  before that may still have CRLF files; with a clean tree, fix it with
  `git rm -r -q --cached .` then `git reset --hard`.
- Put model output and file content into the DOM with `textContent`, never `innerHTML`.
- Don't reuse the chat's global CSS class names `.tab`, `.pane` and `.dot` for
  other components. Give new components their own prefix (`.doc-tab`, `.history-item`, ...).
- The chat (`app.js`) and the editor (`editor.js`) are loosely coupled:
  `window.nimiumEditor.openFile(rel)` and `refreshTree()`, plus DOM events
  `nimium:file-changed` {path} and `nimium:turn-ended`. The power button
  (`power.js`) uses `nimiumChat.busyCount()`, `nimiumEditor.unsavedPaths()`
  and `nimium:stopped`.
- Claude child processes run without the host's `CLAUDE*`/`ANTHROPIC*`
  variables, so they use the user's own `claude auth login`.
- Claude Code's wire protocol and transcript format are undocumented. Parse
  them defensively, skip anything unknown, and update FINDINGS.md when you
  learn something new.

## Product decisions

- **No nimsuggest or language server.** The user finds nimsuggest heavy, and
  agents write most of the code. Prioritise agent↔editor integration, file
  management and UX polish. If code intelligence comes up, suggest something
  lightweight and ask first.

## Discuss first: lightweight code intelligence

Raise this at the start of the next session, before other work. Once
decided, delete this section: either work on it, or move it to Next up (and
update Product decisions if nimsuggest is allowed).

- **Why:** the user finds nimsuggest heavy (CPU) in VS Code, but would like
  some code intelligence if it stays very light.
- **ned** ([github.com/foxoman/ned](https://github.com/foxoman/ned), a Nim
  IDE for Termux/Linux; see its `docs/guide/nim.md`) keeps nothing running:
  - Its own engine (index of files, stdlib, nimble packages) answers
    completion, hover, go to definition, references, rename, outline. Too
    big to copy.
  - Errors while typing: after a pause, `nim check` on the unsaved text via
    stdin, run in the file's folder (same imports and config); again on save.
  - nimsuggest is off by default. For what its engine can't answer it runs one
    nimsuggest for all questions about the lines on screen, then quits. If
    turned on: one resident process, restarted past 1500 MB.
  - On Nim 2.4+ it uses `nim nif` (resolved names and types) instead. We're on
    2.2.12; unverified here.
- **Measured here** (2026-11-25, Nim 2.2.12 nimsuggest, `--stdin
  src/nimium.nim`): start plus first answer about 3 s, 2.7 s CPU, peak
  180 MB; later `def` queries about 0.25 s; idle uses no CPU but keeps the
  memory. `def` on `jsSend` returned the right Neel location and doc comment.
- **Why VS Code hogs CPU:** constant queries (completion per keystroke, checks
  per change, highlighting), several instances, long-lived processes whose
  memory grows. Idle nimsuggest itself is cheap.
- **Options:**
  1. `nim check` errors: on save and after about 1 s pause, one run at a
     time, a new edit kills the old run, underlines in the editor plus a
     list. No nimsuggest. Shares error-line parsing with the build/run panel.
     Check whether Nim 2.2 reads stdin like ned; else use a temp copy.
  2. nimsuggest on demand: at most one process, started on the first question,
     project = the file asked about; only explicit questions (Ctrl+click go
     to definition, maybe hover after a delay), no completion or checks;
     unsaved text as a dirty file; killed after about 5 min idle or past a
     memory cap. First question waits about 3 s, later ones about 0.25 s.
  3. nimsuggest per question: 3 s and full CPU every time. Too slow.
  4. Copy ned's engine: too much work; agents write most of the code anyway.
- **Leaning toward:** 1 first, then 2. The user agreed this is likely the
  direction.

## Next up

The plan as of 2026-11-25, in order. Remove an entry when it's done.

1. Build/run panel: Build, Run, Stop for `nim c` / `nim r` on the current
   file or a chosen project file, output streamed into a bottom panel,
   `file.nim(12, 5) Error:` lines clickable to open the file at that line.
2. Agent↔editor: diff of each file Claude edits (Accept / Revert), send the
   selection or current file to the chat, tool cards open the file at the
   edited line.
3. Quick open (Ctrl+P) and find in files (Ctrl+Shift+F).
4. The open ends below.

## Open ends

Known gaps as of 2026-11-25. Remove an entry when it's fixed.

- Continuing a chat that's still open in another Claude app (terminal,
  VS Code, desktop) makes both processes write to the same transcript. nimium
  only shows a warning when the transcript changed in the last 10 minutes.
  `--fork-session` would avoid this, but nimium would then need to adopt the
  new session id from the `init` event.
- `--resume` may not find a session that was started from the same folder
  with a different drive-letter case (`c:\` vs `C:\`). The history list shows
  it, because it matches project folders case-insensitively.
- Chat history has no way to hide or delete entries. Long chats show only the
  last 1500 events.
- `claudeSessionState` (reload replay of approvals and busy state) has been
  checked by hand in the browser but has no automated test. `tests/tclaude.nim`
  could cover it.
- Nothing has run on Linux yet, only `nim check`. On the first run there,
  run `nimble test`: `tfiles` and `tinstance` cover the `renameat2` call in
  `files.nim` and the `flock` lock in `instance.nim`. macOS was verified on
  2026-11-25 (macOS 13, Intel, Nim 2.2.12, Claude Code 2.1.330): `nimble
  test` and `nimble testclaude` pass, the build has no warnings, and the
  browser check passed (editor, Cmd+S, Haiku chat with approval, history,
  reload, second launch, power button, delete to the Trash). Still to check
  on Apple Silicon / macOS 14+: `nimble test` and one delete from the tree.
- Deleting from the file tree goes to the Recycle Bin (Windows) or the Trash
  (macOS, `trashItemAtURL`). On Linux, `trashIn` in `files.nim` raises "not
  supported on this platform yet"; it needs the freedesktop trash (`gio
  trash`, or the spec's `~/.local/share/Trash` layout).
- The stream-json protocol and transcript format were only verified on Claude
  Code 2.1.330. After a CLI upgrade, run `nimble testclaude` and open an old
  chat from the history list.

## Working with the user

- They work directly on `main`.
- Ask before committing and before pushing.
- Verify UI changes in the browser preview (`127.0.0.1`) before calling them done.
- Use Haiku for any real Claude test chats, with harmless prompts.
