# Plan: large files and memory (temporary)

Decided with the user on 2026-11-30. When the work is done, follow "When
it's done" at the end (a new `docs/memory.md` written from the finished
code, CLAUDE.md, CHECKS.md), then delete this file.

## Branch

This work goes on its own branch, `large-files`, made from `main` before
any change (an exception to CLAUDE.md's "they work directly on `main`").
Commit after each step, asking the user first each time. Merging into
`main` and pushing also wait for the user's OK.

## Decide first

Settle these with the user at the start, then fill in the answers here so
the rest of the session can run without stopping:

1. Size above which saves go in chunks (suggested: 8 MB). Answer: 8 MB.
2. New `maxMessageSize` (suggested: 128 MiB). Answer: 128 MiB.
3. Size above which `nim check` is skipped. Answer: 5 MB.
4. Size above which the Markdown preview is off. Answer: 5 MB, lowered
   to 1 MB after measuring in step 2 (README-style text: 1.7 s at 1 MB,
   4 s at 2 MB, 6 s at 4 MB).
5. Memory budget: where the status bar figure turns amber (suggested:
   400 MB) and where opening is blocked (suggested: 500 MB). Answer:
   amber at 400 MB, blocked at 500 MB.
6. Files over 50 MB dropped on the editor from the OS: viewer reading
   slices of the `File` in the page, or stay refused. Answer: stay
   refused (they can be opened from the tree or with Open with Default
   App; a page-side viewer can come later).
7. Chats: how much of a long chat loads at first and per Load earlier
   (suggested: 2-5 MB of transcript, to check against a measurement),
   and the size above which Load all asks first (suggested: 50 MB).
   Answer: 3 MB per chunk (adjust after measuring), Load all asks above
   50 MB.

(Answered 2026-11-30.)

## Decisions

1. **Files of 50 MB or less open in a normal editable tab**, kept in memory
   as now. The cap goes from 10 MB (`MaxTextFileSize` in
   `src/nimium/files.nim`) to 50 MB.
2. **Big files (over about 8 MB) are saved in chunks**; smaller saves
   stay as they are. The WebSocket message limit is raised too (as
   headroom).
3. **Files over 50 MB open in a read-only lazy viewer.** No editing of
   files that big. Editing files bigger than memory is ruled out.
4. **A memory budget of about 500 MB** over the editable tabs.
5. **Hidden chats empty their message log**, and long chats load by size
   with Load earlier / Load all.

## Measured (2026-11-30, this Windows 11 machine)

Test files made of Nimium's own Nim source repeated (about 42 characters
per line, a few non-ASCII characters), opened in a test build with the cap
raised to 60 MB. The browser pane was hidden, so the page's timings leave
out painting.

| | 10 MB | 20 MB | 50 MB |
|---|---|---|---|
| Open (release build) | 0.3 s | 0.6 s | 1.9 s |
| Open (debug build, plain `nim c`) | 0.5 s | 0.8 s | 2.3 s |
| Typing, top or bottom of the file | 1-3 ms | 1-3 ms | 1-6 ms |
| Highlighting after jumping to the end | at once | at once | at once |
| Save (release) | 0.65 s | 1.6 s | fails |
| Save (debug) | 1.0 s | 2.0 s | fails |
| Memory per open tab | ~30 MB | ~60 MB | ~150 MB |

- **Saves over about 45 MB fail.** `startApp` sets `maxMessageSize` to
  48 MiB (`src/nimium.nim`). A 50 MB file is about 52 MB as JSON, so the
  server closes the connection (the page sees close code 1006) and the save
  is lost.
- **Saves cost about 75-100 ms per MB**, probably mostly decoding the JSON
  string on the Nim side.
- **Memory is about 3x the file size** (measured in Node with the same
  CodeMirror bundle and forced GC). Any non-ASCII character makes V8 store
  the whole text at 2 bytes per character, and each line is its own string.
  A pure-ASCII file may cost less.
- **Highlighting and typing are not a problem at 50 MB.** CodeMirror's
  `StreamLanguage` tokenizes near the viewport, not from the top of the
  file. No separate "large file" mode is needed for these.
- After step 2 (chunked saves; debug build, browser pane visible): open
  0.5 / 1.0 / 2.7 s and save 0.49 / 0.86 / 1.76 s at 10 / 20 / 50 MB.
- Not measured: the Markdown preview of a big `.md` file (it renders the
  whole document as DOM) and `nim check` on big files.

## How it works today

- **The backend keeps nothing per tab.** `readTextFile` / `writeTextFile`
  read or write the whole file per call, and the whole text crosses the
  WebSocket as one JSON message.
- **The page keeps every open file in full.** There is one `EditorView`.
  Each tab's `Doc` keeps its own `EditorState` (text, selection, undo
  history) and is swapped in with `view.setState` (`activateDoc` in
  `src/web/editor.js`). Hidden tabs have no DOM. The visible tab renders
  only the lines on screen.
- **Closing a tab frees its memory** at the next garbage collection.
  `closeDoc` drops the `Doc`, and the Markdown preview and image viewer
  clear themselves when hidden. **One gap:** closing the last tab calls
  `activateDoc(null)`, which never replaces the view's state, so the
  `EditorView` keeps the closed file's text until another file opens.
- **Chats keep all their DOM.** Each open chat has its own pane, hidden
  when not active, and a live chat keeps adding to it with no limit. A page
  reload rebuilds chats from the transcript (`chatTranscript`, the last
  1500 events) plus `claudeSessionState`.

## Chunked saves

- **Only for big files** (over about 8 MB). Smaller saves stay on
  `writeTextFile` exactly as today, so everyday saves keep writing into
  the file and none of the rename issues below reach them.
- The page encodes the text as UTF-8 bytes and sends them in 8 MiB pieces
  through the route the OS-drop copies use (`PUT /upload/<id>`, with
  `uploadBegin` / `uploadFinish` in `src/nimium.nim`), then the server
  renames the temp file over the original. Raw bytes skip the JSON step,
  which should make saves faster (to measure), and a crash or lost
  connection mid-save can't leave a half-written file.
- Keep what `writeTextFile` does today: the BOM flag, the returned
  `FileStat` (the new modified time).
- **The save must return the new modified time.** The page stores it
  (`doc.mtime`) so the 2 s disk check knows the change was its own.
  `uploadFinish` returns a `DirEntry` (name, path, isDir), which has no
  time, so a big save would look like an outside change. A save needs its
  own finish call (or `uploadFinish` an option) that returns a `FileStat`.
- **Renaming over the file is not the same as writing into it.** The
  upload path writes a temp file and renames it over the target
  (`finishUpload` in `files.nim`: `MoveFileExW` with
  `MOVEFILE_REPLACE_EXISTING` on Windows, `rename` elsewhere). Today's save
  (`writeTextAt`) writes into the existing file. Renaming:
  - loses the original's permissions on macOS and Linux (a script loses
    its execute bit): copy the mode bits to the temp file before the
    rename;
  - can fail on Windows when another program has the file open without
    sharing delete, where today's save works: fall back to writing into
    the file.
- Files outside the workspace save through `writeExternalFile`, which
  needs the same path. Files dropped on the editor save through their File
  System Access handle and are not affected.
- Raise `maxMessageSize` in `startApp` above 48 MiB as headroom (for
  example 128 MiB). It also covers nimsuggest: Ctrl+click and Ctrl+Space
  in an unsaved file send its whole text to `nimSuggest` over the
  WebSocket, which hits the same limit.

## Raising the cap to 50 MB

Two copies of the limit change together: `MaxTextFileSize` in
`src/nimium/files.nim`, and `MAX_TEXT_SIZE` in `src/web/editor.js` (files
dropped on the editor from the OS). `search.nim` uses `MaxTextFileSize`
too, so find in files starts reading files up to 50 MB (slower searches
in projects with big data files).

Features that work on the whole file get their own size limit (values to
set when building):

- **`nim check`** runs on save and after each Claude turn
  (`problems.js`). Skip it above some size; on a 50 MB Nim file it could
  take a long time.
- **The Markdown preview** renders the whole document as DOM
  (`mdpreview.js`). Turn it off (no eye button, Mod+Shift+V does nothing)
  above some size; a 50 MB `.md` file would freeze the page.
- Reloading a big open file after a change on disk reads it whole again
  (about 2 s at 50 MB). Accepted as is.

## Memory budget

- Estimated from file sizes at about 3x each (Chrome doesn't report a
  page's memory reliably), so 500 MB holds about three 50 MB files.
- A memory figure in the status bar once it's significant, amber from
  about 400 MB.
- At about 500 MB, opening a file that would cross the line shows a banner
  instead ("Not enough room: about 520 MB open"), listing the biggest open
  tabs with a Close button each. The file opens once there's room.
- Never blocked: small files (under about 1 MB), the lazy viewer (costs
  almost nothing), and replacing the preview tab's file when that frees
  memory.
- Tabs with unsaved changes are never dropped. Closing one still asks.

## The lazy viewer (over 50 MB)

- **Scrolling:** the scrollbar covers the whole file. The page asks the
  server for the lines on screen plus a margin and drops the rest. Line
  numbers, go to line, Open with Default App, Reveal.
- **Line index on the server:** where lines start, so a range can be read
  without scanning. Keep it sparse (every 1000th line, scan from there): a
  full index of a 500 MB file with about 10M lines would be about 80 MB of
  Nim memory. Rebuilt when the file changes.
- **Follows the disk** through the existing 2 s check, so a growing log can
  show its new lines at the bottom.
- **Find (Mod+F) runs on the server:** plain text, with Aa and whole word
  as in find in files, no regex. Matches stream back as the scan goes, so
  the counter fills in. Next / Previous jump there and load the lines
  around the match. A newer search cancels older ones, as in `search.nim`.
- **Find in files** includes these files too (today it skips anything over
  `MaxTextFileSize`).
- **Select and copy** within loaded lines. Copying a huge range is capped.
- **Binary and encoding checks.** Today a file is checked in full for
  UTF-8 and NUL bytes before it opens (`readTextAt`), too slow at 500 MB.
  The viewer checks the start of the file (NUL bytes mean binary: the
  "Can't open" banner as now) and shows invalid bytes elsewhere as
  replacement characters (U+FFFD) instead of refusing.
- **Very long lines.** Ranges are read by lines, so one 100 MB line
  (minified JSON) would arrive whole. Cap how much of a line is sent and
  shown, with a marker that it's cut.
- **Files dropped on the editor over 50 MB** never go through the server.
  Either the page reads slices of the `File` itself (`File.slice`), with
  its own line index, or they stay refused. To decide when building.
- **A viewer tab behaves like other tabs:** it can be the preview tab,
  shows the lock (read-only, no unlock), has no Markdown/SVG preview, and
  doesn't count toward the memory budget.
- **Follow the image-tab pattern.** Much of `editor.js` assumes each tab
  has a CodeMirror document: find (Mod+F), word wrap, problems, Ctrl+click
  definitions, completion, the unsaved-changes check, reloading from disk,
  `unsavedPaths` for the power button. Image tabs already carry an empty
  document and those features skip them (`doc.image`, `modeOf`); viewer
  tabs do the same.

## Chats

The transcript on disk is the real copy, so a chat's DOM can be rebuilt at
any time. The reload path (`chatTranscript` + `claudeSessionState`)
already does it.

- **Hidden chats keep handling every event; they only stop drawing.**
  Today the code that draws a tool card is also what tracks Claude's edits
  (`this.edits` in `app.js`) and sends `nimium:file-changed` when one
  succeeds, which `problems.js` uses for `nim check` at the turn's end and
  the editor uses to reload the file at once. The same drawing path sends
  `nimium:approval-waiting` (the chat handle's mark) and
  `nimium:turn-ended`, and keeps the busy state the power button counts
  (`busyCount`). Separate handling an event from drawing it, so a hidden
  chat still does all of that. This is the biggest piece of work in the
  chat part.
- **Hidden chats:** empty the chat's message log and rebuild it when the
  chat is shown. The Claude process keeps running, and its events land in
  the transcript. Only the log: the pane also holds the input box
  (`this.input` in `app.js`, with any half-typed message), the approval
  buttons and the find bar, which stay.
- **The server call changes.** `chatTranscript` / `loadTranscript`
  (`history.nim`) load by event count (`maxEvents`). They need a size
  limit and a position to read back from, for Load earlier. Rebuilding
  while Claude is still sending events must not show any twice: the page
  already skips events it has shown (`this.seen`, by uuid), as on a
  reload; keep that working across rebuilds and Load earlier.
- **Mid-stream replies:** check in `spikes/claude-headless/FINDINGS.md`
  whether Claude Code writes a message to the transcript only once it's
  complete. If so, switching back to a chat mid-reply shows that reply
  from its next message on, unless the page keeps the streaming part.
- **Long chats load by size, not by event count.** Events vary from about
  100 bytes (a short message) to 100 KB or more (a tool card with a file or
  command output), so the 1500-event cap (`DefaultMaxEvents` in
  `src/nimium/history.nim`) can mean 200 KB in one chat and 80 MB in
  another.
  - Opening a chat: the server reads back from the end of the transcript
    (JSONL, one event per line, so each event's size is known) until it
    has a few MB of events (2-5 MB, to set by measuring), and sends them
    with the transcript's total size.
  - The top of the chat shows `Load earlier (4 MB)` and `Load all (38 MB)`.
    Load earlier brings the next chunk of about the same size; Load all
    brings the rest, with a confirm above some size (about 50 MB).
  - A live chat drops events from the top by the same measure as new ones
    arrive; Load earlier brings them back.
  - Find in the chat searches what's loaded. To reach further back, Load
    all and search again.
  - Transcript size is not the page's memory (JSON overhead, rendered
    cards cost more). Measure the ratio on a real long session to set the
    chunk size.

## Steps

1. Free a closed file when it was the last tab. The editor has one editing
   area that shows the active tab; switching tabs puts the next file in
   it. Closing the last tab only hides the area, which still holds the
   closed file's text (about 150 MB for a 50 MB file) until another file
   opens. Fix: load an empty document into the area when the last tab
   closes (`activateDoc(null)` in `editor.js`).
2. Chunked saves, a raised `maxMessageSize`, and the editable cap at 50 MB.
   Measure saves again at 10, 20 and 50 MB.
3. The memory budget.
4. The lazy viewer: line index and range reads on the server, the viewer,
   find on the server, find in files over big files.
5. Chats: empty hidden chats' message logs, then loading long chats by
   size.

Each step gets tests where it touches Nim (`tests/tfiles.nim`, a new test
for the line index and range reads, `tests/thistory.nim` for loading
transcripts by size) and the usual check in the browser.

## When it's done

- Ask the user before each commit, before merging `large-files` into
  `main`, and before pushing.
- **Write `docs/memory.md` from what was built, not from this plan.** One
  file on how memory works across Nimium: what the page and the server
  hold for text tabs, the lazy viewer, images and chats; the size limits
  and the memory budget, and why. Use this plan only as a checklist of
  topics; check every statement against the finished code, since things
  change while building. Module headers keep their own details and point
  to the doc; the doc points to the modules instead of copying them.
- **Measure again for the doc:** open, save, typing and memory at 10, 20
  and 50 MB (the numbers above predate the work; saves will have changed),
  plus the viewer on a file over 50 MB and a long chat. Give the date and
  machine, with the browser pane visible while measuring.
- CLAUDE.md: the decisions under Product decisions; a line for
  `docs/memory.md` in the layout table; remove the Open ends line "Long
  chats show only the last 1500 events"; update the layout table and the
  module headers that changed.
- CHECKS.md: what couldn't be checked on macOS and Linux (saves keeping
  permissions, the rename fallback, the viewer), under each OS.
- Then delete this file.
