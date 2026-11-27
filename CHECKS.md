# Manual checks

What still has to be checked by hand, per OS, and when each OS last passed.
Automated tests (`nimble test`, `nimble testclaude`) cover the Nim side;
these are the things only a person at the machine can see: the browser,
the keyboard, the OS's own prompts.

When a check passes, remove it from "To check" and update "Last verified"
with the date and versions. When a feature is only checked on some OSes,
add its checks here under the others.

## Every OS, on a new machine or after big changes

- `nimble test` passes; `nim c -o:nimium.exe src/nimium.nim` has no warnings.
- `nimble testclaude` passes (Haiku, a few cents). Afterwards no
  `*nimium-tclaude-*` folder is left in `~/.claude/projects/`.
- The full browser pass: editor and Mod+S; tree create, rename (also
  case-only), delete to the Recycle Bin / Trash; `nim check` on save and
  after a Claude turn, the problems panel; definition popup, read-only
  stdlib tab, unlock and save; Ctrl+Space with filtering and Enter, the
  crash retry on a file that imports Neel; Alt+click for a second cursor;
  quick open; find in files; dark scrollbars; Haiku chat with approve and
  deny, reload mid-turn, history; takeover by a second tab, second launch,
  power button.

## After a Claude Code upgrade

The stream-json protocol and transcript format are undocumented. Run
`nimble testclaude` and open an old chat from the history list. Verified
on 2.1.330 (macOS) and 2.1.325 (Windows 11).

## Windows

### To check

- Find in files (2026-11-27, so far only checked in the Claude desktop
  browser pane), in Chrome or Edge:
  - Ctrl+Shift+F from the editor, the tree and the chat input opens the
    search view with the focus in the box.
  - Esc from the search view puts the focus back in the chat input.
  - A click on a problem in the problems panel still opens the file at its
    line (`reveal` changed with find in files).
  - After an edit (yours, or Claude's), ⟳ shows the new results.

### Last verified

2026-11-27, Windows 11, Nim 2.2.12, Claude Code 2.1.325: `nimble test` and
`nimble testclaude` pass, the build has no warnings, and the full browser
pass above (all but quick open and find in files) passed by hand.
Definitions and completion passed on 2026-11-26. Quick open and find in
files passed in the Claude desktop browser pane on 2026-11-27: Ctrl+P from
the editor, tree and chat input; Ctrl+Shift+F, search on Enter, Aa and ab,
Unicode matches, the 2,000 cap, collapse, the keys and Esc.

## macOS

### To check

- After `nimble testclaude`, no `*nimium-tclaude-*` folder is left in
  `~/.claude/projects/` (its cleanup was only run on Windows). The temp
  folder `/var/folders/...` is really `/private/var/folders/...`, and Claude
  Code may name the transcript folder after either; `cleanUp` in
  `tests/tclaude.nim` tries both.
- The features from 2026-11-26 haven't had a pass yet: problems, the
  definition popup and read-only tabs, completion.
- Keyboard focus in the tree (2026-11-27), in Safari and Chrome: a click on
  a file, then F2 / Cmd+Backspace (the real Trash prompt) / Shift+F10 act on
  the row; double-click or Enter focuses the editor; a click on the
  problem counts, then Esc, gives the focus back.
- Quick open (2026-11-27), in Safari and Chrome: Cmd+P from the editor, the
  tree and the chat input opens the box and not the print dialog; Enter
  focuses the editor; Esc puts the focus back.
- Find in files (2026-11-27), in Safari and Chrome: Cmd+Shift+F from the
  editor, the tree and the chat input opens the search view and the browser
  doesn't take the key. In Safari (which doesn't focus buttons on click), a
  click on a match leaves the focus on the row: Up/Down and Esc still work
  after it. Enter focuses the editor; the × brings the tree back with the
  focus on the row it came from.
- Apple Silicon / macOS 14+: `nimble test` and one delete from the tree.

### Last verified

2026-11-25, macOS 13, Intel, Nim 2.2.12, Claude Code 2.1.330: `nimble test`
and `nimble testclaude` pass, the build has no warnings, and the browser
check passed (editor, Cmd+S, Haiku chat with approval, history, reload,
second launch, power button, delete to the Trash).

## Linux

### To check

Nothing has run on Linux yet, only `nim check --os:linux`. On the first run:

- `nimble test`: `tfiles` and `tinstance` cover the `renameat2` call in
  `files.nim` and the `flock` lock in `instance.nim`.
- `nimble testclaude`, then no `*nimium-tclaude-*` folder is left in
  `~/.claude/projects/`.
- The full browser pass above, except delete from the tree: moving to the
  trash isn't built for Linux yet (see `CLAUDE.md`, Open ends).

### Last verified

Never.
