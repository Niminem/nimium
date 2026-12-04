// mentionlist.js - the `@` list over a chat's message box: the workspace's
// files and folders, picked as a reference (decided 2026-12-03,
// docs/chat.md "@ mentions").
//
// It opens while the cursor is in a word that starts with `@`, where a
// word starts at the start of the message or after a space or a new line
// (so `name@example.com` never opens it). `@edi` lists the files and
// folders matching `edi`. A pick replaces the whole word with
// "(Reference: <path>)", the form Mod+L and drags from the tree use (app.js
// hands it in as `format`): the path relative to the workspace, a folder's
// ending in `/`. Nothing of the file is copied; Claude reads it itself.
//
// The list is quick open's (`neel.listFiles`: no dot-folders, nimcache or
// files git ignores, capped): asked for each time the list opens, kept while it stays open.
// It has files only, so the folders are the files' parent folders; an
// empty folder never shows.
//
// Order: a match on the name beats one that needs the folders. Names that
// start with the text, then names with a word that does (`view` finds
// `bigview.js`), then names that contain it, then paths that contain it,
// then names that have its characters in order (`edjs` finds
// `editor.js`). A text with a `/` matches the path instead (start,
// contains, in order). Within each, folders first (the user's choice),
// then shallower paths, then by name. A bare `@` lists the files open in
// editor tabs, then the workspace's top folders and files. Each row has
// the name and, greyed, its folder, so two files of the same name tell
// apart without the mouse; hovering shows the whole path.
//
// Keys as in slashlist.js: arrows move, Enter or Tab picks, a click picks,
// Escape closes it until the cursor leaves that word. With no match the
// list closes, so Enter sends the text as typed.
//
// app.js owns the message box: it calls `keydown` first from its own
// keydown handler (true: the key was used here) and `update` after an
// input. Text goes in with `textContent` only.

const MAX_ROWS = 100;
const LOADING_MS = 150;   // say "Listing files…" after this long

export function attachMentionList(input, host, opts) {
  // opts: listFiles() -> Promise<{paths, truncated}>, openPaths() -> [rel],
  // format(path) -> the reference text.
  const list = document.createElement("div");
  list.className = "mention-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Files and folders");
  list.id = `mention-list-${Math.random().toString(36).slice(2)}`;
  list.hidden = true;
  host.append(list);

  let items = [];          // {path, name, dir, isDir}, in order
  let selected = 0;
  let dismissed = -1;      // Escape: the start of the word it was pressed in
  let entries = null;      // the workspace's files and folders, while open
  let truncated = false;
  let loading = null;      // the pending listFiles promise
  let gen = 0;             // a newer opening outdates an older answer
  let loadingTimer = 0;

  // The `@` word around the cursor: { start, end, typed }, else null.
  function word() {
    const v = input.value;
    if (input.selectionStart !== input.selectionEnd) return null;
    const caret = input.selectionStart;
    let start = caret;
    while (start > 0 && !/\s/.test(v[start - 1])) start--;
    if (v[start] !== "@" || caret <= start) return null;
    let end = caret;
    while (end < v.length && !/\s/.test(v[end])) end++;
    return { start, end, typed: v.slice(start + 1, caret) };
  }

  function load() {
    if (entries || loading) return;
    const my = ++gen;
    loading = Promise.resolve(opts.listFiles()).then((r) => {
      if (my !== gen) return;
      const out = [];
      const dirs = new Set();
      for (const p of r.paths) {
        out.push(entry(p, false));
        for (let i = p.indexOf("/"); i >= 0; i = p.indexOf("/", i + 1)) dirs.add(p.slice(0, i));
      }
      for (const d of dirs) out.push(entry(d, true));
      entries = out;
      truncated = r.truncated;
    }).catch((e) => {
      if (my !== gen) return;
      console.warn("No @ list: listFiles failed:", e);
      entries = [];
    }).finally(() => {
      if (my !== gen) return;
      loading = null;
      clearTimeout(loadingTimer);
      update();
    });
    loadingTimer = setTimeout(() => { if (my === gen && loading) draw("Listing files…"); }, LOADING_MS);
  }

  function entry(path, isDir) {
    const slash = path.lastIndexOf("/");
    const name = path.slice(slash + 1);
    return {
      path, isDir, name, lname: name.toLowerCase(), lpath: path.toLowerCase(),
      dir: slash < 0 ? "" : path.slice(0, slash), depth: path.split("/").length,
    };
  }

  const inOrder = (text, q) => {
    let i = 0;
    for (const ch of text) if (ch === q[i] && ++i === q.length) return true;
    return q.length === 0;
  };

  // Lower is better; -1: no match.
  function rank(e, q) {
    if (q.includes("/")) {
      const p = e.lpath + (e.isDir ? "/" : "");
      if (p.startsWith(q)) return 0;
      if (p.includes(q)) return 1;
      return inOrder(p, q.replace(/\//g, "")) ? 2 : -1;
    }
    if (e.lname.startsWith(q)) return 0;
    if (e.lname.split(/[\s.\-_]/).some((part) => part.startsWith(q))) return 1;
    if (e.lname.includes(q)) return 2;
    if (e.lpath.includes(q)) return 3;
    return inOrder(e.lname, q) ? 4 : -1;
  }

  const order = (a, b) =>
    (b.isDir - a.isDir) || (a.depth - b.depth) ||
    a.lname.localeCompare(b.lname) || a.path.localeCompare(b.path);

  // A bare `@`: the open tabs' files, then the top folders and files.
  function bare() {
    const byPath = new Map(entries.filter((e) => !e.isDir).map((e) => [e.path, e]));
    const open = opts.openPaths().map((p) => byPath.get(p)).filter(Boolean);
    const shown = new Set(open);
    const top = entries.filter((e) => e.depth === 1 && !shown.has(e)).sort(order);
    return [...open, ...top];
  }

  function hide() {
    items = [];
    if (list.hidden) return;
    list.hidden = true;
    input.removeAttribute("aria-activedescendant");
    input.setAttribute("aria-expanded", "false");
  }

  // Hides the list and forgets the files: the next `@` asks again, as
  // files come and go. While the cursor stays in one `@` word they're kept.
  function close() {
    hide();
    entries = null;
    loading = null;
    clearTimeout(loadingTimer);
    gen++;
  }

  function update() {
    const at = document.activeElement === input ? word() : null;
    if (!at) { dismissed = -1; close(); return; }
    if (at.start !== dismissed) dismissed = -1;
    if (dismissed >= 0) { hide(); return; }
    input.setAttribute("aria-controls", list.id);
    if (!entries) {
      load();
      return;
    }
    const q = at.typed.toLowerCase().replace(/\\/g, "/");
    const prev = items[selected]?.path;
    if (!q) {
      items = bare().slice(0, MAX_ROWS);
    } else {
      items = entries
        .map((e) => ({ e, r: rank(e, q) }))
        .filter((x) => x.r >= 0)
        .sort((a, b) => a.r - b.r || order(a.e, b.e))
        .slice(0, MAX_ROWS)
        .map((x) => x.e);
    }
    if (!items.length) { hide(); return; }
    const keep = items.findIndex((e) => e.path === prev);
    selected = keep >= 0 ? keep : 0;
    draw(truncated ? "Not every file is listed: the workspace has too many." : "");
  }

  function draw(note) {
    list.replaceChildren();
    if (note) {
      const n = document.createElement("div");
      n.className = "mention-note";
      n.textContent = note;
      list.append(n);
    }
    items.forEach((e, i) => {
      const row = document.createElement("div");
      row.className = "mention-row";
      row.id = `${list.id}-${i}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === selected));
      const name = document.createElement("span");
      name.className = "mention-name";
      name.textContent = e.isDir ? e.name + "/" : e.name;
      row.append(name);
      if (e.dir) {
        const dir = document.createElement("span");
        dir.className = "mention-dir";
        dir.textContent = e.dir;
        row.append(dir);
      }
      row.title = e.isDir ? e.path + "/" : e.path;
      list.append(row);
    });
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    showSelected();
  }

  function showSelected() {
    const rows = list.querySelectorAll(".mention-row");
    rows.forEach((r, i) => r.setAttribute("aria-selected", String(i === selected)));
    const row = rows[selected];
    if (row) {
      input.setAttribute("aria-activedescendant", row.id);
      row.scrollIntoView({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function choose(i) {
    const e = items[i];
    const at = word();
    if (!e || !at) { close(); return; }
    // One space after it: the one already there, or a new one.
    const spaced = input.value[at.end] === " ";
    const text = opts.format(e.isDir ? e.path + "/" : e.path) + (spaced ? "" : " ");
    input.setRangeText(text, at.start, at.end, "end");
    const caret = at.start + text.length + (spaced ? 1 : 0);
    input.setSelectionRange(caret, caret);
    close();
    input.dispatchEvent(new Event("input", { bubbles: true }));   // the box's height
  }

  // True when the key was used here (app.js then leaves it alone).
  function keydown(e) {
    if (list.hidden || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return false;
    const n = items.length;
    if (e.key === "Escape") {
      dismissed = word()?.start ?? -1;
      hide();
    } else if (e.key === "ArrowDown" && n) {
      selected = (selected + 1) % n;
      showSelected();
    } else if (e.key === "ArrowUp" && n) {
      selected = (selected - 1 + n) % n;
      showSelected();
    } else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && n) {
      choose(selected);
    } else {
      return false;
    }
    e.preventDefault();
    return true;
  }

  list.addEventListener("mousedown", (e) => e.preventDefault());   // keep the focus in the box
  list.addEventListener("click", (e) => {
    const row = e.target.closest(".mention-row");
    if (row) choose([...list.querySelectorAll(".mention-row")].indexOf(row));
  });
  input.addEventListener("blur", close);
  input.addEventListener("click", update);
  input.addEventListener("keyup", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") update();
  });

  return { keydown, update, close };
}
