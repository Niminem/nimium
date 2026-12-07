// problems.js - errors and warnings from `nim check`: runs the checks, keeps
// the results, and shows them in the problems panel and the status bar.
//
// When a file is checked (nothing runs while typing):
//   - after a save (`nimium:file-saved` from editor.js);
//   - after a Claude turn, once for each .nim file changed during the turn:
//     those its Edit/Write tools report (`nimium:file-changed`), and those
//     the server saw change on disk by any means, Bash included
//     (`nimium:nim-files-changed`, decided 2026-12-04), then
//     `nimium:turn-ended`. At most `MAX_TURN_CHECKS` per turn's end (a
//     `git checkout` can change hundreds); a notice says how many were left.
//     A .nim file deleted during the turn is handled as a delete in the tree;
//   - after a move, rename or delete in the tree (`nimium:path-moved`,
//     `nimium:path-deleted`): the moved file, and every file whose problems
//     involved a moved or deleted one (see `pathChanged`). A file that
//     imports a moved one but had no problems is not checked: nothing here
//     knows who imports what.
// Only .nim files are checked, and none over 5 MB (`MaxCheckedSize`: the
// server answers "skipped", a notice says so once per file). `neel.nimCheck` (src/nimium/nimcheck.nim) runs
// `nim check` on the file alone, in its folder; a newer check of the same file
// cancels the older one, and the page ignores answers that are not the newest.
//
// What a check replaces: everything the previous check of that file found,
// plus every problem located in that file (a check of b.nim that imports
// a.nim may have reported errors in a.nim; a check of a.nim itself is newer
// news about a.nim). A problem another check already listed in the same
// place is not listed twice: checking a.nim, then b.nim that imports it,
// finds a.nim's errors again (macOS pass, 2026-12-07); the copy stays with
// the check that found it first, until a check replaces that one. Problems
// arrive placed by nimcheck.nim: errors in the
// file they are in, warnings only in the checked file, stdlib errors pinned
// to the workspace line that led to them, no hints.
//
// The list survives a page reload, a tab that takes the window over and a
// restart: after every change the whole list goes to the server
// (`neel.saveProblems`), and a new page asks for it first thing (`restore`).
// The server also writes it to `.nimium/problems.json` with the stamps of the
// files involved; after a restart it gives back only the problems whose files
// haven't changed since they were checked (decided 2026-12-04; "Stamps" in
// nimcheck.nim). A check that finishes before that answer wins over what the
// server kept for the same file.
//
// Marks in the editor go through `nimiumEditor.setProblems`; clicking an
// entry in the panel calls `nimiumEditor.reveal`. The panel is one of the
// bottom panel's two views (the other is the terminals); its height and
// whether it shows belong to layout.js (`nimiumLayout.showBottom("problems")`,
// `hideBottom()`). It never opens by itself: a click on the status bar
// counts shows it, or hides the panel when Problems is already showing.
// Opening it from the counts moves the keyboard focus into it; Esc hides it
// and gives the focus back to what had it before (see "focus" below).
//
// Loaded as a module after editor.js and layout.js (see index.html).

const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const isCheckable = (path) => /\.nim$/i.test(path);

const problems = new Map();   // path -> [{severity, path, line, col, message, source}]
const newest = new Map();     // checked path -> number of its newest check
const changedThisTurn = new Set();
const toldSkipped = new Set();  // paths whose "Not checked" notice was shown
let checksStarted = 0;
let everChecked = false;
let restored = false;           // the server's copy was asked for (`restore`)
const checkedHere = new Set();  // files checked by this page before `restore` answered

async function check(path) {
  if (!isCheckable(path)) return;
  const n = ++checksStarted;
  newest.set(path, n);
  render();
  let res;
  try {
    res = await neel.nimCheck(path);
  } catch (e) {
    res = { status: "error", message: e.message };
  }
  if (newest.get(path) !== n) return;   // a newer check of this file took over
  newest.delete(path);
  if (res.status === "done") {
    everChecked = true;
    replace(path, res.problems);
  } else if (res.status === "skipped") {
    replace(path, []);   // what an older check found no longer holds
    if (!toldSkipped.has(path)) nimiumEditor.notice(`Not checked: ${res.message}.`);
    toldSkipped.add(path);
  } else if (res.status !== "cancelled") {
    nimiumEditor.notice(`Could not check ${path}: ${res.message}`, true);
  }
  render();
}

const byPosition = (a, b) => a.line - b.line || a.col - b.col;
const sameProblem = (a, b) =>
  a.line === b.line && a.col === b.col && a.severity === b.severity && a.message === b.message;

function replace(checked, found) {
  if (!restored) checkedHere.add(checked);
  const touched = new Set([checked]);
  for (const [path, list] of problems) {
    const keep = path === checked ? [] : list.filter((p) => p.source !== checked);
    if (keep.length === list.length) continue;
    touched.add(path);
    if (keep.length) problems.set(path, keep);
    else problems.delete(path);
  }
  for (const p of found) {
    touched.add(p.path);
    if (!problems.has(p.path)) problems.set(p.path, []);
    const list = problems.get(p.path);
    if (list.some((q) => sameProblem(p, q))) continue;   // another check already found it
    list.push({ ...p, source: checked });
  }
  for (const path of touched) {
    const list = problems.get(path) ?? [];
    list.sort(byPosition);
    nimiumEditor.setProblems(path, list);
  }
  save();
}

// --- kept on the server across reloads ---------------------------------------------

// Sends the whole list (it is small: a few lines per problem). Not before
// `restore` has answered, which would replace the server's copy with a part.
function save() {
  if (!restored) return;
  const all = [...problems.values()].flat();
  neel.saveProblems.send({ checked: everChecked, problems: all });
}

const isProblem = (p) => typeof p?.path === "string" && typeof p.source === "string" &&
  typeof p.message === "string" && Number.isInteger(p.line) && Number.isInteger(p.col) &&
  (p.severity === "error" || p.severity === "warning");

async function restore() {
  let saved = null;
  try {
    saved = await neel.loadProblems();
  } catch (_) { /* start empty */ }
  const touched = new Set();
  for (const p of Array.isArray(saved?.problems) ? saved.problems : []) {
    if (!isProblem(p) || checkedHere.has(p.source)) continue;
    touched.add(p.path);
    if (!problems.has(p.path)) problems.set(p.path, []);
    problems.get(p.path).push(p);
  }
  for (const path of touched) {
    const list = problems.get(path);
    list.sort(byPosition);
    nimiumEditor.setProblems(path, list);
  }
  if (saved?.checked === true) everChecked = true;
  restored = true;
  checkedHere.clear();
  render();
  save();
}

// --- panel and status bar ----------------------------------------------------------

const panel = $("#problems");
const list = $("#problems-list");
const sbButton = $("#sb-problems");

function counts() {
  let errors = 0, warnings = 0;
  for (const items of problems.values()) {
    for (const p of items) p.severity === "error" ? errors++ : warnings++;
  }
  return { errors, warnings };
}

function render() {
  const { errors, warnings } = counts();
  $(".sb-errors", sbButton).textContent = String(errors);
  $(".sb-warnings", sbButton).textContent = String(warnings);
  sbButton.classList.toggle("has-errors", errors > 0);
  sbButton.classList.toggle("has-warnings", warnings > 0);
  const checking = [...newest.keys()];
  const busy = $("#sb-checking");
  busy.hidden = checking.length === 0;
  busy.textContent = checking.length === 1 ? `Checking ${checking[0]}…` : `Checking ${checking.length} files…`;
  sbButton.title = `nim check: ${errors} error${errors === 1 ? "" : "s"}, ` +
    `${warnings} warning${warnings === 1 ? "" : "s"}. Click to show or hide the list.`;
  $("#problems-counts").textContent = errors + warnings ? `${errors} ✕  ${warnings} ⚠` : "";

  const paths = [...problems.keys()].sort();
  if (!paths.length) {
    list.replaceChildren(el("p", "problems-empty muted", everChecked
      ? "No problems in the checked files."
      : "Errors and warnings from nim check show here. A .nim file is checked when you save it, and after Claude changes it."));
    return;
  }
  // A re-render (a check finished) keeps the focus on the same place in the list.
  const old = [...list.querySelectorAll(".problem-item")];
  const focusedAt = old.indexOf(document.activeElement);
  const rows = [];
  for (const path of paths) {
    const items = problems.get(path);
    const head = el("div", "problems-file");
    head.append(el("span", "problems-path", path), el("span", "problems-n muted", String(items.length)));
    head.title = path;
    rows.push(head);
    for (const p of items) {
      const row = el("button", `problem-item ${p.severity}`);
      row.type = "button";
      const firstLine = p.message.split("\n", 1)[0];
      row.append(
        el("span", "problem-icon", p.severity === "error" ? "✕" : "⚠"),
        el("span", "problem-msg", firstLine),
        el("span", "problem-pos muted", `${p.line}:${p.col}`));
      row.title = p.message;
      row.setAttribute("aria-label", `${p.severity} in ${path} line ${p.line}: ${firstLine}`);
      row.addEventListener("click", () => nimiumEditor.reveal(p.path, p.line, p.col));
      rows.push(row);
    }
  }
  list.replaceChildren(...rows);
  if (focusedAt >= 0) focusRow(focusedAt);
}

// --- focus ---
// Opening the panel from the counts moves the focus to the first problem (or
// the panel itself when there are none); closing it puts the focus back where
// it was before, if the focus was in the panel (Esc, the ×). Up/Down (and
// Home/End) move between problems; Enter opens one.

const items = () => [...list.querySelectorAll(".problem-item")];

// Focuses the problem at index `i` (clamped), or the panel when there are none.
function focusRow(i) {
  const all = items();
  (all.length ? all[Math.max(0, Math.min(i, all.length - 1))] : panel).focus();
}

let returnTo = null;           // where the focus goes when the panel closes
let beforePointer = null;      // the focus just before a click on the counts

function openPanel(from) {
  returnTo = from && from !== document.body ? from : sbButton;
  nimiumLayout.showBottom("problems");
  focusRow(0);
}

function closePanel() {
  const hadFocus = panel.contains(document.activeElement);
  nimiumLayout.hideBottom();
  if (hadFocus || document.activeElement === document.body) {
    (returnTo?.isConnected ? returnTo : sbButton).focus();
  }
  returnTo = null;
}

// The pointer moves the focus to the button before its click: remember what
// had it.
sbButton.addEventListener("pointerdown", () => { beforePointer = document.activeElement; });
sbButton.addEventListener("click", () => {
  const from = beforePointer ?? document.activeElement;
  beforePointer = null;
  if (panel.hidden) openPanel(from);
  else closePanel();
});
$("#problems-close").addEventListener("click", closePanel);
panel.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.preventDefault(); closePanel(); return; }
  const all = items();
  const i = all.indexOf(document.activeElement);
  const to = { ArrowDown: i + 1, ArrowUp: i < 0 ? 0 : i - 1, Home: 0, End: all.length - 1 }[e.key];
  if (to === undefined || !all.length || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  focusRow(to);
});

// --- triggers ----------------------------------------------------------------------

document.addEventListener("nimium:file-saved", (e) => check(e.detail.path));

document.addEventListener("nimium:file-changed", (e) => {
  const rel = nimiumEditor.toRel(e.detail?.path);
  if (rel && isCheckable(rel)) changedThisTurn.add(rel);
});

// Comes just before the turn's end; the server's paths are workspace-relative.
document.addEventListener("nimium:nim-files-changed", (e) => {
  for (const path of e.detail.changed) if (isCheckable(path)) changedThisTurn.add(path);
  for (const path of e.detail.deleted) {
    changedThisTurn.delete(path);
    pathChanged(path, null);
  }
});

// With several chats, a turn's end checks what any of them changed since the
// last check; the next turn's end would only check it again. Edit/Write's
// files come first (they arrive during the turn), then the server's.
const MAX_TURN_CHECKS = 20;
document.addEventListener("nimium:turn-ended", () => {
  const paths = [...changedThisTurn];
  changedThisTurn.clear();
  for (const path of paths.slice(0, MAX_TURN_CHECKS)) check(path);
  const left = paths.length - MAX_TURN_CHECKS;
  if (left > 0) {
    nimiumEditor.notice(`${left} more changed .nim file${left === 1 ? " was" : "s were"} not checked ` +
      `(at most ${MAX_TURN_CHECKS} after a turn). Save one to check it.`);
  }
});

// A file or folder moved, renamed or deleted in the tree (editor.js).
document.addEventListener("nimium:path-moved", (e) => {
  const { from, to, isDir } = e.detail;
  pathChanged(from, to, isDir ? [] : [to]);   // a moved file's imports may have broken
});
document.addEventListener("nimium:path-deleted", (e) => pathChanged(e.detail.path, null));

// Problems in a moved file go with it; those in a deleted file, or found by
// checking one, are dropped. Every file whose last check reported problems in
// (or from) a moved or deleted file is checked again at its current path: an
// import may have broken, or the error be gone. Checks still running for a
// path under `from` are ignored when they finish, and run again at the new
// path. A moved file is checked too (`alsoCheck`; only .nim files are), with
// or without problems. `to` is null for a delete.
function pathChanged(from, to, alsoCheck = []) {
  const isUnder = (p, dir) => p === dir || p.startsWith(dir + "/");
  const at = (p) => (!isUnder(p, from) ? p : to === null ? null : to + p.slice(from.length));
  const again = new Set(alsoCheck);
  const touched = new Set();
  const moved = [];
  for (const [path, list] of [...problems]) {
    const keep = [];
    for (const p of list) {
      const place = at(p.path), source = at(p.source);
      if (place === p.path && source === p.source) { keep.push(p); continue; }
      touched.add(path);
      if (source !== null) again.add(source);
      if (place !== null && source !== null) moved.push({ ...p, path: place, source });
    }
    if (keep.length === list.length) continue;
    if (keep.length) problems.set(path, keep);
    else problems.delete(path);
  }
  for (const p of moved) {
    touched.add(p.path);
    if (!problems.has(p.path)) problems.set(p.path, []);
    problems.get(p.path).push(p);
  }
  for (const path of [...newest.keys()]) {
    if (!isUnder(path, from)) continue;
    newest.delete(path);
    if (at(path) !== null) again.add(at(path));
  }
  for (const path of [...changedThisTurn]) {
    if (!isUnder(path, from)) continue;
    changedThisTurn.delete(path);
    if (at(path) !== null) changedThisTurn.add(at(path));
  }
  for (const path of touched) {
    const list = problems.get(path) ?? [];
    list.sort(byPosition);
    nimiumEditor.setProblems(path, list);
  }
  render();
  save();
  for (const path of again) check(path);
}

render();
restore();
