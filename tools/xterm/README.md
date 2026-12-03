# xterm.js bundle

[xterm.js](https://github.com/xtermjs/xterm.js) (MIT), the terminal
emulator of the terminal panel (docs/terminal.md), bundled with esbuild.
Both files are committed, so running Nimium never needs npm.

| File | From | Size | Loaded |
|---|---|---|---|
| `src/web/vendor/xterm.js` | `entry.js`: `Terminal` from `@xterm/xterm`, `FitAddon` from `@xterm/addon-fit`, as one ES module | 346 KB | by `src/web/terminal.js` (`import()`), the first time a terminal opens |
| `src/web/vendor/xterm.css` | `@xterm/xterm/css/xterm.css` | 9 KB | by `terminal.js`, with the module |

Both carry the license and the versions on top (6.0.0 and 0.11.0 as of
2026-12-03). A page without terminals reads neither.

To update xterm.js or add an addon:

```sh
cd tools/xterm
npm install                      # or: npm install --save-dev @xterm/xterm@latest
npm run build
```

An addon is one more `export` in `entry.js` and a `devDependency`. Then
check the terminal's checks in CHECKS.md in the preview, `windowsPty` on
Windows especially (terminal.js sets it from the server's `terminalList`:
ConPTY and the build number).

Commit `package.json`, `package-lock.json`, `entry.js` and both rebuilt
files; `node_modules/` is ignored.
