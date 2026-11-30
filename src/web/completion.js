// completion.js - Ctrl+Space completion, backed by nimsuggest `sug`.
//
// Manual only (CLAUDE.md, product decisions): the list opens on Ctrl+Space
// and never by itself, neither while typing nor after a `.`. Ctrl+Space is
// the same on every platform, because macOS takes Cmd+Space for Spotlight.
// Enter or Tab accepts, Esc closes.
//
// One question (`neel.nimSuggest("sug", ...)`, see src/nimium/suggest.nim:
// same process, limits and unsaved-text handling as the definition popup)
// asks at the cursor. nimsuggest already filters by the identifier typed
// before it: `s.to` gets 17 entries, `s.` 254. Measured 2026-11-26 (macOS
// Intel, Nim 2.2.12): about 0.25 s per question once running, 0.4 s and
// 2086 entries (~600 KB) for an empty prefix in nimium.nim; the first
// question starts nimsuggest (2-4 s). Lists are never capped: CodeMirror only
// renders the visible rows.
//
// After the list opens, typing identifier characters filters it on the page,
// with no new question. Any other character (space, `(`, `.`), moving the
// cursor off the word or Esc closes it. Backspacing past the prefix that
// nimsuggest was asked with asks once more, since its answer only had
// entries for that prefix. CodeMirror re-runs the source for that (when
// `validFor` fails), and the same happens after a non-identifier character;
// a call that didn't come from Ctrl+Space (`asked`) is such a re-run and only
// asks again for a shorter identifier at the same start (`last`).
//
// Rows: kind icon, the short name (what gets inserted), the signature without
// pragmas, dimmed. Overloads stay separate rows. The selected row's full
// heading, module and doc comment show in CodeMirror's info panel next to
// the list. Order: nimsuggest's own (parameters and the current module
// first), kept through `boost`, below CodeMirror's match quality for the
// typed text. Operators and Neel's generated `*NeelSym` procs are left out.
//
// While a question takes longer than a moment, a note at the cursor says so
// (the definition popup's `showNote`); it also shows errors and "No
// completions."

import {
  EditorView, keymap, Prec, autocompletion, completionKeymap, acceptCompletion,
  startCompletion,
} from "./vendor/codemirror.js";
import { byteColumn, headingEl, showNote, closeNote, noteOpen } from "./definition.js";

const WORD_BEFORE = /[\w\u0080-￿]*/;       // the identifier part before the cursor
const WORD = /^[\w\u0080-￿]*$/;
const IDENT = /^[A-Za-z_\u0080-￿][\w\u0080-￿]*$/;
const NOTE_MS = 300;      // show "Asking nimsuggest…" after this long
const SLOW_MS = 1500;     // ...and say why after this long

const ROUTINES = new Set(["skProc", "skFunc", "skMethod", "skIterator", "skConverter",
  "skMacro", "skTemplate"]);

// nimsuggest kinds -> CodeMirror's icon types (style.css adds the custom ones).
const TYPES = {
  skProc: "function", skFunc: "function", skConverter: "function", skMethod: "method",
  skIterator: "iterator", skTemplate: "template", skMacro: "macro",
  skType: "type", skGenericParam: "type", skField: "property", skEnumField: "enum",
  skConst: "constant", skLet: "variable", skVar: "variable", skParam: "variable",
  skForVar: "variable", skResult: "variable", skModule: "namespace", skPackage: "namespace",
};

let asked = false;   // the next source call comes from Ctrl+Space
let last = null;     // {from} of the list shown last

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// "strutils.split" -> "split", "m.Obj.count" -> "count".
function shortName(name) {
  return name.slice(name.lastIndexOf(".") + 1);
}

// The signature without its pragma block, and for routines without the
// leading "proc ": "(s: string, sep: char): seq[string]".
function detailOf(s, label) {
  let sig = s.signature;
  const p = sig.lastIndexOf("{.");
  if (p > 0 && sig.endsWith(".}")) sig = sig.slice(0, p);
  if (ROUTINES.has(s.kind)) {
    const sp = sig.indexOf(" (");
    if (sp > 0) sig = sig.slice(sp + 1);
  }
  return sig === label ? "" : sig;
}

function infoEl(s) {
  const box = el("div", "cmp-info");
  box.append(headingEl(s.heading));
  const module = s.name.includes(".") ? s.name.slice(0, s.name.indexOf(".")) : "";
  const where = s.path || s.display || s.file;
  box.append(el("div", "cmp-info-loc", [module, where && `${where}:${s.line}`].filter(Boolean).join(" · ")));
  if (s.doc) box.append(el("div", "cmp-info-doc", s.doc));
  return box;
}

// nimsuggest's answer -> CodeMirror options, in nimsuggest's order.
export function toOptions(suggestions) {
  const seen = new Set();
  const options = [];
  const n = suggestions.length;
  suggestions.forEach((s, i) => {
    const label = shortName(s.name);
    if (!IDENT.test(label) || label.endsWith("NeelSym")) return;
    const detail = detailOf(s, label);
    const key = `${s.name}\t${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    options.push({
      label, detail, type: TYPES[s.kind] ?? "text",
      boost: -99 * i / n,
      info: () => infoEl(s),
    });
  });
  return options;
}

function failure(r) {
  return r.status === "timeout" ? `nimsuggest gave no answer. ${r.message ?? ""}`
    : r.status === "stopped" ? "Nimium is shutting down."
    : `nimsuggest failed: ${r.message ?? r.status}`;
}

function makeSource(context) {
  return async (ctx) => {
    const { state, pos, view } = ctx;
    const fresh = asked;
    asked = false;
    if (state.readOnly || !view) return null;
    let from;
    if (fresh) {
      from = ctx.matchBefore(WORD_BEFORE)?.from ?? pos;
    } else {
      // CodeMirror asking again: only for a shorter identifier at the same start.
      if (!last || pos < last.from || !WORD.test(state.sliceDoc(last.from, pos))) return null;
      from = last.from;
    }
    const c = context(view);
    if (!c) {
      if (fresh) showNote(view, from, "Completion works in .nim and .nims files.", { label: "Completion" });
      return null;
    }
    const line = state.doc.lineAt(pos);
    let note = null;
    const slow = setTimeout(() => {
      note = showNote(view, from, "Asking nimsuggest…", { label: "Completion" });
    }, NOTE_MS);
    const slower = setTimeout(() => {
      if (note === null || !noteOpen(note)) return;   // closed by typing or a click
      note = showNote(view, from, "Asking nimsuggest… (the first question starts it, a few seconds)",
                      { label: "Completion" });
    }, SLOW_MS);
    let r;
    try {
      r = await neel.nimSuggest("sug", c.path, line.number, byteColumn(line.text, pos - line.from),
                                c.dirty ? state.doc.toString() : "", c.dirty);
    } catch (e) {
      r = { status: "error", message: e.message, suggestions: [] };
    } finally {
      clearTimeout(slow);
      clearTimeout(slower);
    }
    if (note !== null) closeNote(note);
    if (ctx.aborted) return null;
    if (r.status !== "done") {
      showNote(view, from, failure(r), { error: true, label: "Completion" });
      return null;
    }
    const options = toOptions(r.suggestions);
    if (!options.length) {
      if (fresh) showNote(view, from, "No completions.", { label: "Completion" });
      return null;
    }
    const prefix = state.sliceDoc(from, pos);
    last = { from };
    return {
      from, options, filter: true,
      validFor: (text) => WORD.test(text) && text.startsWith(prefix),
    };
  };
}

function ask(view) {
  asked = true;
  return startCompletion(view);
}

// The editor extension. `context(view)` is the active doc's path and whether
// it has unsaved text (null for files nimsuggest can't read), as for the
// definition popup.
export function completionExtension({ context }) {
  return [
    autocompletion({
      override: [makeSource(context)],
      activateOnTyping: false,
      defaultKeymap: false,
      tooltipClass: () => "cmp-list",
    }),
    Prec.highest(keymap.of([
      // "Ctrl" is the Control key on macOS too (CodeMirror's "Mod" would be Cmd).
      { key: "Ctrl-Space", run: ask, preventDefault: true },
      { key: "Tab", run: acceptCompletion },
      ...completionKeymap.filter((b) => b.run !== startCompletion),
    ])),
    EditorView.theme({
      ".cm-tooltip.cm-tooltip-autocomplete > ul": {
        fontFamily: "var(--mono)", fontSize: "12.5px", maxHeight: "16em",
      },
      ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "2px 8px 2px 4px" },
      ".cm-tooltip-autocomplete ul li[aria-selected]": {
        background: "var(--selection)", color: "var(--text)",
      },
      ".cm-completionLabel": { color: "var(--text)" },
      ".cm-completionMatchedText": { textDecoration: "none", color: "var(--accent)" },
      ".cm-completionDetail": { color: "var(--muted)", fontStyle: "normal", marginLeft: "1em" },
      ".cm-tooltip.cm-completionInfo": {
        maxWidth: "min(520px, 60vw)", maxHeight: "320px", overflow: "auto", padding: "6px 10px",
        whiteSpace: "normal",
      },
    }, { dark: true }),
  ];
}
