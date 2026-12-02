// bigview.js - the viewer for files over 50 MB, in the editor area.
//
// A text file over MAX_TEXT_SIZE (editor.js) opens here, read-only, instead
// of in CodeMirror: the page never holds the whole file. The server keeps a
// sparse index of the file's lines and reads ranges of them (bigfile.nim:
// `bigOpen`, `bigLines`, `bigFind`); this module shows the lines on screen
// and keeps a few hundred more around them (MARGIN, dropped past KEEP).
// editor.js owns the tab (`doc.big`, the file's {size, mtime, lines, bom}),
// like an image tab: an empty, locked CodeMirror doc stays hidden under
// `#big-view`, so the features that walk the tabs skip it.
//
// Layout: `#big-view` lies over the editor in `#doc-host`, like
// `#img-view`. A row of three: the line numbers, the text (rows of
// `white-space: pre`, no wrap, its own horizontal scrollbar), and a narrow
// native vertical scrollbar (`.bigview-vscroll`, an empty spacer inside)
// that stands for the whole file. Only the rows on screen exist; `top` (the
// line at the top edge, 0-based, fractional) decides which. Chrome caps an
// element's height (about 33M px), so past MAX_SPACER px of lines the
// scrollbar is scaled: its position is a fraction of the file, not a pixel
// offset. The wheel and the keys move `top` by lines directly (the wheel
// over the viewer is always ours), and the scrollbar follows.
//
// Keys with the focus in the viewer: arrows, Page Up / Down, Mod+Home /
// Mod+End, Home (back to the left edge), Mod+F (find), Ctrl+G or Mod+Alt+G
// (go to line, as in text tabs), F3 with the find bar open (next /
// previous; Cmd+G too on macOS, and Mod+G inside the find bar).
//
// Select and copy: the browser's own selection over the rows on screen, so
// a copy holds at most a screenful (the line numbers and the "line cut"
// markers are not selectable). Scrolling redraws the rows and loses it.
// Mod+L hands editor.js the selection's lines (`selectedLines`) for a
// reference in the chat, so that is a screenful at most too.
//
// Long lines arrive cut at the server's MaxLineBytes with a marker saying
// how long the line is. Invalid UTF-8 arrives as U+FFFD.
//
// Find (Mod+F): its own bar, styled like the editor's (findpanel.js), plain
// text with Aa and whole word, no regex, searched on the server only on
// Enter (as find in files: a scan of hundreds of MB is not run per key).
// `bigFind` answers one chunk at a time; the page asks for the next while
// the search is still the newest one (a newer search, closing the bar or a
// change on disk stop it), so the counter fills in as the scan goes ("3 of
// 120…"). The first match at or below the screen's top is shown as soon as
// it is found. Enter / Shift+Enter (or the arrows) go to the next /
// previous one, which loads the lines around it. At most MAX_MATCHES are
// kept. Matches on screen are highlighted; columns are bytes from the
// server, turned into string positions with the line's text.
//
// Changes on disk: editor.js's 2 s check calls `refresh(info)` with the
// file's new state. The rows on screen stay until the new text arrives (no
// flicker), and a view that was at the bottom stays there, so a growing log
// shows its new lines.
//
// `goTo(line, col, toCol)` (find in files, problems, links) centers the line
// and highlights the byte columns. `info()` gives the status bar the line at
// the top and the line count; `onChange` fires when they change.

import { isMod } from "./textfind.js";

const MARGIN = 300;            // lines loaded above and below the screen
const KEEP = 3000;             // lines kept around the screen
const MAX_SPACER = 8_000_000;  // px: the scrollbar's spacer, scaled past this
const MAX_MATCHES = 100_000;
const H_STEP = 40;             // px per Left / Right

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const SVG = "http://www.w3.org/2000/svg";
function iconButton(path, title, onClick) {
  const b = el("button", "icon findbar-icon");
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title.replace(/ \(.*\)$/, ""));
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", path);
  svg.append(p);
  b.append(svg);
  b.addEventListener("click", onClick);
  return b;
}

function toggle(label, title, inner) {
  const b = el("button", "find-opt");
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  b.setAttribute("aria-pressed", "false");
  if (inner) b.append(el(inner, null, label)); else b.textContent = label;
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", () => b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true")));
  return b;
}

// The string index in `text` of a 1-based UTF-8 byte column.
function indexOfByte(text, col) {
  let bytes = 0, i = 0;
  while (i < text.length && bytes < col - 1) {
    const cp = text.codePointAt(i);
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    i += cp > 0xffff ? 2 : 1;
  }
  return i;
}

const sizeText = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);

// Options:
//   pane           the #big-view element, over the editor
//   onChange()     the top line or the line count changed (the status bar)
//   onReference()  Mod+L: the selection's lines to the chat (editor.js)
export function setupBigView({ pane, onChange, onReference }) {
  const body = el("div", "bigview-body");
  body.tabIndex = 0;
  body.setAttribute("role", "document");
  const gutter = el("div", "bigview-gutter");
  const nums = el("div", "bigview-rows");
  gutter.append(nums);
  const text = el("div", "bigview-text");
  const rowsBox = el("div", "bigview-rows");
  text.append(rowsBox);
  const vscroll = el("div", "bigview-vscroll");
  const spacer = el("div", "bigview-spacer");
  vscroll.append(spacer);
  body.append(gutter, text, vscroll);
  const msg = el("div", "bigview-msg");
  msg.setAttribute("role", "status");
  msg.hidden = true;

  // The find bar.
  const field = el("input", "findbar-input");
  field.type = "text";
  field.placeholder = "Find (Enter)";
  field.setAttribute("aria-label", "Find");
  field.spellcheck = false;
  field.autocomplete = "off";
  const caseBtn = toggle("Aa", "Match case");
  const wordBtn = toggle("ab", "Whole word", "u");
  const box = el("div", "findbar-box");
  box.append(field, caseBtn, wordBtn);
  const count = el("span", "findbar-count");
  count.setAttribute("role", "status");
  const row = el("div", "findbar-row");
  row.append(el("span", "findbar-indent"), box, count,
    iconButton("M8 13V3M4 7l4-4 4 4", "Previous match (Shift+Enter)", () => step(-1)),
    iconButton("M8 3v10M4 9l4 4 4-4", "Next match (Enter)", () => step(1)),
    el("span", "findbar-gap"),
    iconButton("M4 4l8 8M12 4l-8 8", "Close (Esc)", () => closeFind()));
  const bar = el("div", "findbar bigview-findbar");
  bar.setAttribute("role", "search");
  bar.append(row);
  bar.hidden = true;
  pane.append(bar, body, msg);

  let src = null;           // {path(), info} while shown
  let total = 1;
  let top = 0;              // the line at the top edge, 0-based, fractional
  let lh = 20;              // px per row, measured on show
  const cache = new Map();  // line (1-based) -> {text, cut, bytes, gen}
  let gen = 0;              // bumped by show and refresh: older answers are stale
  let loading = false;
  let settingScroll = null; // the scrollTop we set, so its scroll event is ignored
  let mark = null;          // {line, col, toCol}: what goTo highlights
  const textRows = [], numRows = [];
  // find
  let search = null;        // {query, matchCase, wholeWord, seq, matches, current, done, capped}
  let searchSeq = 0;

  const rowsOnScreen = () => Math.max(1, Math.floor(text.clientHeight / lh));
  const maxTop = () => Math.max(0, total - rowsOnScreen());

  function layout() {
    spacer.style.height = `${Math.min(total * lh, MAX_SPACER)}px`;
    gutter.style.minWidth = `calc(${String(total).length}ch + 20px)`;   // + its padding
    syncScrollbar();
  }

  function syncScrollbar() {
    const range = vscroll.scrollHeight - vscroll.clientHeight;
    const want = maxTop() > 0 ? Math.round((top / maxTop()) * range) : 0;
    if (Math.abs(vscroll.scrollTop - want) >= 1) {
      settingScroll = want;
      vscroll.scrollTop = want;
    }
  }

  vscroll.addEventListener("scroll", () => {
    if (settingScroll !== null && Math.abs(vscroll.scrollTop - settingScroll) < 2) { settingScroll = null; return; }
    settingScroll = null;
    const range = vscroll.scrollHeight - vscroll.clientHeight;
    top = range > 0 ? (vscroll.scrollTop / range) * maxTop() : 0;
    render();
  });

  function scrollTo(line) {
    top = Math.min(Math.max(line, 0), maxTop());
    syncScrollbar();
    render();
  }

  body.addEventListener("wheel", (e) => {
    if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;   // sideways: native
    e.preventDefault();
    const lines = e.deltaMode === 1 ? e.deltaY : e.deltaMode === 2 ? e.deltaY * rowsOnScreen() : e.deltaY / lh;
    scrollTo(top + lines);
  }, { passive: false });

  body.addEventListener("keydown", (e) => {
    const mod = isMod(e);
    const key = e.key.toLowerCase();
    const page = Math.max(1, rowsOnScreen() - 1);
    if (mod && !e.shiftKey && !e.altKey && key === "f") openFind();
    else if (mod && !e.shiftKey && !e.altKey && key === "l") onReference?.();
    else if ((e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && key === "g") || (mod && e.altKey && key === "g")) askLine();
    else if (search && (e.key === "F3" || (mod && key === "g"))) step(e.shiftKey ? -1 : 1);
    else if (e.key === "Escape" && !bar.hidden) closeFind();
    else if (e.key === "ArrowDown") scrollTo(Math.round(top) + 1);
    else if (e.key === "ArrowUp") scrollTo(Math.round(top) - 1);
    else if (e.key === "PageDown" || (e.key === " " && !e.shiftKey)) scrollTo(Math.round(top) + page);
    else if (e.key === "PageUp" || (e.key === " " && e.shiftKey)) scrollTo(Math.round(top) - page);
    else if (e.key === "Home" && mod) scrollTo(0);
    else if (e.key === "End" && mod) scrollTo(maxTop());
    else if (e.key === "Home") text.scrollLeft = 0;
    else if (e.key === "ArrowRight") text.scrollLeft += H_STEP;
    else if (e.key === "ArrowLeft") text.scrollLeft -= H_STEP;
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  new ResizeObserver(() => { if (src) { layout(); render(); } }).observe(body);

  // --- drawing ---

  // [from, to, current] string ranges to highlight on line `n`.
  function highlightsOn(n, line) {
    const out = [];
    if (search?.matches.length) {
      const ms = search.matches;
      let lo = 0, hi = ms.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (ms[mid].line < n) lo = mid + 1; else hi = mid; }
      for (let i = lo; i < ms.length && ms[i].line === n; i++) {
        out.push([indexOfByte(line.text, ms[i].col), indexOfByte(line.text, ms[i].endCol), i === search.current]);
      }
    }
    if (mark?.line === n) {
      out.push([indexOfByte(line.text, mark.col), indexOfByte(line.text, mark.toCol ?? mark.col), true]);
    }
    return out;
  }

  function drawRow(i, n) {
    const rowEl = textRows[i], num = numRows[i];
    if (n > total) {
      if (rowEl.dataset.key !== "") { rowEl.dataset.key = ""; rowEl.replaceChildren(); num.textContent = ""; }
      return;
    }
    const line = cache.get(n);
    const marks = line ? highlightsOn(n, line) : [];
    const key = `${n}:${line ? line.gen : "-"}:${mark?.line === n}:${marks.join(";")}`;
    if (rowEl.dataset.key === key) return;
    rowEl.dataset.key = key;
    num.textContent = String(n);
    rowEl.classList.toggle("bigview-loading", !line);
    rowEl.classList.toggle("bigview-marked", mark?.line === n);
    if (!line) { rowEl.replaceChildren(); return; }
    const parts = [];
    let at = 0;
    for (const [from, to, current] of marks.sort((a, b) => a[0] - b[0] || b[2] - a[2])) {   // overlapping: the current one wins
      if (from < at || to < from) continue;
      if (from > at) parts.push(document.createTextNode(line.text.slice(at, from)));
      const hl = el("span", current ? "bigview-match bigview-current" : "bigview-match", line.text.slice(from, to));
      if (to === from) hl.classList.add("bigview-caret");
      parts.push(hl);
      at = to;
    }
    if (at < line.text.length || !parts.length) parts.push(document.createTextNode(line.text.slice(at)));
    if (line.cut) parts.push(el("span", "bigview-cut", ` … line cut (${sizeText(line.bytes)})`));
    rowEl.replaceChildren(...parts);
  }

  function render() {
    if (!src) return;
    const rows = Math.ceil(text.clientHeight / lh) + 1;
    while (textRows.length < rows) {
      textRows.push(rowsBox.appendChild(el("div", "bigview-row")));
      numRows.push(nums.appendChild(el("div", "bigview-num")));
    }
    while (textRows.length > rows) { textRows.pop().remove(); numRows.pop().remove(); }
    const first = Math.floor(top) + 1;
    const shift = `translateY(${-(top - Math.floor(top)) * lh}px)`;
    rowsBox.style.transform = nums.style.transform = shift;
    for (let i = 0; i < rows; i++) drawRow(i, first + i);
    load(first, rows);
    revealMark();
    onChange?.();
  }

  // Brings the highlighted match into view sideways, once it is drawn.
  let markPending = false;
  function revealMark() {
    if (!markPending) return;
    const hl = rowsBox.querySelector(".bigview-current");
    if (!hl) return;
    markPending = false;
    const left = hl.offsetLeft, right = left + hl.offsetWidth;
    if (left < text.scrollLeft || right > text.scrollLeft + text.clientWidth) {
      text.scrollLeft = Math.max(0, left - text.clientWidth / 3);
    }
  }

  // --- loading ---

  const fresh = (n) => cache.get(n)?.gen === gen;

  function load(first, rows) {
    if (loading || !src) return;
    const lo = Math.max(1, first - MARGIN), hi = Math.min(total, first + rows + MARGIN);
    let start = 0;
    for (let n = first; n <= Math.min(total, first + rows); n++) if (!fresh(n)) { start = n; break; }
    if (!start) for (let n = lo; n <= hi; n++) if (!fresh(n)) { start = n; break; }
    if (!start) return;
    const g = gen;
    loading = true;
    neel.bigLines(src.path(), start, hi - start + 1).then((res) => {
      if (g !== gen) return;
      if (res.info.mtime !== src.info.mtime || res.info.size !== src.info.size) {
        refresh(res.info);   // newer than the last disk check: the answer is from the new file
        return;
      }
      msg.hidden = true;
      res.lines.forEach((line, i) => cache.set(res.first + i, { ...line, gen }));
      for (const n of cache.keys()) if (Math.abs(n - first) > KEEP) cache.delete(n);
    }).catch((e) => {
      if (g !== gen) return;
      msg.textContent = `Could not read ${src.path()}: ${e.message}`;
      msg.hidden = false;
      gen++;   // the rows stay as they were; the next scroll or refresh asks again
    }).finally(() => {
      loading = false;
      if (g === gen) render();
    });
  }

  // --- go to line ---

  function askLine() {
    const answer = prompt(`Go to line (1 - ${total.toLocaleString()}):`, String(Math.floor(top) + 1));
    body.focus();
    const n = parseInt(answer ?? "", 10);
    if (n > 0) goTo(Math.min(n, total), 1);
  }

  function goTo(line, col = 1, toCol = null) {
    mark = { line, col, toCol };
    markPending = true;
    scrollTo(line - 1 - Math.floor(rowsOnScreen() / 2));
  }

  // --- find ---

  function openFind() {
    bar.hidden = false;
    const sel = window.getSelection()?.toString() ?? "";
    if (sel && !sel.includes("\n")) field.value = sel;
    field.focus();
    field.select();
  }

  function closeFind() {
    bar.hidden = true;
    search = null;
    searchSeq++;
    count.textContent = "";
    render();
    body.focus();
  }

  function showCount() {
    if (!search) { count.textContent = ""; return; }
    const n = search.matches.length;
    const more = search.done ? (search.capped ? "+" : "") : "…";
    count.textContent = n === 0 ? (search.done ? "No results" : "Searching…")
      : search.current >= 0 ? `${search.current + 1} of ${n.toLocaleString()}${more}`
      : `${n.toLocaleString()}${more} found`;
    count.classList.toggle("findbar-none", n === 0 && search.done);
  }

  function showMatch(i) {
    search.current = i;
    mark = null;
    markPending = true;
    const m = search.matches[i];
    const rows = rowsOnScreen();
    if (m.line - 1 < top || m.line > top + rows - 1) scrollTo(m.line - 1 - Math.floor(rows / 2));
    else render();
    showCount();
  }

  function step(dir) {
    if (!search || search.query !== field.value || search.matchCase !== pressed(caseBtn) ||
        search.wholeWord !== pressed(wordBtn)) { startSearch(); return; }
    const n = search.matches.length;
    if (!n) return;
    showMatch(search.current < 0 ? 0 : (search.current + dir + n) % n);
  }

  const pressed = (b) => b.getAttribute("aria-pressed") === "true";

  async function startSearch() {
    const query = field.value;
    if (!query || !src) { search = null; showCount(); render(); return; }
    const seq = ++searchSeq;
    search = { query, matchCase: pressed(caseBtn), wholeWord: pressed(wordBtn), matches: [], current: -1, done: false, capped: false };
    const s = search;
    showCount();
    render();
    const fromLine = Math.floor(top) + 1;
    let at = 0, line = 1;
    try {
      while (at >= 0) {
        const res = await neel.bigFind(src.path(), query, s.matchCase, s.wholeWord, at, line);
        if (seq !== searchSeq) return;
        for (const m of res.matches) {
          if (s.matches.length >= MAX_MATCHES) { s.capped = true; break; }
          s.matches.push(m);
        }
        if (s.current < 0) {
          const i = s.matches.findIndex((m) => m.line >= fromLine);
          if (i >= 0) showMatch(i);
        }
        at = s.capped ? -1 : res.nextByte;
        line = res.nextLine;
        showCount();
        render();
      }
    } catch (e) {
      if (seq !== searchSeq) return;
      count.textContent = "Search failed";
      count.title = e.message;
    }
    s.done = true;
    if (s.current < 0 && s.matches.length) showMatch(0);   // all of them above the screen
    showCount();
  }

  field.addEventListener("keydown", (e) => {
    const mod = isMod(e);
    if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
    else if (e.key === "Escape") closeFind();
    else if (e.key === "F3" || (mod && e.key.toLowerCase() === "g")) step(e.shiftKey ? -1 : 1);
    else if (mod && e.key.toLowerCase() === "f") field.select();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  bar.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); }
  });

  // --- the API editor.js uses ---

  // The file changed on disk (`info` from `bigOpen`).
  function refresh(info) {
    if (!src) return;
    const atBottom = total > rowsOnScreen() && top >= maxTop() - 0.5;
    src.info = info;
    total = info.lines;
    gen++;
    loading = false;
    if (search) {
      searchSeq++;
      search = null;
      count.textContent = "File changed: Enter searches again";
    }
    layout();
    top = atBottom ? maxTop() : Math.min(top, maxTop());
    syncScrollbar();
    render();
  }

  return {
    // `source`: {path() (follows renames), info}; `state`: what `state` gave.
    show(source, state = null) {
      src = source;
      total = source.info.lines;
      cache.clear();
      gen++;
      loading = false;
      mark = null;
      search = null;
      searchSeq++;
      bar.hidden = true;
      count.textContent = "";
      msg.hidden = true;
      pane.hidden = false;
      const probe = rowsBox.appendChild(el("div", "bigview-row", "x"));
      lh = probe.getBoundingClientRect().height || 20;
      probe.remove();
      for (const r of textRows) r.dataset.key = "-";
      top = Math.min(state?.top ?? 0, Math.max(0, total - 1));
      layout();
      top = Math.min(top, maxTop());
      syncScrollbar();
      render();
      text.scrollLeft = state?.left ?? 0;
    },
    hide() {
      if (!src) return;
      src = null;
      searchSeq++;
      search = null;
      cache.clear();
      gen++;
      pane.hidden = true;
      textRows.forEach((r) => { r.dataset.key = "-"; r.replaceChildren(); });
    },
    focus() { body.focus(); },
    refresh,
    goTo,
    get state() { return src ? { top, left: text.scrollLeft } : null; },
    info() { return { line: Math.floor(top) + 1, lines: total }; },
    // The selected text if it lies on one line, else "" (find in files).
    selectedText() {
      const sel = window.getSelection();
      if (!sel?.rangeCount || !rowsBox.contains(sel.getRangeAt(0).commonAncestorContainer)) return "";
      const t = sel.toString().trim();
      return t.includes("\n") ? "" : t;
    },
    // The lines the selection covers, [from, to] (1-based), or null when
    // nothing in the viewer is selected (Mod+L). A selection that ends at
    // the very start of a row leaves that row out, as in text tabs.
    selectedLines() {
      const sel = window.getSelection();
      if (!sel?.rangeCount || sel.isCollapsed) return null;
      const range = sel.getRangeAt(0);
      if (!body.contains(range.commonAncestorContainer)) return null;
      const hit = [];
      textRows.forEach((r, i) => {
        const n = Number(numRows[i].textContent);
        if (n && range.intersectsNode(r)) hit.push({ r, n });
      });
      if (!hit.length) return null;
      if (hit.length > 1) {
        const part = document.createRange();   // what is selected of the last row
        part.setStart(hit[hit.length - 1].r, 0);
        part.setEnd(range.endContainer, range.endOffset);
        if (part.toString() === "") hit.pop();
      }
      return [hit[0].n, hit[hit.length - 1].n];
    },
  };
}
