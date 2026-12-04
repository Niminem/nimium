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

- **Problems survive a page reload and a restart** (decided 2026-12-02
  for reloads, 2026-12-04 for restarts). The server keeps the page's list
  in memory, so a reload or a second tab shows the same errors and marks
  at once. It also writes it to `.nimium/problems.json` with each
  involved file's stamp (modified time and size) from when it was checked.
  On start only the problems whose file and checked file still have that
  stamp come back. Checking the files again on start was ruled out (it
  would run something by itself), and so was showing what may no longer
  hold. Accepted: a problem can be stale through an import that changed
  while Nimium was stopped, as it can during a run (saving a.nim doesn't
  check b.nim, which imports it).

- **Files Claude changes through Bash are checked** (decided 2026-12-04).
  The server notes the modified time and size of every `.nim` file quick
  open would list when a chat's turn starts, and compares when it ends;
  what changed is checked with the files Edit/Write reported, by any
  means (Bash, scripts, formatters, subagents). Reading Bash commands and
  `git status` were ruled out (unreliable; git only). At most 20 checks
  after a turn (a `git checkout` can change hundreds), with a notice
  saying how many were left. A `.nim` file deleted during the turn is
  handled like a delete in the tree. Review still doesn't track Bash
  changes (editor.md): it needs the file's text from before. Measured
  2026-12-04 on Windows: 18 ms for Nimium's repo, 0.7 s for a folder
  with 4,213 `.nim` files (all of `~/.nimble/pkgs2`), once at the turn's
  start and once at its end. A background Bash command that changes files
  after the turn ended is not seen (open-ends.md).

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
