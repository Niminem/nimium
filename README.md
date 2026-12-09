# Nimium
Browser-based IDE for Nim (with first-class AI chat integration)

The frontend is plain HTML/CSS/JS in `src/web/`; the backend is Nim, glued
together with [Neel](https://github.com/Niminem/Neel).

## Running

Needs Nim >= 2.2.12 (with `nimsuggest`, which comes with Nim) and Neel 2.2.
The chat panel needs [Claude Code](https://code.claude.com) on `PATH`,
signed in with `claude auth login` (or an `ANTHROPIC_API_KEY`). Without it,
the chat shows a banner with the fix, and everything else still works.

```
nim c -o:nimium.exe src/nimium.nim   # -o:nimium on Linux and macOS
./nimium [folder] [--port:N] [--no-open]
```

Nimium runs as a local server on http://127.0.0.1:8765 (or the next free
port) and opens that URL in your default browser. `folder` defaults to the
current directory. `--port:N` pins the port, and `--no-open` skips opening
the browser. Use `127.0.0.1`, not `localhost`.

Closing the tab doesn't stop Nimium, so running chats keep going. Stop it
with the power button at the bottom left of the file tree (it asks first,
and names any unsaved files and chats still working), Ctrl-C, or by closing
the terminal.

Only one Nimium runs per folder. Starting it again on the same folder opens
the running one instead (and `--port` is ignored). Only one browser tab can
use it at a time: opening it in a second tab or on another device takes it
over, and the first one shows a notice.

## Editor

**File tree.** The buttons above the tree make a new file or folder; type
the name and press Enter (Esc cancels). Right-click a file or folder for New
File, New Folder, Rename and Delete. Clicking a file opens it and keeps
the keyboard focus in the tree, as in VS Code; double-click it, or press
Enter on it (Cmd+Down on macOS), to open it and start typing in the editor.
The keys F2 (rename; Enter on macOS, as in Finder), Del (delete;
Cmd+Backspace on macOS) and Shift+F10 or the Menu key (the right-click menu)
work on the row that has keyboard focus: the one you clicked last, or one
you moved to with Tab. Delete asks first and moves
it to the Recycle Bin (Windows) or the Trash (macOS and Linux; on Linux the
trash your file manager shows). A rename that only
changes capital letters (`notes.md` to `Notes.md`) works on Windows too.
Reveal in File Explorer (Reveal in Finder on macOS, Open Containing Folder
on Linux) in the right-click menu shows the item in your file manager, and
Open with Default App opens a file (a PDF, a video) in the app your system
uses for it; programs and scripts ask first.
The tree keeps up with the disk by itself, whatever changes it (Claude, a
terminal, a build): within about 2 seconds while the page is visible, and
at once when you come back to the window.

**Drag and drop.** Drag a row onto a folder to move it there, onto a file
to move it into that file's folder, or onto empty space for the top level;
holding it over a closed folder opens it. Ctrl+Z (Cmd+Z) with the focus in
the tree undoes moves and renames, newest first. Files and folders dragged
in from your file manager are copied, never moved, and any size works. A
dropped folder merges into one of the same name. When a name is taken,
a box asks: Replace (files only), Skip, or Keep both (`foo (2).nim`), with
"Do this for the rest" when more files follow. Large copies show progress
and can be cancelled. Copies aren't undone by Ctrl+Z; delete them instead.

**Folding the side panels.** The gold tab beside the file tree, and the one
beside the chat, folds that panel away so the editor gets its width; while
it's folded the tab sits at the window edge, and a click brings the panel
back at the width it had. Ctrl+H folds and opens the tree, Ctrl+Alt+H the
chat (Ctrl on macOS too, not Cmd). Dragging a splitter a little past the
panel's smallest width also folds it, and dragging a folded panel's edge
out opens it again. Nimium remembers this per folder. When Claude asks for
an approval in a folded chat, its tab pulses.

**Word wrap.** Alt+Z (Option+Z on macOS), from anywhere on the page, or
Wrap at the right of the status bar, wraps long lines to the editor's
width instead of scrolling sideways. It applies to every open file, and
Nimium remembers it per folder (off at first). A wrapped line's extra rows
start at its own indentation, the line number shows on its first row only,
and Home / End move along the row the cursor is on.

**Quick open.** Ctrl+P (Cmd+P on macOS) opens a search box at the top of
the editor from anywhere on the page, instead of the browser's print
dialog. Type a few letters of the file's path in order: `nimchk` finds
`src/nimium/nimcheck.nim`. Files whose name matches come before files
that only match with their folders, and the matching letters are
highlighted. Up and Down pick a file, Enter opens it in the editor, and
Esc or a click outside closes the box and puts the keyboard focus back
where it was. With nothing typed, the files open in tabs come first. The
list is read from disk each time the box opens. It leaves out folders
whose name starts with a dot (`.git`, `.nimium`, ...) and `nimcache`
folders, doesn't read `.gitignore`, and stops at 20,000 files (the box
says so when it does).

**Find in files.** Ctrl+Shift+F (Cmd+Shift+F on macOS) from anywhere on
the page, or the magnifier above the file tree, swaps the tree for a
search view; the × at its top brings the tree back. Type the text and press
Enter: nothing is searched while you type. Aa matches case and ab matches
whole words only; toggling one, or ⟳, searches again. If the editor has a
selection on one line, the box starts with it. Results are grouped by file,
one row per match with its line number and the match highlighted. Click a
match (or press Space on it) to open the file with the match selected and
keep the keyboard focus in the results; press Enter or double-click to go
to the editor. Up and Down move between rows, Left and Right collapse and
expand a file, and Esc puts the focus back where it was. It searches the
same files as quick open, skips binary files and files that aren't UTF-8
(files over 50 MiB are read in pieces, as the viewer reads them), and stops at 2,000 matches (it says so for each). The
results show the files as they were when you searched; ⟳ refreshes them.

**Find in the file.** Ctrl+F (Cmd+F on macOS) in the editor opens a find
bar at the top of the editor, filled with the selection if there is one.
Matches are highlighted as you type; Aa, ab and .\* turn on match case,
whole word and regular expressions. The counter beside the box says which
match is selected ("3 of 12"), or how many there are. Enter and Shift+Enter
go to the next and previous match, Alt+Enter (or All) selects every match,
and Esc closes the bar. The chevron on the left shows a Replace row:
Enter there replaces the selected match, Ctrl+Alt+Enter (or Replace all)
all of them. Read-only tabs have no Replace row. Ctrl+G (on macOS too)
asks for a line number (or `line:column`) and goes there.

**Tabs.** Click a file to open it. As in VS Code, files you only browse
(a click in the tree, quick open, search results, definitions, links) share
one preview tab, its name in italics; editing or saving it, or a
double-click on it or on the file in the tree, keeps it open as a normal
tab. A dot on the tab means unsaved changes;
Ctrl+S (Cmd+S on macOS) saves. When Claude, or anything else, changes an
open file, its tab reloads; if the tab has unsaved changes, Nimium asks
before reloading it. A single file dragged from your file manager onto the editor opens
read-only without being copied into the folder; click the lock and allow
Chrome's prompt to edit it, and Ctrl+S saves the original. That tab has no
error checks, definitions or completion.

**Big files.** Text files up to 50 MB open in a normal tab and can be
edited; a 50 MB file opens in about 3 seconds. Once the open tabs add up
to an estimated 100 MB of memory, the status bar shows the figure (amber
from 400 MB). A file that would take it past 500 MB waits behind a banner
that lists the biggest open tabs to close; it opens by itself once there is
room, and nothing is closed for you. Files over 50 MB open in a read-only
viewer that loads only the lines on screen: scroll, Ctrl+End, Ctrl+F to
find (the search runs on the server, and the count fills in as it goes),
Ctrl+G to go to a line. A log that grows while it is open shows its new
lines. Copying from the viewer takes at most what's on screen. Error checks
skip `.nim` files over 5 MB, and the Markdown preview is off over 1 MB.
Files over 50 MB dragged from your file manager onto the editor are
refused; open them from the tree. Details and measurements are in
[docs/memory.md](docs/memory.md).

**Languages.** Besides Nim, the editor colors JavaScript, TypeScript,
Python, JSON, CSS, HTML, Markdown, Shell, YAML, TOML, C, C++, Rust,
WebAssembly text, XML and GDScript (with Python's colors), picked by the
file's extension; the status bar names the language. Other files are plain
text. Only Nim gets checks, go to definition and completion.

**Markdown preview.** On a `.md` tab, Ctrl+Shift+V (Cmd+Shift+V on macOS)
or the eye button on the tab switches between the source and a rendered
preview; each tab remembers which one it shows. The preview opens at the
spot where your cursor was, includes unsaved changes, and follows changes
on disk. Double-click a word in it to jump to that word in the source.
Links to files in the folder open them in the editor (`#L12` at that line,
another `.md` file in its preview), links to folders show them in the file
tree, and web links open in a new browser tab. Images in the folder show
too. Code blocks are colored by the language after the opening fence (the
languages above; others stay plain). Raw HTML shows as on GitHub (`<details>`,
`<div align>`, `<img>`, `<kbd>` and the like; scripts and styles as text),
and so do `:emoji:` shortcodes. Mermaid diagrams (```` ```mermaid ````
blocks) are drawn as images in a dark theme, in a sandbox, so nothing in
a diagram can run; one with a syntax error shows its code and Mermaid's
message. Ctrl+F in the preview opens a find bar for the preview, like the
chat's (it doesn't search inside diagrams). Text copied from the preview
pastes into Google Docs or Gmail as normal formatted text on white, not
in Nimium's dark colors.

**Images.** PNG, JPG, GIF, WebP, AVIF, BMP and ICO files open in a
read-only viewer, fitted to the tab. Ctrl+wheel (Cmd+wheel on macOS) or a
trackpad pinch zooms around the pointer; a plain wheel or a drag moves
around a zoomed image. Click switches between fit and 100%, double-click
goes back to fit. The status bar shows the size and zoom. SVG files open
as text; Ctrl+Shift+V or the eye button shows the image, unsaved changes
included.

**Errors and warnings.** Saving a `.nim` file runs `nim check` on it, and so
does the end of a Claude turn for the `.nim` files Claude changed. Errors are
underlined in red and warnings in yellow, with the message on hover. The
counts at the bottom left open and close the problems list. Opening it puts
the keyboard focus on the first problem: Up and Down move between problems,
and Enter or a click opens the file at the line. Esc (or the × on the list)
closes it and puts the focus back where it was. Nothing runs while you
type.

## Definitions and completion

Both ask `nimsuggest`, and only when you do: nothing runs in the background.
The first question takes a few seconds while nimsuggest reads the project;
later ones take a fraction of a second. nimsuggest stops by itself after 5
minutes without a question.

**Go to definition.** Ctrl+click a name (Cmd+click on macOS), or put the
cursor on it and press Ctrl+I (Cmd+I). A popup shows its declaration, its
doc comment and where it is; click the location to go there. Esc closes the
popup. Ctrl+click no longer adds a cursor: use Alt+click for that.

Definitions in the standard library or a nimble package open in a read-only
tab with a lock. To edit one anyway, click the lock and confirm; saving then
changes that file for every project that uses it.

**Completion.** Press Ctrl+Space (on macOS too) for a list of what fits at
the cursor: after `obj.` its fields and the procs that take it, elsewhere
what's in scope. Each entry shows its kind, name and signature, with the
doc beside the list. Keep typing to filter it; Enter or Tab inserts the
selected entry, Esc closes it. The list never opens by itself.

Unsaved changes count for the file you ask about, but not for other open
files until they're saved.

## Terminal

Real terminals live under the editor, in the same panel as the problems
list: the terminal icon at the bottom left (next to the error counts) or
Ctrl+\` shows them and starts a shell in the workspace folder (`pwsh` if
you have it, else Windows PowerShell; your login shell on macOS; `$SHELL`
on Linux). Click the icon again, or press Ctrl+\` in a terminal, to hide
the panel; the shells keep running. The **+** opens another terminal, the
trash ends the active one and whatever runs in it, and `exit` closes its
tab. Drag tabs to reorder them. Terminals survive a page reload, with
their output; they end when Nimium does.

Ctrl+C copies when text is selected and stops the running program
otherwise; Ctrl+V pastes (on macOS Cmd+C and Cmd+V copy and paste, and
Ctrl+C stops the program, as in Terminal). Other keys go to the shell, except Ctrl+\`,
Ctrl+P, Ctrl+Shift+F, Ctrl+H, Ctrl+Alt+H and Alt+Z. Ctrl+click a file path
or a compiler location (`src/app.nim(12, 5) Error: ...`) to open it in
the editor. To show Claude part of a terminal, select the lines and press
Ctrl+L: Nimium saves the terminal's text to `.nimium/terminals/` and adds a
reference to those lines to the chat. Claude never sees the terminals
otherwise.

## Claude chat

Press **+** for a new chat, type and press Enter to send (Shift+Enter for a
new line). Stop interrupts the current reply. The chat's name is at the top.

Under the message box, right of the context meter: the model and its effort
(`Opus 5.5 · High`), then the permission mode (`Auto`). Click either to
change it, before the first message or in the middle of a chat (it counts
from the next turn). The models are the ones your Claude Code offers,
older versions folded under "Older models"; effort goes from Low to Max
where the model has it. A new chat starts with your Claude Code settings
(model, effort, `defaultMode`), in Auto when they set no mode. The modes:
Ask, Accept edits, Plan, Auto, Don't ask and Bypass (runs everything
without asking, shown in red).

Start a message with `/` for Claude Code's slash commands and skills: a
list opens over the message box and narrows as you type. Arrow keys and
Enter or Tab (or a click) pick one; Esc closes the list. The list is what
your Claude Code offers in this folder, your own skills included.

Ctrl+L (Cmd+L on macOS) in the editor adds what you selected to your
message as `(Reference: src/foo.nim, lines: 12-30)`, at the message's
cursor, so it can go in the middle of a sentence; with nothing selected it
adds the whole file. Claude reads those lines itself: no code is pasted
in. Unsaved changes are saved first, so the lines match the file on disk.
It works in the viewer for files over 50 MB too (a screenful at most).

Type `@` at the start of a word in the message box for the folder's files
and folders: a list opens and narrows as you type (`@editor`,
`@src/web/`), folders first, each row with its folder in grey. Picking one
adds `(Reference: src/foo.nim)` in place of the word (a folder ends in
`/`). Drag a file or folder from Nimium's tree onto the chat to add the
same reference. Drop files
or folders from File Explorer or Finder on the chat to add
`(Reference: <full path>)`; nothing is copied. Nimium finds
the path from what's selected in the file manager (macOS asks once to let
the terminal control Finder). On Linux, or if it can't tell, it asks you to
copy the path in your file manager and paste it.

Claude's replies show as Markdown, formatted as they stream in: headings,
lists, tables, code blocks colored by their language and a copy button (on hover),
and Mermaid diagrams, drawn once the reply is complete. A link to a file in
the folder (`src/foo.nim:12`, `#L12`, or an absolute path inside the
folder) opens it in the editor at that line; a link to a folder shows it
in the file tree; web links open in a new tab. Images from the folder show;
images from the web never load in the chat (a link with their description
shows instead), so a reply can't send anything to another site just by
being shown. Copied replies paste into Google Docs or Gmail as normal
formatted text, like the Markdown preview.

For a quick question that shouldn't grow the chat, ask it aside, like
`/btw` in a terminal: the speech-bubble icon on a reply (on hover, next to
the fork icon), the **Ask aside** button that shows when you select text
in a reply (the text goes in quoted), or `/btw <question>` in the message
box. A panel opens over the editor where Claude answers with the whole
conversation in mind (it reuses the chat's prompt cache, so that's cheap)
but can only read files, and nothing goes into the chat; ask follow-ups
there. Drag its header to move it. **×** or Esc throws it away.
**Keep as fork** turns it into a chat tab of its own, with every tool
again. The icon on its answers (or a selection in them) puts the answer
into the chat's message box, quoted under "(From a side question: …)",
for you to send or edit.

**Read aloud.** The speaker icon on a reply (on hover, next to the fork
icon) reads it aloud with your browser's voices; click it again to stop,
or another reply's to switch. Plain prose is read as written, with paths
said as file names ("greeter.nim, line 7"). A reply with code, tables or
diagrams goes to Claude Haiku first, which rewrites it for listening
(saying what the code does instead of spelling it out); that takes a
second or two. While it reads, a bar above the message box has Stop and
**voice ▾** for the voice and speed, which Nimium remembers per folder.
It starts with your system's voice; voices marked online (Chrome's
Google voices) send the text to their provider. Chrome won't speak until
you've clicked somewhere on the page.

**Tidy.** Dictate into the message box with your system's dictation
(Win+H on Windows, Fn twice on macOS), then click **Tidy** next to Send.
Claude Haiku takes out fillers and false starts, keeps only your
corrections, adds punctuation, and writes code and file names as they
are in your project (`greet everyone` becomes `greetEveryone`). Nothing is
sent: read it over, and Ctrl+Z brings your dictation back. A click on
**Tidying…** or Esc cancels.

Read aloud and Tidy use your Claude Code login, cost a fraction of a cent
per use, and leave nothing in the chat or its history.

Claude asks before using tools, and you answer with Allow / Deny in the
chat. A file named in a tool card opens in the editor when you click it.
Tabs are saved in `<folder>/.nimium/chats.json` and pick up where they left
off after a restart. If the page reloads while Claude is working or waiting
for an approval, the chat and the Allow / Deny card come back. Answered
cards and Nimium's own notes (Claude exiting, a failed turn) are kept in
`<folder>/.nimium/chats/<chat id>.json`, so they show again after a reload,
a restart or reopening the chat from history.

Files Claude changes with its Edit and Write tools stay marked until you
review them. The bar above the message box says how many ("3 files
changed"); open it for the list, each file with its `+N −M` lines, and
click one to open it at its first change. In the file tree and on the tabs
a file Claude created is green and one it changed amber, and a folder
holding one gets a faint dot. In the file, added lines are green and the
deleted ones show in red above them (select them to copy them). Each change
has **Keep** and **Undo**; the bar at the bottom of the editor steps
through the changes (Alt+F5 / Shift+Alt+F5) and the files, with Keep and
Undo for the file and for all of them (only Undo all asks first). The edits
are on disk from the start: Keep only clears the marks, and Undo writes the
old text back (a file Claude created goes to the Recycle Bin or Trash, not
on Linux yet). In a tab with unsaved changes, Undo changes only the tab.
Your own typing in a marked file shows as changes too. The review is kept
in `<folder>/.nimium/review/` across reloads and restarts. Changes made
through Bash (`sed`, scripts) and files outside the folder or over 50 MB
aren't marked.

The meter left of **Send** shows how full the chat's context window is
(`32k / 1M · 3%`, amber as it nears the point where Claude Code compacts
the chat). Click it for details: the context by category, as `/context`
shows it (system prompt, tools, MCP, skills, messages; the lists fold
open, messages down to each tool's calls and results),
what the conversation's tokens cost at API prices (a subscription isn't
billed by the token, but it's there for comparing), and your plan's usage
limits with their reset times, as `/usage` shows them. Nothing is sent to
the model for this, so it costs no tokens. Esc or a click outside closes it.

The clock button next to **+** lists earlier chats for the folder,
including ones started outside Nimium (terminal, VS Code, desktop app), read
from Claude Code's transcripts in `~/.claude/projects/`. Opening one shows
its earlier messages, and sending a message continues it. The eye on a row
hides a chat from the list (it moves into **Hidden chats** at the bottom,
where the crossed-out eye brings it back; only Nimium knows it's hidden).
The bin, after asking, deletes a chat for Claude Code everywhere: its
transcript goes to the Recycle Bin or Trash, and
`claude --resume` no longer has it.

A long chat opens on its last 3 MB of transcript. **Load earlier** at the
top brings the next 3 MB, and **Load all** the rest (it asks first above
50 MB). Find in the chat searches only the messages that are loaded. Only
the chat you're looking at keeps its messages on the page: the others keep
working in the background and are drawn again when you switch to them.

Ctrl+F (Cmd+F on macOS) while you're in a chat (after a click on its tab,
its messages or its message box) opens a find bar at the top of that chat.
It searches only that chat's messages and highlights the matches as you
type, also while a reply comes in; Aa and ab turn on match case and whole
word. The counter says which match you're on ("3 of 12"); Enter and
Shift+Enter (or the arrows) go to the next and previous match, and Esc
closes it. Anywhere else Ctrl+F stays the editor's find bar or Chrome's.

When the page loads, Nimium checks that Claude Code is installed and signed
in (`claude --version`, `claude auth status`: no tokens, about 0.3 s, the
page doesn't wait for it). If not, a banner above the chat says what's
wrong: an install guide link, or `claude auth login` to run in a terminal,
and **Check again**. A chat that fails for either reason shows it too.

Each chat tab runs one `claude -p` process in stream-json mode, managed by
`src/nimium/claude.nim`; the wire format is documented in
`spikes/claude-headless/FINDINGS.md`. It gets the same environment as
Nimium, so it behaves like `claude` typed in that terminal. Only when a
Claude app started Nimium (a Claude Code shell, the desktop app's preview)
are the `CLAUDE*` / `ANTHROPIC*` variables left out.

## Keyboard shortcuts

On macOS, use Cmd where this says Ctrl, except Ctrl+Space, Ctrl+G, Ctrl+H,
Ctrl+Alt+H and Ctrl+\`, and Option where it says Alt.

| Keys | Where | Does |
|---|---|---|
| Ctrl+H | anywhere | Fold or open the file tree |
| Ctrl+Alt+H | anywhere | Fold or open the chat |
| Alt+Z | anywhere | Word wrap on or off, for every open file |
| Ctrl+P | anywhere | Quick open: find a file by name |
| Up / Down, Enter | quick open | Pick a file / open it in the editor |
| Esc | quick open | Close it, focus back where it was |
| Ctrl+Shift+F | anywhere | Find in files: search the workspace's files |
| Enter | find in files box | Search |
| Click / Space, Enter | match in find in files | Open it, focus stays / open it and focus the editor |
| Up / Down, Left / Right | find in files results | Move between rows / collapse, expand a file |
| Esc | find in files | Focus back where it was |
| Ctrl+S | editor | Save |
| Ctrl+L | editor, big-file viewer | Add the selection (or the whole file) to the chat as a reference |
| Ctrl+A | editor (text, tab bar) | Select the whole file, not the page (not in files over 50 MB) |
| Ctrl+F | editor, big-file viewer | Find in the file (bar at the top of the editor) |
| Ctrl+G, Ctrl+Alt+G | editor, big-file viewer | Go to line |
| Enter / Shift+Enter, F3 / Shift+F3 | find bar | Next / previous match |
| Alt+Enter | find bar | Select every match |
| Enter / Ctrl+Alt+Enter | find bar's Replace box | Replace this match / all of them |
| Esc | find bar | Close it, focus back in the editor |
| Ctrl+Shift+V | Markdown tab | Switch between source and preview |
| Ctrl+F | Markdown preview | Find in the preview (bar at the top) |
| Ctrl+A | Markdown preview | Select the rendered document |
| Ctrl+Shift+V | SVG tab | Switch between source and image |
| Ctrl+wheel, Ctrl+= / Ctrl+- / Ctrl+0 | image | Zoom in or out around the pointer / zoom in / zoom out / fit |
| Double-click | Markdown preview | Go to that word in the source |
| Ctrl+click, Ctrl+I | editor | Go to definition (popup) |
| Alt+click | editor | Add a cursor |
| Alt+F5 / Shift+Alt+F5 | editor, file with Claude's changes | Next / previous change |
| Ctrl+Space | editor | Completion list |
| Enter / Tab | completion list | Insert the selected entry |
| Esc | definition popup, completion list | Close it |
| Up / Down, Enter | problems list | Move between problems / open one |
| Esc | problems list | Close it, focus back where it was |
| Ctrl+\` | anywhere | Show the terminal and focus it (starts one if none); in a terminal, hide the panel |
| Ctrl+C / Ctrl+V | terminal | Copy the selection, or stop the running program / paste |
| Ctrl+L | terminal, with text selected | Add the selected lines to the chat as a reference |
| Ctrl+click | path or compiler location in a terminal | Open it in the editor |
| Enter (Cmd+Down on macOS), double-click | file in the file tree | Open it and focus the editor |
| F2 (Enter on macOS) | clicked or focused row in the file tree | Rename |
| Del (Cmd+Backspace on macOS) | clicked or focused row in the file tree | Delete to the Recycle Bin / Trash |
| Shift+F10, Menu key | clicked or focused row in the file tree | Open the right-click menu |
| Ctrl+Z | file tree | Undo the last move or rename |
| Enter / Shift+Enter | chat | Send / new line |
| Esc | chat's message box or Tidy button, while tidying | Cancel Tidy |
| Ctrl+Z | chat's message box, after Tidy | Bring the dictation back |
| Ctrl+A | chat (its tab or messages) | Select that chat's messages |
| Ctrl+F | chat (its tab, messages or message box) | Find in that chat (bar at the top of the chat) |
| Enter / Shift+Enter, Up / Down, F3 / Shift+F3 | chat's find bar | Next / previous match |
| Esc | chat's find bar | Close it, focus back where it was |

## Tests

```
nimble test         # offline: every tests/t*.nim but tclaude
nimble testclaude   # tclaude: real Claude sessions on Haiku, with your own login
```

One file at a time: `nim r tests/tfiles.nim`. `tsuggest` and `ttoolchain`
run the real `nimsuggest` that comes with the `nim` on `PATH`. `tclaude`
removes its temporary folder and its transcripts when it's done.

## Developing

See [CLAUDE.md](CLAUDE.md) for the layout, conventions and build notes for
Windows, macOS and Linux.

## Making it your own

Nimium has no plugin system yet. If you want something it doesn't do (Vim
key bindings, another theme, support for your language), fork it and point
an agent at it. The codebase is small and there's no frontend build step,
so an agent given the repo can find its way around and make most changes
you'd want in a single chat.

Much further out, and not on the roadmap yet:

- **Extensions.** Hooks into most of the editor, so you can shape the IDE
  to how you work (Vim bindings, for example) without forking it.
- **More languages.** Beyond colors: checks, go to definition and
  completion for languages other than Nim.
- **Local speech.** Talking to Claude and hearing its replies the same way
  on every OS, through speech models running on your own machine (Whisper
  and Piper, or similar).

## License

MIT. See [LICENSE](LICENSE).
