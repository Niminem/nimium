# nimium
Browser-based IDE for Nim (with first-class AI chat integration)

The frontend is plain HTML/CSS/JS in `src/web/`; the backend is Nim, glued
together with [Neel](https://github.com/Niminem/Neel).

## Running

Needs Nim >= 2.2.12, Neel 2.2, and Chrome, Chromium or Edge. The chat panel
needs [Claude Code](https://code.claude.com) on `PATH`, signed in with
`claude auth login`.

```
nim c -o:nimium.exe src/nimium.nim
./nimium [folder]                  # opens an app window on the folder
./nimium [folder] --serve[:port]   # no window; open http://127.0.0.1:8765 (not localhost)
```

## Claude chat

Each chat tab runs one `claude -p` process in stream-json mode, managed by
`src/nimium/claude.nim`. Claude asks before using tools, and you answer with
Allow / Deny in the chat. Stop interrupts the current reply. Tabs are saved in
`<folder>/.nimium/chats.json` and resume their sessions after a restart. The
wire format is documented in `spikes/claude-headless/FINDINGS.md`.

The clock button next to **+** lists earlier chats for the folder. The list
includes chats started outside nimium (terminal, VS Code, desktop app), read
from Claude Code's transcripts in `~/.claude/projects/`. Opening one shows its
earlier messages, and sending a message continues it. If the page reloads
while Claude is waiting for an approval, the Allow / Deny card comes back.

## Editor

A file tree (create, rename, delete to the Recycle Bin) and CodeMirror 6 tabs
with Nim highlighting. Ctrl+S saves. Files that Claude edits reload in their
tabs.

## Tests

```
nim r tests/tfiles.nim      # file operations and path safety
nim r tests/thistory.nim    # reading chat transcripts
nim r tests/tclaude.nim     # drives real Claude sessions (on Haiku, a few cents)
```

## Developing

See [CLAUDE.md](CLAUDE.md) for the layout, conventions and the gotchas of
building on Windows.
