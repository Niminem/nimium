// chatfind.js - find in the chat you're in (Mod+F), a bar at the top of the
// chat that looks like the editor's (findpanel.js):
//
//   [Find                  Aa ab] 3 of 12 [up] [down]                [x]
//
// When it opens. Mod+F opens it only while the focus is in the active chat:
// its tab, its messages or its message box. The pane and its log are
// focusable (tabindex -1, in index.html's template), so a click anywhere in a
// session, plain text included, puts the focus there. Anywhere else Mod+F
// does what it did: the editor's find bar in the editor, Chrome's find
// elsewhere. Nothing is caught globally.
//
// Each chat pane gets its own bar, built on first use, which keeps its query
// and open state when you switch tabs. Only the active chat's bar searches and
// highlights; `nimium:chat-activated` (app.js) swaps them.
//
// Searching. Plain text, case insensitive unless Aa is on; ab is whole word
// (letters, digits and _ around the match end the word). Matches never span
// two text nodes. Text the page doesn't show is skipped (a hidden element,
// an answered approval's buttons), except inside a closed <details>: a match
// there counts, and jumping to it opens every closed <details> around it.
// Anything foldable in the chat must be a <details> whose text stays on the
// page while closed (see CLAUDE.md), so this finder needs no change per
// renderer. Counting stops at MAX_COUNT ("10000+").
//
// The highlights use the CSS Custom Highlight API (`CSS.highlights`, styled
// with `::highlight(chat-find)` and `::highlight(chat-find-current)` in
// style.css), so the DOM is never changed. A MutationObserver on the log
// counts again (at most every RECOUNT_MS) while a reply streams in or events
// arrive; the current match keeps its number, which holds as the chat only
// grows at the end.
//
// The counter: "3 of 12" once a match is current, "12 matches" when none is
// (new matches after "No results"), "No results", nothing for an empty box.
// Typing (or Aa / ab) makes the first match from where the current one
// starts current, or with none, the first at or below the top of the
// visible log (the first of all when every one is above), and scrolls to it. Enter /
// Shift+Enter, F3 / Shift+F3 and the arrows go to the next / previous match,
// wrapping around; each is scrolled into view, inner scroll boxes (tool
// output) included. Mod+F in the bar selects its text again. Esc (or x)
// closes it, clears the highlights and puts the focus back where it was.

const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform);

const MAX_COUNT = 10000;
const RECOUNT_MS = 120;
const HAS_HIGHLIGHTS = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight === "function";

const finders = new WeakMap();   // pane -> Finder
let shown = null;                // the Finder whose highlights are on the page

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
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
  return b;
}

const pressed = (b) => b.getAttribute("aria-pressed") === "true";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function clearHighlights() {
  if (!HAS_HIGHLIGHTS) return;
  CSS.highlights.delete("chat-find");
  CSS.highlights.delete("chat-find-current");
}

class Finder {
  constructor(pane) {
    this.pane = pane;
    this.log = pane.querySelector(".log");
    this.matches = [];     // StaticRanges in page order, at most MAX_COUNT
    this.capped = false;
    this.current = -1;
    this.returnFocus = null;
    this.timer = 0;
    this.observer = new MutationObserver(() => this.scheduleRecount());

    this.field = el("input", "findbar-input");
    this.field.type = "text";
    this.field.placeholder = "Find in chat";
    this.field.setAttribute("aria-label", "Find in chat");
    this.field.spellcheck = false;
    this.field.autocomplete = "off";
    this.field.addEventListener("input", () => this.search(true));

    this.caseBtn = toggle("Aa", "Match case");
    this.wordBtn = toggle("ab", "Whole word", "u");
    for (const b of [this.caseBtn, this.wordBtn]) {
      b.addEventListener("click", () => {
        b.setAttribute("aria-pressed", String(!pressed(b)));
        this.search(true);
        this.field.focus();
      });
    }
    const box = el("div", "findbar-box");
    box.append(this.field, this.caseBtn, this.wordBtn);

    this.count = el("span", "findbar-count");
    this.count.setAttribute("role", "status");

    const row = el("div", "findbar-row");
    row.append(
      box, this.count,
      iconButton("M8 13V3M4 7l4-4 4 4", "Previous match (Shift+Enter)", () => this.step(-1)),
      iconButton("M8 3v10M4 9l4 4 4-4", "Next match (Enter)", () => this.step(1)),
      el("span", "findbar-gap"),
      iconButton("M4 4l8 8M12 4l-8 8", "Close (Esc)", () => this.close()),
    );
    this.dom = el("div", "findbar chat-findbar");
    this.dom.setAttribute("role", "search");
    this.dom.hidden = true;
    this.dom.append(row);
    this.dom.addEventListener("keydown", (e) => this.keydown(e));
    pane.querySelector(".pane-head").after(this.dom);
  }

  get isOpen() { return !this.dom.hidden; }

  open() {
    const focus = document.activeElement;
    if (!this.dom.contains(focus)) this.returnFocus = focus;
    const picked = selectedText(this.log);
    const wasOpen = this.isOpen;
    this.dom.hidden = false;
    if (picked) this.field.value = picked;
    this.field.focus();
    this.field.select();
    if (!wasOpen || picked) this.show(true);
  }

  close() {
    if (!this.isOpen) return;
    this.dom.hidden = true;
    this.hide();
    this.current = -1;
    const back = this.returnFocus;
    this.returnFocus = null;
    if (back?.isConnected && this.pane.contains(back) && back !== document.body) back.focus();
    else this.log.focus();
  }

  // Becomes the finder on the page: observes its log and highlights.
  show(jump) {
    if (shown && shown !== this) shown.hide();
    shown = this;
    this.observer.observe(this.log, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ["class", "hidden", "open", "style"],
    });
    this.search(jump);
  }

  hide() {
    this.observer.disconnect();
    clearTimeout(this.timer);
    this.timer = 0;
    if (shown === this) { shown = null; clearHighlights(); }
  }

  scheduleRecount() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = 0;
      if (shown === this) this.search(false);
    }, RECOUNT_MS);
  }

  pattern() {
    const q = this.field.value;
    if (!q) return null;
    let src = escapeRe(q);
    if (pressed(this.wordBtn)) src = `(?<![\\p{L}\\p{N}_])${src}(?![\\p{L}\\p{N}_])`;
    return new RegExp(src, pressed(this.caseBtn) ? "gu" : "giu");
  }

  // Counts the matches again. `jump`: the query changed, so the current match
  // is the first one from where the old current one started (as you type),
  // or else the one nearest what's on screen, and it is scrolled to.
  // Otherwise the current number stays.
  search(jump) {
    const re = this.pattern();
    const anchor = jump ? liveRange(this.matches[this.current], true) : null;
    this.matches = [];
    this.capped = false;
    if (re) this.collect(re);
    if (jump) {
      let i = -1;
      if (anchor) {
        i = this.matches.findIndex((m) => anchor.comparePoint(m.startContainer, m.startOffset) >= 0);
      }
      this.current = !this.matches.length ? -1 : i >= 0 ? i : this.nearest(1);
    } else if (this.current >= this.matches.length) this.current = this.matches.length - 1;
    this.paint();
    if (jump && this.current >= 0) this.reveal();
  }

  collect(re) {
    const visible = new Map();   // element -> shown on the page (or in a closed <details>)
    const walker = document.createTreeWalker(this.log, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.data;
      if (!text) continue;
      re.lastIndex = 0;
      if (!re.test(text)) continue;
      const parent = node.parentElement;
      if (!visible.has(parent)) visible.set(parent, reachable(parent, this.log));
      if (!visible.get(parent)) continue;
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) {
        if (!m[0].length) continue;
        if (this.matches.length === MAX_COUNT) { this.capped = true; return; }
        this.matches.push(new StaticRange({
          startContainer: node, startOffset: m.index,
          endContainer: node, endOffset: m.index + m[0].length,
        }));
      }
    }
  }

  // The first match at or below the top of the visible log (dir 1), or the
  // last at or above its bottom (dir -1); wraps when there is none.
  nearest(dir) {
    const box = this.log.getBoundingClientRect();
    const n = this.matches.length;
    if (dir > 0) {
      for (let i = 0; i < n; i++) if (rectOf(this.matches[i]).bottom > box.top) return i;
      return 0;
    }
    for (let i = n - 1; i >= 0; i--) if (rectOf(this.matches[i]).top < box.bottom) return i;
    return n - 1;
  }

  step(dir) {
    if (!this.isOpen) return;
    const n = this.matches.length;
    if (!n) return;
    this.current = this.current < 0 ? this.nearest(dir) : (this.current + dir + n) % n;
    this.paint();
    this.reveal();
  }

  paint() {
    const n = this.matches.length;
    let text = "";
    if (this.field.value) {
      const total = this.capped ? `${MAX_COUNT}+` : String(n);
      if (n === 0) text = "No results";
      else if (this.current >= 0) text = `${this.current + 1} of ${total}`;
      else text = `${total} ${n === 1 ? "match" : "matches"}`;
    }
    this.count.textContent = text;
    this.count.classList.toggle("findbar-none", text === "No results");
    if (!HAS_HIGHLIGHTS || shown !== this) return;
    const cur = this.matches[this.current];
    const rest = cur ? this.matches.filter((r) => r !== cur) : this.matches;
    CSS.highlights.set("chat-find", new Highlight(...rest));
    if (cur) CSS.highlights.set("chat-find-current", new Highlight(cur));
    else CSS.highlights.delete("chat-find-current");
  }

  // Opens the closed <details> around the current match and scrolls every
  // scroll box between it and the log (the log included) to show it.
  reveal() {
    const r = this.matches[this.current];
    if (!r) return;
    const node = r.startContainer;
    let opened = false;
    for (let d = node.parentElement?.closest("details"); d && this.log.contains(d);
         d = d.parentElement?.closest("details")) {
      const summary = d.querySelector(":scope > summary");
      if (!d.open && !summary?.contains(node)) { d.open = true; opened = true; }
    }
    if (opened) this.paint();
    for (let box = node.parentElement; box; box = box.parentElement) {
      if (box === this.log || scrolls(box)) scrollTo(box, rectOf(r));
      if (box === this.log) break;
    }
  }

  keydown(e) {
    const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const inField = e.target === this.field;
    if (e.key === "Escape") this.close();
    else if (e.key === "Enter" && inField && !e.altKey && !mod) this.step(e.shiftKey ? -1 : 1);
    else if (e.key === "F3") this.step(e.shiftKey ? -1 : 1);
    else if (inField && (e.key === "ArrowDown" || e.key === "ArrowUp") && !e.altKey && !mod) {
      this.step(e.key === "ArrowDown" ? 1 : -1);
    } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
      this.field.focus();
      this.field.select();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
}

// A live Range for a StaticRange (collapsed to its start with `atStart`),
// or null when the text changed since the count (the next count fixes it).
function liveRange(staticRange, atStart = false) {
  if (!staticRange?.startContainer.isConnected) return null;
  const r = document.createRange();
  try {
    r.setStart(staticRange.startContainer, staticRange.startOffset);
    if (!atStart) r.setEnd(staticRange.endContainer, staticRange.endOffset);
  } catch (_) {
    return null;
  }
  return r;
}

function rectOf(staticRange) {
  return liveRange(staticRange)?.getBoundingClientRect() ?? new DOMRect();
}

// Whether text in `el` can be shown: `el` is visible, or sits in a closed
// <details> that is (judged at the outermost one, since those hide their
// content from checkVisibility).
function reachable(el, log) {
  let probe = el;
  for (let d = el.closest("details:not([open])"); d && log.contains(d);
       d = d.parentElement?.closest("details:not([open])")) probe = d;
  return probe.checkVisibility ? probe.checkVisibility() : true;
}

function scrolls(box) {
  if (box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth) return false;
  const s = getComputedStyle(box);
  return /auto|scroll/.test(s.overflowY + s.overflowX);
}

// Scrolls `box` so `rect` is in view: centered when it was out of view.
function scrollTo(box, rect) {
  if (!rect.width && !rect.height) return;
  const b = box.getBoundingClientRect();
  const top = b.top + box.clientTop, bottom = top + box.clientHeight;
  if (rect.top < top || rect.bottom > bottom) {
    box.scrollTop += rect.top - top - (box.clientHeight - rect.height) / 2;
  }
  const left = b.left + box.clientLeft, right = left + box.clientWidth;
  if (rect.left < left || rect.right > right) {
    box.scrollLeft += rect.left - left - (box.clientWidth - rect.width) / 2;
  }
}

// The page's selection when it is one line inside `log`, to fill the box.
function selectedText(log) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return "";
  if (!log.contains(sel.getRangeAt(0).commonAncestorContainer)) return "";
  const text = sel.toString().trim();
  return text && !text.includes("\n") && text.length <= 200 ? text : "";
}

function finderFor(pane) {
  let f = finders.get(pane);
  if (!f) { f = new Finder(pane); finders.set(pane, f); }
  return f;
}

// Mod+F with the focus in the active chat (bubble phase: the editor's
// CodeMirror and the bar's own keys see it first).
window.addEventListener("keydown", (e) => {
  const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f" || e.defaultPrevented) return;
  const chat = window.nimiumChat?.active();
  const focus = document.activeElement;
  if (!chat || !(chat.pane.contains(focus) || chat.tab.contains(focus))) return;
  e.preventDefault();
  finderFor(chat.pane).open();
});

// Another chat became active (or none): its bar, if open, takes the page.
document.addEventListener("nimium:chat-activated", () => {
  const chat = window.nimiumChat?.active();
  const f = chat && finders.get(chat.pane);
  if (f?.isOpen) f.show(false);
  else if (shown) shown.hide();
});
