// search.js - find in files: Ctrl+Shift+F (Cmd+Shift+F on macOS).
//
// The search view takes the file tree's place in the left panel (as in VS
// Code): the magnifier in the tree's header or the shortcut shows it, the ×
// in its header brings the tree back. The shortcut works anywhere on the
// page (a `window` listener in the capture phase, as for quick open). It
// focuses the search box and fills it with the editor's selection when that
// is on one line.
//
// Nothing runs while typing: Enter searches (`neel.findInFiles`, see
// src/nimium/search.nim), and so does ⟳ or toggling Match case (Aa) / Whole
// word (ab) once a search has run. The server searches the files quick open
// lists (no dot-folders or nimcache), skips binary, non-UTF-8 and large
// files and stops at 2,000 matches. Searches are numbered from the clock;
// the server cancels every search below the newest number, and the page
// drops answers that are not the newest. Results are not kept up to
// date: they show the files as they were when searched.
//
// Results are grouped by file (a header that collapses its matches), one
// row per match: line number and the line around the match, the match
// highlighted (the server cuts the line to a few hundred bytes around it;
// the page shows only the last BEFORE_CHARS characters before it). Rows
// are built with textContent.
//
// Keyboard and focus, like the tree and the problems panel: a click on a
// match (or Space) opens the file with the match selected and leaves the
// focus on the row; Enter or a double-click moves the focus into the editor.
// Up/Down move between rows (Down from the box goes to the first row, Up from
// the first row back to the box), Home/End; Left goes from a match to its
// file and collapses a file, Right expands it. Esc anywhere in the view puts
// the focus back where it was before the shortcut, or into the editor when
// that place is unknown or hidden (the tree, while the view is open); the
// view stays. The × puts it back where it was too (the tree is back), when
// the focus was in the view.
//
// Uses `nimiumEditor.reveal` and `nimiumEditor.selectedText`. Loaded as a
// module after editor.js (see index.html).

const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform);
const LOADING_MS = 150;    // say "Searching…" after this long
const BEFORE_CHARS = 16;   // characters of the line shown before a match

const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const filesPanel = $("#files");
const view = $("#find");
const input = $("#find-input");
const caseBtn = $("#find-case");
const wordBtn = $("#find-word");
const summary = $("#find-summary");
const results = $("#find-results");
const openBtn = $("#find-open");
openBtn.title = `Find in files (${IS_MAC ? "Cmd" : "Ctrl"}+Shift+F)`;

let token = 0;             // the newest search's number (from the clock; see search.nim)
let shown = null;          // the search whose results are shown: {query, matchCase, wholeWord}
let returnFocus = null;    // where Esc puts the focus
let current = null;        // the row last opened
const collapsed = new Set();

const isOpen = () => filesPanel.classList.contains("finding");
const pressed = (b) => b.getAttribute("aria-pressed") === "true";
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

// --- showing and hiding -----------------------------------------------------------

function show(from) {
  if (from && !view.contains(from) && from !== document.body && from !== openBtn) returnFocus = from;
  filesPanel.classList.add("finding");
  openBtn.setAttribute("aria-expanded", "true");
}

function openFind() {
  window.nimiumLayout?.showPanel("files");  // the tree may be folded away
  const from = document.activeElement;
  const selection = nimiumEditor.selectedText();
  show(from);
  if (selection) input.value = selection;
  input.focus();
  input.select();
}

// Shown on the page now (the tree is hidden while the view is open; a folded
// panel is inert).
const visible = (node) => node?.isConnected && node.getClientRects().length > 0 && !node.closest("[inert]");

function focusBack() {
  const target = [returnFocus, $("#doc-host .cm-content")].find(visible);
  target?.focus();
}

function closeFind() {
  const hadFocus = view.contains(document.activeElement);
  filesPanel.classList.remove("finding");
  openBtn.setAttribute("aria-expanded", "false");
  if (hadFocus) (returnFocus?.isConnected ? returnFocus : openBtn).focus();
}

// --- searching --------------------------------------------------------------------

async function run() {
  const query = input.value;
  const mine = token = Math.max(Date.now(), token + 1);
  if (!query) {
    shown = null;
    results.replaceChildren();
    setSummary([]);
    return;
  }
  const search = { query, matchCase: pressed(caseBtn), wholeWord: pressed(wordBtn) };
  const slow = setTimeout(() => { if (mine === token) setSummary(["Searching…"]); }, LOADING_MS);
  let res;
  try {
    res = await neel.findInFiles(search.query, search.matchCase, search.wholeWord, mine);
  } catch (e) {
    res = { status: "error", message: e.message };
  } finally {
    clearTimeout(slow);
  }
  if (mine !== token || res.status === "cancelled") return;
  if (res.status !== "done") {
    shown = null;
    results.replaceChildren();
    setSummary([res.message || "The search failed."], true);
    return;
  }
  shown = search;
  current = null;
  collapsed.clear();
  render(res);
}

function setSummary(lines, error = false) {
  summary.replaceChildren(...lines.map((t) => el("div", "", t)));
  summary.classList.toggle("error", error);
}

// --- results ----------------------------------------------------------------------

function fileRow(file) {
  const slash = file.path.lastIndexOf("/");
  const row = el("button", "find-file");
  row.type = "button";
  row.dataset.path = file.path;
  row.setAttribute("aria-expanded", String(!collapsed.has(file.path)));
  row.title = file.path;
  row.append(
    el("span", "find-caret", "›"),
    el("span", "find-name", file.path.slice(slash + 1)),
    el("span", "find-dir", slash > 0 ? file.path.slice(0, slash) : ""),
    el("span", "find-count", String(file.matches.length)));
  return row;
}

function matchRow(path, m) {
  const row = el("button", "find-match");
  row.type = "button";
  row.dataset.path = path;
  row.dataset.line = String(m.line);
  row.dataset.col = String(m.col);
  row.dataset.endCol = String(m.endCol);
  const chars = Array.from(m.before);
  const before = chars.length > BEFORE_CHARS ? "…" + chars.slice(-BEFORE_CHARS).join("") : m.before;
  const text = el("span", "find-text");
  text.append(document.createTextNode(before), el("mark", "find-hit", m.text), document.createTextNode(m.after));
  row.append(el("span", "find-line", String(m.line)), text);
  row.title = `${path}:${m.line}\n${m.before}${m.text}${m.after}`;
  row.setAttribute("aria-label", `${path} line ${m.line}: ${m.before}${m.text}${m.after}`);
  return row;
}

function render(res) {
  const groups = res.files.map((file) => {
    const group = el("div", "find-group");
    const list = el("div", "find-matches");
    list.append(...file.matches.map((m) => matchRow(file.path, m)));
    group.append(fileRow(file), list);
    return group;
  });
  results.replaceChildren(...groups);
  const lines = [res.matchCount
    ? `${plural(res.matchCount, "result")} in ${plural(res.files.length, "file")}`
    : `No results in ${plural(res.searched, "file")}.`];
  if (res.truncated) lines.push(`Stopped at ${res.matchCount.toLocaleString()} results. Narrow the search to see the rest.`);
  if (res.listTruncated) lines.push("Only the first 20,000 files were searched.");
  if (res.skipped) lines.push(`${plural(res.skipped, "file")} skipped: binary, not UTF-8 or over 50 MiB.`);
  setSummary(lines);
}

function setCollapsed(fileBtn, value) {
  const path = fileBtn.dataset.path;
  if (value) collapsed.add(path); else collapsed.delete(path);
  fileBtn.setAttribute("aria-expanded", String(!value));
}

// Rows that can take the focus: file headers, and matches of expanded files.
function rows() {
  return [...results.querySelectorAll(".find-file, .find-file[aria-expanded='true'] + .find-matches > .find-match")];
}

async function openMatch(row, focusEditor) {
  current?.classList.remove("find-current");
  current = row;
  row.classList.add("find-current");
  const { path, line, col, endCol } = row.dataset;
  await nimiumEditor.reveal(path, Number(line), Number(col), { toCol: Number(endCol), focus: focusEditor });
  if (!focusEditor && row.isConnected && !view.contains(document.activeElement)) row.focus();
}

// --- events -----------------------------------------------------------------------

input.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); run(); }
  else if (e.key === "ArrowDown") { e.preventDefault(); rows()[0]?.focus(); }
});

for (const btn of [caseBtn, wordBtn]) {
  btn.addEventListener("click", () => {
    btn.setAttribute("aria-pressed", String(!pressed(btn)));
    if (shown && input.value) run();
  });
}
$("#find-rerun").addEventListener("click", () => { if (input.value) run(); else input.focus(); });
$("#find-close").addEventListener("click", closeFind);

let beforePointer = null;   // the focus just before a click on the magnifier
openBtn.addEventListener("pointerdown", () => { beforePointer = document.activeElement; });
openBtn.addEventListener("click", () => {
  show(beforePointer ?? document.activeElement);
  beforePointer = null;
  input.focus();
  input.select();
});

results.addEventListener("click", (e) => {
  const file = e.target.closest(".find-file");
  if (file) { setCollapsed(file, file.getAttribute("aria-expanded") === "true"); file.focus(); return; }
  const match = e.target.closest(".find-match");
  if (match) { match.focus(); openMatch(match, false); }
});
results.addEventListener("dblclick", (e) => {
  const match = e.target.closest(".find-match");
  if (match) openMatch(match, true);
});

results.addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const all = rows();
  const i = all.indexOf(document.activeElement);
  if (i < 0) return;
  const row = all[i];
  const isFile = row.classList.contains("find-file");
  let to;
  switch (e.key) {
    case "ArrowDown": to = Math.min(i + 1, all.length - 1); break;
    case "ArrowUp": if (i === 0) { e.preventDefault(); input.focus(); return; } to = i - 1; break;
    case "Home": to = 0; break;
    case "End": to = all.length - 1; break;
    case "ArrowLeft":
      if (!isFile) { row.closest(".find-group").querySelector(".find-file").focus(); }
      else setCollapsed(row, true);
      e.preventDefault();
      return;
    case "ArrowRight":
      if (isFile) setCollapsed(row, false);
      e.preventDefault();
      return;
    case "Enter":
      e.preventDefault();
      if (isFile) setCollapsed(row, row.getAttribute("aria-expanded") === "true");
      else openMatch(row, true);
      return;
    default: return;
  }
  e.preventDefault();
  all[to].focus();
});

view.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  e.preventDefault();
  focusBack();
});

window.addEventListener("keydown", (e) => {
  const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey || !e.shiftKey || e.key.toLowerCase() !== "f") return;
  e.preventDefault();
  e.stopPropagation();
  openFind();
}, true);
