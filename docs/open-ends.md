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
  (`tests/tpty.nim` there first). Files outside the workspace are never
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
- Deleting from the file tree, deleting a chat from the history list, and
  undoing a file Claude created (review.nim) go to the Recycle Bin
  (Windows) or the Trash (macOS, `trashItemAtURL`).
  On Linux, `trashIn` in `files.nim` raises "not supported on this
  platform yet" (the page shows it); it needs the freedesktop trash (`gio
  trash`, or the spec's `~/.local/share/Trash` layout).
- The stream-json protocol and transcript format were only verified on Claude
  Code 2.1.330 and 2.1.325; what to run after a CLI upgrade is in `CHECKS.md`.

Found in the macOS pass (2026-12-07), to fix after it; only the `/tmp`
tabs and the overlay scrollbar are macOS-only:

- Mod+Z in the tree that removes a copy at the top level (`bulk (2)`)
  leaves the focus nowhere: the removed row had it, and `undoTree` then
  focuses `rowOf(selected)`, but `trashPath` set `selected` to the
  parent, `""`, which has no row. The next Mod+Z does nothing until a row
  is clicked. A copy inside a folder is fine (its folder gets the focus).
- The copy box jumps up when the short-lived notice above it hides after
  3 s (`#notices > [hidden]` takes no space), so a click aimed at Skip
  landed in the editor once, right after a Mod+C notice.
- Problems found twice: a check replaces only what the last check of the
  same file found, plus problems located in the checked file
  (`problems.js`). Saving `checkme.nim` and then `uses.nim`, which imports
  it, lists each error in `checkme.nim` twice (5 errors counted for 3).
- The Wrap button's tooltip says "Alt+Z" on macOS (`#sb-wrap` in
  `index.html`), where the tree's menu writes ⌥ for Option.
- The status bar overflows a narrow editor column: in a 1024 px window
  with the tree at 243 px and the chat at 422 px (editor 359 px, above
  its 320 minimum), its items need 393 px. `#sb-path` shrinks to nothing,
  `#sb-info` ("Ln 1, Col 1 Plain text LF UTF-8") doesn't shrink, and
  `#sb-wrap` lands past the bar's edge under the chat's message box,
  which takes its clicks.
- The Markdown preview's first showing can land below the cursor's
  height: images above the cursor's block load after `scrollToLine`
  placed it and push it down (82 px for two 64 px images in a 1280 px
  window); `keepPlace` follows only Mermaid drawings. Not only the first
  showing: each render makes new `<img>` elements, so cached images
  also load after `scrollToLine` (seen in Chrome with the cursor on
  `markdown-html.md`'s colspan `<td>`, line 105: the cell landed at the
  cursor's height, then the figure's logo above it loaded and Chrome's
  scroll anchoring moved the preview 825 → 866, leaving the cell 25 px
  low). That scroll isn't one `setScroll` left, so it counts as the
  user's (`userScrolled`), and going back to the source without
  scrolling follows the preview's top: the editor jumped 1671 → 1331
  (the cursor from 467 px to 806 px).
- CHECKS.md's `markdown-html.md` item says "no request but `logo.png`
  and `vendor/gemoji.js`", but the preview loads web images as they are
  (markdown.md), so scrolling to the hostile section requests
  `https://example.com/x.png` (lazy); the test file's intro rules out
  only `x`, `evil.png` and `evil.css`. The wording needs to match.
- `tests/manual/markdown-html.md`'s "Plain code blocks" section predates
  Mermaid: its `mermaid` block is now drawn (and `vendor/mermaid.js`
  requested), so the title and CHECKS' request list are out of date.
- `/tmp/x` and `/private/tmp/x` open as two read-only tabs of one file:
  on macOS `/tmp` is a link to `/private/tmp`, and outside files are
  told apart by the path as named (seen with a chat that read
  `/tmp/...` while a reply named the `/private/tmp/...` path).
- The chat's footer doesn't fit a default-width chat (about 430 px in a
  1680 px window): the model picker's label shrinks to "·" or "H." while
  the context meter keeps its 163 px. With "Accept edits" as the mode,
  the model label is gone and the Send button is cut off at the chat's
  right edge.
- A chat deleted while a terminal `claude` has it open comes back in
  Claude Code: quitting that `claude` writes a 2 KB transcript holding
  only metadata (cost state, last prompt, title), and `claude --resume`
  lists the chat again. Nimium's history list doesn't show it.
- With macOS's overlay scrollbars (System Settings, "Show scroll bars:
  Automatic"), the editor's tab bar doesn't grow when its tabs overflow:
  the scrollbar draws over the tab names while it scrolls.
- Signed out with `HOME` at an empty folder, sending in a chat whose
  transcript isn't there (an existing chat, from the real `HOME`) gives
  "Turn failed: error_during_execution" and "Claude exited (code 1)"
  instead of the not-signed-in note, and the dismissed banner doesn't
  come back. A new chat gets the note and the banner. Maybe only this
  test setup; a real `claude auth logout` wasn't tried.
