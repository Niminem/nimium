# Chat: decisions

What the user decided for the chat sidebar (`app.js`, `claude.nim`,
`history.nim`), with dates and reasons. The Markdown renderer it shares
with the preview, and copying from replies, are in
[markdown.md](markdown.md).
Read this before you change or plan anything here, so a choice the user
already made isn't undone or proposed again. How the code does it is in
each module's header comment. The rules for every session in CLAUDE.md's
Product decisions (nothing in the background, changes on disk, `nim
check`, shortcuts) apply here too.

Add new decisions here, dated. Anything that rules something out also gets
a line in CLAUDE.md's "Ruled out or left for later".

## Decisions

- **Chat replies as Markdown** (decided 2026-11-30): Claude's text replies
  in the chat go through `markdown.js`, like the preview (raw HTML through
  the same allowlist, emoji, code colored by fence language); user messages, tool cards, tool
  output, thinking and notes stay plain text (tool cards and tool output
  to be discussed later, thinking under Thinking blocks below; a subagent's messages under
  Subagents below; approval cards show
  the command or new text raw, with no colors or diff). **Live while
  streaming**: the reply is drawn again
  from its whole text at most every 100 ms (longer for long replies), and
  once more when its block ends; an open code fence runs to the end; the
  log follows the reply only while it is at its bottom, so the reader can
  scroll up while it streams and back down to follow it again (decided
  2026-12-02). **Mermaid drawn once the reply ends** (a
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

- **Reviewing Claude's edits** (decided and built 2026-12-03): a bar
  above every chat's message box (not an aside's), "4 files changed ·
  Undo all · Keep all", opening into the list of files with their
  `+12 −3` counts (green: created, amber: changed); a click opens the file
  at its first change. It lists every file under review, whichever chat
  changed it. Undo all asks first. The changes show inline in the editor,
  which has its own bar. The whole design is in [editor.md](editor.md)
  ("Reviewing Claude's edits"). Claude is not told about an undo.

- **Thinking blocks** (decided 2026-12-03): each thinking block shows in
  the log as a `<details>`, **closed by default**, its summary a live
  "Thinking…" line with an arrow (clicking it opens the block), then
  "Thought for N s". Open, the text sits in its own box of capped height
  that scrolls by itself: it follows new thinking while at its bottom,
  the reader can scroll up in it while it streams, and the main log keeps
  its own scroll. At the box's top or bottom **the wheel goes on
  scrolling the main log** (the browser's normal scroll chaining, no
  `overscroll-behavior: contain`; Chrome keeps one wheel gesture in the
  box it started in, so the next one moves the log). A turn can think
  again between tool calls, so one box per block. **Redrawn from the
  transcript too** (the user chose this on 2026-12-03 over live chats
  only, once it turned out a tab switch or a reload redraws the log from
  the transcript and would drop them): `history.nim` passes thinking with
  text, cut to 20,000 characters; chats from before have empty thinking
  and show none. The text is the API's thinking summary, not the raw
  reasoning (much shorter); every `claude` process asks for it with a
  control request (claude.nim "Thinking", FINDINGS.md); without it the
  thinking is empty. No extra cost: the model thinks the same either way.

- **Task list** (decided 2026-12-03; built 2026-12-03, notes below): the
  checklist Claude Code's apps show for multi-step work, a step at a time
  with a spinner on the current one. It comes from Claude's own
  `TaskCreate` / `TaskUpdate` tool calls, which headless sessions get only
  with `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` (FINDINGS.md "Task lists"; the
  desktop app's own list is a tool of its own that `claude -p` doesn't
  have). **Always on**: every chat's process gets the variable
  (`childEnv`), no setting; set only once the panel is built, since the
  docs say to opt in only when the app reads the calls. **Pinned above
  the message box**, like the review bar, so it stays in view however long
  the log gets: each task's `subject`, the one in progress with a spinner
  and its `activeForm` ("Creating count.nim"; the `subject` when the model
  left it out, as Sonnet does), done ones checked. **Folds to one line**
  ("2 / 4 · Creating count.nim"). **When it goes**: it stays until a turn
  ends with every task done, then becomes a short "4 / 4 done" line in the
  log; a new list replaces the old one. **No tool cards for it**: the
  `TaskCreate`, `TaskUpdate` and the `ToolSearch` that loads them (its
  query names only task tools) leave no card in the log, or a plan would
  add about ten. **Rebuilt from the transcript** after a reload, a
  replay, Load earlier or a fork (the calls and their results are there,
  as with thinking), not from `~/.claude/tasks/`. **Haiku is left as it
  is**: it doesn't make lists unless asked (tried 2026-12-03; Sonnet and
  Opus do), and no system prompt pushes it. **No panel in asides**:
  read-only and short. Parse defensively: `active_form`, `id` and
  `task_id` occur besides `activeForm` and `taskId`.
  **As built** (2026-12-03): asides don't get the variable either (the
  user's choice; an aside without it still reads its chat's whole prompt
  cache, measured: FINDINGS.md "Task lists"). The panel sits above the
  review bar; open, its head reads "2 / 4 tasks", folded "2 / 4 ·
  Creating count.nim" with the spinner (not kept across a reload). The
  done line is a `<details>` ("✓ 4 / 4 tasks done") that opens into the
  tasks. `TaskList` and `TaskGet` calls leave no card either. Ids go on
  across a session's lists, so a `TaskCreate` starts a new list only once
  every task of the old one is done, or when its id isn't above every id
  in it (a fork's ids start at 1 again); a list left unfinished (a stopped turn)
  stays, and later tasks join it, as in Claude Code's own store. A fork
  drops a list that was unfinished where it was made (fixed 2026-12-04,
  after the user's check in Chrome: a fork made mid-list showed the list
  with its spinner for good), since its own Claude Code has none of
  those tasks; a finished one leaves its done line there. A kept aside
  starts its list after its newest entry when kept. A
  `TaskUpdate` that fails ("Task not found", no `is_error`) changes
  nothing. A list that began before the part of a long chat that's
  loaded comes from the server (history.nim's `taskEvents`, one pass over
  the transcript up to there that parses only lines naming a task tool:
  about 7 ms per MB in the debug build, 2.4 in a release build, measured
  on a 117 MB file, Windows 11).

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

- **Prompt cache clock** (decided 2026-12-02): a clock icon after its own
  faint dot, between the context meter and the model, colored by the
  chat's prompt cache: hot (orange-red, not the error red, which would
  read as something wrong), warm in the last quarter of its lifetime
  (amber, 15 min of the 1 h cache: send something soon to keep it), cold
  once expired (blue: the next message writes the whole context to the
  cache again, which costs more), grey before anything is cached. Hover
  text with the time left; a click opens a popover like the model's:
  time left, last API call, lifetime, tokens cached, and the hit rate of
  the last turn's first call (measured, where the rest is worked out:
  each API call starts the lifetime again, and the server never says
  when it expires). The lifetime is read from each call's usage, not
  hardcoded (Claude Code writes 1 h caches; 5 min seen in overage).
  A call whose time isn't known is never taken for one made now: the
  clock stays grey, "not known" (2026-12-02, after a server built before
  the clock showed yesterday's chat as hot).
  When it redraws: after each API call and turn, when the chat is shown
  or the page comes back into view or focus, on hover, plus **one
  one-shot timer for the next color change** (at most two per cache,
  only for the active chat while the page is visible). The user first
  suggested a once-a-minute tick, then only turns and focus; the timer
  was kept so a cache going warm or cold shows while they work in the
  editor without touching the chat. No server calls.

- **Model, effort and permission mode** (decided 2026-12-01): under the
  message box, after the context meter, split by faint dots: the model
  and its effort (`Opus 5.5 · High`), then the mode (`Auto`), then Send;
  each opens a popover like the meter's. **In a narrow chat** (decided
  2026-12-07, after the macOS pass found a default-width chat cutting Send
  off and the model's label shrunk to "·"): when the footer doesn't fit on
  one row, the model, the mode and Send wrap to a second row under the
  meter and the cache clock, rather than anything giving way. The list comes from Claude Code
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

- **The chat's message box** (decided 2026-11-30): it grows with its
  text, from 2 lines up to 16 or half the chat pane (whichever is less),
  then scrolls; no corner grip. A drag bar on its top edge makes it taller
  (up to 70% of the pane) for the message being written: each chat tab
  keeps the dragged height until Send, a double-click on the bar goes back
  to auto, and it isn't saved across reloads. Japanese and Chinese input
  methods are not checked by hand (said 2026-12-02); the code still
  doesn't send on the Enter that ends a composition.

- **Slash commands** (decided 2026-12-02): typing `/` at the very start
  of a message opens a list of Claude Code's commands and skills over the
  message box, filtered as the first word is typed. **Only at the start of
  the message**, not after any space or new line: Claude Code runs a
  command only when the message begins with it, so a `/` further in is
  plain text and a list there would offer something that won't run (the
  user first asked for any `/` after a space or at a line start, then
  agreed). **No delay**: the user first suggested a second's wait, but the
  list is already on the page, so it opens at once; Escape closes it until
  the message stops starting with `/`, so a path like `/usr/lib` can be
  typed. Arrow keys, Enter or Tab, or a click put `/name ` in place of the
  first word; Enter on a fully typed name (or alias) sends. Each row has
  the name, the argument hint and the description; a command's aliases
  find it too (`/new` finds `/clear`). **The list comes from Claude
  Code**, never hardcoded: `initialize`'s `commands`, in the short-lived
  process that already answers the pickers (no tokens; FINDINGS.md), so
  the workspace's own commands and skills come too. A list over a minute
  old is asked for again when it shows (decided 2026-12-04), so a skill
  added while Nimium runs appears a moment later, with no reload.
  Checked 2026-12-02 on 2.1.330: nearly every listed command works
  headless; local ones answer with a plain text reply at no cost. **Left
  out of the list** (still typed by hand): `fast` (ruled out).
- **Commands that would change the session behind Nimium's back**
  (decided 2026-12-04) are Nimium's own, typed or picked from the list:
  - **`/clear`, and its aliases `/new` and `/reset`** (Claude Code's
    aliases too), open a new chat in a new tab, as the + button does, with
    the chat's model, effort and mode; the chat it was typed in stays as
    it is. `/clear <name>` names the new chat, as Claude Code's
    `/clear [name]` does. Claude Code's own `/clear` would move the
    process to a new session id while the tab stays tied to the old
    transcript. The user asked for `/new` as an alias before we knew
    Claude Code has it. Not in a side question (a note says so).
  - **`/model <name>` and `/effort <level>`** go through the pickers'
    own change, so the pickers follow, with a note in the chat ("Model:
    Sonnet 5.5 · High"). `/model` takes what the picker lists (its value
    or its name, any case) or `default`, and any other name Claude Code
    takes (`best`, a full model id): a running chat's `set_model` refuses
    an unknown one (the note says so, the picker stays); a chat not running
    keeps it unchecked, since `--model` takes any name, and the note says
    Claude Code checks it at the next message. `/effort auto` goes back to
    the settings' effort; a level the model doesn't have gets a note
    instead. Other `/effort` values (`ultracode`, typos) and both commands
    without an argument still go to Claude Code, which answers them.

- **`@` mentions** (decided 2026-12-03): a word starting with `@`, at the
  start of the message or after a space or a new line (not `a@b`), opens
  a list of the workspace's files and folders over the message box.
  **A pick becomes `(Reference: <path>)`**, the same form as Mod+L and
  drags from the tree (relative to the workspace, a folder ending in
  `/`), not Claude Code's own `@path`: in a terminal that pastes the
  file's contents into the message up front, and the reference rule
  (below) says Claude reads files itself (the user's choice). **Folders
  first** (the user's ask), but within each match level, so a weak
  folder match never pushes down a file whose name starts with the
  text. **Each row shows its folder**, greyed, besides the full path on
  hover (the user asked for hover): two files of the same name tell apart
  with the keyboard too. A bare `@` lists the open tabs' files, then the
  workspace's top level. The list is quick open's (`listFiles`, asked
  each time the list opens); the folders come from the files' paths, so
  empty folders never show. Workspace only, nothing outside it.

- **References in the message box** (decided 2026-12-02): Mod+L (Cmd+L /
  Ctrl+L) in the editor adds `(Reference: src/foo.nim, lines: 12-30)` (or
  `line: 12`) for the selection, a reference only, never the code pasted
  in: Claude reads the lines itself. In parentheses and inline, at the
  message box's cursor with a space on each side, so a reference can sit
  in the middle of a sentence; files and folders dropped on the chat use
  the same form, `(Reference: <absolute path>)`, no longer a line each.
  **Nothing selected: the whole file**, `(Reference: src/foo.nim)` (the
  user's choice over the cursor's line). One reference per selection.
  **Unsaved changes are saved first**, so the lines match the file on
  disk; no save, no reference. Text tabs (read-only ones too, by their
  absolute path outside the workspace) and **the viewer for files over
  50 MB** (the rows selected, a screenful at most: the viewer's own
  selection); not the Markdown preview or images, nor a file dropped on
  the editor (no path known; a notice says to drop it on the chat). A
  folded chat opens, no chat open gets a new one. CodeMirror leaves Mod+L
  free (its select line is Alt+L, Ctrl+L on macOS); Chrome's address bar
  loses the key only with the focus in the editor. **Lines only, no part
  of a line** (decided 2026-12-02): neither the selected text
  (`selected: \`foo\``) nor columns (`columns: 9-16`) for a selection
  within one line. The text makes the message long when there are
  several references, and Claude counts columns badly (it reads text in
  chunks), so it would often miss the exact spot. **Rows dragged from
  the tree** (decided 2026-12-02) add the same reference, with the path
  **relative to the workspace**, like Mod+L's (the chat runs there), not
  absolute like a drop from the OS. One row per drag: the tree has no
  multi-select. **A folder ends in a slash**, `(Reference: src/web/)`,
  from the tree and from the OS alike (in the path's own separator, `\`
  on Windows), so Claude can tell it from a file. While a drag the chat
  takes (from the tree or the OS) is over it, the active chat's message
  box wears the tree's gold drop outline, and the cursor shows a copy.

- **Answered approvals and Nimium's notes survive redraws** (decided
  2026-12-02): a chat is drawn again from its transcript when shown,
  reloaded, reopened from history or after a restart, and the transcript
  has neither the approval cards' answers nor the notes only Nimium makes
  ("Claude exited (code N)", "Turn failed: …", "Could not send/stop/answer:
  …", "Couldn't change the …"). They are kept in **one JSON file per chat**,
  `.nimium/chats/<chat id>.json`, saved whenever one is added, so an
  accidental reload keeps them too, not only a tab switch. An answered
  approval comes back as **the whole card** (the question, what was asked,
  its body) with its "Allowed." / "Denied." and no buttons, right after the
  tool card of the same `tool_use_id`. A note goes back **right after the
  transcript entry before it**, also above "Load earlier" (it shows when
  that part loads). Notes a redraw makes again by itself ("Stopped.", "The
  conversation was compacted here.", loading and transcript-missing notes,
  "Send a message to continue") and the "active in the <app>" warning are
  and "opened here as a fork" notes are
  not kept, so nothing shows twice. At most 300 items per chat, the oldest
  dropped first. Deleting a chat deletes its file (below).

- **Hiding and deleting chats in the history list** (decided 2026-12-02).
  **Hide, not archive**: one concept ("archive" was dropped as a second
  name for the same thing). Each row has an eye; a click hides the chat:
  it moves into a folded **"Hidden chats (N)"** section at the bottom of
  the list, built like the model picker's "Older models", where its row
  shows a crossed-out eye that makes it visible again. The hidden set is
  Nimium's own (`.nimium/hidden-chats.json`); Claude Code and other apps
  never see it. Hiding leaves an open tab alone. The filter box searches
  hidden chats too, and opens the section while it has matches there.
  **Delete**: a bin button on each row (and Del on a focused row), always
  after a confirmation. It moves the chat's transcript to the Recycle Bin
  / Trash, as the tree's delete does, with what else Claude Code keeps of
  the session (its `<id>/` folder of subagent transcripts and big tool
  results, its file history; FINDINGS.md), and forgets Nimium's own state
  for it (`chats/<id>.json`, the hidden set, chats.json). A chat open in a
  tab is closed first, its Claude process stopped. **Chats from other
  apps can be deleted too**: the confirmation says the chat is gone for
  Claude Code everywhere, in the same words on every OS ("goes to the
  trash", then "the claude command, IDEs, the Claude desktop app and so
  on"; the user's wording, 2026-12-02, after trying it), and warns when it
  is open in another app right now (see "Chats open in another app";
  where that can't be told, when another app wrote it in the last 10
  minutes). That warning is all Nimium does about it (decided 2026-12-07):
  a terminal `claude` that had the chat open writes a small transcript of
  metadata only (cost state, last prompt, title) when it quits, so
  `claude --resume` lists the chat again, empty; Nimium's history list
  doesn't (seen in the macOS pass). On
  Linux it fails with "not supported on this platform yet" until the
  trash is built there (open-ends.md). The server only deletes a chat it
  lists for the workspace, by its id; no path comes from the page.

- **Forking a chat** (decided 2026-12-02): to try another direction from
  a point in a chat and come back to the original later, like Cursor's
  Fork Chat. **The conversation only, never the files**: the fork sees
  the files as they are now, and the user tells the other chat what
  changed when they go back (Claude reads files again before editing
  them). Cursor keeps forking and restoring files apart too; a "throw
  away this fork's file changes" (`--rewind-files`) is left for the diff
  with Accept / Revert. **A fork icon on each of Claude's replies**,
  icon-only and on hover like the copy button; the last reply's covers
  forking from the end (no separate button on the tab). The fork opens
  in a tab **right after the original's**, titled **"↳ <title>"**
  (numbered when taken, see "Chat names"), with the same
  model, effort and mode. It's a session of its own (`--fork-session`,
  `--resume-session-at`): **the original is never touched**, and going
  back is switching tabs. Nothing runs until its first message. Forks
  are expected to be short-lived: deleting one is the history list's
  delete.

- **Chats open in another app** (decided 2026-12-04): a chat from the
  history list that another Claude Code (a terminal, VS Code, the
  desktop app) has open right now **opens as a fork**, so two processes
  never write to one transcript. Before, Nimium resumed it and only
  warned when the transcript had changed in the last 10 minutes; the
  fork costs a second chat in the history list. **Open right now, not
  "written lately"**: every running Claude Code keeps
  `~/.claude/sessions/<pid>.json` naming its session (FINDINGS.md "Live
  sessions"), and a file counts while its process lives, so a chat
  closed elsewhere a minute ago resumes as usual and one open but idle
  for an hour still forks. **Automatic, no question**: the fork is a
  "↳ <title>" tab like the reply's fork, of the newest entry when it
  opens (what the log shows), with a note saying why and that closing
  the chat in the other app and opening it again continues the original.
  Opening it again while that fork is unsent shows the same tab. The
  10-minute warning stays only where Claude Code keeps no such files
  (an older version).

- **Subagents** (decided 2026-12-04; built 2026-12-04, notes below; how
  Claude Code reports them is in FINDINGS.md "Subagents"): what a subagent does is
  seen in **a read-only chat tab of its own**, opened from its card, like
  Cursor's. The user chose a tab in the chat sidebar right after its
  parent chat's over a tab in the editor area (side by side with the
  chat, but editor.js would have to draw chats) and over the asides'
  floating panel. **The card** (the `Agent` tool; `Task` in older
  versions) shows the subagent's description and a live status line from
  the `task_progress` events ("Reading notes.txt · 2 tools · 14 s"), then
  "Done · 4 tools · 22 s"; a click opens the tab. **The main log no
  longer shows a subagent's messages** (today they're drawn into it live,
  unmarked, and dropped on a redraw), and its usage never counts in the
  context meter. **The tab**, titled "⤷ <description>": the subagent's
  prompt as the user message, then its thinking, tool cards and replies,
  drawn as in any chat; no message box (continuing a subagent with
  `SendMessage` is for later); not a chat (no history list entry, no
  name of its own to keep free). It's read from
  `<session>/subagents/agent-<id>.jsonl`, found by the `.meta.json`'s
  `toolUseId`, since the live events miss a lot (no partial text; a
  foreground subagent's thinking and final reply; a nested subagent's
  everything); while the subagent runs and the tab is open, the file is
  read again about once a second and merged with the live events by
  `uuid`. So it works for old and replayed chats too. A nested
  subagent's card in the tab opens its own tab the same way. **Not kept
  across a reload or a restart**: the card reopens it. **Approvals** for
  a subagent's tools stay in the main chat (they follow the chat's
  mode, checked 2026-12-04 in Ask and Auto; when it asks, it's the same
  `can_use_tool` with an `agent_id`). **A background subagent**
  ends Claude's turn early, and when it's done Claude Code starts a turn
  by itself with no user message: the main log shows a note, "↳ Subagent
  finished: <description>", then the turn, the chat busy as in any turn.
  **As built** (2026-12-04): the card's line while running is the last
  `task_progress` ("Reading a.txt · 1 tool · 2 s"; "Starting…" or
  "Running in the background" before one), not a ticking clock; at the
  end "Done", "Failed" or "Stopped" with the counts, from
  `task_notification` or the `Agent` result; a replay takes them from the
  result, the transcript's task-notification prompt, else meta.json's
  `finished` (unfinished with no Claude Code running: "Stopped"). An
  `Agent` call ended by Stop has an error result with Claude Code's
  rejection text: "Stopped", not "Failed", and no error text. The
  tab's header status repeats the card's line, and its dot shows while it
  reads. Approval cards say "The subagent “<description>” wants to use
  …". The tab opens right after the tab its card was clicked in, after
  that chat's subagent tabs already there; a nested one after its
  parent's tab the same way; closing a chat closes its subagents' tabs.
  **Live events aren't drawn in the tab**: they lack what the file has
  (the prompt as a prompt, thinking text), and one drawn first would keep
  the file's copy out (same uuid). Instead a live event the tab hasn't
  drawn makes it read the file at once, besides the read every second, so
  it follows as fast; the uuids keep anything from being drawn twice. A
  read starts at the byte the last one ended (only complete lines). It
  stops once meta.json says `finished` and a read after that brings
  nothing (Claude Code marks it ~0.1 s before writing the last record),
  or when no Claude Code runs for the chat. A subagent that ends with the
  `SubagentHandback` tool has that call's `message` drawn as its reply. A
  fork's tab of a card it copied reads the parent's files. No Ask aside
  in a subagent's tab (selection button off; an aside forks a chat, not a
  subagent), and Mod+L references go to its chat's box. A subagent's
  edits still reach the editor and the review as before.

- **Stopping background work** (decided and built 2026-12-04, with the
  user choosing both parts). A background subagent ends Claude's turn at
  once, so Stop, shown only while a turn was open, was gone while the
  subagent worked: there was no way to stop it. (The old open end, "Stop
  leaves a background subagent running", was wrong: with no `initialize`
  from Nimium, Claude Code's interrupt stops every background task, even
  with no turn open; FINDINGS.md "Stopping background work".) **Stop now
  shows while anything runs in the background** (Claude Code's
  `background_tasks_changed` list, kept by the server for a reload), with
  the status line saying what ("1 subagent running in the background",
  "… and 1 command") and its tooltip that it stops that too. It stays
  "stop everything in this chat", quietly, with no turn after: the
  interrupt stops the turn and background subagents, and the server
  sends a `stop_task` for each command Claude itself left running in the
  background, which the interrupt doesn't stop (found by the user's
  check, 2026-12-04). Such a command sends task events too; they're not
  a subagent's: its end shows "↳ Background command finished: <its
  description>" (or "stopped", "failed"), where it used to say
  "↳ Subagent finished". A "↳ … stopped" note no turn follows, and a
  "Cancelled." approval card, are gone after a redraw (Claude Code writes
  the stop to the transcript only when the next turn starts): left so on
  purpose, the card's "Stopped" is enough (the user, 2026-12-04). The tab's
  busy dot stays for turns only; the power button's question counts the
  chat. **A running subagent's card has a Stop of its own** (Claude
  Code's `stop_task`) that stops only that subagent, background or
  foreground: the card ends "Stopped" with no error text; a foreground
  one's turn goes on, and for a background one Claude Code starts a turn
  by itself to report it (a short one, as when a subagent finishes). Not
  chosen: Claude Code's `perTaskStopAffordance`, which would make Stop
  spare background subagents: "Stop stops everything" is simpler, and it
  would need an `initialize` for every chat. An approval a stopped
  subagent (or turn) was waiting on is cancelled by Claude Code
  (`control_cancel_request`): its card says "Cancelled." and takes no
  answer. meta.json's `stoppedByUser` keeps a stopped subagent's card
  Stopped after a reload, and its tab from waiting for an end.

- **Side questions, "asides"** (decided 2026-12-03): a throwaway
  conversation about a chat, like the terminal's `/btw`, so a quick
  question neither grows the chat's context nor needs a fork. **Three ways
  in, no right-click menu** (it would replace Chrome's own: Copy, Inspect,
  spelling) **and no shortcut** (the user's choice): an icon beside the
  fork icon on each reply (the aside sees the conversation up to that
  reply, like a fork from it); selecting text in a chat's log shows an
  **"Ask aside"** button by the selection (the whole conversation, the
  selection quoted in the aside's message box for the question to follow);
  and **`/btw <question>`** in the message box, Nimium's own entry in the
  `/` list (headless Claude Code has no `/btw`), sent at once. **It sees
  the whole conversation**: a fork in its own process, with the chat's
  model, effort and mode, which keeps the prompt cache (checked
  2026-12-03 on Haiku: after a three-turn chat its first call read 32k
  tokens from the cache and wrote 455; FINDINGS.md). **Read-only**: Read,
  Grep and Glob; every other tool is refused by a PreToolUse hook through
  the control protocol, which leaves the tool list (and so the cache) as
  it is; reads still follow the user's permission rules. **Follow-ups**
  in the same panel, a floating one over the editor that doesn't block it
  (the chat can still be read and scrolled), one aside per chat, the panel
  showing the active chat's. **Discarded on close**: an **× button** (the
  user's Mac has a virtual keyboard where Escape often doesn't work) and
  Escape. Closing stops it and deletes its session outright, not to the
  Recycle Bin / Trash (Nimium made it and never lists it; it would only
  pile up there); a page reload closes it too. It never shows in the
  history list. **Keep as fork** turns it into a tab right after its
  chat's, named like a fork ("↳ <title>"), with the conversation and the
  aside's questions and answers, and every tool from its next message.
  **Insert in chat**: an icon on each of the aside's replies, and an
  "Insert in chat" button on a selection in the aside, put the reply (or
  the selected part) into the chat's message box at its cursor, quoted
  with `>` under a label line, `(From a side question: "<question>")`;
  never sent by itself. The label matters more than the button: without
  it the chat's Claude would read text it has no memory of writing, and
  take it for its own. **Notes to Claude**: an aside's first message starts
  with a line saying it is a read-only side question the chat won't see
  (so it answers instead of trying to edit), and a kept fork's next
  message with one saying it can edit again (found 2026-12-03: without it
  the kept fork went on refusing, since its conversation said it
  couldn't). Both stay in the transcript, so a redraw shows them.

- **Voice: read aloud and Tidy, no mic button** (decided 2026-12-03;
  built the same day, details in the next entry). **No mic button for now**: people talk to the chat through
  their OS's dictation (Win+H on Windows, Fn twice on macOS), which
  already types into the message box. A page can't start the OS's
  dictation; the server could press Win+H on Windows, but macOS's
  dictation key can't be pressed reliably (and pressing keys for another
  app needs the Accessibility permission), and Linux desktops have no
  dictation. A button that works on one OS and is a hint on the others
  isn't worth having (the user's call). **Not Chrome's Web Speech API**
  for dictation: Nimium will be public and not Chrome-only, Firefox
  doesn't have it, Brave turns it off, and the audio goes to Google. A
  mic button comes only when it works the same on every OS, which means
  local speech models, left for later (below).
  **Tidy** (a working name): a button by the message box that sends its
  text to Haiku to clean up dictation, ten minutes of it included: filler
  words out, punctuation and paragraphs in, misheard code words fixed
  from the workspace's names (file names, symbols). Never rewritten or
  summarized: the words stay the user's. The result replaces the text,
  and Mod+Z brings back the original; nothing is sent. **Only on a
  click**: Nimium can't tell when the OS's dictation ends, and nothing
  runs by itself. Claude reads raw dictation fine; tidying is for the
  user reading it back and for the transcript, and code words are the
  one fix that matters to Claude.
  **Read aloud**: a speaker icon on each of Claude's replies, beside the
  fork and aside icons, on hover. **Rules on the reply's Markdown, not
  Haiku, decide whether it's plain** (instant, free): prose is read at
  once, lightly cleaned (a path said as its file name); code blocks,
  tables, a lot of inline code or a long reply go to Haiku first, to be
  rewritten for speaking. **Spoken by the browser** (`speechSynthesis`,
  on every OS and in every major browser; the voices are the OS's, so
  a voice picker), fed one sentence at a time: Chrome cuts long passages
  off after about 15 s with some voices, and speech can start on Haiku's
  first sentence. A second click stops it; one reply at a time. The chat
  model is not asked to add a spoken version to its replies (more text
  in the transcript, and it changes how the model answers).
  **Both Haiku calls** go through one lean `claude -p` on the server
  (the user's login, no API key): a short system prompt and no tools, to
  check, since a bare `claude -p` loads Claude Code's whole system
  prompt and tool list.
  **Local speech models are left for later** (said 2026-12-03, not on
  the roadmap): Whisper (whisper.cpp) for a mic button on every OS,
  Linux included, and Piper or similar for better voices. As discussed:
  each is a binary and a model file run as a child process on demand,
  like nimsuggest, with no Ollama, Python or GPU needed; Piper's state is
  to check (its MIT repo was archived in 2025 for a GPL, Python-first
  successor, as remembered, not verified), and sherpa-onnx might cover
  both with one install. The README lists it under "Much further out".

- **Read aloud and Tidy, as built** (decided 2026-12-03, from the build
  plan the user approved that day). Code: `speech.js`, `tidy.js`,
  `nimium/haiku.nim`; protocol findings in FINDINGS.md ("Lean one-shot
  calls").
  **The Haiku call**: `claude -p --model haiku --effort low` (Tidy:
  `medium`, see below) with our own
  system prompt, no tools, no MCP, no slash commands, no transcript
  (nothing in the history list); about 800 input tokens and 1.7 s to the
  first word, a fraction of a cent. `--effort low` because Haiku 5.5
  thinks by default and nothing else turned that off. It runs in an empty
  folder in the OS temp folder, never in the workspace: Claude Code loads
  CLAUDE.md from the working folder and its parents even with
  `--system-prompt`. The text goes in on stdin (Windows caps a command
  line at 32k characters), wrapped in tags, and the prompts say it's text
  to rewrite, never instructions. At most one read-aloud and one Tidy call
  at a time (a new one cancels the old); 60 s and 90 s timeouts; a page
  reload cancels them. Missing or signed-out Claude Code shows the chats'
  banner.
  **The speaker icon** is on every finished reply text, also on replies
  redrawn from the transcript and on an aside's; idle "Read aloud", a
  pulse while Haiku prepares, a stop square while it speaks. One reply
  speaks at a time across all chats: a second click stops it, another
  reply's icon switches, Stop in the voice bar stops it. Reading goes on
  through chat switches (a redrawn reply shows its icon speaking again,
  found by its transcript uuid); closing the chat's tab stops it, as does
  a reload.
  **Plain or Haiku**, decided on the drawn reply: plain (read at once)
  with no code block, diagram or table, at most 3 code spans that aren't
  paths and at most 2,000 characters; else Haiku rewrites it first, and
  its text is spoken sentence by sentence as it streams. The light
  clean-up on both: each heading, paragraph, list item and quote its own
  sentence(s); a path said as its file name with its line
  ("review.nim, line 142"); a link as its text, a bare URL as "a link";
  emoji dropped. If Haiku fails before its first words, the reply is read
  plainly with "A code block." and "A table." in their places.
  **Speaking**: the browser's `speechSynthesis`, one sentence at a time
  (`Intl.Segmenter`; over 250 characters split at `;` or `,`), each with
  a watchdog in case a voice never ends a sentence. Measured (nothing
  heard): sentence gaps of 45–180 ms; Chrome's Google voices fire no word
  boundaries and send the text to Google; Chrome refuses speech until the
  page has had a click, which the icon's click is.
  **The voice bar** above the message box while a reply is read ("Reading
  aloud · Stop · <voice> ▾ · 1×"); its popover lists the voices in the
  page's language first and the rest under "Other languages", online
  voices marked "online, text goes to Google" (or Microsoft), and the
  speeds 0.8×, 1×, 1.25×, 1.5×, 2×. The default is the system's default
  voice (local); online ones only when picked. Kept per workspace in
  `.nimium/voice.json`; a saved voice the browser lacks falls back to the
  default.
  **Tidy**: a button left of Send, enabled from three words up to 20,000
  characters (about 25 minutes of dictation). While it runs the box is
  read-only and the button says "Tidying…"; a click on it or Escape (in
  the box or on the button) cancels, and Enter doesn't send. **Medium
  effort** (decided 2026-12-03, after trying it): on low Haiku sometimes
  left spoken file and code names as they were said; matching them
  against the names needs a little thinking, and a few seconds more is
  fine for Tidy. Read aloud stays on low, where the first word matters.
  The same day `TidyPrompt` got self-corrections ("a name field I mean a
  names field": only the correction stays), full sentences even when
  there's one, and "can you ..." kept as asked; tried on three
  dictations, three runs each (Haiku still varies a little: a lowercase
  start or a name's case now and then). The result replaces the text once
  through `execCommand("insertText")`, so one Mod+Z brings the dictation
  back (checked in Chrome's engine). The names Haiku gets, about 1,500 at
  most (half a cent), most likely first: identifiers in code spans of the
  chat's last five replies, names declared in the open `.nim` tabs, the
  workspace's file and folder names, then names declared in its other
  `.nim` files (top-level routines, `type` and `const` items; files up to
  1 MB), scanned on the click only. The prompt removes fillers, false
  starts and repeats, adds punctuation, capitals and paragraphs, writes a
  word that sounds like a name as that name, and never summarizes,
  shortens, answers or adds anything.

- **Chat names** (decided 2026-12-02): **no two chats of a workspace
  share a name**. Every name Nimium gives a chat (a new chat's first
  message cut to 28 characters, a fork's "↳ <title>", one the user types)
  that another chat already has gets the next free number, " (2)",
  " (3)", ..., the same as Duplicate in the tree; a number already there
  is replaced, so forking "↳ Fix (2)" again gives "↳ Fix (3)". It's
  checked against the open tabs and the whole history list, hidden chats
  included, compared exactly. A name cut short in its tab or the header
  keeps its number in view ("↳ Reply with ex… (2)"). **Names are stored
  in Claude Code**
  (`custom-title`), so the tab and the history list show the same name
  (a terminal's `claude --resume` list hides Nimium's chats, headless
  sessions, FINDINGS.md): `--name` when a session starts, `rename_session`
  while it runs, and for a chat with no process a short-lived
  `claude --resume <id> --name` (about a second, no tokens). **Renaming in
  the header**: a click on the name turns it into a text box; Enter or
  clicking away renames, Escape cancels; no Save button (like F2 in the
  tree). A name the user types is numbered too when taken. Chats from
  before this keep the names they have. **No names made by Haiku** (said
  2026-12-04): people rename their chats themselves.

- **Moving chat tabs** (decided 2026-12-02): chat tabs are dragged
  anywhere along their bar, the same way as editor tabs (tabdrag.js; see
  "Moving tabs" in docs/editor.md, which has no fixed last tab here). The
  order is saved in chats.json, so it survives reloads and restarts.

- **Claude Code missing or signed out** (decided 2026-11-28): checked
  without tokens (`claude --version`, `claude auth status`) after the page
  loads, without holding it up, and again when a chat fails to start. A
  banner above the chats gives the fix (install guide, or `claude auth
  login` in a terminal) and Check again. A turn that fails with
  `authentication_failed` shows the banner too and stops its process, so
  the next message starts fresh after the sign-in. The editor never
  depends on Claude. A chat whose claude exits with an error checks
  again; a chat whose transcript is gone says so ("Start a new chat to go
  on") rather than "Turn failed: error_during_execution" and a "Claude
  exited" note asking to send again (decided 2026-12-07, from the macOS
  pass: signed out with `HOME` at an empty folder, an existing chat's
  transcript wasn't there and the banner didn't come back).
