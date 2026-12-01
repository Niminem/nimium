// diagrams.js - Mermaid diagrams, drawn in a sandbox and shown as images.
//
// markdown.js marks each ```` ```mermaid ```` block (`pre[data-diagram=
// "mermaid"]`, shown as plain code); `DiagramSet.apply(root)` swaps the
// drawings in. It knows nothing of the editor or the preview: mdpreview.js
// uses one DiagramSet, and each chat (app.js) another for Claude's replies.
//
// The sandbox. Mermaid has had XSS bugs, and a diagram can carry `click`
// callbacks, links, HTML in labels and `%%{init}%%` directives, so it never
// runs in the page. One hidden `<iframe sandbox="allow-scripts">` (never
// `allow-same-origin`, so its origin is opaque and it can't touch the page,
// its storage or Neel's socket) is made on the first diagram. Its document
// is `srcdoc` with a CSP of `default-src 'none'`: nothing in it can load
// anything (images, fonts, fetches), only its own inline script runs.
// Mermaid's script can't come from a `<script src>` there: Neel refuses a
// frame's request from an opaque origin (`Sec-Fetch-Site: cross-site`). So
// the page fetches `vendor/mermaid.js` (made by tools/mermaid) itself, the
// first time a diagram needs drawing and never before, and posts its text
// to the frame, which runs it as an inline script. The frame then draws on
// request, one diagram at a time: {id, source} in, {id, svg, width, height}
// or {id, error} out. Answers count only from that frame's window and for
// the id asked; even so they are treated as hostile (a diagram that broke
// out of Mermaid would run in the frame): the SVG is only ever shown as an
// image, the error only as text, the sizes are checked numbers. A frame
// that loads a second document (it navigated itself) or takes longer than
// DRAW_TIMEOUT_MS is removed; the next diagram makes a new one.
//
// Mermaid's config: `securityLevel: "strict"` (no click callbacks, links
// sanitized), which a diagram's `%%{init}%%` can't change (Mermaid keeps
// `securityLevel`, `maxTextSize`, `maxEdges` and `secure` itself out of a
// directive's reach); a dark theme in Nimium's colors (style.css); plain
// SVG text labels (`htmlLabels: false`), so drawings don't depend on
// `<foreignObject>`. Mermaid's own limits stay (50,000 characters, 500
// edges): past them the diagram is an error.
//
// Showing it: the SVG text becomes a Blob in an `<img>` (as imageview.js
// shows SVG tabs), so nothing in it runs or loads. The frame gives the SVG
// its viewBox's width and height, so the image fits the preview's width
// and is never drawn larger than Mermaid made it. A diagram Mermaid can't
// parse stays as its code block with Mermaid's message under it.
//
// DiagramSet keeps drawings by source text: an unchanged diagram is shown
// at once on the next render, and only new or changed ones go to the
// sandbox. Until a drawing arrives the block shows as code, or, when the
// render has as many diagrams as the one before, the previous drawing in
// that place, dimmed. A drawing arriving later is swapped in through
// `around(oldEl, swap)`, so the caller can keep its scroll position. Blob
// URLs are revoked when their drawing drops out of the cache (the drawings
// of the last render plus the KEEP most recent others); an image already
// shown keeps its pixels after that.

const LIB_URL = "/vendor/mermaid.js";
const DRAW_TIMEOUT_MS = 20000;
const KEEP = 30;
const MAX_SIZE = 100000;   // px, either side of a drawing

// Nimium's colors (style.css). Mermaid needs real colors, not var(...).
const CONFIG = {
  startOnLoad: false,
  securityLevel: "strict",
  suppressErrorRendering: true,
  htmlLabels: false,
  flowchart: { htmlLabels: false },
  // Mermaid 11.17 leaves a mind map's root label uncentered without HTML labels.
  themeCSS: ".mindmap-node.section-root text { text-anchor: middle; }",
  theme: "base",
  darkMode: true,
  fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  themeVariables: {
    darkMode: true,
    background: "#16181d",
    fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    fontSize: "14px",
    primaryColor: "#23272f",
    primaryTextColor: "#d7dae0",
    primaryBorderColor: "#5b6270",
    secondaryColor: "#2c2a22",
    secondaryTextColor: "#d7dae0",
    secondaryBorderColor: "#7a6a3c",
    tertiaryColor: "#1d2027",
    tertiaryTextColor: "#d7dae0",
    tertiaryBorderColor: "#3a404b",
    lineColor: "#9aa1ad",
    textColor: "#d7dae0",
    mainBkg: "#23272f",
    nodeBorder: "#5b6270",
    clusterBkg: "#1d2027",
    clusterBorder: "#3a404b",
    titleColor: "#d7dae0",
    edgeLabelBackground: "#1d2027",
    noteBkgColor: "#3b3524",
    noteTextColor: "#d7dae0",
    noteBorderColor: "#7a6a3c",
    actorBkg: "#23272f",
    actorBorder: "#5b6270",
    actorTextColor: "#d7dae0",
    actorLineColor: "#5b6270",
    signalColor: "#c3c8d2",
    signalTextColor: "#d7dae0",
    labelBoxBkgColor: "#23272f",
    labelBoxBorderColor: "#5b6270",
    labelTextColor: "#d7dae0",
    loopTextColor: "#d7dae0",
    activationBkgColor: "#2e333d",
    activationBorderColor: "#7f8794",
    sequenceNumberColor: "#16181d",
    errorBkgColor: "#2a1d20",
    errorTextColor: "#e5727a",
    // Pie slices and git branches: the editor's syntax colors, dark text on them
    pie1: "#e3b341", pie2: "#8fb3e8", pie3: "#9ccc8a", pie4: "#f29e74",
    pie5: "#c99be0", pie6: "#7fd0d0", pie7: "#e5727a", pie8: "#c3e08d",
    pie9: "#8fae9b", pie10: "#e0a26f", pie11: "#c3c8d2", pie12: "#d9a943",
    pieOpacity: "0.9",
    pieStrokeColor: "#16181d",
    pieStrokeWidth: "1px",
    pieOuterStrokeColor: "#5b6270",
    pieOuterStrokeWidth: "1px",
    pieSectionTextColor: "#16181d",
    pieTitleTextColor: "#d7dae0",
    pieLegendTextColor: "#d7dae0",
    git0: "#e3b341", git1: "#8fb3e8", git2: "#9ccc8a", git3: "#f29e74",
    git4: "#c99be0", git5: "#7fd0d0", git6: "#e5727a", git7: "#c3e08d",
    gitBranchLabel0: "#16181d", gitBranchLabel1: "#16181d", gitBranchLabel2: "#16181d",
    gitBranchLabel3: "#16181d", gitBranchLabel4: "#16181d", gitBranchLabel5: "#16181d",
    gitBranchLabel6: "#16181d", gitBranchLabel7: "#16181d",
    commitLabelColor: "#d7dae0",
    commitLabelBackground: "#23272f",
    // Mind maps, timelines, journeys: the same colors
    cScale0: "#e3b341", cScale1: "#8fb3e8", cScale2: "#9ccc8a", cScale3: "#f29e74",
    cScale4: "#c99be0", cScale5: "#7fd0d0", cScale6: "#e5727a", cScale7: "#c3e08d",
    cScale8: "#8fae9b", cScale9: "#e0a26f", cScale10: "#c3c8d2", cScale11: "#d9a943",
    cScaleLabel0: "#16181d", cScaleLabel1: "#16181d", cScaleLabel2: "#16181d", cScaleLabel3: "#16181d",
    cScaleLabel4: "#16181d", cScaleLabel5: "#16181d", cScaleLabel6: "#16181d", cScaleLabel7: "#16181d",
    cScaleLabel8: "#16181d", cScaleLabel9: "#16181d", cScaleLabel10: "#16181d", cScaleLabel11: "#16181d",
    // Gantt charts
    sectionBkgColor: "#1d2027",
    sectionBkgColor2: "#1d2027",
    altSectionBkgColor: "#16181d",
    gridColor: "#2e333d",
    todayLineColor: "#e5727a",
    taskBkgColor: "#8fb3e8",
    taskBorderColor: "#5b6270",
    taskTextColor: "#16181d",
    taskTextDarkColor: "#16181d",
    taskTextLightColor: "#d7dae0",
    taskTextOutsideColor: "#d7dae0",
    taskTextClickableColor: "#e3b341",
    activeTaskBkgColor: "#e3b341",
    activeTaskBorderColor: "#7a6a3c",
    doneTaskBkgColor: "#5b6270",
    doneTaskBorderColor: "#7f8794",
    critBkgColor: "#e5727a",
    critBorderColor: "#a04a50",
  },
};

// The frame's document. Its script loads Mermaid from the text the page
// posts, then draws. It only answers its parent.
const FRAME_SCRIPT = `"use strict";
const send = (m) => parent.postMessage(m, "*");
let ready = false, loadError = "";
addEventListener("error", (e) => { loadError = String(e.message || "error"); });
const text = (err) => String((err && err.message) || err || "error").slice(0, 4000);

// Mermaid's SVG is 100% wide with a max-width; an image needs its own size.
// Parsed into a <template> (inert: nothing loads, no handler runs) and
// written out as XML, which an image needs.
function sized(svg) {
  const t = document.createElement("template");
  t.innerHTML = svg;
  const root = t.content.firstElementChild;
  if (!root || root.localName !== "svg") throw new Error("Mermaid's drawing isn't SVG");
  const vb = (root.getAttribute("viewBox") || "").trim().split(/[\\s,]+/).map(Number);
  const width = Math.ceil(vb[2]), height = Math.ceil(vb[3]);
  if (!(width > 0 && height > 0)) throw new Error("Mermaid's drawing has no size");
  root.setAttribute("width", width);
  root.setAttribute("height", height);
  root.style.removeProperty("max-width");
  return { svg: new XMLSerializer().serializeToString(root), width, height };
}

addEventListener("message", async (e) => {
  if (e.source !== parent || !e.data || typeof e.data !== "object") return;
  const m = e.data;
  if (m.type === "load" && !ready) {
    try {
      const s = document.createElement("script");
      s.textContent = m.code;
      document.head.append(s);
      if (typeof mermaid === "undefined") throw new Error(loadError || "Mermaid didn't load");
      mermaid.initialize(m.config);
      ready = true;
      send({ type: "ready" });
    } catch (err) {
      send({ type: "failed", error: text(err) });
    }
  } else if (m.type === "draw" && ready) {
    try {
      const { svg } = await mermaid.render("d" + m.id, String(m.source));
      send({ type: "drawn", id: m.id, ...sized(svg) });
    } catch (err) {
      send({ type: "drawn", id: m.id, error: text(err) });
    } finally {
      document.body.replaceChildren();
    }
  }
});
send({ type: "hello" });`;

const FRAME_HTML = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
</head><body><script>${FRAME_SCRIPT}</script></body></html>`;

// --- the sandbox (one per page) ----------------------------------------------

const CANCELLED = new Error("cancelled");

let frame = null;      // {el, ready: Promise, onReady, onFail, answer}
const queue = [];      // {source, wanted, resolve, reject}
let busy = false;
let lastId = 0;

window.addEventListener("message", (e) => {
  if (!frame || e.source !== frame.el.contentWindow) return;
  const m = e.data;
  if (!m || typeof m !== "object") return;
  if (m.type === "hello") frame.onHello();
  else if (m.type === "ready") frame.onReady();
  else if (m.type === "failed") frame.onFail(new Error(`Mermaid didn't start: ${String(m.error)}`));
  else if (m.type === "drawn") frame.answer?.(m);
});

function dropFrame(f, why) {
  if (frame !== f) return;
  frame = null;
  f.el.remove();
  f.onFail(new Error(why));
  f.answer?.({ id: f.asked, error: why });
}

function startFrame() {
  const el = document.createElement("iframe");
  el.className = "diagram-sandbox";
  el.setAttribute("sandbox", "allow-scripts");
  el.setAttribute("aria-hidden", "true");
  el.tabIndex = -1;
  el.title = "Diagram sandbox";
  el.srcdoc = FRAME_HTML;
  const f = { el, answer: null, asked: 0 };
  const code = fetch(LIB_URL).then((r) => {
    if (!r.ok) throw new Error(`Couldn't load Mermaid (${r.status})`);
    return r.text();
  });
  code.catch(() => {});
  f.ready = new Promise((resolve, reject) => {
    f.onReady = resolve;
    f.onFail = reject;
  });
  f.ready.catch(() => {});
  f.onHello = () => {
    code.then(
      (text) => el.contentWindow?.postMessage({ type: "load", code: text, config: CONFIG }, "*"),
      (err) => dropFrame(f, err.message));
  };
  // srcdoc loads once; another load is the frame navigating itself.
  let loads = 0;
  el.addEventListener("load", () => { if (++loads > 1) dropFrame(f, "The diagram sandbox navigated away"); });
  frame = f;
  document.body.append(el);
  return f;
}

function checked(m, id) {
  if (m.id !== id) return { error: "Mermaid answered for another diagram" };
  if (typeof m.error === "string") return { error: m.error.slice(0, 4000) || "Mermaid couldn't draw this" };
  const { svg, width, height } = m;
  if (typeof svg !== "string" || !(width > 0 && width <= MAX_SIZE) || !(height > 0 && height <= MAX_SIZE)) {
    return { error: "Mermaid's answer was malformed" };
  }
  return { svg, width: Math.round(width), height: Math.round(height) };
}

async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const job = queue.shift();
    if (!job.wanted()) { job.reject(CANCELLED); continue; }
    const f = frame ?? startFrame();
    try {
      await f.ready;
    } catch (err) {
      dropFrame(f, err.message);
      job.reject(err);
      continue;
    }
    const id = ++lastId;
    const answer = await new Promise((resolve) => {
      const timer = setTimeout(() => dropFrame(f, "Mermaid took too long on this diagram"), DRAW_TIMEOUT_MS);
      f.asked = id;
      f.answer = (m) => {
        if (m.id !== id) return;
        clearTimeout(timer);
        f.answer = null;
        resolve(checked(m, id));
      };
      f.el.contentWindow.postMessage({ type: "draw", id, source: job.source }, "*");
    });
    if (answer.error) job.reject(new Error(answer.error));
    else job.resolve(answer);
  }
  busy = false;
}

// Draws one diagram: {svg, width, height}, or an Error with Mermaid's
// message. `wanted()` is asked again just before it is drawn; false
// rejects with CANCELLED.
function drawMermaid(source, wanted) {
  return new Promise((resolve, reject) => {
    queue.push({ source, wanted, resolve, reject });
    pump();
  });
}

// --- DiagramSet ---------------------------------------------------------------

function copyLines(from, to) {
  if (from.dataset.line) to.dataset.line = from.dataset.line;
  if (from.dataset.end) to.dataset.end = from.dataset.end;
  return to;
}

// One view's drawings (the preview, a chat). `around(oldEl, swap)` wraps a
// drawing swapped in after `apply` returned; it must call `swap()`.
// `stale: false` never shows the previous render's drawing in a pending
// block's place (the chat applies to its whole log, whose blocks are
// different diagrams from one call to the next).
export class DiagramSet {
  constructor({ around = (_, swap) => swap(), stale = true } = {}) {
    this.around = around;
    this.stale = stale;
    this.entries = new Map();   // source -> {state: pending|done|error, url, width, height, message}
    this.blocks = [];           // the last apply's: {source, pre, el (what shows now)}
  }

  // Swaps the drawings that are ready into `root`'s mermaid blocks and
  // starts the others. Blocks already shown with their error are left
  // alone, so `root` may hold earlier applies' results (the chat's log).
  apply(root) {
    const prev = this.blocks;
    const pres = [...root.querySelectorAll('pre[data-diagram="mermaid"]')]
      .filter((pre) => !pre.parentElement?.classList.contains("md-diagram-failed"));
    this.blocks = pres.map((pre) => ({ source: pre.textContent, pre, el: pre }));
    this.blocks.forEach((block, i) => {
      let entry = this.entries.get(block.source);
      if (entry) {
        this.entries.delete(block.source);   // most recent last
        this.entries.set(block.source, entry);
      } else {
        entry = this.start(block.source);
      }
      if (entry.state !== "pending") this.place(block, this.nodeFor(entry, block.pre));
      else if (this.stale && prev.length === pres.length) {
        const old = this.entries.get(prev[i].source);
        if (old?.state === "done") this.place(block, this.nodeFor(old, block.pre, true));
      }
    });
    this.prune();
  }

  start(source) {
    const entry = { state: "pending" };
    this.entries.set(source, entry);
    const mine = () => this.entries.get(source) === entry;
    drawMermaid(source, () => mine() && this.blocks.some((b) => b.source === source)).then(
      ({ svg, width, height }) => {
        if (!mine()) return;
        entry.state = "done";
        entry.url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        entry.width = width;
        entry.height = height;
        this.arrived(source, entry);
      },
      (err) => {
        if (!mine()) return;
        if (err === CANCELLED) { this.entries.delete(source); return; }
        entry.state = "error";
        entry.message = err.message;
        this.arrived(source, entry);
      });
    return entry;
  }

  arrived(source, entry) {
    for (const block of this.blocks) {
      if (block.source !== source || !block.el.isConnected) continue;
      this.around(block.el, () => this.place(block, this.nodeFor(entry, block.pre)));
    }
  }

  place(block, node) {
    if (node === block.el) return;
    block.el.replaceWith(node);
    block.el = node;
  }

  // A drawing (`stale`: dimmed, until the new one arrives), or the code
  // block with Mermaid's message.
  nodeFor(entry, pre, stale = false) {
    if (entry.state === "done") {
      const fig = copyLines(pre, document.createElement("div"));
      fig.className = stale ? "md-diagram md-diagram-stale" : "md-diagram";
      const img = document.createElement("img");
      img.className = "md-diagram-img";
      img.alt = "Mermaid diagram";
      img.width = entry.width;
      img.height = entry.height;
      img.draggable = false;
      img.src = entry.url;
      fig.append(img);
      return fig;
    }
    const box = copyLines(pre, document.createElement("div"));
    box.className = "md-diagram-failed";
    const msg = document.createElement("div");
    msg.className = "md-diagram-error";
    msg.textContent = entry.message;
    box.append(pre.cloneNode(true), msg);
    return box;
  }

  // Keeps the last apply's drawings and the KEEP most recent others.
  prune() {
    const current = new Set(this.blocks.map((b) => b.source));
    let extra = this.entries.size - current.size - KEEP;
    for (const [source, entry] of this.entries) {
      if (extra <= 0) break;
      if (current.has(source)) continue;
      if (entry.url) URL.revokeObjectURL(entry.url);
      this.entries.delete(source);
      extra--;
    }
  }
}
