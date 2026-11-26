// problems.js - errors and warnings from `nim check`: runs the checks, keeps
// the results, and shows them in the problems panel and the status bar.
//
// When a file is checked (nothing runs while typing):
//   - after a save (`nimium:file-saved` from editor.js);
//   - after a Claude turn, once for each .nim file its Edit/Write tools
//     changed during the turn (`nimium:file-changed`, then `nimium:turn-ended`).
//     Changes made through Bash are not seen.
// Only .nim files are checked. `neel.nimCheck` (src/nimium/nimcheck.nim) runs
// `nim check` on the file alone, in its folder; a newer check of the same file
// cancels the older one, and the page ignores answers that are not the newest.
//
// What a check replaces: everything the previous check of that file found,
// plus every problem located in that file (a check of b.nim that imports
// a.nim may have reported errors in a.nim; a check of a.nim itself is newer
// news about a.nim). Problems arrive placed by nimcheck.nim: errors in the
// file they are in, warnings only in the checked file, stdlib errors pinned
// to the workspace line that led to them, no hints.
//
// Marks in the editor go through `nimiumEditor.setProblems`; clicking an
// entry in the panel calls `nimiumEditor.reveal`. The panel's height and
// whether it is open belong to layout.js (`nimiumLayout`). It never opens by
// itself: the status bar counts toggle it.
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
let checksStarted = 0;
let everChecked = false;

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
  } else if (res.status !== "cancelled") {
    nimiumEditor.notice(`Could not check ${path}: ${res.message}`, true);
  }
  render();
}

const byPosition = (a, b) => a.line - b.line || a.col - b.col;

function replace(checked, found) {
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
    problems.get(p.path).push({ ...p, source: checked });
  }
  for (const path of touched) {
    const list = problems.get(path) ?? [];
    list.sort(byPosition);
    nimiumEditor.setProblems(path, list);
  }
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
}

sbButton.addEventListener("click", () => nimiumLayout.toggleProblems());
$("#problems-close").addEventListener("click", () => nimiumLayout.toggleProblems(false));
panel.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.preventDefault(); nimiumLayout.toggleProblems(false); }
});

// --- triggers ----------------------------------------------------------------------

document.addEventListener("nimium:file-saved", (e) => check(e.detail.path));

document.addEventListener("nimium:file-changed", (e) => {
  const rel = nimiumEditor.toRel(e.detail?.path);
  if (rel && isCheckable(rel)) changedThisTurn.add(rel);
});

// With several chats, a turn's end checks what any of them changed since the
// last check; the next turn's end would only check it again.
document.addEventListener("nimium:turn-ended", () => {
  const paths = [...changedThisTurn];
  changedThisTurn.clear();
  for (const path of paths) check(path);
});

render();
