// terminal.js - the terminals in the bottom panel (docs/terminal.md has the
// user's decisions; the shells themselves are src/nimium/terminal.nim's).
//
// The view. The bottom panel shows Problems or the terminals (layout.js
// owns which, and the height): `#terminals` holds a thin header (one tab
// per terminal, moved by dragging with tabdrag.js; + for a new one; the
// trash kills the active one) and one pane per terminal, each with its own
// xterm.js. A click on the status bar's terminal button (#sb-terminal)
// shows the terminals, or hides the panel when they are showing; showing
// them with none running starts one. Hiding never kills: the shells run on
// in the server until the trash button, their own `exit` (the tab closes,
// as in VS Code) or Nimium's end. The last terminal gone hides the panel.
//
// xterm.js (src/web/vendor/xterm.js, tools/xterm) is loaded with `import()`
// the first time a terminal is needed, so a page without terminals never
// reads it. On Windows its `windowsPty` option says ConPTY and the build
// (from `terminalList`), which changes how xterm.js reflows and handles
// ConPTY's repaints. An xterm is opened into its pane only once the pane
// shows (xterm can't measure a hidden one); output written before that
// waits in its buffer. Each shown pane is fitted to its size (FitAddon, a
// ResizeObserver on #term-host), and a new size goes to the shell with
// `terminalResize`.
//
// Output. The server pushes `terminalOutput(id, text, endAt)` about every
// 16 ms while a terminal prints, and `terminalExit(id, code)` last.
// `endAt` is where the text ends in the terminal's whole output (UTF-16
// units), so output that a replay already showed is dropped (see "reload").
// Pushes for a terminal this page hasn't built yet (its `terminalStart`
// hasn't answered, or `terminalList` hasn't) wait in `early`.
//
// Keys. What xterm.js sends goes through `send`, which keeps one
// `terminalWrite` in flight per terminal and joins what's typed meanwhile
// into the next: Neel runs calls on a worker pool, so two in flight could
// swap. Which shortcuts stay the page's while a terminal has the focus
// (decided 2026-12-03, the VS Code-like set): Ctrl+` (below), Mod+P,
// Mod+Shift+F, Ctrl+H / Ctrl+Alt+H and Alt+Z (all caught on `window` in the
// capture phase by their modules, so xterm.js never sees them), and Mod+L
// with a selection. Ctrl+C copies when text is selected and interrupts
// otherwise; Ctrl+V pastes (Chrome's own paste, which xterm.js takes as a
// paste, bracketed when the program asked). On macOS Cmd+C / Cmd+V are the
// browser's copy and paste anyway. Everything else goes to the shell, so
// Ctrl+A, Ctrl+S, Ctrl+F, Ctrl+L, ... are the shell's (editor.js leaves its
// Mod+A and Mod+Shift+V alone in here).
//
// Ctrl+` (decided 2026-12-03; literal Ctrl on every platform, matched by
// `e.code` "Backquote" so layouts with ` elsewhere work): terminals hidden
// -> show them and focus the active one (starting one when there is none);
// focus in a terminal -> hide the panel; showing, focus elsewhere -> focus
// the active terminal.
//
// Reload (decided 2026-12-03). The shells live in the server; a reloaded
// page rebuilds every tab from `terminalList` (in the page's last order,
// `terminalArrange`, with its last active tab, `terminalActivate`), writes
// each one's kept output (about 1 MB, starting at a line start) into an
// xterm sized as the shell is (a hidden one isn't fitted yet, and zsh's
// `%` prompt mark, padded to the shell's width, stays on screen when the
// replay wraps it elsewhere), and, once the pane is fitted, nudges the
// shell to redraw by resizing it one row smaller and back, so a
// full-screen program (vim, less) repaints itself instead of showing the
// replay's leftovers. What xterm.js sends while it parses the replay is
// dropped: it answers the queries in the old output (a TUI's background
// colour `OSC 11 ;?`, device attributes `CSI c`) again, and the shell
// would get the answers as typed text (seen 2026-12-09 after `claude`).
//
// Links (xterm.js's link provider): compiler locations as `nim` prints them
// (`a.nim(12, 5) Error: ...`, as nimcheck.nim parses them), `path:12:5`, and
// plain paths with an extension, when they name a file or folder in the
// workspace (absolute ones through `nimiumEditor.toRel`). Candidates are
// checked with `statFile` (cached for a few seconds), so words like `v1.2`
// stay text. Paths with spaces (decided 2026-12-04): text in quotes is
// tried whole (`git status --short`, PowerShell's errors), and an unquoted
// path also with up to 4 words before it, one space apart, the widest that
// exists winning (`../sub 100%/notes.md`, `C:\John Smith\a.nim(3, 1)`; in
// `see src/a.nim` only `src/a.nim` exists). A name with parentheses
// (`foo (2).nim`) links only in quotes.
//
// Relative paths count from the folder the shell was in when the line was
// printed (decided 2026-12-04), so they still point right after a `cd`:
// the shell reports its folder with OSC 7 before each prompt (PowerShell
// and zsh through terminal.nim's hooks; any other shell that does it),
// zsh also right after each `cd`, and each report is a marker on its line
// (`dirs`), so older output keeps the folder it was printed in, also
// after a reload's replay. A path not found from there is tried from the
// next report below its line, the folder at the end of the command that
// printed it (`cd src; git status` in one line under PowerShell). Lines
// above the first report count from that report's folder first, then the
// workspace (`clear` / `cls` drop the marks above, so `clear; git status`
// in `src` finds `src/main.nim` before `main.nim`; when a shell starts,
// both are the workspace). With no report at all (bash, fish, ... that don't send
// it), `terminalDir` asks the server for the shell's folder now. A relative path is a link only if it leads into
// the workspace (`<name>/main.nim` from its parent folder is one); in a place
// that isn't a folder (PowerShell's `cd HKLM:`) none is.
// Mod+click opens a file in the editor (at its line) and shows a folder in
// the tree, as Cmd/Ctrl+click follows a definition in the editor; a plain
// click stays the terminal's (focus, selection). Files outside the
// workspace aren't linked: the editor opens only those a chat or nimsuggest
// named.
//
// Mod+L with text selected (decided 2026-12-03): the terminal's whole buffer
// as plain text (wrapped rows joined into one line, colors gone) goes to
// `terminalSnapshot`, which saves it under .nimium/terminals/, and the
// selected rows become "(Reference: <snapshot>, lines: a-b)" in the chat
// (`nimiumChat.addReferences`), as Mod+L in the editor does. Without a
// selection Ctrl+L is the shell's (clear); on macOS Cmd+L does nothing here.
//
// Loaded as a module after layout.js (index.html); uses `nimiumLayout`,
// `nimiumEditor` and `nimiumChat` (docs/frontend.md).

import { setupTabDrag } from "./tabdrag.js";

const $ = (sel, root = document) => root.querySelector(sel);
const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform);
const isMod = (e) => (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);

const view = $("#terminals");
const tabBar = $("#term-tabs");
const host = $("#term-host");
const sbButton = $("#sb-terminal");

const SCROLLBACK_LINES = 10000;
const LINK_CACHE_MS = 5000;
const DIR_CACHE_MS = 1000;   // `terminalDir` answers (macOS, Linux)

const terms = new Map();   // id -> Term, in tab order
const early = new Map();   // id -> [{text, endAt} | {exit: code}]: pushes before the terminal was built
let activeId = null;
let listed = false;        // terminalList answered: pushes for unknown ids are stale
let pty = { backend: "", build: 0 };
let libPromise = null;
let starting = null;       // a terminalStart in progress (Promise)

// --- xterm.js ---

function loadXterm() {
  if (!libPromise) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "/vendor/xterm.css";
    document.head.append(css);
    libPromise = import("./vendor/xterm.js");
  }
  return libPromise;
}

// Colors from style.css's variables; the 16 ANSI colors chosen to sit well
// on the dark theme.
function theme() {
  const v = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return {
    background: v("--bg-raised"),
    foreground: v("--text"),
    cursor: v("--accent"),
    cursorAccent: v("--bg-raised"),
    selectionBackground: "#3f4656",
    scrollbarSliderBackground: "rgba(127, 135, 148, .25)",
    scrollbarSliderHoverBackground: "rgba(127, 135, 148, .4)",
    scrollbarSliderActiveBackground: "rgba(127, 135, 148, .5)",
    black: "#2e333d", red: "#e5727a", green: "#8fc98a", yellow: "#d9a943",
    blue: "#6aa6f0", magenta: "#c99be0", cyan: "#7fd0d0", white: "#c3c8d2",
    brightBlack: "#7f8794", brightRed: "#f08f96", brightGreen: "#a9dba4", brightYellow: "#e3c56b",
    brightBlue: "#8fbdf5", brightMagenta: "#dbb6ec", brightCyan: "#a3e0e0", brightWhite: "#eef0f3",
  };
}

// --- terminals ---

class Term {
  constructor(lib, { id = null, title = "Terminal" } = {}) {
    this.id = id;
    this.title = title;
    this.queued = "";        // typed while a write is in flight
    this.writing = false;
    this.endAt = 0;          // output shown so far ends here (see "Output")
    this.opened = false;     // xterm opened into its pane
    this.nudge = false;      // redraw after a replay, once fitted
    this.replaying = false;  // xterm.js's answers to the replay's queries go nowhere
    this.size = null;        // {cols, rows} the shell has
    this.dirs = [];          // [{marker, dir}]: the shell's folder from that line on (see "Links")
    this.dirAsk = null;      // {at, dir: Promise}: the last `terminalDir`
    this.xterm = new lib.Terminal({
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono").trim() || "monospace",
      fontSize: 13,
      lineHeight: 1.15,
      scrollback: SCROLLBACK_LINES,
      cursorBlink: true,
      allowProposedApi: true,
      theme: theme(),
      ...(pty.backend === "conpty" ? { windowsPty: { backend: "conpty", buildNumber: pty.build } } : {}),
    });
    this.fit = new lib.FitAddon();
    this.xterm.loadAddon(this.fit);
    this.xterm.onData((data) => this.send(data));
    this.xterm.onBinary((data) => this.send(data));
    this.xterm.attachCustomKeyEventHandler((e) => this.key(e));
    this.xterm.registerLinkProvider({ provideLinks: (y, cb) => provideLinks(this, y, cb) });
    this.xterm.parser.registerOscHandler(7, (data) => { this.dirReport(data); return true; });

    this.pane = document.createElement("div");
    this.pane.className = "term-pane";
    this.pane.setAttribute("role", "tabpanel");
    this.pane.hidden = true;
    host.append(this.pane);

    this.tab = document.createElement("button");
    this.tab.type = "button";
    this.tab.className = "term-tab";
    this.tab.setAttribute("role", "tab");
    this.tab.textContent = title;
    this.tab.addEventListener("click", () => { activate(this); this.focus(); });
    tabBar.append(this.tab);
  }

  setId(id, title) {
    this.id = id;
    this.title = title;
    this.tab.textContent = title;
    this.tab.title = title;
  }

  // Output from the server; what a replay already showed is dropped.
  output(text, endAt) {
    const start = endAt - text.length;
    if (endAt <= this.endAt) return;
    if (start < this.endAt) text = text.slice(this.endAt - start);
    this.endAt = endAt;
    this.xterm.write(text);
  }

  // OSC 7: the shell's folder from the cursor's line on (see "Links").
  dirReport(data) {
    const marker = this.xterm.registerMarker(0);
    if (!marker) return;
    this.dirs = this.dirs.filter((d) => {
      if (d.marker.isDisposed) return false;
      if (d.marker.line !== marker.line) return true;
      d.marker.dispose();   // an earlier report on the same line
      return false;
    });
    this.dirs.push({ marker, dir: osc7Dir(data) });
  }

  // The folders buffer line `row` (0-based) may count from, to try in
  // order: the last one reported at or above it, then the next one below
  // it (the folder at the end of the command that printed the line: under
  // PowerShell, `cd src; git status` reports `src` only after git's
  // output). Above the first report (`cls` drops the marks above): that
  // report's folder, then the workspace. Each a path, null (not a folder)
  // or undefined (the workspace).
  async dirsAt(row) {
    const live = this.dirs.filter((d) => !d.marker.isDisposed);
    if (!live.length && pty.backend !== "conpty" && this.id !== null) {
      const now = performance.now();
      if (!this.dirAsk || now - this.dirAsk.at > DIR_CACHE_MS) {
        const asked = neel.terminalDir(this.id).then((d) => d || undefined, () => undefined);
        this.dirAsk = { at: now, dir: asked };
      }
      return [await this.dirAsk.dir];
    }
    const next = live.findIndex((d) => d.marker.line > row);
    if (next === 0) return [live[0].dir, undefined];   // above the first report
    const own = next === -1 ? live.at(-1) : live[next - 1];
    const dirs = [own?.dir];
    if (next !== -1 && live[next].dir !== own?.dir) dirs.push(live[next].dir);
    return dirs;
  }

  // Keys and pastes to the shell, one write in flight (see "Keys").
  send(data) {
    if (this.id === null || this.ended || this.replaying) return;
    this.queued += data;
    if (!this.writing) this.pump();
  }

  async pump() {
    this.writing = true;
    while (this.queued && !this.ended) {
      const data = this.queued;
      this.queued = "";
      try {
        await neel.terminalWrite(this.id, data);
      } catch (_) {
        break;   // it ended; terminalExit closes the tab
      }
    }
    this.writing = false;
  }

  // xterm.js's key handler: false keeps a key from the shell.
  key(e) {
    if (e.type !== "keydown") return true;
    if (e.code === "Backquote" && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) return false;
    const plainMod = isMod(e) && !e.altKey && !e.shiftKey;
    const k = e.key.toLowerCase();
    if (plainMod && k === "l" && this.xterm.hasSelection()) {
      e.preventDefault();
      referenceToChat(this);
      return false;
    }
    if (!IS_MAC && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (k === "c" && this.xterm.hasSelection()) {
        e.preventDefault();
        navigator.clipboard.writeText(this.xterm.getSelection()).catch(() => {});
        this.xterm.clearSelection();
        return false;
      }
      if (k === "v") return false;   // Chrome's paste reaches xterm.js's textarea
    }
    return true;
  }

  // Fits the xterm to its pane once it shows; tells the shell a new size.
  layout() {
    if (this.pane.hidden || !this.pane.isConnected || this.pane.clientWidth === 0) return;
    if (!this.opened) {
      this.opened = true;
      this.xterm.open(this.pane);
    }
    try { this.fit.fit(); } catch (_) { return; }
    const cols = this.xterm.cols, rows = this.xterm.rows;
    if (this.id === null) return;
    if (this.nudge) {
      this.nudge = false;
      this.size = { cols, rows };
      // One row smaller and back, in order: the program redraws (see "Reload").
      neel.terminalResize(this.id, cols, Math.max(1, rows - 1))
        .then(() => neel.terminalResize(this.id, cols, rows))
        .catch(() => {});
      return;
    }
    if (this.size?.cols === cols && this.size?.rows === rows) return;
    this.size = { cols, rows };
    neel.terminalResize(this.id, cols, rows).catch(() => {});
  }

  focus() {
    this.layout();
    if (this.opened) this.xterm.focus();
  }

  dispose() {
    this.ended = true;
    this.xterm.dispose();
    this.pane.remove();
    this.tab.remove();
  }
}

const shown = () => window.nimiumLayout?.bottomView() === "terminal";
const active = () => terms.get(activeId) ?? null;

function activate(t) {
  activeId = t?.id ?? null;
  for (const o of terms.values()) {
    const on = o === t;
    o.pane.hidden = !on;
    o.tab.classList.toggle("active", on);
    o.tab.setAttribute("aria-selected", String(on));
    o.tab.tabIndex = on ? 0 : -1;
  }
  t?.layout();
  $("#term-kill").disabled = !t;
  if (t?.id != null) neel.terminalActivate(t.id).catch(() => {});
}

function sbTitle() {
  const n = terms.size;
  sbButton.title = `Terminal (Ctrl+\`)${n ? ` · ${n} running` : ""}`;
}

// The id order of the tabs after a move, for the server (a reload keeps it).
function arranged() {
  const order = [...tabBar.children].map((tab) => [...terms.values()].find((t) => t.tab === tab)).filter(Boolean);
  terms.clear();
  for (const t of order) terms.set(t.id, t);
  neel.terminalArrange([...terms.keys()]).catch(() => {});
}

// Builds a Term for a terminal the server has, with any pushes that came early.
function adopt(lib, info) {
  const t = new Term(lib, { id: info.id, title: info.title });
  t.tab.title = info.title;
  terms.set(info.id, t);
  // At the shell's size: its output was laid out for it (see "Reload").
  if (info.cols > 0 && info.rows > 0) t.xterm.resize(info.cols, info.rows);
  if (info.scrollback) {
    t.replaying = true;
    t.xterm.write(info.scrollback, () => { t.replaying = false; });
    t.nudge = true;
  }
  t.endAt = info.endAt ?? 0;
  for (const p of early.get(info.id) ?? []) {
    if (p.exit !== undefined) ended(info.id);
    else t.output(p.text, p.endAt);
  }
  early.delete(info.id);
  sbTitle();
  return t;
}

// Starts a new shell, sized to the pane it will show in.
function startTerminal() {
  if (starting) return starting;
  starting = (async () => {
    const lib = await loadXterm();
    const t = new Term(lib, { title: "Terminal" });
    if (!shown()) window.nimiumLayout.showBottom("terminal");
    // Shown over the active one (panes fill the host) to measure it.
    t.pane.hidden = false;
    t.layout();
    try {
      const info = await neel.terminalStart(t.xterm.cols, t.xterm.rows);
      t.setId(info.id, info.title);
      t.size = { cols: t.xterm.cols, rows: t.xterm.rows };
      terms.set(info.id, t);
      neel.terminalArrange([...terms.keys()]).catch(() => {});
      sbTitle();
      activate(t);
      const pushed = early.get(info.id) ?? [];
      early.delete(info.id);
      for (const p of pushed) {
        if (p.exit !== undefined) { ended(info.id); return null; }
        t.output(p.text, p.endAt);
      }
      t.layout();   // the size may have changed while it started
      return t;
    } catch (e) {
      t.dispose();
      activate(active());
      window.nimiumEditor?.notice(`Could not start a terminal: ${e.message}`, true);
      if (!terms.size) window.nimiumLayout.hideBottom();
      return null;
    }
  })().finally(() => { starting = null; });
  return starting;
}

// A terminal is over (trash or its own exit): its tab goes.
function ended(id) {
  const t = terms.get(id);
  if (!t) return;
  const hadFocus = t.pane.contains(document.activeElement);
  const order = [...terms.keys()];
  const i = order.indexOf(id);
  terms.delete(id);
  t.dispose();
  sbTitle();
  if (activeId === id) {
    const next = terms.get(order[i + 1]) ?? terms.get(order[i - 1]) ?? null;
    activate(next);
    if (next && hadFocus) next.focus();
  }
  if (!terms.size && shown()) window.nimiumLayout.hideBottom();
}

function kill() {
  const t = active();
  if (!t || t.id === null) return;
  neel.terminalKill(t.id).catch(() => {});
  ended(t.id);
}

// Shows the terminals (starting one if none) and focuses the active one.
async function showAndFocus() {
  if (!shown()) window.nimiumLayout.showBottom("terminal");
  if (!terms.size) await startTerminal();
  active()?.focus();
}

// --- pushes from the server ---

neel.expose("terminalOutput", (id, text, endAt) => {
  const t = terms.get(id);
  if (t) { t.output(text, endAt); return; }
  if (listed && !starting) return;   // a terminal this page closed
  if (!early.has(id)) early.set(id, []);
  early.get(id).push({ text, endAt });
});

neel.expose("terminalExit", (id) => {
  if (terms.has(id)) { ended(id); return; }
  if (!listed || starting) {
    if (!early.has(id)) early.set(id, []);
    early.get(id).push({ exit: true });
  }
});

// --- links ---

const statCache = new Map();   // rel -> {at, stat: Promise<FileStat | null>}

function statOf(rel) {
  const hit = statCache.get(rel);
  if (hit && performance.now() - hit.at < LINK_CACHE_MS) return hit.stat;
  const stat = neel.statFile(rel).then((s) => (s?.exists ? s : null), () => null);
  statCache.set(rel, { at: performance.now(), stat });
  return stat;
}

// The folder in an OSC 7 report (`file://host/path`, percent-encoded), or
// null for anything else (an empty report: not a folder).
function osc7Dir(data) {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data);
  if (!m) return null;
  let p = m[1];
  try { p = decodeURIComponent(p); } catch (_) { /* as sent */ }
  return /^\/[A-Za-z]:/.test(p) ? p.slice(1) : p;   // "/C:/x" on Windows
}

// `rel` from folder `dir`, `.` and `..` resolved: "C:/a/b", "/a/b".
function joinPath(dir, rel) {
  const d = dir.replace(/\\/g, "/");
  const root = /^([A-Za-z]:)?\//.exec(d)?.[0] ?? "";
  const parts = d.slice(root.length).split("/").filter(Boolean);
  for (const seg of rel.replace(/\\/g, "/").split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return root + parts.join("/");
}

// A path as printed to a workspace path, or null. `dir`: one of `dirsAt`'s.
function workspacePath(p, dir) {
  if (/^([A-Za-z]:[\\/]|[\\/]|~)/.test(p)) return window.nimiumEditor?.toRel(p) || null;
  if (dir === null) return null;
  if (dir !== undefined) return window.nimiumEditor?.toRel(joinPath(dir, p)) || null;
  const rel = p.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  return rel && !rel.startsWith("../") ? rel : null;
}

const NAME = String.raw`[\w.@+%#!-]`;   // a character of a file or folder name
const LOCATION = /((?:[A-Za-z]:)?[^\s"'`<>|()[\]{}]*[\w-]\.\w+)\((\d+)(?:,\s?(\d+))?\)/g;
const PATH = new RegExp(String.raw`(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|~[\\/]|[\\/])?(?:${NAME}+[\\/])*` +
  String.raw`[\w@+%#!-]${NAME}*\.[A-Za-z0-9]+(?::(\d+)(?::(\d+))?)?`, "g");
const QUOTED = /(["'])([^"'\r\n<>|*?]+?\.[A-Za-z0-9]+)(?::(\d+)(?::(\d+))?)?\1/g;
const WORD = /^(?:[A-Za-z]:)?[\w.@+%#!~\\/-]+$/;   // a path's part before a space
const MAX_SPACES = 4;

// Where a path found at `start` would start if the words before it, one
// space apart, belong to it (`../sub 100%/notes.md`, `C:\John Smith\a.nim`
// found from `100%/...` and `Smith\...`): the widest first, `start` last.
function starts(text, start) {
  const result = [start];
  let s = start;
  for (let i = 0; i < MAX_SPACES && s >= 2 && text[s - 1] === " " && text[s - 2] !== " "; i++) {
    let w = s - 1;
    while (w > 0 && !/\s/.test(text[w - 1])) w--;
    if (!WORD.test(text.slice(w, s - 1))) break;
    result.unshift(w);
    s = w;
  }
  return result;
}

// The logical line (wrapped rows joined) around buffer row `y` (1-based),
// with each character's cell, and its first row (0-based):
// {text, cells: [{x, y}], first}.
function logicalLine(xterm, y) {
  const buf = xterm.buffer.active;
  let first = y - 1;
  while (first > 0 && buf.getLine(first)?.isWrapped) first--;
  let text = "";
  const cells = [];
  for (let row = first; row < buf.length; row++) {
    const line = buf.getLine(row);
    if (!line || (row > first && !line.isWrapped)) break;
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      const chars = cell?.getChars() ?? "";
      if (!chars && cell?.getWidth() === 0) continue;   // the second half of a wide character
      const s = chars || " ";
      for (let k = 0; k < s.length; k++) cells.push({ x: x + 1, y: row + 1 });
      text += s;
    }
  }
  return { text, cells, first };
}

async function provideLinks(t, y, callback) {
  const { text, cells, first } = logicalLine(t.xterm, y);
  // Candidates, the strongest first: {starts (widest first), pathEnd, end, line, col}.
  const found = [];
  for (const m of text.matchAll(QUOTED)) {
    const start = m.index + 1;
    found.push({ starts: [start], pathEnd: start + m[2].length, end: m.index + m[0].length - 1,
                 line: m[3] ? +m[3] : 0, col: m[4] ? +m[4] : 1 });
  }
  for (const m of text.matchAll(LOCATION)) {
    found.push({ starts: starts(text, m.index), pathEnd: m.index + m[1].length,
                 end: m.index + m[0].length, line: +m[2], col: m[3] ? +m[3] : 1 });
  }
  for (const m of text.matchAll(PATH)) {
    const tail = m[1] === undefined ? 0 : /(?::\d+){1,2}$/.exec(m[0])[0].length;
    found.push({ starts: starts(text, m.index), pathEnd: m.index + m[0].length - tail,
                 end: m.index + m[0].length, line: m[1] ? +m[1] : 0, col: m[2] ? +m[2] : 1 });
  }
  if (!found.length) { callback(undefined); return; }
  // Each candidate's first folder, then widest start, that names something
  // in the workspace.
  const dirs = await t.dirsAt(first);
  const hits = await Promise.all(found.map(async (f) => {
    const tries = await Promise.all(dirs.flatMap((dir) => f.starts.map(async (start) => {
      const rel = workspacePath(text.slice(start, f.pathEnd), dir);
      return rel ? { start, rel, stat: await statOf(rel) } : null;
    })));
    const hit = tries.find((h) => h?.stat);
    return hit ? { ...f, ...hit } : null;
  }));
  const links = [];
  const taken = [];
  for (const h of hits) {
    if (!h || taken.some(([a, b]) => h.start < b && h.end > a)) continue;
    taken.push([h.start, h.end]);
    const a = cells[h.start], b = cells[h.end - 1];
    // Only links that touch the asked row; xterm asks each row itself.
    if (!a || !b || b.y < y || a.y > y) continue;
    links.push({
      range: { start: a, end: b },
      text: text.slice(h.start, h.end),
      decorations: { underline: true, pointerCursor: true },
      hover: () => { t.pane.title = `${IS_MAC ? "Cmd" : "Ctrl"}+click to open ${h.rel}`; },
      leave: () => { t.pane.title = ""; },
      activate: (e) => {
        if (!isMod(e)) return;
        if (h.stat.isDir) window.nimiumEditor?.showFolder(h.rel);
        else if (h.line > 0) window.nimiumEditor?.reveal(h.rel, h.line, h.col);
        else window.nimiumEditor?.openFile(h.rel, { preview: true });
      },
    });
  }
  callback(links.length ? links : undefined);
}

// --- Mod+L: the selection's lines to the chat ---

// The buffer as plain text, wrapped rows joined, and each row's line number.
function plainText(xterm) {
  const buf = xterm.buffer.active;
  const lines = [];
  const lineOfRow = [];
  let current = null;
  for (let row = 0; row < buf.length; row++) {
    const line = buf.getLine(row);
    const next = buf.getLine(row + 1);
    const wrapsOn = !!next?.isWrapped;
    const s = line.translateToString(!wrapsOn);
    if (line.isWrapped && current !== null) lines[current] += s;
    else { lines.push(s); current = lines.length - 1; }
    lineOfRow.push(current + 1);
  }
  while (lines.length && lines.at(-1) === "") lines.pop();
  return { text: lines.join("\n") + "\n", lineOfRow };
}

async function referenceToChat(t) {
  const sel = t.xterm.getSelectionPosition();
  if (!sel || t.id === null) return;
  const { text, lineOfRow } = plainText(t.xterm);
  // Rows as xterm.js reports them; a selection ending at the very start of a
  // row leaves that row out, as in the editor.
  const firstRow = sel.start.y, lastRow = sel.end.x === 0 && sel.end.y > sel.start.y ? sel.end.y - 1 : sel.end.y;
  const from = lineOfRow[firstRow] ?? 1, to = lineOfRow[lastRow] ?? from;
  try {
    const path = await neel.terminalSnapshot(t.id, text);
    window.nimiumChat?.addReferences([{ path, lines: from === to ? `line: ${from}` : `lines: ${from}-${to}` }]);
  } catch (e) {
    window.nimiumEditor?.notice(`Could not save the terminal's text: ${e.message}`, true);
  }
}

// --- the view's controls ---

$("#term-new").addEventListener("click", async () => { (await startTerminal())?.focus(); });
$("#term-kill").addEventListener("click", kill);

sbButton.addEventListener("click", () => {
  if (shown()) window.nimiumLayout.hideBottom();
  else showAndFocus();
});

window.addEventListener("keydown", (e) => {
  if (e.code !== "Backquote" || !e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat) return;
  if (shown() && view.contains(document.activeElement)) window.nimiumLayout.hideBottom();
  else showAndFocus();
}, true);

// Left / Right move between tabs, as in the other tab bars.
tabBar.addEventListener("keydown", (e) => {
  const list = [...terms.values()];
  const i = list.indexOf(active());
  const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: list.length - 1 }[e.key];
  if (to === undefined || !list[to]) return;
  e.preventDefault();
  activate(list[to]);
  list[to].tab.focus();
});

setupTabDrag(tabBar, {
  selector: ".term-tab",
  onMove: (tab) => {
    arranged();
    const t = [...terms.values()].find((o) => o.tab === tab);
    if (t) activate(t);
  },
});

// The panel showed, hid or changed size: fit the active terminal.
document.addEventListener("nimium:bottom-changed", (e) => {
  if (!e.detail.open || e.detail.view !== "terminal") return;
  if (!terms.size && listed) startTerminal();
  else active()?.layout();
});
new ResizeObserver(() => active()?.layout()).observe(host);

// --- start: rebuild the terminals the server has (a reload) ---

(async () => {
  activate(null);
  sbTitle();
  let list = null;
  try {
    list = await neel.terminalList();
  } catch (e) {
    console.warn("terminalList failed:", e);
  }
  pty = { backend: list?.backend ?? "", build: list?.build ?? 0 };
  const infos = list?.terminals ?? [];
  if (infos.length) {
    const lib = await loadXterm();
    for (const info of infos) adopt(lib, info);
    activate(terms.get(infos.find((i) => i.active)?.id) ?? terms.values().next().value);
  }
  listed = true;
  // Pushes for terminals that weren't listed belong to ones that ended.
  for (const id of [...early.keys()]) if (!terms.has(id)) early.delete(id);
  if (shown() && !terms.size) startTerminal();
})();
