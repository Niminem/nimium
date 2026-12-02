// tabdrag.js - drag a tab along its bar to move it, for the editor's tab bar
// (editor.js) and the chat's (app.js, through a dynamic import).
//
// Pointer events, not the browser's drag and drop: the tree, the editor and
// the chat's message box all react to HTML drags (references, files from the
// OS), and a tab being moved must not light them up or drop into them. A
// tab moves only within its own bar.
//
// A press on a tab starts nothing until the pointer has moved DRAG_PX, so a
// click still just switches tabs and a double-click still pins the preview
// tab. While dragging, a thin line (the `tabdrag-before` / `tabdrag-after`
// class on a tab) shows where it will land, and the bar scrolls by itself
// when the pointer is near its ends. Escape, a lost pointer or a drop where
// it already was changes nothing. On a drop the tab is moved in the DOM and
// `onMove(tab)` is called; the bar's owner brings its own order (the `docs`
// or `chats` Map) in line with the DOM and activates the tab. The click
// that ends a drag doesn't reach the tab.
//
// `fixedEnd()`: a tab that must stay last (the editor's preview tab), or
// null. Other tabs dropped past it land just before it. That tab itself may
// be dragged anywhere; editor.js pins it when it moves.

const DRAG_PX = 5;          // how far the pointer moves before a press becomes a drag
const EDGE_PX = 32;         // near the bar's ends, it scrolls ...
const SCROLL_STEP = 10;     // ... this many pixels a frame

export function setupTabDrag(bar, { selector, fixedEnd = () => null, onMove }) {
  let press = null;   // {tab, pointerId, x}: a press that may become a drag
  let drag = null;    // {tab, before, x, scroll, frame}: the drag under way
  let swallowClick = false;

  const tabs = () => [...bar.children].filter((c) => c.matches(selector));

  function showLine(before) {
    for (const t of bar.querySelectorAll(".tabdrag-before, .tabdrag-after")) {
      t.classList.remove("tabdrag-before", "tabdrag-after");
    }
    if (before === undefined) return;
    if (before) before.classList.add("tabdrag-before");
    else tabs().at(-1)?.classList.add("tabdrag-after");
  }

  // Where the dragged tab would go: the tab to put it before, null for the
  // end, or undefined when it would stay where it is.
  function target(x) {
    const all = tabs();
    let before = all.find((t) => {
      const r = t.getBoundingClientRect();
      return x < r.left + r.width / 2;
    }) ?? null;
    const end = fixedEnd();
    if (end && end !== drag.tab && (before === null || all.indexOf(before) > all.indexOf(end))) before = end;
    if (before === drag.tab || before === drag.tab.nextElementSibling ||
        (before === null && all.at(-1) === drag.tab)) return undefined;
    return before;
  }

  function update() {
    drag.before = target(drag.x);
    showLine(drag.before);
  }

  // Scrolls the bar while the pointer is near one of its ends.
  function autoScroll() {
    drag.frame = 0;
    if (!drag.scroll) return;
    const before = bar.scrollLeft;
    bar.scrollLeft += drag.scroll;
    if (bar.scrollLeft === before) return;
    update();
    drag.frame = requestAnimationFrame(autoScroll);
  }

  function start(e) {
    drag = { tab: press.tab, before: undefined, x: e.clientX, scroll: 0, frame: 0 };
    drag.tab.classList.add("tabdrag-moving");
    document.body.classList.add("tabdrag-dragging");
    window.addEventListener("keydown", onKey, true);
  }

  function finish(drop) {
    const d = drag, p = press;
    press = null;
    drag = null;
    if (p && bar.hasPointerCapture(p.pointerId)) bar.releasePointerCapture(p.pointerId);
    if (!d) return;
    const tab = d.tab;
    if (d.frame) cancelAnimationFrame(d.frame);
    showLine(undefined);
    d.tab.classList.remove("tabdrag-moving");
    document.body.classList.remove("tabdrag-dragging");
    window.removeEventListener("keydown", onKey, true);
    swallowClick = true;
    setTimeout(() => { swallowClick = false; });
    if (drop && d.before !== undefined && tab.isConnected && d.before?.isConnected !== false) {
      bar.insertBefore(tab, d.before);
      onMove(tab);
    }
  }

  function onKey(e) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    finish(false);
  }

  bar.addEventListener("pointerdown", (e) => {
    press = null;   // an earlier press whose release happened outside the bar
    if (e.button !== 0 || drag) return;
    const tab = e.target.closest(selector);
    if (!tab || tab.parentElement !== bar) return;
    const inner = e.target.closest("button, .close");   // the tab's own buttons keep their clicks
    if (inner && inner !== tab) return;
    press = { tab, pointerId: e.pointerId, x: e.clientX };
  });

  bar.addEventListener("pointermove", (e) => {
    if (!press || e.pointerId !== press.pointerId) return;
    if (!drag) {
      if (!(e.buttons & 1)) { press = null; return; }
      if (Math.abs(e.clientX - press.x) < DRAG_PX) return;
      bar.setPointerCapture(e.pointerId);
      start(e);
    }
    drag.x = e.clientX;
    const r = bar.getBoundingClientRect();
    drag.scroll = e.clientX < r.left + EDGE_PX ? -SCROLL_STEP : e.clientX > r.right - EDGE_PX ? SCROLL_STEP : 0;
    update();
    if (drag.scroll && !drag.frame) drag.frame = requestAnimationFrame(autoScroll);
  });

  bar.addEventListener("pointerup", (e) => {
    if (press && e.pointerId === press.pointerId) finish(true);
  });
  bar.addEventListener("pointercancel", () => finish(false));
  bar.addEventListener("lostpointercapture", () => { if (drag) finish(false); });

  // The click that ends a drag would activate whatever tab is under the pointer.
  bar.addEventListener("click", (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);
}
