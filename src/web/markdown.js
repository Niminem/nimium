// markdown.js - a Markdown renderer that builds DOM nodes, never HTML text.
//
// `renderMarkdown(text, {imageSrc})` returns a DocumentFragment. Every
// piece of the source reaches the page through `textContent`, text nodes or
// attributes set one by one (CLAUDE.md: never innerHTML for file content),
// so there is nothing to sanitize. It has no state and knows nothing about
// the editor: mdpreview.js shows it for Markdown files, and the chat could
// use it for Claude's replies later.
//
// What it covers: CommonMark's blocks (ATX and setext headings, paragraphs,
// block quotes, bullet and ordered lists with tight / loose spacing,
// fenced and indented code, thematic breaks, link reference definitions)
// and inlines (emphasis and strong with CommonMark's delimiter rules,
// code spans, links, images, autolinks, backslash escapes, hard breaks,
// common entities), plus GitHub's tables, task list items (shown, not
// clickable), strikethrough and bare URLs. Not covered, shown as text:
// raw HTML (only `<br>` becomes a line break, and HTML comments are
// dropped), footnotes, math, Mermaid, `:emoji:` codes. Lazy continuation
// lines and the rarer emphasis and list edge cases follow the spec only
// approximately.
//
// Two passes: the block parser turns lines into a small tree (collecting
// reference definitions as it goes, since a link may come before its
// definition), then the tree is built into DOM with inline parsing per
// paragraph, heading and table cell.
//
// Source lines. Every block element (headings, paragraphs, list items,
// code blocks, quotes, table rows, rules) gets `data-line` and `data-end`,
// its first and last source line (1-based), for scroll sync and
// double-click to source (mdpreview.js).
//
// Links are classified, never followed here: http(s) and mailto get an
// `href` and open in a new tab; `#heading` links get `data-md-anchor`;
// relative paths get `data-md-href` (the caller resolves them against the
// file's folder); any other scheme (`javascript:`, `file:`, ...) renders as
// inert text. Only web links get an `href`, so a middle-click can never open
// Nimium itself in a second tab (which would take the window over).
// Headings get GitHub's ids (lowercase, punctuation dropped, spaces to
// `-`, `-1`, `-2` for repeats).
//
// Images: http(s) and `data:image/` sources load as they are; for a
// relative one `imageSrc(path)` gives the URL (Nimium's `/workspace/`
// route) or null, and null or a failed load shows the alt text instead.
//
// Code blocks are colored with the Nim tokenizer (`nimTokens` from
// nim-mode.js) whatever their language, except text-like ones
// (PLAIN_LANGS), through `LineStream`, a minimal stand-in for CodeMirror's
// StringStream. The classes are `md-syn-*` in style.css, which reuse the
// editor's `--syn-*` colors.

import { nimTokens } from "./nim-mode.js";

// --- block patterns ----------------------------------------------------------

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const CLOSE_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const ATX = /^ {0,3}(#{1,6})(?=[ \t]|$)(.*)$/;
const HR = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*){2,}$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const LIST = /^( {0,3})([-+*]|(\d{1,9})([.)]))(?:([ \t]+)(.*)|$)/;
const SETEXT1 = /^ {0,3}=+[ \t]*$/;
const SETEXT2 = /^ {0,3}-+[ \t]*$/;
const COMMENT = /^ {0,3}<!--/;
const REFDEF = /^ {0,3}\[((?:[^\]\\]|\\.)+)\]:[ \t]*(<[^>\n]*>|\S+)(?:[ \t]+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^)\\]|\\.)*\)))?[ \t]*$/;
const TABLE_DELIM = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

const isBlank = (s) => /^[ \t]*$/.test(s);
const indentOf = (s) => /^ */.exec(s)[0].length;

// Leading tabs become spaces (tab stops every 4 columns), so indentation
// can be counted in characters.
function expandIndent(s) {
  if (!/^[ ]*\t/.test(s)) return s;
  let col = 0, i = 0, out = "";
  for (; i < s.length && (s[i] === " " || s[i] === "\t"); i++) {
    const w = s[i] === "\t" ? 4 - (col % 4) : 1;
    out += " ".repeat(w);
    col += w;
  }
  return out + s.slice(i);
}

// Removes up to `n` leading spaces.
function stripSpaces(s, n) {
  let i = 0;
  while (i < n && s[i] === " ") i++;
  return s.slice(i);
}

function listMatch(s) {
  const m = LIST.exec(s);
  if (!m) return null;
  const indent = m[1].length, marker = m[2];
  const spaces = m[5] ?? "", rest = m[6] ?? "";
  let width, content;
  if (!rest.trim()) { width = indent + marker.length + 1; content = ""; }
  else if (spaces.length >= 5) {   // the content is indented code: one space belongs to the marker
    width = indent + marker.length + 1;
    content = " ".repeat(spaces.length - 1) + rest;
  } else { width = indent + marker.length + spaces.length; content = rest; }
  return {
    ordered: m[3] !== undefined, start: m[3] !== undefined ? parseInt(m[3], 10) : 1,
    kind: m[3] !== undefined ? m[4] : marker, width, content,
  };
}

// A line that ends a paragraph (and so is never a lazy continuation line).
function startsBlock(s) {
  if (FENCE.test(s) || ATX.test(s) || HR.test(s) || QUOTE.test(s) || COMMENT.test(s)) return true;
  const m = listMatch(s);
  return !!m && m.content.trim() !== "" && (!m.ordered || m.start === 1);
}

const normLabel = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();

// --- block parser ------------------------------------------------------------
// `lines`: [{s, n}] (text and 1-based source line). Blocks are plain objects
// with `t` (type), `line` and `end`.

function parseBlocks(lines, refs) {
  const out = [];
  const n = lines.length;
  let i = 0;
  while (i < n) {
    const { s, n: ln } = lines[i];
    if (isBlank(s)) { i++; continue; }

    if (indentOf(s) >= 4) {   // indented code
      const body = [];
      let j = i;
      while (j < n && (isBlank(lines[j].s) || indentOf(lines[j].s) >= 4)) body.push(lines[j++]);
      while (body.length && isBlank(body[body.length - 1].s)) body.pop();
      out.push({ t: "code", lang: "", text: body.map((l) => l.s.slice(4)).join("\n"), line: ln, end: body[body.length - 1].n });
      i = j;
      continue;
    }

    let m = FENCE.exec(s);
    if (m && !(m[2][0] === "`" && m[3].includes("`"))) {
      const fenceIndent = m[1].length, fence = m[2];
      const body = [];
      let j = i + 1, end = ln;
      for (; j < n; j++) {
        const c = CLOSE_FENCE.exec(lines[j].s);
        end = lines[j].n;
        if (c && c[1][0] === fence[0] && c[1].length >= fence.length) { j++; break; }
        body.push(stripSpaces(lines[j].s, fenceIndent));
      }
      out.push({ t: "code", lang: m[3].trim().split(/\s+/)[0].toLowerCase(), text: body.join("\n"), line: ln, end });
      i = j;
      continue;
    }

    if (COMMENT.test(s)) {   // an HTML comment: dropped, to its closing line
      let j = i;
      while (j < n && !lines[j].s.includes("-->")) j++;
      i = j + 1;
      continue;
    }

    m = ATX.exec(s);
    if (m) {
      const text = m[2].replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
      out.push({ t: "h", level: m[1].length, text, line: ln, end: ln });
      i++;
      continue;
    }

    if (HR.test(s)) { out.push({ t: "hr", line: ln, end: ln }); i++; continue; }

    if (QUOTE.test(s)) {
      const inner = [];
      let j = i, end = ln;
      while (j < n) {
        const q = QUOTE.exec(lines[j].s);
        if (q) inner.push({ s: q[1], n: lines[j].n });
        else if (!isBlank(lines[j].s) && inner.length && !isBlank(inner[inner.length - 1].s) &&
                 !startsBlock(lines[j].s)) inner.push(lines[j]);   // lazy continuation
        else break;
        end = lines[j].n;
        j++;
      }
      out.push({ t: "quote", children: parseBlocks(inner, refs), line: ln, end });
      i = j;
      continue;
    }

    const lm = listMatch(s);
    if (lm) {
      const list = { t: "list", ordered: lm.ordered, start: lm.start, tight: true, items: [], line: ln, end: ln };
      let j = i;
      while (j < n) {
        const im = listMatch(lines[j].s);
        if (!im || im.ordered !== list.ordered || im.kind !== lm.kind || HR.test(lines[j].s)) break;
        const itemLines = [{ s: im.content, n: lines[j].n }];
        const itemLine = lines[j].n;
        j++;
        while (j < n) {
          const t = lines[j].s;
          if (isBlank(t)) { itemLines.push({ s: "", n: lines[j].n }); j++; continue; }
          if (indentOf(t) >= im.width) { itemLines.push({ s: t.slice(im.width), n: lines[j].n }); j++; continue; }
          const last = itemLines[itemLines.length - 1];
          if (!isBlank(last.s) && !startsBlock(t) && !listMatch(t)) { itemLines.push(lines[j]); j++; continue; }
          break;
        }
        while (itemLines.length > 1 && isBlank(itemLines[itemLines.length - 1].s)) itemLines.pop();
        const children = parseBlocks(itemLines, refs);
        let task = null;
        const first = children[0];
        if (first?.t === "p") {
          const tm = /^\[([ xX])\](?:[ \t]+|$)/.exec(first.text);
          if (tm) { task = tm[1] !== " "; first.text = first.text.slice(tm[0].length); }
        }
        const item = { children, task, line: itemLine, end: itemLines[itemLines.length - 1].n };
        for (let k = 1; k < children.length; k++) {
          if (children[k].line > children[k - 1].end + 1) list.tight = false;
        }
        const prev = list.items[list.items.length - 1];
        if (prev && item.line > prev.end + 1) list.tight = false;
        list.items.push(item);
        list.end = item.end;
      }
      out.push(list);
      i = j;
      continue;
    }

    if (tableStarts(lines, i)) {
      const table = parseTable(lines, i);
      out.push(table.block);
      i = table.next;
      continue;
    }

    m = REFDEF.exec(s);
    if (m) {
      const label = normLabel(m[1]);
      if (label && !refs.has(label)) {
        const dest = m[2].startsWith("<") ? m[2].slice(1, -1) : m[2];
        refs.set(label, { href: unescapeText(dest), title: m[3] ? unescapeText(m[3].slice(1, -1)) : "" });
      }
      i++;
      continue;
    }

    // A paragraph, or a setext heading when it ends in === / ---.
    const para = [s.replace(/^[ \t]+/, "")];
    let j = i + 1, level = 0;
    while (j < n) {
      const t = lines[j].s;
      if (isBlank(t)) break;
      if (SETEXT1.test(t)) { level = 1; break; }
      if (SETEXT2.test(t)) { level = 2; break; }
      if (startsBlock(t)) break;
      if (tableStarts(lines, j)) break;
      para.push(t.replace(/^[ \t]+/, ""));
      j++;
    }
    const text = para.join("\n").trimEnd();
    if (level) {
      out.push({ t: "h", level, text, line: ln, end: lines[j].n });
      i = j + 1;
    } else {
      out.push({ t: "p", text, line: ln, end: lines[j - 1].n });
      i = j;
    }
  }
  return out;
}

// Splits a table row on `|` that isn't escaped; `\|` stays in the cell as `|`.
function splitRow(s) {
  let t = s.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|") && !t.endsWith("\\|")) t = t.slice(0, -1);
  const cells = [];
  let cur = "";
  for (let k = 0; k < t.length; k++) {
    if (t[k] === "\\" && t[k + 1] === "|") { cur += "|"; k++; }
    else if (t[k] === "|") { cells.push(cur.trim()); cur = ""; }
    else cur += t[k];
  }
  cells.push(cur.trim());
  return cells;
}

// A GitHub table starts at line `i`: a header row and a delimiter row
// (`--|:-:`) with as many cells, both with a `|`.
function tableStarts(lines, i) {
  if (i + 1 >= lines.length) return false;
  const head = lines[i].s, delim = lines[i + 1].s;
  return head.includes("|") && delim.includes("|") && TABLE_DELIM.test(delim) &&
    splitRow(head).length === splitRow(delim).length;
}

function parseTable(lines, i) {
  const head = splitRow(lines[i].s);
  const delims = splitRow(lines[i + 1].s);
  const align = delims.map((d) => (d.startsWith(":") && d.endsWith(":") ? "center"
    : d.endsWith(":") ? "right" : d.startsWith(":") ? "left" : ""));
  const rows = [];
  let j = i + 2;
  while (j < lines.length && !isBlank(lines[j].s) && !startsBlock(lines[j].s)) {
    const cells = splitRow(lines[j].s).slice(0, head.length);
    while (cells.length < head.length) cells.push("");
    rows.push({ cells, line: lines[j].n });
    j++;
  }
  return {
    block: { t: "table", align, head, headLine: lines[i].n, rows, line: lines[i].n, end: lines[j - 1].n },
    next: j,
  };
}

// --- inline parser -----------------------------------------------------------

const ASCII_PUNCT = /[!-\/:-@\[-`{-~]/;
const UNI_PUNCT = /[\p{P}\p{S}]/u;
const WHITE = /\s/;

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®",
  trade: "™", mdash: "—", ndash: "–", hellip: "…", larr: "←", rarr: "→", uarr: "↑",
  darr: "↓", harr: "↔", times: "×", divide: "÷", middot: "·", bull: "•", laquo: "«",
  raquo: "»", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", deg: "°", plusmn: "±",
  ne: "≠", le: "≤", ge: "≥", check: "✓", sect: "§", para: "¶", euro: "€", pound: "£",
  yen: "¥", cent: "¢", shy: "­", zwj: "‍", zwnj: "‌", ensp: " ", emsp: " ",
};
const ENTITY = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/;

// The character an entity at the start of `s` stands for, with its length.
function entityAt(s) {
  const m = ENTITY.exec(s);
  if (!m) return null;
  let ch;
  if (m[3]) ch = ENTITIES[m[3]];
  else {
    const cp = m[1] ? parseInt(m[1], 10) : parseInt(m[2], 16);
    ch = cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "�";
  }
  return ch === undefined ? null : { ch, len: m[0].length };
}

// Backslash escapes and entities, for link destinations and titles.
function unescapeText(s) {
  let out = "";
  for (let k = 0; k < s.length; k++) {
    if (s[k] === "\\" && ASCII_PUNCT.test(s[k + 1] ?? "")) { out += s[++k]; continue; }
    if (s[k] === "&") {
      const e = entityAt(s.slice(k));
      if (e) { out += e.ch; k += e.len - 1; continue; }
    }
    out += s[k];
  }
  return out;
}

// The index of the `]` closing the `[` at `i`, skipping escapes, code spans
// and nested brackets; -1 if there is none.
function closingBracket(src, i) {
  let depth = 0;
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === "\\") { j++; continue; }
    if (c === "`") {
      const run = /^`+/.exec(src.slice(j))[0];
      const close = findRun(src, j + run.length, run.length);
      if (close >= 0) j = close + run.length - 1;
      else j += run.length - 1;
      continue;
    }
    if (c === "[") depth++;
    else if (c === "]") {
      if (depth === 0) return j;
      depth--;
    }
  }
  return -1;
}

// The start of the next run of exactly `len` backticks from `from`, or -1.
function findRun(src, from, len) {
  for (let j = from; j < src.length; j++) {
    if (src[j] !== "`") continue;
    let k = j;
    while (src[k] === "`") k++;
    if (k - j === len) return j;
    j = k - 1;
  }
  return -1;
}

// `(dest "title")` starting after the `(` at `j`: {href, title, end} or null.
function parseDest(src, j) {
  const skip = () => { while (j < src.length && WHITE.test(src[j])) j++; };
  skip();
  let href;
  if (src[j] === "<") {
    const k = src.indexOf(">", j);
    if (k < 0 || src.slice(j, k).includes("\n")) return null;
    href = src.slice(j + 1, k);
    j = k + 1;
  } else {
    const start = j;
    let depth = 0;
    for (; j < src.length; j++) {
      const c = src[j];
      if (c === "\\" && j + 1 < src.length) { j++; continue; }
      if (WHITE.test(c)) break;
      if (c === "(") depth++;
      else if (c === ")") { if (depth === 0) break; depth--; }
    }
    href = src.slice(start, j);
  }
  skip();
  let title = "";
  const open = src[j];
  if (open === '"' || open === "'" || open === "(") {
    const close = open === "(" ? ")" : open;
    let k = j + 1;
    for (; k < src.length && src[k] !== close; k++) if (src[k] === "\\") k++;
    if (k >= src.length) return null;
    title = src.slice(j + 1, k);
    j = k + 1;
    skip();
  }
  if (src[j] !== ")") return null;
  return { href: unescapeText(href), title: unescapeText(title), end: j + 1 };
}

// A link or image starting with the `[` at `i`: {text, href, title, end}.
function parseLinkAt(src, i, ctx) {
  const close = closingBracket(src, i);
  if (close < 0) return null;
  const text = src.slice(i + 1, close);
  const after = close + 1;
  if (src[after] === "(") {
    const d = parseDest(src, after + 1);
    if (d) return { text, href: d.href, title: d.title, end: d.end };
  }
  if (src[after] === "[") {
    const c2 = src.indexOf("]", after + 1);
    if (c2 >= 0) {
      const label = src.slice(after + 1, c2);
      const ref = ctx.refs.get(normLabel(label.trim() ? label : text));
      if (ref) return { text, href: ref.href, title: ref.title, end: c2 + 1 };
      if (label.trim()) return null;
    }
  }
  const ref = ctx.refs.get(normLabel(text));
  return ref ? { text, href: ref.href, title: ref.title, end: close + 1 } : null;
}

const BARE_URL = /^(?:https?:\/\/|www\.)[^\s<]*/i;

// A bare URL at `i` (GitHub's autolinks): its text, or null.
function bareUrlAt(src, i) {
  const m = BARE_URL.exec(src.slice(i));
  if (!m) return null;
  let url = m[0];
  for (;;) {
    const before = url;
    url = url.replace(/[?!.,:*_~'";]+$/, "");
    if (url.endsWith(")")) {
      const opens = url.split("(").length - 1, closes = url.split(")").length - 1;
      if (closes > opens) url = url.slice(0, -1);
    }
    if (url === before) break;
  }
  return /^www\.$|^https?:\/\/$/i.test(url) ? null : url;
}

// Inline Markdown to a DocumentFragment.
function parseInline(src, ctx) {
  const items = [];   // {t: "text", s} | {t: "node", node} | {t: "delim", ch, count, orig, open, close}
  let buf = "";
  const flush = () => { if (buf) { items.push({ t: "text", s: buf }); buf = ""; } };
  const push = (node) => { flush(); items.push({ t: "node", node }); };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      const next = src[i + 1];
      if (next === "\n") { buf = buf.replace(/ +$/, ""); push(document.createElement("br")); i += 2; while (src[i] === " ") i++; continue; }
      if (next !== undefined && ASCII_PUNCT.test(next)) { buf += next; i += 2; continue; }
      buf += c; i++;
      continue;
    }
    if (c === "\n") {
      const hard = / {2,}$/.test(buf);
      buf = buf.replace(/ +$/, "");
      if (hard) push(document.createElement("br"));
      else buf += "\n";
      i++;
      while (src[i] === " ") i++;
      continue;
    }
    if (c === "`") {
      const run = /^`+/.exec(src.slice(i))[0];
      const close = findRun(src, i + run.length, run.length);
      if (close < 0) { buf += run; i += run.length; continue; }
      let code = src.slice(i + run.length, close).replace(/\n/g, " ");
      if (code.length > 2 && code[0] === " " && code[code.length - 1] === " " && /[^ ]/.test(code)) code = code.slice(1, -1);
      const node = document.createElement("code");
      node.className = "md-code";
      node.textContent = code;
      push(node);
      i = close + run.length;
      continue;
    }
    if ((c === "!" && src[i + 1] === "[") || (c === "[" && !ctx.inLink)) {
      const at = c === "!" ? i + 1 : i;
      const r = parseLinkAt(src, at, ctx);
      if (r) {
        push(c === "!" ? makeImage(r, ctx) : makeLink(r.href, r.title, parseInline(r.text, { ...ctx, inLink: true })));
        i = r.end;
        continue;
      }
      buf += c; i++;
      continue;
    }
    if (c === "<") {
      const rest = src.slice(i);
      let m = /^<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*)>/.exec(rest);
      if (m && !ctx.inLink) { push(makeLink(m[1], "", textOf(m[1]))); i += m[0].length; continue; }
      m = /^<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/.exec(rest);
      if (m && !ctx.inLink) { push(makeLink(`mailto:${m[1]}`, "", textOf(m[1]))); i += m[0].length; continue; }
      m = /^<br\s*\/?>/i.exec(rest);
      if (m) { push(document.createElement("br")); i += m[0].length; continue; }
      m = /^<!--[\s\S]*?-->/.exec(rest);
      if (m) { i += m[0].length; continue; }
      buf += c; i++;
      continue;
    }
    if (c === "&") {
      const e = entityAt(src.slice(i));
      if (e) { buf += e.ch; i += e.len; continue; }
      buf += c; i++;
      continue;
    }
    if (c === "*" || c === "_" || c === "~") {
      let k = i;
      while (src[k] === c) k++;
      const count = k - i;
      if (c === "~" && count > 2) { buf += src.slice(i, k); i = k; continue; }
      const before = i === 0 ? " " : src[i - 1], after = k >= src.length ? " " : src[k];
      const wsB = WHITE.test(before), wsA = WHITE.test(after);
      const puB = UNI_PUNCT.test(before), puA = UNI_PUNCT.test(after);
      const left = !wsA && (!puA || wsB || puB);
      const right = !wsB && (!puB || wsA || puA);
      let open = left, close = right;
      if (c === "_") { open = left && (!right || puB); close = right && (!left || puA); }
      flush();
      items.push({ t: "delim", ch: c, count, orig: count, open, close });
      i = k;
      continue;
    }
    if ((c === "h" || c === "H" || c === "w" || c === "W") && !ctx.inLink &&
        (i === 0 || /[\s*_~(]/.test(src[i - 1]))) {
      const url = bareUrlAt(src, i);
      if (url) {
        push(makeLink(/^www\./i.test(url) ? `http://${url}` : url, "", textOf(url)));
        i += url.length;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  processEmphasis(items);
  return build(items);
}

// CommonMark's "process emphasis": pairs each closing delimiter run with the
// nearest opening one before it (the rule of 3 included) and wraps what lies
// between in <em>, <strong> or <del>. Runs left over stay as text.
function processEmphasis(items) {
  for (let c = 0; c < items.length; c++) {
    const closer = items[c];
    if (closer.t !== "delim" || !closer.close || closer.count === 0) continue;
    let found = -1;
    for (let o = c - 1; o >= 0; o--) {
      const op = items[o];
      if (op.t !== "delim" || op.ch !== closer.ch || !op.open || op.count === 0) continue;
      if (closer.ch === "~") {
        if (op.count === closer.count) { found = o; break; }
        continue;
      }
      if ((op.close || closer.open) && (op.orig + closer.orig) % 3 === 0 &&
          !(op.orig % 3 === 0 && closer.orig % 3 === 0)) continue;
      found = o;
      break;
    }
    if (found < 0) continue;
    const op = items[found];
    const use = closer.ch === "~" ? op.count : op.count >= 2 && closer.count >= 2 ? 2 : 1;
    const node = document.createElement(closer.ch === "~" ? "del" : use === 2 ? "strong" : "em");
    node.append(build(items.slice(found + 1, c)));
    op.count -= use;
    closer.count -= use;
    items.splice(found + 1, c - found - 1, { t: "node", node });
    let closerAt = found + 2;
    if (op.count === 0) { items.splice(found, 1); closerAt--; }
    if (closer.count === 0) items.splice(closerAt, 1);
    c = closerAt - 1;   // the next look starts at what follows (or at the rest of the closer)
  }
}

function build(items) {
  const frag = document.createDocumentFragment();
  for (const it of items) {
    if (it.t === "text") frag.append(it.s);
    else if (it.t === "node") frag.append(it.node);
    else if (it.count > 0) frag.append(it.ch.repeat(it.count));
  }
  return frag;
}

const textOf = (s) => document.createTextNode(s);

// --- links and images --------------------------------------------------------

function linkKind(href) {
  if (/^(?:https?:|mailto:)/i.test(href)) return "web";
  if (href.startsWith("//")) return "web";
  if (href.startsWith("#")) return "anchor";
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href)) return "inert";
  return "local";
}

function makeLink(href, title, content) {
  const kind = linkKind(href);
  if (kind === "inert") {
    const span = document.createElement("span");
    span.className = "md-link-inert";
    span.title = href ? `Not opened from the preview: ${href}` : "";
    span.append(content);
    return span;
  }
  const a = document.createElement("a");
  a.className = "md-link";
  a.title = title || href;
  if (kind === "web") {
    a.href = href.startsWith("//") ? `https:${href}` : href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  } else {
    a.tabIndex = 0;
    a.setAttribute("role", "link");
    if (kind === "anchor") a.dataset.mdAnchor = href.slice(1);
    else a.dataset.mdHref = href;
  }
  a.append(content);
  return a;
}

function makeImage(r, ctx) {
  const alt = parseInline(r.text, { ...ctx, inLink: true }).textContent;
  const src = r.href;
  let url = null;
  if (/^https?:/i.test(src) || /^data:image\//i.test(src)) url = src;
  else if (src.startsWith("//")) url = `https:${src}`;
  else if (linkKind(src) === "local") url = ctx.imageSrc?.(src) ?? null;
  const placeholder = () => {
    const span = document.createElement("span");
    span.className = "md-img-alt";
    span.textContent = alt || src;
    span.title = `Image: ${src}`;
    return span;
  };
  if (!url) return placeholder();
  const img = document.createElement("img");
  img.className = "md-img";
  img.alt = alt;
  img.title = r.title || alt;
  img.loading = "lazy";
  img.addEventListener("error", () => img.replaceWith(placeholder()), { once: true });
  img.src = url;
  return img;
}

// --- code coloring -----------------------------------------------------------

// Languages shown without color: output and plain text.
const PLAIN_LANGS = new Set(["text", "txt", "plain", "plaintext", "console", "output", "log", "none"]);

const SYN = {
  keyword: "kw", controlKeyword: "kw", definitionKeyword: "kw", moduleKeyword: "kw",
  operatorKeyword: "opkw", lineComment: "comment", blockComment: "comment", docComment: "doc",
  string: "string", character: "string", "string.special": "raw", escape: "escape",
  number: "number", bool: "number", null: "number", meta: "pragma", typeName: "type",
  "typeName.standard": "type", "variableName.definition": "fn", "variableName.function": "fn",
  "variableName.special": "fn", operator: "op", bracket: "punct", punctuation: "punct",
};

// The part of CodeMirror's StringStream that nim-mode.js uses.
class LineStream {
  constructor(string) { this.string = string; this.pos = 0; this.start = 0; }
  eol() { return this.pos >= this.string.length; }
  sol() { return this.pos === 0; }
  peek() { return this.string.charAt(this.pos) || undefined; }
  next() { return this.pos < this.string.length ? this.string.charAt(this.pos++) : undefined; }
  eat(m) {
    const ch = this.string.charAt(this.pos);
    const ok = typeof m === "string" ? ch === m : ch && (m instanceof RegExp ? m.test(ch) : m(ch));
    if (ok) { this.pos++; return ch; }
    return undefined;
  }
  eatWhile(m) { const start = this.pos; while (this.eat(m)); return this.pos > start; }
  eatSpace() { const start = this.pos; while (/[\s ]/.test(this.string.charAt(this.pos))) this.pos++; return this.pos > start; }
  skipToEnd() { this.pos = this.string.length; }
  backUp(n) { this.pos -= n; }
  current() { return this.string.slice(this.start, this.pos); }
  indentation() {
    let col = 0;
    for (const ch of this.string) {
      if (ch === " ") col++;
      else if (ch === "\t") col += 4 - (col % 4);
      else break;
    }
    return col;
  }
  match(pattern, consume = true, caseInsensitive = false) {
    if (typeof pattern === "string") {
      const part = this.string.substr(this.pos, pattern.length);
      const same = caseInsensitive ? part.toLowerCase() === pattern.toLowerCase() : part === pattern;
      if (same && consume) this.pos += pattern.length;
      return same || null;
    }
    const m = this.string.slice(this.pos).match(pattern);
    if (m && m.index > 0) return null;
    if (m && consume) this.pos += m[0].length;
    return m;
  }
}

// Code text colored with the Nim tokenizer, as a DocumentFragment.
function colorCode(text) {
  const frag = document.createDocumentFragment();
  const state = nimTokens.startState();
  const lines = text.split("\n");
  lines.forEach((line, k) => {
    if (!line) nimTokens.blankLine(state);
    const stream = new LineStream(line);
    let plain = "";
    while (!stream.eol()) {
      stream.start = stream.pos;
      let style = null;
      try { style = nimTokens.token(stream, state); } catch (_) { stream.skipToEnd(); }
      if (stream.pos <= stream.start) stream.pos = stream.start + 1;   // never stall
      const piece = line.slice(stream.start, stream.pos);
      const cls = style && SYN[style];
      if (!cls) { plain += piece; continue; }
      if (plain) { frag.append(plain); plain = ""; }
      const span = document.createElement("span");
      span.className = `md-syn-${cls}`;
      span.textContent = piece;
      frag.append(span);
    }
    plain += k < lines.length - 1 ? "\n" : "";
    if (plain) frag.append(plain);
  });
  return frag;
}

// --- DOM ---------------------------------------------------------------------

function slugOf(text, ctx) {
  const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
  const n = ctx.slugs.get(base) ?? 0;
  ctx.slugs.set(base, n + 1);
  return n ? `${base}-${n}` : base;
}

function mark(node, block) {
  node.dataset.line = block.line;
  node.dataset.end = block.end;
  return node;
}

function renderBlocks(blocks, parent, ctx) {
  for (const b of blocks) parent.append(renderBlock(b, ctx));
}

function renderBlock(b, ctx) {
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
  switch (b.t) {
    case "p": {
      const p = mark(el("p"), b);
      p.append(parseInline(b.text, ctx));
      return p;
    }
    case "h": {
      const h = mark(el(`h${b.level}`), b);
      h.append(parseInline(b.text, ctx));
      h.id = slugOf(h.textContent, ctx);
      return h;
    }
    case "hr": return mark(el("hr"), b);
    case "code": {
      const pre = mark(el("pre", "md-pre"), b);
      const code = el("code");
      if (b.lang) pre.dataset.lang = b.lang;
      if (PLAIN_LANGS.has(b.lang)) code.textContent = b.text;
      else code.append(colorCode(b.text));
      pre.append(code);
      return pre;
    }
    case "quote": {
      const q = mark(el("blockquote"), b);
      renderBlocks(b.children, q, ctx);
      return q;
    }
    case "list": {
      const list = mark(el(b.ordered ? "ol" : "ul", b.tight ? "md-tight" : ""), b);
      if (b.ordered && b.start !== 1) list.start = b.start;
      for (const item of b.items) {
        const li = mark(el("li"), item);
        if (item.task !== null) {
          li.classList.add("md-task");
          const box = el("input", "md-task-box");
          box.type = "checkbox";
          box.checked = item.task;
          box.disabled = true;
          box.tabIndex = -1;
          // The box sits inside the first paragraph, on its line.
          const first = renderBlock(item.children[0], ctx);
          first.prepend(box);
          li.append(first);
          renderBlocks(item.children.slice(1), li, ctx);
        } else renderBlocks(item.children, li, ctx);
        list.append(li);
      }
      return list;
    }
    case "table": {
      const wrap = mark(el("div", "md-table-wrap"), b);
      const table = el("table");
      const thead = el("thead"), tbody = el("tbody");
      const row = (cells, tag, line) => {
        const tr = el("tr");
        tr.dataset.line = tr.dataset.end = line;
        cells.forEach((cell, k) => {
          const td = el(tag);
          if (b.align[k]) td.style.textAlign = b.align[k];
          td.append(parseInline(cell, ctx));
          tr.append(td);
        });
        return tr;
      };
      thead.append(row(b.head, "th", b.headLine));
      for (const r of b.rows) tbody.append(row(r.cells, "td", r.line));
      table.append(thead);
      if (b.rows.length) table.append(tbody);
      wrap.append(table);
      return wrap;
    }
  }
  return document.createTextNode("");
}

export function renderMarkdown(text, { imageSrc } = {}) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map((s, k) => ({ s: expandIndent(s), n: k + 1 }));
  const refs = new Map();
  const blocks = parseBlocks(lines, refs);
  const ctx = { refs, imageSrc, inLink: false, slugs: new Map() };
  const frag = document.createDocumentFragment();
  renderBlocks(blocks, frag, ctx);
  return frag;
}
