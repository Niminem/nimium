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

- Terminals (2026-12-03): the macOS and Linux PTY backend has never run
  (`tests/tpty.nim` there first). Links in a terminal resolve relative
  paths from the workspace, so after a `cd` they may point wrong (or
  nowhere); files outside the workspace are never linked. Once, right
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

- `nim check` problems are kept for one run of Nimium (they survive a page
  reload): a restart empties the list until the next save. Files Claude
  changes through Bash are not checked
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
  Opening it as a fork (`--fork-session`, with `--session-id` so Nimium
  keeps choosing the id, as forks do) would avoid this, at the cost of a
  second chat in the history list.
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
- Slash commands typed by hand that change the session behind Nimium's
  back: `/clear` moves the process to a new session id, so the tab keeps
  the old transcript (a reload or restart shows the conversation from
  before the clear) and the history list gets a second chat; the `/`
  list leaves it out. `/model` and `/effort` with an argument change the
  running chat without the pickers following. The `/` list is read once
  per page load, so a skill added while Nimium runs shows after a reload.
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
- Deleting from the file tree, deleting a chat from the history list, and
  undoing a file Claude created (review.nim) go to the Recycle Bin
  (Windows) or the Trash (macOS, `trashItemAtURL`).
  On Linux, `trashIn` in `files.nim` raises "not supported on this
  platform yet" (the page shows it); it needs the freedesktop trash (`gio
  trash`, or the spec's `~/.local/share/Trash` layout).
- The stream-json protocol and transcript format were only verified on Claude
  Code 2.1.330 and 2.1.325; what to run after a CLI upgrade is in `CHECKS.md`.
