// layout.js - the draggable splitters between the file tree, the editor and
// the chat panel.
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

const DEFAULTS = { filesWidth: 240, chatWidth: 440 };
const MIN = { files: 160, chat: 300, editor: 320 };

const css = document.documentElement.style;
const widths = { ...DEFAULTS };

const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

// The widths that fit the window right now.
function fitted() {
  const total = window.innerWidth;
  const chat = clamp(widths.chatWidth, MIN.chat, Math.max(MIN.chat, total - MIN.files - MIN.editor));
  const files = clamp(widths.filesWidth, MIN.files, Math.max(MIN.files, total - chat - MIN.editor));
  return { chat, files };
}

function apply() {
  const { chat, files } = fitted();
  css.setProperty("--chat-width", `${chat}px`);
  css.setProperty("--files-width", `${files}px`);
  document.getElementById("split-chat").setAttribute("aria-valuenow", String(Math.round(chat)));
  document.getElementById("split-files").setAttribute("aria-valuenow", String(Math.round(files)));
}

function save() {
  neel.saveLayout.send({ filesWidth: Math.round(widths.filesWidth), chatWidth: Math.round(widths.chatWidth) });
}

// `key` is the width a splitter controls; `fromPointer(x)` turns the
// pointer's x position into that width.
function splitter(id, key, fromPointer, grows) {
  const bar = document.getElementById(id);

  // Store what is shown, so the next drag starts from what the user sees.
  const set = (value) => {
    widths[key] = value;
    apply();
    widths.chatWidth = fitted().chat;
    widths.filesWidth = fitted().files;
    apply();
  };

  bar.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
    const move = (ev) => set(fromPointer(ev.clientX));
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

  bar.addEventListener("dblclick", () => { set(DEFAULTS[key]); save(); });

  bar.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 64 : 16;
    const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    set(widths[key] + dir * grows * step);
    save();
  });
}

// The file tree starts at the left edge; the chat ends at the right edge.
splitter("split-files", "filesWidth", (x) => x, 1);
splitter("split-chat", "chatWidth", (x) => window.innerWidth - x, -1);

window.addEventListener("resize", apply);
apply();

(async () => {
  try {
    const saved = await neel.loadLayout();
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof saved?.[key] === "number" && saved[key] > 0) widths[key] = saved[key];
    }
  } catch (_) { /* keep the defaults */ }
  apply();
})();
