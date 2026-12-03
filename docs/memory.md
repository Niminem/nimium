# Memory and big files

How Nimium keeps memory in check: what the page and the server hold for
text tabs, the viewer for files over 50 MB, images and chats, the size
limits, and why. Each module's header comment has the details; this file
says where to look.

## The decision

- **Big files and memory** (decided 2026-11-30; how it works, limits and
  measurements in this file). Files up to 50 MB open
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

## The page

### Text tabs (files up to 50 MB)

A text tab keeps its whole file in the page: one CodeMirror `EditorState`
per tab (text, selection, undo history), swapped into the single
`EditorView` when the tab becomes active (`activateDoc` in
[editor.js](../src/web/editor.js)). Hidden tabs have no DOM, and the visible
one renders only the lines on screen, so typing and highlighting stay fast
at 50 MB: CodeMirror's `StreamLanguage` tokenizes near the viewport, not
from the top of the file.

The text costs about 3x the file's size in V8: each line is its own string,
at 2 bytes per character once the text has any non-ASCII character. Closing
a tab drops its `Doc`; closing the last one also loads an empty state into
the view, which otherwise kept the closed file's text until another file
opened.

The cap is 50 MB: `MaxTextFileSize` in [files.nim](../src/nimium/files.nim)
for workspace and outside files, `MAX_TEXT_SIZE` in editor.js for files
dropped on the editor from the OS. `readTextFile` reads and checks the
whole file (UTF-8, no NUL bytes) and sends it as one JSON string.

Features that work on the whole text have their own, lower limits:

- `nim check` skips files over 5 MB (`MaxCheckedSize` in
  [nimcheck.nim](../src/nimium/nimcheck.nim)); the problems panel says once
  per file that it wasn't checked.
- The Markdown preview is off over 1 MB (`MAX_MD_PREVIEW` in editor.js): it
  renders the whole document as DOM, which took about 1.7 s at 1 MB and
  6 s at 4 MB.
- A file that changed on disk is read whole again, which takes as long as
  opening it.

### The memory budget

Chrome doesn't report a page's memory reliably, so the budget is an
estimate: 3 bytes per character of every open text tab (`docCost` in
editor.js; image and viewer tabs count nothing). A tab whose file is
under review (Claude's edits, docs/editor.md) holds its baseline too, the
file before Claude's edits, and counts it the same way (decided
2026-12-03); files over 50 MB are never reviewed. The status bar shows it
from 100 MB on, amber from 400 MB. A file that would take it past 500 MB
doesn't open; a banner lists the biggest open tabs with a Close button
each, and the file opens by itself once there is room. Files under 1 MB
always open, and opening into the preview tab counts the clean file it
replaces as freed. Nothing is closed without the user, and a tab with
unsaved changes still asks. Undo history isn't in the estimate.

### Saves

A save whose bytes (UTF-8, BOM included) come to 8 MiB or less goes as one
JSON string through `writeTextFile`, which writes into the existing file.
Bigger saves skip
the JSON step: the page sends the UTF-8 bytes (BOM included) in 8 MiB
pieces to `PUT /upload/<id>`, the route copies from the OS use, and
`saveFinish` puts the temp file in place of the original (`saveBegin` /
`saveFinish` in [nimium.nim](../src/nimium.nim), "chunked saves" in
files.nim). A save cut off midway leaves the file as it was.

Replacing a file isn't the same as writing into it, so `finishSave` keeps
what a write would: on Windows `ReplaceFileW` keeps the attributes, ACL,
creation time and alternate streams; on macOS and Linux the temp file gets
the original's mode bits before the rename. Where replacing would lose
something or can't be done (a file with more than one hard link, on POSIX
a file owned by another user, on Windows a file another program has open
without sharing delete, a folder that takes no new file), the bytes are
written into the file instead. Files dropped on
the editor save through their File System Access handle at any size.

Neel's WebSocket message limit is 128 MiB (`maxMessageSize` in
nimium.nim), headroom for a 50 MB file read as JSON and for nimsuggest
questions, which send an unsaved file's whole text.

### Files over 50 MB: the viewer

Workspace files over 50 MB open in a read-only viewer
([bigview.js](../src/web/bigview.js)) instead of CodeMirror. The page asks
the server for the lines on screen plus 300 above and below, keeps about
3,000 lines around the screen, and drops the rest. A line sends at most
10 KB (a cut marker shows its full size), so a file of minified JSON costs
the page no more than a short one. The scrollbar covers the whole file
(scaled past 8 million pixels). Find runs on the server in 16 MiB chunks
and the count fills in as it goes; a newer search cancels an older one.
Viewer tabs count nothing toward the budget. Files over 50 MB dropped on
the editor from the OS stay refused (no server path to read them by);
they open from the tree.

### Images, the SVG and Markdown previews

An image tab (images up to 32 MB) holds only a URL: `GET
/workspace/<path>` for workspace images, a blob URL of the dropped `File` otherwise (revoked when the tab
closes). Only the active tab's image is decoded; the viewer releases it
when hidden ([imageview.js](../src/web/imageview.js)). The SVG preview
renders the tab's text as a blob URL, revoked when replaced. The Markdown
preview ([mdpreview.js](../src/web/mdpreview.js)) keeps its DOM only while
it is shown.

### Chats

Only the active chat has its messages on the page
([app.js](../src/web/app.js)). The others empty their message log; they
keep handling every live event (edits reported to the editor, approvals,
the busy state, the reply being streamed) without drawing it, and are
drawn again from the transcript when shown, the same way a page reload
does. Approvals still waiting come back from `claudeSessionState`; the
reply being streamed from the page's own copy (the transcript gets a text
block only once it is complete); answered approvals and Nimium's own notes
from `.nimium/chats/<id>.json` (at most 300 per chat; an approval's text
cut to 4,000 characters, like its card).

A chat opens on the last 3 MB of its transcript. **Load earlier** brings
the next 3 MB, **Load all** the rest, asking first above 50 MB. A live chat
drops its oldest messages once those shown pass 6 MB (or what the user
loaded plus 3 MB), and Load earlier brings them back. Sizes are transcript
bytes, not page memory: 3 MB of transcript was about 200 KB of events and
400 DOM nodes in the measurements below, since tool results are cut to
2,000 characters for the page.

## The server

The server keeps no file text between calls. Per call it holds:

- a whole file up to 50 MB for `readTextFile` / `writeTextFile`, as a
  string and as JSON;
- one 8 MiB piece per `PUT /upload/<id>` (`maxBodySize`), written to a temp
  file at once;
- for the viewer, a sparse line index per file: where every 1,000th line
  starts, about 80 KB for 10 million lines, kept for the 16 files used last
  ([bigfile.nim](../src/nimium/bigfile.nim)); a read is at most 5,000 lines
  or 2 MiB;
- for find in files, files up to 50 MB whole, bigger ones 16 MiB at a time
  ([search.nim](../src/nimium/search.nim));
- for a chat, the part of the transcript being sent, read back from the end
  of the file ([history.nim](../src/nimium/history.nim)); the page asks for
  more by naming the first event it shows;
- for reviewing Claude's edits, an Edit or Write result line while it
  notes the baseline (as big as the file, twice for a Write), and a file
  and its baseline whole while their counts are worked out
  ([review.nim](../src/nimium/review.nim)); the baselines themselves live
  on disk in `.nimium/review/`, only the counts in memory.

nimsuggest is its own process, stopped past 500 MB after an answer
([suggest.nim](../src/nimium/suggest.nim)).

## Limits at a glance

| What | Limit | Where |
|---|---|---|
| Editable text file | 50 MB | `MaxTextFileSize` (files.nim), `MAX_TEXT_SIZE` (editor.js) |
| Saves in chunks | over 8 MB | `CHUNKED_SAVE_SIZE` (editor.js) |
| Upload / save piece | 8 MiB | `ChunkSize` (nimium.nim), `CHUNK` (editor.js) |
| WebSocket message | 128 MiB | `maxMessageSize` (nimium.nim) |
| `nim check` | 5 MB | `MaxCheckedSize` (nimcheck.nim) |
| Markdown preview | 1 MB | `MAX_MD_PREVIEW` (editor.js) |
| Memory budget | shown from 100 MB, amber 400 MB, blocks at 500 MB | "memory budget" in editor.js |
| Viewer line | 10 KB sent per line | `MaxLineBytes` (bigfile.nim) |
| Find chunk (viewer, find in files) | 16 MiB | `SearchChunkBytes` (search.nim) |
| Viewer find | 100,000 matches | `MAX_MATCHES` (bigview.js) |
| Chat chunk | 3 MB of transcript | `CHUNK_BYTES` (app.js), `DefaultChunkBytes` (history.nim) |
| Chat Load all asks | over 50 MB | `CONFIRM_ALL_BYTES` (app.js) |

The file limits are binary (50 MB is 50 MiB, `50 * 1024 * 1024`); the
budget and the chat sizes are decimal (`1e6`), as the status bar shows them.

## Measured

2026-11-30, on the development Windows 11 machine, Chrome, a debug build
(plain `nim c`), browser pane visible. Test files are Nimium's own Nim
source repeated (about 42 characters per line, a few non-ASCII
characters).

| Text tab | 10 MB | 20 MB | 50 MB |
|---|---|---|---|
| Open | 0.45 s | 1.2 s | 2.7 s |
| Save | 0.46 s | 0.6 s | 1.4 s |
| Typing, top or bottom of the file | 8-9 ms | 8-9 ms | 8-9 ms |
| JS heap growth on open | about 30 MB | 68 MB | 175 MB |

Typing is the time to the second animation frame after a keystroke, so it
is the screen's pace, not the editor's. Before the chunked saves a 50 MB
save failed (over the 48 MiB message limit) and 20 MB took 2 s. The heap
grows by 3-3.5x the file's size, a little over the budget's 3x estimate.

The viewer, on a 200 MB log of 4.8 million lines: opens in 0.7 s (0.16 s
in a release build). Find over the whole file: 0.95 s with Aa on, 13 s
without (a release build: 0.5 s and 1.1 s, the first match after 0.1 s);
case-insensitive search lowers each chunk first.

Chats: the last 3 MB of a real 6.9 MB transcript reaches the page in
0.25 s; switching between chats (redrawing the shown one) takes 0.1-0.3 s.
Load all on a 60 MB synthetic transcript took 1.7 s: 8,000 DOM nodes and a
17 MB JS heap.
