// chatfind.js - find in the chat you're in (Mod+F), a bar at the top of the
// chat. The bar itself (searching, counting, highlights, keys) is
// textfind.js, shared with the Markdown preview's find (mdpreview.js).
//
// When it opens. Mod+F opens it only while the focus is in the active chat:
// its tab, its messages or its message box. The pane and its log are
// focusable (tabindex -1, in index.html's template), so a click anywhere in a
// session, plain text included, puts the focus there. Anywhere else Mod+F
// does what it did: the editor's find bar in the editor, the preview's in a
// Markdown preview, Chrome's find elsewhere. Nothing is caught globally.
//
// Each chat pane gets its own bar, built on first use, which keeps its query
// and open state when you switch tabs. Only the active chat's bar searches and
// highlights (`chat-find` / `chat-find-current` in style.css);
// `nimium:chat-activated` (app.js) swaps them.

import { TextFinder, isMod } from "./textfind.js";

const finders = new WeakMap();   // pane -> TextFinder
let shownFinder = null;          // the chat's TextFinder that is on the page

function finderFor(pane) {
  let f = finders.get(pane);
  if (!f) {
    f = new TextFinder({
      root: pane.querySelector(".log"),
      scope: pane,
      mount: (dom) => pane.querySelector(".pane-head").after(dom),
      label: "Find in chat",
      highlight: "chat-find",
      className: "chat-findbar",
    });
    finders.set(pane, f);
  }
  return f;
}

// Mod+F with the focus in the active chat (bubble phase: the editor's
// CodeMirror and the bar's own keys see it first).
window.addEventListener("keydown", (e) => {
  if (!isMod(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f" || e.defaultPrevented) return;
  const chat = window.nimiumChat?.active();
  const focus = document.activeElement;
  if (!chat || !(chat.pane.contains(focus) || chat.tab.contains(focus))) return;
  e.preventDefault();
  shownFinder = finderFor(chat.pane);
  shownFinder.open();
});

// Another chat became active (or none): its bar, if open, takes the page.
document.addEventListener("nimium:chat-activated", () => {
  const chat = window.nimiumChat?.active();
  const f = chat && finders.get(chat.pane);
  if (f?.isOpen) { shownFinder = f; f.show(false); }
  else if (shownFinder) { shownFinder.hide(); shownFinder = null; }
});
