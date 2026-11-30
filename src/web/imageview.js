// imageview.js - the image viewer in the editor area.
//
// Two kinds of tab show it, both decided by editor.js, which owns the tabs:
//   - image tabs: a raster image (png, jpg/jpeg, gif, webp, avif, bmp, ico)
//     opens read-only, with no CodeMirror text (the tab's EditorState is an
//     empty, locked doc that stays hidden). Workspace images come from
//     nimium's `GET /workspace/<path>` route (files.nim's `readImageIn`:
//     image types only, inside the workspace), with `?v=<mtime>` so a file
//     changed on disk loads again; one dropped from the OS comes from an
//     object URL of the dropped File, which editor.js revokes on close.
//   - SVG tabs: an SVG opens as text (it is editable source), and the eye
//     button or Mod+Shift+V switches to this viewer, as Markdown tabs do to
//     their preview. It renders the tab's own text, unsaved edits included,
//     as a blob URL in an `<img>`, so no script in the SVG ever runs; the
//     viewer revokes those URLs itself (`owned`).
// The extension is the only check on the page (`isRasterImage`, the same
// list as files.nim's `ImageTypes` minus SVG); the route checks again, and
// a file that isn't really an image shows a message in the pane.
//
// Layout: `#img-view` (index.html) lies over the editor inside `#doc-host`,
// like `#md-preview`. A scroller holds a stage, sized to the zoomed image
// plus PAD on each side but never smaller than the scroller (CSS min-width
// / min-height 100%), with the image centered in it on a checkerboard (the
// image's own background, so transparent pixels show). The image opens
// fitted to the pane, never upscaled past 100% (small images show at
// 100%), and stays fitted while the pane resizes until it is zoomed.
// Above 100% a raster image is drawn with `image-rendering: pixelated`, so
// pixel art and icons stay crisp (an SVG is drawn at the zoomed size).
//
// Zoom and pan, as decided with the user (2026-11-30):
//   - Ctrl+wheel (Cmd+wheel on macOS; either key on any platform) zooms
//     around the pointer, so the point under it stays put while the image
//     is larger than the pane. A mouse notch is 15%; small deltas, as a
//     trackpad pinch sends them (Chrome turns a pinch into ctrl+wheel),
//     zoom smoothly (exp(-deltaY / 100), Chrome's own pinch scale). The
//     event is always preventDefault'ed, so Chrome's page zoom never
//     fires. Zooming across 100% stops at exactly 100%. Range: fit to
//     MAX_SCALE (3200%).
//   - A plain wheel never zooms: it scrolls the scroller natively (so Mac
//     and Linux trackpads behave as everywhere else), which pans an image
//     larger than the pane.
//   - Dragging pans (pointer capture), once the pointer moved DRAG_PX; the
//     click that ends a drag is ignored.
//   - Click / double-click. The rule: a click acts at once, and the second
//     click of a double-click always goes to fit. So a click toggles fit
//     and 100% (at the clicked point), and a double-click lands on fit:
//     from a zoom, the first click already fits and the second keeps it;
//     from fit, the first click shows 100% for a moment and the second
//     fits again. No click waits for a possible second one. Clicks on the
//     scrollbars are not clicks on the image.
//   - Keys with the focus in the viewer: Mod+0 fit, Mod+= / Mod++ zoom in,
//     Mod+- zoom out (KEY_STEP, around the middle of the pane), caught
//     before Chrome's own page zoom. Arrows and Page Up / Down scroll.
//
// `refresh(delay)` loads the source again (a changed file, the SVG text
// edited): the new image is decoded off screen and then swapped in, so the
// old one shows until then; the zoom and scroll stay when the size in
// pixels is the same, else it fits. A failed decode keeps the last good
// image under a message (an SVG half typed). editor.js keeps each tab's
// `state` while another tab shows and hands it back to `show`.
//
// The status bar (editor.js) reads `info()`: the size in pixels and the
// zoom; `onChange` fires when either changes.

import { isMod } from "./textfind.js";

export const isRasterImage = (path) => /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(path);
export const isSvg = (path) => /\.svg$/i.test(path);
export const MAX_IMAGE_SIZE = 32 * 1024 * 1024;   // files.nim's MaxImageSize

// The route for a workspace image; `mtime` makes a changed file a new URL
// (Chrome keeps decoded images per URL within the page).
export function workspaceImageUrl(rel, mtime) {
  return `/workspace/${rel.split("/").map(encodeURIComponent).join("/")}?v=${mtime}`;
}

// 240 KB, 3.4 MB (1024-based, as Explorer shows them).
export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const [n, unit] = bytes < 1048576 ? [bytes / 1024, "KB"] : [bytes / 1048576, "MB"];
  return `${n < 100 ? n.toFixed(1).replace(/\.0$/, "") : Math.round(n)} ${unit}`;
}

const PAD = 12;          // px around the image, at fit too
const MAX_SCALE = 32;    // 3200%
const NOTCH = 1.15;      // one mouse wheel notch
const KEY_STEP = 1.25;   // Mod+= / Mod+-
const DRAG_PX = 4;       // movement before a press becomes a drag

// Options:
//   pane       the #img-view element, over the editor
//   onChange() the size or zoom changed (the status bar)
export function setupImageView({ pane, onChange }) {
  const scroller = document.createElement("div");
  scroller.className = "imgview-scroll";
  scroller.tabIndex = -1;
  scroller.setAttribute("aria-label", "Image");
  const stage = document.createElement("div");
  stage.className = "imgview-stage";
  let img = newImage("");
  stage.append(img);
  scroller.append(stage);
  const msg = document.createElement("div");
  msg.className = "imgview-msg";
  msg.setAttribute("role", "status");
  msg.hidden = true;
  pane.append(scroller, msg);

  let source = null;       // {name, owned, vector, url()} while shown
  let shown = null;        // {url, owned} of the image in the page
  let loaded = false;
  let w = 0, h = 0;        // natural size
  let fitMode = true;
  let scale = 1;           // when not fitted
  let seq = 0;             // newer loads win
  let timer = 0;

  function newImage(alt) {
    const node = new Image();
    node.className = "imgview-img";
    node.draggable = false;
    node.alt = alt;
    return node;
  }

  function release(entry) {
    if (entry?.owned) URL.revokeObjectURL(entry.url);
  }

  // Fit to the pane (offsetWidth: with scrollbars, which fitting removes),
  // never above 100%.
  function fitScale() {
    if (!w || !h) return 1;
    const cw = scroller.offsetWidth - 2 * PAD, ch = scroller.offsetHeight - 2 * PAD;
    if (cw <= 0 || ch <= 0) return 1;
    return Math.min(1, cw / w, ch / h);
  }

  const current = () => (!loaded ? 1 : fitMode ? fitScale() : scale);

  // Sizes the image and stage for the current zoom. Fitted sizes round
  // down, so the image never overflows the pane by a fraction of a pixel.
  function apply() {
    if (!loaded || pane.hidden) return;
    const s = current();
    const round = fitMode ? Math.floor : Math.round;
    const dw = Math.max(1, round(w * s)), dh = Math.max(1, round(h * s));
    img.style.width = `${dw}px`;
    img.style.height = `${dh}px`;
    stage.style.width = `${dw + 2 * PAD}px`;
    stage.style.height = `${dh + 2 * PAD}px`;
    img.classList.toggle("imgview-pixelated", s > 1 && !source?.vector);
    const pannable = scroller.scrollWidth > scroller.clientWidth || scroller.scrollHeight > scroller.clientHeight;
    scroller.classList.toggle("imgview-pannable", pannable);
    scroller.classList.toggle("imgview-zoom-in", !pannable && fitMode && s < 1);
    scroller.classList.toggle("imgview-zoom-out", !pannable && !fitMode);
    onChange();
  }

  // Zooms to `target`, keeping the point at (cx, cy) (client coordinates)
  // where it is. Down to fit (which then follows the pane again).
  function zoomAt(target, cx, cy) {
    if (!loaded) return;
    const fit = fitScale(), s0 = current();
    let s = Math.min(MAX_SCALE, Math.max(fit, target));
    if ((s0 < 1 && s > 1) || (s0 > 1 && s < 1)) s = 1;   // stop at 100% on the way
    const toFit = s <= fit;
    if (toFit === fitMode && (toFit || s === scale)) return;
    const r = img.getBoundingClientRect();
    const fx = (cx - r.left) / r.width, fy = (cy - r.top) / r.height;
    fitMode = toFit;
    scale = toFit ? fit : s;
    apply();
    const r2 = img.getBoundingClientRect();
    scroller.scrollLeft += r2.left + fx * r2.width - cx;
    scroller.scrollTop += r2.top + fy * r2.height - cy;
  }

  function zoomCentered(factor) {
    const r = scroller.getBoundingClientRect();
    zoomAt(current() * factor, r.left + scroller.clientWidth / 2, r.top + scroller.clientHeight / 2);
  }

  function fit() {
    if (!loaded || fitMode) return;
    fitMode = true;
    apply();
  }

  function state() {
    return loaded ? { fit: fitMode, scale, left: scroller.scrollLeft, top: scroller.scrollTop, w, h } : null;
  }

  // A saved state, if it was for an image of this size; else fit.
  function settle(st) {
    if (st && st.w === w && st.h === h) {
      fitMode = st.fit;
      scale = st.scale;
      apply();
      scroller.scrollLeft = st.left;
      scroller.scrollTop = st.top;
    } else {
      fitMode = true;
      apply();
    }
  }

  function showMessage(text) {
    msg.textContent = text;
    msg.hidden = !text;
  }

  // Loads `source.url()`, decoded before it replaces what shows. `st`: the
  // state to restore (null: fit, unless `keep` and the size is the same).
  async function load(st = null, keep = false) {
    clearTimeout(timer);
    timer = 0;
    if (!source) return;
    const my = ++seq;
    const entry = { url: source.url(), owned: source.owned };
    const next = newImage(source.name);
    next.src = entry.url;
    try {
      await next.decode();
    } catch {
      if (my !== seq) { release(entry); return; }
      release(entry);
      showMessage(loaded
        ? `Can't render ${source.name} as it is now; showing the last version that worked.`
        : `Can't show ${source.name}: the browser can't read it as an image.`);
      onChange();
      return;
    }
    if (my !== seq) { release(entry); return; }
    const before = keep ? state() : st;
    img.replaceWith(next);
    img = next;
    release(shown);
    shown = entry;
    // An SVG with no width or height has no natural size: the browser's
    // default object size, 300 x 150.
    w = next.naturalWidth || 300;
    h = next.naturalHeight || 150;
    loaded = true;
    showMessage("");
    settle(before);
  }

  scroller.addEventListener("wheel", (e) => {
    if (!e.ctrlKey && !e.metaKey) return;   // plain wheel: native scrolling
    e.preventDefault();                     // never Chrome's page zoom
    const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
    if (!dy) return;
    const factor = Math.abs(dy) >= 40
      ? NOTCH ** (-Math.sign(dy) * Math.min(3, Math.max(1, Math.round(Math.abs(dy) / 100))))
      : Math.exp(-dy / 100);
    zoomAt(current() * factor, e.clientX, e.clientY);
  }, { passive: false });

  // True for a pointer over the scroller's scrollbars.
  function onScrollbar(e) {
    const r = scroller.getBoundingClientRect();
    return e.clientX - r.left >= scroller.clientWidth || e.clientY - r.top >= scroller.clientHeight;
  }

  let press = null;        // {id, x, y, left, top} while the button is down
  let dragged = false;     // the press moved: its click doesn't count

  scroller.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !e.isPrimary || onScrollbar(e)) return;
    dragged = false;
    scroller.focus({ preventScroll: true });
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
    scroller.setPointerCapture(e.pointerId);
    e.preventDefault();   // no text selection, no native image drag
  });
  scroller.addEventListener("pointermove", (e) => {
    if (!press || e.pointerId !== press.id) return;
    const dx = e.clientX - press.x, dy = e.clientY - press.y;
    if (!dragged && Math.hypot(dx, dy) < DRAG_PX) return;
    dragged = true;
    scroller.classList.add("imgview-dragging");
    scroller.scrollLeft = press.left - dx;
    scroller.scrollTop = press.top - dy;
  });
  const endPress = (e) => {
    if (!press || e.pointerId !== press.id) return;
    press = null;
    scroller.classList.remove("imgview-dragging");
  };
  scroller.addEventListener("pointerup", endPress);
  scroller.addEventListener("pointercancel", endPress);

  scroller.addEventListener("click", (e) => {
    if (dragged) { dragged = false; return; }
    if (e.button !== 0 || !loaded || onScrollbar(e)) return;
    if (e.detail >= 2 || !fitMode) fit();
    else zoomAt(1, e.clientX, e.clientY);
  });

  scroller.addEventListener("keydown", (e) => {
    if (!isMod(e) || e.altKey) return;
    if (e.key === "0") fit();
    else if (e.key === "=" || e.key === "+") zoomCentered(KEY_STEP);
    else if (e.key === "-" || e.key === "_") zoomCentered(1 / KEY_STEP);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  new ResizeObserver(() => apply()).observe(scroller);

  return {
    // Shows `src`: {name, url() (a new URL each call for an owned one),
    // owned (revoke its URLs when done with them), vector (an SVG: never
    // pixelated)}; `st` is a saved `state`.
    show(src, st = null) {
      source = src;
      pane.hidden = false;
      seq++;
      loaded = false;
      w = h = 0;
      img.removeAttribute("src");
      img.style.width = img.style.height = stage.style.width = stage.style.height = "";
      scroller.className = "imgview-scroll";
      showMessage("");
      load(st);
    },
    // Loads the source again after `delay` ms (several calls meanwhile make
    // one load), keeping the zoom if the size didn't change.
    refresh(delay = 0) {
      if (!source) return;
      clearTimeout(timer);
      timer = setTimeout(() => load(null, true), delay);
    },
    hide() {
      clearTimeout(timer);
      timer = 0;
      seq++;
      source = null;
      loaded = false;
      pane.hidden = true;
      img.removeAttribute("src");
      release(shown);
      shown = null;
      showMessage("");
    },
    get state() { return state(); },
    // {width, height, scale} of the image shown, null while none is.
    info() { return loaded ? { width: w, height: h, scale: current() } : null; },
    focus() { scroller.focus({ preventScroll: true }); },
  };
}
