// power.js - the power button, and the screen shown once the page has lost
// the server for good.
//
// nimium runs as a server until it is stopped (see src/nimium.nim): closing
// the tab does not stop it. The power button asks first, naming the chats
// that are mid-turn (`window.nimiumChat.busyCount()`, app.js) and the files
// with unsaved changes (`window.nimiumEditor.unsavedPaths()`, editor.js),
// then fires `nimium:stopped` (the editor stops warning on unload) and calls
// `neel.quitNimium`, which ends the server and every chat.
//
// A final close from Neel (`neel.onclose` with `reconnecting` false) covers
// the page with #stopped:
//   1000/1001  the server shut down: the button, Ctrl-C, a closed terminal
//   4000       another tab or device took over (serve mode has one window)
//   other      reconnecting gave up; in serve mode Neel tries again when the
//              page becomes visible, and `neel.onreconnect` hides it again.
// The overlay leaves the page underneath alone.
//
// Loaded as a module after neel.js, app.js and editor.js (see index.html).

const $ = (sel) => document.querySelector(sel);
const overlay = $("#stopped");

function show(title, message) {
  $("#stopped-title").textContent = title;
  $("#stopped-msg").textContent = message;
  overlay.hidden = false;
}

$("#power").addEventListener("click", async () => {
  const busy = window.nimiumChat?.busyCount() ?? 0;
  const unsaved = window.nimiumEditor?.unsavedPaths() ?? [];
  let question = "Shut down nimium?";
  if (busy) {
    question += `\n\n${busy === 1 ? "1 Claude chat is" : `${busy} Claude chats are`}` +
      " still working and will be stopped.";
  }
  if (unsaved.length) question += `\n\nUnsaved changes will be lost in: ${unsaved.join(", ")}`;
  if (!confirm(question)) return;
  document.dispatchEvent(new Event("nimium:stopped"));
  try {
    await neel.quitNimium();
  } catch {
    // The connection may close before the reply arrives; onclose shows it.
  }
});

neel.onclose((code, reconnecting) => {
  if (reconnecting) return;
  if (code === 1000 || code === 1001) {
    show("nimium stopped", "Run nimium again to start it, then reload this page.");
  } else if (code === 4000) {
    show("nimium is open somewhere else",
      "Only one tab can use nimium at a time. Reload to use it here instead.");
  } else {
    show("Lost the connection to nimium",
      "It tries again when you come back to this tab. If nimium was stopped, start it and reload.");
  }
});
neel.onreconnect(() => { overlay.hidden = true; });

$("#stopped-reload").addEventListener("click", () => location.reload());
