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
- Chat history has no way to hide or delete entries. When deleting a chat
  is built, it must delete the chat's `.nimium/chats/<id>.json` too (its
  answered approvals and notes, `saveChatItems` in `nimium.nim`).
- A saved approval or note whose transcript entry isn't on the current
  branch (a rewind) shows at the end of the chat, and in a chat longer than
  one chunk only after Load all. A note made in a chat hidden since the
  page loaded is placed after the transcript's newest entry, read when the
  note is made; a live event arriving in that moment can put it one entry
  late.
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
