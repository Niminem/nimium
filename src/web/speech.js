// speech.js - read aloud: Claude's replies spoken by the browser.
//
// Decided 2026-12-03 (docs/chat.md "Voice"). Each finished text block of a
// reply has a speaker icon (`.chat-speak`, made and placed by app.js, which
// calls `toggle` on a click and `decorate` when it draws one). Speaking reads
// that one text block. One reply speaks at a time, across all chats: a
// second click on its icon stops it, a click on another reply's switches,
// and Stop in the voice bar stops it.
//
// Plain or Haiku (`isPlain`): decided on the drawn reply, not its Markdown,
// at once and for free. A reply with no code block, diagram or table, at
// most 3 code spans that aren't paths and at most 2,000 characters of text
// is read at once, lightly cleaned (`plainUnits`): each heading, paragraph,
// list item and quote is its own sentence(s); a path is said as its file
// name with its line ("review.nim, line 142"); a link as its text, a bare
// URL as "a link"; emoji are dropped. Anything else goes to Haiku first
// (`neel.haikuSpeak`, nimium/haiku.nim), which rewrites it for speaking;
// its text streams in, goes through the same clean-up (`cleanText`) and is
// spoken sentence by sentence as it comes. If Haiku fails before its first
// words (not installed, signed out, a timeout), the plain clean-up reads the
// reply anyway, saying "A code block." and "A table." where those are.
//
// Speaking (`Reader`): `speechSynthesis`, one sentence at a time
// (`Intl.Segmenter`; a sentence over MAX_SENTENCE characters is split at a
// `;` or `,`), the next from the previous one's `end`. The current
// utterance is kept referenced (Chrome can drop the events of one that was
// garbage-collected) and watched: a voice that never ends a sentence is
// moved past after its length's worth of time (`watchdogMs`). Each
// utterance carries the reader's turn number, so the events of a
// cancelled one are ignored.
//
// Chrome refuses `speak()` until the page has had a click (`not-allowed`);
// a click on the icon is one, and it lasts for the page's life, so Haiku's
// delay doesn't matter. A refusal still stops the reading with a notice.
//
// Following the reply. The reading is keyed by its reply's transcript uuid
// (`data-uuid`), else by its node: a reply drawn again (a tab switch, Load
// earlier, a re-render) shows its icon as speaking again (`decorate`).
// Reading goes on through chat switches; closing the chat's tab stops it
// (`stopFor`), and a page reload stops it by itself (app.js cancels the
// server's calls when the page loads).
//
// The voice bar ("Reading aloud · Stop · <voice> ▾ · 1×") is a slim strip
// above each chat's message box (`attachBar`, asides have none), shown
// while a reply is read or prepared. Its voice button and its speed open a
// popover: the voices in the page's language first, the others folded
// under "Other languages", online voices marked (their text goes to the
// voice's provider, Google's in Chrome), and the speed. The default is the
// system's default voice, which is local. The choice is kept per workspace
// in `.nimium/voice.json` (`neel.loadVoice` / `saveVoice`); a saved voice
// this browser doesn't have falls back to the default.
//
// Exports `setupSpeech({haikuCall, notice})`, which returns {toggle,
// decorate, stopFor, attachBar}. `haikuCall(start, onText)` is app.js's:
// it starts a call with an id, routes its `haikuText` pushes to `onText`
// and returns {done, cancel}; it shows the Claude banner itself when
// Claude Code is missing or signed out.

const MAX_PLAIN_CHARS = 2000;
const MAX_CODE_SPANS = 3;
const MAX_SENTENCE = 250;
const MAX_HAIKU_CHARS = 30_000;   // haiku.nim's MaxSpeakChars
const RATES = [0.8, 1, 1.25, 1.5, 2];

const EMOJI = /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*|️|⃣/gu;
const PATH_LIKE = /^(?:[a-z]:[\\/]|~[\\/]|\.{0,2}[\\/])?[\p{L}\p{N}_.\-+@ ]*(?:[\\/][\p{L}\p{N}_.\-+@ ]*)*(?:\.\p{L}[\p{L}\p{N}]{0,9}|[\\/])(?::\d+(?:[:-]\d+)?)?$/u;
const PATH_IN_TEXT = /(?:[a-z]:[\\/]|~[\\/])?(?:[\p{L}\p{N}_.\-+@]+[\\/])+[\p{L}\p{N}_.\-+@]*\.\p{L}[\p{L}\p{N}]{0,9}(?::\d+(?:[:-]\d+)?)?/giu;

// --- what to say -------------------------------------------------------------------

// "src/nimium/review.nim:142" -> "review.nim, line 142"; ":12-30" -> lines
// 12 to 30; a folder ("src/web/") -> "web".
export function spokenPath(p) {
  const m = /:(\d+)(?:([:-])(\d+))?$/.exec(p);
  let path = m ? p.slice(0, m.index) : p;
  path = path.replace(/[\\/]+$/, "");
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1) || path;
  if (!m) return name;
  if (m[2] === "-" && m[3] !== m[1]) return `${name}, lines ${m[1]} to ${m[3]}`;
  return `${name}, line ${m[1]}`;
}

const isPathText = (s) => {
  const t = s.trim();
  return t.length > 0 && t.length < 400 && !/\s{2}/.test(t) && PATH_LIKE.test(t) &&
    (/[\\/]/.test(t) || /\.\p{L}[\p{L}\p{N}]{0,9}(?::\d+(?:[:-]\d+)?)?$/u.test(t));
};

// A code span that is a path: linked by app.js (`a.md-link` around it) or
// shaped like one.
function isPathCode(code) {
  return !!code.closest("a.md-link[data-md-href]") || isPathText(code.textContent);
}

// Whether a drawn reply is read at once (see the header).
export function isPlain(node) {
  if (node.querySelector("pre, table, .md-diagram, .md-diagram-failed, .chat-code")) return false;
  let spans = 0;
  for (const code of node.querySelectorAll("code")) {
    if (!isPathCode(code) && ++spans > MAX_CODE_SPANS) return false;
  }
  return visibleText(node).length <= MAX_PLAIN_CHARS;
}

function visibleText(node) {
  let n = 0, out = "";
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
    acceptNode: (t) => t.parentElement.closest(".reply-acts, .chat-copy, button")
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  while (walker.nextNode() && n <= MAX_PLAIN_CHARS + 1) { out += walker.currentNode.data; n = out.length; }
  return out;
}

// Text for speaking from a piece of plain text (Haiku's output, a text
// node): no Markdown marks, no emoji, paths as their file names.
export function cleanText(s) {
  return s
    .replace(/```[^\n]*/g, " ")
    .replace(/`+/g, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, "")
    .replace(/\*\*|__|~~/g, "")
    .replace(/(^|[\s(])[*_](\S[^*_\n]*?)[*_](?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/https?:\/\/\S*[^\s).,;:!?'"]/gi, "a link")
    .replace(PATH_IN_TEXT, (p) => spokenPath(p))
    .replace(EMOJI, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ ([.,;:!?])/g, "$1");
}

// The spoken text of an inline element: paths as file names, links as
// their text, bare URLs as "a link", emoji dropped.
function inlineText(el) {
  let out = "";
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) { out += n.data.replace(EMOJI, ""); continue; }
    if (n.nodeType !== Node.ELEMENT_NODE) continue;
    if (n.matches(".reply-acts, .chat-copy, button, input, img, .md-diagram")) continue;
    if (n.tagName === "BR") { out += " "; continue; }
    if (n.matches("a.md-link[data-md-href]")) { out += " " + spokenPath(n.dataset.mdHref) + " "; continue; }
    if (n.tagName === "A") {
      const text = n.textContent.trim();
      const href = n.getAttribute("href") ?? "";
      out += !text || text === href || /^(?:https?:\/\/|www\.)/i.test(text) ? " a link " : inlineText(n);
      continue;
    }
    if (n.matches("code")) {
      const t = n.textContent;
      out += isPathText(t) ? " " + spokenPath(t.trim()) + " " : t;
      continue;
    }
    out += inlineText(n);
  }
  return out;
}

const BLOCK = "P, H1, H2, H3, H4, H5, H6, UL, OL, LI, BLOCKQUOTE, PRE, TABLE, HR, DIV, DETAILS, SUMMARY, DL, DT, DD, FIGURE";

// A heading or a list item without its own end still ends a sentence.
function unit(text) {
  const t = text.replace(/\s+/g, " ").replace(/ ([.,;:!?])/g, "$1").trim();
  if (!t) return "";
  return /[.!?:;…]["')\]]?$/.test(t) ? t : t + ".";
}

// The plain clean-up (see the header): the reply as units of speech, one
// per block. `withCode`: say "A code block." / "A table." where those are
// (Haiku failed), else they are skipped (a plain reply has none).
export function plainUnits(root, withCode = false) {
  const out = [];
  const walk = (el) => {
    let inline = null;   // inline content of a mixed element (a list item's text)
    const flush = () => { if (inline !== null) { out.push(unit(inline)); inline = null; } };
    for (const n of el.childNodes) {
      if (n.nodeType === Node.ELEMENT_NODE && n.matches(".reply-acts, .chat-copy, button")) continue;
      const isBlock = n.nodeType === Node.ELEMENT_NODE && (n.matches(BLOCK) || n.matches(".chat-code, .md-table-wrap, .md-diagram, .md-diagram-failed"));
      if (!isBlock) {
        if (n.nodeType === Node.TEXT_NODE) inline = (inline ?? "") + n.data.replace(EMOJI, "");
        else if (n.nodeType === Node.ELEMENT_NODE) {
          const wrap = document.createElement("span");
          wrap.append(n.cloneNode(true));
          inline = (inline ?? "") + inlineText(wrap);
        }
        continue;
      }
      flush();
      if (n.matches(".chat-code, pre, .md-diagram, .md-diagram-failed")) {
        if (withCode) out.push(n.matches(".md-diagram, .md-diagram-failed") ? "A diagram." : "A code block.");
      } else if (n.matches(".md-table-wrap, table")) {
        if (withCode) out.push("A table.");
      } else if (n.matches("hr")) {
        // nothing to say
      } else if (n.matches("p, h1, h2, h3, h4, h5, h6, dt, dd, summary")) {
        out.push(unit(inlineText(n)));
      } else {
        walk(n);   // lists, items, quotes, divs, details
      }
    }
    flush();
  };
  walk(root);
  return out.filter(Boolean);
}

// --- sentences ---------------------------------------------------------------------

let segmenters = new Map();
function segmenter(lang) {
  if (typeof Intl.Segmenter !== "function") return null;
  if (!segmenters.has(lang)) {
    try { segmenters.set(lang, new Intl.Segmenter(lang || undefined, { granularity: "sentence" })); }
    catch (_) { segmenters.set(lang, new Intl.Segmenter(undefined, { granularity: "sentence" })); }
  }
  return segmenters.get(lang);
}

// A long sentence cut at a `;` or `,` (else a space) before MAX_SENTENCE.
function cutLong(s) {
  const out = [];
  while (s.length > MAX_SENTENCE) {
    const head = s.slice(0, MAX_SENTENCE);
    let at = Math.max(head.lastIndexOf("; "), head.lastIndexOf(", "));
    if (at < 60) at = head.lastIndexOf(" ");
    if (at < 60) at = MAX_SENTENCE - 1;
    out.push(s.slice(0, at + 1).trim());
    s = s.slice(at + 1).trim();
  }
  if (s) out.push(s);
  return out;
}

export function sentences(text, lang) {
  const seg = segmenter(lang);
  const parts = seg ? [...seg.segment(text)].map((x) => x.segment) : text.split(/(?<=[.!?])\s+/);
  return parts.map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s)).flatMap(cutLong);
}

// Splits streamed text: the complete sentences, and the rest to keep.
function completeSentences(buffer, lang) {
  const seg = segmenter(lang);
  if (!seg) {
    const at = Math.max(buffer.lastIndexOf(". "), buffer.lastIndexOf("\n"));
    return at < 0 ? [[], buffer] : [[buffer.slice(0, at + 1)], buffer.slice(at + 1)];
  }
  const parts = [...seg.segment(buffer)].map((x) => x.segment);
  if (parts.length < 2) return [[], buffer];
  return [parts.slice(0, -1), parts.at(-1)];
}

// --- voices --------------------------------------------------------------------------

const synth = typeof speechSynthesis !== "undefined" ? speechSynthesis : null;
const settings = { voice: "", rate: 1 };   // voice.json: voiceURI ("" = the system's default), rate
let settingsLoaded = null;

function loadSettings() {
  settingsLoaded ??= neel.loadVoice().then((s) => {
    if (typeof s?.voice === "string") settings.voice = s.voice;
    if (RATES.includes(s?.rate)) settings.rate = s.rate;
  }).catch((e) => console.warn("Voice settings not loaded:", e));
  return settingsLoaded;
}

function saveSettings() {
  neel.saveVoice({ voice: settings.voice, rate: settings.rate })
    .catch((e) => console.warn("Voice settings not saved:", e));
}

// Chrome fills the list late (`voiceschanged`): waits up to a second for it.
function voicesReady() {
  if (!synth) return Promise.resolve([]);
  const now = synth.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => { synth.removeEventListener("voiceschanged", done); clearTimeout(timer); resolve(synth.getVoices()); };
    const timer = setTimeout(done, 1000);
    synth.addEventListener("voiceschanged", done);
  });
}

// The system's default voice: the one marked default if it is local, else
// the first local one in the page's language. null: the browser's own.
function defaultVoice(voices) {
  const lang = navigator.language.toLowerCase();
  return voices.find((v) => v.default && v.localService)
    ?? voices.find((v) => v.localService && v.lang.toLowerCase() === lang)
    ?? voices.find((v) => v.localService && v.lang.toLowerCase().startsWith(lang.split("-")[0]))
    ?? voices.find((v) => v.localService) ?? null;
}

function currentVoice() {
  const voices = synth?.getVoices() ?? [];
  return (settings.voice && voices.find((v) => v.voiceURI === settings.voice)) || defaultVoice(voices);
}

const voiceLabel = (v) => v ? v.name.replace(/^(Microsoft|Google) /, "").replace(/ - .*$/, "") : "Default voice";
const rateText = (r) => `${r}×`;

// --- the reader ----------------------------------------------------------------------

// One reply being read: its sentences as they come, spoken one at a time.
class Reader {
  constructor(key, node, onEnd) {
    this.key = key;
    this.node = node;
    this.onEnd = onEnd;
    this.queue = [];
    this.inputDone = false;
    this.stopped = false;
    this.speaking = false;   // a sentence is with the voice
    this.started = false;    // the first sentence was spoken
    this.turn = 0;           // numbers utterances: older ones' events are ignored
    this.utter = null;       // kept referenced (see the header)
    this.watchdog = 0;
    this.call = null;        // the Haiku call, while it runs
    this.preparing = false;
    this.lang = currentVoice()?.lang || navigator.language;
  }

  add(list) {
    for (const s of list) this.queue.push(...sentences(s, this.lang));
    this.next();
  }

  end() {
    this.inputDone = true;
    this.next();
  }

  next() {
    if (this.stopped || this.speaking) return;
    const s = this.queue.shift();
    if (s === undefined) {
      if (this.inputDone) this.finish();
      return;
    }
    this.speak(s);
  }

  speak(text) {
    const turn = ++this.turn;
    const u = this.utter = new SpeechSynthesisUtterance(text);
    const voice = currentVoice();
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.rate = settings.rate;
    const advance = () => {
      if (turn !== this.turn || this.stopped) return;
      clearTimeout(this.watchdog);
      this.speaking = false;
      this.next();
    };
    u.onend = advance;
    u.onerror = (e) => {
      if (turn !== this.turn || this.stopped) return;
      if (e.error === "not-allowed") {
        this.stop();
        notify("The browser didn't let Nimium speak yet: click anywhere in the page, then try again.", true);
        return;
      }
      if (e.error !== "interrupted" && e.error !== "canceled") console.warn("Read aloud:", e.error, text);
      advance();
    };
    this.speaking = true;
    this.started = true;
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {   // a voice stuck with no `end`
      if (turn !== this.turn || this.stopped) return;
      this.turn++;
      synth.cancel();
      this.speaking = false;
      this.next();
    }, (text.length / 8 / settings.rate + 5) * 1000);
    synth.speak(u);
    if (synth.paused) synth.resume();
    redraw();
  }

  finish() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.watchdog);
    this.onEnd(this);
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.turn++;
    clearTimeout(this.watchdog);
    this.call?.cancel();
    synth?.cancel();
    this.onEnd(this);
  }
}

// --- state, icons and the bar ------------------------------------------------------------

let reader = null;
const bars = new Set();
let haikuCall = null;
let notify = () => {};

function keyOf(node) { return node.dataset.uuid ? `uuid:${node.dataset.uuid}` : node; }

function buttonOf(node) { return node?.querySelector(":scope > .reply-acts > .chat-speak") ?? null; }

function drawButton(button, state) {
  if (!button) return;
  button.classList.toggle("preparing", state === "preparing");
  button.classList.toggle("speaking", state === "speaking");
  const label = state === "idle" ? "Read aloud" : state === "preparing" ? "Preparing to read · click to stop" : "Stop reading";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(state !== "idle"));
}

function stateOf(r) {
  return !r ? "idle" : r.started ? "speaking" : "preparing";
}

function redraw() {
  if (reader && !reader.node.isConnected) {
    // The reply was drawn again: its new node, found by key.
    const again = reader.key instanceof Element ? null
      : document.querySelector(`.msg[data-uuid="${CSS.escape(reader.key.slice(5))}"]`);
    if (again) reader.node = again;
  }
  drawButton(buttonOf(reader?.node), stateOf(reader));
  for (const bar of bars) drawBar(bar);
}

function ended(r) {
  if (reader !== r) return;
  reader = null;
  drawButton(buttonOf(r.node), "idle");
  for (const bar of bars) drawBar(bar);
}

async function start(node, ownerId) {
  if (!synth) { notify("This browser can't read aloud (no speechSynthesis).", true); return; }
  const r = reader = new Reader(keyOf(node), node, ended);
  r.owner = ownerId;
  redraw();
  await loadSettings();
  await voicesReady();
  if (r.stopped) return;
  r.lang = currentVoice()?.lang || navigator.language;
  const text = node.replyText ?? "";
  if (isPlain(node) || !haikuCall || !text.trim() || text.length > MAX_HAIKU_CHARS) {
    r.add(plainUnits(node, true));
    r.end();
    return;
  }
  // Haiku rewrites it first; its text streams into the queue.
  let buffer = "";
  let got = false;
  r.preparing = true;
  r.call = haikuCall((id) => neel.haikuSpeak(id, text), (chunk) => {
    if (r.stopped) return;
    got = true;
    buffer += chunk;
    const [done, rest] = completeSentences(buffer, r.lang);
    buffer = rest;
    if (done.length) r.add(done.map(cleanText));
  });
  try {
    await r.call.done;
    r.call = null;
    if (buffer.trim()) r.add([cleanText(buffer)]);
    r.end();
  } catch (e) {
    r.call = null;
    if (r.stopped || e.kind === "cancelled") return;
    if (got) { if (buffer.trim()) r.add([cleanText(buffer)]); r.end(); return; }
    if (e.kind !== "missing" && e.kind !== "signedOut") notify(`Read the reply as it is: Haiku couldn't prepare it (${e.message}).`, false);
    r.add(plainUnits(node, true));
    r.end();
  }
}

// A click on a reply's speaker icon (see the header).
function toggle(node, ownerId) {
  if (reader && (reader.node === node || reader.key === keyOf(node))) { reader.stop(); return; }
  const was = reader;
  if (was) was.stop();
  // Chrome can drop a speak() right after cancel(): a moment between.
  if (was) setTimeout(() => start(node, ownerId), 60);
  else start(node, ownerId);
}

// A reply's icon was drawn (again): show it speaking if it is the one read.
function decorate(node) {
  if (!reader) return;
  if (reader.node === node || (typeof reader.key === "string" && reader.key === keyOf(node))) {
    reader.node = node;
    drawButton(buttonOf(node), stateOf(reader));
  }
}

// The chat (or aside) `ownerId` closed: its reply stops.
function stopFor(ownerId) {
  if (reader && reader.owner === ownerId) reader.stop();
}

// --- the voice bar and its popover ----------------------------------------------------------

function attachBar(bar) {
  if (!bar || bars.has(bar)) return;
  bar.replaceChildren();
  const status = document.createElement("span");
  status.className = "voice-status";
  const stop = button("voice-stop", "Stop", "Stop reading");
  stop.prepend(svgIcon("M4.5 4.5h7v7h-7z", true));
  stop.addEventListener("click", () => reader?.stop());
  const voiceBtn = button("voice-pick", "", "Voice");
  voiceBtn.setAttribute("aria-haspopup", "dialog");
  voiceBtn.setAttribute("aria-expanded", "false");
  const rateBtn = button("voice-rate", "", "Speed");
  rateBtn.setAttribute("aria-haspopup", "dialog");
  rateBtn.setAttribute("aria-expanded", "false");
  const pop = document.createElement("div");
  pop.className = "voice-pop";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Voice and speed");
  pop.hidden = true;
  const sep = () => { const s = document.createElement("span"); s.className = "voice-sep"; s.setAttribute("aria-hidden", "true"); return s; };
  bar.append(status, sep(), stop, sep(), voiceBtn, sep(), rateBtn, pop);
  Object.assign(bar, { voiceStatus: status, voiceBtn, rateBtn, voicePop: pop });
  voiceBtn.addEventListener("click", () => togglePop(bar));
  rateBtn.addEventListener("click", () => togglePop(bar));
  bar.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !pop.hidden) { e.preventDefault(); e.stopPropagation(); closePop(bar, true); }
  });
  bars.add(bar);
  drawBar(bar);
}

function button(className, text, title) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  if (text) b.textContent = text;
  b.title = title;
  return b;
}

function svgIcon(d, filled = false) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  if (filled) svg.classList.add("filled");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

function drawBar(bar) {
  if (!bar.isConnected && !bars.has(bar)) return;
  const inAside = !!bar.closest(".aside-pane");
  bar.hidden = !reader || inAside;
  if (bar.hidden) { closePop(bar); return; }
  bar.voiceStatus.textContent = stateOf(reader) === "preparing" ? "Preparing to read…" : "Reading aloud";
  bar.voiceBtn.textContent = `${voiceLabel(currentVoice())} ▾`;
  bar.voiceBtn.title = `Voice: ${currentVoice()?.name ?? "the browser's default"}`;
  bar.rateBtn.textContent = rateText(settings.rate);
  bar.rateBtn.title = `Speed: ${rateText(settings.rate)}`;
}

function togglePop(bar) {
  if (!bar.voicePop.hidden) { closePop(bar); return; }
  bar.voicePop.hidden = false;
  bar.voiceBtn.setAttribute("aria-expanded", "true");
  bar.rateBtn.setAttribute("aria-expanded", "true");
  drawPop(bar, true);
  voicesReady().then(() => { if (!bar.voicePop.hidden) drawPop(bar); });
}

function closePop(bar, focus = false) {
  if (!bar.voicePop || bar.voicePop.hidden) return;
  bar.voicePop.hidden = true;
  bar.voiceBtn.setAttribute("aria-expanded", "false");
  bar.rateBtn.setAttribute("aria-expanded", "false");
  if (focus) bar.voiceBtn.focus();
}

function popRow(label, note, checked, pick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "voice-row";
  b.setAttribute("aria-pressed", String(checked));
  const check = document.createElement("span");
  check.className = "voice-check";
  check.textContent = checked ? "✓" : "";
  const name = document.createElement("span");
  name.className = "voice-name";
  name.textContent = label;
  b.append(check, name);
  if (note) {
    const n = document.createElement("span");
    n.className = "voice-note";
    n.textContent = note;
    b.append(n);
  }
  b.addEventListener("click", pick);
  return b;
}

function section(title) {
  const sec = document.createElement("div");
  sec.className = "voice-sec";
  const h = document.createElement("div");
  h.className = "voice-head";
  h.textContent = title;
  sec.append(h);
  return sec;
}

function onlineNote(v) {
  if (v.localService) return v.lang;
  const who = /^google/i.test(v.name) ? "Google" : /^microsoft/i.test(v.name) ? "Microsoft" : "the voice's provider";
  return `${v.lang} · online, text goes to ${who}`;
}

function drawPop(bar, focus = false) {
  const pop = bar.voicePop;
  pop.replaceChildren();
  const voices = synth?.getVoices() ?? [];
  const cur = currentVoice();
  const def = defaultVoice(voices);
  const pick = (uri) => () => {
    settings.voice = uri;
    saveSettings();
    for (const b of bars) { drawBar(b); if (!b.voicePop.hidden) drawPop(b); }
  };
  const vs = section("Voice");
  if (!voices.length) {
    const m = document.createElement("div");
    m.className = "voice-note";
    m.textContent = synth ? "No voices yet…" : "This browser can't read aloud.";
    vs.append(m);
  } else {
    vs.append(popRow(`System default${def ? ` (${voiceLabel(def)})` : ""}`, "", !settings.voice || !voices.some((v) => v.voiceURI === settings.voice), pick("")));
    const lang = navigator.language.toLowerCase().split("-")[0];
    const mine = voices.filter((v) => v.lang.toLowerCase().split(/[-_]/)[0] === lang);
    const other = voices.filter((v) => !mine.includes(v));
    const sort = (list) => list.slice().sort((a, b) => (b.localService - a.localService) || a.name.localeCompare(b.name));
    const row = (v) => popRow(v.name, onlineNote(v), settings.voice === v.voiceURI && v === cur, pick(v.voiceURI));
    for (const v of sort(mine)) vs.append(row(v));
    if (other.length) {
      const d = document.createElement("details");
      d.className = "voice-other";
      const s = document.createElement("summary");
      s.textContent = "Other languages";
      d.append(s, ...sort(other).map(row));
      d.open = other.includes(cur) && !!settings.voice;
      vs.append(d);
    }
  }
  const rs = section("Speed");
  const seg = document.createElement("div");
  seg.className = "voice-seg";
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Speed");
  for (const r of RATES) {
    const b = button("", rateText(r), `Speed ${rateText(r)}`);
    b.setAttribute("aria-pressed", String(r === settings.rate));
    b.addEventListener("click", () => {
      settings.rate = r;   // from the next sentence on
      saveSettings();
      for (const x of bars) { drawBar(x); if (!x.voicePop.hidden) drawPop(x); }
    });
    seg.append(b);
  }
  rs.append(seg);
  pop.append(vs, rs);
  if (focus) (pop.querySelector('[aria-pressed="true"]') ?? pop.querySelector("button"))?.focus();
}

// A click outside an open popover closes it.
document.addEventListener("pointerdown", (e) => {
  for (const bar of bars) {
    if (bar.voicePop && !bar.voicePop.hidden && !bar.voicePop.contains(e.target) &&
        !bar.voiceBtn.contains(e.target) && !bar.rateBtn.contains(e.target)) closePop(bar);
  }
});

export function setupSpeech(opts) {
  haikuCall = opts.haikuCall;
  notify = opts.notice ?? notify;
  loadSettings();
  synth?.addEventListener?.("voiceschanged", () => { for (const bar of bars) drawBar(bar); });
  return { toggle, decorate, stopFor, attachBar, isReading: () => !!reader };
}
