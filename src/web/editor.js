// editor.js - Nimium's file tree and editor (CodeMirror 6).
//
// One EditorView shows the active file; every open file keeps its own
// EditorState (document, selection, undo history) and is swapped in with
// `view.setState` (an empty state once the last tab closes, so the hidden
// view doesn't hold on to the closed file's text). Files go through the Nim
// procs in src/nimium/files.nim (`listDir`, `readTextFile`, `writeTextFile`,
// `statFile`), which take paths relative to the workspace and refuse
// anything that leaves it. Text files open up to 50 MB (`MAX_TEXT_SIZE`);
// saves over 8 MB go in chunks (see "saving big files"). Bigger workspace
// files open read-only in a viewer that loads only the lines on screen
// (bigview.js; see "files over 50 MB"). The open text tabs share a memory
// budget of about 500 MB, estimated from their sizes; a file that doesn't
// fit waits in a banner until tabs are closed (see "memory budget"). How it
// all fits together, and why: docs/memory.md. The tree can
// create, rename, move (drag and drop) and delete (to the Recycle Bin or
// Trash) through `createFile`, `createFolder`, `renameEntry` and `trashEntry`,
// and copy: Ctrl/Cmd+C and Ctrl/Cmd+V on rows, Duplicate, Copy Path and
// Copy Relative Path (`copyEntry`; files copied in Explorer / Finder paste
// too; see "copy and paste in the tree"). Ctrl/Cmd+Z in the tree undoes
// moves, renames and copies, newest first. Collapse All (every menu of the
// tree, Ctrl/Cmd+Shift+click in it) closes every folder. Its menu
// has Reveal in File Explorer / Finder (Open Containing Folder on Linux,
// `revealEntry`) and, for files, Open with Default App
// (`openWithDefaultApp`): the OS opens it as a double-click would, the same
// on every OS. A file that may run when opened (a program, a script) is
// opened only after a confirm; the server decides which ones those are
// (`runsWhenOpened` in src/nimium/shell.nim). The "Can't open" banner
// offers the same button for a workspace file the editor refuses (binary),
// so a PDF is one click from its app.
//
// Files from the OS (Chrome never gives their paths). Dropped on the tree
// they are copied in, in chunks (`uploadBegin`, `PUT /upload/<id>`,
// `uploadFinish`, `copyFolder`; see "copies from the OS"), with a copy box
// under the notices for progress and name clashes. One file dropped on the
// editor opens in a read-only tab backed by a File System Access handle,
// which saves back to the original once unlocked ("files dropped on the
// editor"). A file dropped anywhere else is refused, so Chrome never
// navigates away from Nimium; the chat (app.js) takes its own drops.
//
// The preview tab, as in VS Code: files opened while browsing (a click in
// the tree, quick open, find in files, problems, definitions, links in the
// chat and the Markdown preview) share one tab, named in italics, which an
// edit, Mod+S, a double-click on it, or a double-click / Enter on its file
// in the tree turns into a normal tab. `openFile(path, {preview})`,
// `reveal(..., {preview})` and `openExternal(..., {preview})` default to
// `preview: true` (see "the preview tab"). Tabs are dragged along the bar
// to move them (tabdrag.js); the preview tab stays last (see "moving tabs").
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
// Claude's edits are reviewed in the tabs (decided 2026-12-03): a file in
// review.js's list shows its changes against the file before Claude's
// edits (CodeMirror's unified merge view), with Keep and Undo on each
// change, a bar at the bottom of the editor (Keep / Undo file, all,
// previous / next change with Alt+F5 / Shift+Alt+F5 and file), and names
// in the tree and on tabs colored green (created) or amber (changed); see
// "reviewing Claude's edits".
//
// The chat (app.js) stays loosely coupled: it calls `window.nimiumEditor`
// and fires DOM events on `document`:
//   nimium:file-changed  {path}  Claude's Edit/Write/... tool changed a file
//                                 (absolute path); its tab reloads and its
//                                 folder in the tree is listed again.
//   nimium:turn-ended            a Claude turn finished (Bash may have changed
//                                 anything): every open file is re-checked
//                                 and the tree refreshed.
// The same check runs when the window gets focus, and a cheaper one every
// 2 s while the page is visible (see "changes on disk"). There is no refresh
// button. The other way round, Mod+L in a text tab or the viewer hands the
// chat "(Reference: <path>, lines: 12-30)" for the selection, or the whole
// file (`nimiumChat.addReferences`; see "references to the chat").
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
// nimsuggest answer pointed to or a chat named (links and tool cards in the
// chat open them the same way). External tabs start read-only; the lock on
// the tab unlocks them after a confirm. Alt+click adds a cursor.
// Ctrl+Space (every platform) opens a completion list (completion.js, nimsuggest
// `sug`), never by itself.
//
// Word wrap (Alt+Z anywhere, or Wrap in the status bar) is one switch for
// every tab: layout.js keeps it in layout.json and calls
// `nimiumEditor.setWrap(on)`, which reconfigures each doc's `wrapping`
// compartment (new docs get the current setting) and keeps the active view's
// top line in place. Wrapped rows start at the line's own indentation (see
// "word wrap").
//
// Ctrl+F (Cmd+F) in the editor opens the find/replace bar at the top of the
// editor: CodeMirror's search with Nimium's own compact panel (findpanel.js).
// Ctrl+G (every platform, as in VS Code) or Mod+Alt+G asks for a line
// (`gotoLine`), the same keys and prompt as the viewer's; next match is F3
// or Enter in the bar (Cmd+G on macOS too).
//
// Syntax colors come from languages.js: the language for the tab's file
// name (Nim, JavaScript, Python, ...; anything else is plain text), in the
// `language` compartment. The languages besides Nim load on first use, so a
// tab may show plain for a moment and then color (Doc.awaitLanguage).
//
// Markdown tabs (.md, .markdown) switch between source and a read-only
// preview with Ctrl+Shift+V (Cmd+Shift+V) or the eye button on the tab
// (mdpreview.js draws it over the editor; see "Markdown preview"), except
// over 1 MB (`MAX_MD_PREVIEW`).
//
// Images (png, jpg, gif, webp, avif, bmp, ico) open in a read-only image tab
// (imageview.js: fit, Ctrl/Cmd+wheel zoom, drag to pan, click for 100%),
// from the workspace or dropped from the OS. SVG tabs are text, with the
// same eye button and Mod+Shift+V switching to the rendered image (see
// "images").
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
  EditorState, EditorView, Compartment, StateEffect, keymap, lineNumbers, highlightActiveLine,
  highlightActiveLineGutter, highlightSpecialChars, drawSelection, dropCursor,
  rectangularSelection, crosshairCursor, defaultKeymap, history, historyKeymap,
  indentWithTab, syntaxHighlighting, indentOnInput, indentUnit,
  bracketMatching, search, searchKeymap, highlightSelectionMatches, closeBrackets,
  closeBracketsKeymap, setDiagnostics, lintGutter, Decoration, ViewPlugin,
  unifiedMergeView, acceptChunk, rejectChunk, getChunks, getOriginalDoc, goToNextChunk, goToPreviousChunk,
} from "./vendor/codemirror.js";
import { highlighter, languageForPath, loadedLanguage, loadLanguage } from "./languages.js";
import { definitionExtension, closeDefinition } from "./definition.js";
import { completionExtension } from "./completion.js";
import { createFindPanel } from "./findpanel.js";
import { setupQuickOpen } from "./quickopen.js";
import { setupPreview, isMarkdown } from "./mdpreview.js";
import {
  setupImageView, isRasterImage, isSvg, MAX_IMAGE_SIZE, workspaceImageUrl, formatSize,
} from "./imageview.js";
import { setupBigView } from "./bigview.js";
import { setupTabDrag } from "./tabdrag.js";
import "./review.js";   // window.nimiumReview: the files under review (see "reviewing Claude's edits")

const $ = (sel, root = document) => root.querySelector(sel);

// Go to line: the browser's prompt, as in the viewer (bigview.js), taking
// `line` or `line:col`. Not CodeMirror's gotoLine: its dialog lives in the
// tab's EditorState, and switching tabs while it was open threw ("Field is
// not present in this state") once the view had another tab's state.
function gotoLine(view) {
  const doc = view.state.doc;
  const here = doc.lineAt(view.state.selection.main.head).number;
  const answer = prompt(`Go to line (1 - ${doc.lines.toLocaleString()}):`, String(here));
  view.focus();
  const m = /^\s*(\d+)\s*(?::\s*(\d+))?\s*$/.exec(answer ?? "");
  if (!m) return true;
  const line = doc.line(Math.min(Math.max(Number(m[1]), 1), doc.lines));
  const pos = line.from + Math.min(Math.max(Number(m[2] ?? 1) - 1, 0), line.length);
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  return true;
}

// Names the UI uses for what differs on macOS: the key CodeMirror's "Mod-"
// means (hints in index.html are `.mod-key` spans) and where deletes go.
// userAgentData says "macOS", navigator.platform "MacIntel": match either case.
const PLATFORM = navigator.userAgentData?.platform ?? navigator.platform;
const IS_MAC = /mac|iphone|ipad/i.test(PLATFORM);
const IS_WIN = /^win/i.test(PLATFORM);
const MOD = IS_MAC ? "Cmd" : "Ctrl";
const BIN = IS_WIN ? "Recycle Bin" : "Trash";   // Windows; macOS, Linux
const REVEAL = IS_WIN ? "Reveal in File Explorer" : IS_MAC ? "Reveal in Finder" : "Open Containing Folder";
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

// The copy box: a notice that stays up while files dropped from the OS are
// copied (progress, Cancel) and while a name clash waits for an answer. It
// sits above the short-lived notice, which never moves it (#notices in
// style.css).
function showCopyBox(text, buttons, { rest = false } = {}) {
  $("#copy-text").textContent = text;
  $("#copy-bar").hidden = true;
  $("#copy-rest").hidden = !rest;
  $("#copy-rest input").checked = false;
  $("#copy-actions").replaceChildren(...buttons.map(([label, run]) => {
    const b = el("button", "", label);
    b.type = "button";
    b.addEventListener("click", run);
    return b;
  }));
  $("#copy-box").hidden = false;
}

// Updates the text and bar without replacing the buttons (a click on Cancel
// must not land on a button that was just swapped out). `fraction` null
// hides the bar.
function copyProgress(text, fraction = null) {
  $("#copy-text").textContent = text;
  $("#copy-bar").hidden = fraction === null;
  if (fraction !== null) $("#copy-bar > span").style.width = `${Math.round(fraction * 100)}%`;
}

function hideCopyBox() { $("#copy-box").hidden = true; }

// A file that cannot be opened (too large, binary, refused) gets a banner in
// the editor area that stays until it is dismissed. `openable`: a workspace
// file that exists, which gets Open with Default App.
let refusedPath = null;

function showRefusal(path, message, { openable = false } = {}) {
  refusedPath = openable ? path : null;
  $("#doc-refusal .refusal-title").textContent = `Can't open ${baseName(path)}`;
  $("#doc-refusal .refusal-msg").textContent = message;
  $("#doc-refusal .refusal-actions").hidden = !openable;
  $("#doc-refusal").hidden = false;
}
$("#doc-refusal .refusal-close").addEventListener("click", () => { $("#doc-refusal").hidden = true; });
$("#doc-refusal .refusal-open").addEventListener("click", async () => {
  if (refusedPath && await openWithDefaultApp(refusedPath)) $("#doc-refusal").hidden = true;
});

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
  // Claude's edits under review (see "reviewing Claude's edits"): added
  // lines green, deleted ones red, in the colors of --ok and --error.
  "&.cm-merge-b .cm-changedLine": { backgroundColor: "rgba(108, 199, 136, .12)" },
  "&.cm-merge-b .cm-changedText": { background: "rgba(108, 199, 136, .28)" },
  ".cm-deletedChunk": { backgroundColor: "rgba(229, 114, 122, .12)", position: "relative", paddingLeft: "6px" },
  ".cm-deletedChunk .cm-deletedText": { background: "rgba(229, 114, 122, .3)" },
  ".cm-deletedLine": { color: "#b9a3a6" },
  "&.cm-merge-b .cm-changedLineGutter": { background: "var(--ok)" },
  ".cm-deletedLineGutter": { background: "var(--error)" },
  "&.cm-merge-b .cm-content": { paddingBottom: "56px" },   // room for the bar at the bottom
  // At the right edge of what is on screen (`chunkButtonsPlace`), not of
  // the longest line, on the editor's background so text under them can't
  // show through.
  ".cm-deletedChunk .cm-chunkButtons": {
    top: "0", insetInlineEnd: "auto", left: "var(--review-right, 0px)", transform: "translateX(calc(-100% - 8px))",
    zIndex: "1", display: "flex", gap: "4px", padding: "0 0 0 4px", background: "var(--bg)", borderRadius: "4px",
  },
  ".cm-deletedChunk button.review-act": {
    fontFamily: "var(--sans)", fontSize: "11px", lineHeight: "16px", padding: "0 8px", margin: "1px 0",
    color: "var(--text)", background: "var(--bg-input)", border: "1px solid var(--border)", borderRadius: "4px",
  },
  ".cm-deletedChunk button.review-act:hover": { borderColor: "var(--muted)" },
  ".cm-deletedChunk button.review-keep": { color: "var(--accent-text)", background: "var(--ok)", borderColor: "var(--ok)" },
}, { dark: true });

// The wavy underline CodeMirror's lint theme uses, in our colors.
function squiggle(color) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="6" height="3">' +
    `<path d="m0 2.5 l2 -1.5 l1 0 l2 1.5 l1 0" stroke="${color}" fill="none" stroke-width=".8"/></svg>`;
  return `url('data:image/svg+xml;base64,${btoa(svg)}')`;
}

// --- documents ---------------------------------------------------------------------

const docs = new Map();   // path -> Doc
let active = null;        // the Doc in the view
let view = null;

// Tabs with a rendered view beside their source (the eye button).
const hasPreview = (path) => isMarkdown(path) || isSvg(path);
// The language that colors a doc (languages.js), swapped when it arrives
// (the languages besides Nim load on first use) or a rename changes it.
const language = new Compartment();
const readOnly = new Compartment();   // external tabs, until unlocked
const wrapping = new Compartment();   // word wrap, the same for every doc (setWrap)
const reviewing = new Compartment();  // the merge view while the file is under review
// Marks the transaction of a reload from disk (loadFromDisk): the one doc
// change that doesn't pin the preview tab (see "the preview tab").
const fromDisk = StateEffect.define();

const SVG_NS = "http://www.w3.org/2000/svg";
const LOCK_PATHS = {
  closed: "M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v7h-9z",
  open: "M4.5 7V5a3.5 3.5 0 0 1 6.9-.8M3.5 7h9v7h-9z",
};

class Doc {
  // `external`: {file, display} for a file outside the workspace; `path` is
  // then its absolute path. A file dropped on the editor from the OS has
  // `external.dropped` (see "files dropped on the editor"): `path` is then
  // only a key, and the file is read and written through `external.handle`.
  // `image`: {size, url} for an image tab (see "images"): no text, always
  // read-only; `url` is the object URL of a dropped image (null for the
  // workspace's, which come from the server). `big`: {size, mtime, lines,
  // bom} for a file over MAX_TEXT_SIZE, shown in the viewer (see "files over
  // 50 MB"): no text here either, always read-only.
  constructor(path, file, external = null, image = null, big = null) {
    this.path = path;
    this.external = external;
    this.image = image;
    this.big = big;
    this.viewState = null;    // the image viewer's or big viewer's position while another tab shows
    this.locked = external !== null || image !== null || big !== null;
    this.bom = file.bom;
    this.eol = file.text.includes("\r\n") ? "\r\n" : "\n";
    this.mtime = file.mtime;
    this.scrollTop = 0;
    this.saving = false;
    this.checking = false;    // a disk check is running (see checkDoc)
    this.recheck = false;     // ... and another was asked for meanwhile
    this.recheckLoud = false; // ... by a check that may ask (not the timed one)
    this.missing = false;     // deleted on disk (reported once)
    this.review = null;       // {rev, created, length}: the baseline shown (see "reviewing Claude's edits")
    this.reviewFetch = null;  // {rev, promise}: the baseline being fetched
    this.state = EditorState.create({ doc: file.text, extensions: extensionsFor(path, this.locked) });
    if (!image && !big) this.awaitLanguage();
    const known = problemsFor(path);
    if (known.length) this.state = this.state.update(setDiagnostics(this.state, toDiagnostics(this.state, known))).state;
    this.savedDoc = this.state.doc;
    this.dirty = false;

    this.tab = el("div", "doc-tab");
    this.tab.setAttribute("role", "tab");
    this.tab.append(this.nameEl = el("span", "name"), this.closeBtn = el("button", "close", "×"));
    this.closeBtn.title = "Close";
    if (external || big) {
      this.tab.classList.add(external ? "external" : "big");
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
    this.preview = false;     // a Markdown tab showing its preview (see "Markdown preview")
    this.previewScroll = 0;
    this.previewBtn = null;
    this.showPreviewButton();
    this.closeBtn.addEventListener("click", (e) => { e.stopPropagation(); closeDoc(this); });
    this.tab.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
    this.tab.addEventListener("auxclick", (e) => { if (e.button === 1) closeDoc(this); });
    this.tab.addEventListener("click", () => activateDoc(this));
    this.tab.addEventListener("dblclick", (e) => { if (!e.target.closest("button")) pinDoc(this); });
    $("#doc-tabs").append(this.tab);
  }

  get currentState() { return this === active ? view.state : this.state; }

  isDirty() { return !this.currentState.doc.eq(this.savedDoc); }

  // The name to show: workspace path, or the short name of an external file.
  get label() { return this.external ? this.external.display : this.path; }

  get dropped() { return this.external?.dropped === true; }

  stat() {
    if (this.dropped) return statDropped(this.external);
    return this.external ? neel.statExternalFile(this.path) : neel.statFile(this.path);
  }
  read() {
    if (this.dropped) return readDropped(this.external);
    return this.external ? neel.readExternalFile(this.path) : neel.readTextFile(this.path);
  }
  write(text, bom) {
    if (this.dropped) return writeDropped(this.external, text, bom);
    // Up to 3 bytes per UTF-16 unit: only text this long can pass the limit.
    if (text.length * 3 > CHUNKED_SAVE_SIZE) {
      const bytes = new Blob([bom ? "﻿" : "", text]);
      if (bytes.size > CHUNKED_SAVE_SIZE) return saveInChunks(this.path, bytes, this.external !== null);
    }
    return this.external ? neel.writeExternalFile(this.path, text, bom)
                         : neel.writeTextFile(this.path, text, bom);
  }

  // The Markdown preview is off for big files (MAX_MD_PREVIEW).
  canPreview() {
    if (this.image || this.big || !hasPreview(this.path)) return false;
    return !isMarkdown(this.path) || this.currentState.doc.length <= MAX_MD_PREVIEW;
  }

  showLock() {
    this.lockPath.setAttribute("d", this.locked ? LOCK_PATHS.closed : LOCK_PATHS.open);
    this.lockBtn.classList.toggle("unlocked", !this.locked);
    const where = this.dropped ? "dropped from your file manager" : "outside the workspace";
    const what = this.big ? "Read-only: over 50 MB, shown in the viewer."
      : this.image ? `Read-only (${where}).`
      : this.locked ? `Read-only (${where}). Click to edit.` : "Editable. Click to make read-only again.";
    this.lockBtn.title = what;
    this.lockBtn.setAttribute("aria-label", what);
  }

  async toggleLock() {
    if (this.image) { notice(`${this.label} is an image: it can only be viewed.`); return; }
    if (this.big) { notice(`${baseName(this.label)} is over 50 MB: it can only be viewed.`); return; }
    if (this.locked && this.dropped) {
      // Chrome's own prompt ("Allow 127.0.0.1 to edit ...?") is the confirm.
      // It needs the click's user activation, so nothing may come before it.
      const handle = this.external.handle;
      if (!handle?.requestPermission) {
        notice(`${this.label} can only be viewed: the browser gave no way to save it back.`, true);
        return;
      }
      let granted = false;
      try {
        granted = (await handle.requestPermission({ mode: "readwrite" })) === "granted";
      } catch (e) {
        notice(`Could not get permission to edit ${this.label}: ${e.message}`, true);
        return;
      }
      if (!granted) { notice(`Chrome didn't allow editing ${this.label}; it stays read-only.`); return; }
    } else if (this.locked && !confirm(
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
    this.tab.title = this.dropped ? `${this.label} (dropped from your file manager)` : this.path;
    this.nameEl.textContent = baseName(this.label);
    this.closeBtn.setAttribute("aria-label", `Close ${baseName(this.label)}`);
  }

  // The preview button, on Markdown and SVG tabs only (not big Markdown).
  showPreviewButton() {
    if (!this.canPreview()) {
      this.previewBtn?.remove();
      this.previewBtn = null;
      return;
    }
    if (this.previewBtn) return;
    const btn = this.previewBtn = el("button", "doc-preview-btn");
    btn.type = "button";
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const eye = document.createElementNS(SVG_NS, "path");
    eye.setAttribute("d", "M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Zm6.5 2a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z");
    svg.append(eye);
    btn.append(svg);
    btn.addEventListener("mousedown", (e) => e.preventDefault());   // keep the focus where it is
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this !== active) activateDoc(this);
      setPreview(this, !this.preview);
    });
    this.closeBtn.before(btn);
    this.showPreviewState();
  }

  showPreviewState() {
    this.tab.classList.toggle("previewing", this.preview);
    if (!this.previewBtn) return;
    const what = this.preview ? `Show the source (${MOD}+Shift+V)` : `Preview (${MOD}+Shift+V)`;
    this.previewBtn.title = what;
    this.previewBtn.setAttribute("aria-label", what.replace(/ \(.*\)$/, ""));
    this.previewBtn.setAttribute("aria-pressed", String(this.preview));
  }

  // A language that isn't loaded yet (extensionsFor left it out) colors the
  // doc once it is, if the doc still has that language then.
  awaitLanguage() {
    const lang = languageForPath(this.path);
    if (!lang || loadedLanguage(lang)) return;
    loadLanguage(lang).then((ready) => {
      if (ready && languageForPath(this.path) === lang) this.apply({ effects: language.reconfigure(ready) });
    });
  }

  // After a rename on disk: new path, title and (maybe) language.
  setPath(path) {
    const oldLang = languageForPath(this.path);
    if (this.preview && (isSvg(path) !== isSvg(this.path) || !hasPreview(path))) setPreview(this, false);
    this.path = path;
    this.showPath();
    this.showPreviewButton();
    if (this.image && this === active) imgView.refresh();   // the URL has the path
    if (languageForPath(path) !== oldLang && !this.image && !this.big) {
      this.apply({ effects: language.reconfigure(languageOf(path)) });
      this.awaitLanguage();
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
    pinDoc(this);
    if (this.saving || this.image || this.big) return;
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

// --- saving big files ---
// A save over CHUNKED_SAVE_SIZE bytes doesn't go as one JSON string
// (`writeTextFile`, about 75-100 ms per MB, and over the WebSocket's message
// limit at about 45 MB). The file's bytes, BOM included, go in CHUNK slices
// to `PUT /upload/<id>` (the route copies from the OS use), and `saveFinish`
// puts them in place of the file on the server (files.nim, "chunked
// saves"), returning the new stat as `writeTextFile` does. A save cut off
// midway leaves the file as it was. Files dropped on the editor save
// through their handle, whatever their size.

const CHUNKED_SAVE_SIZE = 8 * 1024 * 1024;

async function saveInChunks(path, bytes, external) {
  const id = await neel.saveBegin(path, bytes.size, external);
  try {
    for (let off = 0; off < bytes.size; off += CHUNK) {
      const res = await fetch(`/upload/${id}?offset=${off}`, { method: "PUT", body: bytes.slice(off, off + CHUNK) });
      if (!res.ok) throw new Error((await res.text()) || `${res.status} ${res.statusText}`);
    }
  } catch (e) {
    neel.uploadCancel(id).catch(() => {});
    throw e;
  }
  return neel.saveFinish(id);
}

// --- word wrap ---------------------------------------------------------------------
// CodeMirror's lineWrapping, plus a hanging indent: each line's wrapped rows
// start under its first non-blank character, as in VS Code. A line decoration
// moves the whole line right by its indentation (padding-left, on top of
// CodeMirror's own 6px) and its first row back (a negative text-indent).
// Lines that indent with tabs are left alone: CSS tab stops count from the
// moved edge. Only the visible lines are decorated. CodeMirror measures
// positions from the DOM, so clicks, the cursor, selections, underlines and
// popups follow the wrapped rows; Home/End and Up/Down already move along
// visible rows (defaultKeymap).

let wrapOn = false;

const indentDecos = new Map();   // columns -> line decoration
function indentDeco(cols) {
  let deco = indentDecos.get(cols);
  if (!deco) {
    deco = Decoration.line({ attributes: { style: `padding-left: calc(${cols}ch + 6px); text-indent: -${cols}ch` } });
    indentDecos.set(cols, deco);
  }
  return deco;
}

function hangingIndents(view) {
  const decos = [];
  const doc = view.state.doc;
  let next = 0;   // first position not yet looked at (ranges may share a line)
  for (const { from, to } of view.visibleRanges) {
    for (let pos = Math.max(from, next); pos <= to;) {
      const line = doc.lineAt(pos);
      const indent = /^ */.exec(line.text)[0].length;
      if (indent > 0 && indent < line.length && line.text[indent] !== "\t") {
        decos.push(indentDeco(indent).range(line.from));
      }
      pos = next = line.to + 1;
    }
  }
  return Decoration.set(decos);
}

const hangingIndent = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = hangingIndents(view); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = hangingIndents(u.view); }
}, { decorations: (plugin) => plugin.decorations });

const wrapExtension = () => (wrapOn ? [EditorView.lineWrapping, hangingIndent] : []);

// Every open doc follows; the active view keeps its top line where it was.
function setWrap(on) {
  if (on === wrapOn) return;
  wrapOn = on;
  for (const doc of docs.values()) {
    if (doc === active) view.dispatch({ effects: [wrapping.reconfigure(wrapExtension()), view.scrollSnapshot()] });
    else doc.apply({ effects: wrapping.reconfigure(wrapExtension()) });
  }
}

// --- references to the chat ---
// Mod+L (Cmd+L / Ctrl+L) in a text tab or the viewer adds
// "(Reference: <path>, lines: 12-30)" to the chat's message box
// (`nimiumChat.addReferences`, app.js), one per selection, so Claude reads
// those lines itself; with nothing selected, the whole file (decided
// 2026-12-02). A selection that ends at the very start of a line leaves
// that line out. Workspace files go by their relative path (the chat runs
// in the workspace), files outside it by their absolute one. Unsaved
// changes are saved first, so the lines are those on disk; if the save
// doesn't happen (read-only, a declined overwrite, an error) nothing is
// added. A file dropped on the editor has no path Nimium knows. CodeMirror
// leaves Mod+L free (its select line is Alt+L, Ctrl+L on macOS); the key
// is taken from Chrome (the address bar) only with the focus in the editor.

function lineSpan(from, to) {
  return from === to ? `line: ${from}` : `lines: ${from}-${to}`;
}

async function referenceToChat() {
  const doc = active;
  if (!doc || doc.image || doc.preview) return;
  if (doc.dropped) {
    notice(`Nimium doesn't know where ${doc.label} is on disk. Drop it on the chat to reference it.`, true);
    return;
  }
  if (!doc.big && doc.isDirty()) {
    await doc.save();
    if (doc.isDirty() || doc !== active) return;
  }
  const spans = [];
  if (doc.big) {
    const lines = bigView.selectedLines();
    if (lines) spans.push(lineSpan(...lines));
  } else {
    const state = view.state;
    for (const r of state.selection.ranges) {
      if (r.empty) continue;
      const first = state.doc.lineAt(r.from);
      const end = state.doc.lineAt(r.to);
      const last = end.number > first.number && r.to === end.from ? end.number - 1 : end.number;
      const span = lineSpan(first.number, last);
      if (spans.at(-1) !== span) spans.push(span);
    }
  }
  const refs = spans.length ? spans.map((lines) => ({ path: doc.path, lines })) : [{ path: doc.path }];
  window.nimiumChat?.addReferences(refs);
}

// For the definition popup and completion: the active doc's path and whether it has unsaved
// text; null for files nimsuggest can't read.
const definitionOptions = {
  context: () => (active && !active.dropped && /\.nims?$/i.test(active.path)
    ? { path: active.path, dirty: active.isDirty() } : null),
  open: (s) => (s.path ? reveal(s.path, s.line, s.col) : openExternal(s.file, s.display, s.line, s.col)),
};

// The path's language if it is loaded, else none for now (Doc.awaitLanguage).
function languageOf(path) {
  const lang = languageForPath(path);
  return (lang && loadedLanguage(lang)) || [];
}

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
    syntaxHighlighting(highlighter),
    bracketMatching(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true, createPanel: createFindPanel }),
    keymap.of([
      { key: "Mod-s", run: () => { active?.save(); return true; }, preventDefault: true },
      // Go to line: Ctrl+G on every platform (as in VS Code), ahead of the
      // search keymap's Mod+G (next match), which stays Cmd+G on macOS and in
      // the find bar; Mod+Alt+G too, in place of CodeMirror's own.
      { key: "Ctrl-g", run: gotoLine, preventDefault: true },
      { key: "Mod-Alt-g", run: gotoLine, preventDefault: true },
      { key: "Mod-l", run: () => { referenceToChat(); return true; }, preventDefault: true },
      // Next / previous change under review, as in VS Code.
      { key: "Alt-F5", run: goToNextChunk, preventDefault: true },
      { key: "Shift-Alt-F5", run: goToPreviousChunk, preventDefault: true },
      ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap,
      indentWithTab,
    ]),
    theme,
    language.of(languageOf(path)),
    wrapping.of(wrapExtension()),
    reviewing.of([]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && active) active.setDirty(!u.state.doc.eq(active.savedDoc));
      // An edit pins the preview tab; a reload from disk doesn't.
      if (u.docChanged && active === previewTab &&
          u.transactions.some((tr) => tr.docChanged && !tr.effects.some((e) => e.is(fromDisk)))) {
        pinDoc(active);
      }
      if (u.docChanged && active?.preview) {
        if (isSvg(active.path)) imgView.refresh(SVG_REFRESH_MS); else preview.refresh();
      }
      if (u.docChanged || u.selectionSet) updateStatus();
    }),
  ];
}

function ensureView() {
  if (view) return view;
  view = new EditorView({ parent: $("#doc-host") });
  return view;
}

// What a doc shows: "source" (CodeMirror), "md" (the Markdown preview),
// "image" (the image viewer: image tabs, and SVG tabs in preview) or "big"
// (the viewer for files over 50 MB).
function modeOf(doc) {
  if (doc.big) return "big";
  if (doc.image) return "image";
  if (!doc.preview) return "source";
  return isSvg(doc.path) ? "image" : "md";
}

function focusDoc(doc) {
  const mode = modeOf(doc);
  if (mode === "image") imgView.focus();
  else if (mode === "big") bigView.focus();
  else if (mode === "md") preview.focus();
  else view?.focus();
}

// `focus`: move keyboard focus into the editor (everything but a single
// click in the tree, which keeps it on the tree row).
function activateDoc(doc, focus = true) {
  closeDefinition();
  if (active === doc && doc) {
    followInTree(doc);
    if (focus) focusDoc(doc);
    return;
  }
  if (active) {
    active.state = view.state;
    active.scrollTop = view.scrollDOM.scrollTop;   // laid out under the preview too
    const was = modeOf(active);
    if (was === "md") active.previewScroll = preview.scrollTop;
    if (was === "image") active.viewState = imgView.state ?? active.viewState;
    if (was === "big") active.viewState = bigView.state ?? active.viewState;
    active.tab.classList.remove("active");
    active.tab.setAttribute("aria-selected", "false");
  }
  active = doc;
  const hasDoc = doc !== null;
  const mode = hasDoc ? modeOf(doc) : null;
  $("#doc-empty").hidden = hasDoc;
  $("#doc-host").hidden = !hasDoc;
  $("#doc-host").classList.toggle("md-previewing", mode === "md");
  $("#doc-host").classList.toggle("img-viewing", mode === "image");
  $("#doc-host").classList.toggle("big-viewing", mode === "big");
  if (mode !== "md") preview.hide();
  if (mode !== "image") imgView.hide();
  if (mode !== "big") bigView.hide();
  if (hasDoc) {
    ensureView().setState(doc.state);
    doc.tab.classList.add("active");
    doc.tab.setAttribute("aria-selected", "true");
    doc.tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    requestAnimationFrame(() => { view.scrollDOM.scrollTop = doc.scrollTop; });
    if (mode === "md") preview.show(previewSource(doc), doc.previewScroll);
    if (mode === "image") imgView.show(imageSource(doc), doc.viewState);
    if (mode === "big") bigView.show(bigSource(doc), doc.viewState);
    if (focus) focusDoc(doc);
  } else if (view) {
    // The last tab closed: the hidden view would keep its text (about 3x the
    // file's size) until the next file opens.
    view.setState(EditorState.create());
  }
  if (hasDoc) followInTree(doc); else markActiveInTree();
  updateStatus();
}

// A plain wheel over the tab bar scrolls it sideways, as in VS Code (app.js
// does the same for the chat's). Sideways deltas (trackpads) and
// Ctrl/Cmd+wheel are left to the browser.
$("#doc-tabs").addEventListener("wheel", (e) => {
  const bar = e.currentTarget;
  if (e.deltaX || !e.deltaY || e.ctrlKey || e.metaKey || bar.scrollWidth <= bar.clientWidth) return;
  const before = bar.scrollLeft;
  bar.scrollLeft += e.deltaMode === 1 ? e.deltaY * 20 : e.deltaY;   // 1: lines (Firefox)
  if (bar.scrollLeft !== before) e.preventDefault();
}, { passive: false });

// --- the preview tab ---
// As in VS Code: browsing files (a click in the tree, quick open, find in
// files, problems, definitions, links in the chat and the Markdown preview)
// shows them in one preview tab, its name in italics, instead of a tab
// each. Opening another file as a preview replaces the file in that tab,
// in the same place in the tab bar; the old file's tab state is dropped.
// The tab becomes a normal one (`pinDoc`) on an edit (any doc change but a
// reload from disk: `fromDisk`), on Mod+S, on a double-click on the tab,
// and when its file is opened with `preview: false` (a double-click or
// Enter in the tree, a new file). Nothing else pins it: not scrolling, not
// a click or the cursor in its text, not the focus, not find, not the
// Markdown / SVG preview switch. A file that is already open just shows its
// tab, whichever kind it is. Files dropped on the editor from the OS open
// in a normal tab. Edits pin, so the preview tab never holds unsaved text;
// if it did, it would be pinned rather than replaced. Not kept across page
// reloads (no tab is).

let previewTab = null;   // the Doc in the preview tab, or null

function pinDoc(doc) {
  if (!doc || doc !== previewTab) return;
  previewTab = null;
  doc.tab.classList.remove("preview-tab");
}

// Puts a newly made doc into `docs`: as the preview tab (`preview`),
// replacing the file there if there is one, else as a normal tab, last but
// for the preview tab (see "moving tabs").
function addDoc(doc, preview) {
  if (preview && previewTab?.isDirty()) pinDoc(previewTab);
  const old = preview ? previewTab : null;
  if (old) {
    old.tab.replaceWith(doc.tab);
    docs.delete(old.path);
    if (old.image?.url) URL.revokeObjectURL(old.image.url);
  } else if (!preview && previewTab) {
    previewTab.tab.before(doc.tab);
  }
  docs.set(doc.path, doc);
  syncDocOrder();
  if (preview) {
    previewTab = doc;
    doc.tab.classList.add("preview-tab");
  }
}

// --- moving tabs ---
// Tabs are dragged along the bar (tabdrag.js). The preview tab always stays
// last: new tabs open before it and tabs dropped past it land before it
// (decided 2026-12-02). Dragging the preview tab itself pins it where it's
// dropped. `docs` keeps the bar's order, which closing a tab relies on (the
// next tab to the right becomes active). Tabs aren't kept across reloads, so
// neither is their order.

// Puts `docs` in the order of the tabs in the bar.
function syncDocOrder() {
  const place = new Map([...$("#doc-tabs").children].map((t, i) => [t, i]));
  const order = [...docs.values()].sort((a, b) => (place.get(a.tab) ?? 1e9) - (place.get(b.tab) ?? 1e9));
  docs.clear();
  for (const d of order) docs.set(d.path, d);
}

setupTabDrag($("#doc-tabs"), {
  selector: ".doc-tab",
  fixedEnd: () => previewTab?.tab ?? null,
  onMove(tab) {
    const doc = [...docs.values()].find((d) => d.tab === tab);
    if (!doc) return;
    pinDoc(doc);
    syncDocOrder();
    activateDoc(doc);
  },
});

// Shows a file that is already open; `preview: false` pins its tab.
function showOpen(doc, focus, preview) {
  if (!preview) pinDoc(doc);
  activateDoc(doc, focus);
  return doc;
}

// --- memory budget ---
// Every open text tab keeps its whole file in the page, at about 3x the
// file's size (measured 2026-11-30: V8 keeps each line as its own string,
// at 2 bytes per character once the text has any non-ASCII character).
// Chrome doesn't report a page's memory reliably, so the budget is that
// estimate (`docCost`, from the text's length) over the open text tabs;
// image tabs aren't counted. The status bar shows it from MEMORY_SHOWN on,
// amber from MEMORY_AMBER. A file that would take it past MEMORY_BUDGET
// doesn't open: a banner names it, with the biggest open tabs and a Close
// button each (closing a tab with unsaved changes still asks), and the
// file opens by itself once there is room; × gives up on it. Files under
// ALWAYS_ROOM always open, and opening into the preview tab counts the
// file it replaces as freed. Nothing is ever closed without the user.

const MB = 1e6;
const COST_PER_CHAR = 3;
const MEMORY_SHOWN = 100 * MB;
const MEMORY_AMBER = 400 * MB;
const MEMORY_BUDGET = 500 * MB;
const ALWAYS_ROOM = 1 * MB;

// A reviewed tab holds its baseline too (see "reviewing Claude's edits").
const docCost = (doc) => (doc.image || doc.big ? 0
  : (doc.currentState.doc.length + (doc.review?.length ?? 0)) * COST_PER_CHAR);
const megabytes = (n) => `${Math.round(n / MB)} MB`;

function memoryUsed() {
  let n = 0;
  for (const doc of docs.values()) n += docCost(doc);
  return n;
}

// The estimate once a file costing `cost` opened, as the preview tab or not.
function memoryWith(cost, preview) {
  const freed = preview && previewTab && !previewTab.isDirty() ? docCost(previewTab) : 0;
  return memoryUsed() - freed + cost;
}

let waiting = null;   // {name, cost, preview, open}: the file the banner holds

// Whether a file may open now; if not, the banner holds it and calls
// `open` once there is room. `size`: its size in bytes, or a function that
// gets it (asked only when the budget is close enough to matter).
async function haveRoom(name, preview, size, open) {
  if (memoryUsed() + MAX_TEXT_SIZE * COST_PER_CHAR <= MEMORY_BUDGET) return true;   // anything fits
  if (typeof size === "function") {
    try { size = (await size()).size; } catch { return true; }   // the read says what's wrong
  }
  if (size < ALWAYS_ROOM || size > MAX_TEXT_SIZE) return true;   // small, or the viewer's
  const cost = size * COST_PER_CHAR;
  if (memoryWith(cost, preview) <= MEMORY_BUDGET) return true;
  waiting = { name, cost, preview, open };
  showRoom();
  return false;
}

function showRoom() {
  const room = $("#doc-room");
  room.querySelector(".refusal-title").textContent = `Not enough room for ${baseName(waiting.name)}`;
  room.querySelector(".refusal-msg").textContent =
    `Opening it would bring the open files to about ${megabytes(memoryWith(waiting.cost, waiting.preview))} ` +
    `(the limit is ${megabytes(MEMORY_BUDGET)}). Close some of these and it opens:`;
  const big = [...docs.values()].filter((d) => docCost(d) >= ALWAYS_ROOM)
    .sort((a, b) => docCost(b) - docCost(a)).slice(0, 5);
  room.querySelector(".room-list").replaceChildren(...big.map((doc) => {
    const close = el("button", "", "Close");
    close.type = "button";
    close.addEventListener("click", () => closeDoc(doc, false, false));
    const li = el("li");
    li.append(el("span", "room-name", baseName(doc.label) + (doc.isDirty() ? " •" : "")),
              el("span", "room-size", megabytes(docCost(doc))), close);
    li.title = doc.label;
    return li;
  }));
  room.hidden = false;
}

function hideRoom() {
  waiting = null;
  $("#doc-room").hidden = true;
}
$("#doc-room .refusal-close").addEventListener("click", hideRoom);

// After a tab closed: open the waiting file if it fits now.
function roomChanged() {
  if (!waiting) return;
  if (memoryWith(waiting.cost, waiting.preview) > MEMORY_BUDGET) { showRoom(); return; }
  const { open } = waiting;
  hideRoom();
  open();
}

function showMemory() {
  const used = memoryUsed();
  const sb = $("#sb-memory");
  sb.hidden = used < MEMORY_SHOWN;
  if (sb.hidden) return;
  sb.textContent = `~${megabytes(used)} in tabs`;
  sb.classList.toggle("amber", used >= MEMORY_AMBER);
  sb.title = `Estimated memory of the open files (about ${COST_PER_CHAR}× their size). ` +
    `Files stop opening at ${megabytes(MEMORY_BUDGET)}.`;
}

// Opens a workspace file, or shows its tab if it is open. `preview` (the
// default): in the preview tab (see above); false: in a tab of its own.
async function openFile(path, { focus = true, preview = true } = {}) {
  const open = docs.get(path);
  if (open) return showOpen(open, focus, preview);
  if (isRasterImage(path)) return openImage(path, focus, preview);
  if (!await haveRoom(path, preview, () => neel.statFile(path), () => openFile(path, { focus, preview }))) {
    return null;
  }
  let file;
  try {
    file = await neel.readTextFile(path);
  } catch (e) {
    if (e.name === "TooLargeError") return openBig(path, focus, preview);
    showRefusal(path, e.message, { openable: e.name === "BinaryFileError" });
    return null;
  }
  if (docs.has(path)) return showOpen(docs.get(path), focus, preview);  // opened twice at once
  const doc = new Doc(path, file);
  addDoc(doc, preview);
  activateDoc(doc, focus);
  syncReview(doc);
  return doc;
}

function closeDoc(doc, force = false, focus = true) {
  if (!force && doc.isDirty() &&
      !confirm(`${doc.label} has unsaved changes. Close it anyway?`)) {
    return;
  }
  const paths = [...docs.keys()];
  const i = paths.indexOf(doc.path);
  if (doc === previewTab) previewTab = null;
  docs.delete(doc.path);
  doc.tab.remove();
  if (doc.image?.url) URL.revokeObjectURL(doc.image.url);
  if (active === doc) {
    active = null;
    const next = docs.get(paths[i + 1]) ?? docs.get(paths[i - 1]) ?? null;
    activateDoc(next, focus);
  }
  showMemory();
  roomChanged();
}

function updateStatus() {
  showMemory();
  showReviewBar();
  if (!active || !view) {
    $("#sb-path").textContent = "";
    $("#sb-info").textContent = "";
    return;
  }
  const state = view.state;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  $("#sb-path").textContent = active.label + (active.dirty ? " •" : "");
  $("#sb-path").title = active.dropped ? active.tab.title : active.external ? active.path : "";
  // The image viewer's size and zoom: "1920×1080 · 150%".
  const info = modeOf(active) === "image" ? imgView.info() : null;
  const pixels = info ? [`${info.width}×${info.height}`] : [];
  const zoom = info ? [`${Math.round(info.scale * 100)}%`] : [];
  if (active.image) {
    $("#sb-info").textContent = [...pixels, formatSize(active.image.size), ...zoom].join(" · ");
    return;
  }
  if (active.big) {
    const at = bigView.info();
    $("#sb-info").textContent = [
      "Read-only (over 50 MB)",
      `Ln ${at.line.toLocaleString()} of ${at.lines.toLocaleString()}`,
      formatSize(active.big.size),
      active.big.bom ? "UTF-8 BOM" : "UTF-8",
    ].join("   ");
    return;
  }
  $("#sb-info").textContent = [
    ...(active.external ? [active.locked ? "Read-only"
      : active.dropped ? "Editing the original file" : "Editing outside the workspace"] : []),
    active.preview ? ["Preview", ...pixels, ...zoom].join(" · ") : `Ln ${line.number}, Col ${head - line.from + 1}`,
    languageForPath(active.path)?.name ?? "Plain text",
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
// with `toLine` (this line or a later one) the text up to `toCol` on that
// line, or to its end (a `toLine` before `line` selects nothing). `find`
// is a text to select the first match of instead (a chat's tool card,
// app.js: the edit's new text); not found, the cursor goes to `line`, or
// stays where it was when `line` is null. The viewer for files
// over 50 MB takes neither `toLine` nor `find`. `focus: false` opens the
// file but leaves the keyboard focus where it is (find in files,
// search.js). `preview` as for openFile (default true).
async function reveal(path, line, col = 1, { toCol, toLine, find, focus = true, preview = true } = {}) {
  goTo(await openFile(findDoc(path)?.path ?? path, { focus, preview }), line, col, { toCol, toLine, find, focus });
}

function goTo(doc, line, col = 1, { toCol, toLine, find, focus = true } = {}) {
  if (!doc || doc !== active || doc.image) return;
  if (doc.big) {
    if (line == null) return;
    bigView.goTo(line, col, toLine >= line ? null : toCol);
    if (focus) bigView.focus();
    return;
  }
  let pos, head;
  const at = find ? view.state.sliceDoc().indexOf(find) : -1;
  if (at >= 0) {
    pos = at;
    head = at + find.length;
  } else if (line != null) {
    pos = offsetOf(view.state, line, col);
    if (toLine >= line) {
      const last = view.state.doc.line(Math.min(toLine, view.state.doc.lines));
      head = toCol ? offsetOf(view.state, last.number, toCol) : last.to;
    } else {
      head = toCol ? offsetOf(view.state, line, toCol) : pos;
    }
  } else {
    return;
  }
  if (doc.preview) setPreview(doc, false);
  view.dispatch({ selection: { anchor: pos, head } });
  if (focus) view.focus();
  // After activateDoc's frame, which restores the tab's old scroll position.
  requestAnimationFrame(() => {
    if (doc === active) view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  });
}

// Opens a file outside the workspace that nimsuggest pointed to or a chat
// named, read-only, at a 1-based line and nim column (a null line keeps an
// open tab's place). `display` is its short name. `toLine` and `find` as
// for reveal; `preview` as for openFile (default true).
async function openExternal(file, display, line, col = 1, { toLine, find, preview = true } = {}) {
  let doc = docs.get(file);
  if (!doc) {
    const retry = () => openExternal(file, display, line, col, { toLine, find, preview });
    if (!await haveRoom(display, preview, () => neel.statExternalFile(file), retry)) return;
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
      addDoc(doc, preview);
    }
  }
  if (!preview) pinDoc(doc);
  activateDoc(doc);
  if (line != null || find) goTo(doc, line, col, { toLine, find });
}

// --- Markdown preview --------------------------------------------------------------
// A Markdown tab shows its source or its preview (mdpreview.js draws it in
// #md-preview, which lies over the editor in #doc-host): Mod+Shift+V with
// the focus in the editor area, or the eye button on the tab. Each tab
// keeps its mode; new tabs open on the source. The EditorView keeps the
// doc's state underneath, laid out but invisible (`.md-previewing`), so
// reloads from disk reach it, the preview renders again, and the editor
// keeps its scroll position (CodeMirror loses it under display: none).
// Going to the preview lands on the cursor's block; going back lands on the
// preview's top block if it was scrolled, or on a double-clicked word.
// Anything that reveals a line (find in files, problems, a `#L12` link)
// switches back to the source.

// The preview renders the whole document as DOM: Markdown tabs over this
// many characters have no eye button, and Mod+Shift+V only says why.
// Measured 2026-11-30 (Windows 11, README-style text): 1.7 s at 1 MB, 4 s
// at 2 MB, 6 s at 4 MB.
const MAX_MD_PREVIEW = 1024 * 1024;

const preview = setupPreview({
  pane: $("#md-preview"),
  open: openFromPreview,
  showFolder: showInTree,
  onDoubleClick: (line, end, word) => setPreview(active, false, { line, end, word }),
  notice,
});

// What the preview renders: the doc's text and its folder in the workspace
// (null outside it: no links or images to resolve).
function previewSource(doc) {
  return {
    text: () => doc.currentState.doc.toString(),
    get dir() { return doc.external ? null : parentOf(doc.path); },
  };
}

// The source line to show at the top of the preview, and its height in
// the editor: the cursor's line if it is on screen, else the top line.
function cursorSync() {
  const state = view.state;
  const head = state.selection.main.head;
  const box = view.scrollDOM.getBoundingClientRect();
  const c = view.coordsAtPos(head);
  if (c && c.top >= box.top && c.bottom <= box.bottom) {
    return { line: state.doc.lineAt(head).number, y: c.top - box.top };
  }
  const block = view.lineBlockAtHeight(box.top - view.documentTop);
  return { line: state.doc.lineAt(block.from).number, y: 0 };
}

// Switches `doc` between source and preview. `at` ({line, end, word}, from
// a double-click): select `word` in those source lines, else go to `line`.
function setPreview(doc, on, at = null) {
  if (!doc || doc.image || doc.big || doc.preview === on || (on && !doc.canPreview())) return;
  if (doc !== active) {
    doc.preview = on;
    doc.showPreviewState();
    return;
  }
  closeDefinition();
  if (isSvg(doc.path)) { setSvgPreview(doc, on); return; }
  if (on) {
    const sync = cursorSync();
    doc.preview = true;
    $("#doc-host").classList.add("md-previewing");
    preview.show(previewSource(doc));
    preview.scrollToLine(sync.line, sync.y);
    preview.focus();
  } else {
    const top = !at && preview.userScrolled ? preview.topLine() : null;
    doc.preview = false;
    preview.hide();
    $("#doc-host").classList.remove("md-previewing");
    const lines = view.state.doc.lines;
    const lineAt = (n) => view.state.doc.line(Math.min(Math.max(n, 1), lines));
    if (at) {
      const first = lineAt(at.line), last = lineAt(Math.max(at.end, at.line));
      let anchor = first.from, head = first.from;
      if (at.word) {
        const text = view.state.sliceDoc(first.from, last.to);
        const word = at.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const m = new RegExp(`(?<![\\p{L}\\p{N}_])${word}(?![\\p{L}\\p{N}_])`, "u").exec(text) ??
          new RegExp(word, "u").exec(text);
        if (m) { anchor = first.from + m.index; head = anchor + m[0].length; }
      }
      view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
    } else if (top !== null) {
      view.dispatch({ effects: EditorView.scrollIntoView(lineAt(top).from, { y: "start" }) });
    }
    view.focus();
  }
  doc.showPreviewState();
  updateStatus();
}

// Mod+Shift+V (Cmd on macOS, Ctrl elsewhere), only on a Markdown tab and
// only with the focus in the editor area (or nowhere), so the chat's box
// keeps Chrome's paste-as-plain-text. Caught before CodeMirror.
window.addEventListener("keydown", (e) => {
  const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || !e.shiftKey || e.altKey || e.key.toLowerCase() !== "v") return;
  if (!active || active.image || active.big || !hasPreview(active.path)) return;
  const focus = document.activeElement;
  if (focus && focus !== document.body && !$("#docs").contains(focus)) return;
  if (focus?.closest?.("#terminals")) return;   // a terminal's own key (terminal.js)
  e.preventDefault();
  e.stopPropagation();
  if (!active.preview && !active.canPreview()) {
    notice(`${baseName(active.label)} is too big to preview (over ${mib(MAX_MD_PREVIEW)}).`);
    return;
  }
  setPreview(active, !active.preview);
}, true);

// Mod+A with the focus in the editor area (or nowhere) selects the active
// file only, never the page with the tree and the chat (decided
// 2026-11-30): its text in a source tab (CodeMirror's own select all, also
// when the focus is on the tab bar), the rendered document in a Markdown
// preview. Image tabs and SVG previews select nothing. The viewer for files
// over 50 MB only holds the lines on screen, so it selects nothing and says
// why. Inputs (find bars, a rename box) keep their own select all, and a
// terminal in the bottom panel its Ctrl+A (the shell's).
window.addEventListener("keydown", (e) => {
  const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.shiftKey || e.altKey || e.key.toLowerCase() !== "a") return;
  const focus = document.activeElement;
  if (focus && focus !== document.body && !$("#docs").contains(focus)) return;
  if (focus?.closest?.("#terminals")) return;
  if (focus?.matches?.("input, textarea, select")) return;
  if (active && !active.image && !active.big && !active.preview && focus?.closest?.(".cm-content")) return;
  e.preventDefault();
  e.stopPropagation();
  if (!active || active.image) return;
  if (active.big) {
    notice(`${baseName(active.label)} is over 50 MB: select all isn't available, as the viewer only holds the lines on screen.`);
    return;
  }
  if (active.preview) {
    if (isMarkdown(active.path)) preview.selectAll();
    return;
  }
  view.focus();
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
}, true);

// A workspace file a preview link points to: at `line`, or (another
// Markdown file) in its own preview, at `anchor`.
async function openFromPreview(rel, { line = null, anchor = null } = {}) {
  const doc = await openFile(rel);
  if (!doc) return;
  if (line) { goTo(doc, line, 1); return; }
  if (!isMarkdown(rel)) return;
  setPreview(doc, true);
  if (anchor) preview.scrollToAnchor(anchor);
}

// A workspace folder a preview link points to: opened and selected in the
// tree ("" is the workspace itself), with the tree shown.
async function showInTree(rel) {
  window.nimiumLayout?.showPanel("files");
  if ($("#files").classList.contains("finding")) $("#find-close").click();   // find in files hides the tree
  if (rel) await expandTo(rel);
  select(rel || null);
  const row = rowOf(rel) ?? $("#tree .row");
  row?.scrollIntoView({ block: "nearest" });
  row?.focus();
}

// --- images ------------------------------------------------------------------------
// imageview.js draws #img-view over the editor in #doc-host, as the
// Markdown preview does (`.img-viewing` hides CodeMirror, which keeps the
// doc's state underneath). Two kinds of tab use it:
//   - Image tabs (`doc.image`): a raster image by its extension
//     (`isRasterImage`), checked here with `statFile` (exists, a file, at
//     most MAX_IMAGE_SIZE, else the refusal banner) and then loaded from
//     `GET /workspace/<path>?v=<mtime>`; dropped from the OS, from an object
//     URL of the File (revoked on close). Their EditorState is an empty
//     locked doc that never shows, so everything that walks the tabs
//     (dirty checks, renames, wrap) works unchanged. No save, no reveal at
//     a line. The disk check stats them like text tabs (`reloadImage`):
//     a new mtime loads the image again, keeping the zoom if its size in
//     pixels is the same. A rename keeps the tab (the URL follows the path).
//   - SVG tabs in preview: the text, unsaved edits included, as a blob URL
//     (`imageSource`), rendered again SVG_REFRESH_MS after each change.
// Each tab keeps its zoom and scroll (`viewState`) while another shows.
// The status bar shows the size in pixels, the file size and the zoom.

const SVG_REFRESH_MS = 150;

const imgView = setupImageView({
  pane: $("#img-view"),
  onChange: () => { if (active && modeOf(active) === "image") updateStatus(); },
});

// What the viewer loads for `doc` (see imageview.js's `show`).
function imageSource(doc) {
  if (doc.image) {
    return { name: doc.label, owned: false, url: () => doc.image.url ?? workspaceImageUrl(doc.path, doc.mtime) };
  }
  return {
    name: doc.label,
    owned: true,
    vector: true,
    url: () => URL.createObjectURL(new Blob([doc.currentState.doc.toString()], { type: "image/svg+xml" })),
  };
}

async function openImage(path, focus, preview) {
  let stat;
  try {
    stat = await neel.statFile(path);
  } catch (e) {
    showRefusal(path, e.message);
    return null;
  }
  const problem = !stat.exists ? `No such file: ${path}`
    : stat.isDir ? `${path} is a folder.`
    : stat.size > MAX_IMAGE_SIZE ? `${path} is ${mib(stat.size)}. Images over ${mib(MAX_IMAGE_SIZE)} aren't supported.`
    : null;
  if (problem) { showRefusal(path, problem, { openable: stat.exists && !stat.isDir }); return null; }
  if (docs.has(path)) return showOpen(docs.get(path), focus, preview);  // opened twice at once
  const doc = new Doc(path, { text: "", bom: false, mtime: stat.mtime }, null, { size: stat.size, url: null });
  addDoc(doc, preview);
  activateDoc(doc, focus);
  return doc;
}

// The image file changed on disk (`stat` is its new state): load it again.
async function reloadImage(doc, stat) {
  if (doc.dropped) {
    const file = await currentFile(doc.external);
    if (docs.get(doc.path) !== doc) return;
    URL.revokeObjectURL(doc.image.url);
    doc.image.url = URL.createObjectURL(file);
  }
  doc.mtime = stat.mtime;
  doc.image.size = stat.size;
  if (doc === active) { imgView.refresh(); updateStatus(); }
}

// An SVG tab between its source and the rendered image.
function setSvgPreview(doc, on) {
  doc.preview = on;
  if (on) {
    $("#doc-host").classList.add("img-viewing");
    imgView.show(imageSource(doc), doc.viewState);
    imgView.focus();
  } else {
    doc.viewState = imgView.state ?? doc.viewState;
    imgView.hide();
    $("#doc-host").classList.remove("img-viewing");
    view.focus();
  }
  doc.showPreviewState();
  updateStatus();
}

// --- files over 50 MB ----------------------------------------------------------------
// A workspace file over MAX_TEXT_SIZE (readTextFile says TooLargeError)
// opens in the viewer (bigview.js), read-only, with the lock on its tab (no
// unlock): `bigOpen` indexes its lines on the server and the viewer asks
// for the ones on screen. Like an image tab it carries an empty locked
// EditorState that never shows, so dirty checks, wrap, problems, find and
// the like pass it by; it can be the preview tab, has no Markdown / SVG
// preview, and costs nothing in the memory budget. The disk check stats it
// like any tab; a new mtime calls `bigOpen` again (the server's index
// catches up) and hands the viewer the new size (`reloadBig`). Files
// outside the workspace and files dropped from the OS over 50 MB stay
// refused (decided 2026-11-30).

const bigView = setupBigView({
  pane: $("#big-view"),
  onChange: () => { if (active?.big) updateStatus(); },
  onReference: () => { if (active?.big) referenceToChat(); },
});

// What the viewer reads for `doc`: the path follows renames.
function bigSource(doc) {
  return {
    path: () => doc.path,
    get info() { return doc.big; },
    set info(info) { doc.big = info; doc.mtime = info.mtime; },
  };
}

async function openBig(path, focus, preview) {
  let info;
  try {
    info = await neel.bigOpen(path);
  } catch (e) {
    showRefusal(path, e.message, { openable: e.name === "BinaryFileError" });
    return null;
  }
  if (docs.has(path)) return showOpen(docs.get(path), focus, preview);  // opened twice at once
  const doc = new Doc(path, { text: "", bom: info.bom, mtime: info.mtime }, null, null, info);
  addDoc(doc, preview);
  activateDoc(doc, focus);
  return doc;
}

// The file changed on disk: the server's index catches up.
async function reloadBig(doc) {
  const info = await neel.bigOpen(doc.path);
  if (docs.get(doc.path) !== doc) return;
  doc.mtime = info.mtime;
  const same = info.size === doc.big.size && info.mtime === doc.big.mtime;
  doc.big = info;
  if (doc === active && !same) bigView.refresh(info);
  if (doc === active) updateStatus();
}

// --- files dropped on the editor ---------------------------------------------------
// One file dragged from Explorer / Finder onto the editor opens in a tab of
// its own and is not copied into the workspace. Chrome never tells the page
// where it lives, but `getAsFileSystemHandle` (File System Access API) gives
// a handle to it: the tab reads and re-reads the file through it, and once
// the lock is clicked and Chrome's own prompt allowed writing, Ctrl/Cmd+S
// saves back to the original. Without a handle (other browsers) the tab only
// shows the text as dropped. The server knows no path for it, so there is no
// nim check, definition popup or completion there. Several files, or a
// folder, are refused: the tree is where they get copied in.

const MAX_TEXT_SIZE = 50 * 1024 * 1024;   // files.nim's MaxTextFileSize
let droppedCount = 0;

const mib = (n) => `${(n / 1048576).toFixed(1).replace(/\.0$/, "")} MiB`;

// The same rules as `readTextAt` in files.nim, for a File.
async function readDroppedFile(file) {
  if (file.size > MAX_TEXT_SIZE) {
    throw new Error(`${file.name} is ${mib(file.size)}. Files over ${mib(MAX_TEXT_SIZE)} aren't supported yet.`);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.includes(0)) throw new Error(`${file.name} looks like a binary file. Only text files can be opened.`);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${file.name} is not UTF-8 text. Only UTF-8 files can be opened.`);
  }
  const bom = text.startsWith("﻿");
  return { text: bom ? text.slice(1) : text, bom, size: file.size, mtime: file.lastModified / 1000 };
}

// `ext.handle` when there is one; else the File as dropped (a snapshot).
async function currentFile(ext) { return ext.handle ? ext.handle.getFile() : ext.file; }

async function statDropped(ext) {
  try {
    const f = await currentFile(ext);
    return { exists: true, isDir: false, size: f.size, mtime: f.lastModified / 1000 };
  } catch (e) {
    if (e.name === "NotFoundError") return { exists: false, isDir: false, size: 0, mtime: 0 };
    throw e;
  }
}

async function readDropped(ext) { return readDroppedFile(await currentFile(ext)); }

async function writeDropped(ext, text, bom) {
  const w = await ext.handle.createWritable();
  try {
    await w.write((bom ? "﻿" : "") + text);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
  return statDropped(ext);
}

const isOsDrag = (e) => !dragged && (e.dataTransfer?.types.includes("Files") ?? false);

// Opens the one file of a drop. Everything is taken from the DataTransfer
// before the first await: Chrome empties it when the drop handler returns.
function openDropped(dt) {
  const items = [...dt.items].filter((i) => i.kind === "file");
  const entry = items.length === 1 ? items[0].webkitGetAsEntry?.() : null;
  if (items.length !== 1 || entry?.isDirectory) {
    notice("Drop one file at a time on the editor. To copy files or folders into the workspace, drop them on the file tree.", true);
    return;
  }
  const file = items[0].getAsFile();
  const handlePromise = items[0].getAsFileSystemHandle?.() ?? Promise.resolve(null);
  if (!file) return;
  (async () => {
    const handle = await handlePromise.catch(() => null);
    for (const doc of docs.values()) {
      if (doc.dropped && handle && doc.external.handle &&
          await doc.external.handle.isSameEntry(handle).catch(() => false)) {
        activateDoc(doc);
        checkDoc(doc);
        return;
      }
    }
    const key = `//dropped/${++droppedCount}/${file.name}`;
    if (isRasterImage(file.name)) {
      const doc = new Doc(key, { text: "", bom: false, mtime: file.lastModified / 1000 },
        { display: file.name, dropped: true, handle, file },
        { size: file.size, url: URL.createObjectURL(file) });
      addDoc(doc, false);
      activateDoc(doc);
      return;
    }
    const openText = async () => {
      let text;
      try {
        text = await readDroppedFile(file);
      } catch (e) {
        showRefusal(file.name, e.message);
        return;
      }
      const doc = new Doc(key, text, { display: file.name, dropped: true, handle, file });
      addDoc(doc, false);
      activateDoc(doc);
    };
    if (await haveRoom(file.name, false, file.size, openText)) await openText();
  })();
}

// Capturing on the editor area, so CodeMirror (which would paste the file's
// text in) never sees a file drop. Text dragged within the editor is not
// "Files" and goes on to CodeMirror as before.
$("#docs").addEventListener("dragover", (e) => {
  if (!isOsDrag(e)) return;
  e.preventDefault();
  e.stopPropagation();
  e.dataTransfer.dropEffect = "copy";
}, true);
$("#docs").addEventListener("drop", (e) => {
  if (!isOsDrag(e)) return;
  e.preventDefault();
  e.stopPropagation();
  openDropped(e.dataTransfer);
}, true);

// Anywhere else a file dropped from the OS would make Chrome open it in
// place of Nimium. Places that take drops (the tree, the editor, the chat)
// call preventDefault first; everywhere else the drop is refused.
document.addEventListener("dragover", (e) => {
  if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "none";
});
document.addEventListener("drop", (e) => {
  if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
});

// --- file tree ---------------------------------------------------------------------

const expanded = new Set([""]);   // folder paths that are open
let selected = "";                // the tree row last clicked (where "new" goes)
let editing = null;               // the inline name input, while one is open

const findLi = (path) =>
  [...document.querySelectorAll("#tree li[data-path]")].find((n) => n.dataset.path === path);

async function treeRow(entry, depth, stamps) {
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
      await fillDir(children, entry.path, depth + 1, stamps);
    }
  } else {
    // A click opens the file in the preview tab and leaves focus on the row
    // (so F2 / Del work); a double-click (or Enter, see the tree's keydown)
    // keeps it open in a normal tab and moves on into the editor. Safari
    // doesn't focus buttons on click, hence row.focus().
    row.addEventListener("click", () => {
      select(entry.path);
      row.focus();
      openFile(entry.path, { focus: false });
    });
    row.addEventListener("dblclick", () => openFile(entry.path, { preview: false }));
  }
  return li;
}

// Each shown folder's modified time as of its listing (`listDir`); the disk
// check ("changes on disk") re-lists a folder when its time changes.
const folderStamps = new Map();

// Lists a folder into `ul`, including its open subfolders, and swaps the rows
// in at once (no flicker, and the tree keeps its scroll position). A row
// that had keyboard focus gets it back (a refresh runs whenever the window
// gets focus, often right after a click on a row). Subfolders are filled
// into new, not yet shown lists, passing `stamps` down; only the outermost
// call touches the page, and not while a name is being edited inline (the
// rows would be replaced under the input). Its folder times are kept only
// when its rows went in, so the disk check catches anything that was skipped.
async function fillDir(ul, path, depth, stamps = null) {
  const outermost = !stamps;
  stamps ??= new Map();
  let listing;
  try {
    listing = await neel.listDir(path);
  } catch (e) {
    if (outermost && editing) return;
    ul.replaceChildren(el("li", "tree-error", e.message));
    // Not watched until a refresh lists it again (focus, a turn's end).
    if (outermost) folderStamps.delete(path); else stamps.set(path, null);
    return;
  }
  stamps.set(path, listing.mtime);
  const rows = await Promise.all(listing.entries.map((entry) => treeRow(entry, depth, stamps)));
  if (outermost && editing) return;
  const focused = ul.contains(document.activeElement) && document.activeElement.matches(".row")
    ? document.activeElement.closest("li[data-path]").dataset.path : null;
  ul.replaceChildren(...rows);
  if (!outermost) return;
  for (const [p, mtime] of stamps) {
    if (mtime === null) folderStamps.delete(p); else folderStamps.set(p, mtime);
  }
  if (focused !== null) rowOf(focused)?.focus({ preventScroll: true });
  markActiveInTree();
  markReviewInTree();
}

// The list an open folder's rows go in ("" is the tree itself), and the
// depth of those rows; null if the folder isn't open or its row isn't shown.
function folderList(path) {
  if (path === "") return { ul: $("#tree"), depth: 0 };
  const li = findLi(path);
  if (!li || !expanded.has(path)) return null;
  li.setAttribute("aria-expanded", "true");
  return { ul: $(":scope > ul", li), depth: Number(li.dataset.depth) + 1 };
}

// Every folder whose entries are on screen.
function shownFolders() {
  return ["", ...[...document.querySelectorAll('#tree li[data-dir][aria-expanded="true"]')]
    .map((li) => li.dataset.path)];
}

async function toggleDir(li) {
  const path = li.dataset.path;
  const open = li.getAttribute("aria-expanded") !== "true";
  li.setAttribute("aria-expanded", String(open));
  if (open) {
    expanded.add(path);
    await refreshTree([path]);
  } else {
    expanded.delete(path);
    $(":scope > ul", li).replaceChildren();
  }
}

// Collapse All (the tree's menu, Ctrl/Cmd+Shift+click in the tree): every
// folder closes and none is remembered as open, so opening one later opens
// only that one (a click that closes a folder keeps what was open inside it).
// The selection and a focused row move up to their top-level row, the only
// one still shown. A refresh already running was listed with the folders
// open and would put them back, so one more is queued behind it.
function collapseAll() {
  if (editing) return;
  const focusedLi = $("#tree").contains(document.activeElement)
    ? document.activeElement.closest("li[data-path]") : null;
  expanded.clear();
  expanded.add("");
  for (const li of document.querySelectorAll('#tree li[data-dir][aria-expanded="true"]')) {
    li.setAttribute("aria-expanded", "false");
    $(":scope > ul", li).replaceChildren();
  }
  const top = (p) => { while (parentOf(p)) p = parentOf(p); return p; };
  selected = top(selected);
  markActiveInTree();
  if (focusedLi && !focusedLi.isConnected) rowOf(top(focusedLi.dataset.path))?.focus({ preventScroll: true });
  rowOf(selected)?.scrollIntoView({ block: "nearest" });
  if (treeRun) refreshTree();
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

// The tree follows the active tab, as VS Code's auto reveal does: whenever
// a tab is activated (a click on it, the preview tab changing files, quick
// open, a search result, a chat link...) its file becomes the tree's
// selection, the folders above it open, and its row scrolls into view if it
// is off screen. Never takes the focus, never shows a folded tree. Only on
// activation: a folder collapsed afterwards stays collapsed (the disk check
// keeps `expanded` as it is). Files outside the workspace have no row, so
// the tree is left alone for them.
async function followInTree(doc) {
  if (doc.external) { markActiveInTree(); return; }
  selected = doc.path;
  const folder = parentOf(doc.path);
  const closed = [];
  for (let p = folder; p; p = parentOf(p)) if (!expanded.has(p)) closed.push(p);
  markActiveInTree();
  if (closed.length) {
    await expandTo(folder);
    if (active !== doc) return;   // another tab came up meanwhile
    markActiveInTree();
  }
  rowOf(doc.path)?.scrollIntoView({ block: "nearest" });
}

// Tree refreshes run one at a time. A request made while one runs is queued
// and runs right after it (never dropped: the running one may have read the
// folder before the change it was asked for), and the promise every caller
// gets settles once the queue is empty, so the tree shows what was on disk
// after the call. Requests in the queue merge: the whole tree, or a set of
// folders (only the outermost of them are listed, since a listing includes
// the open folders below it).
let treeRun = null;            // the running refreshes, until the queue is empty
let wantWholeTree = false;
const wantFolders = new Set();

// Re-lists the whole tree, or only `folders` (open ones; others are
// skipped), keeping open folders open. Skipped while a name is being edited
// inline.
function refreshTree(folders = null) {
  if (editing) return Promise.resolve();
  if (folders) for (const f of folders) wantFolders.add(f);
  else wantWholeTree = true;
  treeRun ??= runTreeRefreshes();
  return treeRun;
}

async function runTreeRefreshes() {
  await null;   // treeRun is set before anything below runs
  try {
    while ((wantWholeTree || wantFolders.size) && !editing) {
      const whole = wantWholeTree;
      const folders = [...wantFolders];
      wantWholeTree = false;
      wantFolders.clear();
      if (whole) {
        await fillDir($("#tree"), "", 0);
        continue;
      }
      const outer = folders.filter((f) => !folders.some((g) => g !== f && (g === "" || isUnder(f, g))));
      for (const f of outer) {
        const list = folderList(f);
        if (list) await fillDir(list.ul, f, list.depth);
      }
    }
  } finally {
    // In the same step as the loop's last check, so a request made after
    // it starts a new run instead of joining one that is ending.
    treeRun = null;
  }
}

// Opens `path` and every folder above it.
async function expandTo(path) {
  for (let p = path; p; p = parentOf(p)) expanded.add(p);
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
  await treeRun;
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
    if (!isDir) await openFile(entry.path, { preview: false });
  } catch (e) {
    notice(`Could not create ${rel}: ${e.message}`, true);
  }
}

// `copied`: naming a fresh duplicate, which Ctrl/Cmd+Z then removes in one
// step (the copy's undo step follows the rename; no step of its own).
async function startRename(path, { copied = false } = {}) {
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
  if (to && !copied) remember(path, to);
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
  // Copies to undo and the tree's clipboard follow too.
  for (const step of undoSteps) if (step.copy) step.copy = moved(step.copy);
  if (treeClip) treeClip.path = moved(treeClip.path);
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
  if (!await trashPath(path, "delete")) { rowOf(path)?.focus(); return; }
  const rows = visible();
  if (index >= 0 && rows.length) rows[Math.min(index, rows.length - 1)].focus();
  notice(`Moved ${path} to the ${BIN}`);
}

// Moves `path` to the Recycle Bin / Trash without asking, closes its tabs
// and refreshes the tree. False (after a notice) if it failed.
async function trashPath(path, what) {
  try {
    await neel.trashEntry(path);
  } catch (e) {
    notice(`Could not ${what} ${path}: ${e.message}`, true);
    return false;
  }
  document.dispatchEvent(new CustomEvent("nimium:path-deleted", { detail: { path } }));
  // Listed again: a click opens the file and Del may follow before it has.
  for (const doc of [...docs.values()].filter((d) => isUnder(d.path, path))) closeDoc(doc, true, false);
  for (const p of [...expanded]) if (isUnder(p, path)) expanded.delete(p);
  if (isUnder(selected, path)) selected = parentOf(path);
  if (treeClip && isUnder(treeClip.path, path)) treeClip = null;
  for (let i = undoSteps.length; i--;) if (undoSteps[i].copy && isUnder(undoSteps[i].copy, path)) undoSteps.splice(i, 1);
  await refreshTree();
  return true;
}

// Opens Explorer / Finder / the Linux file manager with the entry selected
// (`revealEntry`, src/nimium/shell.nim), for dragging it elsewhere from there.
async function revealPath(path) {
  try {
    await neel.revealEntry(path);
  } catch (e) {
    notice(`Could not show ${path}: ${e.message}`, true);
  }
}

// Hands a workspace file to the OS's default app (`openWithDefaultApp`,
// src/nimium/shell.nim). The server says when the file may run when opened;
// then it asks here first. True once the OS has it.
async function openWithDefaultApp(path) {
  try {
    if (await neel.openWithDefaultApp(path, false)) return true;
    if (!confirm(`${baseName(path)} may run as a program when opened with its default app.\n\nOpen it anyway?`)) {
      return false;
    }
    return await neel.openWithDefaultApp(path, true);
  } catch (e) {
    notice(`Could not open ${path}: ${e.message}`, true);
    return false;
  }
}

// --- context menu ---

const menu = $("#tree-menu");

function showMenu(x, y, entry) {
  const folder = entry ? (entry.isDir ? entry.path : parentOf(entry.path)) : "";
  const items = [
    ["New File…", () => startCreate(false, folder)],
    ["New Folder…", () => startCreate(true, folder)],
    null,
  ];
  if (entry) items.push(["Copy", () => copyToTree(entry), KEYS.copy]);
  if (treeClip) items.push([`Paste ${baseName(treeClip.path)}`, () => pasteInto(folder), KEYS.paste]);
  if (entry) {
    items.push(["Duplicate", () => duplicate(entry)],
      null,
      ["Copy Path", () => copyPath(entry.path, false), KEYS.copyPath],
      ["Copy Relative Path", () => copyPath(entry.path, true), KEYS.copyRel],
      null,
      ["Rename…", () => startRename(entry.path), IS_MAC ? "↩" : "F2"],
      ["Delete", () => deletePath(entry.path, entry.isDir), IS_MAC ? "⌘⌫" : "Del"],
      null);
    if (!entry.isDir) items.push(["Open with Default App", () => openWithDefaultApp(entry.path)]);
    items.push([REVEAL, () => revealPath(entry.path)]);
  }
  items.push(null, ["Collapse All", () => {
    collapseAll();
    rowOf(selected)?.focus({ preventScroll: true });   // as Escape does
  }, KEYS.collapseAll]);
  // No separator at the end or twice in a row (the empty tree's menu).
  const shown = items.filter((item, i) => item || (i < items.length - 1 && items[i + 1]));
  menu.replaceChildren(...shown.map((item) => {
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

// Ctrl+Shift+click (Cmd+Shift+click on macOS, where Ctrl+click is a right
// click) anywhere in the tree, on a row or below them: Collapse All. Caught
// on the way down, so the row under the pointer neither opens nor toggles.
$("#tree").addEventListener("click", (e) => {
  const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || !e.shiftKey || e.altKey || e.button !== 0 || editing) return;
  e.preventDefault();
  e.stopPropagation();
  collapseAll();
}, { capture: true });

// F2 renames, Delete (or Cmd+Backspace on macOS, as in Finder) deletes the
// focused row; the menu key opens the menu. Enter on a file opens it in the
// editor with the focus (a button's Enter would click it, which keeps the
// focus on the row; Space still does that). On macOS Enter renames instead
// and Cmd+Down opens, as in Finder and VS Code: Touch Bar Macs have no F2
// without fn. These keys only reach rows, so in the editor Del deletes text
// as usual.
$("#tree").addEventListener("keydown", (e) => {
  const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const modOnly = mod && !e.shiftKey && !e.altKey;
  if (modOnly && e.key.toLowerCase() === "z") {
    e.preventDefault();
    undoTree();
    return;
  }
  const li = e.target.closest?.("li[data-path]");
  if (!li || !e.target.matches(".row")) return;
  const entry = { path: li.dataset.path, isDir: "dir" in li.dataset };
  const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
  // Copy and paste (see "copy and paste in the tree"). Alt+C types "ç" on
  // macOS, so the path keys also go by the key's place (`code`).
  if (modOnly && e.key.toLowerCase() === "c") {
    e.preventDefault();
    copyToTree(entry);
    return;
  }
  if (modOnly && e.key.toLowerCase() === "v") {
    pasteKey(entry.isDir ? entry.path : parentOf(entry.path));   // no preventDefault: the paste event follows
    return;
  }
  const isC = e.code === "KeyC" || e.key.toLowerCase() === "c";
  if (isC && e.altKey &&
      (IS_MAC ? e.metaKey && !e.ctrlKey && !e.shiftKey : e.shiftKey && !e.ctrlKey && !e.metaKey)) {
    e.preventDefault();
    copyPath(entry.path, false);
    return;
  }
  if (isC && e.altKey && e.shiftKey && mod) {
    e.preventDefault();
    copyPath(entry.path, true);
    return;
  }
  const openKey = IS_MAC
    ? e.key === "ArrowDown" && e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey
    : e.key === "Enter" && plain;
  if (openKey && !entry.isDir) {
    e.preventDefault();
    select(entry.path);
    openFile(entry.path, { preview: false });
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
// below). Files and folders dragged in from the OS land the same way, as
// copies (see "copies from the OS" below); they are never refused. A row
// dropped on the chat adds "(Reference: <path>)" to its message box instead
// (app.js, "files dropped on the chat"); the tree sees no drop then.

const DRAG_TYPE = "application/x-nimium-path";
const OPEN_DELAY = 600;   // ms over a closed folder before it opens
let dragged = null;       // {path, isDir} while a row is dragged
let openTimer = 0;
let openTarget = null;    // the closed folder's li waiting to open

function startDrag(e, entry) {
  if (editing) { e.preventDefault(); return; }
  dragged = { path: entry.path, isDir: entry.isDir };
  // The chat (app.js) reads this on a drop for its "(Reference: <path>)":
  // the workspace-relative path, a folder's ending in "/". copyMove: the
  // tree moves, the chat copies.
  e.dataTransfer.setData(DRAG_TYPE, entry.isDir ? `${entry.path}/` : entry.path);
  e.dataTransfer.effectAllowed = "copyMove";
  hideMenu();
}

// The folder ("" = top level) a drop on `target` lands in.
function folderAt(target) {
  const li = target?.closest?.("li[data-path]");
  return !li ? "" : "dir" in li.dataset ? li.dataset.path : parentOf(li.dataset.path);
}

// The folder a drop on `target` moves the dragged row into, or null if it
// would move nothing or is not allowed.
function dropFolderAt(target) {
  const folder = folderAt(target);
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
    if (closed.isConnected) toggleDir(closed);
  }, OPEN_DELAY);
}

function endDrag() {
  dragged = null;
  outlineDrop(null);
  openLater(null);
}

$("#tree").addEventListener("dragover", (e) => {
  const os = isOsDrag(e);
  if (!os && (!dragged || !e.dataTransfer.types.includes(DRAG_TYPE))) return;
  const folder = os ? folderAt(e.target) : dropFolderAt(e.target);
  outlineDrop(folder);
  openLater(folder === null ? null : e.target);
  if (folder === null) return;   // not accepted: the "not allowed" cursor
  e.preventDefault();
  e.dataTransfer.dropEffect = os ? "copy" : "move";
});

// Also when a drag from the OS is cancelled (Escape) over the tree.
$("#tree").addEventListener("dragleave", (e) => {
  if (!$("#tree").contains(e.relatedTarget)) { outlineDrop(null); openLater(null); }
});

$("#tree").addEventListener("drop", async (e) => {
  if (isOsDrag(e)) {
    e.preventDefault();
    const folder = folderAt(e.target);
    const entries = droppedEntries(e.dataTransfer);   // before any await
    outlineDrop(null);
    openLater(null);
    copyIn(entries, folder);
    return;
  }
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

// --- copies from the OS ---
// Chrome gives a dropped file's name and contents, never its path, so a drop
// from Explorer / Finder is always a copy; the original stays where it was.
// Each file goes in CHUNK slices to `PUT /upload/<id>` (nimium.nim) into a
// temp file that the server renames into place at the end, so there is no
// size cap and an interrupted copy leaves nothing under the real name. A
// dropped folder merges into one of the same name. A name that is taken
// stops the copy until the copy box gets an answer: Replace (files only),
// Skip or Keep both (`foo (2).nim`, named by the server), and "Do this for
// the rest" when more files follow. One copy runs at a time. Copies are not
// undone by Ctrl/Cmd+Z (Delete removes them like any file).

const CHUNK = 8 * 1024 * 1024;   // nimium.nim's ChunkSize
let copying = null;              // the running copy job

// The dropped entries (FileSystemEntry), read at once: the DataTransfer is
// emptied when the drop handler returns. Where Chrome gives no entry, a
// stand-in with the same `file()` call.
function droppedEntries(dt) {
  const out = [];
  for (const item of dt.items) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry) { out.push(entry); continue; }
    const file = item.getAsFile();
    if (file) out.push({ isFile: true, isDirectory: false, name: file.name, blob: file, file: (ok) => ok(file) });
  }
  return out;
}

const fileOf = (entry) => new Promise((ok, fail) => entry.file(ok, fail));

// A folder's entries; Chrome returns at most 100 per readEntries call.
async function readFolder(entry) {
  const reader = entry.createReader();
  const all = [];
  for (;;) {
    const batch = await new Promise((ok, fail) => reader.readEntries(ok, fail));
    if (!batch.length) return all;
    all.push(...batch);
  }
}

// {entry, children (folders only), files: how many files it holds}.
async function readTree(entry, job) {
  if (!entry.isDirectory) return { entry, files: 1 };
  const node = { entry, children: [], files: 0 };
  for (const child of await readFolder(entry)) {
    if (job.cancelled) break;
    const sub = await readTree(child, job);
    node.children.push(sub);
    node.files += sub.files;
  }
  return node;
}

function cancelCopy(job) {
  job.cancelled = true;
  job.abort.abort();
  job.answer?.("cancel");
}

// Asks about a taken name; resolves to "replace", "skip", "keepBoth" or
// "cancel". `kind`: "file" (a file holds a dropped file's name), "folder"
// (a folder holds it) or "fileForFolder" (a file holds a dropped folder's).
// `after`: how many files are left after this one (and, for a folder, after
// the files in it). An answer kept with "Do this for the rest" is reused
// without asking, except Replace where only Skip and Keep both are offered.
function askClash(job, rel, kind, after) {
  const canReplace = kind === "file";
  if (job.rest && (job.rest !== "replace" || canReplace)) return Promise.resolve(job.rest);
  const text = kind === "file" ? `${rel} already exists.`
    : kind === "folder" ? `There is already a folder named ${rel}.`
    : `There is already a file named ${rel}.`;
  const more = after > 0;
  return new Promise((resolve) => {
    const answer = (choice) => {
      job.answer = null;
      if (choice !== "cancel" && $("#copy-rest input").checked) job.rest = choice;
      showProgress(job);
      resolve(choice);
    };
    job.answer = answer;
    showCopyBox(text, [
      ...(canReplace ? [["Replace", () => answer("replace")]] : []),
      ["Skip", () => answer("skip")],
      ["Keep both", () => answer("keepBoth")],
      ...(more ? [["Cancel", () => cancelCopy(job)]] : []),
    ], { rest: more });
    $("#copy-actions button:nth-child(" + (canReplace ? 2 : 1) + ")").focus();
  });
}

function showProgress(job) {
  showCopyBox("Copying…", [["Cancel", () => cancelCopy(job)]]);
}

function progressText(job, rel, sent, size) {
  const count = job.total > 1 ? ` (${job.done} of ${job.total})` : "";
  const pct = size > CHUNK ? ` ${Math.floor((sent / size) * 100)}%` : "";
  copyProgress(`Copying ${baseName(rel)}…${pct}${count}`,
               size > CHUNK ? sent / size : job.total > 1 ? job.done / job.total : null);
}

async function sendFile(job, file, rel) {
  let r = await neel.uploadBegin(rel, file.size, "");
  if (r.clash) {
    const choice = await askClash(job, rel, r.clash, job.total - job.done);
    if (choice === "skip" || choice === "cancel") { job.skipped += choice === "skip" ? 1 : 0; return null; }
    r = await neel.uploadBegin(rel, file.size, choice);
    if (choice === "replace") job.replaced.push(r.path);
  }
  try {
    for (let off = 0; off < file.size; off += CHUNK) {
      if (job.cancelled) throw new Error("cancelled");
      progressText(job, r.path, off, file.size);
      const res = await fetch(`/upload/${r.id}?offset=${off}`, {
        method: "PUT", body: file.slice(off, off + CHUNK), signal: job.abort.signal,
      });
      if (!res.ok) throw new Error((await res.text()) || `${res.status} ${res.statusText}`);
    }
  } catch (e) {
    neel.uploadCancel(r.id).catch(() => {});
    throw e;
  }
  const entry = await neel.uploadFinish(r.id);
  job.copied++;
  return entry.path;
}

// Copies one dropped entry into `folder`; returns where it landed, or null.
async function copyNode(job, folder, node) {
  const rel = folder ? `${folder}/${node.entry.name}` : node.entry.name;
  if (job.cancelled) return null;
  if (!node.children) {
    job.done++;
    try {
      progressText(job, rel, 0, 0);
      return await sendFile(job, await fileOf(node.entry), rel);
    } catch (e) {
      if (!job.cancelled) job.failed.push(`${rel}: ${e.message}`);
      return null;
    }
  }
  let r;
  try {
    r = await neel.copyFolder(rel, "");
    if (r.clash) {
      const choice = await askClash(job, rel, "fileForFolder", job.total - job.done - node.files);
      if (choice !== "keepBoth") {
        job.done += node.files;
        if (choice === "skip") job.skipped += node.files;
        return null;
      }
      r = await neel.copyFolder(rel, "keepBoth");
    }
  } catch (e) {
    job.done += node.files;
    if (!job.cancelled) job.failed.push(`${rel}: ${e.message}`);
    return null;
  }
  for (const child of node.children) await copyNode(job, r.path, child);
  return r.path;
}

const countFiles = (n) => `${n} file${n === 1 ? "" : "s"}`;

async function copyIn(entries, folder) {
  if (!entries.length) return;
  if (copying) { notice("A copy is still running. Wait for it, or cancel it first.", true); return; }
  const job = copying = {
    cancelled: false, abort: new AbortController(), answer: null, rest: null,
    total: 0, done: 0, copied: 0, skipped: 0, failed: [], replaced: [], top: [],
  };
  try {
    showProgress(job);
    copyProgress("Reading the dropped files…");
    const nodes = [];
    for (const entry of entries) {
      try {
        nodes.push(await readTree(entry, job));
      } catch (e) {
        job.failed.push(`${entry.name}: ${e.message}`);
      }
    }
    job.total = nodes.reduce((n, node) => n + node.files, 0);
    for (const node of nodes) {
      const to = await copyNode(job, folder, node);
      if (to) job.top.push(to);
    }
  } finally {
    copying = null;
    hideCopyBox();
  }
  const where = folder || "the top level";
  const what = job.top.length === 1 && job.copied <= 1 && !job.skipped
    ? baseName(job.top[0]) : countFiles(job.copied);
  const parts = [];
  if (job.top.length || job.copied) parts.push(`Copied ${what} to ${where}`);
  if (job.skipped) parts.push(`skipped ${countFiles(job.skipped)}`);
  if (job.cancelled) parts.push(parts.length ? "the rest was cancelled" : "Copy cancelled");
  if (job.failed.length) {
    const shown = job.failed.slice(0, 3).join("; ");
    const more = job.failed.length > 3 ? ` and ${job.failed.length - 3} more` : "";
    notice(`${parts.length ? parts.join(", ") + ". " : ""}Could not copy ${shown}${more}`, true);
  } else if (parts.length) {
    const text = parts.join(", ");
    notice(text[0].toUpperCase() + text.slice(1));
  }
  // Replaced files: open tabs reload (syncWithDisk) and nim check runs again.
  for (const path of job.replaced) {
    document.dispatchEvent(new CustomEvent("nimium:file-saved", { detail: { path } }));
  }
  await syncWithDisk();
  await expandTo(folder);
  const target = job.top.length === 1 ? job.top[0] : folder;
  if (target) {
    select(target);
    rowOf(target)?.scrollIntoView({ block: "nearest" });
  }
}

// --- copy and paste in the tree ---
// Ctrl/Cmd+C on a row (or Copy in its menu) remembers it as the tree's
// clipboard (`treeClip`) and puts its workspace-relative path on the system
// clipboard as text, so the last copy wins: Ctrl/Cmd+V on a row then pastes
// files and folders copied in Explorer / Finder if the clipboard holds those
// (through the copies from the OS above; Chrome hands a paste its files, but
// never their paths), the tree's clipboard if the clipboard still holds its
// text, else nothing. The paste goes where a new file would: into the
// focused folder, or the focused file's folder; a folder pasted on its own
// row goes beside it, as in VS Code. Paste in the menu, which
// can't read the clipboard without Chrome asking for permission, always
// pastes the tree's clipboard, and names it.
//
// A copy inside the workspace runs whole on the server (`copyEntry`,
// src/nimium/files.nim, "copies inside the workspace"): a folder with
// everything in it, links never followed. A paste into the folder it was
// copied from, and Duplicate, keep both (`foo (2).nim`, `src (2)`); a name
// taken anywhere else asks in the copy box (Replace for a file over a file
// only, Skip, Keep both). The box shows "Copying…" only when it takes a
// while. After Duplicate the copy's row opens for its name (Escape keeps
// `(2)`). Copy Path / Copy Relative Path put the absolute path (the OS's
// separators) or the workspace-relative one (`/`, as in the chat's
// references) on the clipboard.
//
// Ctrl/Cmd+Z removes a copy made here (to the Recycle Bin / Trash, asking
// only if it has unsaved changes), newest first with moves (see "undo"). A
// Replace isn't undone (the file it replaced is gone), nor is a paste from
// Explorer / Finder, like a drop from there.

let treeClip = null;     // {path, isDir, text}: the row copied last in the tree (text: what went on the clipboard, null if nothing could)
let pasteWaiting = null; // the folder a Ctrl/Cmd+V pastes into, until its paste event
const COPY_BOX_DELAY = 400;   // ms before a copy shows "Copying…"

const KEYS = IS_MAC
  ? { copy: "⌘C", paste: "⌘V", copyPath: "⌥⌘C", copyRel: "⇧⌥⌘C", collapseAll: "⇧⌘Click" }
  : { copy: "Ctrl+C", paste: "Ctrl+V", copyPath: "Shift+Alt+C", copyRel: "Ctrl+Shift+Alt+C",
      collapseAll: "Ctrl+Shift+Click" };

// The Clipboard API needs a permission some hosts deny (the Claude desktop
// app's browser pane does); execCommand("copy") fires a copy event we fill
// instead, without touching the selection or the focus (as app.js's copyText).
async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const fill = (ev) => {
      ev.clipboardData.setData("text/plain", text);
      ev.preventDefault();
      ev.stopImmediatePropagation();   // richcopy.js
    };
    document.addEventListener("copy", fill, true);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { /* reported below */ }
    document.removeEventListener("copy", fill, true);
    if (!ok) notice(`Could not copy to the clipboard: ${e.message}`, true);
    return ok;
  }
}

async function copyToTree(entry) {
  treeClip = { path: entry.path, isDir: entry.isDir, text: entry.path };
  if (await writeClipboard(entry.path)) {
    notice(`Copied ${baseName(entry.path)}. ${MOD}+V on a folder or file pastes it there.`);
  } else {
    treeClip.text = null;   // not on the clipboard: a paste with no files takes it anyway
  }
}

async function copyPath(path, relative) {
  const sep = winPaths() ? "\\" : "/";
  const text = relative ? path : workspaceRoot.replace(/[\\/]+$/, "") + sep + path.replaceAll("/", sep);
  if (await writeClipboard(text)) notice(`Copied ${text}`);
}

// Ctrl/Cmd+V on a row: Chrome follows the key with a paste event (below),
// which may carry files from the OS. If none comes (some browsers fire no
// paste where nothing is editable), the tree's clipboard is pasted.
function pasteKey(folder) {
  pasteWaiting = folder;
  setTimeout(() => {
    if (pasteWaiting === null) return;
    pasteWaiting = null;
    pasteInto(folder);
  }, 0);
}

$("#tree").addEventListener("paste", (e) => {
  const li = e.target.matches?.(".row") && e.target.closest("li[data-path]");
  if (!li) return;
  e.preventDefault();
  pasteWaiting = null;
  const folder = "dir" in li.dataset ? li.dataset.path : parentOf(li.dataset.path);
  const dt = e.clipboardData;
  if ([...dt.items].some((item) => item.kind === "file")) {
    pasteFromOs(droppedEntries(dt), folder);   // read before any await
  } else if (treeClip && (treeClip.text === null || dt.getData("text/plain") === treeClip.text)) {
    pasteInto(folder);
  } else {
    notice("Nothing to paste: copy a file or folder in the tree, or in " +
           (IS_WIN ? "File Explorer" : IS_MAC ? "Finder" : "the file manager"), true);
  }
});

// Files and folders copied in the OS's file manager. A folder may come as
// a File that can't be read (Chrome hands over files only): refused with a
// notice instead of copied as an empty file.
async function pasteFromOs(entries, folder) {
  const ok = [];
  for (const entry of entries) {
    if (entry.blob && entry.blob.size === 0) {
      try {
        await entry.blob.arrayBuffer();
      } catch {
        notice(`Could not paste ${entry.name}: Chrome doesn't hand over folders copied in ` +
               `${IS_WIN ? "File Explorer" : IS_MAC ? "Finder" : "the file manager"}. Drag the folder onto the tree instead.`, true);
        continue;
      }
    }
    ok.push(entry);
  }
  await copyIn(ok, folder);
}

function pasteInto(folder) {
  if (!treeClip) { notice(`Nothing to paste: ${MOD}+C on a row in the tree copies it`, true); return; }
  // A folder pasted on its own row lands beside it, as in VS Code.
  if (treeClip.isDir && folder === treeClip.path) folder = parentOf(folder);
  const name = baseName(treeClip.path);
  const same = parentOf(treeClip.path) === folder;
  copyInside(treeClip, folder ? `${folder}/${name}` : name, same ? "keepBoth" : "");
}

async function duplicate(entry) {
  const to = await copyInside(entry, entry.path, "keepBoth", { quiet: true });
  if (to) await startRename(to, { copied: true });
}

// Copies `src` ({path, isDir}) to `dst` inside the workspace; `mode` as
// `copyEntry` takes it ("" asks about a taken name). Resolves to the copy's
// path, or null.
async function copyInside(src, dst, mode, { quiet = false } = {}) {
  if (copying) { notice("A copy is still running. Wait for it, or cancel it first.", true); return null; }
  const job = copying = { cancelled: false, abort: new AbortController(), answer: null, rest: null };
  const label = `Copying ${baseName(src.path)}…`;
  const slow = setTimeout(() => showCopyBox(label, []), COPY_BOX_DELAY);
  let r = null;
  try {
    r = await neel.copyEntry(src.path, dst, mode);
    if (r.clash) {
      clearTimeout(slow);
      const kind = r.clash === "folder" ? "folder" : src.isDir ? "fileForFolder" : "file";
      const choice = await askClash(job, dst, kind, 0);
      if (choice === "skip" || choice === "cancel") { rowOf(src.path)?.focus(); return null; }
      showCopyBox(label, []);
      r = await neel.copyEntry(src.path, dst, choice);
    }
  } catch (e) {
    notice(`Could not copy ${src.path}: ${e.message}`, true);
    return null;
  } finally {
    clearTimeout(slow);
    copying = null;
    hideCopyBox();
  }
  const to = r.entry.path;
  if (r.replaced) {
    // Its open tab reloads (syncWithDisk) and nim check runs again.
    document.dispatchEvent(new CustomEvent("nimium:file-saved", { detail: { path: to } }));
    await syncWithDisk();
  } else {
    rememberCopy(to);
  }
  await expandTo(parentOf(to));
  select(to);
  rowOf(to)?.focus();
  rowOf(to)?.scrollIntoView({ block: "nearest" });
  const left = r.leftOut
    ? ` (${r.leftOut} link${r.leftOut === 1 ? "" : "s"} or special file${r.leftOut === 1 ? "" : "s"} left out)` : "";
  if (!quiet || left) {
    const undo = r.replaced ? "" : ` (${MOD}+Z removes it)`;
    notice(`${r.replaced ? "Replaced" : "Copied"} ${to}${left}${undo}`);
  }
  return to;
}

// --- undo ---
// Ctrl/Cmd+Z with the focus in the tree undoes the last move, rename or copy
// (drag and drop, F2 / the menu, Duplicate / paste), and pressed again the
// one before, up to UNDO_LIMIT. A move is the same rename backwards, so it
// never overwrites: if something took the old name meanwhile, it fails with a
// notice and that step is dropped. A copy goes to the Recycle Bin / Trash.
// Deletes are not undone here (the Recycle Bin / Trash has them). Steps
// follow later renames and moves (`renamePath`); a copy deleted meanwhile
// drops its step.

const UNDO_LIMIT = 50;
const undoSteps = [];   // {from, to} for a move or rename, {copy: path} for a copy; newest last

function pushStep(step) {
  undoSteps.push(step);
  if (undoSteps.length > UNDO_LIMIT) undoSteps.shift();
}

const remember = (from, to) => pushStep({ from, to });
const rememberCopy = (path) => pushStep({ copy: path });

async function undoTree() {
  const last = undoSteps.pop();
  if (!last) { notice("Nothing to undo in the file tree"); return; }
  if (last.copy) {
    const unsaved = [...docs.values()].filter((d) => isUnder(d.path, last.copy) && d.isDirty()).map((d) => d.path);
    if (unsaved.length &&
        !confirm(`Undo the copy: move ${last.copy} to the ${BIN}?\n\nUnsaved changes will be lost in: ${unsaved.join(", ")}`)) {
      undoSteps.push(last);
      return;
    }
    const visible = () => [...document.querySelectorAll("#tree .row:not([hidden])")];
    const index = visible().indexOf(rowOf(last.copy));
    if (await trashPath(last.copy, "remove the copy")) {
      // Its folder, as Delete leaves it; a copy at the top level has none
      // (`selected` is then "", no row), so the row now in its place, or
      // the next Mod+Z would find no focus in the tree (macOS pass, 2026-12-07).
      const rows = visible();
      (rowOf(selected) ?? (index >= 0 && rows.length ? rows[Math.min(index, rows.length - 1)] : null))?.focus();
      notice(`Removed the copy ${last.copy} (moved to the ${BIN})`);
    }
    return;
  }
  const back = await renamePath(last.to, last.from, "move back");
  if (!back) return;
  select(back);
  rowOf(back)?.focus();
  notice(`Moved ${last.to} back to ${back}`);
}

$("#tree-new-file").addEventListener("click", () => startCreate(false));
$("#tree-new-folder").addEventListener("click", () => startCreate(true));

// --- reviewing Claude's edits --------------------------------------------------------
// Decided 2026-12-03 (docs/editor.md "Reviewing Claude's edits"). review.js
// keeps the list of files under review (`window.nimiumReview`); the server
// keeps each one's baseline, the file before Claude's first edit not yet
// reviewed. A tab of a file in the list shows CodeMirror's unified merge
// view against its baseline (`reviewing` compartment, `syncReview`): added
// lines green, deleted lines red above them, drawn between the file's
// lines and not part of the document (Mod+L never takes them; the
// browser's own selection copies them, so there's no Copy button, decided
// 2026-12-03). Every change has Keep and Undo at the
// top of its block (`chunkControls`). Keep moves the change into the
// baseline (`acceptChunk`, then `nimiumReview.setBaseline`), and isn't in
// the undo history. Undo puts the baseline's text back in the tab
// (`rejectChunk`): a clean tab is saved at once, one with unsaved changes
// stays unsaved, so none of the user's own typing is written without
// Mod+S; Mod+Z brings Claude's text back, marked again. In a file Claude
// created (all green, one change) Keep and Undo act on the whole file.
//
// The bar at the bottom of the editor (`#review-bar`, `showReviewBar`)
// shows while the active source tab has changes to review: previous /
// next change and "2 of 5" (Alt+F5 / Shift+Alt+F5 too), Undo file, Keep
// file, previous / next changed file, then Undo all and Keep all.
// Undo file in a clean tab (or a file not open) writes the baseline back
// on the server (a created file goes to the Recycle Bin / Trash and its tab
// closes); in a tab with unsaved changes it only puts the baseline in the
// tab. Undo all asks first (review.js) and reloads every reverted tab,
// unsaved changes and all (`nimium:review-changed`'s `reverted`). Names in
// the tree and on tabs are green for a file Claude created and amber for
// one it changed; a folder holding any gets a faint dot. A new baseline
// (a revision the tab doesn't have) is swapped in by turning the merge view
// off and on: its state fields keep their value across a reconfigure.

const reviewList = () => window.nimiumReview?.files() ?? [];
const pathKey = (p) => (winPaths() ? p.toLowerCase() : p);

function reviewEntry(doc) {
  if (doc.external || doc.image || doc.big) return null;
  return window.nimiumReview?.get(doc.path) ?? null;
}

// Keeps each change's buttons at the right edge of the text on screen
// (`--review-right`, from the content's left edge): a deleted block is as
// wide as the longest line, which may be far off to the right.
const chunkButtonsPlace = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.onScroll = () => this.view.requestMeasure(this.measure);
    this.measure = {
      read: (v) => v.scrollDOM.getBoundingClientRect().left + v.scrollDOM.clientWidth -
        v.contentDOM.getBoundingClientRect().left,
      // On the scroller: CodeMirror rewrites the content's style attribute.
      write: (right, v) => v.scrollDOM.style.setProperty("--review-right", `${Math.round(right)}px`),
      key: this,
    };
    view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
    view.requestMeasure(this.measure);
  }
  update(u) { if (u.geometryChanged || u.viewportChanged) u.view.requestMeasure(this.measure); }
  destroy() {
    this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
    this.view.scrollDOM.style.removeProperty("--review-right");
  }
});

// Puts the merge view on `doc` against `base` ({text, created, rev}), or
// takes it off (null).
function setMerge(doc, base) {
  doc.apply({ effects: reviewing.reconfigure([]) });
  doc.review = base ? { rev: base.rev, created: base.created, length: base.text.length } : null;
  if (base) {
    doc.apply({
      effects: reviewing.reconfigure([
        unifiedMergeView({ original: base.text, mergeControls: chunkControls }), chunkButtonsPlace,
      ]),
    });
  }
  markDocTab(doc);
  if (doc === active) updateStatus(); else showMemory();
}

// Brings the doc's merge view in line with the list: on with the baseline
// of the revision listed (fetched once), or off. Settles once it is.
function syncReview(doc) {
  markDocTab(doc);
  const entry = reviewEntry(doc);
  if (!entry) {
    doc.reviewFetch = null;
    if (doc.review) setMerge(doc, null);
    return Promise.resolve();
  }
  if (doc.review?.rev === entry.rev) {
    doc.review.created = entry.created;
    return Promise.resolve();
  }
  if (doc.reviewFetch?.rev === entry.rev) return doc.reviewFetch.promise;
  const fetch = { rev: entry.rev, promise: null };
  doc.reviewFetch = fetch;
  fetch.promise = (async () => {
    let base = null;
    try { base = await window.nimiumReview.baseline(doc.path); } catch { /* left the review meanwhile */ }
    if (doc.reviewFetch !== fetch) return;
    doc.reviewFetch = null;
    if (base && docs.get(doc.path) === doc) setMerge(doc, base);
  })();
  return fetch.promise;
}

function markDocTab(doc) {
  const entry = reviewEntry(doc);
  doc.tab.classList.toggle("review-created", entry?.created === true);
  doc.tab.classList.toggle("review-changed", entry?.created === false);
}

function markReviewInTree() {
  const list = reviewList().map((f) => ({ key: pathKey(f.path), created: f.created }));
  const byKey = new Map(list.map((f) => [f.key, f]));
  for (const li of document.querySelectorAll("#tree li[data-path]")) {
    const row = li.querySelector(":scope > .row");
    const key = pathKey(li.dataset.path);
    if ("dir" in li.dataset) {
      row.classList.toggle("review-holds", list.some((f) => f.key.startsWith(key + "/")));
    } else {
      const f = byKey.get(key);
      row.classList.toggle("review-created", f?.created === true);
      row.classList.toggle("review-changed", f?.created === false);
    }
  }
}

// Keep and Undo at the top of each change, for
// unifiedMergeView's `mergeControls`: called with "accept" and "reject",
// and `action` keeps or undoes the change the buttons sit on.
function chunkControls(type, action) {
  const keep = type === "accept";
  const btn = el("button", `review-act ${keep ? "review-keep" : "review-undo"}`, keep ? "Keep" : "Undo");
  btn.type = "button";
  btn.title = keep ? "Keep this change" : "Undo this change";
  btn.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    chunkAction(keep, action, e);
  });
  return btn;
}

async function chunkAction(keep, action, e) {
  const doc = active;
  if (!doc?.review || !view) return;
  if (doc.review.created) {   // one change, the whole file
    if (keep) keepReviewed(doc); else undoReviewed(doc);
    return;
  }
  const wasClean = !doc.isDirty();
  action(e);
  if (keep) {
    const rev = await window.nimiumReview.setBaseline(doc.path, getOriginalDoc(doc.currentState).toString());
    if (rev !== null && doc.review) {
      doc.review.rev = rev;
      doc.review.length = getOriginalDoc(doc.currentState).length;
    }
  } else if (wasClean) {
    await doc.save();
  }
}

async function keepReviewed(doc) {
  await window.nimiumReview.keep(doc.path);
}

// Undo file: in a tab with unsaved changes only the tab goes back to the
// baseline (left unsaved); otherwise the server writes it back.
async function undoReviewed(doc) {
  if (doc.isDirty() && doc.review) {
    const old = doc.currentState.doc.toString();
    const text = getOriginalDoc(doc.currentState).toString();
    if (old !== text) doc.apply({ changes: lineChanges(old, text), userEvent: "revert" });
    return;
  }
  await window.nimiumReview.undo(doc.path);
}

// A file an Undo wrote back (or sent to the trash): its tab follows at
// once, unsaved changes and all (Undo all asked first).
async function revertDoc(doc) {
  try {
    const stat = await doc.stat();
    if (docs.get(doc.path) !== doc) return;
    if (!stat.exists) { closeDoc(doc, true, false); return; }
    const file = await doc.read();
    if (docs.get(doc.path) === doc) loadFromDisk(doc, file);
  } catch (e) {
    notice(`Could not reload ${doc.label}: ${e.message}`, true);
  }
}

// The chunks of the active tab, if it is under review in the source view.
function activeChunks() {
  if (!active?.review || !view || modeOf(active) !== "source") return null;
  return getChunks(view.state)?.chunks ?? [];
}

function showReviewBar() {
  const bar = $("#review-bar");
  const chunks = activeChunks();
  if (!chunks || (!chunks.length && !active.review.created)) { bar.hidden = true; return; }
  const head = view.state.selection.main.head;
  const at = chunks.findIndex((c) => c.fromB <= head && head <= c.endB);
  $(".rb-count", bar).textContent = at >= 0 ? `${at + 1} of ${chunks.length}`
    : `${chunks.length} change${chunks.length === 1 ? "" : "s"}`;
  const files = reviewList();
  const i = files.findIndex((f) => pathKey(f.path) === pathKey(active.path));
  $(".rb-file", bar).textContent = `file ${i + 1} of ${files.length}`;
  for (const b of bar.querySelectorAll(".rb-prev, .rb-next")) b.disabled = chunks.length === 0;
  for (const b of bar.querySelectorAll(".rb-prev-file, .rb-next-file")) b.disabled = files.length < 2;
  bar.hidden = false;
}

// Opens a file under review at its first change (`last`: its last one):
// the chat's list, the bar's previous / next file.
async function openChange(path, { last = false, preview = true } = {}) {
  const doc = await openFile(findDoc(path)?.path ?? path, { preview });
  if (!doc || doc.image || doc.big) return;
  await syncReview(doc);
  if (doc !== active) return;
  if (doc.preview) setPreview(doc, false);
  const chunks = getChunks(view.state)?.chunks ?? [];
  const chunk = last ? chunks.at(-1) : chunks[0];
  if (!chunk) return;
  view.dispatch({ selection: { anchor: chunk.fromB } });
  view.focus();
  // After activateDoc's frame, which restores the tab's old scroll position.
  requestAnimationFrame(() => {
    if (doc === active) view.dispatch({ effects: EditorView.scrollIntoView(chunk.fromB, { y: "center" }) });
  });
}

{
  const bar = $("#review-bar");
  const on = (cls, run) => {
    const b = $(cls, bar);
    b.addEventListener("mousedown", (e) => e.preventDefault());   // the focus stays in the text
    b.addEventListener("click", run);
  };
  const move = (command) => () => { if (activeChunks()?.length) { command(view); view.focus(); } };
  on(".rb-prev", move(goToPreviousChunk));
  on(".rb-next", move(goToNextChunk));
  on(".rb-undo-file", () => { if (active?.review) undoReviewed(active); });
  on(".rb-keep-file", () => { if (active?.review) keepReviewed(active); });
  const moveFile = (step) => () => {
    const files = reviewList();
    const i = files.findIndex((f) => pathKey(f.path) === pathKey(active?.path ?? ""));
    if (files.length < 2) return;
    openChange(files[(i + step + files.length) % files.length].path, { last: step < 0 });
  };
  on(".rb-prev-file", moveFile(-1));
  on(".rb-next-file", moveFile(1));
  on(".rb-undo-all", () => window.nimiumReview.undoAll());
  on(".rb-keep-all", () => window.nimiumReview.keepAll());
}

document.addEventListener("nimium:review-changed", async (e) => {
  const reverted = e.detail?.reverted ?? [];
  await Promise.all(reverted.map((p) => findDoc(p)).filter(Boolean).map(revertDoc));
  for (const doc of [...docs.values()]) syncReview(doc);
  markReviewInTree();
  updateStatus();
  if (reverted.length) refreshTree([...new Set(reverted.map(parentOf))]);
});

// --- changes on disk ---------------------------------------------------------------
// Claude (or anything else) may change open files. A clean tab reloads
// silently; a tab with unsaved changes asks first. The reload is one
// undoable edit, so Ctrl/Cmd+Z brings back what was there before.
//
// When it is looked for: when the window gets focus and when a Claude turn
// ends (every open file, the whole tree), when Claude's Edit/Write/... tool
// changes a file (that tab, that folder), and every 2 s while the page is
// visible (focused or not: a terminal beside the browser): `diskStamps`
// gives the modified times of the folders on screen and of the open
// workspace files; a folder whose time changed is listed again, a tab whose
// file changed is checked. That timed check never asks anything: it skips
// tabs with unsaved changes (those wait for one of the other checks) and
// leaves out external and dropped tabs. A folder's time changes only when an
// entry is added, removed or renamed, which is all the tree shows. The next
// check is timed from the end of the last one, so they never pile up.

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
  if (text !== old) doc.apply({ changes: lineChanges(old, text), effects: fromDisk.of(null) });
  doc.savedDoc = doc.currentState.doc;
  doc.mtime = file.mtime;
  doc.bom = file.bom;
  doc.eol = file.text.includes("\r\n") ? "\r\n" : "\n";
  doc.missing = false;
  doc.setDirty(false);
  if (doc.preview && !doc.canPreview()) setPreview(doc, false);   // grew too big
  doc.showPreviewButton();
  if (doc === active) updateStatus();
}

// Reloads `doc` if its file changed on disk. A call made while a check runs
// makes that check look once more when it ends. `quiet` (the timed check):
// if the tab has unsaved changes by the time the file is read, nothing is
// asked and nothing decided; the next check that isn't quiet asks.
async function checkDoc(doc, { quiet = false } = {}) {
  if (doc.checking) {
    doc.recheck = true;
    if (!quiet) doc.recheckLoud = true;
    return;
  }
  doc.checking = true;
  try {
    let loud = !quiet;
    for (;;) {
      await checkOnce(doc, loud);
      if (!doc.recheck) break;
      loud = doc.recheckLoud;
      doc.recheck = doc.recheckLoud = false;
    }
  } catch (e) {
    notice(`Could not reload ${doc.label}: ${e.message}`, true);
  } finally {
    doc.checking = false;
    doc.recheck = doc.recheckLoud = false;
  }
}

async function checkOnce(doc, loud) {
  if (doc.saving || docs.get(doc.path) !== doc) return;
  const stat = await doc.stat();
  if (docs.get(doc.path) !== doc) return;
  if (!stat.exists) {
    if (!doc.missing) {
      notice(doc.image || doc.big ? `${doc.label} was deleted on disk.`
        : `${doc.label} was deleted on disk. ${MOD}+S saves it again.`, true);
    }
    doc.missing = true;
    return;
  }
  doc.missing = false;
  if (stat.mtime === doc.mtime) return;
  if (doc.image) { await reloadImage(doc, stat); return; }
  if (doc.big) { await reloadBig(doc); return; }
  const file = await doc.read();
  if (docs.get(doc.path) !== doc || file.mtime === doc.mtime) return;
  const same = file.text.replace(/\r\n?/g, "\n") === doc.currentState.doc.toString();
  if (doc.isDirty() && !same) {
    if (!loud) return;
    if (!confirm(
        `${doc.label} was changed on disk, and it has unsaved changes here.\n\n` +
        `OK: load the version on disk (${MOD}+Z brings your changes back).\n` +
        "Cancel: keep the editor's version (saving will overwrite the file).")) {
      doc.mtime = file.mtime;   // decided: don't ask again for this version
      return;
    }
  }
  loadFromDisk(doc, file);
}

async function syncWithDisk() {
  await Promise.all([...docs.values()].map((doc) => checkDoc(doc)));
  await refreshTree();
}

document.addEventListener("nimium:file-changed", (e) => {
  const rel = toRel(e.detail?.path);
  if (rel === null) return;
  const doc = findDoc(rel);
  if (doc) checkDoc(doc);
  refreshTree([parentOf(rel)]);   // a new file shows before the turn ends
});
document.addEventListener("nimium:turn-ended", syncWithDisk);
window.addEventListener("focus", syncWithDisk);

// The timed check (see the top of this section).
const DISK_CHECK_MS = 2000;

async function checkDiskTimes() {
  if (document.hidden || editing || treeRun || !workspaceRoot) return;
  const folders = shownFolders().filter((f) => folderStamps.has(f));
  const files = [...docs.values()].filter((d) =>
    !d.external && !d.checking && !d.saving && !d.isDirty());
  // Files under review, open or not: their counts and colors follow the disk.
  const reviewed = window.nimiumReview?.paths() ?? [];
  if (!folders.length && !files.length && !reviewed.length) return;
  const times = await neel.diskStamps([...folders, ...files.map((d) => d.path), ...reviewed]);
  const changed = folders.filter((f, i) => times[i] !== folderStamps.get(f));
  if (changed.length) refreshTree(changed);
  files.forEach((doc, i) => {
    const t = times[folders.length + i];
    if (t !== doc.mtime && !(t === -1 && doc.missing)) checkDoc(doc, { quiet: true });
  });
  const at = folders.length + files.length;
  if (reviewed.some((p, i) => times[at + i] !== window.nimiumReview.mtimeOf(p))) window.nimiumReview.refresh();
}

(function diskCheckLoop() {
  checkDiskTimes()
    .catch(() => {})   // the server is gone or restarting: power.js says so
    .finally(() => setTimeout(diskCheckLoop, DISK_CHECK_MS));
})();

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
  if (!active || !view || modeOf(active) === "image") return "";
  if (active.big) return bigView.selectedText();
  if (active.preview) {
    const sel = window.getSelection();
    if (!sel?.rangeCount || !$("#md-preview").contains(sel.getRangeAt(0).commonAncestorContainer)) return "";
    const text = sel.toString().trim();
    return text.includes("\n") ? "" : text;
  }
  const sel = view.state.selection.main;
  const text = view.state.sliceDoc(sel.from, sel.to);
  return text.includes("\n") ? "" : text;
}

// Focus the editor if a file is open (layout.js, when a panel with the focus folds away).
function focusEditor() {
  if (!active || !view) return false;
  focusDoc(active);
  return true;
}

// Paths of the open files with unsaved changes (for the power button).
function unsavedPaths() {
  return [...docs.values()].filter((d) => d.isDirty()).map((d) => d.label);
}

// Workspace paths of the open tabs (files outside it left out), in order.
const openPaths = () => [...docs.values()].filter((d) => !d.external).map((d) => d.path);

// Ctrl/Cmd+P (quickopen.js). Opening focuses the editor; the open tabs
// (workspace files only) come first in the empty list.
setupQuickOpen({
  host: $("#docs"),
  open: (path) => openFile(path),
  openPaths,
});

// For other parts of the page (app.js: clickable paths in chat, folders
// linked from replies with `showFolder`, the open tabs first in the `@`
// list with `openPaths`; power.js; problems.js; search.js).
window.nimiumEditor = {
  openFile, openExternal, refreshTree, syncWithDisk, unsavedPaths, setProblems, reveal, toRel, notice,
  selectedText, focus: focusEditor, setWrap, showFolder: showInTree, openPaths, openChange,
};
