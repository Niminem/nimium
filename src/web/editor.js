// editor.js - nimium's file tree and editor (CodeMirror 6).
//
// One EditorView shows the active file; every open file keeps its own
// EditorState (document, selection, undo history) and is swapped in with
// `view.setState`. Files go through the Nim procs in src/nimium/files.nim
// (`listDir`, `readTextFile`, `writeTextFile`, `statFile`), which take paths
// relative to the workspace and refuse anything that leaves it. The tree can
// create, rename, move (drag and drop) and delete (to the Recycle Bin or
// Trash) through `createFile`, `createFolder`, `renameEntry` and `trashEntry`.
// Ctrl/Cmd+Z in the tree undoes moves and renames, newest first.
//
// Keyboard focus, as in VS Code: a click on a file in the tree opens it but
// leaves the focus on the row, so the tree keys (F2 rename, Del or
// Cmd+Backspace delete, Shift+F10 / the menu key) act on it; a double-click
// or Enter on the row moves the focus into the editor. On macOS Enter
// renames and Cmd+Down opens, as in Finder and VS Code. Every other way a
// file opens (`openFile` / `reveal` from other modules, the definition popup,
// tabs) focuses the editor. The tree keys are listened for on the tree only,
// never globally. A row keeps its focus across tree refreshes; after a
// delete it moves to the row that took the deleted one's place.
//
// The chat (app.js) stays loosely coupled: it calls `window.nimiumEditor`
// and fires DOM events on `document`:
//   nimium:file-changed  {path}  Claude's Edit/Write/... tool changed a file
//                                 (absolute path); its tab reloads.
//   nimium:turn-ended            a Claude turn finished (Bash may have changed
//                                 anything): every open file is re-checked
//                                 and the tree refreshed.
// The same check runs when the window gets focus.
//
// Problems from `nim check` (problems.js) come in through
// `nimiumEditor.setProblems(path, problems)` and are drawn with CodeMirror's
// lint extension: underlines, gutter marks, the message on hover. They are
// kept per path, so a file opened later gets its marks too. Edits move the
// marks along; only the next check replaces them. After a save the editor
// fires `nimium:file-saved` {path} (workspace-relative), which starts a check;
// after a move or rename in the tree `nimium:path-moved` {from, to, isDir},
// after a delete `nimium:path-deleted` {path}, so the problems follow.
//
// Cmd/Ctrl+click and Mod+I show a definition popup (definition.js, backed by
// nimsuggest). Definitions outside the workspace (stdlib, nimble packages)
// open in an external tab: keyed by the absolute path, read and written
// through `readExternalFile` / `writeExternalFile`, which only accept files a
// nimsuggest answer pointed to. External tabs start read-only; the lock on
// the tab unlocks them after a confirm. Alt+click adds a cursor.
// Ctrl+Space (every platform) opens a completion list (completion.js, nimsuggest
// `sug`), never by itself.
//
// Ctrl+F (Cmd+F) in the editor opens the find/replace bar at the top of the
// editor: CodeMirror's search with nimium's own compact panel (findpanel.js).
//
// Ctrl+P (Cmd+P on macOS), anywhere on the page, opens quick open
// (quickopen.js): a box at the top of the editor area that finds a workspace
// file by a fuzzy match on its path and opens it with `openFile`.
//
// Ctrl+Shift+F (Cmd+Shift+F) is find in files (search.js, its own module):
// it opens matches with `reveal` (selecting the match, and with `focus: false`
// leaving the focus in its results) and fills its box from `selectedText()`.
//
// The power button (power.js) reads `nimiumEditor.unsavedPaths()` and fires
// `nimium:stopped` once the user agreed to shut down, which turns off the
// unsaved-changes warning on unload.
//
// Loaded as a module after neel.js and app.js (see index.html).

import {
  EditorState, EditorView, Compartment, keymap, lineNumbers, highlightActiveLine,
  highlightActiveLineGutter, highlightSpecialChars, drawSelection, dropCursor,
  rectangularSelection, crosshairCursor, defaultKeymap, history, historyKeymap,
  indentWithTab, HighlightStyle, syntaxHighlighting, indentOnInput, indentUnit,
  bracketMatching, search, searchKeymap, highlightSelectionMatches, closeBrackets,
  closeBracketsKeymap, setDiagnostics, lintGutter, tags as t,
} from "./vendor/codemirror.js";
import { nimLanguage } from "./nim-mode.js";
import { definitionExtension, closeDefinition } from "./definition.js";
import { completionExtension } from "./completion.js";
import { createFindPanel } from "./findpanel.js";
import { setupQuickOpen } from "./quickopen.js";

const $ = (sel, root = document) => root.querySelector(sel);

// Names the UI uses for what differs on macOS: the key CodeMirror's "Mod-"
// means (hints in index.html are `.mod-key` spans) and where deletes go.
// userAgentData says "macOS", navigator.platform "MacIntel": match either case.
const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform);
const MOD = IS_MAC ? "Cmd" : "Ctrl";
const BIN = IS_MAC ? "Trash" : "Recycle Bin";
for (const k of document.querySelectorAll(".mod-key")) k.textContent = MOD;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);
const parentOf = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const isUnder = (path, dir) => path === dir || path.startsWith(dir + "/");

// --- notices -----------------------------------------------------------------------

let noticeTimer = 0;

function notice(text, isError = false) {
  const box = $("#notice");
  box.textContent = text;
  box.classList.toggle("error", isError);
  box.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { box.hidden = true; }, isError ? 9000 : 3000);
}
$("#notice").addEventListener("click", () => { $("#notice").hidden = true; });

// A file that cannot be opened (too large, binary, refused) gets a banner in
// the editor area that stays until it is dismissed.
function showRefusal(path, message) {
  $("#doc-refusal .refusal-title").textContent = `Can't open ${baseName(path)}`;
  $("#doc-refusal .refusal-msg").textContent = message;
  $("#doc-refusal").hidden = false;
}
$("#doc-refusal .refusal-close").addEventListener("click", () => { $("#doc-refusal").hidden = true; });

// --- theme -------------------------------------------------------------------------
// Colors come from the CSS variables in style.css, so the editor follows the
// page (and the chat) if they change.

const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--text)" },
  ".cm-scroller": { fontFamily: "var(--mono)", fontSize: "13px", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--accent)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "var(--selection)" },
  ".cm-activeLine": { backgroundColor: "var(--active-line)" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--muted)", border: "none" },
  ".cm-activeLineGutter": { backgroundColor: "var(--active-line)", color: "var(--text)" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 8px" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--match)", outline: "1px solid var(--accent)" },
  "&.cm-focused .cm-nonmatchingBracket": { outline: "1px solid var(--error)" },
  ".cm-selectionMatch": { backgroundColor: "var(--match)" },
  ".cm-searchMatch": { backgroundColor: "var(--match)", outline: "1px solid var(--muted)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--selection)" },
  ".cm-panels": { backgroundColor: "var(--bg-raised)", color: "var(--text)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-panel.cm-gotoLine input, .cm-panel.cm-gotoLine button": { fontSize: "12px" },
  ".cm-textfield": {
    backgroundColor: "var(--bg-input)", border: "1px solid var(--border)",
    borderRadius: "4px", color: "var(--text)",
  },
  ".cm-button": { backgroundImage: "none", backgroundColor: "var(--bg-input)", border: "1px solid var(--border)" },
  ".cm-tooltip": { backgroundColor: "var(--bg-raised)", border: "1px solid var(--border)" },
  // nim check problems (see setProblems). The squiggles are SVG images, which
  // cannot read CSS variables: the colors repeat --error and --warning.
  ".cm-lintRange-error": { backgroundImage: squiggle("#e5727a") },
  ".cm-lintRange-warning": { backgroundImage: squiggle("#d9a943") },
  ".cm-tooltip-lint": { maxWidth: "min(640px, 80vw)", maxHeight: "320px", overflow: "auto" },
  ".cm-diagnostic": { fontFamily: "var(--mono)", fontSize: "12px", padding: "4px 8px 4px 10px" },
  ".cm-diagnostic-error": { borderLeft: "4px solid var(--error)" },
  ".cm-diagnostic-warning": { borderLeft: "4px solid var(--warning)" },
  ".cm-diagnosticSource": { display: "none" },
  ".cm-lint-marker": { width: "0.9em", height: "0.9em" },
  ".cm-gutter-lint": { width: "1.1em" },
  ".cm-gutter-lint .cm-gutterElement": { padding: "0 0 0 4px" },
}, { dark: true });

// The wavy underline CodeMirror's lint theme uses, in our colors.
function squiggle(color) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="6" height="3">' +
    `<path d="m0 2.5 l2 -1.5 l1 0 l2 1.5 l1 0" stroke="${color}" fill="none" stroke-width=".8"/></svg>`;
  return `url('data:image/svg+xml;base64,${btoa(svg)}')`;
}

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: "var(--syn-keyword)" },
  { tag: t.operatorKeyword, color: "var(--syn-keyword)", fontStyle: "italic" },
  { tag: [t.lineComment, t.blockComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: t.docComment, color: "var(--syn-doc)", fontStyle: "italic" },
  { tag: [t.string, t.character], color: "var(--syn-string)" },
  { tag: t.special(t.string), color: "var(--syn-raw)" },
  { tag: t.escape, color: "var(--syn-escape)" },
  { tag: [t.number, t.bool, t.null], color: "var(--syn-number)" },
  { tag: t.meta, color: "var(--syn-pragma)" },
  { tag: [t.typeName, t.standard(t.typeName)], color: "var(--syn-type)" },
  { tag: [t.definition(t.variableName), t.function(t.variableName)], color: "var(--syn-function)" },
  { tag: t.special(t.variableName), color: "var(--syn-function)" },
  { tag: t.operator, color: "var(--syn-operator)" },
  { tag: [t.bracket, t.punctuation], color: "var(--syn-punct)" },
]);

// --- documents ---------------------------------------------------------------------

const docs = new Map();   // path -> Doc
let active = null;        // the Doc in the view
let view = null;

const isNim = (path) => /\.(nim|nims|nimble)$/i.test(path);
const language = new Compartment();   // swapped when a rename changes the extension
const readOnly = new Compartment();   // external tabs, until unlocked

const SVG_NS = "http://www.w3.org/2000/svg";
const LOCK_PATHS = {
  closed: "M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v7h-9z",
  open: "M4.5 7V5a3.5 3.5 0 0 1 6.9-.8M3.5 7h9v7h-9z",
};

class Doc {
  // `external`: {file, display} for a file outside the workspace; `path` is
  // then its absolute path.
  constructor(path, file, external = null) {
    this.path = path;
    this.external = external;
    this.locked = external !== null;
    this.bom = file.bom;
    this.eol = file.text.includes("\r\n") ? "\r\n" : "\n";
    this.mtime = file.mtime;
    this.scrollTop = 0;
    this.saving = false;
    this.checking = false;    // a disk check is running (see checkDoc)
    this.recheck = false;     // ... and another was asked for meanwhile
    this.missing = false;     // deleted on disk (reported once)
    this.state = EditorState.create({ doc: file.text, extensions: extensionsFor(path, this.locked) });
    const known = problemsFor(path);
    if (known.length) this.state = this.state.update(setDiagnostics(this.state, toDiagnostics(this.state, known))).state;
    this.savedDoc = this.state.doc;
    this.dirty = false;

    this.tab = el("div", "doc-tab");
    this.tab.setAttribute("role", "tab");
    this.tab.append(this.nameEl = el("span", "name"), this.closeBtn = el("button", "close", "×"));
    this.closeBtn.title = "Close";
    if (external) {
      this.tab.classList.add("external");
      this.lockBtn = el("button", "lock");
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("aria-hidden", "true");
      svg.append(this.lockPath = document.createElementNS(SVG_NS, "path"));
      this.lockBtn.append(svg);
      this.lockBtn.addEventListener("click", (e) => { e.stopPropagation(); this.toggleLock(); });
      this.tab.prepend(this.lockBtn);
      this.showLock();
    }
    this.showPath();
    this.closeBtn.addEventListener("click", (e) => { e.stopPropagation(); closeDoc(this); });
    this.tab.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
    this.tab.addEventListener("auxclick", (e) => { if (e.button === 1) closeDoc(this); });
    this.tab.addEventListener("click", () => activateDoc(this));
    $("#doc-tabs").append(this.tab);
  }

  get currentState() { return this === active ? view.state : this.state; }

  isDirty() { return !this.currentState.doc.eq(this.savedDoc); }

  // The name to show: workspace path, or the short name of an external file.
  get label() { return this.external ? this.external.display : this.path; }

  stat() { return this.external ? neel.statExternalFile(this.path) : neel.statFile(this.path); }
  read() { return this.external ? neel.readExternalFile(this.path) : neel.readTextFile(this.path); }
  write(text, bom) {
    return this.external ? neel.writeExternalFile(this.path, text, bom)
                         : neel.writeTextFile(this.path, text, bom);
  }

  showLock() {
    this.lockPath.setAttribute("d", this.locked ? LOCK_PATHS.closed : LOCK_PATHS.open);
    this.lockBtn.classList.toggle("unlocked", !this.locked);
    const what = this.locked ? "Read-only (outside the workspace). Click to edit." : "Editable. Click to make read-only again.";
    this.lockBtn.title = what;
    this.lockBtn.setAttribute("aria-label", what);
  }

  toggleLock() {
    if (this.locked && !confirm(
        `Edit ${this.external.display}?\n\nIt is outside the workspace:\n${this.path}\n\n` +
        "Saving changes it for every project that uses it.")) {
      return;
    }
    this.locked = !this.locked;
    this.apply({ effects: readOnly.reconfigure(EditorState.readOnly.of(this.locked)) });
    this.showLock();
    if (this === active) { updateStatus(); view.focus(); }
  }

  // Applies a transaction spec to this doc, in the view if it is shown.
  apply(spec) {
    if (this === active) view.dispatch(spec);
    else this.state = this.state.update(spec).state;
  }

  showPath() {
    this.tab.title = this.path;
    this.nameEl.textContent = baseName(this.label);
    this.closeBtn.setAttribute("aria-label", `Close ${baseName(this.label)}`);
  }

  // After a rename on disk: new path, title and (maybe) language.
  setPath(path) {
    const wasNim = isNim(this.path);
    this.path = path;
    this.showPath();
    if (isNim(path) !== wasNim) {
      this.apply({ effects: language.reconfigure(isNim(path) ? nimLanguage : []) });
    }
    if (this === active) updateStatus();
  }

  setDirty(dirty) {
    if (dirty === this.dirty) return;
    this.dirty = dirty;
    this.tab.classList.toggle("dirty", dirty);
    if (this === active) updateStatus();
  }

  async save() {
    if (this.saving) return;
    if (this.locked) {
      notice(`${this.label} is read-only. Click the lock on its tab to edit it.`);
      return;
    }
    const state = this.currentState;
    this.saving = true;
    try {
      const disk = await this.stat();
      if (disk.exists && disk.mtime !== this.mtime &&
          !confirm(`${this.label} changed on disk since it was opened. Overwrite it?`)) {
        return;
      }
      const stat = await this.write(state.doc.toJSON().join(this.eol), this.bom);
      this.mtime = stat.mtime;
      this.savedDoc = state.doc;
      this.setDirty(!this.currentState.doc.eq(this.savedDoc));
      notice(`Saved ${this.label}`);
      if (!this.external) {
        document.dispatchEvent(new CustomEvent("nimium:file-saved", { detail: { path: this.path } }));
      }
    } catch (e) {
      notice(`Could not save ${this.label}: ${e.message}`, true);
    } finally {
      this.saving = false;
    }
  }
}

// For the definition popup and completion: the active doc's path and whether it has unsaved
// text; null for files nimsuggest can't read.
const definitionOptions = {
  context: () => (active && /\.nims?$/i.test(active.path) ? { path: active.path, dirty: active.isDirty() } : null),
  open: (s) => (s.path ? reveal(s.path, s.line, s.col) : openExternal(s.file, s.display, s.line, s.col)),
};

function extensionsFor(path, locked = false) {
  return [
    definitionExtension(definitionOptions),
    completionExtension(definitionOptions),
    EditorView.clickAddsSelectionRange.of((e) => e.altKey),
    readOnly.of(EditorState.readOnly.of(locked)),
    lintGutter(),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    EditorState.tabSize.of(2),
    indentUnit.of("  "),
    indentOnInput(),
    syntaxHighlighting(highlight),
    bracketMatching(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true, createPanel: createFindPanel }),
    keymap.of([
      { key: "Mod-s", run: () => { active?.save(); return true; }, preventDefault: true },
      ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap,
      indentWithTab,
    ]),
    theme,
    language.of(isNim(path) ? nimLanguage : []),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && active) active.setDirty(!u.state.doc.eq(active.savedDoc));
      if (u.docChanged || u.selectionSet) updateStatus();
    }),
  ];
}

function ensureView() {
  if (view) return view;
  view = new EditorView({ parent: $("#doc-host") });
  return view;
}

// `focus`: move keyboard focus into the editor (everything but a single
// click in the tree, which keeps it on the tree row).
function activateDoc(doc, focus = true) {
  closeDefinition();
  if (active === doc && doc) { if (focus) view?.focus(); return; }
  if (active) {
    active.state = view.state;
    active.scrollTop = view.scrollDOM.scrollTop;
    active.tab.classList.remove("active");
    active.tab.setAttribute("aria-selected", "false");
  }
  active = doc;
  const hasDoc = doc !== null;
  $("#doc-empty").hidden = hasDoc;
  $("#doc-host").hidden = !hasDoc;
  if (hasDoc) {
    ensureView().setState(doc.state);
    doc.tab.classList.add("active");
    doc.tab.setAttribute("aria-selected", "true");
    doc.tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    requestAnimationFrame(() => { view.scrollDOM.scrollTop = doc.scrollTop; });
    if (focus) view.focus();
  }
  markActiveInTree();
  updateStatus();
}

async function openFile(path, { focus = true } = {}) {
  const open = docs.get(path);
  if (open) { activateDoc(open, focus); return open; }
  let file;
  try {
    file = await neel.readTextFile(path);
  } catch (e) {
    showRefusal(path, e.message);
    return null;
  }
  if (docs.has(path)) { activateDoc(docs.get(path), focus); return docs.get(path); }  // opened twice at once
  const doc = new Doc(path, file);
  docs.set(path, doc);
  activateDoc(doc, focus);
  return doc;
}

function closeDoc(doc, force = false, focus = true) {
  if (!force && doc.isDirty() &&
      !confirm(`${doc.label} has unsaved changes. Close it anyway?`)) {
    return;
  }
  const paths = [...docs.keys()];
  const i = paths.indexOf(doc.path);
  docs.delete(doc.path);
  doc.tab.remove();
  if (active === doc) {
    active = null;
    const next = docs.get(paths[i + 1]) ?? docs.get(paths[i - 1]) ?? null;
    activateDoc(next, focus);
  }
}

function updateStatus() {
  if (!active || !view) {
    $("#sb-path").textContent = "";
    $("#sb-info").textContent = "";
    return;
  }
  const state = view.state;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  $("#sb-path").textContent = active.label + (active.dirty ? " •" : "");
  $("#sb-path").title = active.external ? active.path : "";
  $("#sb-info").textContent = [
    ...(active.external ? [active.locked ? "Read-only" : "Editing outside the workspace"] : []),
    `Ln ${line.number}, Col ${head - line.from + 1}`,
    isNim(active.path) ? "Nim" : "Plain text",
    active.eol === "\r\n" ? "CRLF" : "LF",
    active.bom ? "UTF-8 BOM" : "UTF-8",
  ].join("   ");
}

// Ctrl/Cmd+S outside the editor (tree or tabs focused) still saves, not the browser.
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    if (!e.target.closest?.(".cm-editor")) active?.save();
  }
});

// Set by the power button once the user agreed to lose unsaved changes.
let discardOnUnload = false;
document.addEventListener("nimium:stopped", () => { discardOnUnload = true; });

window.addEventListener("beforeunload", (e) => {
  if (!discardOnUnload && [...docs.values()].some((d) => d.isDirty())) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// --- problems (nim check) ----------------------------------------------------------

const problemsByPath = new Map();   // path -> problems from problems.js

function problemsFor(path) {
  if (problemsByPath.has(path)) return problemsByPath.get(path);
  if (!winPaths()) return [];
  const lower = path.toLowerCase();
  for (const [p, list] of problemsByPath) if (p.toLowerCase() === lower) return list;
  return [];
}

// Index into `text` of nim's column `col` (1-based, counting UTF-8 bytes).
function byteColumn(text, col) {
  let bytes = 0, i = 0;
  while (i < text.length && bytes < col - 1) {
    const cp = text.codePointAt(i);
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    i += cp > 0xffff ? 2 : 1;
  }
  return i;
}

// Document offset of a 1-based line and nim column, clamped to the document.
function offsetOf(state, line, col) {
  const l = state.doc.line(Math.min(Math.max(line, 1), state.doc.lines));
  return l.from + byteColumn(l.text, col);
}

// The range to underline for a problem nim reports at `pos`. Nim points at
// one spot: the word there (or just before it, as for the `(` of a call),
// the string literal starting there, the name after a `.` (dotted calls),
// else one character.
function problemRange(state, pos) {
  const line = state.doc.lineAt(pos);
  const word = state.wordAt(pos);
  if (word) return word;
  const text = line.text, i = pos - line.from;
  if (text[i] === '"') {
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === "\\") j++;
      else if (text[j] === '"') return { from: pos, to: line.from + j + 1 };
    }
  }
  if (text[i] === ".") {
    const next = state.wordAt(pos + 1);
    if (next && next.from === pos + 1) return next;
  }
  return { from: pos, to: Math.min(line.to, pos + 1) };
}

// CodeMirror diagnostics for nim check problems.
function toDiagnostics(state, problems) {
  return problems.map((p) => ({
    ...problemRange(state, offsetOf(state, p.line, p.col)),
    severity: p.severity === "error" ? "error" : "warning",
    message: p.message, source: "nim check",
  }));
}

// Replaces the problems shown for `path` (workspace-relative).
function setProblems(path, problems) {
  if (problems.length) problemsByPath.set(path, problems);
  else problemsByPath.delete(path);
  const doc = findDoc(path);
  if (doc) doc.apply(setDiagnostics(doc.currentState, toDiagnostics(doc.currentState, problems)));
}

// Opens `path` with the cursor at a 1-based line and nim column. With
// `toCol` (a nim column on the same line) the text up to it is selected;
// `focus: false` opens the file but leaves the keyboard focus where it is
// (find in files, search.js).
async function reveal(path, line, col = 1, { toCol, focus = true } = {}) {
  goTo(await openFile(findDoc(path)?.path ?? path, { focus }), line, col, toCol, focus);
}

function goTo(doc, line, col, toCol, focus = true) {
  if (!doc || doc !== active) return;
  const pos = offsetOf(view.state, line, col);
  const head = toCol ? offsetOf(view.state, line, toCol) : pos;
  view.dispatch({ selection: { anchor: pos, head } });
  if (focus) view.focus();
  // After activateDoc's frame, which restores the tab's old scroll position.
  requestAnimationFrame(() => {
    if (doc === active) view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  });
}

// Opens a file outside the workspace that nimsuggest pointed to, read-only,
// at a 1-based line and nim column. `display` is its short name.
async function openExternal(file, display, line, col = 1) {
  let doc = docs.get(file);
  if (!doc) {
    let text;
    try {
      text = await neel.readExternalFile(file);
    } catch (e) {
      showRefusal(display, e.message);
      return;
    }
    doc = docs.get(file);
    if (!doc) {
      doc = new Doc(file, text, { file, display });
      docs.set(file, doc);
    }
  }
  activateDoc(doc);
  goTo(doc, line, col);
}

// --- file tree ---------------------------------------------------------------------

const expanded = new Set([""]);   // folder paths that are open
let selected = "";                // the tree row last clicked (where "new" goes)
let editing = null;               // the inline name input, while one is open

const findLi = (path) =>
  [...document.querySelectorAll("#tree li[data-path]")].find((n) => n.dataset.path === path);

async function treeRow(entry, depth) {
  const li = el("li");
  li.setAttribute("role", "treeitem");
  li.dataset.path = entry.path;
  li.dataset.depth = depth;
  if (entry.isDir) li.dataset.dir = "";
  const row = el("button", entry.isDir ? "row dir" : "row file");
  row.style.paddingLeft = `${8 + depth * 14}px`;
  row.title = entry.path;
  row.draggable = true;
  row.addEventListener("dragstart", (e) => startDrag(e, entry));
  row.append(el("span", "caret", entry.isDir ? "›" : ""), el("span", "name", entry.name));
  row.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    select(entry.path);
    showMenu(e.clientX, e.clientY, entry);
  });
  li.append(row);
  if (entry.isDir) {
    li.setAttribute("aria-expanded", "false");
    const children = el("ul", "tree");
    children.setAttribute("role", "group");
    li.append(children);
    row.addEventListener("click", () => { select(entry.path); toggleDir(li); });
    if (expanded.has(entry.path)) {
      li.setAttribute("aria-expanded", "true");
      await fillDir(children, entry.path, depth + 1);
    }
  } else {
    // A click opens the file and leaves focus on the row (so F2 / Del work);
    // a double-click (or Enter, see the tree's keydown) moves on into the
    // editor. Safari doesn't focus buttons on click, hence row.focus().
    row.addEventListener("click", () => {
      select(entry.path);
      row.focus();
      openFile(entry.path, { focus: false });
    });
    row.addEventListener("dblclick", () => openFile(entry.path));
  }
  return li;
}

// Lists a folder into `ul`, including its open subfolders, and swaps the rows
// in at once (no flicker, and the tree keeps its scroll position). A row
// that had keyboard focus gets it back (a refresh runs whenever the window
// gets focus, often right after a click on a row).
async function fillDir(ul, path, depth) {
  let entries;
  try {
    entries = await neel.listDir(path);
  } catch (e) {
    ul.replaceChildren(el("li", "tree-error", e.message));
    return;
  }
  const rows = await Promise.all(entries.map((entry) => treeRow(entry, depth)));
  const focused = ul.contains(document.activeElement) && document.activeElement.matches(".row")
    ? document.activeElement.closest("li[data-path]").dataset.path : null;
  ul.replaceChildren(...rows);
  if (focused !== null) rowOf(focused)?.focus({ preventScroll: true });
  markActiveInTree();
}

async function toggleDir(li) {
  const path = li.dataset.path;
  const open = li.getAttribute("aria-expanded") !== "true";
  li.setAttribute("aria-expanded", String(open));
  if (open) {
    expanded.add(path);
    await fillDir($(":scope > ul", li), path, Number(li.dataset.depth) + 1);
  } else {
    expanded.delete(path);
    $(":scope > ul", li).replaceChildren();
  }
}

const rowOf = (path) => (path ? findLi(path)?.querySelector(":scope > .row") : null);

function select(path) {
  selected = path;
  markActiveInTree();
}

function markActiveInTree() {
  for (const row of document.querySelectorAll("#tree .row.active, #tree .row.selected")) {
    row.classList.remove("active", "selected");
  }
  if (active) rowOf(active.path)?.classList.add("active");
  rowOf(selected)?.classList.add("selected");
}

let refreshing = null;

// Re-lists the tree, keeping open folders open. Skipped while a name is
// being edited inline (the rows would be replaced under the input).
async function refreshTree() {
  if (editing) return;
  if (refreshing) return refreshing;
  refreshing = fillDir($("#tree"), "", 0).finally(() => { refreshing = null; });
  return refreshing;
}

// Opens `path` and every folder above it.
async function expandTo(path) {
  for (let p = path; p; p = parentOf(p)) expanded.add(p);
  await refreshing;
  await refreshTree();
}

// The folder that "new file" / "new folder" go into: the selected folder, or
// the folder of the selected file.
function targetFolder() {
  const li = selected && findLi(selected);
  if (!li) return "";
  return "dir" in li.dataset ? selected : parentOf(selected);
}

// --- inline names ---

// Resolves to the trimmed name typed into `input`, or null if cancelled
// (Escape, or left empty). Enter and leaving the field both accept.
function editName(input, initial) {
  input.value = initial;
  input.spellcheck = false;
  editing = input;
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      editing = null;
      resolve(value === null ? null : value.trim() || null);
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); finish(input.value); }
      else if (e.key === "Escape") { e.preventDefault(); finish(null); }
    });
    input.addEventListener("blur", () => finish(input.value));
    input.focus();
    const dot = initial.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : initial.length);
  });
}

function nameRow(isDir, depth) {
  const row = el("div", `row editing ${isDir ? "dir" : "file"}`);
  row.style.paddingLeft = `${8 + depth * 14}px`;
  const input = el("input", "name-input");
  input.setAttribute("aria-label", isDir ? "Folder name" : "File name");
  row.append(el("span", "caret", isDir ? "›" : ""), input);
  return { row, input };
}

async function startCreate(isDir, folder = targetFolder()) {
  if (editing) return;
  if (folder && !expanded.has(folder)) await expandTo(folder);
  await refreshing;
  const parentLi = folder && findLi(folder);
  const ul = parentLi ? $(":scope > ul", parentLi) : $("#tree");
  const { row, input } = nameRow(isDir, parentLi ? Number(parentLi.dataset.depth) + 1 : 0);
  const li = el("li");
  li.append(row);
  ul.prepend(li);
  const name = await editName(input, "");
  li.remove();
  if (!name) return;
  const rel = folder ? `${folder}/${name}` : name;
  try {
    const entry = isDir ? await neel.createFolder(rel) : await neel.createFile(rel);
    await expandTo(isDir ? entry.path : parentOf(entry.path));
    select(entry.path);
    if (!isDir) await openFile(entry.path);
  } catch (e) {
    notice(`Could not create ${rel}: ${e.message}`, true);
  }
}

async function startRename(path) {
  if (editing) return;
  const li = findLi(path);
  if (!li) return;
  const button = $(":scope > .row", li);
  const { row, input } = nameRow("dir" in li.dataset, Number(li.dataset.depth));
  button.hidden = true;
  button.after(row);
  const name = await editName(input, baseName(path));
  row.remove();
  button.hidden = false;
  if (!name || name === baseName(path)) { button.focus(); return; }
  const dst = parentOf(path) ? `${parentOf(path)}/${name}` : name;
  const to = await renamePath(path, dst);
  if (to) remember(path, to);
  (rowOf(to ?? path) ?? button).focus();
}

// Renames (or moves) on disk; open tabs, open folders and the selection
// follow, and problems.js hears of it (`nimium:path-moved`). Returns the new
// path, or null if the rename failed.
async function renamePath(src, dst, what = "rename") {
  let entry;
  try {
    entry = await neel.renameEntry(src, dst);
  } catch (e) {
    notice(`Could not ${what} ${src}: ${e.message}`, true);
    return null;
  }
  const to = entry.path;
  const moved = (p) => (isUnder(p, src) ? to + p.slice(src.length) : p);
  const reordered = [...docs.values()];
  docs.clear();
  for (const doc of reordered) {
    if (isUnder(doc.path, src)) doc.setPath(moved(doc.path));
    docs.set(doc.path, doc);
  }
  for (const p of [...expanded]) {
    if (isUnder(p, src)) { expanded.delete(p); expanded.add(moved(p)); }
  }
  selected = moved(selected);
  // After the tabs moved: problems.js re-marks them at their new paths.
  document.dispatchEvent(new CustomEvent("nimium:path-moved", { detail: { from: src, to, isDir: entry.isDir } }));
  await expandTo(parentOf(to));
  return to;
}

// Moves a file or folder to the Recycle Bin / Trash after asking; closes its
// tabs. The focus stays in the tree, on the row that takes the deleted one's
// place (or the one above it, at the end).
async function deletePath(path, isDir) {
  const visible = () => [...document.querySelectorAll("#tree .row:not([hidden])")];
  const index = visible().indexOf(rowOf(path));
  const affected = [...docs.values()].filter((d) => isUnder(d.path, path));
  const unsaved = affected.filter((d) => d.isDirty()).map((d) => d.path);
  let question = isDir
    ? `Move the folder ${path} and everything in it to the ${BIN}?`
    : `Move ${path} to the ${BIN}?`;
  if (unsaved.length) {
    question += `\n\nUnsaved changes will be lost in: ${unsaved.join(", ")}`;
  }
  if (!confirm(question)) { rowOf(path)?.focus(); return; }
  try {
    await neel.trashEntry(path);
  } catch (e) {
    notice(`Could not delete ${path}: ${e.message}`, true);
    rowOf(path)?.focus();
    return;
  }
  document.dispatchEvent(new CustomEvent("nimium:path-deleted", { detail: { path } }));
  // Listed again: a click opens the file and Del may follow before it has.
  for (const doc of [...docs.values()].filter((d) => isUnder(d.path, path))) closeDoc(doc, true, false);
  for (const p of [...expanded]) if (isUnder(p, path)) expanded.delete(p);
  if (isUnder(selected, path)) selected = parentOf(path);
  await refreshTree();
  const rows = visible();
  if (index >= 0 && rows.length) rows[Math.min(index, rows.length - 1)].focus();
  notice(`Moved ${path} to the ${BIN}`);
}

// --- context menu ---

const menu = $("#tree-menu");

function showMenu(x, y, entry) {
  const folder = entry ? (entry.isDir ? entry.path : parentOf(entry.path)) : "";
  const items = [
    ["New File…", () => startCreate(false, folder)],
    ["New Folder…", () => startCreate(true, folder)],
  ];
  if (entry) {
    items.push(null,
      ["Rename…", () => startRename(entry.path), IS_MAC ? "↩" : "F2"],
      ["Delete", () => deletePath(entry.path, entry.isDir), IS_MAC ? "⌘⌫" : "Del"]);
  }
  menu.replaceChildren(...items.map((item) => {
    if (!item) return el("hr");
    const [label, run, key] = item;
    const b = el("button", "menu-item");
    b.setAttribute("role", "menuitem");
    b.append(el("span", "", label), el("span", "muted", key ?? ""));
    b.addEventListener("click", () => { hideMenu(); run(); });
    return b;
  }));
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(0, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(0, Math.min(y, innerHeight - r.height - 4))}px`;
  $(".menu-item", menu).focus();
}

function hideMenu() { menu.hidden = true; }

menu.addEventListener("keydown", (e) => {
  const items = [...menu.querySelectorAll(".menu-item")];
  const i = items.indexOf(document.activeElement);
  if (e.key === "Escape") { hideMenu(); rowOf(selected)?.focus(); e.preventDefault(); }
  else if (e.key === "ArrowDown") { items[(i + 1) % items.length].focus(); e.preventDefault(); }
  else if (e.key === "ArrowUp") { items[(i - 1 + items.length) % items.length].focus(); e.preventDefault(); }
});
document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !menu.contains(e.target)) hideMenu(); });
window.addEventListener("blur", hideMenu);
$("#tree").addEventListener("scroll", hideMenu);

// Right-click on the empty part of the tree: new items at the top level.
$("#tree").addEventListener("contextmenu", (e) => {
  e.preventDefault();
  select("");
  showMenu(e.clientX, e.clientY, null);
});

// F2 renames, Delete (or Cmd+Backspace on macOS, as in Finder) deletes the
// focused row; the menu key opens the menu. Enter on a file opens it in the
// editor with the focus (a button's Enter would click it, which keeps the
// focus on the row; Space still does that). On macOS Enter renames instead
// and Cmd+Down opens, as in Finder and VS Code: Touch Bar Macs have no F2
// without fn. These keys only reach rows, so in the editor Del deletes text
// as usual.
$("#tree").addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() === "z" && (IS_MAC ? e.metaKey : e.ctrlKey) &&
      !e.shiftKey && !e.altKey && !(IS_MAC ? e.ctrlKey : e.metaKey)) {
    e.preventDefault();
    undoMove();
    return;
  }
  const li = e.target.closest?.("li[data-path]");
  if (!li || !e.target.matches(".row")) return;
  const entry = { path: li.dataset.path, isDir: "dir" in li.dataset };
  const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
  const openKey = IS_MAC
    ? e.key === "ArrowDown" && e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey
    : e.key === "Enter" && plain;
  if (openKey && !entry.isDir) {
    e.preventDefault();
    select(entry.path);
    openFile(entry.path);
  }
  else if (e.key === "F2" || (IS_MAC && e.key === "Enter" && plain)) {
    e.preventDefault();
    startRename(entry.path);
  }
  else if (e.key === "Delete" || (IS_MAC && e.metaKey && e.key === "Backspace")) {
    e.preventDefault();
    deletePath(entry.path, entry.isDir);
  }
  else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
    e.preventDefault();
    select(entry.path);
    const r = e.target.getBoundingClientRect();
    showMenu(r.left + 24, r.bottom, entry);
  }
});

// --- drag and drop ---
// A row dropped on a folder moves into it; on a file, into that file's
// folder; on the empty part of the tree, to the top level. The folder that
// would take it is outlined (the whole folder, open contents included). Where
// a drop would move nothing (the folder it is already in) or is refused (a
// folder into itself), the tree doesn't accept it and the cursor says so.
// Holding over a closed folder opens it. No confirm: Ctrl/Cmd+Z undoes (see
// below). Only rows dragged from the tree count: files dragged in from the OS
// are not handled.

const DRAG_TYPE = "application/x-nimium-path";
const OPEN_DELAY = 600;   // ms over a closed folder before it opens
let dragged = null;       // {path, isDir} while a row is dragged
let openTimer = 0;
let openTarget = null;    // the closed folder's li waiting to open

function startDrag(e, entry) {
  if (editing) { e.preventDefault(); return; }
  dragged = { path: entry.path, isDir: entry.isDir };
  e.dataTransfer.setData(DRAG_TYPE, entry.path);
  e.dataTransfer.effectAllowed = "move";
  hideMenu();
}

// The folder ("" = top level) a drop on `target` moves the dragged entry
// into, or null if it would move nothing or is not allowed.
function dropFolderAt(target) {
  const li = target?.closest?.("li[data-path]");
  const folder = !li ? "" : "dir" in li.dataset ? li.dataset.path : parentOf(li.dataset.path);
  if (folder === parentOf(dragged.path)) return null;
  if (dragged.isDir && isUnder(folder, dragged.path)) return null;
  return folder;
}

// Done on every dragover, not only on a change: a tree refresh (a folder
// opening) replaces the rows.
function outlineDrop(folder) {
  for (const n of document.querySelectorAll("#tree .drop-into, #tree.drop-into")) n.classList.remove("drop-into");
  if (folder !== null) (folder ? findLi(folder) : $("#tree"))?.classList.add("drop-into");
}

// Opens the closed folder under the pointer after OPEN_DELAY, if the pointer
// stays on it (`target` null: none).
function openLater(target) {
  const li = target?.closest?.("li[data-dir]");
  const closed = li && li.getAttribute("aria-expanded") !== "true" ? li : null;
  if (closed === openTarget) return;
  clearTimeout(openTimer);
  openTarget = closed;
  if (!closed) return;
  openTimer = setTimeout(() => {
    openTarget = null;
    if (closed.isConnected && dragged) toggleDir(closed);
  }, OPEN_DELAY);
}

function endDrag() {
  dragged = null;
  outlineDrop(null);
  openLater(null);
}

$("#tree").addEventListener("dragover", (e) => {
  if (!dragged || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
  const folder = dropFolderAt(e.target);
  outlineDrop(folder);
  openLater(folder === null ? null : e.target);
  if (folder === null) return;   // not accepted: the "not allowed" cursor
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
});

$("#tree").addEventListener("dragleave", (e) => {
  if (dragged && !$("#tree").contains(e.relatedTarget)) { outlineDrop(null); openLater(null); }
});

$("#tree").addEventListener("drop", async (e) => {
  if (!dragged) return;
  e.preventDefault();
  const folder = dropFolderAt(e.target);
  const src = dragged.path;
  endDrag();
  if (folder === null) return;
  const name = baseName(src);
  const to = await renamePath(src, folder ? `${folder}/${name}` : name, "move");
  if (!to) return;
  remember(src, to);
  select(to);
  rowOf(to)?.focus();
  notice(`Moved ${src} to ${folder || "the top level"} (${MOD}+Z moves it back)`);
});

// The dragged row itself gets dragend (also after Escape or a drop outside
// the tree); it bubbles to the document unless the row was replaced meanwhile.
document.addEventListener("dragend", endDrag);

// --- undo ---
// Ctrl/Cmd+Z with the focus in the tree undoes the last move or rename (drag
// and drop, F2 / the menu), and pressed again the one before, up to
// UNDO_LIMIT. It is the same rename backwards, so it never overwrites: if
// something took the old name meanwhile, it fails with a notice and that step
// is dropped. Deletes are not undone here (the Recycle Bin / Trash has them).

const UNDO_LIMIT = 50;
const undoMoves = [];   // {from, to}, newest last

function remember(from, to) {
  undoMoves.push({ from, to });
  if (undoMoves.length > UNDO_LIMIT) undoMoves.shift();
}

async function undoMove() {
  const last = undoMoves.pop();
  if (!last) { notice("Nothing to undo in the file tree"); return; }
  const back = await renamePath(last.to, last.from, "move back");
  if (!back) return;
  select(back);
  rowOf(back)?.focus();
  notice(`Moved ${last.to} back to ${back}`);
}

$("#tree-refresh").addEventListener("click", refreshTree);
$("#tree-new-file").addEventListener("click", () => startCreate(false));
$("#tree-new-folder").addEventListener("click", () => startCreate(true));

// --- changes on disk ---------------------------------------------------------------
// Claude (or anything else) may change open files. A clean tab reloads
// silently; a tab with unsaved changes asks first. The reload is one
// undoable edit, so Ctrl/Cmd+Z brings back what was there before.

let workspaceRoot = "";
const winPaths = () => /^[a-z]:/i.test(workspaceRoot);

// Workspace-relative form of an absolute path, or null if it is outside.
function toRel(abs) {
  if (typeof abs !== "string" || !workspaceRoot) return null;
  const norm = (s) => s.replace(/\\/g, "/");
  const root = norm(workspaceRoot).replace(/\/$/, "") + "/";
  const p = norm(abs);
  const head = p.slice(0, root.length);
  if (winPaths() ? head.toLowerCase() !== root.toLowerCase() : head !== root) return null;
  return p.slice(root.length);
}

function findDoc(rel) {
  if (docs.has(rel)) return docs.get(rel);
  if (!winPaths()) return null;
  const lower = rel.toLowerCase();
  return [...docs.values()].find((d) => d.path.toLowerCase() === lower) ?? null;
}

const MAX_DIFF_CELLS = 4_000_000;   // LCS table size limit for lineChanges

// The changes that turn `old` into `text`, line by line: unchanged lines are
// left alone, so the cursor, selection and scroll position on them survive.
// Lines are compared as tokens that carry their leading "\n" (all but the
// first), so the tokens concatenate to exactly the text. Large rewrites fall
// back to one change spanning everything between the common head and tail.
function lineChanges(old, text) {
  const tokens = (s) => s.split("\n").map((l, i) => (i ? "\n" + l : l));
  const a = tokens(old), b = tokens(text);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head &&
         a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const offsets = [0];
  for (const t of a) offsets.push(offsets[offsets.length - 1] + t.length);
  const n = a.length - head - tail, m = b.length - head - tail;
  const span = (i0, i1, j0, j1) => ({
    from: offsets[head + i0], to: offsets[head + i1],
    insert: b.slice(head + j0, head + j1).join(""),
  });
  if (n === 0 || m === 0 || n * m > MAX_DIFF_CELLS) return [span(0, n, 0, m)];
  // lcs[i * (m + 1) + j]: longest common subsequence of a[i..], b[j..]
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[head + i] === b[head + j]
        ? lcs[(i + 1) * w + j + 1] + 1
        : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const changes = [];
  let i = 0, j = 0, i0 = 0, j0 = 0;
  const flush = () => { if (i0 < i || j0 < j) changes.push(span(i0, i, j0, j)); };
  while (i < n || j < m) {
    if (i < n && j < m && a[head + i] === b[head + j]) {
      flush();
      i++; j++;
      i0 = i; j0 = j;
    } else if (j < m && (i === n || lcs[i * w + j + 1] >= lcs[(i + 1) * w + j])) {
      j++;
    } else {
      i++;
    }
  }
  flush();
  return changes;
}

// Replaces the doc's text with `file` (see lineChanges).
function loadFromDisk(doc, file) {
  const text = file.text.replace(/\r\n?/g, "\n");
  const old = doc.currentState.doc.toString();
  if (text !== old) doc.apply({ changes: lineChanges(old, text) });
  doc.savedDoc = doc.currentState.doc;
  doc.mtime = file.mtime;
  doc.bom = file.bom;
  doc.eol = file.text.includes("\r\n") ? "\r\n" : "\n";
  doc.missing = false;
  doc.setDirty(false);
  if (doc === active) updateStatus();
}

async function checkDoc(doc) {
  if (doc.checking) { doc.recheck = true; return; }
  doc.checking = true;
  try {
    do {
      doc.recheck = false;
      if (doc.saving || docs.get(doc.path) !== doc) return;
      const stat = await doc.stat();
      if (docs.get(doc.path) !== doc) return;
      if (!stat.exists) {
        if (!doc.missing) notice(`${doc.label} was deleted on disk. ${MOD}+S saves it again.`, true);
        doc.missing = true;
        continue;
      }
      doc.missing = false;
      if (stat.mtime === doc.mtime) continue;
      const file = await doc.read();
      if (docs.get(doc.path) !== doc || file.mtime === doc.mtime) continue;
      const same = file.text.replace(/\r\n?/g, "\n") === doc.currentState.doc.toString();
      if (doc.isDirty() && !same && !confirm(
          `${doc.label} was changed on disk, and it has unsaved changes here.\n\n` +
          `OK: load the version on disk (${MOD}+Z brings your changes back).\n` +
          "Cancel: keep the editor's version (saving will overwrite the file).")) {
        doc.mtime = file.mtime;   // decided: don't ask again for this version
        continue;
      }
      loadFromDisk(doc, file);
    } while (doc.recheck);
  } catch (e) {
    notice(`Could not reload ${doc.label}: ${e.message}`, true);
  } finally {
    doc.checking = false;
  }
}

async function syncWithDisk() {
  await Promise.all([...docs.values()].map(checkDoc));
  await refreshTree();
}

document.addEventListener("nimium:file-changed", (e) => {
  const rel = toRel(e.detail?.path);
  const doc = rel !== null && findDoc(rel);
  if (doc) checkDoc(doc);
});
document.addEventListener("nimium:turn-ended", syncWithDisk);
window.addEventListener("focus", syncWithDisk);

// --- startup -----------------------------------------------------------------------

(async () => {
  workspaceRoot = await neel.workspaceRoot();
  $("#ws-name").textContent = workspaceRoot.split(/[\\/]/).filter(Boolean).pop() ?? workspaceRoot;
  $("#ws-name").title = workspaceRoot;
  $("#doc-host").hidden = true;
  await refreshTree();
})();

// The active editor's selected text when it lies on one line (find in files
// fills its box with it), else "".
function selectedText() {
  if (!active || !view) return "";
  const sel = view.state.selection.main;
  const text = view.state.sliceDoc(sel.from, sel.to);
  return text.includes("\n") ? "" : text;
}

// Paths of the open files with unsaved changes (for the power button).
function unsavedPaths() {
  return [...docs.values()].filter((d) => d.isDirty()).map((d) => d.label);
}

// Ctrl/Cmd+P (quickopen.js). Opening focuses the editor; the open tabs
// (workspace files only) come first in the empty list.
setupQuickOpen({
  host: $("#docs"),
  open: (path) => openFile(path),
  openPaths: () => [...docs.values()].filter((d) => !d.external).map((d) => d.path),
});

// For other parts of the page (app.js: clickable paths in chat; power.js;
// problems.js; search.js).
window.nimiumEditor = {
  openFile, openExternal, refreshTree, syncWithDisk, unsavedPaths, setProblems, reveal, toRel, notice,
  selectedText,
};
