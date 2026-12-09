# Nimium

A browser-based IDE for Nim, with first-class AI chat integration.
The chat currently runs on [Claude Code](https://code.claude.com).

![Nimium](docs/screenshot.png)

Nimium is a local server with a page in your browser: a file tree, a
CodeMirror editor, real terminals, and a sidebar of Claude Code chats. The
backend is Nim, the frontend plain HTML, CSS and JS with no build step,
glued together with [Neel](https://github.com/Niminem/Neel).

## What makes it different

- **Built for working with agents.** Most of Nimium's own code was written
  by agents through its chat. Agent and editor working together, file
  management and polish come before deep code intelligence.
- **Light code intelligence that never runs in the background.** `nim check`
  runs when you save and after each Claude turn, for the files it changed.
  nimsuggest runs only when you ask (go to definition, completion) and
  stops when idle. No language server, nothing while you type.
- **The chat is part of the editor.** Send a selection or a file as a
  reference, review Claude's edits in the file with Keep / Undo, click file
  links in replies to open them, fork a chat or ask a side question without
  growing it.

## Features

The [manual](docs/usage.md) has the details and every shortcut. Shortcuts
here say Ctrl; on macOS most use Cmd.

**Editor**

- File tree with drag and drop, copies from your file manager, undo of
  moves, Reveal and Open with Default App; it follows changes on disk.
- Editor tabs with a preview tab, quick open (Ctrl+P), find in files
  (Ctrl+Shift+F), find and replace, word wrap, foldable side panels.
- Colors for Nim and 16 other languages; a Markdown preview with raw HTML,
  emoji and Mermaid diagrams; an image viewer.
- Files up to 50 MB edit normally; bigger ones open in a read-only viewer
  that loads only what's on screen.

**Nim**

- Errors and warnings from `nim check`, on save and after Claude's turns,
  in the editor and a problems list.
- Go to definition (Ctrl+click, Ctrl+I), into the standard library and
  nimble packages too.
- Completion on Ctrl+Space, never by itself.

**Terminal**

- Real shells in a panel under the editor (ConPTY on Windows, a PTY on
  macOS and Linux), kept across page reloads.
- Ctrl+click a compiler location to open it; Ctrl+L sends selected lines
  to the chat.

**Claude chat**

- One `claude -p` process per chat tab, with your own Claude Code login,
  settings, slash commands and skills.
- Model, effort and permission mode pickers; Allow / Deny cards for tools.
- Replies as Markdown with file links, code colors and diagrams.
- References: Ctrl+L on a selection, `@` for files, drag and drop.
- Review Claude's edits inline, per change or per file, with Keep / Undo.
- Forks, side questions (like `/btw`), chat history including chats
  started outside Nimium.
- A context meter with costs and plan limits, find in the chat, read
  aloud, and Tidy for dictated messages.

## Getting started

### Requirements

- [Nim](https://nim-lang.org) 2.2.12 or newer, with its `nimsuggest`, and
  `nimble`. Nimble fetches [Neel](https://github.com/Niminem/Neel) 2.2.
- For the chat, [Claude Code](https://code.claude.com) on `PATH`, signed
  in with `claude auth login` (or an `ANTHROPIC_API_KEY`). Everything else
  works without it, and the chat says what's missing.
- Chrome or Edge; other browsers aren't tested.

### Installation

**Option 1: from nimble's package list**

```
nimble install nimium
```

This works once Nimium is in nimble's package list, which is pending:
[nim-lang/packages#3647](https://github.com/nim-lang/packages/pull/3647).

**Option 2: from a clone**

```
git clone https://github.com/Niminem/nimium
cd nimium
nimble install
```

Either way, nimble builds a release binary, with the page packed in, and
puts `nimium` in its `bin` folder (`~/.nimble/bin`, on `PATH` if you
installed Nim with choosenim).

### Running

In the folder you want to work in:

```
nimium [folder] [--port:N] [--no-open]
```

- `folder` defaults to the current directory.
- Nimium serves on http://127.0.0.1:8765, or the next free port, and opens
  it in your default browser. `--port:N` pins the port, `--no-open` skips
  the browser. Use `127.0.0.1`, not `localhost`.
- One Nimium per folder: starting it again on the same folder opens the
  running one.
- Closing the tab doesn't stop it, so chats keep working. Stop it with the
  power button at the bottom left of the file tree, Ctrl-C, or by closing
  its terminal.

### Working on Nimium

Build a debug binary from the repo. It serves `src/web/` from the source
folder, so page edits show up after a reload:

```
nimble install -d                    # only the dependencies (Neel)
nim c -o:nimium.exe src/nimium.nim   # -o:nimium on Linux and macOS
```

## Documentation

- [docs/usage.md](docs/usage.md): the manual, with the keyboard shortcuts.
- [docs/known-limitations.md](docs/known-limitations.md): known gaps and bugs.
- [CLAUDE.md](CLAUDE.md): for contributors and their agents. The layout,
  build notes per OS, conventions, and the product decisions per area in
  `docs/`.

## Contributing and making it your own

Nimium has no plugin system yet. If you want something it doesn't do (Vim
key bindings, another theme, support for your language), fork it and point
an agent at it. The codebase is small and there's no frontend build step,
so an agent given the repo can find its way around and make most changes
you'd want in a single chat. Start it on [CLAUDE.md](CLAUDE.md).

```
nimble test         # offline: every tests/t*.nim but tclaude
nimble testclaude   # real Claude sessions on Haiku, with your login; a few cents
```

Checks by hand, run on Windows, macOS and Linux, are in
[CHECKS.md](CHECKS.md).

## Much further out

Not on the roadmap yet:

- **Extensions.** Hooks into most of the editor, so you can shape the IDE
  to how you work (Vim bindings, for example) without forking it.
- **Other chat backends.** An interface between the chat and the agent
  behind it, so you can swap Claude Code for another one.
- **More languages.** Beyond colors: checks, go to definition and
  completion for languages other than Nim.
- **Local speech.** Talking to Claude and hearing its replies the same way
  on every OS, through speech models running on your own machine (Whisper
  and Piper, or similar).

## License

MIT. See [LICENSE](LICENSE).

Nimium bundles CodeMirror 6, xterm.js and its fit addon, Mermaid 11.17.2,
and gemoji's emoji data, all MIT; their notices are in
[THIRD_PARTY.md](THIRD_PARTY.md).
