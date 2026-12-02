# Code intelligence: decisions

What the user decided for `nim check`, nimsuggest, definitions and
completion, with dates and reasons.
Read this before you change or plan anything here, so a choice the user
already made isn't undone or proposed again. How the code does it is in
each module's header comment. The rules for every session in CLAUDE.md's
Product decisions (nothing in the background, changes on disk, `nim
check`, shortcuts) apply here too.

Add new decisions here, dated. Anything that rules something out also gets
a line in CLAUDE.md's "Ruled out or left for later".

## Decisions

- **Problems survive a page reload, not a restart** (decided 2026-12-02).
  The server keeps the page's list in memory, so a reload or a second tab
  shows the same errors and marks at once. Not saved to disk: files can
  change while Nimium is stopped, and checking the files again on start
  would run something by itself.

- **nimsuggest only on demand** (decided 2026-11-26; the user finds a
  resident nimsuggest heavy, as in VS Code). Only for explicit questions:
  Cmd/Ctrl+click or Mod+I (definition popup) and Ctrl+Space. At most one
  process, started on the first question (measured 2026-11-26, macOS Intel,
  Nim 2.2.12: 1.8 s and 65 MB for a small file, 3.2-4.5 s and 180 MB for
  Nimium itself, then about 0.25 s per question, about +1 MB per question
  while editing). Project = the file asked about, kept for files in its
  folder or below and outside the workspace. Unsaved text goes as a dirty
  file in the temp folder, only when the tab is unsaved. Stopped after 5 min
  without a question, past 500 MB after an answer, on no answer in 30 s (first
  question) / 10 s, and always on shutdown. No language server.

- **Completion** (decided 2026-11-26): Ctrl+Space only, one `sug` question
  at the cursor. Rows show kind, name and signature; the info panel beside
  the list shows heading, module and doc. Lists are never capped (2086
  entries for an empty prefix in nimium.nim) and keep nimsuggest's order.
  Typing filters on the page; backspacing past the asked prefix asks once
  more; any other character closes it. Enter or Tab accepts. Parameter hints
  (`con`) are left for later.

- **Definitions outside the workspace** (stdlib, nimble packages) open in a
  read-only tab with a lock; clicking the lock unlocks editing after a
  confirm. The server reads and writes only files a nimsuggest answer
  pointed to or a chat named in this run (`outside.nim`). Cmd/Ctrl+click
  took over from CodeMirror's add-a-cursor, which is now Alt+click (as in
  VS Code).
