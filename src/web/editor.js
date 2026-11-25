// editor.js - nimium's file tree and editor (CodeMirror 6).
//
// One EditorView shows the active file; every open file keeps its own
// EditorState (document, selection, undo history) and is swapped in with
// `view.setState`. Files go through the Nim procs in src/nimium/files.nim
// (`listDir`, `readTextFile`, `writeTextFile`, `statFile`), which take paths
// relative to the workspace and refuse anything that leaves it.
//
// Loaded as a module after neel.js and app.js (see index.html).

import {
  EditorState, EditorView, keymap, lineNumbers, highlightActiveLine,
  highlightActiveLineGutter, highlightSpecialChars, drawSelection, dropCursor,
  rectangularSelection, crosshairCursor, defaultKeymap, history, historyKeymap,
  indentWithTab, HighlightStyle, syntaxHighlighting, indentOnInput, indentUnit,
  bracketMatching, searchKeymap, highlightSelectionMatches, closeBrackets,
  closeBracketsKeymap, tags as t,
} from "./vendor/codemirror.js";
import { nimLanguage } from "./nim-mode.js";

const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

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
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-panel input, .cm-panel button": { fontSize: "12px" },
  ".cm-textfield": {
    backgroundColor: "var(--bg-input)", border: "1px solid var(--border)",
    borderRadius: "4px", color: "var(--text)",
  },
  ".cm-button": { backgroundImage: "none", backgroundColor: "var(--bg-input)", border: "1px solid var(--border)" },
  ".cm-tooltip": { backgroundColor: "var(--bg-raised)", border: "1px solid var(--border)" },
}, { dark: true });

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

class Doc {
  constructor(path, file) {
    this.path = path;
    this.bom = file.bom;
    this.eol = file.text.includes("\r\n") ? "\r\n" : "\n";
    this.mtime = file.mtime;
    this.scrollTop = 0;
    this.saving = false;
    this.state = EditorState.create({ doc: file.text, extensions: extensionsFor(path) });
    this.savedDoc = this.state.doc;
    this.dirty = false;

    this.tab = el("div", "doc-tab");
    this.tab.setAttribute("role", "tab");
    this.tab.title = path;
    this.tab.append(el("span", "name", baseName(path)), this.closeBtn = el("button", "close", "×"));
    this.closeBtn.title = "Close";
    this.closeBtn.setAttribute("aria-label", `Close ${baseName(path)}`);
    this.closeBtn.addEventListener("click", (e) => { e.stopPropagation(); closeDoc(this); });
    this.tab.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
    this.tab.addEventListener("auxclick", (e) => { if (e.button === 1) closeDoc(this); });
    this.tab.addEventListener("click", () => activateDoc(this));
    $("#doc-tabs").append(this.tab);
  }

  get currentState() { return this === active ? view.state : this.state; }

  setDirty(dirty) {
    if (dirty === this.dirty) return;
    this.dirty = dirty;
    this.tab.classList.toggle("dirty", dirty);
    if (this === active) updateStatus();
  }

  async save() {
    if (this.saving) return;
    const state = this.currentState;
    this.saving = true;
    try {
      const disk = await neel.statFile(this.path);
      if (disk.exists && disk.mtime !== this.mtime &&
          !confirm(`${this.path} changed on disk since it was opened. Overwrite it?`)) {
        return;
      }
      const stat = await neel.writeTextFile(this.path, state.doc.toJSON().join(this.eol), this.bom);
      this.mtime = stat.mtime;
      this.savedDoc = state.doc;
      this.setDirty(!this.currentState.doc.eq(this.savedDoc));
      notice(`Saved ${this.path}`);
    } catch (e) {
      notice(`Could not save ${this.path}: ${e.message}`, true);
    } finally {
      this.saving = false;
    }
  }
}

function extensionsFor(path) {
  return [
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
    keymap.of([
      { key: "Mod-s", run: () => { active?.save(); return true; }, preventDefault: true },
      ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap,
      indentWithTab,
    ]),
    theme,
    isNim(path) ? nimLanguage : [],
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

function activateDoc(doc) {
  if (active === doc) { view?.focus(); return; }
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
    view.focus();
  }
  markActiveInTree();
  updateStatus();
}

async function openFile(path) {
  const open = docs.get(path);
  if (open) { activateDoc(open); return open; }
  let file;
  try {
    file = await neel.readTextFile(path);
  } catch (e) {
    const why = {
      TooLargeError: "Too large to open",
      BinaryFileError: "Not a text file",
      PathError: "Refused",
    }[e.name] ?? "Could not open";
    notice(`${why}: ${e.message}`, true);
    return null;
  }
  if (docs.has(path)) { activateDoc(docs.get(path)); return docs.get(path); }  // opened twice at once
  const doc = new Doc(path, file);
  docs.set(path, doc);
  activateDoc(doc);
  return doc;
}

function closeDoc(doc) {
  if (doc.currentState.doc.eq(doc.savedDoc) === false &&
      !confirm(`${doc.path} has unsaved changes. Close it anyway?`)) {
    return;
  }
  const paths = [...docs.keys()];
  const i = paths.indexOf(doc.path);
  docs.delete(doc.path);
  doc.tab.remove();
  if (active === doc) {
    active = null;
    const next = docs.get(paths[i + 1]) ?? docs.get(paths[i - 1]) ?? null;
    activateDoc(next);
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
  $("#sb-path").textContent = active.path + (active.dirty ? " •" : "");
  $("#sb-info").textContent = [
    `Ln ${line.number}, Col ${head - line.from + 1}`,
    isNim(active.path) ? "Nim" : "Plain text",
    active.eol === "\r\n" ? "CRLF" : "LF",
    active.bom ? "UTF-8 BOM" : "UTF-8",
  ].join("   ");
}

// Ctrl+S outside the editor (tree or tabs focused) still saves, not the browser.
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    if (!e.target.closest?.(".cm-editor")) active?.save();
  }
});

window.addEventListener("beforeunload", (e) => {
  if ([...docs.values()].some((d) => !d.currentState.doc.eq(d.savedDoc))) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// --- file tree ---------------------------------------------------------------------

const expanded = new Set([""]);   // folder paths that are open

function treeRow(entry, depth) {
  const li = el("li");
  li.setAttribute("role", "treeitem");
  li.dataset.path = entry.path;
  const row = el("button", entry.isDir ? "row dir" : "row file");
  row.style.paddingLeft = `${8 + depth * 14}px`;
  row.title = entry.path;
  row.append(el("span", "caret", entry.isDir ? "›" : ""), el("span", "name", entry.name));
  li.append(row);
  if (entry.isDir) {
    li.setAttribute("aria-expanded", "false");
    const children = el("ul", "tree");
    children.setAttribute("role", "group");
    li.append(children);
    row.addEventListener("click", () => toggleDir(li, entry.path, depth));
    if (expanded.has(entry.path)) toggleDir(li, entry.path, depth, true);
  } else {
    row.addEventListener("click", () => openFile(entry.path));
  }
  return li;
}

async function fillDir(ul, path, depth) {
  let entries;
  try {
    entries = await neel.listDir(path);
  } catch (e) {
    ul.replaceChildren(el("li", "tree-error", e.message));
    return;
  }
  ul.replaceChildren(...entries.map((entry) => treeRow(entry, depth)));
  markActiveInTree();
}

async function toggleDir(li, path, depth, forceOpen = false) {
  const open = forceOpen || li.getAttribute("aria-expanded") !== "true";
  li.setAttribute("aria-expanded", String(open));
  if (open) {
    expanded.add(path);
    await fillDir($(":scope > ul", li), path, depth + 1);
  } else {
    expanded.delete(path);
    $(":scope > ul", li).replaceChildren();
  }
}

function markActiveInTree() {
  for (const row of document.querySelectorAll("#tree .row.active")) row.classList.remove("active");
  if (!active) return;
  const li = [...document.querySelectorAll("#tree li")].find((n) => n.dataset.path === active.path);
  $(":scope > .row", li ?? document.createElement("li"))?.classList.add("active");
}

function refreshTree() {
  return fillDir($("#tree"), "", 0);
}

$("#tree-refresh").addEventListener("click", refreshTree);

// --- startup -----------------------------------------------------------------------

(async () => {
  const root = await neel.workspaceRoot();
  $("#ws-name").textContent = root.split(/[\\/]/).filter(Boolean).pop() ?? root;
  $("#ws-name").title = root;
  $("#doc-host").hidden = true;
  await refreshTree();
})();

// For other parts of the page (e.g. clickable paths in chat, later).
window.nimiumEditor = { openFile, refreshTree };
