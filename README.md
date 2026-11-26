# nimium
Browser-based IDE for Nim (with first-class AI chat integration)

The frontend is plain HTML/CSS/JS in `src/web/`; the backend is Nim, glued
together with [Neel](https://github.com/Niminem/Neel).

## Running

Needs Nim >= 2.2.12 and Neel 2.2. The chat panel needs
[Claude Code](https://code.claude.com) on `PATH`, signed in with
`claude auth login`.

```
nim c -o:nimium.exe src/nimium.nim   # -o:nimium on Linux and macOS
./nimium [folder] [--port:N] [--no-open]
```

nimium runs as a local server on http://127.0.0.1:8765 (or the next free
port) and opens that URL in your default browser. `folder` defaults to the
current directory. Closing the tab doesn't stop nimium, so running chats
keep going. Stop it with the power button at the bottom left of the file
tree, Ctrl-C, or by closing the terminal. `--port:N` pins the port, and
`--no-open` skips opening the browser. Use `127.0.0.1`, not `localhost`.

Only one nimium runs per folder. Starting it again on the same folder opens
the running one instead (and `--port` is ignored).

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

A file tree (create, rename, delete to the Recycle Bin or Trash) and CodeMirror 6 tabs
with Nim highlighting. Ctrl+S (Cmd+S on macOS) saves. Files that Claude edits reload in their
tabs.

Saving a `.nim` file runs `nim check` on it (`src/nimium/nimcheck.nim`), and
so does the end of a Claude turn for the `.nim` files Claude changed. Errors
are underlined in red and warnings in yellow, with the message on hover. The
counts in the status bar open a problems list, where a click opens the file at
the line. Nothing runs while you type.

## Tests

```
nimble test         # the offline tests: tfiles, thistory, tinstance, tnimcheck
nimble testclaude   # tclaude: drives real Claude sessions (on Haiku, a few cents)
```

One file at a time: `nim r tests/tfiles.nim`.

## Developing

See [CLAUDE.md](CLAUDE.md) for the layout, conventions and the gotchas of
building on Windows.
