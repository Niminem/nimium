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

- **Reviewing Claude's edits** (decided 2026-12-03, modeled on Cursor;
  built 2026-12-03: review.nim, review.js, editor.js "reviewing Claude's
  edits", app.js). After a chat edits a file, the file shows its changes
  inline in the editor: added lines green, deleted lines red, each change
  with Keep and Undo. Keep file / Undo file, and Keep all / Undo all for
  every file, so no file-by-file review is needed: in **a floating bar at
  the bottom of the editor** and in **a bar above the chat's message
  box** ("4 files changed · Undo all · Keep all").
  - **The editor's bar** shows only while the active file has changes to
    review, and stays in view while the file scrolls (at the bottom, so
    the find bar keeps the top): `‹ 2 of 5 ›` (previous / next change in
    the file), Undo file, Keep file, `‹ file 1 of 4 ›` (previous / next
    changed file), then, set apart at the right, Undo all and Keep all
    (the user asked for them there too, 2026-12-03). **Alt+F5 /
    Shift+Alt+F5** go to the next / previous change, as in VS Code
    (Chrome leaves them free); no keys for Keep or Undo for now.
  - **Undo all asks first** ("Undo Claude's changes in 4 files?"): it
    writes many files at once, the user's own typing in them included.
    Keep all, Keep file and Undo file don't ask.
  - **The chat's bar** opens into the list of changed files, each with
    its counts (`+12 −3`); a click opens the file at its first change.
  - **Changed files are marked by color, not a dot** (the gold dot on a
    tab means unsaved): the name in the tree and on the tab green for a
    file Claude created, amber for one it changed. A folder holding
    changed files gets a small faint dot, so changes in folded folders
    can be found (as VS Code does for git).
  - **The edits are already on disk**: Claude Code writes them itself, so
    `nim check`, builds and Claude's next steps see them at once. Keep
    only clears the marks; Undo writes the old text back. A file Claude
    created shows all green, and Undo sends it to the Recycle Bin / Trash.
  - **One baseline per file**: the file as it was before Claude's first
    edit not yet reviewed. Later edits pile up on it, and the diff is
    always the baseline against the file on disk now, never Claude's
    edits one by one. Keeping a change moves it into the baseline;
    undoing it puts the baseline's text back in that place. **The user's
    own typing shows as changes too** (the user's choice for a start; only
    Claude's edits counting can come later).
  - **One review per workspace**, not per chat (the user rarely has two
    chats editing one file at once): the bar lists every changed file,
    whichever chat changed it.
  - **Inline only** for now, no side-by-side view: CodeMirror's
    `@codemirror/merge` (its unified view, chunks with accept / reject
    built in), to be added to the bundle.
  - **Mod+L on green lines works as it does now**: a reference to the
    lines in the file, to ask Claude why it made a change (it still has
    the edit in its conversation). No Mod+L on red lines.
  - **Deleted text can be copied** (Cursor couldn't), to paste into the
    chat ("this is what it used to say"): **no Copy button** (the user's
    choice, 2026-12-03, after trying it in Chrome): the browser's own
    selection and Mod+C copy the red lines like any text. (A Copy button
    was planned and built first, from a check in the Claude desktop
    browser pane where selecting them seemed not to work.)
  - **Claude is not told about an undo** (the user's choice: they tell it
    themselves when it matters).
  - **Changes made through Bash are not tracked** (sed, scripts,
    formatters, deleted files); accepted. (`nim check` does see them
    since 2026-12-04, by file times: review would need the text from
    before.)
  - Survives reloads and restarts (kept in `.nimium/review/`) until kept
    or undone, and edits made while no page is connected are reviewed too
    (the server notes them as the chat's events pass).
  - **Where the baseline comes from** (checked 2026-12-03): both Edit's
    and Write's results carry `originalFile`, the whole file before the
    tool (`null` for a file Write created), so no hook is needed
    (FINDINGS.md). It comes with LF line ends and a BOM as `\ufeff`, so
    **Undo keeps the file's current line ends and BOM**; Edit keeps a
    file's CRLF, but a Write over a CRLF file leaves it LF, and so does
    its Undo.
  - **Only workspace files** (the user's choice, 2026-12-03): files outside
    the workspace that a chat edits aren't reviewed.
  - **A tab with unsaved changes** (2026-12-03): a per-change or per-file
    Undo there only undoes it in the tab and leaves it unsaved (gold dot),
    so none of the user's own typing is written without Mod+S; in a clean
    tab, Undo saves at once. Undo all still writes everything after its
    confirm and reloads the tabs. When Claude edits a file whose tab has
    unsaved changes, the user is asked at the turn's end, as before.
  - **Mod+Z after a per-change Undo** acts like any edit (2026-12-03):
    Claude's text comes back in the tab, marked again, unsaved until
    Mod+S. A Keep isn't in the undo history. A file back at its baseline
    leaves the review by itself, so after an Undo that saved the file's
    last change, Mod+Z brings the text back unmarked.
  - **Up to 50 MB** (2026-12-03): files the editor opens as text are
    reviewed; an open reviewed tab counts its baseline in the memory
    budget (docs/memory.md). Files over 50 MB aren't reviewed.
  - **Changes from anywhere** (2026-12-03): reviewed files join the 2 s
    disk check even when they aren't open, so the counts and colors
    follow edits made outside Nimium. A file that comes back to its
    baseline drops out of the review by itself, and so does a reviewed
    file deleted on disk. A move or rename in the tree takes its review
    along.
  - **In a file Claude created** (all green, one change) the change's Keep
    and Undo act on the whole file. A per-change Keep in it can only
    happen once the user has edited it (a partial keep): it is a changed
    file from then on, and its Undo writes the kept part back instead of
    trashing it.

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
  needs one, like Mermaid; the core bundle stays (415 KB, 436 KB since
  `@codemirror/merge` joined it for reviewing Claude's edits, +14 KB for the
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

- **Quick open and find in files leave out what git ignores** (decided
  2026-12-04): every `.gitignore` in the workspace, the repository's
  `info/exclude`, and the `.gitignore` files above a workspace that is a
  folder inside a repository; not the user's global excludes file.
  Nimium reads them itself (`gitignore.nim`), no git needed. **No
  toggle** to search ignored files: open them from the tree, or ask an
  agent. The same list feeds the chat's `@` mentions, bare file names in
  replies and Tidy's names, so they leave them out too. The tree still
  shows every file.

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

- **Deleting on Linux goes to the freedesktop trash** (decided
  2026-12-09, the Linux pass; the user's choice when planning it). The
  tree's delete, deleting a chat and undoing a file Claude created move
  the item to the trash GNOME's Files and KDE's Dolphin show and restore
  from: the freedesktop.org Trash spec, written in Nim in `files.nim`
  (not by running `gio trash`, which not every desktop has). Files on
  another mount (a USB drive, a tmpfs `/tmp`) go to that mount's own
  trash at its top folder, as the spec says. When no trash can take a
  file (no usable trash on its mount, a read-only folder), the delete
  fails with a message, as on Windows and macOS: **never a fallback to
  deleting for good**. Links go to the trash as links (restorable; their
  targets untouched).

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
