# Manual checks

What still has to be checked by hand, per OS, and when each OS last passed.
Automated tests (`nimble test`, `nimble testclaude`) cover the Nim side;
these are the things only a person at the machine can see: the browser,
the keyboard, the OS's own prompts.

When a check passes, remove it from "To check" and update "Last verified"
with the date and versions. When a feature is only checked on some OSes,
add its checks here under the others.

Browser checks are for Chrome (and Edge on Windows), the browser the user
works in. Safari and Firefox are not checked; problems there get discussed
when someone runs into them.

## Every OS, on a new machine or after big changes

- `nimble test` passes; `nim c -o:nimium.exe src/nimium.nim` has no warnings.
- `nimble testclaude` passes (Haiku, a few cents). Afterwards no
  `*nimium-tclaude-*` folder is left in `~/.claude/projects/`.
- The full browser pass: editor and Mod+S; tree create, rename (also
  case-only), delete to the Recycle Bin / Trash, drag and drop (into a
  folder, onto a file, to the top level, a held closed folder opens) and
  Mod+Z in the tree; files and folders dragged in from the file manager
  (a folder with subfolders merging into an existing one, each kind of
  clash with Replace / Skip / Keep both and "Do this for the rest", a file
  over 8 MiB for the progress, Cancel), a file dropped elsewhere on the page
  doesn't replace Nimium; one file dropped on the editor (read-only tab,
  the lock asks Chrome for write access, Mod+S writes the original), one
  dropped on the chat ("Reference: <path>"), Reveal in the tree's
  menu; Open with Default App (a text file and a PDF from the tree's menu
  and from the "Can't open" banner, a name with spaces, `&` and `%`, a
  script asks first and No runs nothing, a folder has no such item);
  `nim check` on save and
  after a Claude turn, the problems panel; definition popup, read-only
  stdlib tab, unlock and save; Ctrl+Space with filtering and Enter, the
  crash retry on a file that imports Neel; Alt+click for a second cursor;
  quick open; find in files; the editor's find bar (Mod+F) and its
  counter; find in the chat (Mod+F after a click on a chat's tab, message
  text or input: highlights, counter, Enter / Shift+Enter scroll to each
  match, count follows a streaming reply, Esc returns the focus; Mod+F in
  the editor still opens the editor's bar, elsewhere Chrome's find); folding the tree and the chat (handles, Ctrl+H and Ctrl+Alt+H
  from the editor, tree and chat input, drag past the minimum and back
  out, kept across a reload); word wrap (Alt+Z from the editor, tree and
  chat input, the Wrap button, every open tab follows, wrapped rows at the
  line's indentation, kept across a reload); changes on disk from a
  terminal with the browser window unfocused but visible (a file added,
  renamed, deleted, an open folder deleted: the tree follows within about
  2 s; a clean open tab reloads; a tab with unsaved changes asks only once
  the window gets focus; nothing is lost while a new name is being typed in
  the tree); the Markdown preview (Mod+Shift+V and the eye button, live
  updates from disk, workspace and web images, links to a file, a `#L12`
  line, a folder, another `.md` at a `#heading`, a `#heading` in the same
  file, a web link in a new tab; the preview at the cursor's height,
  back to the source at the preview's top after scrolling, double-click
  to the word; Mod+F in the preview; Mod+Shift+V in the chat's box still
  pastes as plain text; `tests/manual/markdown-html.md`, which says what
  each part should show: raw HTML, emoji shortcodes, the hostile cases
  with a clean console and no request for `x`, `evil.png` or `evil.css`;
  `tests/manual/mermaid.md`: every diagram drawn in the dark theme, the
  two errors as code plus Mermaid's message, the hostile ones running and
  loading nothing (no request to example.com, no dialog), no request for
  `vendor/mermaid.js` until a preview with a diagram shows, a changed
  diagram redrawn while the others stay, the preview at the cursor's
  height after the drawings arrive, double-click on a diagram to its
  fence); Claude's replies as Markdown in the chat (a Haiku chat asked for
  a heading, list, table, Nim and shell code blocks, a mermaid flowchart,
  a link to a workspace file at a line, a workspace image and a web image
  `https://example.com/x.png`: formatted while it streams with the Mermaid
  block as code, the drawing once the reply ends with the log still at
  its bottom, no request to example.com (the image is a link), the file
  link opening at its line in the preview tab, a folder link showing in
  the tree, the copy button copying the block (and a selection of the
  whole message not picking up the button), the chat's find bar
  following a streaming reply and opening a closed `<details>`, the same
  rendering after switching chats, a reload and reopening from history);
  the image viewer (a big image, a tiny pixel-art
  one with transparency, a GIF, from the tree, quick open and a Markdown
  link: fitted on the checkerboard; Ctrl/Cmd+wheel and a trackpad pinch
  zoom around the pointer without zooming the page; a plain wheel or
  two-finger scroll only pans; drag pans; click fit / 100%, double-click
  fit; Mod+= / Mod+- / Mod+0 without the page zooming; status bar size and
  zoom; the file replaced on disk reloads, keeping the zoom at the same
  size; rename and delete from the tree; an image dropped from the file
  manager; an SVG's eye button and Mod+Shift+V with unsaved edits); the
  preview tab (clicking through files in the tree reuses one italic tab in
  place; typing, Mod+S, a double-click on the file in the tree, Enter /
  Cmd+Down on its row and a double-click on the tab each make it a normal
  tab; scrolling, a click in the text, Mod+F and the Markdown preview
  switch don't; quick open, find in files, problems, a definition and a
  chat link land in it; an open file just shows its tab; a file reloaded
  from disk stays a preview; a file dropped on the editor opens a normal
  tab); dark
  scrollbars; Haiku chat with approve and deny, reload mid-turn, history; takeover by a second tab, second launch,
  power button; the Claude banner (start Nimium with a `PATH` without
  `claude`, then with `HOME` / `USERPROFILE` at an empty folder: banner on
  load, one note on send, Copy command, Check again).

## After a Claude Code upgrade

The stream-json protocol and transcript format are undocumented. Run
`nimble testclaude` and open an old chat from the history list. Verified
on 2.1.330 (macOS) and 2.1.325 (Windows 11). Then send a Haiku message and
open the context meter's details: the breakdown (`get_context_usage`) and
the account's limits (`get_usage`) are undocumented control requests
(verified on 2.1.330, Windows 11, 2026-11-30). Open the model and mode
pickers: the model list (`list_models`, `get_settings`) and changing the
model, effort and mode of a running chat (`set_model`,
`apply_flag_settings`, `set_permission_mode`) are undocumented too
(verified on 2.1.330, Windows 11, 2026-12-01).

## Windows

### To check

- Find in the chat by hand in Chrome (passed in the Claude desktop browser
  pane on 2026-11-28 with a Haiku chat): Ctrl+F after clicking plain
  message text, the tab name and the message box; Ctrl+F on the tree or
  page background opens Chrome's own find bar (in the pane only checked as
  "not caught").
- Word wrap by hand in Chrome (passed in the Claude desktop browser pane on
  2026-11-28): Alt+Z from the editor, the tree and the chat input, the Wrap
  button, a reload keeps it.
- Changes on disk in Chrome (passed in the Claude desktop browser pane on
  2026-11-28, see below), and that a really minimized window or background
  tab sends no `diskStamps` calls (DevTools, Network, WS frames; passed with
  `document.hidden` forced on in the pane).
- Tab bars that overflow, by hand in Chrome with a real mouse (passed in
  the Claude desktop browser pane on 2026-11-30): see macOS.
### Last verified

2026-12-01, Windows 11, Claude Code 2.1.330: the model and mode pickers
(choices, mid-chat changes, reload and restart, narrow panel) passed by hand;
files outside the workspace from a Haiku chat (Read card, a `C:\` link and
a `~/...:3` link, one tab, after a restart too) passed in the Claude desktop
browser pane and by hand; paths in replies' code spans and plain text
(linked only when they exist, bare names, outside files, at the line,
after a reload) passed in the browser pane and by hand; `nimble test`
passes. Tool cards at the edit (a Haiku chat's two parallel Edits, one in
the workspace and one outside it: lines 50-51 and line 40 selected, after
a reload and a restart too; the `new_string` fallback; not found opens at
the top) passed in the Claude desktop browser pane and by hand, a live chat's
cards while the reply streamed too.

2026-11-27, Windows 11, Nim 2.2.12, Claude Code 2.1.325: `nimble test` and
`nimble testclaude` pass, the build has no warnings, and the full browser
pass above (all but quick open and find in files) passed by hand.
Definitions and completion passed on 2026-11-26. Quick open and find in
files passed in the Claude desktop browser pane on 2026-11-27: Ctrl+P from
the editor, tree and chat input; Ctrl+Shift+F, search on Enter, Aa and ab,
Unicode matches, the 2,000 cap, collapse, the keys and Esc. Later on
2026-11-27, in Chrome by hand, after the macOS tree change: Enter on a file
opens it with the focus in the editor, F2 renames; Ctrl+Shift+F from the
editor, the tree and the chat input focuses the search box, Esc puts the
focus back in the chat input, ⟳ shows the results after an edit; a click
on a problem opens the file at its line. The editor's compact find bar
(Ctrl+F) passed by hand the same day: at the top, Enter / Shift+Enter, the
toggles, the replace row, Esc; its counter ("3 of 12", "No results",
"N matches" after an edit) in the Claude desktop browser pane. Drag and
drop in the tree and Ctrl+Z undoing moves passed by hand in Chrome the same
day (and in the browser pane: a folder with an open tab, a name clash,
problems following a move and a delete). On 2026-11-28, by hand in Chrome:
files and folders dragged in from File Explorer (merging, every kind of
clash, a big file with progress and Cancel), a drop elsewhere on the page
refused, one file dropped on the editor (unlocked with Chrome's prompt,
saved to the original), files and folders dropped on the chat from an
Explorer window and the Desktop, and Reveal in File Explorer. Also on
2026-11-28, in the Claude desktop browser pane: the Claude banner, not
installed and signed out (on load and after a send), dismissed and back
on the next failure, Copy command (the pane denies the Clipboard API, so
through the `execCommand` fallback; the Windows clipboard held the
command), and a Haiku chat with no banner when signed in. Not checked:
Copy command in Chrome itself (the Clipboard API path), and Check again
turning a signed-out banner off after a real `claude auth login`.
Also on 2026-11-28, folding the side panels, in the Claude desktop browser
pane and then by hand in Chrome: Ctrl+H (Chrome's History page stays shut)
and Ctrl+Alt+H, the handles, a splitter dragged past the minimum and back
out, and the state after a reload. Word wrap on 2026-11-28 in the Claude
desktop browser pane: Alt+Z and the Wrap button, every open tab follows,
re-wrapping when the chat folds, wrapped rows at the line's indentation,
Home / End / Down along visible rows, the find bar, a problem underline,
the definition popup and Ctrl+Space on wrapped rows, kept across a reload.
Changes on disk on 2026-11-28 in the Claude desktop browser pane, window
unfocused: files added, renamed and deleted from a shell, and an open
folder deleted, showed within 3 s; a clean tab reloaded; a tab with unsaved
changes was left alone (no question) until a focus event, which asked; a
new name being typed in the tree survived a change; a Claude file-changed
event showed a new file at once. The pause while hidden, with
`document.hidden` forced on: no `diskStamps` messages in 6.5 s (3 in 4.5 s
while visible), and they resumed once it was visible again.
The Markdown preview on 2026-11-30, in the Claude desktop browser pane and
then by hand in Chrome: Ctrl+Shift+V and the eye button, rendering, links
of every kind (a web link in a new Chrome tab), images through the route,
live update from disk, tabs keeping their mode and scroll, the preview at
the cursor's height, back to the source at the preview's top after a wheel
scroll, double-click to the word, its find bar, and Ctrl+Shift+V in the
chat's box still pasting as plain text.
Raw HTML and emoji shortcodes in the Markdown preview on 2026-11-30, in the
Claude desktop browser pane and then by hand in Chrome, with
`tests/manual/markdown-html.md`: every
section as the file describes it; no dialog, a clean console, and no
request but `logo.png` and `vendor/gemoji.js` (loaded once the preview
rendered, not with the page); find opening a closed `<details>` and two
nested ones; double-click on an HTML block to its own line; the preview
opening at an HTML table cell at the cursor's height; `<a name>` and
`#user-content-` anchors; an HTML relative link opening the image.
Mermaid diagrams in the Markdown preview on 2026-11-30, in the Claude
desktop browser pane (Chromium), debug and release builds, with
`tests/manual/mermaid.md`: all 16 diagrams drawn, the 2 errors with
Mermaid's message, no request to example.com and a clean console, no
`vendor/mermaid.js` for a file without diagrams, a sandbox test page
showing the frame's opaque origin and its CSP blocking fetch, images and
eval, a diagram changed on disk redrawn alone (dimmed old drawing until
then) with the top block kept in place, the cursor's heading at the same
height (452 / 454 px) after 16 new drawings arrived, double-click to the
fence line, a frame that navigated replaced by a new one. Then by hand in
Chrome: the same file, no early load, a redraw after an edit, scroll sync
and double-click.
Claude's replies as Markdown on 2026-11-30, in the Claude desktop browser
pane, with two Haiku chats and a simulated 31 KB reply: formatting while
streaming (Mermaid as code until the end, the log pinned to the bottom),
diagrams drawn at the end, no request to example.com for a web image (a
link instead) or an `<img>`, `logo.png` through `/workspace/`, file links
`:5`, `:9:8`, `#L2` and an absolute path opening the preview tab at the
line, a folder link selecting it in the tree, the copy button (fallback
path; a whole-message selection without the button), the find bar's
counter growing during a stream and opening a closed `<details>`, the same
rendering after a chat switch, a reload and reopening from history, the
reader's place kept when a drawing arrives above the view, a clean
console. A 31 KB reply took about 13 ms per drawing, 31 drawings while
streaming. Then by hand in Chrome with a Haiku chat: the same, with the
copy button through the Clipboard API.
The image viewer on 2026-11-30 in the Claude desktop browser pane: a
2400×1600 PNG fitted and following the pane's width, Ctrl+wheel (dispatched
events) keeping the point under the pointer and stopping at 100%, a
real plain wheel and a drag panning without zooming, click fit / 100%,
double-click to fit from both, Ctrl+= / Ctrl+- / Ctrl+0 (real keys), a
16×16 sprite at 3200% pixelated on the checkerboard, a GIF, a fake PNG's
message, zoom kept per tab, files replaced on disk (same size: zoom kept;
new size: fitted), rename and delete from the tree, deleted from a shell,
an image dropped as a File (read-only tab, URL revoked on close), and an
SVG's Ctrl+Shift+V / eye button with unsaved edits, live updates from
disk and the last good render kept under a message for broken XML. Then
by hand in Chrome the same day: everything above with a real mouse, the
page never zooming.
Open with Default App on 2026-11-30 in the Claude desktop browser pane:
`notes & 100% ^x.txt` from the tree's menu opened in Notepad under its
own name; a PDF from the "Can't open" banner reached Edge (on that
machine Windows put up its own "Pick an app" first, for any launch of a
`.pdf`: `ShellExecuteExW` succeeded and Windows chose to ask), and the
banner closed; a type with no app showed Windows' picker; `run.bat` asked
first and No ran nothing; folders have no such item; a missing file, a
folder, `..` and an absolute path were refused by the server. Then by
hand in Chrome the same day: all of the above with the user's own files,
the banner's button, the confirm for a script (Cancel and OK), and
Windows' picker for a type with no app.
The preview tab on 2026-11-30 in the Claude desktop browser pane: clicks
through the tree reusing one italic tab (in place when it isn't last);
typing, Ctrl+S from the tree row, a double-click and Enter on the tree
row, and a double-click on the tab each pinning it; a wheel scroll, a
click in the text, Ctrl+F, an empty paste, Alt+Z and the Markdown eye
button not pinning it; quick open, find in files, a problems row, a
Ctrl+click definition (in the workspace and the stdlib's read-only tab),
`nimiumEditor.openFile` (the chat's link) and a Markdown link landing in
it; an image in it; an open file only activating; a change on disk
reloading it as a preview; F2 rename and Ctrl+Z in the tree keeping it;
a delete from the tree closing it; a file dropped on the editor
(a synthetic drop) opening a normal tab. Then by hand in Chrome the same
day: all of the above, with a real drop from Explorer. Not checked: a
link in a real chat tool card (it calls the same `openFile`).

Big files and long chats on 2026-11-30 (docs/memory.md), in the Claude
desktop browser pane and then by hand in Chrome: 10, 20 and 50 MB files
open, type and save (chunked over 8 MB); the memory figure, amber, and the
"not enough room" banner with copies of a 50 MB file; `nim check` skipped
over 5 MB and the Markdown preview off over 1 MB; a 200 MB log in the
viewer (scroll, Ctrl+End, the scrollbar, find with Aa on and off, Ctrl+G,
find in files reaching it, a growing log); Ctrl+G and Ctrl+Alt+G in text
tabs; a long chat's Load earlier / Load all, switching chats (also while
one streams a reply or waits for an approval, which are there on the way
back), and the note for a chat whose transcript is missing.
The chat's message box on 2026-11-30, in the Claude desktop browser pane
(pastes made with `execCommand`) and then by hand in Chrome: 2 lines when
empty; Shift+Enter, a long wrapping line and a paste make it taller, up to
16 lines or half the chat pane (a short window), then it scrolls with the
caret in view; it shrinks as lines are deleted and goes back to 2 lines
after Send; a log scrolled to the end stays there; the chat's splitter,
folding (Ctrl+Alt+H) and switching to a tab whose box was full re-measure
it. The drag bar on its top edge: the gold line and row-resize cursor on
hover, dragging up stopping at 70% of the chat pane, typing not shrinking
it below the dragged height, each chat tab keeping its own while
switching, a double-click on the bar and Send going back to auto.

Languages on 2026-11-30, in the Claude desktop browser pane and then by
hand in Chrome: a file of each kind (`.js`, `.ts`, `.tsx`, `.jsx`, `.py`,
`.gd`, `.json`, `.css`, `.html`, `.md`, `.sh` and `.bashrc`, `.yaml`,
`.toml`, `.c`, `.cpp`, `.rs`, `.wat`, `.xml`, `.svg`) colored, with its
language in the status bar; `.txt` plain; a rename from `.txt` to `.py`
colored it; a fenced block of each in the Markdown preview colored the same
way, and blocks with no language, `cobol` and `console` plain;
`codemirror-langs.js` loaded only on the first non-Nim file or block. Not
needed on macOS or Linux: it is all page code, nothing per OS.

Copy into Google Docs and Gmail on 2026-11-30, by hand in Chrome (the
copied HTML checked first in the Claude desktop browser pane through
`execCommand("copy")`): a selection across a Markdown preview (headings, a
nested list, task boxes, a quote, a code block, a table, a workspace image,
a Mermaid diagram) and across a Haiku reply with the user message above it,
pasted into a Google Doc and a Gmail draft: black text on white, no dark
backgrounds, Docs headings, code in Courier New on light gray, table
borders and alignment, both images, tight lists without gaps in Gmail, no
copy button; partial selections inside code and bold keep them; raw HTML
(`markdown-html.md`: a closed `<details>` gives only its summary, centered
blocks, `<kbd>`); Notepad gets the words as shown, no Markdown marks; the
editor's source view and a code block's copy button copy as before.

Select all on 2026-11-30, in the Claude desktop browser pane and then by
hand in Chrome: Ctrl+A after a click on a source tab's text and on the
editor's tab bar selects the file only; in a Markdown preview the rendered
document only; in an image tab nothing; in a 53 MB file nothing, with the
notice; after a click on a chat's messages that chat's messages only; the
chat's message box keeps its own select all.

The context meter on 2026-12-01, by hand with a Haiku chat: every item of
the macOS list, after the review fixes (the amber guess, tool names kept
in chats.json, the popover closing on a chat switch).

## macOS

### To check

- The model and mode pickers under the message box (2026-12-01, checked on
  Windows only): the model list loads, a Haiku chat runs at the chosen
  effort, and switching mode (Bypass too) mid-chat leaves no error note.
- Files outside the workspace from a chat (2026-12-01, checked on Windows
  only): in a Haiku chat that reads a file in `/tmp` or `~/`, the Read
  card's path and links in the reply (`/tmp/x.md`, `~/x.md:3`) open
  read-only with the lock, one tab for both spellings, the `:3` link at
  line 3; after restarting Nimium the reopened chat's links still open.
- Paths in replies' code spans and plain text (2026-12-01, checked on
  Windows only): a chat that writes `` `src/x.nim:3` ``,
  a bare `` `x.nim` `` (one file of that name), `src/y.nim:1` in prose and
  an absolute path in `/tmp` it named links each one (the link color), and
  each opens at its line (the `/tmp` file read-only with the lock); a
  missing file, `std/os`, and/or, and a name two files share stay plain;
  after a reload the links come back.
- Tool cards at the edit (2026-12-01, checked on Windows only): ask a
  Haiku chat to make two Edits in one message, one to a workspace file
  (two lines) and one to a file in `/tmp` (one line). Each Edit card opens
  its file in the preview tab with the changed lines selected and centered
  (the `/tmp` file read-only with the lock). After a reload, and after
  restarting Nimium and reopening the chat from the history, both cards
  are still marked done and land the same way. A Write card opens at the
  top.

- Esc in Chrome, on a Mac whose Esc reaches the browser: it closes quick
  open (focus back where it was) and leaves find in files (focus back). On
  the Touch Bar MacBook used on 2026-11-27, the Touch Bar's Esc never
  reached Chrome at all (not even the address bar), so these went unchecked
  there; remapping Caps Lock to Escape (System Settings, Keyboard, Keyboard
  Shortcuts, Modifier Keys) is the usual fix. The same Esc sent by Claude in
  Chrome works.
- Find in the chat in Chrome: Cmd+F after a click on chat text opens the
  chat's bar (not Chrome's find); Cmd+F on the tree opens Chrome's.
- The editor's find bar in Chrome: Cmd+F opens it (not Chrome's find),
  Cmd+G / Cmd+Shift+G step through matches, Option+Enter selects them
  all, Cmd+Option+Enter in Replace replaces all.
- Copy into Google Docs and Gmail with Cmd+C (passed on Windows on
  2026-11-30): select across a Markdown preview (headings, a nested list,
  task boxes, a quote, a code block, a table, a workspace image, a Mermaid
  diagram) and across a chat reply with a user message above it, paste
  into a Google Doc and a Gmail draft: black text on white, no dark
  backgrounds, code in Courier New on light gray, table borders, both
  images show; a paste into TextEdit (plain text) gives the words as
  shown, no Markdown marks.
- Select all in Chrome (passed on Windows on 2026-11-30): Cmd+A after a
  click on a source tab's text and on the editor's tab bar selects the
  file only (Cmd+C, paste: the whole file); in a Markdown preview the rendered document only (and Cmd+C
  pastes it clean into Google Docs); in an image tab nothing; in a file
  over 50 MB nothing, with a notice; after a click on a chat's messages
  that chat's messages only, never the tree or the editor; in the chat's
  message box and the editor's find bar their own text.
- Apple Silicon / macOS 14+: `nimble test` and one delete from the tree.
- Drag and drop in the tree in Chrome, and Cmd+Z in the tree undoing a
  move (not Chrome's or the editor's undo).
- Copies from Finder into the tree (as on Windows: a folder, each kind of
  clash, a big file), a file dropped on the editor and saved, Reveal in
  Finder. A file dropped on the chat: the first time macOS asks whether the
  terminal that runs Nimium may control Finder (`osascript`, see
  `shell.nim`); allowed, the path appears; denied, the copy-the-path notice.
- Folding the side panels in Chrome: Ctrl+H in the editor folds the tree
  and deletes nothing (CodeMirror's Emacs-style Ctrl+H), also in the tree
  and the chat input; Ctrl+Option+H folds the chat; Cmd+H still hides
  Chrome (the system's key, not Nimium's).
- Word wrap in Chrome: Option+Z toggles it from the editor, the tree and
  the chat input, and types no "Ω" there.
- The Markdown preview in Chrome: Cmd+Shift+V toggles it on a `.md` tab
  (Ctrl+Shift+V does nothing there), Cmd+F in the preview opens its find
  bar, and the rest of the full pass's preview items, including
  `tests/manual/markdown-html.md` (emoji in Apple Color Emoji, `<kbd>`
  keys) and `tests/manual/mermaid.md` (diagrams drawn, labels fitting
  their boxes in macOS's system font, nothing loaded by the hostile ones).
- The image viewer in Chrome: a trackpad pinch and Cmd+wheel zoom around
  the pointer at a comfortable speed (pinches arrive as small ctrl+wheel
  deltas, a mouse's Cmd+wheel as accelerated ones) and never zoom the
  page; a two-finger scroll only pans; Cmd+= / Cmd+- / Cmd+0 zoom the
  image, not the page; Cmd+Shift+V on an `.svg` tab.
- Open with Default App: a PDF from the tree's menu and from the "Can't
  open" banner opens in Preview; a `.command` and a `chmod +x` file with
  no extension ask first (No runs nothing); a type with no app shows the
  notice "no default app is set for this type of file" (or macOS's own
  dialog: note which). `tshell`'s POSIX opener tests pass.
- The preview tab in Chrome, part of the full pass: Cmd+S and Cmd+Down on
  a tree row pin it, a Cmd+click definition lands in it, a trackpad's
  double-click on the tab and on the tree row pins it.
- The Claude banner: Claude Code keeps the login in the Keychain on
  macOS. Check that a signed-in Mac shows no banner, and that a signed-out
  one does. If `HOME` at an empty folder still looks signed in, start
  Nimium from a plain terminal with `CLAUDE_CONFIG_DIR` at an empty folder
  instead.

- Big files (docs/memory.md; checked on Windows 2026-11-30):
  - A text file over 8 MB with an execute bit (`chmod +x`): edit, Cmd+S
    (a chunked save), then `ls -li` shows a new inode (the file was
    replaced) with the same mode and owner. `tfiles`'s "chunked saves"
    tests cover this offline; this is the path through the browser.
  - The fallbacks that write into the file instead: a file with a second
    hard link (`ln big.nim big2.nim`; both names still show the new text
    after the save), and a folder you can't create files in but the file is
    writable (`chmod a-w` on the folder; the save still works).
  - A file over 50 MB opens in the viewer: scrolling, Cmd+End, the
    scrollbar dragged to the middle, find (Aa on and off), go to line
    (Ctrl+G), find in files reaching it, and a log growing at the end
    (`yes line >> huge.log` for a second) shows its new lines.
  - In a text tab and in the viewer, Ctrl+G (literal Ctrl) asks for a line
    and Cmd+G goes to the next match while the find bar is open.
- Claude's replies as Markdown (passed on Windows on 2026-11-30): the full
  pass's chat replies item; when the copy button can't use the clipboard
  it says "Press Cmd+C" and leaves the code selected.
- Tab bars that overflow (passed on Windows in the Claude desktop browser
  pane on 2026-11-30): open enough files and chats to overflow the editor's
  and the chat's tab bars. The tabs keep their full height, the bar grows
  by a thin scrollbar and pushes the editor and the chat log down; the
  history dropdown and the editor's notices open below the taller bar; a
  plain mouse wheel over either bar scrolls it sideways; a trackpad's
  sideways swipe still scrolls it; Cmd+wheel / a pinch doesn't scroll it. With
  overlay scrollbars (System Settings, Appearance, Show scroll bars: "When
  scrolling" or "Automatically") the bar may not grow at all: check that
  the scrollbar then doesn't hide the tabs' bottom edge or the active tab's
  gold underline. Again with "Always".
- The chat's message box: as in Windows' last pass (Cmd+V for the paste),
  plus a Japanese or Chinese input method: Enter that ends a composition
  doesn't send, and the box grows as the composed text wraps.
- The context meter (passed by hand on Windows on 2026-12-01), with a
  Haiku chat and the trackpad for hovering:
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

### Last verified

2026-11-27, macOS 13.7, Intel, Nim 2.2.12, Claude Code 2.1.330: `nimble
test` and `nimble testclaude` pass (no `*nimium-tclaude-*` folder left
behind), the build has no warnings. The full browser pass above passed in
the Claude desktop browser pane, including the tree keys (Enter renames,
Cmd+Down opens, Cmd+Backspace, Shift+F10, focus kept on the row) and the
crash retry (nimsuggest restarted with the Neel file as project). In
Chrome by hand: Cmd+P and Cmd+Shift+F from the editor, the tree and the
chat input (no print dialog, Chrome doesn't take the key), Ctrl+Space, and
Cmd+Backspace with the real Trash prompt. Once, right after a page reload,
F2 left the focus on the page instead of the rename box; it didn't happen
again.

## Linux

### To check

Nothing has run on Linux yet, only `nim check --os:linux`. On the first run:

- `nimble test`: `tfiles` and `tinstance` cover the `renameat2` call in
  `files.nim` and the `flock` lock in `instance.nim`.
- `nimble testclaude`, then no `*nimium-tclaude-*` folder is left in
  `~/.claude/projects/`.
- The full browser pass above, except delete from the tree: moving to the
  trash isn't built for Linux yet (see `CLAUDE.md`, Open ends).
- Ctrl+Alt+H folds the chat and isn't taken by the desktop (some Linux
  desktops bind Ctrl+Alt+letter keys). Alt+Z toggles word wrap.
- Copy into Google Docs and Gmail, and select all: see macOS (Ctrl+C, Ctrl+A).
- Copies from Nautilus / Dolphin into the tree, and "Open Containing
  Folder" (D-Bus `FileManager1.ShowItems`, else `xdg-open` on the folder).
  A file dropped on the chat: the copy-the-path notice, unless Chrome passes
  a `text/uri-list` (then the path appears directly; note which it was).
- Find in the chat (Ctrl+F in a chat), part of the full pass.
- The Markdown preview (Ctrl+Shift+V), part of the full pass. In
  `tests/manual/markdown-html.md`, the emoji show in color (with no color
  emoji font installed, such as Noto Color Emoji, Chrome shows black and
  white glyphs or boxes; note which). `tests/manual/mermaid.md`: diagrams
  drawn, labels fitting their boxes in the desktop's `system-ui` font.
- The preview tab, part of the full pass.
- The image viewer, part of the full pass: a touchpad pinch zooms the image
  (Chrome on Linux may not turn it into ctrl+wheel; note what it does),
  two-finger scrolling only pans.
- Open with Default App (`xdg-open`): a PDF opens in the desktop's viewer
  and Nimium answers at once; a type with no app gives a notice (exit
  code 4, or note what it was); without `xdg-open` on the `PATH`, the
  notice says it comes with xdg-utils; a file with an execute bit asks
  first. `tshell`'s POSIX opener tests pass.
- Big files (docs/memory.md; checked on Windows 2026-11-30):
  - A text file over 8 MB with an execute bit (`chmod +x`): edit, Ctrl+S
    (a chunked save), then `ls -li` shows a new inode (the file was
    replaced) with the same mode and owner. `tfiles`'s "chunked saves"
    tests cover this offline; this is the path through the browser.
  - The fallbacks that write into the file instead: a file with a second
    hard link (`ln big.nim big2.nim`; both names still show the new text
    after the save), and a folder you can't create files in but the file is
    writable (`chmod a-w` on the folder; the save still works).
  - A file over 50 MB opens in the viewer: scrolling, Ctrl+End, the
    scrollbar dragged to the middle, find (Aa on and off), go to line
    (Ctrl+G), find in files reaching it, and a log growing at the end
    (`yes line >> huge.log` for a second) shows its new lines.
- Tab bars that overflow (passed on Windows in the Claude desktop browser
  pane on 2026-11-30): open enough files and chats to overflow the editor's
  and the chat's tab bars. The tabs keep their full height, the bar grows
  by a thin scrollbar and pushes the editor and the chat log down; the
  history dropdown and the editor's notices open below the taller bar; a
  plain mouse wheel over either bar scrolls it sideways; a trackpad's
  sideways swipe still scrolls it; Ctrl+wheel / a pinch doesn't scroll it.
  GNOME's overlay scrollbars (if Chrome uses them there): as on macOS.
- The chat's message box and its drag bar: as in Windows' last pass.
- The context meter (passed by hand on Windows on 2026-12-01): as in
  macOS' list.
- Files outside the workspace from a chat: as in macOS' list.
- Paths in replies' code spans and plain text: as in macOS' list.
- Tool cards at the edit: as in macOS' list.

### Last verified

Never.
