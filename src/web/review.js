// review.js - the list of files with Claude's edits to review (decided
// 2026-12-03, docs/editor.md "Reviewing Claude's edits").
//
// The server keeps one baseline per file, the file as it was before
// Claude's first edit not yet reviewed (src/nimium/review.nim; taken from
// the Edit / Write results as they pass, so nothing here notes edits).
// This module owns the page's copy of the list: `neel.reviewList` gives
// each file with `created` (Claude made it), its `+added −removed` line
// counts against the file on disk now, its modified time and its
// baseline's revision `rev`. Files back at their baseline and files
// deleted on disk drop out on the server's side.
//
// The list is fetched again (one call at a time; a request made meanwhile
// runs once after it) when a chat's tool changed a file
// (`nimium:file-changed`), a turn ended (`nimium:turn-ended`), the window
// gets focus, a tab was saved (`nimium:file-saved`), the tree deleted
// something (`nimium:path-deleted`) or moved it (`nimium:path-moved`, after
// `neel.reviewMove` takes the baselines along), and when the editor's 2 s
// disk check sees a reviewed file's time change (editor.js asks for them
// with `paths()` / `mtimeOf()` and calls `refresh()`).
//
// Every change to the list is announced on `document` as
// `nimium:review-changed` {files, reverted}: `files` the list, `reverted`
// the paths an Undo just wrote back on disk (editor.js reloads their tabs
// even with unsaved changes: Undo all asked first). The editor (editor.js)
// draws the changes and its bar from it, the chat (app.js) its bar above
// the message box, both through `window.nimiumReview` (app.js never
// imports editor.js; see docs/frontend.md).
//
// Keep only forgets a baseline; Undo writes it back (a file Claude created
// goes to the Recycle Bin / Trash). Only Undo all asks first. A per-file
// Undo in a tab with unsaved changes never reaches here: editor.js undoes
// it in the tab and leaves it unsaved.

const $notice = (text, isError = false) => window.nimiumEditor?.notice(text, isError);

let files = [];             // [{path, created, added, removed, mtime, rev}]
let running = null;         // the refresh in progress
let again = false;          // ... and another asked for meanwhile

const winPaths = () => /^win/i.test(navigator.userAgentData?.platform ?? navigator.platform);
const key = (path) => (winPaths() || /mac/i.test(navigator.platform) ? path.toLowerCase() : path);

function announce(reverted = []) {
  document.dispatchEvent(new CustomEvent("nimium:review-changed", { detail: { files, reverted } }));
}

function sameList(a, b) {
  return a.length === b.length && a.every((f, i) => {
    const g = b[i];
    return f.path === g.path && f.created === g.created && f.added === g.added &&
      f.removed === g.removed && f.mtime === g.mtime && f.rev === g.rev;
  });
}

// Fetches the list again; settles once the page has the newest one.
function refresh() {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do {
        again = false;
        const list = await neel.reviewList();
        if (!sameList(list, files)) {
          files = list;
          announce();
        }
      } while (again);
    } catch {
      // The server is gone or restarting: power.js says so.
    } finally {
      running = null;
    }
  })();
  return running;
}

function get(path) {
  const k = key(path);
  return files.find((f) => key(f.path) === k) ?? null;
}

// Runs a Keep or Undo on the server, then fetches the list; errors become
// notices. `reverted`: paths written back on disk.
async function act(run, failure, reverted = []) {
  try {
    await run();
  } catch (e) {
    $notice(`${failure}: ${e.message}`, true);
    await refresh();
    return false;
  }
  try { files = await neel.reviewList(); } catch { /* the next refresh gets it */ }
  announce(reverted);
  return true;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

window.nimiumReview = {
  refresh,
  files: () => files,
  get,
  paths: () => files.map((f) => f.path),
  mtimeOf: (path) => get(path)?.mtime ?? null,
  baseline: (path) => neel.reviewBaseline(path),

  keep: (path) => act(() => neel.reviewKeep(path), `Could not keep ${path}`),
  undo: (path) => act(() => neel.reviewUndo(path), `Could not undo the changes in ${path}`, [path]),
  keepAll: () => act(() => neel.reviewKeepAll(), "Could not keep the changes"),

  // Asks first: it writes every file at once, the user's typing in them included.
  async undoAll() {
    await refresh();
    if (!files.length) return false;
    const paths = files.map((f) => f.path);
    if (!confirm(`Undo Claude's changes in ${plural(paths.length, "file")}?`)) return false;
    let errors = [];
    const ok = await act(async () => { errors = await neel.reviewUndoAll(); },
      "Could not undo the changes", paths);
    if (ok && errors.length) $notice(`Could not undo everything: ${errors.join("; ")}`, true);
    return ok;
  },

  // A per-change Keep: the baseline with that change in it. Returns the new revision.
  async setBaseline(path, text) {
    try {
      const rev = await neel.reviewSetBaseline(path, text);
      refresh();
      return rev;
    } catch (e) {
      $notice(`Could not keep the change in ${path}: ${e.message}`, true);
      refresh();
      return null;
    }
  },
};

document.addEventListener("nimium:file-changed", () => refresh());
document.addEventListener("nimium:turn-ended", () => refresh());
document.addEventListener("nimium:file-saved", () => refresh());
document.addEventListener("nimium:path-deleted", () => refresh());
document.addEventListener("nimium:path-moved", async (e) => {
  const { from, to, isDir } = e.detail ?? {};
  try { await neel.reviewMove(from, to, !!isDir); } catch { /* refresh shows what is left */ }
  refresh();
});
window.addEventListener("focus", () => refresh());
refresh();
