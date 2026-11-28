// layout.js - the draggable splitters between the file tree, the editor and
// the chat panel, folding the two side panels away, the problems panel's
// height, and the editor's word wrap switch.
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
// Word wrap for the editor (one switch for every tab, default off) is kept
// here too, since it lives in layout.json: the Wrap button in the status bar
// (#sb-wrap, aria-pressed while on) and Alt+Z anywhere on the page (as in VS
// Code; caught like Ctrl+H, also with Option on macOS) call
// `nimiumEditor.setWrap(on)` (editor.js, loaded first).
//
// The problems panel (problems.js) sits under the editor. Whether it is open
// and its height are kept in layout.json too; `nimiumLayout.toggleProblems()`
// opens or closes it, and its splitter works like the others, vertically.

const DEFAULTS = { filesWidth: 240, chatWidth: 440 };
const MIN = { files: 160, chat: 300, editor: 320 };
const PROBLEMS = { height: 180, min: 72, editorMin: 120 };
const SNAP = 40;   // drag this far past a panel's minimum to fold it
const POP = 24;    // drag a folded panel's splitter this far out to open it

const css = document.documentElement.style;
const widths = { ...DEFAULTS };
const collapsed = { files: false, chat: false };
const problems = { open: false, height: PROBLEMS.height };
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
    problemsHeight: Math.round(problems.height), problemsOpen: problems.open,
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

// --- word wrap ---

const wrapButton = document.getElementById("sb-wrap");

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

// --- problems panel ---

const panel = document.getElementById("problems");
const panelSplit = document.getElementById("split-problems");

// The panel height that fits the editor column right now.
function problemsFitted() {
  const docs = document.getElementById("docs").clientHeight;
  return clamp(problems.height, PROBLEMS.min, Math.max(PROBLEMS.min, docs - PROBLEMS.editorMin - 60));
}

function applyProblems() {
  panel.hidden = !problems.open;
  panelSplit.hidden = !problems.open;
  document.getElementById("sb-problems").setAttribute("aria-expanded", String(problems.open));
  const h = problemsFitted();
  css.setProperty("--problems-height", `${h}px`);
  panelSplit.setAttribute("aria-valuenow", String(Math.round(h)));
}

function toggleProblems(open = !problems.open) {
  problems.open = open;
  applyProblems();
  save();
}

panelSplit.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  panelSplit.setPointerCapture(e.pointerId);
  document.body.classList.add("resizing-v");
  const bottom = panel.getBoundingClientRect().bottom;
  const move = (ev) => { problems.height = bottom - ev.clientY; applyProblems(); problems.height = problemsFitted(); };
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
panelSplit.addEventListener("dblclick", () => { problems.height = PROBLEMS.height; applyProblems(); save(); });
panelSplit.addEventListener("keydown", (e) => {
  const dir = { ArrowUp: 1, ArrowDown: -1 }[e.key];
  if (!dir) return;
  e.preventDefault();
  problems.height = problemsFitted() + dir * (e.shiftKey ? 64 : 16);
  applyProblems();
  problems.height = problemsFitted();
  save();
});

window.nimiumLayout = { toggleProblems, showPanel: (name) => togglePanel(name, false) };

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

window.addEventListener("resize", () => { apply(); applyProblems(); });
apply();
applyProblems();

(async () => {
  try {
    const saved = await neel.loadLayout();
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof saved?.[key] === "number" && saved[key] > 0) widths[key] = saved[key];
    }
    for (const name of Object.keys(PANELS)) {
      if (typeof saved?.[`${name}Collapsed`] === "boolean") setCollapsed(name, saved[`${name}Collapsed`]);
    }
    if (typeof saved?.problemsHeight === "number" && saved.problemsHeight > 0) problems.height = saved.problemsHeight;
    if (typeof saved?.problemsOpen === "boolean") problems.open = saved.problemsOpen;
    if (typeof saved?.wrap === "boolean") setWrap(saved.wrap);
  } catch (_) { /* keep the defaults */ }
  loaded = true;
  apply();
  applyProblems();
  if (approvalEarly && collapsed.chat) PANELS.chat.handle.classList.add("fold-attention");
})();
