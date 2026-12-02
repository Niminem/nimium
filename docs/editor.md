# Editor, tree and panels: decisions

What the user decided for the editor and its tabs, the file tree, the side
panels, the image viewer, languages, find in files and files from the OS,
with dates and reasons.
Read this before you change or plan anything here, so a choice the user
already made isn't undone or proposed again. How the code does it is in
each module's header comment. The rules for every session in CLAUDE.md's
Product decisions (nothing in the background, changes on disk, `nim
check`, shortcuts) apply here too.

Add new decisions here, dated. Anything that rules something out also gets
a line in CLAUDE.md's "Ruled out or left for later".

## Decisions

- **Preview tab** (decided 2026-11-30, as in VS Code / Cursor): browsing
  files fills one preview tab (name in italics) instead of piling up tabs.
  Opens as preview: a single click in the tree, quick open, find in files,
  problems rows, go-to-definition (outside-the-workspace tabs too), file
  links in the chat's tool cards, links in the Markdown preview, images
  like any file. Opening another file as a preview replaces the one there,
  in the same place in the tab bar, dropping its tab state. **Pinned (a
  normal tab) by:** any edit (typing, paste, undo/redo that changes the
  text, a replace from the find bar; a reload from disk doesn't count),
  Mod+S, a double-click on its file in the tree (or Enter / Cmd+Down there,
  the keyboard's double-click; both still focus the editor), a
  double-click on the tab, and a new file made in the tree. **Not pinned
  by:** scrolling, **a click or the cursor in the text** (the user's
  choice), focus, Mod+F, the Markdown / SVG source-preview switch. An
  already open file just shows its tab (normal or preview). A file dropped
  from the OS opens in a normal tab. No setting to turn it off. Open tabs
  aren't saved across reloads, so neither is the flag. External tabs lost
  their italics (the lock marks them); italics now mean the preview tab.

- **Moving tabs** (decided 2026-12-02): editor tabs are dragged along their
  bar. **The preview tab always stays last**: new tabs open just before it,
  and a tab dropped past it lands just before it. **Dragging the preview
  tab pins it where it's dropped** (the user's choice over not letting it
  move). A thin gold line shows where the tab will land; Escape cancels; a
  plain click still just switches tabs (the drag starts after a few
  pixels); the dropped tab becomes active; the bar scrolls near its ends.
  Tabs move only within their own bar, never between the editor and the
  chat. Pointer events, not HTML drag and drop, so the tree and the chat's
  drop targets don't react. No keyboard shortcut for now: VS Code's
  Ctrl+Shift+PageUp/PageDown moves Chrome's own tabs. Open tabs aren't
  kept across reloads, so neither is their order.

- **The tree follows the active tab** (decided 2026-11-30, VS Code's auto
  reveal): whenever a tab becomes active, however it got there, its file
  becomes the tree's selection (the gold bar, which New File / New Folder
  use), the folders above it open, and its row scrolls into view if it is
  off screen (`followInTree` in editor.js). It never takes the focus or
  shows a folded tree, and a folder collapsed afterwards stays collapsed
  until another activation. Files outside the workspace leave the tree alone.

- **Select all** (decided 2026-11-30): Mod+A never selects the whole page.
  In the editor area (the text, the tab bar, the preview; editor.js) it
  selects the active file: its text in a source tab, the rendered document
  in a Markdown preview, nothing in image tabs and SVG previews, and
  nothing in the viewer for files over 50 MB, with a notice (it only holds
  the lines on screen). In a chat (its tab, its messages; app.js) it
  selects that chat's messages. Inputs keep their own.

- **Folding the side panels** (decided 2026-11-28): the file tree and the
  chat fold away for the editor. A gold tab on each one's editor side
  (staying at the window edge while folded), literal Ctrl+H (tree) and
  Ctrl+Alt+H (chat) on every platform, never Mod: Cmd+H is macOS's Hide.
  Ctrl+H is taken from Chrome's History page (Windows) and CodeMirror's
  delete-backward (macOS), caught first on `window`; if that causes
  trouble, the fallback is Ctrl+B / Ctrl+Alt+B. Dragging a splitter 40 px
  past the panel's minimum folds it, dragging a folded one out opens it at
  its minimum. A panel opens at the width it had; folded state and widths
  live in `layout.json`.

- **Word wrap** (decided 2026-11-28): one switch for every tab, off by
  default, kept in `layout.json`: Alt+Z anywhere (as in VS Code; Option+Z
  on macOS, caught on `window` like Ctrl+H) or Wrap in the status bar.
  layout.js owns the setting and calls `nimiumEditor.setWrap`, which
  reconfigures each doc's `wrapping` compartment. Wrapped rows start at the
  line's own indentation (a line decoration per indented line; lines that
  indent with tabs are left alone).

- **Image viewer** (decided 2026-11-30, modeled on VS Code): png, jpg,
  gif, webp, avif, bmp and ico open in a read-only image tab (no text, no
  dirty state), from `GET /workspace/<path>`, or from the File when
  dropped from the OS onto the editor. Centered on a checkerboard, fitted
  to the pane (never upscaled), pixelated above 100%. **Zoom is
  Ctrl+wheel (Cmd+wheel on macOS) only**, around the pointer, fit to
  3200%; a trackpad pinch arrives as ctrl+wheel and works too. **A plain
  wheel never zooms** (the user's choice, so Mac and Linux trackpads
  scroll as usual): it pans, as does a drag. A click toggles fit and
  100%; the second click of a double-click always fits (no click waits
  for a second one). Mod+0 / Mod+= / Mod+- in the viewer. The status bar
  shows `1920×1080 · 240 KB · 150%`. Images follow the disk like text tabs
  (zoom kept at the same size). **SVG opens as text** (it's source), with
  the Markdown preview's toggle (eye button, Mod+Shift+V) to the same
  viewer, rendering the tab's text, unsaved edits included, as an `<img>`
  blob, so no script in it runs. Other binary files (PDF, audio, video)
  and non-UTF-8 text stay refused for now.

- **More languages: colors only** (decided 2026-11-30). Editor tabs, and
  code blocks in the Markdown preview and in chat replies, color JavaScript, TypeScript (JSX,
  TSX), Python, JSON, CSS, HTML, Markdown, Shell, YAML, TOML, C, C++,
  Rust, WebAssembly text (`.wat` / `.wast`), XML (and SVG) and GDScript
  (`.gd`, ```` ```gdscript ```` / ```` ```gd ````), which uses the plain
  Python colors as they are: no mode or keywords of its own. The official
  `@codemirror/lang-*` packages where they exist, `@codemirror/legacy-modes`
  for Shell, TOML and WebAssembly text. They live in their own vendor file
  (`codemirror-langs.js`, 477 KB) loaded the first time a tab or code block
  needs one, like Mermaid; the core bundle stays (415 KB, +14 KB for the
  names the two share). Anything else is plain text, in the editor, the
  preview and the chat (no more Nim colors for other or unnamed fences).
  The same colors everywhere (`languages.js`'s `syn-*` classes, Nim's palette).
  Only highlighting, indentation and folding come along: no completion,
  checks or keymaps from the language packages; nimsuggest and `nim check`
  stay Nim only. The table of extensions and fence names is `LANGS` in
  `languages.js`; adding a language is in `tools/codemirror/README.md`.

- **Find in files** (decided 2026-11-27): Enter only, never while typing.
  Plain text, case insensitive unless Match case (Aa) is on; Whole word
  (ab). Capped at 2,000 matches. **No regex, not planned**: complex
  lookups go to an agent. (`std/re` would need a PCRE DLL that most
  machines lack; if it ever comes back, use the pure-Nim nim-regex
  package, not `std/pegs`, whose syntax isn't regex.)

- **Files from the OS** (decided 2026-11-27). Chrome gives a dropped
  file's contents, never its path. On the tree: always a copy, sent in
  8 MiB chunks to `PUT /upload/<id>` (Neel reads whole bodies; no size
  cap), renamed into place at the end; dropped folders merge; a clash waits
  in a box that stays up (Replace for files only, Skip, Keep both as
  `foo (2).nim`, "Do this for the rest"); copies are not in tree undo. On
  the editor: one file opens read-only through a File System Access handle,
  the lock asks Chrome for write access, saves go to the original; nothing
  is copied. On the chat: "(Reference: <path>)" inline (files and folders; see chat.md), the path found in the
  file manager's selection; nothing is copied. A row dragged from the tree
  onto the chat adds the same reference, workspace-relative (decided
  2026-12-02; see chat.md); moves inside the tree work as before. Dragging out of the browser
  was ruled out (Chrome-only `DownloadURL`, single files); Reveal in File
  Explorer / Finder / Open Containing Folder replaces it.

- **Copy, paste and Duplicate in the tree** (decided 2026-12-02). Mod+C /
  Mod+V on rows and in the menu, Duplicate in the menu, as in VS Code: a
  paste lands in the focused folder or the focused file's folder; a folder
  pasted on its own row lands beside it. A copy keeps both (`foo (2).nim`,
  `src (2)`, the name copies from the OS already use) in the folder it
  came from, and asks with the copy box (Replace / Skip / Keep both) where
  the name is taken elsewhere. A folder is copied with everything in it,
  on the server, however long it takes, with a "Copying…" box (no progress,
  no cancel). After Duplicate the new row opens for its name. **Mod+Z
  removes a copy** (to the Recycle Bin / Trash), like it moves a move back;
  a Replace and a paste from the OS aren't undone. **No Cut**: the user
  sees no point in it (drag and drop moves). **Files and folders copied
  in Explorer / Finder paste too** (Mod+V on a row; the user wanted it):
  Chrome hands a paste the files' contents, never their paths, so it is a
  copy from the OS like a drop. Mod+C also puts the row's relative path
  on the clipboard, so whichever was copied last is pasted. The menu's
  Paste can't read the clipboard without a permission prompt, so it
  pastes the tree's copy and names it. **Copy Path / Copy Relative Path**
  in the menu (absolute with the OS's separators; relative with `/`, as
  in the chat's references), keys as in VS Code.

- **Collapse All in the tree** (decided 2026-12-02): for a big repo with
  many folders opened along the way. In every menu of the tree (on a file,
  on a folder, below the rows), and Ctrl+Shift+click anywhere in the tree
  (Cmd+Shift+click on macOS, where Ctrl+click is a right click), which
  neither opens nor toggles the row under it. It closes every level, not
  only the top folders: opening a folder afterwards opens only that one.
  No header button (the user chose the menu and the click). A plain click
  that closes one folder still keeps what was open inside it.

- **Open with Default App** (decided 2026-11-30): for files the editor
  can't show (PDF, audio, video, Office, archives), the tree's menu (files
  only; a folder is Reveal's job) and the "Can't open" banner (binary or
  too large workspace files) hand the file to the OS, as a double-click
  would, the same on Windows, macOS and Linux. No Windows-only Open With…
  picker; Windows shows its own picker for a type with no app. Programs
  and scripts (`runsWhenOpened` in `shell.nim`: a fixed extension list,
  `PATHEXT`, execute bits) open only after a confirm. Previews of PDF,
  audio and video in the editor may come later; serving them would need
  byte ranges on the HTTP route.
