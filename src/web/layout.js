// layout.js - the draggable splitters between the file tree, the editor and
// the chat panel, folding the two side panels away, the bottom panel
// (Problems or the terminals), and the editor's word wrap switch.
//
// The widths the user picks are kept in <workspace>/.nimium/layout.json
// (through `loadLayout` / `saveLayout`; the port, and so the origin, can
// change between runs, so no localStorage). They are applied as the CSS
// variables --files-width and --chat-width, clamped so every panel keeps a
// usable minimum in the current window. The stored values stay as picked, so
// a window that gets bigger again gets them back.
//
// Drag a splitter, or focus it and use the arrow keys (Shift: bigger steps).
// Double-click resets it.
//
// Collapsing. The file tree and the chat fold away to give the editor their
// width: the gold handle on each one's editor side (#fold-files, #fold-chat;
// it stays at the window edge while the panel is folded), Ctrl+H (tree) and
// Ctrl+Alt+H (chat), or dragging a splitter SNAP px past the panel's minimum.
// Dragging out a folded panel's splitter (it sits at the window edge) by POP px
// opens it at its minimum, and the drag goes on from there. The shortcuts are
// literal Ctrl on every platform (Cmd+H is macOS's Hide), caught on `window`
// in the capture phase so CodeMirror never sees them (Ctrl-H deletes
// backward on macOS) and Chrome doesn't open its History page (Windows). A
// folded panel keeps its width, so it opens again as it was: it is pushed
// out of the window by a negative margin (body clips it), made `inert`, and
// keeps its scroll positions. Focus inside a panel that folds moves to the
// editor. CodeMirror notices the new width by itself (ResizeObserver).
// An approval request that arrives while the chat is folded marks its
// handle (app.js fires `nimium:approval-waiting`) until the chat opens.
// `nimiumLayout.showPanel("files" | "chat")` opens one (find in files uses it).
//
// Where scrollbars take no room (macOS's overlay scrollbars), the tab bars
// hide theirs ("overlay scrollbars" below).
//
// Word wrap for the editor (one switch for every tab, default off) is kept
// here too, since it lives in layout.json: the Wrap button in the status bar
// (#sb-wrap, aria-pressed while on) and Alt+Z anywhere on the page (as in VS
// Code; caught like Ctrl+H, also with Option on macOS) call
// `nimiumEditor.setWrap(on)` (editor.js, loaded first).
//
// The bottom panel (#bottom, decided 2026-12-03, docs/terminal.md) sits
// under the editor and shows one of two views: Problems (#problems,
// problems.js) or the terminals (#terminals, terminal.js). Both share one
// height and one splitter (#split-bottom, which works like the others,
// vertically). Whether it is open, which view, and the height are kept in
// layout.json (`bottomOpen`, `bottomView`, `bottomHeight`; the older
// `problemsOpen` / `problemsHeight` are read once when those are missing).
// The view modules decide what their status bar button does and call:
//   nimiumLayout.showBottom(view)   open the panel on "problems" | "terminal"
//   nimiumLayout.hideBottom()       hide it (nothing in it stops)
//   nimiumLayout.bottomView()       the view showing, or null while hidden
// and hear `nimium:bottom-changed` {open, view} after every change (the
// terminal fits itself to its new size there). A view that isn't showing
// has `hidden` set, so `#problems.hidden` says whether Problems shows.
// The status bar buttons' aria-expanded follow the view showing.

const DEFAULTS = { filesWidth: 240, chatWidth: 440 };
const MIN = { files: 160, chat: 300, editor: 320 };
const BOTTOM = { height: 180, min: 72, editorMin: 120 };
const VIEWS = { problems: "sb-problems", terminal: "sb-terminal" };  // view -> its status bar button
const SNAP = 40;   // drag this far past a panel's minimum to fold it
const POP = 24;    // drag a folded panel's splitter this far out to open it

const css = document.documentElement.style;
const widths = { ...DEFAULTS };
const collapsed = { files: false, chat: false };
const bottom = { open: false, view: "problems", height: BOTTOM.height };
let wrap = false;
let loaded = false;        // layout.json read
let approvalEarly = false; // an approval came before that (a reload)

const PANELS = {
  files: { key: "filesWidth", label: "file tree", keys: "Ctrl+H" },
  chat: { key: "chatWidth", label: "chat", keys: "Ctrl+Alt+H" },
};
for (const [name, p] of Object.entries(PANELS)) {
  p.el = document.getElementById(name);
  p.split = document.getElementById(`split-${name}`);
  p.handle = document.getElementById(`fold-${name}`);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

// The widths that fit the window right now (a folded panel keeps its own,
// for when it opens, but leaves its room to the others).
function fitted() {
  const total = window.innerWidth;
  const filesRoom = collapsed.files ? 0 : MIN.files;
  const chat = clamp(widths.chatWidth, MIN.chat, Math.max(MIN.chat, total - filesRoom - MIN.editor));
  const chatRoom = collapsed.chat ? 0 : chat;
  const files = clamp(widths.filesWidth, MIN.files, Math.max(MIN.files, total - chatRoom - MIN.editor));
  return { chat, files };
}

function apply() {
  const shown = fitted();
  css.setProperty("--chat-width", `${shown.chat}px`);
  css.setProperty("--files-width", `${shown.files}px`);
  for (const [name, p] of Object.entries(PANELS)) {
    const folded = collapsed[name];
    p.el.classList.toggle("collapsed", folded);
    p.el.inert = folded;
    document.body.classList.toggle(`${name}-collapsed`, folded);
    p.split.setAttribute("aria-valuenow", String(folded ? 0 : Math.round(shown[name])));
    const label = `${folded ? "Show" : "Hide"} the ${p.label}`;
    p.handle.setAttribute("aria-expanded", String(!folded));
    p.handle.setAttribute("aria-label", label);
    p.handle.title = `${label} (${p.keys})`;
  }
  if (!collapsed.chat) PANELS.chat.handle.classList.remove("fold-attention");
}

function save() {
  neel.saveLayout.send({
    filesWidth: Math.round(widths.filesWidth), chatWidth: Math.round(widths.chatWidth),
    filesCollapsed: collapsed.files, chatCollapsed: collapsed.chat,
    bottomHeight: Math.round(bottom.height), bottomOpen: bottom.open, bottomView: bottom.view,
    wrap,
  });
}

// --- folding the side panels ---

function setCollapsed(name, folded) {
  if (collapsed[name] === folded) return;
  if (folded && PANELS[name].el.contains(document.activeElement)) {
    // Into the editor; with no file open, nowhere (an inert panel drops it anyway).
    if (!window.nimiumEditor?.focus?.()) document.activeElement.blur();
  }
  collapsed[name] = folded;
  apply();
}

function togglePanel(name, folded = !collapsed[name]) {
  setCollapsed(name, folded);
  save();
}

for (const name of Object.keys(PANELS)) {
  PANELS[name].handle.addEventListener("click", () => togglePanel(name));
}

// A letter key's letter, also with Option held on macOS (e.key is then "˙").
const letter = (e) => /^[a-z]$/i.test(e.key) ? e.key.toLowerCase()
  : e.code.startsWith("Key") ? e.code.slice(3).toLowerCase() : "";

window.addEventListener("keydown", (e) => {
  if (!e.ctrlKey || e.metaKey || e.shiftKey || letter(e) !== "h") return;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) togglePanel(e.altKey ? "chat" : "files");
}, true);

// --- overlay scrollbars ---
// macOS's overlay scrollbars (System Settings, "Show scroll bars:
// Automatic" with a trackpad) take no room: a tab bar that overflows
// doesn't grow, and the scrollbar draws over the tab names while it
// scrolls (macOS pass, 2026-12-07). Where scrollbars take no room, the tab
// bars hide theirs (`overlay-scrollbars` on <html>, style.css); the wheel
// and the trackpad still scroll them. Checked again on focus, since the
// setting changes while the page is open (plugging in a mouse, too).

function checkScrollbars() {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;top:-200px;width:100px;height:50px;overflow:scroll;scrollbar-width:thin";
  document.body.append(probe);
  document.documentElement.classList.toggle("overlay-scrollbars", probe.offsetHeight === probe.clientHeight);
  probe.remove();
}
checkScrollbars();
window.addEventListener("focus", checkScrollbars);

// --- word wrap ---

const wrapButton = document.getElementById("sb-wrap");
// macOS writes Option as ⌥, as the tree's menu does (index.html has Alt+Z).
if (/mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform)) {
  wrapButton.title = "Word wrap (⌥Z)";
}

function setWrap(on) {
  wrap = on;
  wrapButton.setAttribute("aria-pressed", String(on));
  window.nimiumEditor?.setWrap(on);
}

function toggleWrap() {
  setWrap(!wrap);
  save();
}

wrapButton.addEventListener("click", toggleWrap);
window.addEventListener("keydown", (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || letter(e) !== "z") return;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) toggleWrap();
}, true);

document.addEventListener("nimium:approval-waiting", () => {
  if (!loaded) approvalEarly = true;
  if (collapsed.chat) PANELS.chat.handle.classList.add("fold-attention");
});

// --- the bottom panel ---

const panel = document.getElementById("bottom");
const panelSplit = document.getElementById("split-bottom");
const viewEls = { problems: document.getElementById("problems"), terminal: document.getElementById("terminals") };

// The panel height that fits the editor column right now.
function bottomFitted() {
  const docs = document.getElementById("docs").clientHeight;
  return clamp(bottom.height, BOTTOM.min, Math.max(BOTTOM.min, docs - BOTTOM.editorMin - 60));
}

function applyBottom() {
  panel.hidden = !bottom.open;
  panelSplit.hidden = !bottom.open;
  for (const [view, id] of Object.entries(VIEWS)) {
    const showing = bottom.open && bottom.view === view;
    viewEls[view].hidden = !showing;
    document.getElementById(id).setAttribute("aria-expanded", String(showing));
  }
  const h = bottomFitted();
  css.setProperty("--bottom-height", `${h}px`);
  panelSplit.setAttribute("aria-valuenow", String(Math.round(h)));
}

function setBottom(open, view = bottom.view) {
  if (bottom.open === open && bottom.view === view) return;
  // Focus inside a view that hides goes to the editor, as for a folded panel.
  const was = bottom.open ? viewEls[bottom.view] : null;
  bottom.open = open;
  bottom.view = view;
  if (was?.contains(document.activeElement) && (!open || was !== viewEls[view])) {
    if (!window.nimiumEditor?.focus?.()) document.activeElement.blur();
  }
  applyBottom();
  save();
  document.dispatchEvent(new CustomEvent("nimium:bottom-changed", { detail: { open, view } }));
}

const showBottom = (view) => {
  if (!VIEWS[view]) throw new Error(`no such view: ${view}`);
  setBottom(true, view);
};
const hideBottom = () => setBottom(false);

panelSplit.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  panelSplit.setPointerCapture(e.pointerId);
  document.body.classList.add("resizing-v");
  const bottomEdge = panel.getBoundingClientRect().bottom;
  const move = (ev) => { bottom.height = bottomEdge - ev.clientY; applyBottom(); bottom.height = bottomFitted(); };
  const up = () => {
    panelSplit.removeEventListener("pointermove", move);
    panelSplit.removeEventListener("pointerup", up);
    panelSplit.removeEventListener("pointercancel", up);
    document.body.classList.remove("resizing-v");
    save();
  };
  panelSplit.addEventListener("pointermove", move);
  panelSplit.addEventListener("pointerup", up);
  panelSplit.addEventListener("pointercancel", up);
});
panelSplit.addEventListener("dblclick", () => { bottom.height = BOTTOM.height; applyBottom(); save(); });
panelSplit.addEventListener("keydown", (e) => {
  const dir = { ArrowUp: 1, ArrowDown: -1 }[e.key];
  if (!dir) return;
  e.preventDefault();
  bottom.height = bottomFitted() + dir * (e.shiftKey ? 64 : 16);
  applyBottom();
  bottom.height = bottomFitted();
  save();
});

window.nimiumLayout = {
  showBottom, hideBottom,
  bottomView: () => (bottom.open ? bottom.view : null),
  showPanel: (name) => togglePanel(name, false),
};

// `name` is the panel a splitter sizes; `fromPointer(x)` turns the pointer's
// x position into that panel's width.
function splitter(name, fromPointer, grows) {
  const { key, split: bar } = PANELS[name];

  // Store what is shown, so the next drag starts from what the user sees (a
  // folded panel keeps the width it opens at).
  const set = (value) => {
    widths[key] = value;
    apply();
    const shown = fitted();
    if (!collapsed.chat) widths.chatWidth = shown.chat;
    if (!collapsed.files) widths.filesWidth = shown.files;
    apply();
  };

  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
    // One threshold per drag: below it the panel is folded, above it open.
    const before = widths[key];
    const threshold = collapsed[name] ? POP : MIN[name] - SNAP;
    const move = (ev) => {
      const width = fromPointer(ev.clientX);
      if (width < threshold) {
        if (collapsed[name]) return;
        widths[key] = before;  // it opens again at the width it had
        setCollapsed(name, true);
      } else {
        setCollapsed(name, false);
        set(width);
      }
    };
    const up = () => {
      bar.removeEventListener("pointermove", move);
      bar.removeEventListener("pointerup", up);
      bar.removeEventListener("pointercancel", up);
      document.body.classList.remove("resizing");
      save();
    };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up);
    bar.addEventListener("pointercancel", up);
  });

  bar.addEventListener("dblclick", () => { setCollapsed(name, false); set(DEFAULTS[key]); save(); });

  bar.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 64 : 16;
    const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    if (collapsed[name]) {
      if (dir * grows > 0) togglePanel(name, false);
      return;
    }
    set(widths[key] + dir * grows * step);
    save();
  });
}

// The file tree starts at the left edge; the chat ends at the right edge.
splitter("files", (x) => x, 1);
splitter("chat", (x) => window.innerWidth - x, -1);

window.addEventListener("resize", () => { apply(); applyBottom(); });
apply();
applyBottom();

(async () => {
  try {
    const saved = await neel.loadLayout();
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof saved?.[key] === "number" && saved[key] > 0) widths[key] = saved[key];
    }
    for (const name of Object.keys(PANELS)) {
      if (typeof saved?.[`${name}Collapsed`] === "boolean") setCollapsed(name, saved[`${name}Collapsed`]);
    }
    // Before the terminals (2026-12-03) this was the problems panel's.
    const height = saved?.bottomHeight ?? saved?.problemsHeight;
    if (typeof height === "number" && height > 0) bottom.height = height;
    const open = saved?.bottomOpen ?? saved?.problemsOpen;
    if (typeof open === "boolean") bottom.open = open;
    if (VIEWS[saved?.bottomView]) bottom.view = saved.bottomView;
    if (typeof saved?.wrap === "boolean") setWrap(saved.wrap);
  } catch (_) { /* keep the defaults */ }
  loaded = true;
  apply();
  applyBottom();
  document.dispatchEvent(new CustomEvent("nimium:bottom-changed", { detail: { open: bottom.open, view: bottom.view } }));
  if (approvalEarly && collapsed.chat) PANELS.chat.handle.classList.add("fold-attention");
})();
