// quickopen.js - quick open: Ctrl+P (Cmd+P on macOS) finds a file by name.
//
// The shortcut works anywhere on the page (editor, tree, chat input) and
// takes over the browser's print shortcut: the listener runs on `window` in
// the capture phase, before CodeMirror or any input sees the key. Pressing it
// again while the box is open only puts the focus back in the box.
//
// The box sits at the top of the editor area (#docs). Each time it opens it
// asks the server for the workspace's files (`neel.listFiles`, see
// `listFilesIn` in src/nimium/files.nim): no index is kept and nothing
// watches the disk. The server skips dot-folders, nimcache and what git
// ignores (src/nimium/gitignore.nim) and stops at a cap; when it was hit, a
// note in the box says so.
//
// Typing filters on the page. A file matches when the query's characters
// appear in its path in order (a subsequence, case insensitive; spaces are
// ignored and `\` counts as `/`): "nimchk" finds src/nimium/nimcheck.nim.
// Ranking: a query that fits in the file name alone beats one that needs
// the folders (unless it has a `/`); within that, a score from `align`
// (consecutive characters, characters at the start of a word, characters in
// the file name), then shorter paths, then by name. The matched characters
// are highlighted. With an empty query the files open in tabs come first.
// Only the first MAX_ROWS rows are drawn; a note says how many more match.
//
// Up/Down (and PageUp/PageDown) move the selection, Enter or a click opens
// the file (`open`, which focuses the editor). Esc closes the box and puts
// the focus back where it was before; so does a click outside, unless the
// click itself focused something.
//
// editor.js owns the documents and calls `setupQuickOpen` with the element
// to put the box in, `open(path)` (resolves to null when the file can't be
// opened) and `openPaths()` (workspace paths of the open tabs, in order).

const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform);
const MAX_ROWS = 200;      // rows drawn at once; typing narrows the rest
const LOADING_MS = 150;    // say "Listing files…" after this long
const PAGE = 10;           // PageUp/PageDown step

// Scores in `align`, per matched character.
const BONUS_WORD = 3;      // at the start of the path or after / _ - . or a space
const BONUS_HUMP = 2;      // an upper-case letter after a lower-case one
const BONUS_NAME = 2;      // in the file name (only counts for matches that need the folders)
const BONUS_NEXT = 4;      // right after the previous matched character
const GAP = 1;             // for each jump between matched characters

let opts = null;
let box, input, list, note;
let files = [];        // prepared paths (see `prepare`)
let truncated = false;
let state = "idle";    // "loading", "ready" or "error"
let errorText = "";
let token = 0;         // bumps on every open and close; stale answers are dropped
let results = [];      // [{file, hits}] in display order
let selected = 0;
let returnFocus = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Paths as arrays of characters (code points), so indexes stay right for
// any text, with each character lowercased on its own.
function prepare(path) {
  const chars = Array.from(path);
  return { path, chars, lower: chars.map((c) => c.toLowerCase()), name: chars.lastIndexOf("/") + 1 };
}

const SEPARATORS = new Set(["/", "\\", "_", "-", ".", " "]);
const isLower = (c) => c !== c.toUpperCase() && c === c.toLowerCase();
const isUpper = (c) => c !== c.toLowerCase() && c === c.toUpperCase();

function charBonus(chars, i, from) {
  if (i === from || SEPARATORS.has(chars[i - 1])) return BONUS_WORD;
  if (isUpper(chars[i]) && isLower(chars[i - 1])) return BONUS_HUMP;
  return 0;
}

// The best placement of the query `q` (lowercased characters) in
// `file.lower` from index `from` on: {score, hits} or null. Dynamic
// programming over (query character, path position); `run` carries the best
// placement of the previous character more than one position back, so it is
// O(query × path).
function align(file, q, from) {
  const t = file.lower;
  const n = t.length - from;
  const m = q.length;
  if (m > n) return null;
  let k = 0;
  for (let j = from; j < t.length && k < m; j++) if (t[j] === q[k]) k++;
  if (k < m) return null;
  const score = new Float64Array(m * n).fill(-Infinity);
  const back = new Int32Array(m * n).fill(-1);
  for (let i = 0; i < m; i++) {
    let run = -Infinity;
    let runAt = -1;
    for (let j = 0; j < n; j++) {
      if (i > 0 && j >= 2 && score[(i - 1) * n + j - 2] > run) {
        run = score[(i - 1) * n + j - 2];
        runAt = j - 2;
      }
      if (t[from + j] !== q[i]) continue;
      const own = 1 + charBonus(file.chars, from + j, from) + (from + j >= file.name ? BONUS_NAME : 0);
      if (i === 0) {
        score[j] = own - (j > 0 ? GAP : 0);
        continue;
      }
      let prev = -Infinity;
      let at = -1;
      if (j >= 1 && score[(i - 1) * n + j - 1] > -Infinity) {
        prev = score[(i - 1) * n + j - 1] + BONUS_NEXT;
        at = j - 1;
      }
      if (run - GAP > prev) {
        prev = run - GAP;
        at = runAt;
      }
      if (at < 0) continue;
      score[i * n + j] = own + prev;
      back[i * n + j] = at;
    }
  }
  let best = -Infinity;
  let end = -1;
  for (let j = 0; j < n; j++) {
    if (score[(m - 1) * n + j] > best) { best = score[(m - 1) * n + j]; end = j; }
  }
  const hits = new Array(m);
  for (let i = m - 1; i >= 0; i--) {
    hits[i] = from + end;
    end = back[i * n + end];
  }
  return { score: best, hits };
}

// {tier, score, hits} or null. Tier 1: the query fits in the file name.
function match(file, q, inNameToo) {
  if (inNameToo) {
    const a = align(file, q, file.name);
    if (a) return { tier: 1, ...a };
  }
  const a = align(file, q, 0);
  return a ? { tier: 0, ...a } : null;
}

function filter() {
  const q = Array.from(input.value.replace(/\s+/g, "").replace(/\\/g, "/")).map((c) => c.toLowerCase());
  if (!q.length) {
    const byPath = new Map(files.map((f) => [f.path, f]));
    const first = opts.openPaths().map((p) => byPath.get(p)).filter(Boolean);
    const firstSet = new Set(first);
    results = [...first, ...files.filter((f) => !firstSet.has(f))].map((file) => ({ file, hits: [] }));
  } else {
    const inNameToo = !q.includes("/");
    results = [];
    for (const file of files) {
      const r = match(file, q, inNameToo);
      if (r) results.push({ file, ...r });
    }
    results.sort((a, b) => b.tier - a.tier || b.score - a.score ||
      a.file.chars.length - b.file.chars.length || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0));
  }
  selected = 0;
  render();
}

// `chars[from..to)` into `parent`, the matched characters in .qo-hit spans.
function appendMarked(parent, chars, from, to, hits) {
  let text = "";
  let marked = false;
  const flush = () => {
    if (text) parent.append(marked ? el("span", "qo-hit", text) : document.createTextNode(text));
    text = "";
  };
  for (let i = from; i < to; i++) {
    const hit = hits.has(i);
    if (hit !== marked) { flush(); marked = hit; }
    text += chars[i];
  }
  flush();
}

function row(r, i) {
  const { chars, name } = r.file;
  const hits = new Set(r.hits);
  const li = el("li", "qo-row");
  li.id = `qo-row-${i}`;
  li.setAttribute("role", "option");
  li.dataset.index = String(i);
  li.title = r.file.path;
  const nameEl = el("span", "qo-name");
  appendMarked(nameEl, chars, name, chars.length, hits);
  const dirEl = el("span", "qo-dir");
  appendMarked(dirEl, chars, 0, Math.max(0, name - 1), hits);   // without the last "/"
  li.append(nameEl, dirEl);
  return li;
}

function render() {
  list.replaceChildren(...results.slice(0, MAX_ROWS).map(row));
  const notes = [];
  if (state === "loading") notes.push("Listing files…");
  else if (state === "error") notes.push(errorText);
  else if (state === "ready" && !results.length) {
    notes.push(files.length ? "No matching files." : "No files in this folder.");
  }
  if (results.length > MAX_ROWS) {
    notes.push(`Showing ${MAX_ROWS} of ${results.length.toLocaleString()}; type more to narrow it down.`);
  }
  if (truncated) {
    notes.push(`Only the first ${files.length.toLocaleString()} files are listed; this folder has more.`);
  }
  note.replaceChildren(...notes.map((t) => el("div", "", t)));
  note.hidden = !notes.length;
  note.classList.toggle("error", state === "error");
  showSelected();
}

function showSelected() {
  const rows = list.children;
  for (const r of list.querySelectorAll(".qo-selected")) {
    r.classList.remove("qo-selected");
    r.setAttribute("aria-selected", "false");
  }
  const r = rows[selected];
  if (r) {
    r.classList.add("qo-selected");
    r.setAttribute("aria-selected", "true");
    r.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", r.id);
  } else {
    input.removeAttribute("aria-activedescendant");
  }
}

function move(by, wrap) {
  const count = list.children.length;
  if (!count) return;
  selected = wrap ? (selected + by + count) % count : Math.max(0, Math.min(count - 1, selected + by));
  showSelected();
}

async function load() {
  const mine = ++token;
  state = "loading";
  files = [];
  truncated = false;
  results = [];
  const slow = setTimeout(() => { if (mine === token && state === "loading") render(); }, LOADING_MS);
  try {
    const r = await neel.listFiles();
    if (mine !== token) return;
    files = r.paths.map(prepare);
    truncated = r.truncated;
    state = "ready";
  } catch (e) {
    if (mine !== token) return;
    state = "error";
    errorText = `Could not list the files: ${e.message}`;
  } finally {
    clearTimeout(slow);
  }
  filter();
}

export function openQuickOpen() {
  if (!box.hidden) { input.focus(); return; }
  const focused = document.activeElement;
  returnFocus = focused && focused !== document.body ? focused : null;
  input.value = "";
  list.replaceChildren();
  note.hidden = true;
  box.hidden = false;
  input.focus();
  load();
}

// Closes the box; with `restore`, the focus goes back where it was. Returns
// the element that had it.
function close(restore) {
  token++;
  box.hidden = true;
  list.replaceChildren();
  files = [];
  results = [];
  state = "idle";
  const target = returnFocus;
  returnFocus = null;
  if (restore && target?.isConnected) target.focus();
  return target;
}

async function accept(i) {
  const r = results[i];
  if (!r) return;
  const target = close(false);
  const doc = await opts.open(r.file.path);
  if (!doc && target?.isConnected) target.focus();   // refused: the editor shows why
}

function onKey(e) {
  switch (e.key) {
    case "ArrowDown": move(1, true); break;
    case "ArrowUp": move(-1, true); break;
    case "PageDown": move(PAGE, false); break;
    case "PageUp": move(-PAGE, false); break;
    case "Enter": accept(selected); break;
    case "Escape": close(true); break;
    case "Tab": break;   // keep the focus in the box
    default: return;
  }
  e.preventDefault();
  e.stopPropagation();
}

export function setupQuickOpen(options) {
  opts = options;
  box = el("div", "qo-box");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Quick open");
  box.hidden = true;
  input = el("input", "qo-input");
  input.type = "text";
  input.placeholder = "Search files by name…";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-label", "Search files by name");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "qo-list");
  list = el("ul", "qo-list");
  list.id = "qo-list";
  list.setAttribute("role", "listbox");
  note = el("div", "qo-note");
  note.hidden = true;
  box.append(input, list, note);
  options.host.append(box);

  input.addEventListener("input", () => { if (state === "ready") filter(); });
  input.addEventListener("keydown", onKey);
  list.addEventListener("mousedown", (e) => e.preventDefault());   // keep the focus in the input
  list.addEventListener("click", (e) => {
    const r = e.target.closest(".qo-row");
    if (r) accept(Number(r.dataset.index));
  });

  // A click outside closes the box. When the click didn't focus anything
  // itself, the focus goes back where it was.
  document.addEventListener("mousedown", (e) => {
    if (box.hidden || box.contains(e.target)) return;
    const target = close(false);
    setTimeout(() => {
      const now = document.activeElement;
      if ((!now || now === document.body) && target?.isConnected) target.focus();
    }, 0);
  }, true);

  window.addEventListener("keydown", (e) => {
    const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod || e.altKey || e.shiftKey || e.key.toLowerCase() !== "p") return;
    e.preventDefault();
    e.stopPropagation();
    openQuickOpen();
  }, true);
}
