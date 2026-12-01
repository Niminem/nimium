// richcopy.js - what a copy (Ctrl/Cmd+C) puts on the clipboard from the
// chat's log and the Markdown preview, so a paste into Google Docs or Gmail
// looks like a normal light document.
//
// Left alone, Chrome copies a selection as HTML with each element's computed
// styles written onto it: Nimium's dark background, pale text, its fonts and
// spacing, which Docs and Gmail keep. Here a copy from an element marked
// `data-rich-copy` (the chat's `.log`, the preview's `.md-scroll`) is built
// again from the selection instead (decided 2026-11-30):
//
// - text/html: plain semantic tags (headings, paragraphs, lists, quotes,
//   tables, links, bold, code, ...) with no colors, fonts or classes, so the
//   destination styles them as its own text. Only a few inline styles that
//   look right on white: code (monospace, light gray), table borders, the
//   quote's bar. Syntax colors are dropped. Elements that aren't Markdown
//   (the chat's message boxes, tool cards) become plain `<div>`s, and text
//   the page shows with its line breaks (`white-space: pre-wrap`, as user
//   messages are) gets `<br>`s. Buttons, icons, hidden elements and the
//   inside of a closed `<details>` are left out. A selection inside a code
//   block, a link, bold text, a list or a table keeps those around it.
// - Images go in as data: workspace images and Mermaid drawings are drawn
//   onto a canvas and copied as PNG (Docs can't reach 127.0.0.1 or take the
//   SVG we show); web images (the preview's) keep their URL. A Mermaid
//   drawing keeps its dark colors, on the page's background (its text is
//   light): a light version would need Mermaid to draw again, which a copy
//   event can't wait for.
// - text/plain: the words as they show (`Selection.toString()`, what Chrome
//   copies anyway), not the Markdown source (the user's choice).
//
// It knows nothing of the chat or the editor: importing it adds one `copy`
// listener on `document`, and a container opts in with `data-rich-copy`.
// Anything else (the editor, inputs) copies as Chrome does.

const MONO = `"Courier New", Courier, monospace`;
const STYLES = {
  pre: `background:#f6f8fa;border:1px solid #e1e4e8;border-radius:4px;padding:8px 12px;font-family:${MONO};font-size:13px;line-height:1.4;white-space:pre-wrap;`,
  code: `background:#f1f3f4;border-radius:3px;padding:1px 4px;font-family:${MONO};font-size:0.9em;`,
  kbd: `background:#f1f3f4;border:1px solid #d0d7de;border-radius:3px;padding:1px 4px;font-family:${MONO};font-size:0.9em;`,
  table: "border-collapse:collapse;",
  th: "border:1px solid #d0d7de;padding:4px 10px;background:#f6f8fa;font-weight:bold;",
  td: "border:1px solid #d0d7de;padding:4px 10px;",
  blockquote: "margin:0 0 0 4px;padding-left:12px;border-left:3px solid #d0d7de;color:#57606a;",
};

// Tags kept as they are (with the styles above); `details` and `figure`
// become `div`, `tt` and `samp` become `code`.
const KEEP = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre",
  "table", "thead", "tbody", "tr", "th", "td", "hr", "br", "strong", "b", "em", "i",
  "s", "del", "ins", "mark", "small", "sub", "sup", "kbd", "code", "q", "abbr", "var",
  "dl", "dt", "dd", "a", "img", "figcaption", "summary",
]);
const RENAME = { details: "div", figure: "div", tt: "code", samp: "code", strike: "s", u: "ins" };
const SKIP = new Set(["button", "input", "textarea", "select", "svg", "script", "style", "template", "iframe", "canvas"]);

// Ancestors of the selection kept around it: what makes a part of them
// still read as code, a link, a list or a table.
const WRAP = new Set([
  "pre", "code", "kbd", "a", "strong", "b", "em", "i", "s", "del", "ins", "mark", "sub", "sup",
  "ul", "ol", "li", "blockquote", "table", "thead", "tbody", "tr",
]);

const BLOCK_DISPLAY = /^(?:block|flex|grid|list-item|table|flow-root)$/;
const KEEPS_BREAKS = /^(?:pre|pre-wrap|pre-line|break-spaces)$/;
const MAX_IMAGE_SIDE = 4096;

const tagOf = (el) => el.localName;

function onCopy(e) {
  if (!e.clipboardData) return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const start = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
  const root = start?.closest("[data-rich-copy]");
  if (!root) return;
  let html;
  try {
    html = selectionHtml(range, start, root);
  } catch (err) {
    console.warn("Copied as Chrome does; clean copy failed:", err);
    return;
  }
  e.clipboardData.setData("text/html", html);
  e.clipboardData.setData("text/plain", sel.toString());
  e.preventDefault();
}

document.addEventListener("copy", onCopy);

// The selection as HTML text. Built in a document of its own, so nothing
// loads or runs while it's put together.
function selectionHtml(range, start, root) {
  const doc = document.implementation.createHTMLDocument("");
  const top = doc.createElement("div");
  let out = top;
  const ctx = { doc, range, pre: false };
  const wraps = [];
  for (let n = start; n && n !== root; n = n.parentElement) {
    if (WRAP.has(tagOf(n))) wraps.unshift(n);
  }
  for (const w of wraps) {
    const copy = shallow(w, ctx);
    if (!copy) continue;
    out.append(copy);
    out = copy;
    if (tagOf(w) === "pre") ctx.pre = true;
  }
  children(start, out, ctx);
  return `<meta charset="utf-8">${top.innerHTML}`;
}

function children(node, out, ctx) {
  for (const child of node.childNodes) {
    if (ctx.range.intersectsNode(child)) emit(child, out, ctx);
  }
}

function emit(node, out, ctx) {
  if (node.nodeType === Node.TEXT_NODE) { text(node, out, ctx); return; }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node;
  const tag = tagOf(el);
  if (tag === "input" && el.type === "checkbox" && el.closest("li")) {
    out.append(ctx.doc.createTextNode(el.checked ? "☑ " : "☐ "));
    return;
  }
  if (SKIP.has(tag) || el.getAttribute("aria-hidden") === "true") return;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return;
  if (tag === "img") { image(el, out, ctx); return; }

  const copy = shallow(el, ctx);
  const wasPre = ctx.pre;
  if (tag === "pre") ctx.pre = true;
  const target = copy ?? out;
  if (tag === "details" && !el.open) {
    const summary = [...el.children].find((c) => tagOf(c) === "summary");
    if (summary && ctx.range.intersectsNode(summary)) emit(summary, target, ctx);
  } else children(el, target, ctx);
  ctx.pre = wasPre;
  if (!copy) return;
  // A block the selection only touches (it ends at its start) adds nothing.
  if (!copy.textContent.trim() && !copy.querySelector("img, hr, br") && tagOf(copy) !== "hr") return;
  out.append(copy);
}

// `el`'s own element in the copy, without its children, or null where its
// children go straight into the parent (spans, syntax colors, links that
// aren't web links, code inside a code block).
function shallow(el, ctx) {
  const tag = tagOf(el);
  let name = RENAME[tag] ?? (KEEP.has(tag) ? tag : null);
  if (name === "code" && ctx.pre) name = null;
  // A tight list's items hold their text in a <p> (markdown.js) that the
  // page shows without margins; Gmail would space them out.
  const item = el.parentElement;
  if (name === "p" && item && tagOf(item) === "li" && item.parentElement?.classList.contains("md-tight")) return null;
  if (name === "a") {
    const href = el.getAttribute("href");
    if (!href || !/^(?:https?:|mailto:)/i.test(href)) name = null;
  }
  if (!name) {
    if (ctx.pre || !BLOCK_DISPLAY.test(getComputedStyle(el).display)) return null;
    name = "div";
  }
  const copy = ctx.doc.createElement(name);
  if (STYLES[name]) copy.setAttribute("style", STYLES[name]);
  if (name === "a") copy.setAttribute("href", el.getAttribute("href"));
  if (name === "ol" && el.start !== 1) copy.setAttribute("start", String(el.start));
  if (name === "abbr" && el.title) copy.setAttribute("title", el.title);
  const align = el.style.textAlign || el.getAttribute("align");
  if (align && /^(?:left|right|center|justify)$/.test(align)) {
    copy.setAttribute("style", `${copy.getAttribute("style") ?? ""}text-align:${align};`);
  }
  return copy;
}

function text(node, out, ctx) {
  let s = node.data;
  if (node === ctx.range.endContainer) s = s.slice(0, ctx.range.endOffset);
  if (node === ctx.range.startContainer) s = s.slice(ctx.range.startOffset);
  if (!s) return;
  const parent = node.parentElement;
  if (ctx.pre || !s.includes("\n") || !parent || !KEEPS_BREAKS.test(getComputedStyle(parent).whiteSpace)) {
    out.append(ctx.doc.createTextNode(s));
    return;
  }
  s.split("\n").forEach((line, k) => {
    if (k) out.append(ctx.doc.createElement("br"));
    if (line) out.append(ctx.doc.createTextNode(line));
  });
}

// Web images keep their URL; anything else (workspace images, Mermaid
// drawings, data URLs) becomes a PNG data URL, at the size shown. An image
// that can't be drawn leaves its alt text.
function image(el, out, ctx) {
  const src = el.currentSrc || el.src;
  const width = Math.round(el.width || el.naturalWidth);
  const height = Math.round(el.height || el.naturalHeight);
  let data = null;
  if (/^https?:/i.test(src) && new URL(src).origin !== location.origin) data = src;
  else if (/^data:image\/(?:png|jpeg|gif|webp);/i.test(src)) data = src;
  else data = png(el, width, height);
  if (!data) {
    if (el.alt) out.append(ctx.doc.createTextNode(el.alt));
    return;
  }
  const img = ctx.doc.createElement("img");
  img.setAttribute("src", data);
  if (el.alt) img.setAttribute("alt", el.alt);
  if (width && height) {
    img.setAttribute("width", String(width));
    img.setAttribute("height", String(height));
  }
  out.append(img);
}

function png(el, width, height) {
  if (!el.complete || !el.naturalWidth || !width || !height) return null;
  // Twice the shown size, so text in a diagram stays sharp.
  const scale = Math.min(2, MAX_IMAGE_SIDE / width, MAX_IMAGE_SIDE / height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const g = canvas.getContext("2d");
  if (!g) return null;
  if (el.classList.contains("md-diagram-img")) {
    // Mermaid draws light lines and text on nothing (for the dark page):
    // on white they'd vanish, so the page's background goes behind them.
    g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#16181d";
    g.fillRect(0, 0, canvas.width, canvas.height);
  }
  try {
    g.drawImage(el, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch (_) {
    return null;   // a tainted canvas
  }
}
