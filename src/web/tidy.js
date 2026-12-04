// tidy.js - Tidy: Haiku cleans up dictated text in a chat's message box.
//
// Decided 2026-12-03 (docs/chat.md "Voice"). People talk to the chat with
// their OS's dictation (Win+H, Fn twice on macOS), which types into the
// box; Tidy takes filler words, false starts and repeats out, adds
// punctuation and paragraphs, and writes misheard code words as the
// workspace's names. Never summarized or answered: the words stay the
// user's. Only on a click: nothing runs by itself, and nothing is sent.
//
// The button sits left of Send, enabled once the box has a few words
// (MIN_WORDS) and at most MAX_CHARS characters (else its title says why).
// While Haiku works the box is read-only and the button says "Tidying…";
// a click on it or Escape cancels (Escape in the box or on the button,
// which has the focus after its click). The result replaces the text once,
// through `execCommand("insertText")` on the whole text, which keeps the
// browser's undo history: one Mod+Z brings the dictation back
// (`setRangeText`, used by the reference inserts, skips undo).
//
// The names. The page gives the identifiers in code spans of the chat's
// last few replies (`codeTexts()`, app.js: what the user is most likely
// talking about) and the open editor tabs' paths; the server adds the names
// declared in those files, the workspace's file and folder names and the
// names declared in its other `.nim` files (nimium/haiku.nim's
// `workspaceNames`, scanned on the click only), about 1,500 at most.
//
// `attachTidy(textarea, actions, {haikuCall, codeTexts, openPaths, notice,
// onReplaced})` puts the button in `actions` (before Send) and returns
// {keydown(e), busy(), update()}: app.js calls `keydown` from the box's
// keydown first (true: the key was used; Enter is held while tidying) and
// `update` after each input; `busy()` stops a send while it runs.

const MIN_WORDS = 3;
const MAX_CHARS = 20_000;   // haiku.nim's MaxTidyChars
const MAX_PAGE_NAMES = 300;

const wordCount = (s) => (s.match(/[\p{L}\p{N}]+/gu) ?? []).length;

// Identifiers and file names from code spans' texts, most recent first.
export function namesFromCode(texts) {
  const out = new Set();
  for (const t of texts) {
    const s = t.trim();
    if (!s || s.length > 200) continue;
    if (s.length <= 60 && !/\s/.test(s)) {
      out.add(s.replace(/:\d+(?:[:-]\d+)?$/, ""));
      const base = s.replace(/:\d+(?:[:-]\d+)?$/, "").split(/[\\/]/).pop();
      if (base) out.add(base);
    }
    for (const m of s.matchAll(/[A-Za-z_][A-Za-z0-9_]{2,}/g)) out.add(m[0]);
    if (out.size >= MAX_PAGE_NAMES) break;
  }
  return [...out].filter((n) => n.length >= 2).slice(0, MAX_PAGE_NAMES);
}

export function attachTidy(textarea, actions, { haikuCall, codeTexts, openPaths, notice, onReplaced }) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "tidy-btn";
  btn.textContent = "Tidy";
  actions.querySelector(".stop, .send")?.before(btn);
  let call = null;

  const update = () => {
    if (call) return;
    const text = textarea.value;
    const words = wordCount(text);
    const tooLong = text.length > MAX_CHARS;
    btn.disabled = words < MIN_WORDS || tooLong;
    btn.title = tooLong
      ? `Too long to tidy: ${text.length.toLocaleString()} characters, at most ${MAX_CHARS.toLocaleString()}`
      : words < MIN_WORDS ? "Tidy dictated text: a few words first"
      : "Tidy dictated text with Haiku: fillers out, punctuation in, code names fixed. Ctrl+Z undoes it.";
    if (/mac/i.test(navigator.userAgentData?.platform ?? navigator.platform)) btn.title = btn.title.replace("Ctrl+Z", "Cmd+Z");
  };

  const finish = () => {
    call = null;
    textarea.readOnly = false;
    btn.textContent = "Tidy";
    btn.classList.remove("busy");
    btn.removeAttribute("aria-busy");
    update();
  };

  const cancel = () => call?.cancel();

  async function run() {
    if (call) { cancel(); return; }
    const text = textarea.value;
    if (wordCount(text) < MIN_WORDS || text.length > MAX_CHARS) return;
    let names = [];
    try { names = namesFromCode(codeTexts?.() ?? []); } catch (_) { /* no names */ }
    const paths = (() => { try { return openPaths?.() ?? []; } catch (_) { return []; } })();
    let result = "";
    textarea.readOnly = true;
    btn.textContent = "Tidying…";
    btn.classList.add("busy");
    btn.setAttribute("aria-busy", "true");
    btn.title = "Tidying with Haiku… click or Escape to cancel";
    btn.disabled = false;
    const c = call = haikuCall((id) => neel.tidyText(id, text, names, paths), (chunk) => { result += chunk; });
    try {
      await c.done;
    } catch (e) {
      if (call === c) finish();
      if (e.kind !== "cancelled" && e.kind !== "missing" && e.kind !== "signedOut") {
        notice?.(`Tidy didn't work: ${e.message}`, true);
      }
      return;
    }
    if (call !== c) return;
    finish();
    const tidied = result.trim();
    if (!tidied) { notice?.("Tidy came back empty; the text is as it was.", true); return; }
    if (textarea.value !== text || tidied === text.trim()) return;
    replaceAll(textarea, tidied);
    onReplaced?.();
  }

  btn.addEventListener("click", run);
  btn.addEventListener("keydown", (e) => {
    if (call && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
  });
  update();
  return {
    keydown(e) {
      if (!call) return false;
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); return true; }
      if (e.key === "Enter") { e.preventDefault(); return true; }   // no send while tidying
      return false;
    },
    busy: () => !!call,
    update,
  };
}

// Replaces the box's whole text so that one Mod+Z brings the old one back
// (see the header). Without `insertText` (an old browser) the text is set
// directly, which loses the undo.
function replaceAll(textarea, text) {
  textarea.focus();
  textarea.select();
  let ok = false;
  try { ok = document.execCommand("insertText", false, text); } catch (_) { ok = false; }
  if (!ok || textarea.value !== text) {
    textarea.value = text;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }
  textarea.setSelectionRange(text.length, text.length);
}
