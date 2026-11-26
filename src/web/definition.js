// definition.js - the definition popup: Cmd/Ctrl+click an identifier, or
// Mod+I for the one at the cursor.
//
// One nimsuggest `def` question (`neel.nimSuggest`, see src/nimium/suggest.nim)
// returns the signature, the doc comment and the location together. The popup
// shows them at the identifier: the heading first (pragmas dimmed), then the
// doc (scrolls past a max height), then the location as a link. Nothing runs
// until the user asks: no hover queries.
//
// The popup closes on Esc, a click outside it, scrolling (more than a few
// pixels: CodeMirror nudges the scroll position itself), an edit or a tab
// switch (`closeDefinition`). An answer that arrives after it closed, or
// after a newer question, is dropped.
//
// Cmd/Ctrl+click used to add a cursor (CodeMirror's default); that moves to
// Alt+click (`clickAddsSelectionRange` in editor.js), as in VS Code.
//
// editor.js owns the documents; it passes `context(view)` (the doc's path,
// and its text when unsaved) and `open(suggestion)` (jump to a location).
//
// completion.js shares the popup for its own short notes ("Asking
// nimsuggest…", "No completions."): `showNote`, `closeNote`, `noteOpen`,
// and uses `byteColumn` and `headingEl`.

import { EditorView, keymap } from "./vendor/codemirror.js";

const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform);
const MAX_ITEMS = 5;

const SCROLL_SLACK = 8;  // px of scrolling that move the popup instead of closing it

let popup = null;     // the open popup element
let token = 0;        // bumps with every question and every close
let anchor = null;    // {pos, top, left}: where it points, and the scroll position then

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// nim's 1-based column, counting UTF-8 bytes, of index `i` in `text`.
export function byteColumn(text, i) {
  let bytes = 0;
  for (let j = 0; j < i; j++) {
    const cp = text.codePointAt(j);
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (cp > 0xffff) j++;
  }
  return bytes + 1;
}

export function closeDefinition() {
  token++;
  popup?.remove();
  popup = null;
}

// Places the popup below the identifier at `pos`, or above it when there is
// no room below; keeps it inside the window.
function place(view, pos) {
  const at = view.coordsAtPos(pos) ?? view.coordsAtPos(view.state.selection.main.head);
  if (!at || !popup) return;
  const r = popup.getBoundingClientRect();
  let top = at.bottom + 4;
  if (top + r.height > innerHeight - 8 && at.top - r.height - 4 > 8) top = at.top - r.height - 4;
  popup.style.top = `${Math.max(8, top)}px`;
  popup.style.left = `${Math.max(8, Math.min(at.left, innerWidth - r.width - 8))}px`;
}

function show(view, pos, children, label = "Definition") {
  popup?.remove();
  anchor = { pos, top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft };
  popup = el("div", "def-popup");
  popup.setAttribute("role", "dialog");
  popup.setAttribute("aria-label", label);
  popup.append(...children);
  document.body.append(popup);
  place(view, pos);
}

// "proc f(x: int){.gcsafe.}" -> the heading with its pragma block dimmed.
export function headingEl(text) {
  const pre = el("div", "def-heading");
  const i = text.lastIndexOf("{.");
  if (i > 0 && text.endsWith(".}")) {
    pre.append(text.slice(0, i), el("span", "def-pragmas", text.slice(i)));
  } else {
    pre.textContent = text;
  }
  return pre;
}

function itemEl(s, open) {
  const item = el("div", "def-item");
  item.append(headingEl(s.heading));
  if (s.doc) item.append(el("div", "def-doc", s.doc));
  const where = `${s.path || s.display || s.file}:${s.line}`;
  const link = el("button", "def-loc", where);
  link.type = "button";
  link.title = s.path ? `Open ${s.path}` : `${s.file} (opens read-only)`;
  link.addEventListener("click", () => { closeDefinition(); open(s); });
  item.append(link);
  return item;
}

// A one-line note in the popup at `pos`; closes like the popup. Returns a
// handle for `closeNote`, which closes it only if nothing replaced it since.
export function showNote(view, pos, text, { error = false, label = "Note" } = {}) {
  closeDefinition();
  show(view, pos, [el("div", error ? "def-status def-error" : "def-status", text)], label);
  return token;
}

export function closeNote(handle) {
  if (noteOpen(handle)) closeDefinition();
}

export function noteOpen(handle) {
  return handle === token && popup !== null;
}

// Asks for the definition of the identifier at `pos` and shows the popup.
export async function showDefinition(view, pos, { context, open }) {
  const ctx = context(view);
  if (!ctx) return false;
  const word = view.state.wordAt(pos);
  const at = word ? word.from : pos;
  const line = view.state.doc.lineAt(at);
  const mine = ++token;
  const waiting = el("div", "def-status", "Looking up…");
  show(view, at, [waiting]);
  const slow = setTimeout(() => {
    waiting.textContent = "Looking up… (the first question starts nimsuggest, a few seconds)";
    place(view, at);
  }, 800);
  let r;
  try {
    r = await neel.nimSuggest("def", ctx.path, line.number, byteColumn(line.text, at - line.from),
                              ctx.dirty ? view.state.doc.toString() : "", ctx.dirty);
  } catch (e) {
    r = { status: "error", message: e.message, suggestions: [] };
  } finally {
    clearTimeout(slow);
  }
  if (mine !== token) return true;
  let children;
  if (r.status === "done" && r.suggestions.length) {
    children = r.suggestions.slice(0, MAX_ITEMS).map((s) => itemEl(s, open));
  } else {
    const text = r.status === "done" ? `No definition found${word ? ` for ${view.state.sliceDoc(word.from, word.to)}` : ""}.`
      : r.status === "timeout" ? `nimsuggest gave no answer. ${r.message ?? ""}`
      : r.status === "stopped" ? "nimium is shutting down."
      : `nimsuggest failed: ${r.message ?? r.status}`;
    children = [el("div", r.status === "done" ? "def-status" : "def-status def-error", text)];
  }
  show(view, at, children);
  return true;
}

// The editor extension: Mod+click and Mod+I, and closing on edits and scrolls.
export function definitionExtension(opts) {
  const isMod = (e) => (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey;
  return [
    EditorView.domEventHandlers({
      mousedown(e, view) {
        if (e.button !== 0 || !isMod(e)) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
        e.preventDefault();
        view.dispatch({ selection: { anchor: pos } });
        view.focus();
        showDefinition(view, pos, opts);
        return true;
      },
      // CodeMirror nudges the scroll position by a few pixels after some
      // updates (measuring lines); only a real scroll closes the popup.
      scroll(e, view) {
        if (!popup || !anchor) return false;
        const moved = Math.abs(view.scrollDOM.scrollTop - anchor.top) +
                      Math.abs(view.scrollDOM.scrollLeft - anchor.left);
        if (moved > SCROLL_SLACK) closeDefinition();
        else place(view, anchor.pos);
        return false;
      },
    }),
    keymap.of([{
      key: "Mod-i", preventDefault: true,
      run: (view) => { showDefinition(view, view.state.selection.main.head, opts); return true; },
    }]),
    EditorView.updateListener.of((u) => { if (u.docChanged && popup) closeDefinition(); }),
  ];
}

// Esc and clicks outside close it. Capture, so the editor's own Esc handling
// (collapsing the selection) doesn't see the key first.
window.addEventListener("keydown", (e) => {
  if (popup && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeDefinition(); }
}, true);
document.addEventListener("pointerdown", (e) => {
  if (popup && !popup.contains(e.target)) closeDefinition();
}, true);
window.addEventListener("blur", () => { if (popup) closeDefinition(); });
window.addEventListener("resize", () => { if (popup) closeDefinition(); });
