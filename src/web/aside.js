// aside.js - the side question panel and the selection button (decided
// 2026-12-03, docs/chat.md "Side questions").
//
// app.js owns the asides themselves (each is a Chat whose pane lives in
// the panel, `#aside`) and tells this module which pane to show; this
// module only knows the panel and selections. No model output is drawn
// here.
//
// The panel floats over the editor and doesn't block it: no backdrop, the
// chat can still be read and scrolled. It first shows at the editor's
// bottom right; dragging an aside's header moves it, its bottom right
// corner resizes it (CSS `resize`), and it stays inside the editor. Its ×
// (in the pane's header, app.js) closes it, and so does Escape inside it
// when nothing in it used the key (a popover, the `/` list): the user's
// Mac has a virtual keyboard where Escape often doesn't work, so the ×
// is the main way.
//
// Selection button. Text selected in the active chat's log (with the mouse
// or the keyboard) gets a small button just below the selection's end:
// "Ask aside" opens the chat's aside with the text quoted in its message
// box; in an aside's log it's "Insert in chat", which puts the selected
// part of the reply into the chat's message box. The button keeps the
// selection (mousedown is cancelled) and goes away when the selection
// collapses or leaves the log, on scroll, and after a click. No right-click
// menu: it would replace Chrome's own (Copy, Inspect, spelling).

export function setupAsides({ panel, logOf, ask, insert, close }) {
  const host = panel.parentElement;   // #docs: the panel stays inside it
  let placed = false;                 // left/top set (after the first show)

  // --- the panel ---

  function clamp() {
    if (panel.hidden || !placed) return;
    const h = host.getBoundingClientRect();
    const w = Math.min(panel.offsetWidth, h.width - 8);
    const ht = Math.min(panel.offsetHeight, h.height - 8);
    if (w !== panel.offsetWidth) panel.style.width = `${w}px`;
    if (ht !== panel.offsetHeight) panel.style.height = `${ht}px`;
    const left = Math.max(4, Math.min(parseFloat(panel.style.left) || 0, h.width - w - 4));
    const top = Math.max(4, Math.min(parseFloat(panel.style.top) || 0, h.height - ht - 4));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }

  // The CSS places it at the bottom right the first time; from then on it
  // has a left and top of its own, so the resize corner works as expected.
  function place() {
    const h = host.getBoundingClientRect(), r = panel.getBoundingClientRect();
    panel.style.left = `${r.left - h.left}px`;
    panel.style.top = `${r.top - h.top}px`;
    panel.style.width = `${r.width}px`;
    panel.style.height = `${r.height}px`;
    panel.style.right = panel.style.bottom = "auto";
    placed = true;
  }

  function show(pane) {
    panel.hidden = !pane;
    if (!pane) return;
    if (!placed) place();
    clamp();
  }

  new ResizeObserver(clamp).observe(host);

  // Dragging by an aside's header (not its buttons).
  panel.addEventListener("pointerdown", (e) => {
    const head = e.target.closest?.(".pane-head");
    if (!head || e.button !== 0 || e.target.closest("button, input")) return;
    e.preventDefault();
    const h = host.getBoundingClientRect();
    const dx = e.clientX - panel.getBoundingClientRect().left;
    const dy = e.clientY - panel.getBoundingClientRect().top;
    head.setPointerCapture(e.pointerId);
    panel.classList.add("moving");
    const move = (ev) => {
      panel.style.left = `${ev.clientX - h.left - dx}px`;
      panel.style.top = `${ev.clientY - h.top - dy}px`;
      clamp();
    };
    const end = () => {
      panel.classList.remove("moving");
      head.removeEventListener("pointermove", move);
      head.removeEventListener("lostpointercapture", end);
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("lostpointercapture", end);
  });

  panel.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
    e.preventDefault();
    close();
  });

  // --- the selection button ---

  const button = document.createElement("button");
  button.type = "button";
  button.className = "sel-ask";
  button.hidden = true;
  document.body.append(button);
  let target = null;   // {kind, owner, text, node} for the button's click

  function hideButton() {
    button.hidden = true;
    target = null;
  }

  function check() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { hideButton(); return; }
    const range = sel.getRangeAt(0);
    const where = logOf(range.commonAncestorContainer);
    const text = sel.toString();
    if (!where || !text.trim()) { hideButton(); return; }
    const start = range.startContainer;
    target = { ...where, text, node: start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement };
    button.textContent = where.kind === "aside" ? "Insert in chat" : "Ask aside";
    button.title = where.kind === "aside"
      ? "Put the selected text, quoted, into the chat's message box"
      : "Ask a side question about the selected text: Claude sees this chat; nothing goes into it";
    // Just below the selection's last line, kept on screen.
    const rects = [...range.getClientRects()].filter((r) => r.width || r.height);
    const last = rects.at(-1) ?? range.getBoundingClientRect();
    button.hidden = false;
    const bw = button.offsetWidth, bh = button.offsetHeight;
    const logBox = where.log.getBoundingClientRect();
    let left = Math.min(last.right - bw / 2, window.innerWidth - bw - 6);
    let top = last.bottom + 6;
    if (top + bh > Math.min(logBox.bottom, window.innerHeight) - 4) top = last.top - bh - 6;
    button.style.left = `${Math.max(6, left)}px`;
    button.style.top = `${Math.max(6, top)}px`;
  }

  button.addEventListener("mousedown", (e) => e.preventDefault());   // keeps the selection
  button.addEventListener("click", () => {
    const t = target;
    hideButton();
    if (!t) return;
    if (t.kind === "aside") insert(t.owner, t.text, t.node);
    else ask(t.owner, t.text);
  });

  // After the selection settles: a mouse release, a key (Shift+arrows,
  // Mod+A); a selection made by a script (the find bar) gets no button.
  document.addEventListener("pointerup", (e) => {
    if (e.target === button) return;
    setTimeout(check);
  });
  document.addEventListener("keyup", () => setTimeout(check));
  document.addEventListener("selectionchange", () => {
    if (!button.hidden && window.getSelection()?.isCollapsed) hideButton();
  });
  document.addEventListener("scroll", hideButton, true);
  window.addEventListener("blur", hideButton);

  return { show };
}
