# Manual checks

What still has to be checked by hand, and when each OS last passed.
Automated tests (`nimble test`, `nimble testclaude`) cover the Nim side;
these are the things only a person at the machine can see: the browser,
the keyboard, the OS's own prompts.

How this file works:

- **The full pass** is the same on every OS. An OS passes when every check
  in it passes there; then update its "Last verified" with the date and
  versions. Anything added since an OS's last date is unchecked there, so
  macOS and Linux keep no lists of their own: their next pass covers
  everything.
- **Windows is tested first** (decided 2026-12-02), then macOS and Linux,
  each in a full pass of its own (macOS passed on 2026-12-07, Linux on
  2026-12-09). Checks you couldn't run go into Windows' "Still to check", never
  under macOS or Linux.
- **A new feature** adds its checks to the full pass, with `Mod` for
  Cmd/Ctrl.
- **Windows' "Still to check"** holds what didn't pass, or passed only in
  the Claude desktop browser pane, in the last Windows pass. Remove an
  entry when it passes.

Browser checks are for Chrome (and Edge on Windows), the browser the user
works in. Safari and Firefox are not checked; problems there get discussed
when someone runs into them.

## The full pass, on every OS

On a new machine, after big changes, and before an OS counts as passing.

- `nimble test` passes; `nim c -o:nimium.exe src/nimium.nim` has no warnings.
- `nimble testclaude` passes (Haiku, a few cents). Afterwards no
  `*nimium-tclaude-*` folder is left in `~/.claude/projects/`.

Then in Chrome by hand:

- The editor and Mod+S.
- The tree: create, rename (also case-only), delete to the Recycle Bin /
  Trash, drag and drop (into a folder, onto a file, to the top level, a
  held closed folder opens, a folder with an open tab, a name clash,
  problems following a move and a delete) and Mod+Z in the tree undoing a
  move (not Chrome's or the editor's undo). The tree's keys: F2 renames,
  Enter on a file opens it with the focus in the editor (on macOS Enter
  renames and Cmd+Down opens), Delete (Cmd+Backspace on macOS) deletes,
  Shift+F10 or the menu key opens the menu, the focus stays on the row.
- Collapse All, with folders open three levels deep: from a file's menu, a
  folder's and the empty tree's, and Ctrl+Shift+click (Cmd+Shift+click on
  macOS) on a file, a folder and below the rows (no file opens, no folder
  toggles); reopening a top folder shows its subfolders closed; the
  selection and the focus land on the top-level row; the active tab's
  folders reopen on the next tab switch.
- Copy and paste in the tree: Mod+C on a file and on a folder, Mod+V on a
  folder (into it), on a file (into its folder), on the copied folder's own
  row (beside it, `src (2)`) and in the same folder (`foo (2).nim`, no
  question); a taken name elsewhere asks (Replace for a file over a file
  only, Skip, Keep both); Replace reloads the file's open tab; a folder
  into its own subfolder is refused; Paste in the row's menu and the empty
  tree's menu names what it pastes. Duplicate on a file and on a folder
  with subfolders: the copy's name opens with `foo (2)` selected, a name
  typed there sticks, Escape keeps `(2)`. A folder of thousands of files
  shows "Copying…" until it's done. Mod+Z removes a copy (to the Recycle
  Bin / Trash; asks only with unsaved changes in it), a duplicate named
  right away in one step, newest first with moves; two copies of a
  top-level file pasted at the top level, then Mod+Z twice: both go, the
  focus on the row now in the first one's place. Files and folders copied
  in the file manager, then Mod+V on a row: they're copied in (as a drop
  is), and a copy in the tree made after them wins, and the other way
  round; text copied elsewhere pastes nothing (a notice). Copy Path
  (Shift+Alt+C, Cmd+Alt+C on macOS) gives the absolute path with the OS's
  separators, Copy Relative Path (Ctrl+Shift+Alt+C, Cmd+Shift+Alt+C) the
  workspace-relative one with `/`; both paste into another app. (If a key
  does nothing, look in `chrome://extensions/shortcuts`: an extension
  had taken Alt+Shift+C on 2026-12-02.)
- Files from the OS: files and folders dragged in from the file manager (a
  folder with subfolders merging into an existing one, each kind of clash
  with Replace / Skip / Keep both and "Do this for the rest", a file over
  8 MiB for the progress, Cancel; a short notice, from Mod+C on a row
  while the clash box waits, shows below the box and never moves it); a file dropped elsewhere on the page
  doesn't replace Nimium; one file dropped on the editor (read-only tab,
  the lock asks Chrome for write access, Mod+S writes the original); files
  and folders dropped on the chat from a file manager window and from the
  Desktop ("(Reference: <path>)", inline at the message box's cursor;
  several files in a row; a folder ends in `\`); Reveal in the tree's menu.
- Tree rows onto the chat: a file and a nested file give
  `(Reference: src/main.nim)`, a folder `(Reference: src/)`, inline at the
  message box's cursor; the message box's gold outline while over the
  chat (also for a drag from the OS), gone after the drop, after leaving
  the chat and after Escape; no chat open makes a new one; moves
  inside the tree and Mod+Z still work; a row dropped on the editor adds
  nothing.
- Open with Default App: a text file with spaces, `&` and `%` in its name
  (`notes & 100% ^x.txt`) opens in its app under its own name; a PDF from
  the tree's menu and from the "Can't open" banner (which closes); a type
  with no app (the OS's picker or a notice); a script (`run.bat`) asks
  first, Cancel runs nothing and OK runs it; a folder has no such item;
  the server refuses a missing file, a folder, `..` and an absolute path
  (from the console). Windows may put up its own "Pick an app" first for
  any launch of a `.pdf`: that's Windows asking, not a failure.
- `nim check` on save and after a Claude turn, the problems panel; a click
  on a problem opens the file at its line. Saving a file with errors, then
  a file that imports it: each error is listed and counted once. After a page reload the counts,
  the panel and the marks in the editor are back at once. After a restart
  of Nimium they are back too, except for the problems of a file changed
  while Nimium was stopped (and those another file's check found in it).
  A `.nim` file Claude changes through Bash (`sed`, `echo >`) is checked
  when the turn ends; one it deletes through Bash loses its problems.
- Definition popup, read-only stdlib tab, unlock and save; Ctrl+Space with
  filtering and Enter, the crash retry on a file that imports Neel;
  Alt+click for a second cursor.
- Quick open (Mod+P) and find in files (Mod+Shift+F) from the editor, the
  tree and the chat input (no print dialog, the key isn't Chrome's); Esc
  closes quick open and leaves find in files, the focus back where it was.
  Find in files: search on Enter, Aa and ab, Unicode matches, the 2,000
  cap, collapse, ⟳ shows the results after an edit. In a workspace whose
  `.gitignore` names `node_modules/`, `/build` and `*.log` with
  `!keep.log`, a `src/.gitignore` with `gen/`, and `secret.txt` in
  `.git/info/exclude`: quick open, find in files and `@` in the chat leave
  out every file under those (`keep.log` stays); the tree shows them all.
- The editor's find bar (Mod+F): at the top, Enter / Shift+Enter, the
  toggles, the replace row, Esc; its counter ("3 of 12", "No results",
  "N matches" after an edit).
- Find in the chat (Mod+F after a click on a chat's tab, message text or
  input: highlights, counter, Enter / Shift+Enter scroll to each match,
  count follows a streaming reply, Esc returns the focus; Mod+F in the
  editor still opens the editor's bar, on the tree or the page background
  Chrome's find).
- Folding the tree and the chat (handles, Ctrl+H and Ctrl+Alt+H from the
  editor, tree and chat input, Chrome's History page staying shut, drag
  past the minimum and back out, kept across a reload).
- Word wrap (Alt+Z from the editor, tree and chat input, the Wrap button
  and its tooltip, ⌥Z on macOS,
  every open tab follows, re-wrapping when the chat folds, wrapped rows at
  the line's indentation, Home / End / Down along visible rows, the find
  bar, a problem underline, the definition popup and Ctrl+Space on wrapped
  rows, kept across a reload). The status bar in a narrow editor column
  (a 1024 px window, the chat dragged wide, the editor near its 320 px):
  the path goes, then the info is cut short with "…", and Wrap stays
  inside the bar and clickable.
- Changes on disk from a terminal with the browser window unfocused but
  visible (a file added, renamed, deleted, an open folder deleted: the tree
  follows within about 2 s; a clean open tab reloads; a tab with unsaved
  changes asks only once the window gets focus; nothing is lost while a new
  name is being typed in the tree; a file Claude makes shows at once); a
  minimized window or background tab sends no `diskStamps` calls
  (DevTools, Network, WS frames), and they resume once it shows again.
- The Markdown preview (Mod+Shift+V and the eye button, live updates from
  disk, workspace and web images, links to a file, a `#L12` line, a
  folder, another `.md` at a `#heading`, a `#heading` in the same file, a
  web link in a new tab; tabs keeping their mode and scroll; the preview at
  the cursor's height, back to the source at the preview's top after
  scrolling, double-click to the word; Mod+F in the preview; Mod+Shift+V in
  the chat's box still pastes as plain text).
- `tests/manual/markdown-html.md`, which says what each part should show:
  raw HTML, emoji shortcodes, the hostile cases with no dialog, a clean
  console and no request but `logo.png`, `vendor/gemoji.js` (that one
  only once the preview renders), `vendor/mermaid.js` (its diagram) and
  `https://example.com/x.png` (once scrolled near the hostile section);
  find opening a closed `<details>` and two nested ones; double-click on
  an HTML block to its own line; the preview opening at an HTML table
  cell (the colspan one) at the cursor's height and staying there as the
  images above it load, also the second time, then back to the source
  without scrolling: the editor doesn't move; `<a name>`
  and `#user-content-` anchors; an HTML relative link opening the image.
- `tests/manual/mermaid.md`, in a debug and a release build: every diagram
  drawn in the dark theme, the two errors as code plus Mermaid's message,
  the hostile ones running and loading nothing (no request to example.com,
  no dialog, a clean console), no request for `vendor/mermaid.js` until a
  preview with a diagram shows, a changed diagram redrawn alone (its old
  drawing dimmed until then) while the others stay, the preview at the
  cursor's height after the drawings arrive, double-click on a diagram to
  its fence. In DevTools: the drawing frame has an opaque origin and its
  CSP blocks fetch, images and eval; a frame that navigated away is
  replaced by a new one.
- Claude's replies as Markdown in the chat (a Haiku chat asked for a
  heading, list, table, Nim and shell code blocks, a mermaid flowchart,
  links to a workspace file at `:5`, `:9:8` and `#L2`, an absolute path, a
  workspace image and a web image `https://example.com/x.png`: formatted
  while it streams with the Mermaid block as code, the drawing once the
  reply ends with the log still at its bottom (and the reader's place kept
  when a drawing arrives above the view), no request to example.com (the
  image is a link, and nothing for an `<img>` tag either), each file link
  opening at its line in the preview tab, a folder link showing in the tree,
  the copy button copying the block (and a selection of the whole message
  not picking up the button), the chat's find bar following a streaming
  reply and opening a closed `<details>`, the same rendering after switching
  chats, a reload and reopening from history, a clean console).
- Scrolling while a reply streams: a long reply (a Haiku chat asked for a
  few hundred lines) follows at the bottom; scrolled up mid-stream, the log
  stays where it was until the reply ends; scrolled back to the bottom, it
  follows again.
- Thinking blocks (a Haiku chat on Max effort asked a puzzle to think
  through and a file to write, so it thinks before and after the tool
  call): "▸ Thinking…" pulses while it streams, closed; a click opens a
  box that shows the newest text and follows it, with the log following
  too; scrolled up in the box mid-stream, it stays put while text comes;
  a new wheel gesture at the box's top or bottom scrolls the log; at its
  end the line says "Thought for N s"; one block on each side of the tool
  card. Switching to another chat and back mid-thinking draws the block
  again, still streaming; after the turn, switching chats, a reload and
  reopening from history draw every block closed with the same times.
  The chat's find bar finds a word only in a closed block, opens it and
  scrolls the box to it. An old chat (from before 2026-12-03) shows no
  thinking lines. Clean console.
- Paths in replies' code spans and plain text: a chat that writes
  `` `src/x.nim:3` ``, a bare `` `x.nim` `` (one file of that name),
  `src/y.nim:1` in prose and an absolute path outside the workspace it
  named links each one (the link color), and each opens at its line (the
  outside file read-only with the lock); a missing file, `std/os`, and/or,
  and a name two files share stay plain; after a reload the links come
  back.
- Files outside the workspace from a chat: in a Haiku chat that reads a
  file outside the workspace (`/tmp` or `~/`; `C:\...` on Windows), the
  Read card's path and links in the reply (an absolute path, `~/x.md:3`)
  open read-only with the lock, one tab for both spellings (on macOS also
  `/tmp/x` and `/private/tmp/x`, `/tmp` being a link), the `:3` link
  at line 3; after restarting Nimium the reopened chat's links still open.
- Tool cards at the edit: ask a Haiku chat to make two Edits in one
  message, one to a workspace file (two lines) and one to a file outside
  the workspace (one line). Each Edit card opens its file in the preview
  tab with the changed lines selected and centered (the outside file
  read-only with the lock), also while the reply streams (before the
  result, at the first match of the new text). After a reload, and after
  restarting Nimium and reopening the chat from the history, both cards
  are still marked done and land the same way. An edit whose text isn't
  found and a Write card open at the top.
- The model and mode pickers under the message box: the model list loads,
  a Haiku chat runs at the chosen effort, switching mode (Bypass too)
  mid-chat leaves no error note; the choices after a reload and a restart;
  a narrow chat panel. A default-width chat with a meter that reads
  `32k / 1M · 3%` and "Accept edits": the model, the mode and Send on a
  second row under the meter and the clock, no dot starting it, nothing
  cut off; dragged wider, one row again.
- The context meter, with a Haiku chat:
  - A new chat's meter shows "—" and its details say the breakdown comes
    after the first message, without starting a process.
  - A first reply on a model the page doesn't know yet reads `30k` with an
    empty bar, then `32k / 1M · 3%` when the turn ends; a second chat on
    that model is whole from its first reply. The tooltip names the
    tokens, the window and (once the details were opened) the compaction
    point.
  - The details: Context (stacked bar with the compaction tick, a row per
    category), This session (API price, model, lines, API time, last
    turn), Account (plan, limits with reset times).
  - Pointing at a row marks it and dims the rest of the bar; pointing at a
    piece of the bar marks its row. Dotted leaders on every row.
  - The folds open: System tools (names, with the note naming the
    deferred row), MCP, Skills, Messages (each tool's calls and results,
    and "Other").
  - Esc, a click outside, and a switch to another chat close it; a click
    on the meter toggles it.
  - After a reload the meter is whole at once. The details of a stopped
    chat start it again (no tokens), keep the price, and System tools
    still fold open (names kept in chats.json).
  - Amber at 80% of the compaction point, also before the details were
    ever opened (window minus 33k).
- The prompt cache clock, between the meter and the model, with a Haiku
  chat:
  - Grey in a new chat ("nothing cached yet"); orange-red after the first
    reply, its hover text "hot, about 1 h left".
  - Its popover (click; Esc, a click outside and a click on the clock
    close it): time left, last API call, lifetime 1 hour, tokens cached,
    the last turn's start "N% from cache", the note.
  - Left alone, it turns amber 45 min after the last call and blue at
    60 min, with the page open the whole time and without touching it;
    the cold popover says the next message writes the conversation again.
  - After a reload, and for a chat reopened from history, the clock
    comes back from the transcript's times (cold for an old chat).
  - A page in the background, or a computer that slept, shows the right
    color as soon as the page is back or focused.
- The chat's message box: 2 lines when empty; Shift+Enter, a long wrapping
  line and a paste make it taller, up to 16 lines or half the chat pane (a
  short window), then it scrolls with the caret in view; it shrinks as
  lines are deleted and goes back to 2 lines after Send; a log scrolled to
  the end stays there; the chat's splitter, folding (Ctrl+Alt+H) and
  switching to a tab whose box was full re-measure it. The drag bar on its
  top edge: the gold line and row-resize cursor on hover, dragging up
  stopping at 70% of the chat pane, typing not shrinking it below the
  dragged height, each chat tab keeping its own while switching, a
  double-click on the bar and Send going back to auto.
- Slash commands in the message box: `/` at the start of a message opens
  the list at once (a new chat too, and right after a page load: "Loading
  commands…" until the list comes); `/co` narrows it, names starting with
  `co` first; a skill of the workspace's `.claude/skills/` is in it; a
  skill added while Nimium runs shows a minute later with no reload (the
  list shown again after a minute, then a moment's wait); no `/fast`;
  `/ne` shows `/clear` first (its alias `new`); `/` after other text, a
  word with no match, a space after the word, and a click or arrow past
  the word close it. Up/Down
  wrap around; Tab and Enter put `/name ` in place of the word and keep the
  rest of the message; a click on a row does the same, the focus staying
  in the box; `/context` fully typed and Enter sends it, its reply a table.
  Escape closes the list (the chat stays as it was) and typing `/usr/lib`
  doesn't open it again; clearing the message and typing `/` does. A
  narrow chat panel cuts long descriptions with an ellipsis.
- Slash commands Nimium handles itself: `/new`, `/clear` and `/reset`
  each open a new chat tab with the chat's model, effort and mode, the
  chat they were typed in unchanged (a reload shows it as it was);
  `/clear Release notes` names the new tab "Release notes"; in an aside
  `/clear` only gives a note. `/model sonnet`, `/model Haiku 5.5`, `/MODEL
  opus`, `/model default` and `/model claude-opus-4-8` change the picker
  and add a "Model: ..." note, in a new chat and in a running one; Claude
  Code's bare `/model` then names the same model and effort. `/model
  bogus` in a running chat: an error note, the picker unchanged; in a
  chat not running: kept, with a note that Claude Code checks it at the
  next message. `/effort low` and `/effort auto` follow in the picker;
  `/effort xhigh` on Opus 4.6 and any effort on Haiku 4.5 give an error
  note; `/effort nope` gets Claude Code's own answer.
- References from the editor (Mod+L): in a text tab, lines 12-30 selected
  with the cursor ending at the start of line 31 give
  `(Reference: <path>, lines: 12-30)`, part of one line `line: 12`,
  nothing selected the whole file; two selections (Mod+D) two references;
  in the middle of a message's text it goes in at the cursor with one
  space on each side; an unsaved tab is saved first (the dot goes away);
  a read-only stdlib tab gives its absolute path; the viewer for a file
  over 50 MB gives the rows selected, nothing selected the whole file;
  a folded chat opens, no chat open makes a new one; the focus lands in
  the message box; Chrome's address bar doesn't take the key; the
  Markdown preview and a file dropped on the editor (a notice) add
  nothing.
- Copy into Google Docs and Gmail with Mod+C: select across a Markdown
  preview (headings, a nested list, task boxes, a quote, a code block, a
  table, a workspace image, a Mermaid diagram) and across a chat reply with
  a user message above it, paste into a Google Doc and a Gmail draft: black
  text on white, no dark backgrounds, Docs headings, code in Courier New on
  light gray, table borders and alignment, both images show, tight lists
  without gaps in Gmail, no copy button; partial selections inside code and
  bold keep them; raw HTML from `markdown-html.md` (a closed `<details>`
  gives only its summary, centered blocks, `<kbd>`); a paste into a
  plain-text editor (Notepad, TextEdit, gedit) gives the words as shown, no
  Markdown marks; the editor's source view and a code block's copy button
  copy as before.
- Select all: Mod+A after a click on a source tab's text and on the
  editor's tab bar selects the file only (Mod+C, paste: the whole file); in
  a Markdown preview the rendered document only (and Mod+C pastes it clean
  into Google Docs); in an image tab nothing; in a file over 50 MB nothing,
  with a notice; after a click on a chat's messages that chat's messages
  only, never the tree or the editor; in the chat's message box and the
  editor's find bar their own text.
- The image viewer (a big image, a tiny pixel-art one with transparency, a
  GIF, from the tree, quick open and a Markdown link: fitted on the
  checkerboard and following the pane's width; Mod+wheel and a trackpad
  pinch zoom around the pointer without zooming the page; a plain wheel or
  two-finger scroll only pans; drag pans; click fit / 100%, double-click
  fit; Mod+= / Mod+- / Mod+0 without the page zooming; a 16×16 sprite
  pixelated at 3200%; status bar size and zoom; zoom kept per tab; the file
  replaced on disk reloads, keeping the zoom at the same size (a new size
  fits again); rename and delete from the tree, deleted from a shell; a fake
  PNG's message; an image dropped from the file manager (read-only tab, its
  URL revoked on close); an SVG's eye button and Mod+Shift+V with unsaved
  edits, live updates from disk, and the last good drawing kept under a
  message for broken XML).
- The preview tab (clicking through files in the tree reuses one italic
  tab in place, always the last tab; typing, Mod+S, a
  double-click on the file in the tree, Enter / Mod+Down on its row and a
  double-click on the tab each make it a normal tab; scrolling, a click in
  the text, Mod+F, an empty paste, Alt+Z and the Markdown preview switch
  don't; quick open, find in files, problems, a definition (also the
  stdlib's read-only tab), a chat link and a Markdown link land in it; an
  image in it; an open file just shows its tab; a file reloaded from disk
  stays a preview; F2 and Mod+Z in the tree keep it, a delete closes it; a
  file dropped on the editor opens a normal tab).
- Moving tabs: drag editor tabs along the bar (the gold line, the dropped
  tab active, a click without moving still switches, Escape mid-drag puts
  it back, the bar scrolls near its ends when it overflows); a tab dropped
  past the preview tab lands before it; new tabs open before the preview
  tab; the preview tab dragged leftwards becomes a normal tab there, and
  the next preview opens last; closing the active tab after a move
  activates its new right-hand neighbor. Chat tabs move anywhere, and
  their order survives a reload and a restart. Neither the tree nor the
  chat's message box reacts to a tab being dragged over it.
- Big files and long chats (docs/memory.md): 10, 20 and 50 MB files open,
  type and save (chunked over 8 MB); the memory figure, amber, and the "not
  enough room" banner with copies of a 50 MB file; `nim check` skipped over
  5 MB and the Markdown preview off over 1 MB; a file over 50 MB in the
  viewer (scrolling, Mod+End, the scrollbar dragged to the middle, find
  with Aa on and off, go to line with Ctrl+G, find in files reaching it,
  and a log growing at the end shows its new lines); Ctrl+G and Mod+Alt+G
  in text tabs; a long chat's Load earlier / Load all, switching chats
  (also while one streams a reply or waits for an approval, which are there
  on the way back), and the note for a chat whose transcript is missing.
  A long chat switched away from and back shows its last replies once and
  in order, none added at the bottom, and Load all puts every reply in its
  place (easiest with `CHUNK_BYTES` set to 6 KB in a scratch copy of
  `src/`: two turns, then another tab and back).
- Tab bars that overflow: open enough files and chats to overflow the
  editor's and the chat's tab bars. The tabs keep their full height, the
  bar grows by a thin scrollbar and pushes the editor and the chat log
  down; the history dropdown and the editor's notices open below the taller
  bar; a plain mouse wheel over either bar scrolls it sideways; a
  trackpad's sideways swipe still scrolls it; Mod+wheel / a pinch doesn't
  scroll it. With overlay scrollbars (macOS, "Show scroll bars:
  Automatic" with a trackpad): no scrollbar over the tab names, the bars
  still scroll.
- Languages, once on any OS (it is all page code, nothing per OS): a file
  of each kind (`.js`, `.ts`, `.tsx`, `.jsx`, `.py`, `.gd`, `.json`,
  `.css`, `.html`, `.md`, `.sh` and `.bashrc`, `.yaml`, `.toml`, `.c`,
  `.cpp`, `.rs`, `.wat`, `.xml`, `.svg`) colored, with its language in the
  status bar; `.txt` plain, and colored once renamed to `.py`; a fenced
  block of each in the Markdown preview colored the same way, blocks with
  no language, `cobol` and `console` plain; `codemirror-langs.js` loaded
  only on the first non-Nim file or block.
- Dark scrollbars.
- A Haiku chat with approve and deny, reload mid-turn, history; takeover by
  a second tab, second launch, power button.
- Answered approvals and Nimium's own notes survive redraws: in a Haiku
  chat in Ask mode, allow one tool and deny another, then end its `claude`
  process from the OS (a "Claude exited" note). Switch to another chat and
  back, reload the page, close the chat and reopen it from history, and
  restart Nimium: each time both approval cards are back whole (question,
  body, "Allowed." / "Denied.", no buttons) right after their tool cards,
  the note after the last reply, nothing twice; `.nimium/chats/<id>.json`
  holds them. A note made while the chat was hidden since the reload comes
  back in its place; one in a chat with no transcript yet stays at its top.
- Hiding and deleting chats in the history list (have chats from Nimium,
  the terminal and VS Code or the desktop app in the workspace):
  - Hide: a row's eye shows on hover and focus; a click moves the chat
    into a folded "Hidden chats (1)" at the bottom, its row with a
    crossed-out eye; an open tab of that chat stays open, its row still
    says "open"; after a reload and a restart it's still hidden;
    `.nimium/hidden-chats.json` holds its id.
  - Unhide: the crossed-out eye puts it back in the list in date order.
  - The filter finds hidden chats too, opening the hidden section while
    it has matches; Arrow keys skip a folded section's rows and stop on
    its summary; Enter in the filter opens the first match.
  - Delete (the bin, or Del on a focused row): the confirmation names the
    chat and says it's gone for Claude Code everywhere; Cancel changes
    nothing. OK: the transcript, its `<id>/` folder and
    `~/.claude/file-history/<id>/` land in the Recycle Bin / Trash, a
    notice says so, the row goes, the focus stays in the list.
  - Delete a chat open in a tab with Claude running: the confirmation says
    the tab closes first; the tab closes, its `claude` process ends, and
    `.nimium/chats/<id>.json`, its id in `hidden-chats.json` and
    `chats.json` are gone.
  - Delete another app's chat that's open there (a terminal `claude` in
    the workspace): the confirmation warns that it is open in a terminal
    right now; after the delete, `claude --resume` there doesn't list it.
    Quitting that `claude` then brings it back in `claude --resume`,
    empty (expected, docs/chat.md); Nimium's history list doesn't show it.
    Quit that `claude` first, delete another one: no warning.
- A chat open in another app (a terminal `claude` and a desktop app
  session in the workspace, each with a turn or two): opening it from
  the history list opens "↳ <title>" instead, showing the conversation
  up to its newest entry and a note naming the app; nothing runs, and
  no other tab opens. Open it again from the list: the same fork tab
  shows. Send a message: Claude knows the conversation; the other app's
  transcript gets nothing (its next turn there carries on as before);
  the history list has "↳ <title>". Quit the other app's session, open
  the original from the list: it opens as itself, with no note or
  warning. A chat started in Nimium, its tab closed: opens as itself.
- Forking a chat (a Haiku chat with three short turns, one with a tool
  call): hovering a reply shows the fork icon at its bottom right (not
  while it streams; a reply streamed live gets it once its block ends);
  the find bar and a copy of the reply don't pick it up. A click opens
  "↳ <title>" right after the chat's tab, with the same model, effort and
  mode, showing the conversation up to that reply and a note; nothing
  runs. Its own fork icons fork further. A fork from a reply of a turn
  that's still streaming (the text before a tool call) stops at that
  reply, and Claude in it knows nothing after. Reload and restart: the unsent
  fork is still there, still showing the parent up to that reply. Send a
  message: Claude knows the conversation only up to the fork point; the
  original chat is unchanged (switch back, reload); the history list has
  "↳ <title>". After a reload the fork reads its own transcript; Load
  earlier works in a long one, before and after its first message.
- Side questions, asides (a Haiku chat with two or three turns, one
  reading a file): a reply's hover icons are Ask aside then Fork. Ask
  aside opens the panel over the editor's bottom right ("Aside · <title>",
  Keep as fork greyed, ×), the chat still scrolls and takes clicks; a
  question about the conversation is answered from it, and the chat's
  log, meter and history list don't change. The aside's cache clock is
  hot after its first answer (its first call read the chat's cache).
  Select words in a reply (mouse, then Shift+arrows): an "Ask aside"
  button under the selection opens the aside with the words quoted and
  the cursor below them. `/` lists `/btw` first; `/btw <question>` sends
  it at once, a bare `/btw` opens an empty aside. Ask it to change a
  file: it says it can't; ask it to try Edit anyway: the tool card shows
  the refusal and the file is unchanged. Insert in chat on its reply puts
  `(From a side question: "<question>")` and the reply quoted with `>`
  at the chat box's cursor; a selection in the aside offers "Insert in
  chat" for just that part. Dragging the header moves the panel (it stays
  inside the editor), the corner resizes it. Switch chat tabs: the panel
  shows each chat's own aside, or hides. × and Escape close it and its
  transcript is gone from `~/.claude/projects/` (not in the Recycle Bin /
  Trash); so does a reload, and closing the chat's tab. Keep as fork: a
  "↳ <title>" tab right after the chat's with the whole conversation and
  the aside's questions, in the history list; asked to write a file, it
  does (every tool again).
- Chat names: two new chats whose first messages start with the same 28
  characters are "<text>…" and "<text>… (2)". Forking the same reply
  twice gives "↳ <title>" and "↳ <title> (2)"; forking "↳ <title> (2)"
  gives the next free number, not "(2) (2)"; a hidden chat's name counts
  too; a tab too narrow for its name still shows its number. Clicking the header's name gives a text box with the name
  selected: Escape keeps the old name, Enter or clicking away renames the
  tab, the header and (after reopening it) the history list; a name
  another chat has gets a number. Rename a running chat, an idle one
  (after a restart, before its next message) and an unsent fork or new
  chat (named on its first message); each keeps its name after a reload.
  (A terminal's `claude --resume` list never shows Nimium's chats:
  Claude Code hides headless sessions there, FINDINGS.md.)
- `@` mentions in the message box: `@` at the start of the message or
  after a space or new line opens the list; `me@example.com` doesn't. A
  bare `@` lists the open tabs' files first, then the top folders and
  files. `@edit` lists names starting with `edit` first, folders before
  files; two files of the same name show different grey folders, and
  hovering a row shows its path; `@src/web/` lists that folder and its
  files. Up/Down, Enter, Tab and a click put `(Reference: <path>) ` in
  place of the word (a folder's ending in `/`), the focus staying in the
  box; a mention in the middle of the message keeps the text after it.
  Escape closes it until the cursor leaves the word; a word with no match
  closes it, and Enter then sends. A file created in the tree shows up
  the next time the list opens.
- Reviewing Claude's edits (a Haiku chat in Accept edits that edits two
  files and creates one with Write): the chat's bar says "3 files
  changed" and opens into the list with `+N −M` (green: created, amber:
  changed); a click opens the file at its first change. The tree and
  tabs show the names green / amber, a folder holding one a faint dot.
  In the file: added lines green, deleted ones red above them with Keep
  and Undo (the buttons stay at the right edge of the screen in a file
  with long lines); the red lines can be selected and copied with Mod+C. Per-change Keep (the counts drop; Mod+Z doesn't undo it),
  per-change Undo in a clean tab (saved at once) and in a tab with
  unsaved changes (stays unsaved; Mod+Z brings Claude's text back,
  marked). The editor's bar: `‹ 1 of 2 ›`, Alt+F5 / Shift+Alt+F5, Undo
  file in a clean tab (written back) and an unsaved one (only the tab,
  unsaved), Keep file, `‹ file 1 of 3 ›`, Undo all (asks "Undo Claude's
  changes in 3 files?", reloads the tabs, unsaved ones too) and Keep all.
  Undo on a created file sends it to the Recycle Bin / Trash and closes
  its tab. A CRLF file keeps CRLF after Undo. An edit from a terminal to
  a reviewed file changes its counts within 2 s; a file typed back to
  what it was, or deleted, leaves the list. Rename a reviewed file in the
  tree: it stays under review. Reload the page and restart Nimium: the
  review is still there.
- The task list (docs/chat.md "Task list"; Haiku makes none, so a Sonnet
  chat on Low effort, in Auto or Accept edits, asked for four steps, one
  of them slow, e.g. "Please do these steps in this folder, one at a time:
  1) create count.nim that prints 1 to 3, 2) create notes.txt with one
  line, 3) compile and run it with `nim c -r --hints:off count.nim`,
  4) list the folder. Track your progress as you go."): the panel above
  the review bar shows "› 0 / 4 tasks" and every task, a spinner on the
  one in progress, checks on done ones, rings on the rest. No cards for
  TaskCreate, TaskUpdate or the ToolSearch that loads them. A click on the
  head folds it to "1 / 4 · <the task in progress>" with the spinner; a
  tab switch and back keeps it as it was. Reload mid-turn: the panel comes
  back as it was. When the turn ends the panel goes and "✓ 4 / 4 tasks
  done" is the log's last line; it opens into the four tasks. Reload and
  restart Nimium: the line is still there, no panel. A second multi-step
  request in the same chat: a new list of its own (not 4 + 3), its line
  below the first. Fork from a reply: the fork's view shows the done
  lines up to there. Fork from a reply in the middle of a list (while
  it runs, or later): no panel in the fork, before its first message,
  after it, and after a reload; fork from the reply that ends a list:
  its done line right after that reply. Keep as fork an aside of that
  fork: no panel, after a reload either. An aside of the chat has no
  panel. Stop a turn halfway: the unfinished list stays above the box.
- Subagents (docs/chat.md "Subagents"), with a Haiku chat in a scratch
  folder with `a.txt` and `b.txt`. **Foreground**, in Auto: "Use your Agent
  tool once, with run_in_background false and model haiku. Tell the
  subagent to Read a.txt and b.txt, then use the Write tool to create
  c.txt containing the word gamma, then reply with the two words it read.
  Do nothing else yourself." The log shows one Agent card with the
  description and a live line ("Reading a.txt · 1 tool · 2 s"), gold on
  the left, then "Done · 3 tools · 5 s" in green; none of the subagent's
  tool cards or text in the log, and the context meter doesn't jump. A
  click on the card (and Enter on it) opens "⤷ <description>" right after
  the chat's tab, no message box or pickers: the subagent's prompt as the
  user message, its thinking (folded), Read / Read / Write cards and its
  reply. A second click shows the same tab. Reload: the tab is gone, the
  card still says Done with its counts and opens the tab again. **In the
  background**, in Ask: the same with "leaving run_in_background at its
  default" and "Then tell me it is running": the turn ends, the card keeps
  its live line; the Write's approval card in the chat reads "The subagent
  “<description>” wants to use Write"; open the subagent's tab before
  answering it: it shows the steps so far with the busy dot, and follows
  them (about once a second) after Allow, ending with its reply and no dot.
  The chat shows "↳ Subagent finished: <description>", then a reply with
  no message of the user's, the chat busy for it (dot, Stop) and idle
  after. Reload: the note, the answered approval and the Done card are
  still there. **Nested**: "Use your Agent tool once, leaving
  run_in_background at its default, model haiku. Tell that subagent to
  use its own Agent tool once (run_in_background false, model haiku) to
  Read b.txt and report the word, then to reply with that word. Then tell
  me it is running; do nothing else.": one card in the chat; its tab has
  an Agent card of its own, Done with its counts, which opens a third tab
  with the inner subagent's prompt, Read and reply. In a subagent's tab:
  selecting text shows no Ask aside button; Mod+L in the editor puts the
  reference in its chat's box and shows that chat. Closing a subagent's
  tab with × goes to the next tab; closing the chat closes its subagents'
  tabs. `.nimium/chats.json` never lists them; the history list shows no
  extra chats. **Stopped**, in Ask: a foreground subagent told to Read
  three files one at a time, then Write a file; at the Write's approval
  card press Stop instead: the card ends "Stopped · 4 tools · …" (no error
  text, no gold line), its tab shows the three Reads and the Write and
  stops; the same after a reload. **Fork** from a reply after an Agent
  card: the fork's card says Done and opens the same tab after the fork's
  own. **Load earlier**: a chat over 3 MB with Agent cards above its last
  3 MB (a copy padded with long turns will do): Load earlier brings the
  cards back Done (Stopped, ...) with their counts and the background
  notes, and each opens its tab, nested ones too.
- Stopping background work (docs/chat.md "Stopping background work"), a
  Haiku chat in Auto: "Use your Agent tool twice, both with
  run_in_background true and model haiku. Subagent one is described as
  "Count A", subagent two as "Count B". Tell each to run the Bash command
  `for i in $(seq 1 90); do echo $i; sleep 1; done` in the foreground (not
  in the background) and then reply with its last line. After launching
  both, reply with the word ok and do nothing else." After "ok": no busy
  dot, the status line "2 subagents running in the background", Stop shown
  (tooltip "Stop what runs in the background (2 subagents)"), each card
  with a Stop of its own. The power button's question counts the chat
  (cancel it). Count A's Stop: the card ends "Stopped · …" with no error
  text, "↳ Subagent stopped: Count A", a short turn Claude Code starts by
  itself, then "1 subagent running in the background". Reload: A still
  Stopped, B running with its Stop, the status line and Stop as before.
  Stop: B ends Stopped, "↳ Subagent stopped: Count B", "ready", Stop gone,
  no turn after. **Foreground**: the same chat, "Use your Agent tool
  once, with run_in_background false and model haiku, described as "Count
  C". Tell it to run the Bash command `for i in $(seq 1 90); do echo $i;
  sleep 1; done` in the foreground and reply with its last line. When it
  returns, reply with one short sentence about how it ended.": the card's
  Stop ends it "Stopped" with no error text, and the turn goes on to
  Claude's sentence; its tab stops reading (no dot) and says Stopped; a
  reload keeps it Stopped. **An approval waiting**: a new Haiku chat in
  Ask, a background subagent told to Write d.txt; at its approval card
  press the subagent card's Stop: the approval card says "Cancelled." and
  loses its buttons, no d.txt. **After a restart** with an unfinished
  subagent: its card says Stopped, with no Stop button. **A command in
  the background**: "Run the Bash command `for i in $(seq 1 60); do echo
  $i; sleep 1; done` with run_in_background true, then reply with ok and
  do nothing else.": "1 command running in the background" and Stop;
  Stop: "↳ Background command stopped: …", "ready", Stop gone (left alone
  instead, it ends "↳ Background command finished: …", never "Subagent").
  **Nested**: "Use your Agent tool once, with run_in_background true and
  model haiku, described as "Outer". Tell it to use its own Agent tool
  once (run_in_background false, model haiku, described as "Inner") to
  run the Bash command `for i in $(seq 1 90); do echo $i; sleep 1; done`
  in the foreground and reply with its last line, then to reply with that
  line. After launching it, reply with ok and do nothing else.": in
  Outer's tab the Inner card's Stop ends it "Stopped", Outer goes on to
  Done and "↳ Subagent finished: Outer".
- The Claude banner (start Nimium with a `PATH` without `claude`, then with
  `HOME` / `USERPROFILE` at an empty folder: banner on load, one note on
  send, dismissed and back on the next failure, Copy command, Check again;
  with `HOME` empty, an existing chat, whose transcript isn't there: the
  note that its transcript is gone, no "Turn failed" or "Claude exited",
  and the dismissed banner back; signed in, a Haiku chat with no banner).
- The terminals (docs/terminal.md). The status bar reads `✕ 0 ⚠ 0 ·
  [terminal]`. A click on the terminal icon shows the terminals and starts
  a shell in the workspace folder (`pwd`), with the focus in it; a second
  click hides the panel; the counts switch it to Problems and back, at the
  same height, which a reload and a restart keep with the view. Ctrl+` with
  the panel hidden shows the terminal and focuses it (starting a shell when
  there is none), with the focus in it hides the panel, with the focus
  elsewhere gives it back. Colors (`nim c` errors in red), UTF-8 both ways
  (`echo é✓日本` shows right while typed and when printed; on macOS also
  with Nimium started from the Claude desktop app), the shell's own
  history (the up arrow shows commands from the OS's terminal and the
  other way round; with zsh, no `.nimium/zsh/.zsh_history`), a resize (drag the splitter, fold the chat: the prompt
  reflows, `$Host.UI.RawUI.WindowSize` / `stty size` follow). Ctrl+C stops
  `ping -t` / `sleep 30` and the shell lives on; with text selected Ctrl+C
  copies instead (Cmd+C on macOS); Ctrl+V pastes; Ctrl+A, Ctrl+L, Ctrl+F
  go to the shell (what they do is the shell's: in Windows PowerShell
  Ctrl+A selects the command line, in bash and zsh it goes to the line's
  start; never the page's select all), while Mod+P, Mod+Shift+F, Ctrl+H /
  Ctrl+Alt+H and Alt+Z stay the page's. Several terminals: + adds Terminal 2, dragging a tab
  moves it, and a reload keeps the order, each one's output and the active
  one (also when it isn't the first tab, and with the panel hidden); a
  terminal hidden at the reload shows its output as it was when first
  shown (no stray `%` line under zsh); a full-screen program (`edit` on Windows, `vim` / `less` elsewhere)
  looks right after a reload, and after a terminal `claude` was run and
  quit there, a reload types nothing at the prompt. Hiding the panel or showing Problems keeps
  them running. The trash ends the active one and what runs in it (a `ping
  -t` started with `Start-Process -NoNewWindow` / `sleep 300 &`); `exit`
  closes its tab; the last one gone hides the panel. The power button
  ends every shell and what runs in them. Printing a 4 MB file
  (`cmd /c type`, `cat`) finishes in a few seconds and the page stays
  usable. Mod+click on `src/a.nim(12, 5)` in `nim c` output, on
  `src/a.nim:12:5` and on a plain `src/a.nim` opens the file at the spot
  (a folder shows in the tree); a plain click doesn't; `v1.2` or a missing
  file is no link. After `cd src`, `ls` / `dir` output links each file in
  `src/` (not one of the same name at the top level) and `..\README.md`
  / `../README.md` links the top one; output printed before the `cd` still
  opens what it named, also after a reload; from the
  workspace's parent folder, `<workspace>\main.nim` /
  `<workspace>/main.nim` links and a bare `main.nim` doesn't. Paths with
  spaces: `git status -uall` and `git status --short` from a subfolder
  link `../sub 100%/notes.md` (the whole path), `nim c` of a file with an
  error in a folder with a space links the error's location, `echo see
  main.nim` links only `main.nim`; `cd src; git status -uall` in one
  line (zsh; PowerShell and bash: open-ends.md) and `cls; git status -uall` in
  `src` link git's paths too, `main.nim` opening `src/main.nim`. Mod+L with
  lines selected adds `(Reference:
  .nimium/terminals/1-1430.txt, lines: a-b)` to the chat, and those are the
  selected lines in that file (long wrapped lines joined); a Haiku chat
  asked about them reads them. Restarting Nimium empties
  `.nimium/terminals/`.
- Read aloud (docs/chat.md "Voice"), with a Haiku chat. Every finished
  reply text has a speaker icon on hover (left of Ask aside and Fork; an
  aside's reply has it left of Insert in chat). A prose reply with a list,
  a path in code (`src/a.nim:12`) and an emoji is read at once, the voice
  bar shows "Reading aloud · Stop · <voice> ▾ · 1×", each list item is its
  own sentence, the path is said "a.nim, line 12", the emoji is left out,
  and at the end the icon and the bar go back. A reply with a code block
  and a table: the icon pulses ("Preparing to read…") and speech starts in
  about 2 s with the code described, not read out. A second click stops it
  at once; a click on another reply switches to it; Stop in the bar stops
  it. While one is read, switching to another chat and back shows the
  icon still speaking; closing that chat's tab stops it; a reload stops
  it. The voice ▾ / 1× open the popover: the page's language first,
  "Other languages" folded, Google's voices marked "online, text goes to
  Google"; picking a voice and 1.5× applies from the next sentence and is
  in `.nimium/voice.json` after a reload; a saved voice this browser
  doesn't have falls back to the default. In a fresh Chrome tab where
  nothing was clicked yet, the first click on the icon still speaks. With
  Claude Code missing (a `PATH` without it) a code reply is read anyway,
  "A code block." in its place, and the banner shows.
- Tidy, with the OS's dictation (Win+H on Windows, Fn twice on macOS) or
  typed text. The button left of Send is disabled until the box has three
  words. Dictate a message with fillers that names a proc of an open
  `.nim` file and a file name: Tidy makes the box read-only and says
  "Tidying…", then the text comes back with the fillers out, punctuation
  in, and the names written as in the code; nothing is sent. One Mod+Z
  brings the dictation back. A click on "Tidying…" or Escape (right after
  that click, with the focus on the button, and in the box) cancels and
  leaves the text as it was; Enter doesn't send while it runs. Over 20,000
  characters the button is disabled and its tooltip says why.

## After a Claude Code upgrade

The stream-json protocol and transcript format are undocumented. Run
`nimble testclaude` and open an old chat from the history list.
`nimble testclaude` last passed on 2.1.337 (Windows 11, 2026-12-07) and
2.1.330 (macOS, 2026-12-07); the macOS pass's chats ran on 2.1.339, the
earlier Windows passes on 2.1.330 and 2.1.325. Then send a Haiku message and
open the context meter's details: the breakdown (`get_context_usage`) and
the account's limits (`get_usage`) are undocumented control requests
(verified on 2.1.330, Windows 11, 2026-11-30). Open the model and mode
pickers: the model list (`list_models`, `get_settings`) and changing the
model, effort and mode of a running chat (`set_model`,
`apply_flag_settings`, `set_permission_mode`) are undocumented too
(verified on 2.1.330, Windows 11, 2026-12-01). Ask something to think
about: the "Thinking…" line must fill with text, which needs the
undocumented `thinking_display` field of the `set_max_thinking_tokens`
control request (verified on 2.1.330, Windows 11, 2026-12-03); if Claude
Code drops it, chats still work, with no thinking lines. Ask an aside to
try the Edit tool: it must be refused by the read-only hook, an
undocumented part of the control protocol (`initialize` with `hooks`,
`hook_callback`; verified on 2.1.330, Windows 11, 2026-12-03, and in
`nimble testclaude`). If Claude Code refuses the hook, the aside says so
and stops, and nothing runs.
Read a reply with a code block aloud and use Tidy: both run a lean
`claude -p` (`--effort low` for read aloud, `medium` for Tidy,
`--system-prompt`, `--tools ""`,
`--no-session-persistence`; FINDINGS.md "Lean one-shot calls", verified on
2.1.330, Windows 11, 2026-12-03, and in `nimble testclaude`). If Haiku
starts thinking again (a slower first word), check that `--effort low`
still turns it off.
Ask a Sonnet chat for four steps: the task list must show. It needs
`CLAUDE_CODE_ENABLE_TODO_TOOLS=1` (`nimble testclaude` checks that the
tools are offered) and reads the undocumented results of `TaskCreate`
(the id) and `TaskUpdate` (FINDINGS.md "Task lists", verified on 2.1.330,
Windows 11, 2026-12-03); if those change, tasks never leave "pending" or
never show.
Run the subagent checks of the full pass: the cards and tabs read
undocumented things (FINDINGS.md "Subagents", verified on 2.1.330,
Windows 11, 2026-12-04, and the background case in `nimble testclaude`):
the `task_*` events, the `Agent` result's fields, the files in
`<session>/subagents/` and their `.meta.json`, the `<task-notification>`
prompt and a `system` / `init` at the start of the turn Claude Code starts
by itself. If the chat stays idle during that turn, or a subagent's tab
says its transcript wasn't found, look there first.

## Windows

### Still to check

Nothing (2026-12-09).

### Last verified

- 2026-12-09, Windows 11, Nim 2.2.12, Claude Code 2.1.337, after the
  Linux pass was merged: `nim c` with no warnings and `nimble test` (one
  skip: the file symlink test, no Developer Mode), which covers the
  `.GIT` copies and the new `tpty` / `tterminal` tests. Then the Linux
  pass's two leftovers in Chrome, driven by Claude in Chrome, with a
  Haiku chat (the `confirm()` questions read through a wrapped
  `window.confirm`), after the same in the Claude desktop browser pane:
  - Deleting a file from the tree asks "Move … to the Recycle Bin?" and
    says "Moved … to the Recycle Bin"; deleting a chat from the history
    list says "Moved the chat … to the Recycle Bin" (its question says
    "the trash" in lower case on every OS, as since the delete was
    added).
  - A reload after a terminal `claude` was run and quit (the folder
    trust screen, "No, exit"): nothing typed at the prompt, and typing
    works right after the reload. ConPTY answers device attributes
    itself (`ESC[?61;6;7;…;42c`, typed at the prompt live when a
    PowerShell `Write-Host` prints `ESC[c`) and keeps them and `OSC 11`
    out of the output, so the replay holds none of them on Windows: the
    Linux bug can't happen here.

- 2026-12-07, Windows 11, Nim 2.2.12, Claude Code 2.1.337, after the
  macOS pass was merged: `nim c` with no warnings, `nimble test` (one
  skip: the file symlink test, no Developer Mode) and `nimble testclaude`
  pass. Then in Chrome, driven by Claude in Chrome, with Haiku chats:
  - The smoke test for the server changes that had only been
    compile-checked on Windows (every child process through
    `startChild`, the workspace resolved to its real path): a Haiku chat
    with a Read, its tab closed, Nimium restarted, the chat reopened
    from the history list with its replies and resumed; a terminal in
    the workspace folder; Ctrl+click's definition and Ctrl+Space
    (nimsuggest); an error saved in `src/greet.nim`, then saving
    `main.nim` that imports it: listed and counted once, back after a
    reload and a restart.
  - The macOS pass's fixes: both tab bars overflowing (tabs stay 35 px,
    the bar grows by a thin scrollbar and pushes the editor and the chat
    down, a plain wheel scrolls them sideways, the history dropdown
    opens below); the chat footer's second row with "Accept edits"
    (no dot starting it, nothing cut off) and one row once dragged
    wider; the status bar with the editor at its 320 px minimum (path
    gone, info cut with "…", Wrap inside and clickable; the chat dragged
    wide, as the window wouldn't leave maximized); Ctrl+Z twice on two
    top-level copies (both gone, the focus on the row in the first
    one's place); the Markdown preview at the colspan cell opening 3 px
    from the cursor's height and staying there for 4 s, the second time
    too, and back to the source without the editor moving (the images
    came from the browser cache, so they loaded quickly); the
    transcript-gone note with `USERPROFILE` at an empty folder (no "Turn
    failed" or "Claude exited", the dismissed banner back).
  - Terminals: a reload with Terminal 2 active keeps it active, and
    Terminal 1, hidden at the reload, shows its output as it was;
    `cls; git status -uall` in `src` with a `main.nim` at the top:
    Ctrl+click on `main.nim` opens `src/main.nim`, also after a reload.
  - By hand, the same day: Open with Default App opens a PDF in its app;
    the up arrow in a Nimium terminal shows a command typed in a
    PowerShell outside Nimium, and the other way round.
  - Seen in passing: a PowerShell terminal started with `USERPROFILE` at
    an empty folder writes `Microsoft\Windows\PowerShell\
    ModuleAnalysisCache` into the workspace (PowerShell's, from the test
    setup only).

- 2026-12-04: terminal paths with spaces, by hand in Chrome: `cd src;
  git status -uall` in one line (`../sub 100%/notes.md` one link),
  `git status --short`'s quoted paths, a `nim c` error under a folder
  with a space opening at its spot, `see main.nim` linking only
  `main.nim`, the `cd src` checks again.

- 2026-12-04: terminal links after a `cd`, by hand in Chrome: `src/`
  files after `cd src`, `..\README.md`, older output keeping its folder,
  `git status`, a reload, a folder named `sub 100%`, the workspace's
  parent folder, `cd HKCU:\`, the prompt as before. A path with a space
  in `git status` showed no link (the matcher's, not the folder's).

- 2026-12-04: slash commands Nimium handles itself (`/clear`, `/new`,
  `/reset`, `/model`, `/effort`, the aside's note, a reload after `/new`)
  and the `/` list asked for again after a minute (a skill added from the
  tree), by hand in Chrome.

- 2026-12-04: `nim check` for files changed through Bash and after a
  restart, by hand in Chrome with a Haiku chat: Claude's own Bash
  writing an error, fixing it and deleting the file; 25 files made
  through Bash (20 checked, the notice for 5); problems back after a
  reload and a restart, gone for a file edited while Nimium was stopped.

- 2026-12-04: stopping background work, by hand with Haiku chats (in
  Chrome; the last two in the desktop app's browser pane): the card's
  Stop and the chat's Stop for background subagents, a reload in
  between, a foreground subagent's Stop, a cancelled approval, Stop
  during a busy turn with a background subagent running, the power
  button's count, a command in the background, a nested subagent's
  Stop; `nimble testclaude`'s two stopping checks.

- 2026-12-04: a chat open in another app, by hand in Chrome with a
  terminal `claude`: it opens as a fork with its note, a second open
  shows the same tab, the original goes on untouched and opens as itself
  once closed there, the delete warns.

- 2026-12-04: files git ignores (in the quick open check), by hand in
  Chrome: quick open, find in files and `@` in the chat leave them out,
  the tree shows them.

- 2026-12-04: the task list's last two checks, by hand in Chrome with
  Sonnet chats: a fork made mid-list whose fork point and own finished
  list lie above the last 3 MB of its transcript (padded with plain
  turns): no panel, Load earlier shows no line for the parent's
  unfinished list and the fork's own done line, also after a reload and
  a restart; and Keep as fork of an aside of a chat whose list was left
  at 2 / 4: no panel in the kept fork, also after a reload.
- 2026-12-04: subagents, all of their checks, by hand in Chrome with
  Haiku chats; Load earlier on a padded copy of that chat (3.9 MB) in the
  Claude desktop browser pane. A stopped subagent showed "Failed"; fixed
  the same day and checked again, live and after a reload.
- 2026-12-04: the task list, all of its checks, by hand in Chrome with
  Sonnet chats, Load earlier on two long copies of one (about 4 MB, a
  list starting above the part loaded first). Forks made mid-list showed
  the list for good; fixed the same day and checked again.
- 2026-12-03: read aloud and Tidy, all of their checks, by hand in
  Chrome (listening, dictation with Win+H, Mod+Z, Escape on the Tidy
  button), after the browser pane and Claude in Chrome had covered them
  (speech timed through its events, the refusal before the first click,
  the Google voices).
- 2026-12-03: the terminals, all of their checks, by hand in Chrome with
  a real keyboard (Windows PowerShell 5.1; no `pwsh` on this machine),
  and a Haiku chat reading a Mod+L snapshot. Restarting Nimium emptied
  `.nimium/terminals/`.
- 2026-12-03: reviewing Claude's edits, all of its checks, by hand in
  Chrome with Haiku chats, a 3.3 MB file and a file with long lines
  included.
- 2026-12-03: the last leftovers of slash commands (a narrow chat panel
  by hand; a workspace skill in the list and "Loading commands…" right
  after a load in Chrome, driven by Claude in Chrome). Chat names'
  `claude --resume` check was dropped: the terminal's list never shows
  Nimium's chats (FINDINGS.md).
- 2026-12-03: side questions (asides), all of their checks, by hand in
  Chrome with Haiku chats.
- 2026-12-02, Windows 11, Nim 2.2.12, Claude Code 2.1.330: every check in
  the full pass, by hand in Chrome. Each feature was checked as it was
  built (2026-11-26 to 2026-12-02, Collapse All in the tree last), and the
  leftovers on 2026-12-02. The
  whole pass in one sitting last ran on 2026-11-27, with Claude Code
  2.1.325.

## macOS

Run every check of the full pass here, with Cmd for Mod. The macOS notes from earlier passes (Touch Bar Esc, Ctrl+H, Option+Z, the
Keychain, Finder's prompt, POSIX saves of big files, overlay scrollbars)
are in this file's history, at commit f580263.

### Last verified

- 2026-12-09, macOS 13.7.8, Intel, Nim 2.2.12, Claude Code 2.1.339, after
  the Linux pass was merged (a short round, not a full pass): `nim c` with
  no warnings and `nimble test` (252 passed, no skips), which covers the
  `.GIT` copies and the new `tpty` / `tterminal` tests. Then in Chrome,
  driven by Claude in Chrome, with a Haiku chat (the `confirm()`
  questions read through a wrapped `window.confirm`):
  - A reload after a terminal `claude` was run and quit, in zsh, twice:
    Esc on the folder trust screen, and `/exit` after it started. Nothing
    typed at the prompt, and typing works right after the reload. Before
    the reloads the replay held `ESC[c`, `ESC[>0q`, `ESC[?u` and
    `OSC 7501;?`, and the second time `OSC 11 ;?` too. Claude Code asks
    for the background (`OSC 11`) only with the `auto` theme: with
    `"theme": "dark"` in `~/.claude/settings.json` it never did, so the
    second run was `claude --settings '{"theme":"auto"}'`.
  - Deleting a file from the tree asks "Move … to the Trash?" and says
    "Moved … to the Trash"; deleting a chat from the history list says
    "Moved the chat … to the Trash".
- 2026-12-07, macOS 13.7.8, Intel, Nim 2.2.12, Claude Code 2.1.339 (it
  updated itself from 2.1.330 mid-pass; `nimble testclaude` ran on
  2.1.330): the full pass, in Chrome driven by Claude in Chrome, with
  Haiku chats; the debug build, and `mermaid.md` on the release build
  too. What it found was fixed or settled the same day (one commit on
  `mac-pass`), each fix checked in Chrome on macOS; what Windows still
  needs is under its "Still to check".
  By hand in Chrome the same day: the drawing frame in DevTools, the Trash
  holding deleted chats, a chat open in the Claude desktop app, the image
  viewer's zoom keys and pinch, copying into Google Docs / Gmail /
  TextEdit, the task list, background / nested / stopped subagents and
  stopping background work, read aloud by ear, Tidy with dictation, and
  Ctrl+G. Not waited for: the cache clock turning amber and blue (the
  same page code as on Windows).
- 2026-11-27, macOS 13.7, Intel, Nim 2.2.12, Claude Code 2.1.330: the full
  pass as it was then, in the Claude desktop browser pane, and its keys by
  hand in Chrome. Everything added since is unchecked on macOS.

## Linux

Run every check of the full pass here, with Ctrl for Mod. Deleting (the
tree, Undo of a created file, deleting a chat) goes to the freedesktop
Trash (`~/.local/share/Trash`, or `.Trash-$uid` on another mount); the
page says "Trash".
The earlier Linux notes (D-Bus reveal, `xdg-open`, emoji fonts, touchpad
pinch) are in this file's history, at commit f580263.

Notes for a pass:

- Start Nimium from the app launcher's environment, without
  `VTE_VERSION` (`env -u VTE_VERSION`): a Nimium started from GNOME
  Terminal passes it on, and Ubuntu's own VTE hook then reports bash's
  folder whether or not Nimium's hook works (docs/terminal.md).
- Driven by Claude in Chrome on Wayland: the clipboard can't be driven
  (Chrome's writes report success but don't land, as the window lacks
  the keyboard focus), nor a real drag from Files, a mouse-drag
  selection in a terminal, or Ctrl+= / Ctrl+- / Ctrl+0 (the extension
  refuses page zoom keys); those are for a person. The page's
  `confirm()` and `prompt()` freeze the extension: stub them after
  every load. Tree drags and drops from the OS work as dispatched
  `DragEvent`s with a `DataTransfer`.
- The VirtualBox VM the 2026-12-09 pass ran on (6 CPUs, 6.6 GiB) froze
  for 24 to 33 s at a time with a busy loop on every CPU, and Chrome
  closed with it: never load every CPU there.

### Last verified

- 2026-12-09, Ubuntu 26.04 (GNOME on Wayland, kernel 7.0, a VirtualBox
  VM), bash 5.3, Nim 2.2.12, Claude Code 2.1.340, branch `linux-pass`:
  `nim c` with no warnings (and a release build), `nimble test` and
  `nimble testclaude` pass. Then the full pass in Chrome, driven by
  Claude in Chrome with Haiku chats, on the debug build, and by hand
  the same day: the tree's Ctrl+C / Ctrl+V and Copy Path pasted into
  another app; files and folders dragged from Files onto the tree, the
  chat and (an image) the editor; Ctrl+C on files in Files, Ctrl+V in
  the chat box (the full paths); Reveal selecting a file and a folder
  in Files (`sub 100%` included); a terminal's mouse selection, Ctrl+C
  copying it, Ctrl+C interrupting, Ctrl+V pasting one line and two (not
  run before Enter); read aloud by ear, plain and through Haiku (Chrome
  on Linux lists 19 voices, all Google's network ones); Ctrl+= / Ctrl+- /
  Ctrl+0, Ctrl+wheel and a touchpad pinch in the image viewer without
  the page zooming; copying a Markdown preview (headings, lists, task
  boxes, a quote, code, a table, an image, a Mermaid diagram) and a chat
  reply into Google Docs, Gmail and Text Editor. What it found was fixed on `linux-pass` and checked
  in Chrome on Linux; what Windows still needs is under its "Still to
  check".
  Partly: a file dropped from Files onto the chat gets the notice, not a
  reference (Chrome there passes no `text/uri-list`); its hint, Ctrl+C
  in Files and Ctrl+V in the box, gives the path. Terminal links in
  output printed before a `cd` keep their folder in bash through
  Nimium's own hook; `cd src; ls` in one line still counts from the
  old folder, as with PowerShell (docs/open-ends.md). Open with Default
  App on `run.sh` asks first, but OK runs nothing on this machine
  (Ubuntu maps `.sh` to a `vim.desktop` whose `vim` isn't installed;
  the same from Files).
  Left to the Windows and macOS passes: the cache clock turning amber
  and blue and the task list (page code only; the task list needs a
  Sonnet chat), a chat open in another app and deleting one that's open
  there (the POSIX code that passed on macOS). Tidy only with typed
  text (Linux desktops have no OS dictation, docs/chat.md).
