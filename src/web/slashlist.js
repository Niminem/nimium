// slashlist.js - the `/` list over a chat's message box (decided 2026-12-02,
// docs/chat.md "Slash commands").
//
// Claude Code runs a slash command only when the message starts with it, so
// the list opens only while the message starts with `/` and the cursor is
// still in that first word: `/com` lists the commands whose names match
// `com`; a space, a cursor moved past the word, or a message that doesn't
// start with `/` closes it. It opens at once, with no delay: the list is
// already on the page (app.js gets it with the model picker's data, from
// Claude Code's own `initialize` answer; no server call here).
//
// Order: names that start with the text, then names with a word that does
// (`deep` finds `anthropic-skills:deep-research`), then names that contain
// it; alphabetical within each. A command's `aliases` count as names (`new`
// finds `clear`), but the row shows its name. Arrow keys move, Enter or
// Tab puts `/name ` in place of the first word (the rest of the message
// stays), a click does the same. Enter when the word already is the whole
// name or an alias lets the message go, so `/compact` Enter sends at once. Escape closes the list
// until the message stops starting with `/` (a path like `/usr/lib` can be
// typed in peace).
//
// app.js owns the message box: it calls `keydown` first from its own
// keydown handler (true: the key was used here) and `update` after an
// input. The list is a sibling of the box inside the composer form, drawn
// upward over the log like the pickers' popovers. Text goes in with
// `textContent` only.

const MAX_ROWS = 200;   // more than Claude Code lists; a cap so a huge list stays fast

export function attachSlashList(input, host, getCommands) {
  const list = document.createElement("div");
  list.className = "slash-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Slash commands");
  list.id = `slash-list-${Math.random().toString(36).slice(2)}`;
  list.hidden = true;
  host.append(list);
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", list.id);

  let items = [];          // the commands shown, in order
  let selected = 0;
  let dismissed = false;   // Escape: closed until the message stops starting with "/"

  // The first word while the cursor is in it: { word, end }, else null.
  function firstWord() {
    const v = input.value;
    if (!v.startsWith("/") || input.selectionStart !== input.selectionEnd) return null;
    const caret = input.selectionStart;
    const end = v.search(/\s/) < 0 ? v.length : v.search(/\s/);
    if (caret < 1 || caret > end) return null;
    return { word: v.slice(1, end), typed: v.slice(1, caret), end };
  }

  function rankName(name, q) {
    const n = name.toLowerCase();
    if (n.startsWith(q)) return 0;
    if (n.split(/[:\-_]/).some((part) => part.startsWith(q))) return 1;
    if (n.includes(q)) return 2;
    return -1;
  }

  // The best of the name's and the aliases' ranks (`/new` finds `/clear`).
  function rank(c, q) {
    if (!q) return 0;
    const ranks = [c.name, ...(c.aliases ?? [])].map((n) => rankName(n, q)).filter((r) => r >= 0);
    return ranks.length ? Math.min(...ranks) : -1;
  }

  const isName = (c, word) => [c.name, ...(c.aliases ?? [])].some((n) => n.toLowerCase() === word.toLowerCase());

  function close() {
    if (list.hidden) return;
    list.hidden = true;
    items = [];
    input.removeAttribute("aria-activedescendant");
    input.setAttribute("aria-expanded", "false");
  }

  function update() {
    if (!input.value.startsWith("/")) dismissed = false;
    const at = document.activeElement === input && !dismissed ? firstWord() : null;
    if (!at) { close(); return; }
    const all = getCommands();
    const q = at.typed.toLowerCase();
    const prev = items[selected]?.name;
    if (all) {
      items = all
        .map((c) => ({ c, r: rank(c, q) }))
        .filter((x) => x.r >= 0)
        .sort((a, b) => a.r - b.r || a.c.name.localeCompare(b.c.name))
        .slice(0, MAX_ROWS)
        .map((x) => x.c);
      if (!items.length) { close(); return; }
    } else {
      items = [];
    }
    const keep = items.findIndex((c) => c.name === prev);
    selected = keep >= 0 ? keep : 0;
    draw(all ? "" : "Loading commands…");
  }

  function draw(note) {
    list.replaceChildren();
    if (note) {
      const n = document.createElement("div");
      n.className = "slash-note";
      n.textContent = note;
      list.append(n);
    }
    items.forEach((c, i) => {
      const row = document.createElement("div");
      row.className = "slash-row";
      row.id = `${list.id}-${i}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === selected));
      const name = document.createElement("span");
      name.className = "slash-name";
      name.textContent = "/" + c.name;
      row.append(name);
      if (c.argumentHint) {
        const hint = document.createElement("span");
        hint.className = "slash-hint";
        hint.textContent = c.argumentHint;
        row.append(hint);
      }
      const desc = document.createElement("span");
      desc.className = "slash-desc";
      desc.textContent = c.description || "";
      row.append(desc);
      if (c.description) row.title = c.description;
      list.append(row);
    });
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    showSelected();
  }

  function showSelected() {
    const rows = list.querySelectorAll(".slash-row");
    rows.forEach((r, i) => r.setAttribute("aria-selected", String(i === selected)));
    const row = rows[selected];
    if (row) {
      input.setAttribute("aria-activedescendant", row.id);
      row.scrollIntoView({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function choose(i) {
    const c = items[i];
    const at = firstWord();
    if (!c || !at) { close(); return; }
    const rest = input.value.slice(at.end).replace(/^[ \t]+/, "");
    input.value = `/${c.name} ${rest}`;
    const caret = c.name.length + 2;
    input.setSelectionRange(caret, caret);
    close();
    input.dispatchEvent(new Event("input", { bubbles: true }));   // the box's height
  }

  // True when the key was used here (app.js then leaves it alone).
  function keydown(e) {
    if (list.hidden || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return false;
    const n = items.length;
    if (e.key === "Escape") {
      dismissed = true;
      close();
    } else if (e.key === "ArrowDown" && n) {
      selected = (selected + 1) % n;
      showSelected();
    } else if (e.key === "ArrowUp" && n) {
      selected = (selected - 1 + n) % n;
      showSelected();
    } else if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && !e.shiftKey)) {
      if (!n) return false;
      const at = firstWord();
      // Already the whole name or an alias: Enter sends (app.js), Tab adds
      // the space.
      if (e.key === "Enter" && at && isName(items[selected], at.word)) {
        close();
        return false;
      }
      choose(selected);
    } else {
      return false;
    }
    e.preventDefault();
    return true;
  }

  list.addEventListener("mousedown", (e) => e.preventDefault());   // keep the focus in the box
  list.addEventListener("click", (e) => {
    const row = e.target.closest(".slash-row");
    if (row) choose([...list.querySelectorAll(".slash-row")].indexOf(row));
  });
  input.addEventListener("blur", close);
  // The cursor moved by a click or the arrow keys along the text.
  input.addEventListener("click", update);
  input.addEventListener("keyup", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") update();
  });

  return { keydown, update, close };
}
