// mdpreview.js - the Markdown preview in the editor area.
//
// A Markdown tab (`.md`, `.markdown`) switches between its source and a
// read-only preview: Mod+Shift+V (Cmd on macOS, Ctrl elsewhere) or the
// button on the tab, both in editor.js, which owns the tabs and decides
// when the preview shows. This module draws the preview with markdown.js
// in `#md-preview` (index.html), which lies over the editor inside
// `#doc-host`, and handles what happens inside it. The editor stays laid
// out underneath (only invisible), so CodeMirror keeps its scroll position
// and can still scroll while covered.
//
// It renders from the tab's own text, unsaved changes included. While it
// shows, the text changes only from outside (Claude's edits, the disk
// check, a reload), and editor.js calls `refresh()`, which renders again
// after REFRESH_MS, keeping the scroll position. So does the emoji map
// arriving (markdown.js loads it on the first `:name:` it meets).
//
// Links (classified by markdown.js): web links open in a new browser tab
// by themselves; `#heading` scrolls the preview (to a heading or an HTML
// `id` / `<a name>`, all in `data-md-id`); a relative path is
// resolved against the file's folder (a leading `/` against the
// workspace), and then a folder is shown in the file tree, a file opens in
// the editor (`#L12` at that line; another Markdown file opens in its
// preview, at `#heading` if given), and anything else is reported in a
// notice. Files outside the workspace (stdlib, dropped from the OS) have no
// folder in the workspace, so their relative links and images don't
// resolve. Images come from Nimium's `GET /workspace/<path>` route, asked
// only for the image types it serves.
//
// Scroll sync, as asked for (2026-11-30): going to the preview puts the
// block holding the cursor at the height the cursor had in the editor
// (`scrollToLine`). Going back to the source moves the editor to the
// preview's top block only if the preview was scrolled (`topLine`).
// Double-clicking in the preview goes to the source at that block's line,
// with the double-clicked word selected when it is found in the block's
// lines (`onDoubleClick`). Blocks carry `data-line` / `data-end` (their
// source lines) for all of this; blocks hidden in a closed <details> are
// skipped.
//
// Mod+F with the focus in the preview opens its own find bar (textfind.js,
// highlights `md-find` / `md-find-current`), at the top of the preview. It
// closes when the preview hides.
//
// Mermaid diagrams: after each render, diagrams.js's DiagramSet swaps the
// drawings it has into the marked code blocks and draws the others in its
// sandbox; they arrive later and change heights. Each one that arrives
// keeps the place (`keepPlace`): until the user scrolls, the line
// `scrollToLine` put on screen goes back to its height (`anchor`);
// after that, the first block at the top of the preview stays where it
// is. The drawings are cached by source across renders and tabs, so a
// re-render shows unchanged ones at once. A drawing is a `[data-line]`
// block like any other (double-click goes to its source); its text isn't
// in the find bar's reach.
//
// Images load after the render too (each render makes new `<img>`
// elements, so even cached ones do) and push what is below them down.
// Until the user scrolls, each one that loads puts `anchor` back at its
// height, as a drawing does (`pin`), and Chrome's scroll anchoring is off
// (`md-pinned`): its own correction is a scroll that isn't ours, which
// would count as the user's and make going back to the source follow the
// preview's top (macOS pass, 2026-12-07). Once the user has scrolled,
// Chrome's anchoring keeps the top block in place as images load.
//
// A copy from the preview is cleaned for Google Docs and Gmail by
// richcopy.js (`data-rich-copy` on the scrolling host). Mod+A selects the
// rendered document only (`selectAll`, called by editor.js).

import { renderMarkdown } from "./markdown.js";
import { TextFinder, isMod } from "./textfind.js";
import { DiagramSet } from "./diagrams.js";
import "./richcopy.js";

const REFRESH_MS = 150;

export const isMarkdown = (path) => /\.(?:md|markdown)$/i.test(path);

// `a/b/../c` -> `a/c`; null when `..` climbs out of the workspace.
function normalize(path) {
  const out = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  return out.join("/");
}

function decode(s) {
  try { return decodeURIComponent(s); } catch (_) { return s; }
}

// `#L12`, `#L12-L20`, `#L12C3`: the line, else null.
function lineOf(fragment) {
  const m = /^L(\d+)/i.exec(fragment);
  return m ? parseInt(m[1], 10) : null;
}

// Options (from editor.js):
//   pane            the #md-preview element, which lies over the editor
//   open(rel, {line, anchor})   a workspace file a link points to
//   showFolder(rel) a workspace folder a link points to
//   onDoubleClick(line, end, word)
//   notice(text, isError)
// The pane holds the find bar (when open) and `host`, which scrolls and
// takes the focus.
export function setupPreview({ pane, open, showFolder, onDoubleClick, notice }) {
  const host = document.createElement("div");
  host.className = "md-scroll";
  host.tabIndex = -1;
  host.setAttribute("aria-label", "Markdown preview");
  host.dataset.richCopy = "";   // copies paste clean into Docs and Gmail (richcopy.js)
  const body = document.createElement("article");
  body.className = "md-body";
  host.append(body);
  pane.append(host);

  let source = null;     // {text(): string, dir: workspace folder or null}
  let timer = 0;
  let ourTop = null;     // the scroll position setScroll left
  let userScrolled = false;
  let anchor = null;     // {line, y}: the last scrollToLine, kept until the user scrolls

  const diagrams = new DiagramSet({ around: keepPlace });

  const finder = new TextFinder({
    root: host,
    mount: (dom) => pane.prepend(dom),
    label: "Find in preview",
    highlight: "md-find",
    className: "md-findbar",
  });

  function resolve(path) {
    if (source?.dir == null) return null;
    return normalize(path.startsWith("/") ? path : `${source.dir}/${path}`);
  }

  // Only names the route serves (`ImageTypes` in files.nim), so a
  // non-image (`<img src=x>`) shows its alt text without asking the server.
  function imageSrc(src) {
    const rel = resolve(decode(src.replace(/[?#].*$/, "")));
    if (!rel || !/\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i.test(rel)) return null;
    return `/workspace/${rel.split("/").map(encodeURIComponent).join("/")}`;
  }

  function render() {
    clearTimeout(timer);
    timer = 0;
    if (!source) return;
    const top = host.scrollTop;
    body.replaceChildren(renderMarkdown(source.text(), { imageSrc, onEmojiLoaded: refresh }));
    for (const img of body.querySelectorAll("img")) {
      if (!img.complete) img.addEventListener("load", pin, { once: true });
    }
    diagrams.apply(body);
    if (anchor && !userScrolled) scrollToLine(anchor.line, anchor.y);
    else setScroll(top);
  }

  // An image that loaded after the render: see the header.
  function pin() {
    if (source && anchor && !userScrolled) scrollToLine(anchor.line, anchor.y);
  }

  // Whether `anchor` holds; while it does, Chrome's scroll anchoring is off.
  function setPinned() {
    host.classList.toggle("md-pinned", !!anchor && !userScrolled);
  }

  // A drawing replacing `oldEl` after the render: see the header.
  function keepPlace(oldEl, swap) {
    if (!source) { swap(); return; }
    if (anchor && !userScrolled) { swap(); scrollToLine(anchor.line, anchor.y); return; }
    const top = host.getBoundingClientRect().top;
    const ref = [...body.children].find((c) => !c.contains(oldEl) && c.getBoundingClientRect().bottom > top);
    const before = ref?.getBoundingClientRect().top;
    swap();
    if (ref) setScroll(host.scrollTop + ref.getBoundingClientRect().top - before);
  }

  // Scrolls set here don't count as the user's (`userScrolled`): a scroll
  // event that finds the position this left is ours.
  function setScroll(top) {
    host.scrollTop = top;
    ourTop = host.scrollTop;
  }

  function refresh() {
    if (source && !timer) timer = setTimeout(render, REFRESH_MS);
  }

  host.addEventListener("scroll", () => {
    if (ourTop !== null && Math.abs(host.scrollTop - ourTop) <= 1) return;
    ourTop = null;
    userScrolled = true;
    setPinned();
  });

  // The deepest block holding `line`, else the last one before it. Blocks
  // with no box (inside a closed <details>) don't count.
  function blockFor(line) {
    let best = null, before = null;
    for (const el of body.querySelectorAll("[data-line]")) {
      const start = +el.dataset.line, end = +el.dataset.end;
      if (start > line || !el.getClientRects().length) continue;
      if (start <= line && line <= end) best = el;   // later ones are deeper
      else if (start <= line) before = el;
    }
    return best ?? before;
  }

  // Puts source line `line` at `y` px below the preview's top.
  function scrollToLine(line, y = 0) {
    const el = blockFor(line);
    if (!el) { setScroll(0); return; }
    const start = +el.dataset.line, end = +el.dataset.end;
    const r = el.getBoundingClientRect();
    const frac = end > start ? (line - start) / (end - start + 1) : 0;
    const at = r.top - host.getBoundingClientRect().top + host.scrollTop + frac * r.height;
    setScroll(Math.max(0, Math.round(at - y)));
  }

  // The source line at the top of the preview (null before any render).
  function topLine() {
    const top = host.getBoundingClientRect().top + 1;
    let hit = null, below = null;
    for (const el of body.querySelectorAll("[data-line]")) {
      const r = el.getBoundingClientRect();
      if (r.top <= top && top < r.bottom) hit = el;
      else if (!below && r.top > top) below = el;
    }
    if (!hit) return below ? +below.dataset.line : null;
    const start = +hit.dataset.line, end = +hit.dataset.end;
    const r = hit.getBoundingClientRect();
    return start + Math.floor((end - start + 1) * (top - r.top) / Math.max(1, r.height));
  }

  // Headings and HTML `id` / `name` targets carry `data-md-id` (never an
  // `id`, which could clash with the page's). GitHub's `user-content-` prefix
  // is accepted too.
  function scrollToAnchor(anchor) {
    const id = decode(anchor).replace(/^user-content-/, "");
    const el = body.querySelector(`[data-md-id="${CSS.escape(id)}"]`) ??
      body.querySelector(`[data-md-id="${CSS.escape(id.toLowerCase())}"]`);
    if (!el) { notice(`No heading #${id} in this file.`); return; }
    const at = el.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop;
    host.scrollTop = Math.max(0, at - 8);
  }

  async function follow(link) {
    if (link.dataset.mdAnchor !== undefined) { scrollToAnchor(link.dataset.mdAnchor); return; }
    const raw = link.dataset.mdHref;
    const hash = raw.indexOf("#");
    const path = decode((hash < 0 ? raw : raw.slice(0, hash)).replace(/\?.*$/, ""));
    const fragment = hash < 0 ? "" : raw.slice(hash + 1);
    if (!path) { if (fragment) scrollToAnchor(fragment); return; }
    if (source?.dir == null) {
      notice("Links in files outside the workspace don't open from the preview.");
      return;
    }
    const rel = resolve(path);
    if (rel === null) { notice(`${path} is outside the workspace.`, true); return; }
    if (rel === "") { showFolder(""); return; }
    let stat;
    try {
      stat = await neel.statFile(rel);
    } catch (e) {
      notice(`Can't open ${path}: ${e.message}`, true);
      return;
    }
    if (!stat.exists) notice(`No such file or folder: ${rel}`, true);
    else if (stat.isDir) showFolder(rel);
    else open(rel, { line: lineOf(fragment), anchor: lineOf(fragment) ? null : fragment || null });
  }

  host.addEventListener("click", (e) => {
    const link = e.target.closest?.("a.md-link");
    if (!link || !body.contains(link) || link.hasAttribute("href")) return;
    e.preventDefault();
    follow(link);
  });

  host.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches?.("a.md-link:not([href])")) {
      e.preventDefault();
      follow(e.target);
    } else if (isMod(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      e.stopPropagation();
      finder.open();
    }
  });

  host.addEventListener("dblclick", (e) => {
    const block = e.target.closest?.("[data-line]");
    if (!block || !body.contains(block) || e.target.closest("a.md-link")) return;
    const word = window.getSelection()?.toString().trim() ?? "";
    onDoubleClick(+block.dataset.line, +block.dataset.end, /^\S{1,100}$/.test(word) ? word : "");
  });

  return {
    // Shows `src` ({text(), dir}); `scrollTop` restores where it was.
    show(src, scrollTop = null) {
      source = src;
      anchor = null;
      pane.hidden = false;
      render();
      if (scrollTop !== null) setScroll(scrollTop);
      userScrolled = false;
      setPinned();
      if (finder.isOpen) finder.show(false);
    },
    hide() {
      clearTimeout(timer);
      timer = 0;
      source = null;
      anchor = null;
      setPinned();
      pane.hidden = true;
      finder.close(false);
      body.replaceChildren();
    },
    refresh,
    get scrollTop() { return host.scrollTop; },
    get userScrolled() { return userScrolled; },
    scrollToLine(line, y = 0) {
      scrollToLine(line, y);
      userScrolled = false;
      anchor = { line, y };
      setPinned();
    },
    scrollToAnchor,
    topLine,
    focus() { host.focus({ preventScroll: true }); },
    // Mod+A (editor.js): the rendered document, not the page around it.
    selectAll() {
      host.focus({ preventScroll: true });
      window.getSelection().selectAllChildren(body);
    },
  };
}
