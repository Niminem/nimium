# How the page's modules talk to each other

The page has no build step and no framework: classic scripts and ES
modules in `src/web/`, loosely coupled through a few globals
(`window.nimiumEditor`, `nimiumChat`, `nimiumLayout`) and `nimium:*` DOM
events. Read this before you add a call or an event between modules,
and keep it up to date when you do.

- The chat (`app.js`) and the editor (`editor.js`) are loosely coupled:
  `window.nimiumEditor.openFile(rel, {focus, preview})` and `refreshTree()`
  (`openFile`, `reveal` and `openExternal` open in the preview tab unless
  passed `preview: false`), plus DOM events
  `nimium:file-changed` {path} and `nimium:turn-ended`; also
  `nimium:nim-files-changed` {changed, deleted} (workspace-relative
  `.nim` paths the server saw change during the turn, Bash included),
  just before `nimium:turn-ended`, which only problems.js listens to. The other way
  round, Mod+L in the editor calls `nimiumChat.addReferences([{path,
  lines}])`, which also opens a folded chat (`nimiumLayout.showPanel`).
  A tree row dragged onto the chat is no call: editor.js puts the row's
  path (a folder's ending in `/`) in the drag's DataTransfer as
  `application/x-nimium-path` (its `DRAG_TYPE`, app.js's `TREE_TYPE`), and
  app.js reads it on the drop and calls its own `insertReferences`.
  Links in Claude's
  replies use `nimiumEditor.reveal` / `openFile`, `showFolder(rel)` (a
  folder, in the tree) and `notice`; app.js is a classic script and
  imports `markdown.js` and `diagrams.js` itself (`import()`), never
  editor.js or mdpreview.js. `problems.js` listens
  to those and to the editor's `nimium:file-saved` {path},
  `nimium:path-moved` {from, to, isDir} and `nimium:path-deleted` {path}, and uses
  `nimiumEditor.setProblems`, `reveal`, `toRel` and `nimiumLayout.showBottom("problems")`
  / `hideBottom()`.
  The bottom panel (layout.js) shows Problems or the terminals:
  `nimiumLayout.showBottom(view)` ("problems" | "terminal"),
  `hideBottom()` and `bottomView()` (the view showing, null while
  hidden), and `nimium:bottom-changed` {open, view} after each change.
  `terminal.js` stands alone like `problems.js`: it uses those, plus
  `nimiumEditor.reveal`, `openFile`, `showFolder`, `toRel` and `notice`
  for links and errors, and for Mod+L `nimiumChat.addReferences([{path,
  lines}])` with the snapshot's path, as the editor's Mod+L does. It
  imports `tabdrag.js`, and xterm.js with `import()`. editor.js leaves its
  window-level Mod+A and Mod+Shift+V alone while the focus is inside
  `#terminals`, so they reach the shell.
  `layout.js` folds the side panels: it uses `nimiumEditor.focus()` (focus
  out of a panel that folds), `nimiumEditor.setWrap(on)` (word wrap), and
  marks the chat's handle on `nimium:approval-waiting` (app.js); `search.js` opens a folded tree with
  `nimiumLayout.showPanel("files")`.
  `definition.js` is imported by `editor.js`, which hands it the active
  doc and a way to open a location (`reveal`, `openExternal`).
  `completion.js` is imported by `editor.js` too and shares the definition
  popup for its notes (`showNote`). So is `quickopen.js`: `setupQuickOpen`
  gets the host element, `open(path)` (`openFile`) and the open tabs' paths.
  `slashlist.js` is imported by `app.js` (`import()`, like `tabdrag.js`):
  `attachSlashList(textarea, composer, getCommands)` per chat
  (`getCommands()`: `{name, argumentHint, description, aliases}` each,
  null while loading), whose
  `keydown(e)` app.js calls first from the message box's keydown (true:
  the key was used) and `update()` after each input; it knows nothing of
  the chat. `mentionlist.js` (the `@` list) is attached the same way,
  `attachMentionList(textarea, composer, {listFiles, openPaths, format})`,
  with `neel.listFiles`, `nimiumEditor.openPaths()` (the open tabs'
  workspace paths) and app.js's reference form.
  `aside.js` (side questions) is imported by `app.js` too:
  `setupAsides({panel, logOf, ask, insert, close})` gets the `#aside`
  panel (inside `#docs`, over the editor) and app.js's callbacks: which
  chat or aside a selected node belongs to, open the chat's aside with a
  quote, insert a part of an aside's reply into the chat's box, close the
  active chat's aside. It returns `show(pane | null)`, which app.js calls
  when the active chat or its aside changes. The asides themselves are
  app.js's `Chat`s; their panes sit in the panel, and editor.js knows
  nothing of them.
  `chatfind.js` (find in the chat) uses `nimiumChat.active()` (the active
  chat's tab, pane and log) and `nimium:chat-activated` (app.js), and
  nothing from the renderers. Its bar is `textfind.js`'s `TextFinder`,
  which `mdpreview.js` uses too, with its own highlight names.
  `mdpreview.js` is imported by `editor.js`, which owns the tabs and the
  source/preview switch and hands it the pane, `open` (a linked file),
  `showFolder` (a linked folder, in the tree) and `onDoubleClick`; it
  renders with `markdown.js`, which knows nothing of the editor, and
  hands the marked Mermaid blocks to a `DiagramSet` (`diagrams.js`, which
  knows nothing of either) with `around(oldEl, swap)` to keep its scroll
  place when a drawing arrives.
  `imageview.js` is imported by `editor.js` the same way: it gets the pane
  and `onChange` (the status bar), editor.js hands it a source per tab and
  keeps each tab's zoom (`state`).
  `search.js` (find in files) stands alone, like `problems.js`: it uses
  `nimiumEditor.reveal(path, line, col, {toCol, focus, preview})` and
  `nimiumEditor.selectedText()`; app.js's Edit cards pass `toLine` (a
  range of lines) or `find` (the first match of a text) to `reveal` and
  `openExternal`. The power button
  (`power.js`) uses `nimiumChat.busyCount()` (chats mid-turn or with
  something running in the background), `nimiumEditor.unsavedPaths()`
  and `nimium:stopped`.
- Reviewing Claude's edits (decided 2026-12-03; docs/editor.md).
  `review.js` owns the list of files under review and is imported by
  `editor.js` (`import "./review.js"`), which makes sure it is loaded;
  it sets `window.nimiumReview`: `files()`, `get(path)`, `paths()`,
  `mtimeOf(path)`, `refresh()`, `baseline(path)`, `keep(path)`,
  `undo(path)`, `keepAll()`, `undoAll()` (asks first) and
  `setBaseline(path, text)`. It listens to `nimium:file-changed`,
  `nimium:turn-ended`, `nimium:file-saved`, `nimium:path-deleted`,
  `nimium:path-moved` (moving the baselines first) and the window's
  focus, and announces every change of the list as
  `nimium:review-changed` {files, reverted}, `reverted` being the paths
  an Undo wrote back on disk. editor.js draws the merge view, the names'
  colors and its bar from it, and its 2 s disk check calls
  `nimiumReview.refresh()` when a reviewed file's time changed. app.js
  draws the bar above each chat's message box from it and opens a file
  at its first change with `nimiumEditor.openChange(path)`; it never
  imports review.js or editor.js.
- The task list (decided 2026-12-03; docs/chat.md "Task list").
  `tasklist.js` is imported by `app.js` (`import()`), which waits for it
  before making any chat, since every chat builds its list from its
  events; without it the task calls show as ordinary cards. It knows
  nothing of the chat: `new TaskList()` per chat (`feed(ev)`, true when
  the list changed; `close()`, a finished list's subjects or null;
  `reset()`; `forked()`, where a fork was made), `attachTaskPanel(el)`
  per pane (returns `draw(list)`), `doneLine(subjects)` and
  `isTaskCall(block)` (no card for it). app.js feeds it every event,
  decides when a turn ended and where the chat was forked, and seeds the
  list with the server's `taskEvents` from `neel.chatTranscript` (its
  `cut` argument: the fork point, marked there as a `task-cut` event).
- Read aloud and Tidy (decided 2026-12-03; docs/chat.md "Voice").
  `speech.js` and `tidy.js` are imported by `app.js` (`import()`, like
  `slashlist.js`) and know nothing of the chat or the editor. app.js owns
  the one `haikuText` push (`neel.expose`), sent by the server's
  nimium/haiku.nim for `neel.haikuSpeak` and `neel.tidyText` calls, and
  hands both modules `haikuCall(start, onText)`: it picks the call's id,
  routes the pushes with that id to `onText`, and returns `{id, done,
  cancel}` (`done` rejects with the server's `kind`: "missing",
  "signedOut", "timeout", "cancelled"; the first two show the Claude
  banner). `setupSpeech({haikuCall, notice})` returns `toggle(node,
  ownerId)` (the speaker icon's click: the reply's `.msg` node, the chat's
  or aside's id), `decorate(node)` (app.js drew a reply's icon, maybe
  again), `stopFor(ownerId)` (the chat or aside closed) and
  `attachBar(el)` (each pane's `.voice-bar`). `attachTidy(textarea,
  actions, {haikuCall, codeTexts, openPaths, notice, onReplaced})` puts
  the button before Send and returns `keydown(e)` (called first from the
  box's keydown), `update()` (after each input) and `busy()` (no send
  while it runs); `openPaths` is `nimiumEditor.openPaths()`. A page load
  calls `neel.haikuCancel("")`.
