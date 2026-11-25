// app.js - nimium's chat sidebar.
//
// Each tab is one Claude Code session. Its id is a UUID made here and passed to
// `neel.claudeStart`, so a tab and its session share one id from the start.
// The process starts on the tab's first message (so the model picker still
// applies) and is resumed with `--resume` after a restart or a crash.
//
// Nim pushes claude's stream-json events in batches through `claudeEvents`
// (see src/nimium/claude.nim and spikes/claude-headless/FINDINGS.md). All
// model output goes into the DOM through textContent, never innerHTML.
//
// The editor (editor.js) is told about changes through DOM events on
// `document`: `nimium:file-changed` {path} when an Edit/Write/MultiEdit/
// NotebookEdit tool succeeds, and `nimium:turn-ended` after each turn (Bash
// may have changed anything). Paths in tool cards open through
// `window.nimiumEditor.openFile`.

"use strict";

const chats = new Map();   // session id -> Chat
let activeId = null;
let workspace = "";

const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Tools whose success means a file changed: the editor reloads it.
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

// The workspace-relative form of an absolute path, or null when it is
// outside the workspace (case-insensitive for Windows paths).
function insideRel(p) {
  if (typeof p !== "string" || !workspace) return null;
  const norm = (s) => s.replace(/\\/g, "/");
  const root = norm(workspace).replace(/\/$/, "") + "/";
  const head = norm(p).slice(0, root.length);
  const same = /^[a-z]:/i.test(root) ? head.toLowerCase() === root.toLowerCase() : head === root;
  return same ? norm(p).slice(root.length) : null;
}

function relPath(p) {
  if (typeof p !== "string") return "";
  return insideRel(p) ?? p;
}

const filePathOf = (input) => input?.file_path ?? input?.notebook_path;

function toolDetail(input) {
  if (!input || typeof input !== "object") return "";
  const v = filePathOf(input) ?? input.command ?? input.pattern ??
            input.url ?? input.query ?? input.description ?? input.prompt ?? "";
  return typeof v === "string" ? relPath(v) : "";
}

// The detail of a tool card or approval: a button that opens the file when
// the tool names a file in the workspace, plain text otherwise.
function detailNode(tag, className, input, fallback = "") {
  const rel = insideRel(filePathOf(input));
  if (!rel) return el(tag, className, toolDetail(input) || fallback);
  const node = el(tag, className);
  const link = el("button", "path-link", rel);
  link.type = "button";
  link.title = `Open ${rel}`;
  link.addEventListener("click", () => window.nimiumEditor?.openFile(rel));
  node.append(link);
  return node;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((c) => (typeof c === "string" ? c : c?.text ?? "")).join("");
  }
  return "";
}

function saveChats() {
  // Stored by Nim in <workspace>/.nimium/chats.json (each run has a new
  // origin, so localStorage would not survive a restart).
  const list = [...chats.values()].map((c) => ({
    id: c.id, title: c.title, model: c.model, resumable: c.resumable,
  }));
  neel.saveChatList.send(list);
}

class Chat {
  constructor({ id = crypto.randomUUID(), title = "New chat", model = "", resumable = false } = {}) {
    this.id = id;
    this.title = title;
    this.model = model;
    this.resumable = resumable;   // a transcript exists on disk: start with --resume
    this.running = false;         // the claude process is up
    this.pending = 0;             // turns sent and not yet answered by a `result`
    this.openTextBlocks = 0;      // text blocks shown from the stream, not yet confirmed
    this.streamingEl = null;
    this.tools = new Map();       // tool_use_id -> card element
    this.edits = new Map();       // tool_use_id -> absolute path an edit tool writes
    this.buildDom();
  }

  // --- DOM ---------------------------------------------------------------------

  buildDom() {
    this.tab = el("button", "tab");
    this.tab.setAttribute("role", "tab");
    this.tab.append(el("span", "dot"), this.titleEl = el("span", "title", this.title));
    const close = el("span", "close", "×");
    close.title = "Close chat";
    close.addEventListener("click", (e) => { e.stopPropagation(); closeChat(this.id); });
    this.tab.append(close);
    this.tab.addEventListener("click", () => activate(this.id));
    $("#tab-list").append(this.tab);

    this.pane = $("#pane-template").content.firstElementChild.cloneNode(true);
    this.log = $(".log", this.pane);
    this.input = $("textarea", this.pane);
    this.sendBtn = $(".send", this.pane);
    this.stopBtn = $(".stop", this.pane);
    this.statusEl = $(".status", this.pane);
    this.costEl = $(".cost", this.pane);
    this.modelSel = $(".model", this.pane);
    this.modelSel.value = this.model;
    this.modelSel.addEventListener("change", () => { this.model = this.modelSel.value; saveChats(); });
    $(".composer", this.pane).addEventListener("submit", (e) => { e.preventDefault(); this.submit(); });
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.submit(); }
    });
    this.stopBtn.addEventListener("click", () => this.stop());
    $("#panes").append(this.pane);

    if (this.resumable) {
      this.note("Earlier messages aren't shown yet. Send a message to continue this conversation.");
    }
    this.refresh();
  }

  append(node) {
    const nearBottom = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 60;
    this.log.append(node);
    if (nearBottom) this.log.scrollTop = this.log.scrollHeight;
    return node;
  }

  note(text, isError = false) {
    return this.append(el("div", isError ? "note error" : "note", text));
  }

  setStatus(text) { this.statusEl.textContent = text; }

  refresh() {
    const busy = this.pending > 0;
    this.tab.classList.toggle("busy", busy);
    this.tab.classList.toggle("ended", !this.running && this.resumable && !busy);
    this.stopBtn.hidden = !busy;
    this.modelSel.disabled = this.running;
    if (!busy && this.running) this.setStatus("ready");
  }

  // --- actions -----------------------------------------------------------------

  async submit() {
    const text = this.input.value.trim();
    if (!text) return;
    this.input.value = "";
    if (this.title === "New chat") {
      this.title = text.length > 28 ? text.slice(0, 28) + "…" : text;
      this.titleEl.textContent = this.title;
    }
    this.append(el("div", "msg user", text));
    this.pending++;
    this.refresh();
    this.setStatus("starting…");
    try {
      if (!this.running) {
        await neel.claudeStart(this.id, this.resumable, this.model);
        this.running = true;
      }
      await neel.claudeSend(this.id, text);
      this.resumable = true;
      saveChats();
    } catch (e) {
      this.pending = Math.max(0, this.pending - 1);
      this.note(`Could not send: ${e.message}`, true);
      this.refresh();
    }
  }

  async stop() {
    try { await neel.claudeInterrupt(this.id); }
    catch (e) { this.note(`Could not stop: ${e.message}`, true); }
  }

  async answer(card, requestId, allow) {
    card.classList.add("answered");
    $(".question", card).append(el("strong", "", allow ? "  Allowed." : "  Denied."));
    try {
      await neel.claudeRespond(this.id, requestId, allow, allow ? "" : "The user declined this in nimium.");
    } catch (e) {
      this.note(`Could not answer: ${e.message}`, true);
    }
  }

  // --- events ------------------------------------------------------------------

  handle(ev) {
    switch (ev.type) {
      case "nimium": return this.onNimium(ev);
      case "system": return this.onSystem(ev);
      case "stream_event": return this.onStream(ev);
      case "assistant": return this.onAssistant(ev);
      case "user": return this.onUser(ev);
      case "control_request": return this.onControlRequest(ev);
      case "result": return this.onResult(ev);
      default: return;  // rate_limit_event, control_response, ...
    }
  }

  onNimium(ev) {
    switch (ev.subtype) {
      case "started": this.running = true; break;
      case "error": this.note(ev.message, true); break;
      case "stderr": console.debug(`[claude ${this.id}]`, ev.text); break;
      case "exited":
        this.running = false;
        if (this.pending > 0 || ev.code !== 0) {
          this.note(`Claude exited (code ${ev.code}). Send a message to resume.`, ev.code !== 0);
        }
        this.pending = 0;
        this.endStreaming();
        this.setStatus("stopped");
        break;
    }
    this.refresh();
  }

  onSystem(ev) {
    if (ev.subtype === "init") this.setStatus(ev.model || "");
    else if (ev.subtype === "status" && ev.status === "requesting") this.setStatus("working…");
    else if (ev.subtype === "thinking_tokens") this.setStatus("thinking…");
  }

  onStream(ev) {
    if (ev.parent_tool_use_id) return;  // a subagent's stream
    const e = ev.event;
    if (e.type === "content_block_start" && e.content_block?.type === "text") {
      this.endStreaming();
      this.streamingEl = this.append(el("div", "msg assistant streaming", e.content_block.text || ""));
      this.openTextBlocks++;
      this.setStatus("writing…");
    } else if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && this.streamingEl) {
      this.streamingEl.textContent += e.delta.text;
      this.log.scrollTop = this.log.scrollHeight;
    } else if (e.type === "content_block_stop") {
      this.endStreaming();
    }
  }

  endStreaming() {
    this.streamingEl?.classList.remove("streaming");
    this.streamingEl = null;
  }

  onAssistant(ev) {
    if (ev.error) {
      this.note(`${textOf(ev.message?.content) || ev.error}`, true);
      return;
    }
    for (const block of ev.message?.content ?? []) {
      if (block.type === "text") {
        // Already shown from the stream; render only what the stream missed.
        if (this.openTextBlocks > 0) this.openTextBlocks--;
        else if (block.text) this.append(el("div", "msg assistant", block.text));
      } else if (block.type === "tool_use") {
        const card = el("div", "tool");
        card.append(el("span", "name", block.name), detailNode("span", "detail", block.input));
        this.tools.set(block.id, card);
        const path = filePathOf(block.input);
        if (EDIT_TOOLS.has(block.name) && typeof path === "string") this.edits.set(block.id, path);
        this.append(card);
        this.setStatus(`running ${block.name}…`);
      }
    }
  }

  onUser(ev) {
    const content = ev.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content) {
      if (block.type === "tool_result") {
        const path = this.edits.get(block.tool_use_id);
        this.edits.delete(block.tool_use_id);
        if (path && !block.is_error) {
          document.dispatchEvent(new CustomEvent("nimium:file-changed", { detail: { path } }));
        }
        const card = this.tools.get(block.tool_use_id);
        if (!card) continue;
        card.classList.add(block.is_error ? "failed" : "done");
        if (block.is_error) card.append(el("pre", "output", textOf(block.content).slice(0, 2000)));
      } else if (block.type === "text" && block.text.startsWith("[Request interrupted")) {
        this.endStreaming();
        this.note("Stopped.");
      }
    }
  }

  onControlRequest(ev) {
    const req = ev.request;
    if (req?.subtype !== "can_use_tool") return;
    const card = el("div", "approval");
    const q = el("p", "question");
    q.append("Claude wants to use ", el("strong", "", req.display_name || req.tool_name));
    if (toolDetail(req.input) || req.description) {
      q.append(": ", detailNode("code", "", req.input, req.description));
    }
    card.append(q);
    const body = req.input?.command ?? req.input?.content ?? req.input?.new_string;
    if (typeof body === "string" && body.length) card.append(el("pre", "", body.slice(0, 4000)));
    const actions = el("div", "actions");
    const allow = el("button", "primary", "Allow");
    const deny = el("button", "", "Deny");
    allow.addEventListener("click", () => this.answer(card, ev.request_id, true));
    deny.addEventListener("click", () => this.answer(card, ev.request_id, false));
    actions.append(allow, deny);
    card.append(actions);
    this.append(card);
    this.setStatus("waiting for approval");
    if (chats.get(activeId) === this) allow.focus();
  }

  onResult(ev) {
    document.dispatchEvent(new CustomEvent("nimium:turn-ended", { detail: { sessionId: this.id } }));
    this.endStreaming();
    this.openTextBlocks = 0;
    this.pending = Math.max(0, this.pending - 1);
    if (typeof ev.total_cost_usd === "number") {
      this.costEl.textContent = `$${ev.total_cost_usd.toFixed(4)} this session`;
    }
    if (ev.is_error && ev.terminal_reason !== "aborted_streaming" && ev.terminal_reason !== "api_error") {
      this.note(`Turn failed: ${ev.result || ev.terminal_reason || ev.subtype}`, true);
    }
    this.refresh();
  }
}

// --- tabs ------------------------------------------------------------------------

function activate(id) {
  activeId = id;
  for (const c of chats.values()) {
    const on = c.id === id;
    c.tab.classList.toggle("active", on);
    c.tab.setAttribute("aria-selected", String(on));
    c.pane.classList.toggle("active", on);
  }
  $("#empty").hidden = chats.size > 0;
  chats.get(id)?.input.focus();
}

function newChat(opts) {
  const chat = new Chat(opts);
  chats.set(chat.id, chat);
  saveChats();
  activate(chat.id);
  return chat;
}

async function closeChat(id) {
  const chat = chats.get(id);
  if (!chat) return;
  const ids = [...chats.keys()];
  chats.delete(id);
  chat.tab.remove();
  chat.pane.remove();
  saveChats();
  if (activeId === id) {
    const next = ids[ids.indexOf(id) + 1] ?? ids[ids.indexOf(id) - 1];
    activate(next ?? null);
  }
  if (chat.running) {
    try { await neel.claudeStop(id); } catch (_) { /* already gone */ }
  }
}

// --- startup ---------------------------------------------------------------------

neel.expose("claudeEvents", (sessionId, lines) => {
  const chat = chats.get(sessionId);
  if (!chat) return;
  for (const line of lines) {
    let ev;
    try { ev = JSON.parse(line); } catch (_) { continue; }
    chat.handle(ev);
  }
});

$("#new-tab").addEventListener("click", () => newChat());

(async () => {
  workspace = await neel.workspaceRoot();
  $("#workspace").textContent = workspace;
  document.title = `nimium — ${workspace.split(/[\\/]/).pop()}`;

  const saved = await neel.loadChatList();
  for (const s of saved) chats.set(s.id, new Chat(s));
  // Sessions still running in this nimium process (the page was reloaded).
  const live = new Set(await neel.claudeSessions());
  for (const c of chats.values()) { c.running = live.has(c.id); c.refresh(); }
  activate(saved.length ? saved[0].id : null);
})();
