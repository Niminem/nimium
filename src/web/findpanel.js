// findpanel.js - the find/replace bar in the editor (Mod+F), at the top of the
// editor like VS Code's.
//
// CodeMirror's search extension does the work (the query in its state, the
// highlights, next/previous, replace); this module only swaps its stock panel
// (word buttons and checkboxes, two or three rows at the editor's usual
// width) for a compact one via `search({ createPanel })`:
//
//   [>] [Find               Aa ab .*] 3 of 12 [up] [down] [All]      [x]
//       [Replace                    ] [Replace] [Replace all]
//
// The chevron shows or hides the replace row; that choice holds for every
// panel on this page until a reload. Read-only tabs (outside the workspace,
// locked) have no replace row. The toggles are `aria-pressed` buttons styled
// like find in files' Aa / ab (`.find-opt`); `.*` is CodeMirror's regexp
// option, which this bar keeps (find in files has no regex, see CLAUDE.md).
//
// The query follows the field as you type, as the stock panel's did: it is
// all on the page, nothing goes to the server. An invalid regexp marks the
// box red. Keys inside the bar: Enter / Shift+Enter next / previous (also F3
// and Mod+G, with Shift for previous), Alt+Enter selects every match, Enter
// in Replace replaces the current match and Mod+Alt+Enter all of them, Mod+F
// selects the find text again, Esc closes and returns to the editor.
//
// The counter: "3 of 12" when the selection is a match, "12 matches" when it
// isn't, "No results", or nothing for an empty or invalid query. Matches are
// counted again when the query or the text changes (not per cursor move: the
// positions are kept, and a binary search finds the current one), and
// counting stops at MAX_COUNT ("10000+"), so a huge file can't stall typing.
//
// CodeMirror's `openSearchPanel` focuses the element marked `main-field` and
// fills the query from the selection; `update` keeps the fields in step with
// queries set from outside (that, or another panel of the same doc).

import {
  SearchQuery, getSearchQuery, setSearchQuery, findNext, findPrevious, selectMatches,
  replaceNext, replaceAll, closeSearchPanel,
} from "./vendor/codemirror.js";

const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform);
const MOD = IS_MAC ? "Cmd" : "Ctrl";

const MAX_COUNT = 10000;

let replaceOpen = false;   // the chevron's state, shared by every panel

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

function textButton(text, title, onClick) {
  const b = el("button", "findbar-btn", text);
  b.type = "button";
  b.title = title;
  b.addEventListener("click", onClick);
  return b;
}

function toggle(label, title, inner) {
  const b = el("button", "find-opt");
  b.type = "button";
  b.title = title;
  b.setAttribute("aria-label", title);
  b.setAttribute("aria-pressed", "false");
  if (inner) { const u = el(inner, null, label); b.append(u); } else b.textContent = label;
  return b;
}

const pressed = (b) => b.getAttribute("aria-pressed") === "true";
const press = (b, on) => b.setAttribute("aria-pressed", String(!!on));

class FindPanel {
  constructor(view) {
    this.view = view;
    this.query = getSearchQuery(view.state);
    const run = (cmd) => () => { cmd(this.view); };

    this.searchField = el("input", "findbar-input");
    this.searchField.placeholder = "Find";
    this.searchField.setAttribute("aria-label", "Find");
    this.searchField.setAttribute("main-field", "true");
    this.replaceField = el("input", "findbar-input");
    this.replaceField.placeholder = "Replace";
    this.replaceField.setAttribute("aria-label", "Replace");
    for (const f of [this.searchField, this.replaceField]) {
      f.type = "text";
      f.spellcheck = false;
      f.autocomplete = "off";
      f.addEventListener("input", () => this.commit());
    }

    this.caseBtn = toggle("Aa", "Match case");
    this.wordBtn = toggle("ab", "Whole word", "u");
    this.reBtn = toggle(".*", "Regular expression");
    for (const b of [this.caseBtn, this.wordBtn, this.reBtn]) {
      b.addEventListener("click", () => { press(b, !pressed(b)); this.commit(); });
    }

    this.chevron = iconButton("M6 4l4 4-4 4", "Toggle replace", () => {
      replaceOpen = !replaceOpen;
      this.showReplace();
      (replaceOpen ? this.replaceField : this.searchField).focus();
    });
    this.chevron.classList.add("findbar-chevron");

    this.findBox = el("div", "findbar-box");
    this.findBox.append(this.searchField, this.caseBtn, this.wordBtn, this.reBtn);
    const replaceBox = el("div", "findbar-box");
    replaceBox.append(this.replaceField);

    this.count = el("span", "findbar-count");
    this.count.setAttribute("role", "status");
    this.matches = [];     // match start offsets, at most MAX_COUNT
    this.matchEnds = [];
    this.capped = false;

    const findRow = el("div", "findbar-row");
    findRow.append(
      this.chevron, this.findBox, this.count,
      iconButton("M8 13V3M4 7l4-4 4 4", "Previous match (Shift+Enter)", run(findPrevious)),
      iconButton("M8 3v10M4 9l4 4 4-4", "Next match (Enter)", run(findNext)),
      textButton("All", "Select all matches (Alt+Enter)", run(selectMatches)),
      el("span", "findbar-gap"),
      iconButton("M4 4l8 8M12 4l-8 8", "Close (Esc)", run(closeSearchPanel)),
    );
    this.replaceRow = el("div", "findbar-row findbar-replace");
    this.replaceRow.append(
      el("span", "findbar-indent"), replaceBox,
      textButton("Replace", "Replace (Enter)", run(replaceNext)),
      textButton("Replace all", `Replace all (${MOD}+Alt+Enter)`, run(replaceAll)),
    );

    this.dom = el("div", "findbar");
    this.dom.setAttribute("role", "search");
    this.dom.append(findRow, this.replaceRow);
    this.dom.addEventListener("keydown", (e) => this.keydown(e));

    this.setQuery(this.query);
    this.showReplace();
    this.countMatches();
  }

  get top() { return true; }
  get pos() { return 80; }

  mount() { this.searchField.select(); }

  update(update) {
    let recount = update.docChanged;
    for (const tr of update.transactions) {
      for (const effect of tr.effects) {
        if (!effect.is(setSearchQuery)) continue;
        if (!effect.value.eq(this.query)) this.setQuery(effect.value);
        recount = true;
      }
    }
    if (update.startState.readOnly !== update.state.readOnly) this.showReplace();
    if (recount) this.countMatches();
    else if (update.selectionSet) this.showCount();
  }

  countMatches() {
    this.matches = [];
    this.matchEnds = [];
    this.capped = false;
    const q = getSearchQuery(this.view.state);
    if (q.search && q.valid) {
      const cursor = q.getCursor(this.view.state);
      for (let m = cursor.next(); !m.done; m = cursor.next()) {
        if (this.matches.length === MAX_COUNT) { this.capped = true; break; }
        this.matches.push(m.value.from);
        this.matchEnds.push(m.value.to);
      }
    }
    this.showCount();
  }

  showCount() {
    const q = getSearchQuery(this.view.state);
    const n = this.matches.length;
    let text = "";
    if (q.search && q.valid) {
      if (n === 0) text = "No results";
      else {
        const total = this.capped ? `${MAX_COUNT}+` : String(n);
        const i = this.currentIndex();
        text = i >= 0 ? `${i + 1} of ${total}` : `${total} ${n === 1 ? "match" : "matches"}`;
      }
    }
    this.count.textContent = text;
    this.count.classList.toggle("findbar-none", text === "No results");
  }

  // Index of the match the main selection covers exactly, or -1.
  currentIndex() {
    const { from, to } = this.view.state.selection.main;
    let lo = 0, hi = this.matches.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.matches[mid] < from) lo = mid + 1;
      else if (this.matches[mid] > from) hi = mid - 1;
      else return this.matchEnds[mid] === to ? mid : -1;
    }
    return -1;
  }

  setQuery(query) {
    this.query = query;
    this.searchField.value = query.search;
    this.replaceField.value = query.replace;
    press(this.caseBtn, query.caseSensitive);
    press(this.wordBtn, query.wholeWord);
    press(this.reBtn, query.regexp);
    this.markValid();
  }

  commit() {
    const query = new SearchQuery({
      search: this.searchField.value,
      caseSensitive: pressed(this.caseBtn),
      wholeWord: pressed(this.wordBtn),
      regexp: pressed(this.reBtn),
      replace: this.replaceField.value,
    });
    if (!query.eq(this.query)) {
      this.query = query;
      this.view.dispatch({ effects: setSearchQuery.of(query) });
    }
    this.markValid();
  }

  markValid() {
    this.findBox.classList.toggle("findbar-invalid", !!this.query.search && !this.query.valid);
  }

  showReplace() {
    const readOnly = this.view.state.readOnly;
    this.chevron.hidden = readOnly;
    this.replaceRow.hidden = readOnly || !replaceOpen;
    this.chevron.setAttribute("aria-expanded", String(!this.replaceRow.hidden));
    this.chevron.classList.toggle("findbar-open", !this.replaceRow.hidden);
    if (this.replaceRow.hidden && this.dom.contains(document.activeElement) &&
        document.activeElement === this.replaceField) this.searchField.focus();
  }

  keydown(e) {
    const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const key = e.key.toLowerCase();
    const inReplace = e.target === this.replaceField;
    let cmd = null;
    if (e.key === "Escape") cmd = closeSearchPanel;
    else if (e.key === "Enter" && inReplace) cmd = mod && e.altKey ? replaceAll : replaceNext;
    else if (e.key === "Enter" && e.altKey) cmd = selectMatches;
    else if (e.key === "Enter" && e.target === this.searchField) cmd = e.shiftKey ? findPrevious : findNext;
    else if (e.key === "F3" || (mod && key === "g")) cmd = e.shiftKey ? findPrevious : findNext;
    else if (mod && !e.shiftKey && key === "f") { this.searchField.focus(); this.searchField.select(); }
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (cmd) cmd(this.view);
  }
}

export function createFindPanel(view) {
  return new FindPanel(view);
}
