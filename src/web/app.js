// app.js - Nimium's chat sidebar.
//
// Each tab is one Claude Code session. Its id is a UUID made here and passed to
// `neel.claudeStart`, so a tab and its session share one id from the start.
// Tabs are dragged along the bar to move them (tabdrag.js), and their order
// is kept in chats.json.
// The process starts on the tab's first message (so the model picker still
// applies) and is resumed with `--resume` after a restart or a crash.
//
// Nim pushes claude's stream-json events in batches through `claudeEvents`
// (see src/nimium/claude.nim and spikes/claude-headless/FINDINGS.md). All
// model output goes into the DOM through textContent or markdown.js's DOM
// nodes, never innerHTML.
//
// Claude's replies are Markdown (see "replies as Markdown"): markdown.js
// draws each text block, while it streams too (`streamText`, drawn again at
// most every STREAM_RENDER_MS, and once more at its end); Mermaid diagrams
// are drawn by the chat's DiagramSet (diagrams.js) once the block is
// complete. Web images are never loaded, file links open in the editor,
// code blocks get a copy button. User messages, tool cards, thinking and
// notes stay plain text.
//
// Thinking (decided 2026-12-03, docs/chat.md "Thinking blocks"). claude.nim
// asks every session for thinking summaries (a control request), so thinking
// blocks stream the API's summary of the thinking (`thinking_delta`s). Each
// block is a <details class="thinking">, closed unless the reader opens it:
// its summary says "Thinking…" while it streams, then "Thought for N s"
// (Claude Code's `thinking_duration_ms` when its `assistant` event has it).
// The text is added to one text node as it comes (`addThinking`), in a box
// of capped height (style.css) that follows it while at its bottom, like
// the log does a reply; the wheel goes on to the log at the box's ends. A
// block with no text leaves nothing. The streaming block lives in
// `thinking` like `streamText` (a hidden chat keeps it; a redraw draws it
// again), and finished ones come back from the transcript (history.nim
// keeps their text), drawn closed. A subagent's thinking shows in its tab
// (see "subagents").
//
// Task list (decided 2026-12-03, docs/chat.md "Task list"). Claude's
// `TaskCreate` / `TaskUpdate` calls make a checklist (tasklist.js builds
// and draws it). Each chat has a `TaskList` fed with every event, drawn or
// not, live or replayed (`feedTasks`), and draws it in the panel above its
// message box (`drawTasks`; never in an aside). The calls leave no card,
// nor does the ToolSearch that loads them. When a turn ends (its `result`;
// in a transcript the next prompt, or its end while no turn runs) a list
// with every task done leaves the panel for a "4 / 4 tasks done" line in
// the log (`finishTasks`). A redraw starts the list again from the
// server's `taskEvents` (the task calls before the loaded part of the
// transcript; `seedTasks`), then the events. Load earlier draws its part
// with a list of its own (`earlierTasks`), for the done lines in it; the
// panel stays as it is. A fork's Claude Code starts with no tasks, so at
// the place a chat was forked (`taskCutAt`: a fork's `at`, a kept aside's
// newest entry when kept) an unfinished list goes (`cutTasks`); the server
// marks that place when it's above the loaded part.
//
// Subagents (decided 2026-12-04, docs/chat.md "Subagents"). An `Agent` call
// (`Task` in older versions) is a card of its own (`agentCard`): the
// subagent's description and a status line, "Reading notes.txt · 2 tools ·
// 14 s" while it runs (`task_progress` events), "Done · 4 tools · 22 s"
// at its end (`task_notification`, the call's result). The chat keeps what
// it knows of each subagent by its call's id (`agents`: the root chat's,
// shared with its subagents' tabs, whose nested cards it updates too); a
// replay gets the final states from the result, the transcript's
// task-notification prompts and the server's `agents` (meta.json's
// `finished`). The main log draws none of a subagent's messages (they carry
// `parent_tool_use_id`): `onSubagent` only tells the editor of its edits
// and wakes the subagent's open tab; their usage never reaches the context
// meter or the cache clock. Approvals for a subagent's tools stay in the
// chat, labelled with its description. A click on a card opens a
// `SubagentView` tab right after the chat's (or the tab it was clicked in):
// "⤷ <description>", read-only, drawn from the subagent's transcript
// (`neel.subagentTranscript`), read again about once a second while it
// runs and at once when a live event of it arrives, from the byte offset
// the last read ended at; uuids keep anything from being drawn twice. Not
// a chat: no message box, not in chats.json or the history list, gone after
// a reload. A background subagent's end shows "↳ Subagent finished: …" in
// the log; the turn Claude Code then starts by itself (its `init` comes
// while no turn is open) counts in `pending`, as in claude.nim.
//
// Background work (decided 2026-12-04, docs/chat.md "Stopping background
// work"). A background subagent (or a command Claude runs in the
// background) goes on after its turn's `result`. The chat keeps Claude
// Code's list of it (`background`, from `background_tasks_changed`, and
// `claudeSessionState` after a reload). While the list isn't empty, Stop
// shows even with no turn open, its tooltip and the status line say what
// runs ("1 subagent running in the background"), and the power button
// counts the chat; the tab's dot stays for turns. Stop is Claude Code's
// interrupt, which ends the turn and everything in the background (the
// server adds a `stop_task` for each command Claude left running). The
// task events of such a command aren't a subagent's (`onAgentEvent` only
// takes known `Agent` calls and `local_agent` starts): its end is a note,
// "↳ Background command finished: …" (`commandNote`). A
// running subagent's card has a stop button of its own (`stopAgent`,
// `neel.claudeStopTask`) that stops only it; the card then ends
// "Stopped", and Claude Code starts a turn by itself for a background
// one. meta.json's `stoppedByUser` (the server's `stopped`) keeps a
// replay or its tab from waiting for a `finished` that never comes.
//
// The editor (editor.js) is told about changes through DOM events on
// `document`: `nimium:file-changed` {path} when an Edit/Write/MultiEdit/
// NotebookEdit tool succeeds, `nimium:nim-files-changed` {changed, deleted}
// just before a turn ends when the server saw `.nim` files change during it
// by any means, Bash included (its `nim-files` event; nimium.nim), and
// `nimium:turn-ended` after each turn (Bash may have changed anything).
// Paths in tool cards open through
// `window.nimiumEditor.openFile`, an Edit's at the edit (see "tool cards").
// The files Claude changed are under review (review.js, the server's
// review.nim); each chat shows them in a bar above its message box (see
// "reviewing Claude's edits").
//
// Earlier chats. `neel.chatHistory` lists the workspace's Claude Code
// transcripts (including sessions started outside Nimium) and
// `neel.chatTranscript` returns one as events shaped like the live ones (see
// src/nimium/history.nim), which go through the same `handle` with
// `replaying` set: no editor events, no scrolling per node. Live events that
// arrive while a transcript loads are queued and played after it, and
// user/assistant events are de-duplicated by `uuid` (live events and
// transcript records share it). A chat whose transcript is gone (moved,
// deleted, the workspace folder renamed) says so instead of staying blank.
// The history dropdown (`pastChats`, decided 2026-12-02) hides a chat
// (`neel.setChatHidden`, Nimium's own list; it moves into a folded "Hidden
// chats (N)") and deletes one after a `confirm`: its tab closes first, then
// `neel.deleteChat` moves what Claude Code keeps of it to the Recycle Bin /
// Trash and forgets Nimium's state for it (history.nim's `trashChat`).
// A chat another Claude Code has open right now (`neel.chatOpenIn`, read
// from Claude Code's live-session files: history.nim "Chats open
// elsewhere") opens as a fork of its newest entry instead (decided
// 2026-12-04, `openPastAsFork`), so two processes never write to one
// transcript; the delete's confirm names that app. Where Claude Code keeps
// no such files, a chat another app wrote in the last 10 minutes gets the
// older warning instead.
//
// Forks (decided 2026-12-02, docs/chat.md). Each main-chain reply text
// carries its transcript entry's uuid (`data-uuid`; a streamed one gets it
// when its `assistant` event arrives, through `streamed`) and icon-only
// Ask aside and Fork buttons shown on hover (`addReplyActs`). `forkChat` opens a tab right after the
// chat's, titled "↳ <title>" (numbered when taken, see "names"), with
// `fork` = {from, at} (kept in chats.json).
// Until its first message nothing runs and the log is the parent's
// transcript up to `at` (`chatTranscript`'s `through`; Load earlier reads
// the parent too, `transcriptId`). The first message starts claude with
// the fork's arguments (`startArgs`): `--fork-session` copies the parent's
// conversation into the fork's own session. The parent is never touched,
// nor are files on disk.
//
// Side questions, "asides" (decided 2026-12-03, docs/chat.md). A throwaway
// read-only fork of a chat, asked in a panel over the editor (aside.js
// places it and draws the selection button). Each is a `Chat` with
// `aside` set to its chat (`asides`: one per chat, the panel shows the
// active chat's): no tab, its pane in `#aside`, no model or mode picker
// (it starts with its chat's model, effort and mode, which keeps the
// prompt cache), nothing saved (not in chats.json, no page-only items).
// Three ways in: the Ask aside icon beside a reply's fork icon (forks at
// that reply), the selection button (the whole conversation, the words
// quoted in its box) and `/btw` (Nimium's own `/` entry, BTW, sent at
// once). `startArgs` asks the server for a read-only session (claude.nim's
// PreToolUse hook); its first message starts with ASIDE_NOTE, so Claude
// knows it can only read and that the chat won't see it. Its replies have
// Insert in chat (`insertFromAside`: quoted with `>` under a "(From a side
// question: …)" label at the chat box's cursor, never sent). × or Escape
// (`closeAside`) and a page reload (`neel.discardAsides` at load) delete
// its session; closing its chat's tab does too. Keep as fork (`keepAside`)
// stops its read-only process and turns it into a tab after its chat's
// (`becomeChat`), named like a fork and redrawn from its transcript; its
// next message starts with KEPT_NOTE (`keptNote`, in chats.json until
// sent), else Claude would go on refusing to edit.
//
// Names (decided 2026-12-02, docs/chat.md). No two chats of the workspace
// share a name: every name the page gives (a new chat's first message cut
// short, a fork's "↳ <title>", one typed in the header) goes through
// `freeTitle` (`neel.chatTitle`, history.nim's `freeTitle`), which numbers
// it "(2)", "(3)", ... against the open tabs and the history list. Names
// are stored in Claude Code too, so its lists and the history list show
// them: a new session's start passes it (`--name`, `startArgs`), and
// `Chat.rename` (`neel.claudeRename`) stores a later one. The header's
// name is a button: a click puts a text box in its place, where Enter or
// leaving it renames and Escape cancels.
//
// Page reloads. The sessions keep running in Nim; `neel.claudeSessionState`
// gives back what the transcript can't: whether a turn is open and the
// approval requests still waiting, which are replayed as fresh events.
//
// Memory (see docs/memory.md). Only the active chat has its messages on the
// page. `hide` empties the log of the others; they keep handling every live
// event (edits reported to the editor, approvals, busy state, the text being
// streamed) without drawing it, and `rebuild` draws the log again from the
// transcript when the chat is shown, the same way a reload does. What the
// transcript lacks comes from elsewhere: approvals still waiting from
// `claudeSessionState`, the reply being streamed from `streamText`, answered
// approvals and Nimium's own notes from the chat's file (see "page-only
// items"), and the last few live events from `recent` (in case the
// transcript lags behind the stream).
// Long chats load by size: the last `CHUNK_BYTES` of the transcript, then
// "Load earlier" / "Load all" at the top (asking first above
// `CONFIRM_ALL_BYTES`). A live chat drops its oldest messages as new ones
// pass `dropAbove`; Load earlier brings them back. Sizes are transcript
// bytes: live events count their stream-json line.
//
// Page-only items (decided 2026-12-02). Answered approval cards and the
// notes only Nimium knows ("Claude exited (code N)", "Turn failed: …",
// "Could not send/stop/answer: …", "Couldn't change the …", a start error)
// are kept in `<workspace>/.nimium/chats/<id>.json` (`neel.loadChatItems`,
// `saveChatItems`: the whole list, at most ITEMS_MAX, oldest dropped,
// saved one at a time), so every redraw (a tab switch, a reload, a chat
// reopened from history, a restart) shows them again. Notes a redraw makes
// itself (`note(…, "none")`: "Stopped." and "compacted" come from
// transcript records, the loading and transcript-missing notes from
// `loadTranscript`) aren't kept, nor the "active in the <app>" warning
// (`"late"`, shown once; kept in `lateNotes` only while the chat is
// hidden). Each item is anchored to the newest transcript entry when it was
// made (`lastUuid`; "" before the first one; a chat hidden since the page
// loaded asks the transcript's newest): a redraw puts it right after that
// entry (`handle`), so items above "Load earlier" show when those entries
// load, and items in entries `dropOldest` removed come back with them. An
// answered approval is the whole card again, marked and without buttons,
// right after the tool card of its `tool_use_id` (else at its anchor: a
// subagent's tool has no card in the transcript). Items whose entry isn't
// in the transcript (a rewound branch) go at the end once all of it is
// drawn. `placed` maps each item to its node in the current drawing, so
// none is drawn twice.
//
// Claude Code not usable. `claudeBanner` shows, above the chats, what's
// wrong and the fix: not installed (install guide) or not signed in
// (`claude auth login`). `neel.claudeAvailability` (`claude --version`,
// `claude auth status`; no tokens, about 0.3 s) runs after the page loads,
// from "Check again", when a chat fails to start, and when its claude
// exits with an error. A live turn that fails
// with `authentication_failed` shows it too, and its process is stopped so
// the next message starts a fresh one (with `--resume`) after the sign-in.
// A chat whose transcript is gone (`startup_failure_reason`
// `resume_target_not_found`) says so instead of "Turn failed" and "Claude
// exited" (macOS pass, 2026-12-07; seen signed out with `HOME` at an empty
// folder, where the check then brings the banner back).
// Everything else on the page works without Claude.
//
// The message box grows with its text (`fitInput`): from 2 lines up to 16,
// or half the pane if that's less, then it scrolls. It's measured on input,
// on send, and by a ResizeObserver on the pane, which also covers the
// splitter, folding and a hidden tab being shown. Meanwhile the log keeps
// its distance from the bottom, so a log scrolled to the end stays there.
// The bar on the box's top edge drags it taller (`dragHeight`, up to 70% of
// the pane): the box never gets smaller than that and still grows with its
// text. The dragged height belongs to the message being written: each tab
// keeps its own until Send, a double-click on the bar goes back to auto,
// and it isn't saved.
//
// Context and usage. The meter left of Send shows how full the context
// window is: the input side of the last main-thread API call (new input
// plus both cache counts), from `message_start` and `assistant` events, and
// from the transcript's assistant events (history.nim keeps their counts) for
// a reopened chat. The window's size comes from a `result`'s `modelUsage`
// or from `get_context_usage` (with the compaction point), and is kept in
// chats.json with the chat, so a reload or a restart draws the whole meter
// at once; `contextWindows` / `compactPoints` share what's known by model.
// A first reply in a page that doesn't know the model's window yet shows
// the tokens alone until its `result`. The meter turns amber at 80% of the
// compaction point, guessed as the window minus `COMPACT_BUFFER_GUESS`
// until the details have told it.
// A click opens a popover over the log with what `/context` and `/usage`
// show: `neel.claudeInfo` writes a control request that spends no tokens,
// and the `control_response` with its id settles `info`'s promise. It asks
// when the popover opens, never by itself; a reopened chat's process is
// started (with --resume, no tokens) to answer, a new chat's isn't (that
// would fix its model). The account's limits are the same in every chat, so
// a chat without a process asks a running one. The system tools fold to
// the names of the last `init`, also kept in chats.json: a process started
// again sends no `init` before its first turn. The popover closes when its
// chat stops being the active one.
//
// Prompt cache (decided 2026-12-02). A clock right of the meter shows
// whether the chat's prompt cache is still warm: hot (orange-red), warm in
// its last quarter (amber: send something soon to keep it), cold once
// expired (blue: the next message writes the whole context to the cache
// again), grey before anything is cached. The server never says when it
// expires, so it's worked out: each main-thread API call starts the cache's
// lifetime again, from the call's first sighting (`message_start`, else its
// first `assistant` event; one call is several, matched by message id) or
// the transcript's timestamp for a reopened chat. A transcript record with
// no time (a server from before the clock) leaves the clock grey, "not
// known", never taken for a call made now. The lifetime comes from
// the call's `cache_creation` (1 h or 5 min writes; Claude Code writes 1 h,
// 5 min seen in overage), else the last one known, else 1 h. Its hover text
// and its popover (the model picker's, kind "cache") work the time out when
// shown; the popover also has the hit rate of the last turn's first call,
// which says whether that turn really found the cache warm. The color
// changes by itself through one `setTimeout` to the next change (hot to
// warm, warm to cold), only for the active chat and while the page is
// visible; an API call, a turn's end, the chat being shown, the page coming
// back into view or focus, and pointing at the clock draw it again (so a
// timer late after the computer slept is put right then). Nothing else runs.
//
// Model, effort and permission mode. Right of the clock, split by faint
// dots: a model button ("Opus 5.5 · High") and a mode button ("Auto"),
// each opening a popover like the meter's. What they offer comes from
// `neel.claudeChoices` (a short-lived claude asked `list_models` and
// `get_settings` once per page load, no tokens): the aliases first, older
// pinned versions folded under "Older models", the effort levels the model
// supports. A chat keeps `model` and `effort` ("" = the user's Claude Code
// settings, shown as they resolve) and `mode` ("" = the settings'
// `defaultMode`, else Auto) in chats.json, starts its process with them,
// and changes a running one at once through `neel.claudeSet` (a control
// request; its answer settles like `info`'s, and a refusal puts the old
// choice back). Every mode is offered, bypass too (every process starts
// with `--allow-dangerously-skip-permissions`, which only allows it). A
// mode Claude Code changes itself (leaving plan mode) arrives in `init` /
// `status` events and is followed. The header shows the chat's title
// (renamed there, see "names").
//
// Files and folders dropped on the chat from the OS or from the tree, and
// Mod+L in the editor (`nimiumChat.addReferences`), add
// "(Reference: <path>)" to the message box, inline at its cursor (see
// "references in the message box"); nothing is copied.
//
// Slash commands. A message that starts with `/` opens a list of Claude
// Code's commands and skills over the message box (slashlist.js, loaded
// with `import()` and attached to each chat's box; it gets the first look
// at the box's keys). The list is `choices.commands`, from the same
// `initialize` answer as the pickers, minus SLASH_HIDDEN, asked for again
// when it shows and is over a minute old. A command goes to Claude Code as
// an ordinary message; local ones answer with a `<synthetic>` assistant
// message, drawn like any reply. Three would change the session behind the
// page's back, so `submit` handles them itself (decided 2026-12-04):
// `/clear` and its aliases `/new` and `/reset` (by name or alias,
// `slashTyped`) open a new chat in a new tab (`clearChat`) instead of moving
// the process to a new session id; `/model <name>` and `/effort <level>`
// go through the pickers' `choose` (`slashSetting`), so the pickers follow.
// `/effort` values Nimium doesn't know (`ultracode`, typos) still go to
// Claude Code, which answers them.
//
// `@` mentions. A word starting with `@` opens a list of the workspace's
// files and folders (mentionlist.js, loaded and attached the same way); a
// pick puts "(Reference: <path>)" in place of the word, the same form as
// the references below.
//
// Read aloud and Tidy (decided 2026-12-03, docs/chat.md "Voice"). Every
// finished reply text gets a speaker icon (`speakButton`, in
// `addReplyActs`); speech.js does the rest and draws the voice bar above
// the message box. tidy.js puts the Tidy button left of Send. Both are
// loaded with `import()` and use Haiku through `haikuCall` (see "read aloud
// and Tidy" below), which matches the server's `haikuText` pushes by id.
//
// `window.nimiumChat.busyCount()` tells the power button (power.js) how many
// chats are mid-turn or have something running in the background. Each approval request fires `nimium:approval-waiting`
// on `document`, so layout.js can mark the chat's handle when it's folded.
//
// Find in the chat (Mod+F) is chatfind.js: it uses `nimiumChat.active()`
// and `nimium:chat-activated` (fired by `activate`), and needs nothing from
// the renderers here. The pane and its log are focusable (tabindex -1 in the
// template), so a click on plain message text puts the focus in the chat.
// Anything that folds in the chat must be a <details> / <summary> whose text
// stays on the page while closed (CLAUDE.md).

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

// The tool that starts a subagent (see "subagents"): `Agent`, `Task` in
// older Claude Codes.
const AGENT_TOOLS = new Set(["Agent", "Task"]);
const isAgentCall = (block) => AGENT_TOOLS.has(block?.name);
const SUBAGENT_READ_MS = 1000;   // a running subagent's open tab reads its transcript this often
const SUBAGENT_MISSES = 30;      // reads that find no transcript before its tab gives up
const agentViews = new Map();    // `Agent` call id -> its open tab (SubagentView)

// A subagent's state from Claude Code's task status: "done", "failed",
// "stopped", or "" when it doesn't end it.
function agentEnd(status) {
  if (status === "completed") return "done";
  if (status === "failed" || status === "error") return "failed";
  if (status === "killed" || status === "stopped" || status === "cancelled") return "stopped";
  return "";
}
const agentEnded = (state) => state === "done" || state === "failed" || state === "stopped";
// An `Agent` call stopped with the chat's Stop: its result is an error with
// Claude Code's rejection text (the transcript's `toolUseResult` is this
// string), not a subagent that failed.
const AGENT_REJECTED = "User rejected tool use";
const AGENT_REJECTED_TEXT = "The user doesn't want to proceed with this tool use";
// ... and one stopped with its card's stop button (`stop_task`) while
// running in the foreground: "[Request interrupted by user for tool use]".
const AGENT_INTERRUPTED_TEXT = "[Request interrupted";
const AGENT_VERBS = { done: "finished", failed: "failed", stopped: "stopped" };

// What runs in the background (see "background work"), from a
// `background_tasks_changed` event's `tasks` or `claudeSessionState`'s
// `background`: [{taskId, kind, description, parentTaskId}].
function backgroundTasks(list) {
  if (!Array.isArray(list)) return [];
  const str = (v) => (typeof v === "string" ? v : "");
  return list.filter((t) => t && typeof t === "object")
    .map((t) => ({ taskId: str(t.taskId ?? t.task_id), kind: str(t.kind ?? t.task_type),
                   description: str(t.description), parentTaskId: str(t.parentTaskId ?? t.parent_task_id) }))
    .filter((t) => t.taskId);
}

// "1 subagent", "2 subagents and 1 command", "1 task", ...
function backgroundText(tasks) {
  const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const agents = tasks.filter((t) => t.kind === "local_agent").length;
  const commands = tasks.filter((t) => t.kind === "local_bash").length;
  const others = tasks.length - agents - commands;
  return [agents && count(agents, "subagent"), commands && count(commands, "command"),
          others && count(others, "task")].filter(Boolean).join(" and ");
}

function agentSeconds(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

// A card's status line: "Reading notes.txt · 2 tools · 14 s", "Done · 4
// tools · 22 s", ... ("" while nothing is known).
function agentStatusText(info) {
  const parts = [];
  if (info.state === "running") parts.push(info.activity || (info.background ? "Running in the background" : "Starting…"));
  else if (info.state === "done") parts.push("Done");
  else if (info.state === "failed") parts.push("Failed");
  else if (info.state === "stopped") parts.push("Stopped");
  else return "";
  if (info.tools >= 0) parts.push(info.tools === 1 ? "1 tool" : `${info.tools} tools`);
  if (info.ms > 0) parts.push(agentSeconds(info.ms));
  return parts.join(" · ");
}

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

// --- replies as Markdown ---------------------------------------------------------
// markdown.js and diagrams.js are ES modules; this classic script imports
// them, and the chats are restored once they have loaded. Without them
// (a failed load) replies stay plain text.
//
// A text block of a reply is one `.msg.assistant.md-body` drawn by
// `renderReply`. While it streams it is drawn again from `streamText`, at
// most every STREAM_RENDER_MS (or four times as long as the last drawing
// took, for very long replies); an open code fence runs to the end. Its
// Mermaid blocks stay code until the block is complete (a half-written
// diagram is an error), then the chat's DiagramSet draws every Mermaid
// block in the log (`drawDiagrams`, also after a transcript is shown); a
// drawing that arrives keeps the log at its bottom if it was there, else
// keeps the reader's place (`keepPlace`).
//
// Safety: no web image is ever requested (`webImages: false`): an injected
// prompt could make Claude write an image URL that carries data out, and
// showing it would send it. Such images are links with their alt text.
// Workspace images (a relative path, or an absolute one inside the
// workspace) come from `GET /workspace/<path>`; `data:image/` loads too.
//
// Links: web links open in a new tab (markdown.js gives them an `href`).
// A path (relative to the workspace root, or absolute inside it) opens in
// the editor's preview tab, at the line of `:12`, `:12:3`, `:12-30` or
// `#L12`; a folder shows in the file tree (`nimiumEditor.showFolder`). A
// path outside the workspace (absolute, or `~/...`) opens read-only with
// the lock (`openNamedFile`), as do tool cards' files outside it. Paths
// in code spans and plain text become such links once the server says
// they exist (see "paths in replies' text");
// `#heading` scrolls to a heading in the same message; other schemes stay
// inert. Code blocks get an icon-only copy button (`.chat-copy`, no text,
// so neither the find bar nor a text selection picks it up). A copy from
// the log is cleaned for Docs and Gmail by richcopy.js (`data-rich-copy`).

let md = null;   // {render, DiagramSet} once loaded
const mdReady = Promise.all([import("./markdown.js"), import("./diagrams.js"), import("./richcopy.js")])
  .then(([m, d]) => { md = { render: m.renderMarkdown, DiagramSet: d.DiagramSet }; })
  .catch((e) => console.warn("Chat replies stay plain text: Markdown not loaded:", e));

// The task list (see "task list"): tasklist.js, loaded before any chat
// exists, since every chat builds its list from its events.
let taskMod = null;   // tasklist.js once loaded; null: no task lists, the calls show as cards
const tasksReady = import("./tasklist.js").then((m) => { taskMod = m; })
  .catch((e) => console.warn("No task lists: tasklist.js not loaded:", e));

const STREAM_RENDER_MS = 100;

function decodePath(s) {
  try { return decodeURIComponent(s); } catch (_) { return s; }
}

// `a/b/../c` -> `a/c`; null when `..` climbs out of the workspace.
function normalizePath(path) {
  const out = [];
  for (const part of path.split(/[\\/]/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  return out.join("/");
}

const isAbsolutePath = (p) => /^[a-z]:[\\/]/i.test(p) || /^[\\/]/.test(p);

// A path from a reply, workspace-relative: relative paths are against the
// workspace root, absolute ones must be inside it (else null).
function replyRel(path) {
  if (!isAbsolutePath(path)) return normalizePath(path);
  const rel = insideRel(path);
  return rel === null ? null : normalizePath(rel);
}

// Hrefs markdown.js would take for schemes: `C:\x\y.nim`, `app.js:12`.
const replyLocalLink = (href) => /^[a-z]:[\\/]/i.test(href) || /^[^\\/?#:]+:\d+(?:[:-]\d+)?$/.test(href);

// Only names the route serves (`ImageTypes` in files.nim).
function replyImageSrc(src) {
  const rel = replyRel(decodePath(src.replace(/[?#].*$/, "")));
  if (!rel || !/\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i.test(rel)) return null;
  return `/workspace/${rel.split("/").map(encodeURIComponent).join("/")}`;
}

const SVG_NS = "http://www.w3.org/2000/svg";
function icon(className, d) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add(className);
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

// The fork button on a reply (see "forks"): icon-only, like the copy button,
// so neither the find bar nor a copy picks it up.
function forkButton() {
  const b = el("button", "chat-fork");
  b.type = "button";
  b.title = "Fork from here: a new chat with the conversation up to this reply";
  b.setAttribute("aria-label", "Fork from here");
  b.append(icon("icon-fork", "M5 2.5v11M5 10.5C5 7 11 8 11 3.5M9 5.5l2-2 2 2"));
  return b;
}

// Ask aside, beside the fork button (see "side questions").
function asideButton() {
  const b = el("button", "chat-aside");
  b.type = "button";
  b.title = "Ask aside: a side question about the conversation up to this reply; nothing goes into this chat";
  b.setAttribute("aria-label", "Ask aside");
  b.append(icon("icon-aside", "M2.5 3.5h8a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1H6l-2.5 2.5V10h-1a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1ZM11.5 6h2a1 1 0 0 1 1 1v4.5a1 1 0 0 1-1 1h-.5v2l-2-2H8.5"));
  return b;
}

// Read aloud, on every finished reply text (see "read aloud and Tidy"):
// speech.js draws its states (preparing: a pulse; speaking: a stop square).
function speakButton() {
  const b = el("button", "chat-speak");
  b.type = "button";
  b.title = "Read aloud";
  b.setAttribute("aria-label", "Read aloud");
  b.setAttribute("aria-pressed", "false");
  b.append(icon("icon-speak", "M2.5 6h2.5l3.5-3v10l-3.5-3H2.5zM10.5 5.5a3.5 3.5 0 0 1 0 5M12.25 3.75a6 6 0 0 1 0 8.5"),
           icon("icon-stop", "M4.5 4.5h7v7h-7z"));
  return b;
}

// Insert in chat, on an aside's reply (see "side questions").
function insertButton() {
  const b = el("button", "chat-insert");
  b.type = "button";
  b.title = "Insert in chat: this answer, quoted, into the chat's message box";
  b.setAttribute("aria-label", "Insert in chat");
  b.append(icon("icon-insert", "M8 2v8M4.5 6.5 8 10l3.5-3.5M2.5 13.5h11"));
  return b;
}

function copyButton() {
  const b = el("button", "chat-copy");
  b.type = "button";
  b.title = "Copy code";
  b.setAttribute("aria-label", "Copy code");
  b.append(icon("icon-copy", "M5.5 5.5h7v8h-7zM3.5 10.5v-8h7"),
           icon("icon-done", "M3 8.5l3 3 7-7"));
  return b;
}

async function copyCode(button) {
  const code = button.parentElement.querySelector("pre code") ?? button.parentElement.querySelector("pre");
  if (!code) return;
  const ok = await copyText(code.textContent, code);
  const label = ok ? "Copied" : /mac/i.test(PLATFORM) ? "Press Cmd+C" : "Press Ctrl+C";
  button.classList.toggle("copied", ok);
  button.title = label;
  button.setAttribute("aria-label", label);
  clearTimeout(button.copyTimer);
  button.copyTimer = setTimeout(() => {
    button.classList.remove("copied");
    button.title = "Copy code";
    button.setAttribute("aria-label", "Copy code");
  }, 1500);
}

// The Clipboard API needs a permission some hosts deny (the Claude desktop
// app's browser pane does); execCommand("copy") on a selection doesn't.
// Without either, `node` is left selected for Ctrl+C.
async function copyText(text, node) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    window.getSelection().selectAllChildren(node);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { /* left selected: Ctrl+C */ }
    if (ok) window.getSelection().removeAllRanges();
    return ok;
  }
}

// A link in a reply (classified by markdown.js): see the section's header.
async function followReplyLink(link) {
  const notice = (text, isError) => window.nimiumEditor?.notice(text, isError);
  if (link.dataset.mdAnchor !== undefined) {
    const id = decodePath(link.dataset.mdAnchor);
    link.closest(".msg")?.querySelector(`[data-md-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start" });
    return;
  }
  const raw = link.dataset.mdHref;
  if (raw === undefined) return;
  const hash = raw.indexOf("#");
  let path = decodePath((hash < 0 ? raw : raw.slice(0, hash)).replace(/\?.*$/, ""));
  const fragment = hash < 0 ? "" : raw.slice(hash + 1);
  let line = /^L(\d+)/i.exec(fragment)?.[1] ?? null, col = 1;
  const m = /:(\d+)(?:([:-])(\d+))?$/.exec(path);
  if (m) {
    path = path.slice(0, m.index);
    line = m[1];
    if (m[2] === ":") col = +m[3];
  }
  if (!path) return;
  if (/^~(?:[\\/]|$)/.test(path) || (isAbsolutePath(path) && insideRel(path) === null)) {
    openNamedFile(path, line, col);
    return;
  }
  const rel = replyRel(path);
  if (rel === null) { notice(`${path} isn't in the workspace.`, true); return; }
  openWorkspacePath(rel, line, col);
}

// A workspace path from a chat: a file in the editor (at `line`, when
// given), a folder in the tree.
async function openWorkspacePath(rel, line, col = 1, { toLine, find } = {}) {
  const notice = (text, isError) => window.nimiumEditor?.notice(text, isError);
  const editor = window.nimiumEditor;
  if (!editor) return;
  if (rel === "") { editor.showFolder(""); return; }
  let stat;
  try {
    stat = await neel.statFile(rel);
  } catch (e) {
    notice(`Can't open ${rel}: ${e.message}`, true);
    return;
  }
  if (!stat.exists) notice(`No such file or folder: ${rel}`, true);
  else if (stat.isDir) editor.showFolder(rel);
  else if (line || find) editor.reveal(rel, line ? +line : null, col, { toLine, find });
  else editor.openFile(rel);
}

// A path from a chat that may be outside the workspace (absolute, or
// `~/...`): the server resolves it (`chatFile`) and lets the page read it
// only if a chat named it (nimium/outside.nim). Outside files open in a
// read-only tab with the lock, like the stdlib's; a `~` path that lands in
// the workspace opens as usual. `opts` ({toLine, find}) as for
// nimiumEditor.reveal.
async function openNamedFile(path, line, col = 1, opts = {}) {
  const editor = window.nimiumEditor;
  if (!editor) return;
  let f;
  try {
    f = await neel.chatFile(path);
  } catch (e) {
    editor.notice(`Can't open ${path}: ${e.message}`, true);
    return;
  }
  if (f.inside) openWorkspacePath(f.rel, line, col, opts);
  else if (!f.exists) editor.notice(`No such file: ${f.display}`, true);
  else if (f.isDir) editor.notice(`${f.display} is a folder outside the workspace.`, true);
  else editor.openExternal(f.path, f.display, line ? +line : null, col, opts);
}

// --- paths in replies' text --------------------------------------------------
//
// Claude Code writes `src/app.js:42` or `C:\...\notes.md` far more often
// than Markdown links, so paths in a reply's code spans and plain text
// become links too, but only once the server has said they exist
// (`chatPaths`, one stat each; nimium/outside.nim's `openable`): a code
// span like `std/os` or `and/or` in prose never becomes a dead link.
// Candidates (`pathCandidate`): in code spans, absolute and `~/` paths
// (spaces allowed), relative paths with a `/` or `\`, and bare file names
// (`app.js`); in plain text only clear ones: absolute and `~/` paths,
// relative paths whose last part has an extension, and bare names with a
// line (`app.js:42`). Each may end in `:12`, `:12:3` or `:12-30`. A bare
// name links to the workspace's one file of that name (or the one at the
// root), from quick open's file list, walked at most once per turn and
// only when a reply has a bare name.
//
// Every drawing of a reply (`renderReply`, while streaming too) links the
// paths already answered, from `pathAnswers`, at once. A finished reply's
// new candidates wait in `pathQueue` until its `assistant` event has
// passed (the server notes the paths a chat names from that event, so a
// file outside the workspace is only openable after it), then go in one
// call (`flushPaths`; a replayed chat's replies too). After a turn, the
// file list and the "no" answers are forgotten: the turn may have made
// those files.

const pathAnswers = new Map();   // path as written -> what the link opens, or null
const pathQueue = new Set();     // paths to ask about
const pathNodes = new Set();     // reply nodes waiting for answers
let pathFlushTimer = 0;
let fileNames = null;            // Promise of Map: file name -> workspace paths

const LINE_SUFFIX = /:\d+(?:[:-]\d+)?$/;
const REL_PATH = /^[\p{L}\p{N}_.\-+@\\/]+$/u;
const BARE_NAME = /^[\p{L}\p{N}_.\-+@]*[\p{L}\p{N}_\-]\.\p{L}[\p{L}\p{N}]{0,9}$/u;
const HAS_EXT = /[\p{L}\p{N}_\-]\.\p{L}[\p{L}\p{N}]{0,9}$/u;

// `{path, suffix, bare}` for text that may be a path (see the section's
// header), else null. `code`: a whole code span, not a word of prose.
function pathCandidate(text, code) {
  const s = text.trim();
  if (!s || s.length > 1024 || /[\n<>|"*?]/.test(s) || /^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null;
  const m = LINE_SUFFIX.exec(s);
  const suffix = m ? m[0] : "";
  const path = m ? s.slice(0, m.index) : s;
  const drive = /^[a-z]:[\\/]/i.test(path);
  if (path.slice(drive ? 2 : 0).includes(":")) return null;
  if (drive || /^~[\\/]./.test(path) || /^\/[^\\/\s]/.test(path)) {
    return code || !/\s/.test(path) ? { path, suffix, bare: false } : null;
  }
  if (!REL_PATH.test(path) || !/\p{L}/u.test(path) || path.startsWith("-")) return null;
  if (/[\\/]/.test(path)) {
    if (!code && !HAS_EXT.test(path)) return null;
    return { path, suffix, bare: false };
  }
  if (!BARE_NAME.test(path) || (!code && !suffix)) return null;
  return { path, suffix, bare: true };
}

// Links the answered paths in a drawn reply, and queues the rest.
// `ask`: the reply is finished (only those are asked about).
function linkPaths(node, ask) {
  let waiting = false;
  const answer = (c) => {
    if (pathAnswers.has(c.path)) return pathAnswers.get(c.path);
    if (ask) { pathQueue.add(c.path); waiting = true; }
    return null;
  };
  for (const code of node.querySelectorAll("code.md-code")) {
    if (code.closest("a, pre, .md-link-inert")) continue;
    const c = pathCandidate(code.textContent, true);
    const target = c && answer(c);
    if (!target) continue;
    const a = pathLink(target + c.suffix);
    code.replaceWith(a);
    a.append(code);
  }
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
    acceptNode: (t) => t.parentElement.closest("a, code, pre, kbd, .md-link-inert")
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const texts = [];
  while (walker.nextNode()) if (/[\\/:]/.test(walker.currentNode.data)) texts.push(walker.currentNode);
  for (const t of texts) {
    const s = t.data;
    let last = 0, out = null;
    for (const w of s.matchAll(/[^\s\\/:]*[\\/:]\S*/g)) {   // prose paths have a separator or a line
      const word = /^[(\["'<*_]*(.*?)[)\]"'>.,;:!?*_]*$/.exec(w[0])[1];
      const c = word && pathCandidate(word, false);
      const target = c && answer(c);
      if (!target) continue;
      const at = w.index + w[0].indexOf(word);
      out ??= document.createDocumentFragment();
      out.append(s.slice(last, at));
      const a = pathLink(target + c.suffix);
      a.textContent = word;
      out.append(a);
      last = at + word.length;
    }
    if (!out) continue;
    out.append(s.slice(last));
    t.replaceWith(out);
  }
  if (waiting) pathNodes.add(node);
}

function pathLink(href) {
  const a = el("a", "md-link");
  a.tabIndex = 0;
  a.setAttribute("role", "link");
  a.dataset.mdHref = href;
  a.title = href;
  return a;
}

// Asks about the queued paths soon, in one call (see the section's header).
function schedulePathCheck() {
  if (!pathQueue.size || pathFlushTimer) return;
  pathFlushTimer = setTimeout(flushPaths, 0);
}

async function flushPaths() {
  pathFlushTimer = 0;
  const paths = [...pathQueue].filter((p) => !pathAnswers.has(p));
  const nodes = [...pathNodes];
  pathQueue.clear();
  pathNodes.clear();
  if (!paths.length) return;
  const bare = paths.filter((p) => !/[\\/]/.test(p));
  const other = paths.filter((p) => /[\\/]/.test(p));
  try {
    const [names, found] = await Promise.all([
      bare.length ? workspaceFileNames() : null,
      other.length ? neel.chatPaths(other) : [],
    ]);
    for (const p of bare) {
      const rels = names.get(p) ?? [];
      pathAnswers.set(p, rels.length === 1 ? rels[0] : rels.includes(p) ? p : null);
    }
    other.forEach((p, i) => pathAnswers.set(p, found[i] ? p : null));
  } catch (e) {
    console.warn("Paths in replies not checked:", e);
    return;
  }
  for (const node of nodes) if (node.isConnected) linkPaths(node, false);
}

// The workspace's files by name (quick open's list), once per turn.
function workspaceFileNames() {
  fileNames ??= neel.listFiles().then((list) => {
    const names = new Map();
    for (const rel of list.paths) {
      const name = rel.slice(rel.lastIndexOf("/") + 1);
      if (!names.has(name)) names.set(name, []);
      names.get(name).push(rel);
    }
    return names;
  }).catch((e) => { fileNames = null; throw e; });
  return fileNames;
}

document.addEventListener("nimium:turn-ended", () => {
  fileNames = null;
  for (const [p, target] of pathAnswers) if (target === null) pathAnswers.delete(p);
  schedulePathCheck();
});

// Long chats (see "earlier messages").
const CHUNK_BYTES = 3_000_000;         // transcript bytes per load
const CONFIRM_ALL_BYTES = 50_000_000;  // Load all asks first above this
const RECENT_EVENTS = 20;              // live events kept for a rebuild

// Page-only items (see "page-only items"): at most this many per chat, the
// oldest dropped first; an approval's strings are cut like its card's body.
const ITEMS_MAX = 300;
const ITEM_TEXT_MAX = 4000;

// A copy of a tool's input small enough to keep: long strings cut, deep or
// long lists and objects shortened (the card shows only a few fields).
function clipValue(v, depth = 0) {
  if (typeof v === "string") return v.length > ITEM_TEXT_MAX ? v.slice(0, ITEM_TEXT_MAX) : v;
  if (v === null || typeof v !== "object") return v;
  if (depth > 3) return null;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => clipValue(x, depth + 1));
  return Object.fromEntries(Object.entries(v).slice(0, 50).map(([k, x]) => [k, clipValue(x, depth + 1)]));
}

// The items a chat's file holds, without anything malformed.
function validItems(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((it) => it && typeof it === "object" && typeof it.anchor === "string" &&
    (it.kind === "note" ? typeof it.text === "string"
      : it.kind === "approval" && typeof it.request === "object" && it.request !== null));
}

function sizeText(n) {
  return n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`;
}

const filePathOf = (input) => input?.file_path ?? input?.notebook_path;

function toolDetail(input) {
  if (!input || typeof input !== "object") return "";
  const v = filePathOf(input) ?? input.command ?? input.pattern ??
            input.url ?? input.query ?? input.description ?? input.prompt ?? "";
  return typeof v === "string" ? relPath(v) : "";
}

// --- tool cards ---------------------------------------------------------------------
//
// An Edit (or MultiEdit) card opens its file at the edit, with the changed
// lines selected: the first hunk of the result's `structuredPatch`, a
// diff of the file after the edit (live: the user event's
// `tool_use_result`; replayed: history.nim's trimmed copy; see FINDINGS.md).
// Without one (the result hasn't come, failed, or has no patch) the first
// match of the input's `new_string` (MultiEdit: the first edit's) is
// selected (`find`, editor.js). Not found, or nothing to find, the file
// opens as any other card's does: at the top, or an open tab where it was.
// The lines are those right after the edit; later edits above it shift them.

const EDIT_PLACE_TOOLS = new Set(["Edit", "MultiEdit"]);

// {line, toLine}: the new file's lines the first changing hunk added
// (toLine < line when it only removed lines: the cursor goes where they were).
function patchPlace(patch) {
  if (!Array.isArray(patch)) return null;
  for (const hunk of patch) {
    let n = hunk?.newStart;
    if (!Number.isInteger(n) || !Array.isArray(hunk.lines)) continue;
    let first = null, last = null;
    for (const l of hunk.lines) {
      const c = typeof l === "string" ? l[0] : " ";
      if (c === "+") { first ??= n; last = n; n++; }
      else if (c === "-") first ??= n;
      else if (c !== "\\") n++;   // "\ No newline at end of file" is no line
    }
    if (first !== null) return { line: Math.max(1, first), toLine: last ?? first - 1 };
  }
  return null;
}

// Where an Edit card's link opens: {line, toLine} or {find}, or null.
function editPlace(card, input) {
  if (card?.editPlace) return card.editPlace;
  const text = input?.new_string ?? input?.edits?.[0]?.new_string;
  return typeof text === "string" && text.trim() ? { find: text } : null;
}

// The detail of a tool card or approval: a button that opens the file when
// the tool names one (in the workspace, or outside it with `openNamedFile`),
// plain text otherwise. `place()` says where in the file (editPlace).
function detailNode(tag, className, input, fallback = "", place = null) {
  const file = filePathOf(input);
  const rel = insideRel(file);
  const outside = rel === null && typeof file === "string" &&
    (isAbsolutePath(file) || /^~[\\/]/.test(file));
  if (!rel && !outside) return el(tag, className, toolDetail(input) || fallback);
  const shown = rel || file;
  const node = el(tag, className);
  const link = el("button", "path-link", shown);
  link.type = "button";
  link.title = `Open ${shown}`;
  link.addEventListener("click", () => {
    const at = place?.() ?? null;
    const opts = { toLine: at?.toLine, find: at?.find };
    if (!rel) openNamedFile(file, at?.line ?? null, 1, opts);
    else if (at) window.nimiumEditor?.reveal(rel, at.line ?? null, 1, opts);
    else window.nimiumEditor?.openFile(rel);
  });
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

// --- context and usage (see the header) --------------------------------------------

const contextWindows = new Map();   // model -> its context window, from any result seen or saved
const compactPoints = new Map();    // model -> where Claude Code compacts, from get_context_usage or saved
let infoSeq = 0;                    // numbers `claudeInfo` / `claudeSet` request ids

// --- model, effort and mode (see the header) ---------------------------------------

let choices = null;       // neel.claudeChoices(): models, defaults; null until it answers
let choicesError = "";
const MODES = [
  { value: "default", label: "Ask", note: "Asks before edits and commands" },
  { value: "acceptEdits", label: "Accept edits", note: "Edits files without asking; asks before commands" },
  { value: "plan", label: "Plan", note: "Reads and plans; changes nothing" },
  { value: "auto", label: "Auto", note: "Runs what Claude Code judges safe, without asking" },
  { value: "dontAsk", label: "Don't ask", note: "Refuses anything not allowed in your settings" },
  { value: "bypassPermissions", label: "Bypass", note: "Runs everything without asking", danger: true },
];
const DEFAULT_MODE = "auto";
const EFFORTS = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const SETTING_NAMES = { model: "model", effort: "effort", mode: "permission mode" };

const normalMode = (m) => (m === "manual" ? "default" : m);
const modelEntry = (value) => choices?.models.find((m) => m.value === (value || "default"));
const effortName = (e) => EFFORTS[e] ?? e;

// "Opus 5.5" for the default too (the model it resolves to).
function modelLabel(value) {
  const e = modelEntry(value);
  if (!e) return value ? value[0].toUpperCase() + value.slice(1) : choices ? "Default model" : "Model";
  if (e.value !== "default") return e.displayName;
  return choices.models.find((m) => m.value !== "default" && m.resolvedModel === e.resolvedModel)?.displayName
    ?? e.displayName;
}

let choicesAt = 0;         // when loadChoices last finished (Date.now())
let choicesLoading = null;  // its promise while one runs

function loadChoices() {
  choicesLoading ??= fetchChoices().finally(() => { choicesLoading = null; });
  return choicesLoading;
}

async function fetchChoices() {
  try {
    choices = await neel.claudeChoices();
    choicesError = "";
  } catch (e) {
    choicesError = `Couldn't list the models: ${e.message}`;   // an older list stays
  }
  choicesAt = Date.now();
  for (const c of chats.values()) {
    c.drawPickers();
    if (!c.pickPop.hidden) c.drawPicker();
    c.slash?.update();   // a list showing "Loading commands…"
  }
}

// --- slash commands (see "slash commands" in the header) ----------------------------

// Left out of the list (it can still be typed): `fast` (ruled out, and off
// headless anyway).
const SLASH_HIDDEN = new Set(["fast"]);
let attachSlashList = null;   // slashlist.js's, once loaded
const SLASH_STALE_MS = 60_000;   // an older list is asked for again when it shows

// Nimium's own commands: /btw (see "side questions"; headless Claude Code
// has none), and /clear with Claude Code's aliases for it (see `slashTyped`).
const BTW = { name: "btw", argumentHint: "<question>",
              description: "Ask a side question: Claude sees this chat, read-only, and nothing goes into it" };
const CLEAR = { name: "clear", argumentHint: "[name]", aliases: ["new", "reset"],
                description: "Start a new chat in a new tab, with this one's model, effort and mode; this chat stays as it is (also /new, /reset)" };

// The commands for the list: null while the pickers' data loads. `btw`:
// with Nimium's /btw and /clear (a chat's box, not an aside's). A list
// older than a minute is asked for again (skills added meanwhile), shown
// as it is until the answer comes (loadChoices updates the open lists).
function slashCommands(btw = true) {
  if (choices && Date.now() - choicesAt > SLASH_STALE_MS) loadChoices();
  if (!choices) return choicesError ? (btw ? [BTW, CLEAR] : []) : null;
  const list = (choices.commands ?? []).filter((c) => !SLASH_HIDDEN.has(c.name) && c.name !== "btw" && c.name !== "clear");
  return btw ? [BTW, CLEAR, ...list] : list;
}

// The command a message starts with, by its name or an alias ("clear" for
// "/new"), in any case to be safe; null for none. CLEAR's aliases count
// even before Claude Code's list is in.
function slashTyped(text) {
  const m = /^\/(\S+)/.exec(text);
  if (!m) return null;
  const word = m[1].toLowerCase();
  const c = choices?.commands?.find((c) => c.name.toLowerCase() === word || c.aliases?.some((a) => a.toLowerCase() === word));
  if (c) return c.name;
  return CLEAR.aliases.includes(word) ? CLEAR.name : word;
}

import("./slashlist.js").then((m) => {
  attachSlashList = m.attachSlashList;
  for (const c of chats.values()) c.attachSlash();
}).catch((e) => console.warn("No slash command list: slashlist.js not loaded:", e));

// --- @ mentions (see "@ mentions" in the header) -------------------------------------

let attachMentionList = null;   // mentionlist.js's, once loaded

import("./mentionlist.js").then((m) => {
  attachMentionList = m.attachMentionList;
  for (const c of chats.values()) c.attachMention();
}).catch((e) => console.warn("No @ list: mentionlist.js not loaded:", e));

// The bounds are where rounding would carry into the next form: 9,950 is
// "10k", not "10.0k"; 999,500 is "1M", not "1000k".
function tokensText(n) {
  if (n < 1000) return String(n);
  if (n < 9_950) return `${(n / 1000).toFixed(1)}k`;
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  return `${+(n / 1_000_000).toFixed(2)}M`;
}

// Never "0%" for something, nor "100%" for less than all.
function percentText(part, whole) {
  const p = part / whole * 100;
  if (part > 0 && p < 1) return "<1%";
  if (part < whole && p > 99) return ">99%";
  return `${Math.round(p)}%`;
}

// Until `get_context_usage` has told the compaction point for a model, the
// meter turns amber from this guess: Claude Code compacts this far below
// the window (its autocompact buffer: 33k of Haiku's 1M on 2.1.330,
// FINDINGS.md; other windows not measured). Only for the color: the tick
// and the tooltip show only what's known.
const COMPACT_BUFFER_GUESS = 33_000;

const moneyText = (usd) => `$${usd.toFixed(usd >= 1 ? 2 : 4)}`;

function secondsText(ms) {
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

// --- prompt cache (see the header) ---
const CACHE_TTL_1H = 3_600_000;
const CACHE_TTL_5M = 300_000;
const CACHE_STATES = ["none", "unknown", "hot", "warm", "cold"];
const CACHE_NAMES = { none: "None", unknown: "Not known", hot: "Hot", warm: "Warm", cold: "Cold" };

// "12 min", "1 h 5 min", "3 days"; `ms` of a minute or more.
function spanText(ms) {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h >= 48) return `${Math.round(h / 24)} days`;
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

// "about 42 min left", "expired 5 min ago", ...
function cacheLeftText(state, left) {
  if (state === "cold") return -left < 60_000 ? "expired just now" : `expired ${spanText(-left)} ago`;
  return left < 60_000 ? "under a minute left" : `about ${spanText(left)} left`;
}

function resetText(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const soon = d - Date.now() < 6 * 86_400_000;
  return "resets " + d.toLocaleString([], soon
    ? { weekday: "short", hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// The stacked bar's colors, by category id (Claude Code's own color names
// are for its terminal).
const CATEGORY_COLORS = [
  [/memory/, "var(--accent)"], [/mcp/, "var(--syn-function)"], [/skill/, "var(--syn-pragma)"],
  [/agent/, "var(--syn-number)"], [/message/, "var(--ok)"], [/tool/, "var(--tool)"],
  [/prompt/, "var(--syn-property)"],
];
function categoryColor(c) {
  if (c.kind !== "used") return "";
  for (const [re, color] of CATEGORY_COLORS) if (re.test(c.id ?? "")) return color;
  return "var(--muted)";
}

// What a category folds open to: {items: [name, tokens, className?][],
// note} from the rest of the `get_context_usage` answer. Claude Code gives
// a headless session no per-tool counts for the system tools (nor its
// memory files: FINDINGS.md), so those are the tool names from the last
// `init` (`toolNames`), without numbers. `init` lists the deferred ones too
// without marking them, so with a deferred row the list covers both rows.
function categoryFold(c, r, toolNames) {
  const id = c.id ?? "";
  if (id === "system_tools" && toolNames.length) {
    const deferred = (Array.isArray(r.categories) ? r.categories : []).find((x) => x?.id === "system_tools_deferred");
    return { items: toolNames.filter((t) => !t.startsWith("mcp__")).map((t) => [t, null]),
             note: deferred
               ? `All system tools, for this row and ${deferred.name ?? "the deferred one"} below: ` +
                 "Claude Code doesn't say which is which here, or count them one by one."
               : "Claude Code doesn't count them one by one here." };
  }
  if (/mcp_instructions/.test(id)) {
    return { items: (Array.isArray(r.mcpInstructions) ? r.mcpInstructions : [])
      .filter((x) => typeof x?.tokens === "number").map((x) => [x.serverName ?? x.name ?? "?", x.tokens]) };
  }
  return { items: categoryItems(c, r) };
}

function categoryItems(c, r) {
  const id = c.id ?? "";
  const named = (list, name) => (Array.isArray(list) ? list : [])
    .filter((x) => typeof x?.tokens === "number").map((x) => [name(x), x.tokens]);
  if (/memory/.test(id)) return named(r.memoryFiles, (f) => f.path ?? f.name ?? "?");
  if (/skill/.test(id)) return named(r.skills?.skillFrontmatter, (s) => s.name ?? "?");
  if (/agent/.test(id)) return named(r.agents, (a) => a.agentType ?? a.name ?? "?");
  if (/mcp_tools/.test(id)) {
    const servers = new Map();
    for (const t of Array.isArray(r.mcpTools) ? r.mcpTools : []) {
      if (typeof t?.tokens !== "number" || !!t.isLoaded === !!c.isDeferred) continue;
      const name = t.serverName ?? "?";
      servers.set(name, (servers.get(name) ?? 0) + t.tokens);
    }
    return [...servers];
  }
  if (id === "messages") {
    // The breakdown's own attachment count doesn't add up with the category
    // (seen 2.1.330: 30k of attachments in 7k of messages), so the rest of
    // the category is shown as one row.
    const b = r.messageBreakdown ?? {};
    const num = (n) => typeof n === "number" && n > 0 ? n : 0;
    const items = [["Your messages", num(b.userMessageTokens)], ["Claude's messages", num(b.assistantMessageTokens)],
                   ["Tool calls and results", num(b.toolCallTokens) + num(b.toolResultTokens)]];
    // Each tool's calls and results, biggest first, under their total.
    const byTool = (Array.isArray(b.toolCallsByType) ? b.toolCallsByType : [])
      .map((t) => [t?.name ?? "?", num(t?.callTokens) + num(t?.resultTokens), "ctx-indent"])
      .filter(([, n]) => n > 0)
      .sort((x, y) => y[1] - x[1]);
    items.splice(3, 0, ...byTool);
    const shown = items.filter(([, n]) => n > 0);
    const counted = shown.reduce((sum, [, n, cls]) => cls ? sum : sum + n, 0);
    if (shown.length && c.tokens - counted > 0) shown.push(["Other (reminders, attachments)", c.tokens - counted]);
    return shown;
  }
  return [];
}

function ctxSection(title, sum = "") {
  const sec = el("section", "ctx-sec");
  const head = el("div", "ctx-sec-head");
  head.append(el("span", "", title), el("span", "ctx-sum", sum));
  sec.append(head);
  return sec;
}

function ctxRow(name, tokens, color, dim = false) {
  const row = el("div", dim ? "ctx-row dim" : "ctx-row");
  const swatch = el("span", "ctx-swatch");
  swatch.style.background = color || "transparent";
  swatch.style.border = color ? "" : "1px solid var(--border)";
  row.append(swatch, el("span", "ctx-name", name), el("span", "ctx-lead"), el("span", "ctx-n", tokensText(tokens)));
  return row;
}

// A row that folds open to `items` (a <details>, its text kept on the page).
function ctxFold(row, { items, note = "" }) {
  if (!items.length) return row;
  const details = el("details");
  const summary = el("summary");
  summary.append(row);
  const sub = el("div", "ctx-sub");
  if (note) sub.append(el("div", "ctx-subnote", note));
  for (const [name, n, cls] of items) {
    const r = el("div", cls ? `ctx-row ${cls}` : "ctx-row");
    r.append(el("span", "ctx-name", name));
    if (typeof n === "number") r.append(el("span", "ctx-lead"), el("span", "ctx-n", tokensText(n)));
    r.firstChild.title = name;
    sub.append(r);
  }
  details.append(summary, sub);
  return details;
}

function ctxMessage(sec, text, isError = false) {
  sec.append(el("div", isError ? "ctx-msg error" : "ctx-msg", text));
}

function saveChats() {
  // Stored by Nim in <workspace>/.nimium/chats.json (each run has a new
  // origin, so localStorage would not survive a restart).
  // `context`: the window and compaction point last learned, `tools`: the
  // tool names of the last `init` (see "context and usage"), so the meter
  // and its details are whole again after a reload or a restart.
  const list = [...chats.values()].filter((c) => !c.agent).map((c) => ({
    id: c.id, title: c.title, model: c.model, resumable: c.resumable,
    ...(c.fork ? { fork: c.fork } : {}),
    ...(c.keptNote ? { keptNote: true } : {}),
    ...(c.taskCut ? { taskCut: c.taskCut } : {}),
    ...(c.effort ? { effort: c.effort } : {}), ...(c.mode ? { mode: c.mode } : {}),
    ...(c.meter.max ? { context: { model: c.meter.model, max: c.meter.max, compactAt: c.meter.compactAt } } : {}),
    ...(c.toolNames.length ? { tools: c.toolNames } : {}),
  }));
  neel.saveChatList.send(list);
}

// A chat's name in its tab or header: a cut name keeps its " (2)" in view
// (CSS `.name-num`), since the number is what tells the chats apart.
function fillName(node, title) {
  const m = / \(\d+\)$/.exec(title);
  node.replaceChildren(el("span", "name-base", m ? title.slice(0, m.index) : title));
  if (m) node.append(el("span", "name-num", m[0]));
}

// A name no other chat has (see "names"): `title`, or `title (2)`, ...
// `chat`: the chat it is for (left out of the comparison), null for a new one.
async function freeTitle(title, chat = null) {
  const open = [...chats.values()].filter((c) => c !== chat && !c.agent).map((c) => c.title);
  try {
    return (await neel.chatTitle(title, chat?.id ?? "", open)) || title;
  } catch {
    return title;   // the server is gone: the name as it is
  }
}

class Chat {
  constructor({ id = crypto.randomUUID(), title = "New chat", model = "", effort = "", mode = "",
                resumable = false, context = null, tools = null, fork = null, aside = null,
                keptNote = false, taskCut = "", agent = null } = {}) {
    this.id = id;
    this.title = title;
    // A subagent's tab (see "subagents"): {root, toolUseId}, its chat and
    // the `Agent` call that started it. Read-only, saves nothing.
    this.agent = agent;
    // The subagents the chat knows of, by their `Agent` call's id: {id,
    // agentId, description, background, state, activity, tools, ms, cards}.
    // A subagent's tab uses its root chat's. `agentStates`: the server's
    // final states for a replay (meta.json), by call id too.
    this.agents = new Map();
    this.agentStates = {};
    // A side question (see "side questions"): the chat it is about. Its
    // pane is in the aside panel, it has no tab and saves nothing.
    this.aside = aside;
    // A kept aside whose next message must say it can edit again (KEPT_NOTE).
    this.keptNote = keptNote === true;
    // A kept aside's newest entry when it was kept: its task list starts
    // after it (see "task list").
    this.taskCut = typeof taskCut === "string" ? taskCut : "";
    // A fork (see "forks"): the chat it copies and the entry it stops at.
    // Until its first message it shows that chat's transcript up to there.
    this.fork = typeof fork?.from === "string" && typeof fork.at === "string" ? { from: fork.from, at: fork.at } : null;
    this.model = model;           // "" = Claude Code's default (see "model, effort and mode")
    this.effort = effort;         // "" = the settings' effort for the model
    this.mode = mode;             // "" = the settings' default mode, else Auto
    this.resumable = resumable;   // a transcript exists on disk: start with --resume
    this.running = false;         // the claude process is up
    this.pending = 0;             // turns sent and not yet answered by a `result`
    this.background = [];         // what runs in the background (see "background work")
    this.openTextBlocks = 0;     // text blocks shown from the stream, not yet confirmed
    this.streamed = [];           // their nodes (null while hidden), oldest first: tagged with the uuid
    this.streamingEl = null;
    // Thinking blocks (see "thinking"): the one streaming ({text, start}),
    // drawn or not, its node, and those shown from the stream not yet
    // confirmed by their `assistant` event (nodes, null while hidden).
    this.thinking = null;
    this.thinkingEl = null;
    this.thoughts = [];
    this.tools = new Map();       // tool_use_id -> card element
    this.edits = new Map();       // tool_use_id -> absolute path an edit tool writes
    this.seen = new Set();        // uuids of user/assistant events already shown
    this.asks = new Map();        // request_id -> approval card still waiting, as drawn
    this.authFailed = false;      // this turn failed to sign in: stop the process at its end
    this.quietExit = false;       // Nimium stopped the process itself: no "exited" note
    this.replaying = false;       // handling transcript events, not live ones
    this.loading = false;         // a transcript is loading: live events wait in `queue`
    this.queue = [];              // [event, size] pairs
    this.ready = Promise.resolve();  // settles once the transcript is shown
    this.shown = true;            // the log is drawn (false while hidden: see hide)
    this.gen = 0;                 // bumped by hide: a transcript that arrives later isn't drawn
    this.target = null;           // where `append` puts nodes while earlier messages are drawn
    this.entries = [];            // shown events, oldest first: {uuid, size, at, node}
    this.newEntries = null;       // collects them while earlier messages are drawn
    this.current = null;          // the entry being handled
    this.loadedBytes = 0;         // the entries' sizes added up
    this.dropAbove = 2 * CHUNK_BYTES;  // a live chat drops its oldest entries past this
    this.rest = 0;                // transcript bytes before the first entry that may hold more
    this.earlierBar = null;
    this.loadingEarlier = false;
    this.streamText = "";         // the text block being streamed, drawn or not
    this.streamOpen = false;
    this.renderTimer = 0;         // the streaming block's next drawing
    this.renderCost = 0;          // ms the last one took
    this.diagrams = null;         // DiagramSet, made for the first Mermaid block
    this.recent = [];             // the last live user/assistant events
    // The task list (see "task list"): built from the events, live or
    // replayed; Load earlier's part of the transcript gets its own.
    this.taskList = taskMod ? new taskMod.TaskList() : null;
    this.earlierTasks = null;
    this.lateNotes = [];          // unsaved notes made while hidden ("late")
    // Page-only items (see the header): the chat's saved list, its loading
    // and saving, which item each node on the page shows, the newest uuid.
    this.items = [];              // {kind: "note" | "approval", anchor, ...}, oldest first
    this.itemsChain = null;       // loads the list once; keeps run after it, in order
    this.itemsBroken = false;     // the list didn't load: never saved over
    this.itemsSaving = false;
    this.itemsDirty = false;
    this.itemIndex = null;        // {byAnchor, byTool}, made again after a change
    this.placed = new Map();      // item -> its node in this drawing of the log
    this.lastUuid = null;         // the conversation's newest entry (null: not known yet)
    this.meter = { tokens: null, max: 0, compactAt: 0, model: "" };  // the context meter
    if (typeof context?.model === "string" && context.max > 0) {   // saved by saveChats
      this.meter.model = context.model;
      this.meter.max = context.max;
      this.meter.compactAt = context.compactAt > 0 ? context.compactAt : 0;
      if (!contextWindows.has(context.model)) contextWindows.set(context.model, context.max);
      if (this.meter.compactAt && !compactPoints.has(context.model)) compactPoints.set(context.model, this.meter.compactAt);
    }
    this.savedContext = this.contextKey();   // what chats.json has, so a change is saved
    // The prompt cache (see the header): the last main-thread call's time
    // (0: nothing cached), its message id, the cache's lifetime, the tokens
    // cached, and the read / total input of the last turn's first call.
    this.cache = { at: 0, unknown: false, callId: "", ttl: CACHE_TTL_1H, tokens: 0, newTurn: false, turnRead: 0, turnAll: 0 };
    this.cacheTimer = 0;          // the clock's next color change
    this.cacheTick = 0;           // its popover's countdown, while open
    this.cost = null;             // the conversation's API price (`total_cost_usd`)
    this.nameInput = null;        // the header's text box while renaming (see "names")
    this.renaming = null;         // the last `neel.claudeRename`, while it may still run
    this.lastTurnMs = 0;          // the last turn's `duration_ms`
    // The tools the last `init` listed (names only), saved by saveChats: a
    // process started again doesn't send `init` before its first turn.
    this.toolNames = Array.isArray(tools) ? tools.filter((t) => typeof t === "string") : [];
    this.infoWaits = new Map();   // claudeInfo request id -> {resolve, reject, timer}
    this.detailsGen = 0;          // bumped when the popover closes or opens again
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
    if (!this.aside) $("#tab-list").append(this.tab);   // an aside's waits for Keep as fork

    this.pane = $("#pane-template").content.firstElementChild.cloneNode(true);
    this.log = $(".log", this.pane);
    this.log.dataset.richCopy = "";   // copies paste clean into Docs and Gmail (richcopy.js)
    this.input = $("textarea", this.pane);
    this.sendBtn = $(".send", this.pane);
    this.stopBtn = $(".stop", this.pane);
    this.statusEl = $(".status", this.pane);
    // The footer's run controls wrap below the usage when the chat is
    // narrow (style.css, `.composer-actions`); `wrapped` says they did.
    const actions = $(".composer-actions", this.pane), run = $(".act-run", this.pane);
    new ResizeObserver(() => {
      actions.classList.toggle("wrapped", run.offsetTop > actions.firstElementChild.offsetTop + 4);
    }).observe(actions);
    this.meterBtn = $(".ctx-meter", this.pane);
    this.meterFill = $(".ctx-meter .ctx-fill", this.pane);
    this.meterTick = $(".ctx-meter .ctx-tick", this.pane);
    this.meterText = $(".ctx-meter .ctx-text", this.pane);
    this.pop = $(".ctx-pop", this.pane);
    this.meterBtn.addEventListener("click", () => this.pop.hidden ? this.openDetails() : this.closeDetails());
    this.pane.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (!this.pop.hidden) {
        e.preventDefault();
        this.closeDetails(this.pop.contains(document.activeElement));
      } else if (!this.pickPop.hidden) {
        e.preventDefault();
        this.closePicker(this.pickPop.contains(document.activeElement));
      }
    });
    this.drawMeter();
    this.nameEl = $(".chat-name", this.pane);
    this.nameEl.addEventListener("click", () => { if (!this.aside) this.editName(); });
    this.modelBtn = $(".pick-model", this.pane);
    this.modeBtn = $(".pick-mode", this.pane);
    this.cacheBtn = $(".cache-clock", this.pane);
    this.pickPop = $(".pick-pop", this.pane);
    this.pickKind = "";
    this.modelBtn.addEventListener("click", () => this.togglePicker("model"));
    this.modeBtn.addEventListener("click", () => this.togglePicker("mode"));
    this.cacheBtn.addEventListener("click", () => this.togglePicker("cache"));
    this.cacheBtn.addEventListener("mouseenter", () => this.drawCache());   // fresh hover text
    this.drawPickers();
    this.drawCache();
    $(".composer", this.pane).addEventListener("submit", (e) => { e.preventDefault(); this.submit(); });
    this.slash = null;     // the `/` list (slashlist.js), once loaded
    this.mention = null;   // the `@` list (mentionlist.js), once loaded
    this.tidy = null;      // the Tidy button (tidy.js), once loaded
    this.attachSlash();
    this.attachMention();
    this.attachTidy();
    this.input.addEventListener("keydown", (e) => {
      if (this.tidy?.keydown(e) || this.slash?.keydown(e) || this.mention?.keydown(e)) return;
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.submit(); }
    });
    this.input.addEventListener("input", () => { this.fitInput(); this.slash?.update(); this.mention?.update(); this.tidy?.update(); });
    new ResizeObserver(() => this.fitInput()).observe(this.pane);
    this.dragHeight = 0;
    this.setupGrip($(".composer-grip", this.pane));
    this.stopBtn.addEventListener("click", () => this.stop());
    setupReviewStrip(this);
    this.taskPanel = $(".task-panel", this.pane);
    this.drawTaskPanel = taskMod ? taskMod.attachTaskPanel(this.taskPanel) : null;
    this.voiceBar = $(".voice-bar", this.pane);
    speech?.attachBar(this.voiceBar);
    // Links and copy buttons in replies (see "replies as Markdown").
    this.log.addEventListener("click", (e) => {
      const copy = e.target.closest?.(".chat-copy");
      if (copy) { copyCode(copy); return; }
      const fork = e.target.closest?.(".chat-fork");
      if (fork) { forkChat(this, fork.closest(".msg")?.dataset.uuid); return; }
      const ask = e.target.closest?.(".chat-aside");
      if (ask) { openAside(this, { at: ask.closest(".msg")?.dataset.uuid ?? "" }); return; }
      const speak = e.target.closest?.(".chat-speak");
      if (speak) {
        if (!speech) window.nimiumEditor?.notice("Read aloud isn't loaded yet.", true);
        else speech.toggle(speak.closest(".msg"), this.id);
        return;
      }
      const insert = e.target.closest?.(".chat-insert");
      if (insert) { insertFromAside(this, insert.closest(".msg")); return; }
      const stopAgent = e.target.closest?.(".agent-stop");
      if (stopAgent) { this.stopAgent(stopAgent.closest(".agent-card")?.dataset.toolUseId ?? ""); return; }
      const agentCard = e.target.closest?.(".agent-card");
      // A click that ends a text selection in the card selects, not opens.
      if (agentCard && !String(window.getSelection()).trim()) { openAgent(this, agentCard.dataset.toolUseId); return; }
      const link = e.target.closest?.("a.md-link");
      if (!link || link.hasAttribute("href")) return;
      e.preventDefault();
      followReplyLink(link);
    });
    this.log.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches?.("a.md-link:not([href])")) {
        e.preventDefault();
        followReplyLink(e.target);
      } else if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".agent-card")) {
        e.preventDefault();
        openAgent(this, e.target.dataset.toolUseId);
      }
    });
    if (this.aside) this.asideDom();
    else $("#panes").append(this.pane);
    if (this.agent) this.agentDom();
    this.setTitle(this.title);
    this.refresh();
  }

  // An aside's pane (see "side questions"): in the panel, no model or mode
  // picker (it keeps its chat's, which keeps the cache), Keep as fork and
  // × in its header.
  asideDom() {
    this.pane.classList.add("aside-pane");
    this.pane.setAttribute("role", "region");
    this.pane.setAttribute("aria-label", "Side question");
    this.nameEl.disabled = true;
    for (const b of [this.modelBtn, this.modeBtn]) {
      b.hidden = true;
      b.previousElementSibling.hidden = true;   // its dot
    }
    this.input.placeholder = "Ask a side question… Claude sees this chat, read-only; nothing here goes into it.";
    const keep = this.keepBtn = el("button", "aside-keep", "Keep as fork");
    keep.type = "button";
    keep.title = "Keep this side question as a fork: a new chat tab, with every tool from its next message";
    keep.disabled = true;   // until something was asked
    keep.addEventListener("click", () => keepAside(this));
    const close = this.closeBtn = el("button", "icon aside-close", "×");
    close.type = "button";
    close.title = "Close: the side question is discarded";
    close.setAttribute("aria-label", "Close the side question");
    close.addEventListener("click", () => closeAside(this));
    const acts = this.asideActs = el("span", "aside-acts");
    acts.append(keep, close);
    $(".pane-head", this.pane).append(acts);
    $("#aside").append(this.pane);
  }

  // A subagent's tab (see "subagents"): no message box (style.css hides
  // it, with its pickers), the name not editable.
  agentDom() {
    this.pane.classList.add("agent-pane");
    this.nameEl.disabled = true;
    this.tab.querySelector(".close").title = "Close this subagent's tab";
  }

  // The chat whose process the subagent runs in (itself for a chat).
  rootChat() { return this.agent?.root ?? this; }

  // Keep as fork (see "side questions"): the pane moves to the chat panel,
  // with a tab and a whole header.
  becomeChat() {
    this.aside = null;
    this.asideActs.remove();
    this.pane.classList.remove("aside-pane", "active");
    this.pane.setAttribute("role", "tabpanel");
    this.pane.removeAttribute("aria-label");
    this.nameEl.disabled = false;
    for (const b of [this.modelBtn, this.modeBtn]) {
      b.hidden = false;
      b.previousElementSibling.hidden = false;
    }
    this.input.placeholder = $("#pane-template").content.querySelector("textarea").placeholder;
    $("#panes").append(this.pane);
    drawReviewStrip(this);
    this.drawTasks();
  }

  // The `/` list on the message box, once slashlist.js has loaded.
  attachSlash() {
    if (this.slash || !attachSlashList) return;
    // An aside has no /btw (asked at the time: it may become a chat).
    this.slash = attachSlashList(this.input, $(".composer", this.pane),
                                 () => slashCommands(!this.aside));
  }

  // The `@` list on the message box, once mentionlist.js has loaded.
  attachMention() {
    if (this.mention || !attachMentionList) return;
    this.mention = attachMentionList(this.input, $(".composer", this.pane), {
      listFiles: () => neel.listFiles(),
      openPaths: () => window.nimiumEditor?.openPaths() ?? [],
      format: (path) => reference(path),
    });
  }

  // The Tidy button left of Send, once tidy.js has loaded (see "read aloud
  // and Tidy"). Its names: code spans of the last few replies in this log.
  attachTidy() {
    if (this.tidy || !attachTidyButton) return;
    this.tidy = attachTidyButton(this.input, $(".composer-actions", this.pane), {
      haikuCall,
      codeTexts: () => [...this.log.querySelectorAll(".msg.assistant")].slice(-TIDY_REPLIES).reverse()
        .flatMap((m) => [...m.querySelectorAll("code")].map((c) => c.textContent)),
      openPaths: () => window.nimiumEditor?.openPaths() ?? [],
      notice: (text, isError) => window.nimiumEditor?.notice(text, isError),
      onReplaced: () => { this.fitInput(); this.slash?.update(); this.mention?.update(); },
    });
  }

  // Sizes the message box to its text (see the header).
  fitInput() {
    const ta = this.input, log = this.log;
    if (!this.pane.clientHeight) return;   // a hidden tab: measured when shown
    const cs = getComputedStyle(ta);
    const line = parseFloat(cs.lineHeight);
    const border = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const extra = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + border;
    const min = Math.max(2 * line + extra, Math.min(this.dragHeight, this.pane.clientHeight * 0.7));
    const max = Math.max(min, Math.min(16 * line + extra, this.pane.clientHeight / 2));
    const fromBottom = log.scrollHeight - log.scrollTop - log.clientHeight;
    const scroll = ta.scrollTop;
    ta.style.height = "0";   // so scrollHeight is the text's own height
    ta.style.height = Math.min(max, Math.max(min, ta.scrollHeight + border)) + "px";
    // Text added at the end stays in view (setRangeText doesn't scroll to the caret).
    ta.scrollTop = ta.selectionEnd === ta.value.length ? ta.scrollHeight : scroll;
    log.scrollTop = log.scrollHeight - log.clientHeight - fromBottom;
  }

  // The drag bar on the message box's top edge (see the header).
  setupGrip(grip) {
    let startY = 0, startH = 0;
    const move = (e) => {
      this.dragHeight = Math.min(startH + startY - e.clientY, this.pane.clientHeight * 0.7);
      this.fitInput();
    };
    const end = () => {
      grip.classList.remove("dragging");
      document.body.classList.remove("resizing-v");
      grip.removeEventListener("pointermove", move);
    };
    grip.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      startY = e.clientY;
      startH = this.input.offsetHeight;
      grip.setPointerCapture(e.pointerId);
      grip.classList.add("dragging");
      document.body.classList.add("resizing-v");   // the cursor while dragging (style.css)
      grip.addEventListener("pointermove", move);
    });
    grip.addEventListener("lostpointercapture", end);
    grip.addEventListener("dblclick", () => { this.dragHeight = 0; this.fitInput(); this.input.focus(); });
  }

  append(node) {
    if (this.current && !this.current.node) this.current.node = node;
    if (this.target) return this.target.appendChild(node);
    if (this.replaying) return this.log.appendChild(node);
    const nearBottom = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 60;
    this.log.append(node);
    if (nearBottom) this.log.scrollTop = this.log.scrollHeight;
    return node;
  }

  // `keep` (see "page-only items"): "save", a note only the page knows,
  // kept in the chat's file so every redraw shows it again; "late", one shown
  // once, kept only while the chat is hidden (`lateNotes`); "none", a note
  // a redraw makes again (from the transcript, or loadTranscript's own).
  note(text, isError = false, keep = "save") {
    const node = el("div", isError ? "note error" : "note", text);
    if (keep === "save" && !this.replaying && !this.aside && !this.agent) {
      const item = { kind: "note", text, error: isError, anchor: this.lastUuid };
      if (this.shown) this.placed.set(item, node);
      this.keepItem(item);
    }
    if (this.shown) return this.append(node);
    if (keep === "late") this.lateNotes = [...this.lateNotes.slice(-19), node];
    return node;
  }

  // --- page-only items (see the header) ------------------------------------------

  // Runs `fn` once the chat's list has loaded, after every earlier call.
  withItems(fn) {
    this.itemsChain ??= neel.loadChatItems(this.id).then(
      (list) => { this.items = validItems(list); },
      (e) => { this.itemsBroken = true; console.warn("Chat items not loaded:", e); });
    this.itemsChain = this.itemsChain.then(fn).catch((e) => console.warn("Chat items:", e));
    return this.itemsChain;
  }

  // Adds an item to the list and saves it. An anchor not known yet (a
  // chat hidden since the page loaded) is the transcript's newest entry.
  keepItem(item) {
    if (this.aside || this.agent) return;   // thrown away on close: nothing kept
    this.withItems(async () => {
      if (item.anchor === null) item.anchor = this.lastUuid ?? await this.newestInTranscript();
      this.items.push(item);
      if (this.items.length > ITEMS_MAX) this.items.splice(0, this.items.length - ITEMS_MAX);
      this.itemIndex = null;
      this.saveItems();
    });
  }

  async newestInTranscript() {
    if (!this.resumable) return this.fork?.at ?? "";
    try { return (await neel.chatTranscript(this.id, "", 1)).events.at(-1)?.uuid ?? ""; }
    catch (_) { return ""; }
  }

  // One save at a time, so an older list never lands after a newer one.
  saveItems() {
    if (this.itemsBroken) return;
    if (this.itemsSaving) { this.itemsDirty = true; return; }
    this.itemsSaving = true;
    neel.saveChatItems(this.id, this.items)
      .catch((e) => console.warn("Chat items not saved:", e))
      .finally(() => {
        this.itemsSaving = false;
        if (this.itemsDirty) { this.itemsDirty = false; this.saveItems(); }
      });
  }

  // The items by anchor ("" = before the first entry) and by tool_use_id.
  itemsBy() {
    if (!this.itemIndex) {
      const byAnchor = new Map(), byTool = new Map();
      const add = (map, key, it) => { if (!map.has(key)) map.set(key, []); map.get(key).push(it); };
      for (const it of this.items) {
        add(byAnchor, it.anchor, it);
        if (it.kind === "approval" && it.tool_use_id) add(byTool, it.tool_use_id, it);
      }
      this.itemIndex = { byAnchor, byTool };
    }
    return this.itemIndex;
  }

  // Draws items that aren't on the page in this drawing of the log yet.
  placeItems(list) {
    if (!this.shown || !list) return;
    for (const item of list) {
      const old = this.placed.get(item);
      if (old && (old.isConnected || this.target?.contains(old))) continue;
      let node;
      if (item.kind === "note") {
        node = el("div", item.error ? "note error" : "note", item.text);
      } else {
        node = this.approvalCard(item.request);
        this.markAnswered(node, item.allow);
        this.seen.add(item.request_id);   // not drawn again as a waiting request
      }
      this.placed.set(item, node);
      this.append(node);
    }
  }

  setStatus(text) { this.statusEl.textContent = text; }

  // The tab and the header; `hover`: the whole text when `title` is cut.
  setTitle(title, hover = title) {
    this.title = title;
    fillName(this.titleEl, title);
    fillName(this.nameEl, title);
    this.tab.title = hover;
    this.nameEl.title = `${hover}\nClick to rename`;
  }

  // Renaming in the header (see "names"): a text box in the name's place;
  // Enter or leaving it renames, Escape cancels.
  editName() {
    if (this.nameInput) return;
    const input = this.nameInput = el("input", "chat-name-edit");
    input.value = this.title;
    input.maxLength = 80;
    input.spellcheck = false;
    input.setAttribute("aria-label", "Chat name");
    this.nameEl.hidden = true;
    this.nameEl.after(input);
    input.focus();
    input.select();
    const finish = (save) => {
      if (this.nameInput !== input) return;
      this.nameInput = null;
      const text = input.value.replace(/\s+/g, " ").trim();
      const refocus = document.activeElement === input;
      input.remove();
      this.nameEl.hidden = false;
      if (refocus) this.nameEl.focus();
      if (save && text && text !== this.title) this.rename(text);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
  }

  // Gives the chat a name no other chat has and stores it in Claude Code.
  async rename(text) {
    const title = await freeTitle(text, this);
    this.setTitle(title);
    saveChats();
    // A chat with no process gets a short-lived claude for this (about a
    // second): its next start waits for it (`submit`).
    const done = this.renaming = neel.claudeRename(this.id, title);
    try {
      await done;
    } catch (e) {
      window.nimiumEditor?.notice(`Renamed here, but Claude Code didn't store the name: ${e.message ?? e}`, true);
    }
  }

  // --- model, effort and mode (see the header) ---------------------------------

  currentMode() { return normalMode(this.mode || choices?.defaultMode || DEFAULT_MODE); }

  // The effort the next turn runs at, as far as it is known ("" if not).
  currentEffort() {
    const entry = modelEntry(this.model);
    if (entry && !entry.supportedEffortLevels.length) return "";
    if (this.effort) return this.effort;
    if (!choices) return "";
    if (!this.model || this.model === "default") return choices.effort;
    return choices.modelEfforts[entry?.resolvedModel ?? this.model] || choices.effortLevel || "";
  }

  startArgs() {
    // A fork is started as one until its own transcript exists (the server
    // checks), so a first message that failed can simply be sent again.
    // The title is stored with `--name` when the session is new (see "names");
    // an aside has none, and is read-only (see "side questions").
    return [this.model, this.effort, this.currentMode(),
            this.fork?.from ?? "", this.fork?.at ?? "", this.aside ? "" : this.title, !!this.aside];
  }

  // Whose transcript the log shows: a fork's parent until its first message.
  transcriptId() { return this.fork && !this.resumable ? this.fork.from : this.id; }

  drawPickers() {
    const effort = this.currentEffort();
    $(".pick-text", this.modelBtn).textContent = modelLabel(this.model) + (effort ? ` · ${effortName(effort)}` : "");
    const mode = MODES.find((m) => m.value === this.currentMode());
    $(".pick-text", this.modeBtn).textContent = mode?.label ?? this.currentMode();
    this.modeBtn.classList.toggle("danger", !!mode?.danger);
  }

  togglePicker(kind) {
    if (!this.pickPop.hidden && this.pickKind === kind) { this.closePicker(); return; }
    this.closeDetails();
    this.pickKind = kind;
    this.pickPop.hidden = false;
    this.modelBtn.setAttribute("aria-expanded", String(kind === "model"));
    this.modeBtn.setAttribute("aria-expanded", String(kind === "mode"));
    this.cacheBtn.setAttribute("aria-expanded", String(kind === "cache"));
    clearInterval(this.cacheTick);
    this.cacheTick = 0;
    if (kind === "cache") {
      this.drawCache();   // draws the popover too
      this.cacheTick = setInterval(() => this.drawCache(), 10_000);   // its countdown
      return;
    }
    if (!choices && choicesError) loadChoices();   // try again
    this.drawPicker();
  }

  closePicker(focusButton = false) {
    if (this.pickPop.hidden) return;
    this.pickPop.hidden = true;
    clearInterval(this.cacheTick);
    this.cacheTick = 0;
    for (const b of [this.modelBtn, this.modeBtn, this.cacheBtn]) b.setAttribute("aria-expanded", "false");
    if (focusButton) ({ mode: this.modeBtn, cache: this.cacheBtn }[this.pickKind] ?? this.modelBtn).focus();
  }

  pickRow(label, note, checked, pick, danger = false) {
    const b = el("button", danger ? "pick-row danger" : "pick-row");
    b.type = "button";
    b.setAttribute("aria-pressed", String(checked));
    b.append(el("span", "pick-check", checked ? "✓" : ""), el("span", "pick-label", label));
    if (note) b.append(el("span", "pick-note", note));
    b.addEventListener("click", pick);
    return b;
  }

  drawPicker() {
    const pop = this.pickPop;
    const focused = pop.contains(document.activeElement);
    pop.replaceChildren();
    if (this.pickKind === "cache") {
      pop.setAttribute("aria-label", "Prompt cache");
      pop.append(this.cacheSection());
      return;
    }
    if (this.pickKind === "mode") {
      pop.setAttribute("aria-label", "Permission mode");
      const sec = ctxSection("Permission mode");
      const now = this.currentMode();
      for (const m of MODES) {
        sec.append(this.pickRow(m.label, m.note, m.value === now, () => this.choose("mode", m.value), m.danger));
      }
      pop.append(sec);
    } else {
      pop.setAttribute("aria-label", "Model and effort");
      const sec = ctxSection("Model");
      pop.append(sec);
      if (!choices) {
        ctxMessage(sec, choicesError || "Loading…", !!choicesError);
      } else {
        const cur = modelEntry(this.model);
        const row = (m) => this.pickRow(m.displayName, m.description, m === cur,
          () => this.choose("model", m.value === "default" ? "" : m.value));
        const older = choices.models.filter((m) => m.value.startsWith("claude-"));
        for (const m of choices.models) if (!older.includes(m)) sec.append(row(m));
        if (older.length) {
          const d = el("details", "pick-older");
          d.append(el("summary", "", "Older models"), ...older.map(row));
          d.open = older.includes(cur);
          sec.append(d);
        }
        const levels = cur?.supportedEffortLevels ?? [];
        if (levels.length) {
          const es = ctxSection("Effort");
          const seg = el("div", "pick-seg");
          seg.setAttribute("role", "group");
          seg.setAttribute("aria-label", "Effort");
          const now = this.currentEffort();
          for (const l of levels) {
            const b = el("button", "", effortName(l));
            b.type = "button";
            b.setAttribute("aria-pressed", String(l === now));
            b.addEventListener("click", () => this.choose("effort", l));
            seg.append(b);
          }
          es.append(seg);
          pop.append(es);
        }
      }
    }
    if (focused || document.activeElement === this.modelBtn || document.activeElement === this.modeBtn) {
      (pop.querySelector('[aria-pressed="true"]') ?? pop.querySelector("button"))?.focus();
    }
  }

  // A pick from the popover, or a typed /model or /effort (slashSetting):
  // kept for the next start, sent at once to a running process (and taken
  // back if it refuses). False when it was refused.
  async choose(kind, value) {
    const before = { model: this.model, effort: this.effort, mode: this.mode };
    if (kind === "model") {
      this.model = value;
      const levels = modelEntry(value)?.supportedEffortLevels;
      if (this.effort && levels && !levels.includes(this.effort)) this.effort = "";
    } else {
      this[kind] = value;
    }
    if (kind === "mode") this.closePicker(true); else if (!this.pickPop.hidden) this.drawPicker();
    this.drawPickers();
    saveChats();
    if (!this.running) return true;
    try {
      await this.request((id) => neel.claudeSet(this.id, id, kind, kind === "mode" ? this.currentMode() : value));
      return true;
    } catch (e) {
      Object.assign(this, before);
      this.drawPickers();
      if (!this.pickPop.hidden) this.drawPicker();
      saveChats();
      this.note(`Couldn't change the ${SETTING_NAMES[kind]}: ${e.message}`, true);
      return false;
    }
  }

  // `/model <name>` and `/effort <level>` typed by hand (see "slash
  // commands"): the pickers' own change, so they follow. False leaves the
  // message to Claude Code (`/effort ultracode`, a typo, which it answers).
  async slashSetting(kind, arg) {
    const word = arg.toLowerCase();
    let value, unchecked = false;
    if (kind === "effort") {
      if (word !== "auto" && !(word in EFFORTS)) return false;
      value = word === "auto" ? "" : word;   // auto: the settings' effort, as the picker's ""
      const levels = modelEntry(this.model)?.supportedEffortLevels;
      if (value && levels && !levels.includes(value)) {
        this.note(levels.length
          ? `${modelLabel(this.model)} has no ${effortName(value)} effort; it has ${levels.map(effortName).join(", ")}.`
          : `${modelLabel(this.model)} has no effort setting.`, true);
        return true;
      }
    } else {
      // A name the picker lists (its value or its name), "default", or any
      // other: Claude Code takes more names than it lists (`best`, a full
      // model id). A running chat's `set_model` refuses an unknown one; a
      // chat not running starts with it unchecked (`--model` takes any
      // name), so a wrong one fails at its first message.
      const entry = choices?.models.find((m) => m.value.toLowerCase() === word || m.displayName.toLowerCase() === word);
      value = word === "default" || entry?.value === "default" ? "" : entry ? entry.value : arg;
      unchecked = !entry && word !== "default" && !this.running;
    }
    if (await this.choose(kind, value)) {
      const effort = this.currentEffort();
      this.note(kind === "model"
        ? `Model: ${modelLabel(this.model)}${effort ? ` · ${effortName(effort)}` : ""}` +
          (unchecked ? " (a name Nimium doesn't know: Claude Code checks it at the next message)" : "")
        : `Effort: ${effort ? effortName(effort) : "the model's own"}`);
    }
    return true;
  }

  // A mode Claude Code reports (`init`, `status`): it may have changed it itself.
  followMode(mode) {
    if (typeof mode !== "string" || !mode || this.replaying) return;
    mode = normalMode(mode);
    if (mode === this.currentMode()) return;
    this.mode = mode;
    this.drawPickers();
    if (!this.pickPop.hidden && this.pickKind === "mode") this.drawPicker();
    saveChats();
  }

  // --- replies as Markdown -----------------------------------------------------

  // A reply's text block; `final`: complete (not streaming); `uuid`: its
  // transcript entry, where a fork from it stops (see "forks").
  replyNode(text, final, uuid = "") {
    const node = el("div", final ? "msg assistant" : "msg assistant streaming");
    if (!final) node.setAttribute("aria-busy", "true");   // screen readers wait for the end
    if (uuid) node.dataset.uuid = uuid;
    this.renderReply(node, text, final);
    return node;
  }

  // A streamed reply's entry arrived: it can be forked from once drawn whole.
  markForkable(node, uuid) {
    if (!node || !uuid || node.dataset.uuid) return;
    node.dataset.uuid = uuid;
    if (!node.classList.contains("streaming") && node.classList.contains("md-body")) {
      this.addReplyActs(node);
      speech?.decorate(node);   // its key is the uuid now
    }
  }

  // The icons on a finished reply's corner: Read aloud on every one; Ask
  // aside and Fork in a chat (only with its entry's uuid, where both stop,
  // so they may come later: `markForkable`), Insert in chat in an aside.
  addReplyActs(node) {
    let acts = node.querySelector(":scope > .reply-acts");
    if (!acts) node.append(acts = el("span", "reply-acts"));
    if (!acts.querySelector(".chat-speak")) {
      acts.prepend(speakButton());
      speech?.decorate(node);
    }
    if (this.aside) { if (!acts.querySelector(".chat-insert")) acts.append(insertButton()); }
    else if (node.dataset.uuid && !acts.querySelector(".chat-fork")) acts.append(asideButton(), forkButton());
  }

  // Draws `text` into `node`. While streaming, Mermaid blocks are plain code.
  renderReply(node, text, final) {
    node.replyText = text;
    if (!md) { node.textContent = text; return; }
    let frag;
    try {
      frag = md.render(text, {
        imageSrc: replyImageSrc,
        webImages: false,
        localLink: replyLocalLink,
        onEmojiLoaded: () => {
          if (!node.isConnected || node.classList.contains("streaming")) return;   // the stream draws again
          this.renderReply(node, node.replyText, true);
          this.drawDiagrams();
        },
      });
    } catch (e) {
      console.error("Reply not drawn as Markdown:", e);
      node.classList.remove("md-body");
      node.textContent = text;
      return;
    }
    node.classList.add("md-body");
    for (const pre of frag.querySelectorAll("pre.md-pre")) {
      if (pre.dataset.diagram) {
        if (!final) delete pre.dataset.diagram;
        continue;
      }
      const box = el("div", "chat-code");
      pre.replaceWith(box);
      box.append(pre, copyButton());
    }
    node.replaceChildren(frag);
    linkPaths(node, final);
    if (final) this.addReplyActs(node);
  }

  // Draws the streaming block again, soon (see "replies as Markdown").
  scheduleStreamRender() {
    if (this.renderTimer) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = 0;
      if (!this.streamingEl) return;
      const t0 = performance.now();
      const log = this.log;
      // Follows the reply only from the bottom, so the reader can scroll up.
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
      this.renderReply(this.streamingEl, this.streamText, false);
      if (nearBottom) log.scrollTop = log.scrollHeight;
      this.renderCost = performance.now() - t0;
    }, Math.max(STREAM_RENDER_MS, 4 * this.renderCost));
  }

  // Draws the log's Mermaid blocks (finished replies only).
  drawDiagrams() {
    if (!md || !this.shown || !this.log.querySelector('pre[data-diagram="mermaid"]')) return;
    this.diagrams ??= new md.DiagramSet({ around: (oldEl, swap) => this.keepPlace(oldEl, swap), stale: false });
    this.diagrams.apply(this.log);
  }

  // A drawing replacing `oldEl`: the log stays at its bottom if it was
  // there, else the first thing at its top stays where it is.
  keepPlace(oldEl, swap) {
    const log = this.log;
    if (!oldEl.isConnected) { swap(); return; }
    if (log.scrollHeight - log.scrollTop - log.clientHeight < 60) {
      swap();
      log.scrollTop = log.scrollHeight;
      return;
    }
    const top = log.getBoundingClientRect().top;
    let box = log, ref = null;
    while (box) {
      const c = [...box.children].find((n) => n.getBoundingClientRect().bottom > top);
      if (!c || c === oldEl) break;
      if (c.contains(oldEl)) { box = c; continue; }
      ref = c;
      break;
    }
    const before = ref?.getBoundingClientRect().top;
    swap();
    if (ref) log.scrollTop += ref.getBoundingClientRect().top - before;
  }

  // Busy (the tab's dot) only while a turn is open; Stop also while
  // something runs in the background, which it stops too (see "background
  // work").
  refresh() {
    const busy = this.pending > 0;
    const background = this.running && this.background.length > 0;
    this.tab.classList.toggle("busy", busy);
    this.tab.classList.toggle("ended", !this.running && this.resumable && !busy);
    this.stopBtn.hidden = !busy && !background;
    this.stopBtn.title = background
      ? `Stop ${busy ? "the turn and " : ""}what runs in the background (${backgroundText(this.background)})`
      : "Stop the turn";
    if (!busy && this.running) {
      this.setStatus(background ? `${backgroundText(this.background)} running in the background` : "ready");
    }
  }

  // --- the task list (see the header) -----------------------------------------

  // The list the events being handled belong to: Load earlier's own while
  // it draws (its finished lists leave their lines, the panel stays).
  tasksInUse() {
    return this.target ? this.earlierTasks : this.taskList;
  }

  feedTasks(ev) {
    const list = this.tasksInUse();
    if (list?.feed(ev) && list === this.taskList) this.drawTasks();
  }

  // Where this chat's conversation was forked from another's ("" for none).
  taskCutAt() {
    return this.fork?.at || this.taskCut;
  }

  // The fork point was handled: the copied list ends there (TaskList's
  // `forked`), a finished one with its done line.
  cutTasks() {
    const list = this.tasksInUse();
    const subjects = list?.forked();
    if (list === this.taskList) this.drawTasks();
    if (subjects && this.shown && !this.aside) this.append(taskMod.doneLine(subjects));
  }

  drawTasks() {
    if (!this.drawTaskPanel) return;
    if (this.aside) this.taskPanel.hidden = true;   // asides have none
    else this.drawTaskPanel(this.taskList);
  }

  // A turn ended (live: its result; in a transcript: the next prompt, or
  // its end while no turn runs): a list with every task done leaves the
  // panel and becomes a line in the log.
  finishTasks() {
    const list = this.tasksInUse();
    const subjects = list?.close();
    if (!subjects) return;
    if (list === this.taskList) this.drawTasks();
    if (this.shown && !this.aside) this.append(taskMod.doneLine(subjects));
  }

  // Starts `list` again from the task calls before the part of the
  // transcript about to be drawn (history.nim's `taskEvents`). A list
  // finished there has its line above that part.
  seedTasks(list, events) {
    if (!list) return;
    list.reset();
    for (const ev of Array.isArray(events) ? events : []) {
      if (ev?.type === "task-cut") list.forked();
      else list.feed(ev);
    }
    list.close();
    if (list === this.taskList) this.drawTasks();
  }

  // --- earlier messages ----------------------------------------------------------

  // Shows the transcript (when there is one) and puts back what a reloaded
  // page lost: a turn in progress and approvals still waiting. `live`: the
  // session is running in this Nimium process. `past`: the history entry it
  // was opened from, if any. A hidden chat only gets its state back; its
  // log is drawn when it is shown (`rebuild`). Restores run one at a time.
  restore(live, past = null) {
    this.loading = true;
    const run = () => this.restoreNow(live, past);
    this.ready = this.ready.then(run, run);
    return this.ready;
  }

  async restoreNow(live, past) {
    this.loading = true;
    const drawing = this.shown;
    if (drawing) this.clearLog();
    try {
      let state = null;
      if (live) {
        try { state = await neel.claudeSessionState(this.id); } catch (_) { /* ended meanwhile */ }
        this.running = !!state?.running;
        this.pending = state?.openTurns ?? 0;
        this.background = backgroundTasks(state?.background);
        this.refresh();
      }
      if (drawing) await this.withItems(() => {});   // the transcript places them
      if (drawing && (this.resumable || this.fork) && this.shown) await this.loadTranscript();
      if (past?.openIn) {
        this.note(`"${past.title}" is open in ${past.openIn} right now, so it opened here as a fork: ` +
                  "two apps writing to one conversation would mix it up. To continue the original here, " +
                  "close it there and open it again from the history list.", false, "late");
      } else if (past?.openUnknown && maybeOpenElsewhere(past)) {
        this.note(`This chat was active in the ${past.origin} ${ago(past.modified)}. ` +
                  "If it is still open there, continuing here makes both write to the same conversation.", true, "late");
      }
      if (drawing && this.shown) {
        // Items from before the first entry when there's no transcript (else
        // placed already); live events the transcript may not have yet; the
        // items whose entry wasn't found once the whole transcript is drawn;
        // unsaved notes made while hidden.
        const { byAnchor } = this.itemsBy();
        if (this.rest === 0) this.placeItems(byAnchor.get(""));
        this.replaying = true;
        try { for (const ev of this.recentUnseen()) this.handle(ev); } finally { this.replaying = false; }
        if (!this.pending) this.finishTasks();   // the last turn is over
        if (this.rest === 0) this.placeItems(this.items);
        for (const node of this.lateNotes) this.append(node);
        this.lateNotes = [];
        if (this.thinking) this.thinkingEl = this.append(this.thinkingNode(this.thinking.text, -1));
        this.thoughts = this.thinking ? [this.thinkingEl] : [];
        if (this.streamOpen) this.streamingEl = this.append(this.replyNode(this.streamText, false));
        this.openTextBlocks = this.streamOpen ? 1 : 0;
        this.streamed = this.streamOpen ? [this.streamingEl] : [];
      }
      for (const line of state?.pending ?? []) {
        try { this.handle(JSON.parse(line)); } catch (_) { /* not JSON */ }
      }
    } finally {
      this.loading = false;
      const queued = this.queue;
      this.queue = [];
      for (const [ev, size] of queued) this.handle(ev, size);
      if (!this.pending) this.setStatus(this.running ? "ready" : "");
      this.refresh();
      this.drawDiagrams();
      if (this.shown) this.log.scrollTop = this.log.scrollHeight;
    }
  }

  // The live events a redraw must add: those after the newest one the
  // transcript drawn already has. Older ones were left out because they're
  // above the loaded chunk (Load earlier draws them in their place; drawn
  // here they'd land at the bottom and Load earlier would skip them); a
  // subagent's never get here (see "subagents"). With none drawn, all are
  // new, unless only the transcript's last chunk was loaded: then they're
  // all above it.
  recentUnseen() {
    for (let i = this.recent.length - 1; i >= 0; i--) {
      if (this.seen.has(this.recent[i].uuid)) return this.recent.slice(i + 1);
    }
    return this.rest > 0 ? [] : this.recent;
  }

  // Empties the log of a chat that isn't active (see the header). A chat
  // with nothing on disk yet keeps its log.
  hide() {
    if (!this.shown || !this.resumable) return;
    this.shown = false;
    this.gen++;
    this.clearLog();
    this.lateNotes = [];
  }

  // Draws a hidden chat's log again (see the header).
  rebuild() {
    if (this.shown) return this.ready;
    this.shown = true;
    return this.restore(this.running);
  }

  clearLog() {
    this.log.replaceChildren();
    for (const info of this.rootChat().agents.values()) {
      for (const card of info.cards) if (card.owner === this) info.cards.delete(card);
    }
    this.seen.clear();
    this.tools.clear();
    this.asks.clear();
    this.streamingEl = null;
    this.thinkingEl = null;
    this.entries = [];
    this.loadedBytes = 0;
    this.dropAbove = 2 * CHUNK_BYTES;
    this.rest = 0;
    this.earlierBar = null;
    this.placed.clear();
  }

  async loadTranscript() {
    const gen = this.gen;
    const loading = this.note("Loading earlier messages…", false, "none");
    let data;
    const forkView = this.fork && !this.resumable;   // the parent, up to the fork point
    try {
      data = forkView ? await neel.chatTranscript(this.fork.from, "", CHUNK_BYTES, this.fork.at)
                      : await neel.chatTranscript(this.id, "", CHUNK_BYTES, "", this.taskCutAt());
    } catch (e) {
      loading.remove();
      if (gen === this.gen) this.note(`Could not load earlier messages: ${e.message}`, true, "none");
      return;
    }
    loading.remove();
    if (gen !== this.gen) return;   // hidden meanwhile
    // A running chat's transcript may not be written yet; otherwise it was
    // moved or deleted (or the workspace folder was renamed: Claude Code
    // files transcripts under the folder's path).
    if (data.missing && !this.running) {
      this.note(forkView
        ? "The transcript of the chat this one forks wasn't found in ~/.claude/projects: it was moved or deleted, " +
          "or the workspace folder was renamed."
        : "This chat's transcript wasn't found in ~/.claude/projects: it was moved or deleted, " +
          "or the workspace folder was renamed.", false, "none");
      return;
    }
    this.seedTasks(this.taskList, data.taskEvents);
    if (data.agents && typeof data.agents === "object") Object.assign(this.agentStates, data.agents);
    this.replay(data, data.total);
    this.rest = data.rest;
    this.showEarlierBar();
    if (forkView) {
      this.note("A fork of the conversation up to here. Send a message to go on from this point; " +
                "the chat it came from stays as it is. Files on disk are shared, not forked.", false, "none");
    } else if (data.events.length && !this.running) {
      this.note("Send a message to continue this conversation.", false, "none");
    }
  }

  // Handles transcript events; `end`: where the last one's bytes end. The
  // transcript's start (`rest` 0) begins with the items from before its
  // first entry; each entry is followed by those anchored to it (`handle`).
  replay(data, end) {
    this.replaying = true;
    try {
      if (data.rest === 0) this.placeItems(this.itemsBy().byAnchor.get(""));
      data.events.forEach((ev, i) => {
        const at = data.at[i];
        this.handle(ev, (data.at[i + 1] ?? end) - at, at);
      });
    } finally {
      this.replaying = false;
    }
  }

  // The bar at the top of a long chat: Load earlier, Load all.
  showEarlierBar() {
    if (this.rest <= 0) {
      this.earlierBar?.remove();
      this.earlierBar = null;
      return;
    }
    if (!this.earlierBar) {
      const bar = el("div", "chat-earlier");
      const more = el("button", "chat-earlier-more");
      const all = el("button", "chat-earlier-all");
      more.type = all.type = "button";
      more.addEventListener("click", () => this.loadEarlier(false));
      all.addEventListener("click", () => this.loadEarlier(true));
      bar.append(more, all);
      this.earlierBar = bar;
    }
    const [more, all] = this.earlierBar.children;
    more.textContent = `Load earlier (${sizeText(Math.min(CHUNK_BYTES, this.rest))})`;
    all.textContent = `Load all (${sizeText(this.rest)})`;
    all.hidden = this.rest <= CHUNK_BYTES;
    if (this.log.firstChild !== this.earlierBar) this.log.prepend(this.earlierBar);
  }

  async loadEarlier(all) {
    const first = this.entries[0];
    if (this.loadingEarlier || !first) return;
    if (all && this.rest > CONFIRM_ALL_BYTES &&
        !confirm(`Load all earlier messages of this chat? That is ${sizeText(this.rest)} of transcript, ` +
                 "which can make the page slow.")) return;
    const gen = this.gen;
    const buttons = [...this.earlierBar.children];
    this.loadingEarlier = true;
    for (const b of buttons) b.disabled = true;
    let data;
    try {
      data = await neel.chatTranscript(this.transcriptId(), first.uuid, all ? 0 : CHUNK_BYTES, "", this.taskCutAt());
    } catch (e) {
      if (gen === this.gen) window.nimiumEditor?.notice(`Could not load earlier messages: ${e.message}`, true);
      return;
    } finally {
      this.loadingEarlier = false;
      for (const b of buttons) b.disabled = false;
    }
    if (gen !== this.gen) return;
    const frag = document.createDocumentFragment();
    this.target = frag;
    this.newEntries = [];
    this.earlierTasks = taskMod ? new taskMod.TaskList() : null;
    this.seedTasks(this.earlierTasks, data.taskEvents);
    try {
      this.replay(data, first.at >= 0 ? first.at : Math.max(this.rest, data.at.at(-1) ?? 0));
    } finally {
      this.target = null;
      this.earlierTasks = null;
    }
    this.entries = this.newEntries.concat(this.entries);
    this.newEntries = null;
    const fromBottom = this.log.scrollHeight - this.log.scrollTop;
    this.earlierBar.after(frag);
    this.log.scrollTop = this.log.scrollHeight - fromBottom;
    this.drawDiagrams();
    this.rest = data.rest;
    this.dropAbove = Math.max(this.dropAbove, this.loadedBytes + CHUNK_BYTES);
    this.showEarlierBar();
    if (this.rest === 0) this.placeItems(this.items);   // entries not found: at the end
  }

  // A live chat past `dropAbove`: drops its oldest entries down to
  // `dropAbove - CHUNK_BYTES`, keeping the view where it is.
  dropOldest() {
    const keep = this.dropAbove - CHUNK_BYTES;
    let i = 0, bytes = this.loadedBytes, dropped = 0;
    while (i < this.entries.length - 1 && (bytes > keep || !this.entries[i].node)) {
      bytes -= this.entries[i].size;
      dropped += this.entries[i].size;
      i++;
    }
    const first = this.entries[i];
    if (i === 0 || !first.node?.isConnected) return;
    const fromBottom = this.log.scrollHeight - this.log.scrollTop;
    let n = this.earlierBar ? this.earlierBar.nextSibling : this.log.firstChild;
    while (n && n !== first.node) {
      const next = n.nextSibling;
      n.remove();
      n = next;
    }
    this.log.scrollTop = this.log.scrollHeight - fromBottom;
    for (const e of this.entries.splice(0, i)) this.seen.delete(e.uuid);   // Load earlier draws them again
    this.loadedBytes = bytes;
    this.rest = first.at >= 0 ? first.at : this.rest + dropped;
    for (const [id, card] of this.tools) if (!card.isConnected) this.tools.delete(id);
    this.showEarlierBar();
  }

  // --- actions -----------------------------------------------------------------

  async submit() {
    const text = this.input.value.trim();
    if (!text || this.tidy?.busy()) return;   // Tidy replaces the text first
    this.input.value = "";
    this.dragHeight = 0;
    this.fitInput();
    if (!this.aside && /^\/btw(?:\s|$)/.test(text)) {   // Nimium's own (see "side questions")
      openAside(this, { question: text.slice(4).trim() });
      return;
    }
    // Commands that would change the session behind the page's back (see
    // "slash commands").
    const command = slashTyped(text);
    const arg = command ? text.replace(/^\/\S+/, "").trim() : "";
    if (command === "clear") {
      if (this.aside) this.note("A side question can't start a new chat: type /clear in the chat.", true, "none");
      else clearChat(this, arg);
      return;
    }
    await this.ready;
    if ((command === "model" || command === "effort") && arg && await this.slashSetting(command, arg)) return;
    if (this.title === "New chat" && !this.aside) {
      // Named after its first message, numbered when taken (see "names").
      const flat = text.replace(/\s+/g, " ");
      const short = flat.length > 28 ? flat.slice(0, 28).trimEnd() + "…" : flat;
      this.setTitle(short, text);
      const free = await freeTitle(short, this);
      if (this.title === short) this.setTitle(free, text);
    }
    this.append(el("div", "msg user", text));
    this.cache.newTurn = true;   // its next call starts the turn (see "prompt cache")
    this.pending++;
    this.refresh();
    this.setStatus("starting…");
    try {
      if (!this.running) {
        await this.renaming?.catch(() => {});   // a rename's short-lived claude (see rename)
        await neel.claudeStart(this.id, this.resumable, ...this.startArgs());
        this.running = true;
      }
      // An aside's first message says what it is, so Claude doesn't try to
      // edit and knows the chat won't see it; a kept one's next, that it
      // no longer is (see "side questions").
      const note = this.aside && !this.resumable ? ASIDE_NOTE : this.keptNote ? KEPT_NOTE : "";
      await neel.claudeSend(this.id, note + text);
      this.resumable = true;
      this.keptNote = false;
      if (this.aside) this.keepBtn.disabled = false;
      else saveChats();
    } catch (e) {
      this.pending = Math.max(0, this.pending - 1);
      this.note(`Could not send: ${e.message}`, true);
      this.setStatus(this.running ? "ready" : "");
      this.refresh();
      claudeBanner.check();
    }
  }

  async stop() {
    try { await neel.claudeInterrupt(this.id); }
    catch (e) { this.note(`Could not stop: ${e.message}`, true); }
  }

  // The answer is kept with the request (see "page-only items"), so the
  // card comes back answered after a redraw.
  async answer(card, ev, allow) {
    if (card.classList.contains("answered")) return;
    this.markAnswered(card, allow);
    this.asks.delete(ev.request_id);
    const req = ev.request;
    const item = {
      kind: "approval", request_id: ev.request_id, tool_use_id: req.tool_use_id ?? "",
      allow, anchor: card.anchor ?? this.lastUuid,
      request: clipValue({ tool_name: req.tool_name, display_name: req.display_name,
                           description: req.description, input: req.input,
                           ...(typeof req.subagent === "string" ? { subagent: req.subagent } : {}) }),   // what approvalCard shows
    };
    this.placed.set(item, card);
    this.keepItem(item);
    try {
      await neel.claudeRespond(this.id, ev.request_id, allow, allow ? "" : "The user declined this in Nimium.");
    } catch (e) {
      this.note(`Could not answer: ${e.message}`, true);
    }
  }

  // --- context and usage (see the header) ----------------------------------------

  // The input side of a main-thread API call's usage, with its model.
  setContext(usage, model) {
    if (!usage || this.target) return;   // Load earlier: older numbers
    const n = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) +
              (usage.cache_read_input_tokens ?? 0);
    if (!n) return;   // a synthetic message (not signed in)
    this.meter.tokens = n;
    if (model) this.useModel(model);
    this.drawMeter();
  }

  // The model the meter measures: its window and compaction point, when known.
  useModel(model) {
    if (model === this.meter.model) return;
    this.meter.model = model;
    this.meter.max = contextWindows.get(model) ?? 0;
    this.meter.compactAt = compactPoints.get(model) ?? 0;
  }

  // Learned the window or the compaction point: remembered in chats.json,
  // with the model it was measured for.
  learnedContext(max, compactAt) {
    this.meter.max = max;
    this.meter.compactAt = compactAt;
    this.drawMeter();
    const key = this.contextKey();
    if (key === this.savedContext) return;
    this.savedContext = key;
    saveChats();
  }

  contextKey() {
    const { model, max, compactAt } = this.meter;
    return max ? `${model}\n${max}\n${compactAt}` : "";
  }

  drawMeter() {
    const { tokens, max, compactAt } = this.meter;
    const known = tokens !== null;
    this.meterFill.style.width = known && max ? `${Math.min(100, tokens / max * 100)}%` : "0";
    this.meterTick.hidden = !(compactAt && max);
    if (compactAt && max) this.meterTick.style.left = `${compactAt / max * 100}%`;
    const limit = compactAt || (max > COMPACT_BUFFER_GUESS ? max - COMPACT_BUFFER_GUESS : max);
    this.meterBtn.classList.toggle("high", known && limit > 0 && tokens >= 0.8 * limit);
    this.meterText.textContent = !known ? "—"
      : max ? `${tokensText(tokens)} / ${tokensText(max)} · ${percentText(tokens, max)}` : tokensText(tokens);
    let title = !known ? "Context window: nothing sent yet"
      : `Context window: ${tokens.toLocaleString()}` + (max ? ` of ${max.toLocaleString()} tokens` : " tokens");
    if (compactAt) title += `, compacts at ${compactAt.toLocaleString()}`;
    this.meterBtn.title = title + " · click for details";
  }

  // --- prompt cache (see the header) -------------------------------------------

  // A main-thread API call's usage; `id`: its message id, `at`: when (ms).
  noteCache(usage, id, at) {
    if (!usage || this.target) return;   // Load earlier: older calls
    const read = usage.cache_read_input_tokens ?? 0, made = usage.cache_creation_input_tokens ?? 0;
    const all = (usage.input_tokens ?? 0) + read + made;
    if (!all) return;   // a synthetic message (not signed in)
    const c = this.cache;
    if (id && id === c.callId) return;   // the same call again: its first sighting counts
    c.callId = id || "";
    const lives = usage.cache_creation;
    if (lives?.ephemeral_1h_input_tokens > 0) c.ttl = CACHE_TTL_1H;
    else if (lives?.ephemeral_5m_input_tokens > 0) c.ttl = CACHE_TTL_5M;
    c.tokens = read + made;
    // A call with no time (a transcript record without one) is never taken
    // for one made now: the clock says it doesn't know.
    c.unknown = c.tokens > 0 && !Number.isFinite(at);
    c.at = c.tokens > 0 && !c.unknown ? at : 0;
    if (c.newTurn) {
      c.newTurn = false;
      c.turnRead = read;
      c.turnAll = all;
    }
    this.drawCache();
  }

  // The time an event happened: the transcript's, else when it arrived live
  // (`claudeEvents` stamps it), else NaN: a replayed event is never "now".
  static eventTime(ev) {
    const t = Date.parse(ev.timestamp ?? "");
    return Number.isFinite(t) ? t : ev.nimiumAt ?? NaN;
  }

  cacheState(now = Date.now()) {
    const c = this.cache;
    if (!c.at) return { state: c.unknown ? "unknown" : "none", left: 0 };
    const left = c.at + c.ttl - now;
    return { state: left <= 0 ? "cold" : left <= c.ttl / 4 ? "warm" : "hot", left };
  }

  // The clock's color and hover text (and its popover, if open); sets the
  // timer for the next change, for the active chat while the page is visible.
  drawCache() {
    clearTimeout(this.cacheTimer);
    this.cacheTimer = 0;
    const { state, left } = this.cacheState();
    const btn = this.cacheBtn;
    btn.classList.remove(...CACHE_STATES);
    btn.classList.add(state);
    const text = state === "none" ? "Prompt cache: nothing cached yet"
      : state === "unknown" ? "Prompt cache: time of the last call not known"
      : `Prompt cache: ${state}, ${cacheLeftText(state, left)}`;
    btn.title = text + " · click for details";
    btn.setAttribute("aria-label", text);
    if (!this.pickPop.hidden && this.pickKind === "cache") this.drawPicker();
    if ((state === "hot" || state === "warm") && activeId === this.id && document.visibilityState === "visible") {
      const next = state === "hot" ? left - this.cache.ttl / 4 : left;
      this.cacheTimer = setTimeout(() => this.drawCache(), Math.max(0, next) + 250);
    }
  }

  cacheSection() {
    const { state, left } = this.cacheState();
    const c = this.cache;
    const sec = ctxSection("Prompt cache", CACHE_NAMES[state]);
    sec.querySelector(".ctx-sum").classList.add("cache-state", state);
    if (state === "none") {
      ctxMessage(sec, "Nothing cached yet: the cache starts with this chat's first message.");
      return sec;
    }
    if (state === "unknown") {
      ctxMessage(sec, "The transcript doesn't say when this chat's last API call was, so whether " +
        "its cache is still warm isn't known. The next message tells.");
      return sec;
    }
    const kv = el("div", "ctx-kv");
    const add = (k, v) => kv.append(el("span", "", k), el("span", "", v));
    add(state === "cold" ? "Expired" : "Time left", state === "cold"
      ? (-left < 60_000 ? "just now" : `${spanText(-left)} ago`)
      : (left < 60_000 ? "under a minute" : `about ${spanText(left)}`));
    const when = new Date(c.at);
    add("Last API call", when.toDateString() === new Date().toDateString()
      ? when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : when.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));
    add("Lifetime", c.ttl >= CACHE_TTL_1H ? "1 hour" : `${Math.round(c.ttl / 60_000)} min`);
    add("Cached", `${tokensText(c.tokens)} tokens`);
    if (c.turnAll) add("Last turn's start", `${percentText(c.turnRead, c.turnAll)} from cache`);
    sec.append(kv);
    const note = state === "cold"
      ? `The next message writes the whole conversation (about ${tokensText(c.tokens)} tokens) to the cache again, which costs more than reading it.`
      : state === "warm" ? "Send something soon to keep it: each API call starts its lifetime again."
      : "Each API call starts its lifetime again.";
    sec.append(el("div", "ctx-note", note + " Nimium works the time out from the last call: " +
      "Anthropic doesn't report it, and a change of model or tools starts a new cache."));
    return sec;
  }

  // Asks this chat's running claude for `subtype` (see the header).
  info(subtype) { return this.request((id) => neel.claudeInfo(this.id, id, subtype)); }

  // A control request `send(id)` writes; settles with its control_response.
  request(send) {
    const id = `nimium-info-${++infoSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.infoWaits.delete(id);
        reject(new Error("Claude Code didn't answer"));
      }, 20_000);
      this.infoWaits.set(id, { resolve, reject, timer });
      send(id).catch((e) => {
        clearTimeout(timer);
        this.infoWaits.delete(id);
        reject(e);
      });
    });
  }

  onControlResponse(ev) {
    const r = ev.response;
    const wait = this.infoWaits.get(r?.request_id);
    if (!wait) return;   // an interrupt's answer, ...
    this.infoWaits.delete(r.request_id);
    clearTimeout(wait.timer);
    if (r.subtype === "success") wait.resolve(r.response ?? {});
    else wait.reject(new Error(r.error || "Claude Code couldn't answer"));
  }

  failInfo(message) {
    for (const wait of this.infoWaits.values()) {
      clearTimeout(wait.timer);
      wait.reject(new Error(message));
    }
    this.infoWaits.clear();
  }

  closeDetails(focusMeter = false) {
    if (this.pop.hidden) return;
    this.pop.hidden = true;
    this.detailsGen++;
    this.meterBtn.setAttribute("aria-expanded", "false");
    if (focusMeter) this.meterBtn.focus();
  }

  // The popover: what's known at once, then each section as its answer arrives.
  async openDetails() {
    this.closePicker();
    const gen = ++this.detailsGen;
    this.pop.hidden = false;
    this.meterBtn.setAttribute("aria-expanded", "true");
    const context = ctxSection("Context");
    const session = ctxSection("This session");
    const account = ctxSection("Account");
    this.pop.replaceChildren(context, session, account);
    this.drawSession(session, null);
    ctxMessage(context, "Loading…");
    ctxMessage(account, "Loading…");

    if (!this.running && this.resumable) {
      try {
        await neel.claudeStart(this.id, true, ...this.startArgs());   // --resume, no tokens
        this.running = true;
        this.refresh();
      } catch (e) {
        if (gen !== this.detailsGen) return;
        context.lastChild.remove();
        ctxMessage(context, `Could not start Claude Code: ${e.message}`, true);
      }
    }
    if (gen !== this.detailsGen) return;
    const accountFrom = this.running ? this : [...chats.values()].find((c) => c.running);

    if (this.running) {
      this.info("get_context_usage").then(
        (r) => { if (gen === this.detailsGen) this.drawContext(context, r); },
        (e) => { if (gen === this.detailsGen) { context.lastChild.remove(); ctxMessage(context, e.message, true); } });
    } else if (context.lastChild.textContent === "Loading…") {
      context.lastChild.remove();
      ctxMessage(context, "The breakdown shows once this chat has started: send a message.");
    }
    if (accountFrom) {
      accountFrom.info("get_usage").then(
        (r) => {
          if (gen !== this.detailsGen) return;
          if (accountFrom === this) this.drawSession(session, r.session);
          this.drawAccount(account, r);
        },
        (e) => { if (gen === this.detailsGen) { account.lastChild.remove(); ctxMessage(account, e.message, true); } });
    } else {
      account.lastChild.remove();
      ctxMessage(account, "Shown once a chat is running.");
    }
  }

  drawContext(sec, r) {
    const total = r.totalTokens, max = r.maxTokens;
    if (typeof total !== "number" || !(max > 0)) {
      sec.lastChild.remove();
      ctxMessage(sec, "Claude Code's answer had no token counts.", true);
      return;
    }
    // The meter follows the breakdown, which knows the window and the compaction point.
    const compactAt = r.isAutoCompactEnabled && r.autoCompactThreshold > 0 ? r.autoCompactThreshold : 0;
    this.meter.tokens = total;
    if (r.model) {
      this.meter.model = r.model;
      contextWindows.set(r.model, max);
      compactPoints.set(r.model, compactAt);
    }
    this.learnedContext(max, compactAt);
    this.drawMeter();

    sec.replaceChildren(ctxSection("Context", `${tokensText(total)} / ${tokensText(max)} · ${percentText(total, max)}`).firstChild);
    const cats = (Array.isArray(r.categories) ? r.categories : []).filter((c) => typeof c?.tokens === "number");
    const stack = el("div", "ctx-stack");
    const parts = new Map();   // category -> its piece of the bar
    for (const c of cats) {
      const color = categoryColor(c);
      if (!color || !c.tokens) continue;
      const part = el("span");
      part.style.width = `${c.tokens / max * 100}%`;
      part.style.background = color;
      part.title = `${c.name}: ${c.tokens.toLocaleString()}`;
      parts.set(c, part);
      stack.append(part);
    }
    if (this.meter.compactAt) {
      const tick = el("span", "ctx-tick");
      tick.style.position = "absolute";
      tick.style.left = `${this.meter.compactAt / max * 100}%`;
      stack.append(tick);
    }
    sec.append(stack);
    for (const c of cats) {
      const row = ctxRow(c.name ?? c.id ?? "?", c.tokens, categoryColor(c), c.kind !== "used");
      // Pointing at a row or its piece of the bar marks both.
      const part = parts.get(c);
      if (part) {
        const mark = (on) => {
          row.classList.toggle("hot", on);
          part.classList.toggle("hot", on);
          stack.classList.toggle("focus", on);
        };
        for (const node of [row, part]) {
          node.addEventListener("mouseenter", () => mark(true));
          node.addEventListener("mouseleave", () => mark(false));
        }
      }
      sec.append(ctxFold(row, categoryFold(c, r, this.toolNames)));
    }
    const notes = [];
    if (this.meter.compactAt) notes.push(`Compacts at ${tokensText(this.meter.compactAt)}.`);
    else if (r.isAutoCompactEnabled === false) notes.push("Auto-compact is off.");
    if (cats.some((c) => c.kind === "deferred")) notes.push("Deferred tools load only when Claude looks them up.");
    if (notes.length) sec.append(el("div", "ctx-note", notes.join(" ")));
  }

  // `s`: get_usage's `session`, or null for what this page saw itself.
  drawSession(sec, s) {
    const head = sec.firstChild;
    sec.replaceChildren(head);
    const kv = el("div", "ctx-kv");
    const add = (k, v) => kv.append(el("span", "", k), el("span", "", v));
    const cost = typeof s?.total_cost_usd === "number" ? s.total_cost_usd : this.cost;
    add("API price", cost === null ? "—" : moneyText(cost));
    const models = Object.entries(s?.model_usage ?? {}).filter(([, u]) => typeof u?.costUSD === "number");
    if (models.length > 1) for (const [m, u] of models) add(m, moneyText(u.costUSD));
    if (this.meter.model) add("Model", this.meter.model);
    if (typeof s?.total_lines_added === "number") add("Lines", `+${s.total_lines_added} −${s.total_lines_removed ?? 0}`);
    if (s?.total_api_duration_ms > 0) add("API time", secondsText(s.total_api_duration_ms));
    if (this.lastTurnMs) add("Last turn", secondsText(this.lastTurnMs));
    sec.append(kv);
    sec.append(el("div", "ctx-note",
      "What this conversation's tokens cost at API list prices. A subscription isn't billed by the token."));
  }

  drawAccount(sec, r) {
    const head = sec.firstChild;
    sec.replaceChildren(head);
    if (r.subscription_type) {
      head.lastChild.textContent = `${r.subscription_type[0].toUpperCase()}${r.subscription_type.slice(1)} plan`;
    }
    const limits = (r.rate_limits_available && Array.isArray(r.rate_limits?.limits) ? r.rate_limits.limits : [])
      .filter((l) => typeof l?.percent === "number");
    if (!limits.length) {
      ctxMessage(sec, "No plan limits for this sign-in.");
      return;
    }
    const GROUPS = { weekly: "Weekly", five_hour: "5-hour", session: "5-hour", daily: "Daily" };
    const scoped = limits.some((l) => l.scope);
    for (const l of limits) {
      const group = GROUPS[l.group] ?? String(l.group ?? l.kind ?? "Limit").replace(/_/g, " ");
      const scope = l.scope?.model?.display_name ?? l.scope?.surface?.display_name ?? "";
      const label = scope ? `${group} · ${scope}` : scoped ? `${group} · all models` : group;
      const row = el("div", "ctx-limit");
      if (l.severity && l.severity !== "normal" || l.percent >= 80) row.classList.add("warn");
      if (l.is_active === false) row.classList.add("dim");
      const bar = el("span", "ctx-bar");
      const fill = el("span", "ctx-fill");
      fill.style.width = `${Math.min(100, l.percent)}%`;
      bar.append(fill);
      row.append(el("span", "", label), bar,
                 el("span", "ctx-n", `${Math.round(l.percent)}%` + (l.resets_at ? ` · ${resetText(l.resets_at)}` : "")));
      sec.append(row);
    }
  }

  // --- events ------------------------------------------------------------------

  // `size`: the event's bytes in the transcript (or its stream-json line),
  // `at`: its offset in the transcript when it comes from there.
  handle(ev, size = 0, at = -1) {
    // A subagent's messages never go into the log (see "subagents").
    if (ev.parent_tool_use_id && !this.agent &&
        (ev.type === "user" || ev.type === "assistant" || ev.type === "stream_event")) {
      return this.onSubagent(ev);
    }
    if (ev.uuid && (ev.type === "user" || ev.type === "assistant")) {
      if (this.seen.has(ev.uuid)) return;
      this.seen.add(ev.uuid);
      if (!this.replaying) this.recent = [...this.recent.slice(1 - RECENT_EVENTS), ev];
    }
    // The newest entry, which a page-only item is anchored to: live
    // messages and transcript records share uuids; a subagent's are in
    // their own transcript, and Load earlier's are older.
    if (ev.uuid && !this.target && !ev.parent_tool_use_id &&
        (ev.type === "user" || ev.type === "assistant" || (this.replaying && ev.type === "system"))) {
      this.lastUuid = ev.uuid;
    }
    // Every transcript event and live message is an entry (Load earlier
    // starts from the first one); other live events (system, results) are
    // not in the transcript.
    if (this.shown && ev.uuid && (this.replaying || ev.type === "user" || ev.type === "assistant")) {
      this.current = { uuid: ev.uuid, size, at, node: null };
      (this.newEntries ?? this.entries).push(this.current);
      this.loadedBytes += size;
    }
    try {
      switch (ev.type) {
        case "nimium": return this.onNimium(ev);
        case "system": return this.onSystem(ev);
        case "stream_event": return this.onStream(ev);
        case "assistant": return this.onAssistant(ev);
        case "user": return this.onUser(ev);
        case "control_request": return this.onControlRequest(ev);
        case "control_cancel_request": return this.onControlCancel(ev);
        case "result": return this.onResult(ev);
        case "control_response": return this.onControlResponse(ev);
        default: return;  // rate_limit_event, ...
      }
    } finally {
      if (this.replaying && ev.uuid) this.placeItems(this.itemsBy().byAnchor.get(ev.uuid));
      this.current = null;
      if (!this.replaying && !this.loading && this.shown && this.loadedBytes > this.dropAbove) this.dropOldest();
    }
  }

  onNimium(ev) {
    switch (ev.subtype) {
      case "started": this.running = true; break;
      case "error": this.note(ev.message, true); break;
      case "stderr": console.debug(`[claude ${this.id}]`, ev.text); break;
      case "nim-files":
        if (!this.replaying) {
          document.dispatchEvent(new CustomEvent("nimium:nim-files-changed", { detail: {
            changed: Array.isArray(ev.changed) ? ev.changed : [],
            deleted: Array.isArray(ev.deleted) ? ev.deleted : [],
          } }));
        }
        break;
      case "exited":
        this.running = false;
        if (this.quietExit) {
          this.quietExit = false;  // stopped by Nimium after a failed sign-in
        } else if (this.pending > 0 || ev.code !== 0) {
          this.note(`Claude exited (code ${ev.code}). Send a message to resume.`, ev.code !== 0);
          if (ev.code !== 0 && !this.replaying) claudeBanner.check();   // signed out meanwhile?
        }
        this.pending = 0;
        this.background = [];
        this.failInfo("Claude Code exited");
        this.endStreaming();
        this.setStatus("stopped");
        break;
    }
    this.refresh();
  }

  onSystem(ev) {
    if (ev.subtype === "compact_boundary") this.note("The conversation was compacted here.", false, "none");
    // An aside keeps "Aside · <title>": its fork copies the chat's name.
    else if (ev.subtype === "session_title_changed" && typeof ev.title === "string" && ev.title.trim() && !this.aside) {
      this.setTitle(ev.title.trim());
      saveChats();
    }
    else if (ev.subtype === "init") {
      // A turn Claude Code started by itself, after a background subagent
      // ended (see "subagents"): busy until its `result`, as claude.nim counts it.
      if (!this.pending && !this.replaying) {
        this.pending = 1;
        this.cache.newTurn = true;
        this.refresh();
      }
      this.setStatus(ev.model || "");
      this.followMode(ev.permissionMode);
      if (Array.isArray(ev.tools)) {
        const names = ev.tools.filter((t) => typeof t === "string");
        if (names.join("\n") !== this.toolNames.join("\n")) {
          this.toolNames = names;
          saveChats();
        }
      }
      if (ev.model && ev.model !== this.meter.model) {
        this.useModel(ev.model);
        this.drawMeter();
      }
    }
    else if (ev.subtype === "status") {
      this.followMode(ev.permissionMode);
      if (ev.status === "requesting") this.setStatus("working…");
    }
    else if (ev.subtype === "thinking_tokens") this.setStatus("thinking…");
    else if (ev.subtype === "background_tasks_changed") {
      if (!this.replaying) {
        this.background = backgroundTasks(ev.tasks);
        this.refresh();
      }
    }
    else if (/^task_(?:started|progress|updated|notification)$/.test(ev.subtype ?? "")) this.onAgentEvent(ev);
  }

  // --- subagents (see the header) -------------------------------------------------

  // A subagent's live message (`parent_tool_use_id`): not drawn. Its edits
  // still reach the editor, and its open tab reads its transcript now.
  onSubagent(ev) {
    if (ev.type === "stream_event") return;
    for (const block of Array.isArray(ev.message?.content) ? ev.message.content : []) {
      if (ev.type === "assistant" && block?.type === "tool_use") {
        const path = filePathOf(block.input);
        if (EDIT_TOOLS.has(block.name) && typeof path === "string") this.edits.set(block.id, path);
      } else if (ev.type === "user" && block?.type === "tool_result") {
        const path = this.edits.get(block.tool_use_id);
        this.edits.delete(block.tool_use_id);
        if (path && !block.is_error) {
          document.dispatchEvent(new CustomEvent("nimium:file-changed", { detail: { path } }));
        }
      }
    }
    agentViews.get(ev.parent_tool_use_id)?.wake(ev.uuid);
  }

  // What the chat knows of the subagent its `Agent` call `id` started
  // (the root chat's record, made on first use).
  agentInfo(id, description = "") {
    const agents = this.rootChat().agents;
    let info = agents.get(id);
    if (!info) {
      info = { id, agentId: "", description: "", background: false, depth: 0, state: "",
               activity: "", tools: -1, ms: -1, cards: new Set() };
      agents.set(id, info);
    }
    if (description && !info.description) info.description = description;
    return info;
  }

  agentByAgentId(agentId) {
    if (!agentId) return null;
    for (const info of this.rootChat().agents.values()) if (info.agentId === agentId) return info;
    return null;
  }

  // Draws the subagent's state on its cards (in this chat's log and in its
  // subagents' tabs), its tab and its tab's header.
  drawAgent(info) {
    const text = agentStatusText(info);
    const stoppable = info.state === "running" && !!info.agentId && this.rootChat().running;
    for (const card of info.cards) {
      card.classList.toggle("done", info.state === "done");
      card.classList.toggle("failed", info.state === "failed");
      card.classList.toggle("running", info.state === "running");
      card.statusEl.textContent = text;
      card.stopEl.hidden = !stoppable;
      card.stopEl.disabled = !!info.stopping;
    }
    agentViews.get(info.id)?.drawState(info);
  }

  // The card of an `Agent` call: its description and status line, and
  // while it runs a stop button (`stopAgent`); a click elsewhere opens the
  // subagent's tab. Its state, when a replay doesn't know it yet, comes
  // from the server's meta.json (`agentStates`): unfinished and not
  // stopped is running only while its Claude Code still has it (in the
  // background list, or a foreground one while a turn or background work
  // that may have started it goes on).
  agentCard(block) {
    const info = this.agentInfo(block.id);
    const root = this.rootChat();
    const saved = root.agentStates[block.id];
    if (saved) {
      info.agentId ||= typeof saved.agentId === "string" ? saved.agentId : "";
      if (saved.background) info.background = true;
      if (!agentEnded(info.state)) {
        const listed = !!info.agentId && root.background.some((t) => t.taskId === info.agentId);
        const live = root.running && (listed || (!info.background && (root.pending > 0 || root.background.length > 0)));
        info.state = saved.finished ? "done" : saved.stopped || !live ? "stopped" : "running";
      }
    } else if (!info.state && !this.replaying) {
      info.state = "running";
    }
    const card = el("div", "tool agent-card");
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.dataset.toolUseId = block.id;
    card.title = "Open the subagent's conversation in a tab";
    card.append(el("span", "name", block.name), el("span", "detail", info.description || "Subagent"));
    card.statusEl = card.appendChild(el("div", "agent-status"));
    card.stopEl = card.insertBefore(el("button", "agent-stop", "Stop"), card.firstChild);   // floats right
    card.stopEl.type = "button";
    card.stopEl.title = "Stop this subagent";
    card.stopEl.hidden = true;
    card.owner = this;
    info.cards.add(card);
    this.drawAgent(info);
    return card;
  }

  // An `Agent` call's result: done with its counts (a foreground one), or
  // launched in the background (its end comes later); `r` is its
  // `tool_use_result`, when the event's only result is this one.
  agentResult(info, block, r) {
    if (r && typeof r === "object") {
      if (typeof r.agentId === "string") info.agentId ||= r.agentId;
      if (r.isAsync === true || r.status === "async_launched") {
        info.background = true;
        if (!info.state && !this.replaying) info.state = "running";
      } else if (r.status === "completed") {
        info.state = "done";
        if (Number.isFinite(r.totalToolUseCount)) info.tools = r.totalToolUseCount;
        if (Number.isFinite(r.totalDurationMs)) info.ms = r.totalDurationMs;
      }
    }
    if (block.is_error) {
      const text = textOf(block.content);
      info.state = info.state === "stopped" || r === AGENT_REJECTED || text.startsWith(AGENT_REJECTED_TEXT) ||
                   text.startsWith(AGENT_INTERRUPTED_TEXT) ? "stopped" : "failed";
    } else if (!info.background && !agentEnded(info.state)) info.state = "done";
    this.drawAgent(info);
  }

  // The end of a command Claude ran in the background ("done", "failed",
  // "stopped"), before the turn Claude Code starts for it.
  commandNote(state, description) {
    this.note(`↳ Background command ${AGENT_VERBS[state]}: ${description || "a command"}`,
              state === "failed", "none");
  }

  // A card's stop button: stops that one subagent (`stop_task`, see
  // "background work"). Its end comes as for any subagent: a
  // `task_notification` with status `stopped`, and for a foreground one
  // its `Agent` call's error result.
  async stopAgent(toolUseId) {
    const root = this.rootChat();
    const info = root.agents.get(toolUseId);
    if (!info?.agentId || info.stopping || info.state !== "running" || !root.running) return;
    info.stopping = true;
    this.drawAgent(info);
    try {
      await root.request((id) => neel.claudeStopTask(root.id, id, info.agentId));
    } catch (e) {
      this.note(`Could not stop the subagent: ${e.message}`, true);
    }
    info.stopping = false;
    this.drawAgent(info);
  }

  // `task_*` events: a subagent started, its progress, its end. Nested
  // subagents' come here too (their tabs' cards show them).
  // A command Claude runs in the background sends them too (`task_type`
  // "local_bash"): not a subagent; its end gets a note of its own.
  onAgentEvent(ev) {
    const id = typeof ev.tool_use_id === "string" ? ev.tool_use_id : "";
    let info = id ? this.rootChat().agents.get(id) : this.agentByAgentId(ev.task_id);
    if (!info && id && ev.subtype === "task_started" && ev.task_type === "local_agent") info = this.agentInfo(id);
    if (!info) {
      const cmd = ev.subtype === "task_notification" &&
        this.background.find((t) => t.taskId === ev.task_id && t.kind === "local_bash" && !t.parentTaskId);
      if (cmd) this.commandNote(agentEnd(ev.status) || "done", cmd.description);
      return;
    }
    if (typeof ev.task_id === "string") info.agentId ||= ev.task_id;
    const counts = (u) => {
      if (Number.isFinite(u?.tool_uses)) info.tools = u.tool_uses;
      if (Number.isFinite(u?.duration_ms)) info.ms = u.duration_ms;
    };
    switch (ev.subtype) {
      case "task_started":
        if (typeof ev.description === "string") info.description ||= ev.description;
        info.background = ev.is_backgrounded === true;
        if (Number.isFinite(ev.spawn_depth)) info.depth = ev.spawn_depth;
        if (!agentEnded(info.state)) info.state = "running";
        break;
      case "task_progress":
        if (typeof ev.description === "string") info.activity = ev.description;
        counts(ev.usage);
        if (!agentEnded(info.state)) info.state = "running";
        if (this.pending && info.activity) this.setStatus(`subagent: ${info.activity}…`);
        break;
      case "task_updated":
        info.state = agentEnd(ev.patch?.status) || info.state;
        break;
      case "task_notification":
        counts(ev.usage);
        info.state = agentEnd(ev.status) || "done";
        // Claude Code starts a turn for it next (see `onSystem`'s init).
        if (info.background && info.depth <= 1) {
          this.note(`↳ Subagent ${AGENT_VERBS[info.state]}: ${info.description || "a subagent"}`,
                    info.state === "failed", "none");
        }
        break;
    }
    this.drawAgent(info);
  }

  onStream(ev) {
    if (ev.parent_tool_use_id) return;  // a subagent's stream
    const e = ev.event;
    if (e.type === "message_start") {
      this.setContext(e.message?.usage, e.message?.model);
      this.noteCache(e.message?.usage, e.message?.id, Chat.eventTime(ev));
    }
    if (e.type === "content_block_start" && e.content_block?.type === "thinking") {
      this.endStreaming();
      this.thinking = { text: e.content_block.thinking || "", start: performance.now() };
      if (this.shown) this.thinkingEl = this.append(this.thinkingNode(this.thinking.text, -1));
      this.thoughts.push(this.thinkingEl);
      this.setStatus("thinking…");
    } else if (e.type === "content_block_delta" && e.delta?.type === "thinking_delta" && this.thinking) {
      const more = typeof e.delta.thinking === "string" ? e.delta.thinking : "";
      this.thinking.text += more;
      if (this.thinkingEl && more) this.addThinking(this.thinkingEl, more);
    } else if (e.type === "content_block_start" && e.content_block?.type === "text") {
      this.endStreaming();
      this.streamOpen = true;
      this.streamText = e.content_block.text || "";
      if (this.shown) this.streamingEl = this.append(this.replyNode(this.streamText, false));
      this.streamed.push(this.streamingEl);
      this.openTextBlocks++;
      this.setStatus("writing…");
    } else if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && this.streamOpen) {
      this.streamText += e.delta.text;
      if (this.streamingEl) this.scheduleStreamRender();
    } else if (e.type === "content_block_stop") {
      this.endStreaming();
    }
  }

  // The streaming block is complete (or cut off): its last drawing, with
  // diagrams. A thinking block streaming ends too.
  endStreaming() {
    this.endThinking();
    clearTimeout(this.renderTimer);
    this.renderTimer = 0;
    const node = this.streamingEl;
    if (node) {
      const log = this.log;
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
      node.classList.remove("streaming");
      node.removeAttribute("aria-busy");
      this.renderReply(node, this.streamText, true);
      if (nearBottom) log.scrollTop = log.scrollHeight;
    }
    this.streamOpen = false;
    this.streamText = "";
    this.streamingEl = null;
    if (node) this.drawDiagrams();
  }

  // --- thinking (see the header) ------------------------------------------------

  // A thinking block: a closed <details> whose summary says "Thinking…"
  // while it streams (`ms` < 0), then how long it took ("Thought" when not
  // known); open, its text is a box of capped height that scrolls by itself.
  thinkingNode(text, ms) {
    const node = el("details", "thinking");
    const summary = el("summary", "thinking-label");
    const body = el("div", "thinking-body");
    body.append(document.createTextNode(text));
    node.append(summary, body);
    this.setThought(node, ms);
    // Opened by a click (not by the find bar, which scrolls to its match
    // itself): a streaming block shows its newest text and follows it, and
    // the log scrolls so the opened box is in view.
    summary.addEventListener("click", () => { node.byUser = true; });
    node.addEventListener("toggle", () => {
      if (!node.byUser) return;
      node.byUser = false;
      if (!node.open || !node.isConnected) return;
      if (node.classList.contains("streaming")) body.scrollTop = body.scrollHeight;
      const lr = this.log.getBoundingClientRect(), nr = node.getBoundingClientRect();
      const over = nr.bottom - lr.bottom;
      if (over > 0) this.log.scrollTop += Math.min(over, nr.top - lr.top);
    });
    return node;
  }

  // The summary line: streaming (`ms` < 0), done in `ms`, or done (0: not known).
  setThought(node, ms) {
    node.classList.toggle("streaming", ms < 0);
    if (ms < 0) node.setAttribute("aria-busy", "true");
    else node.removeAttribute("aria-busy");
    node.firstChild.textContent = ms < 0 ? "Thinking…" : ms > 0 ? `Thought for ${secondsText(ms)}` : "Thought";
  }

  // More streamed thinking. The box follows it while open and at its
  // bottom, and the log while at its own bottom, as replies do; scrolled
  // up, both stay where the reader put them.
  addThinking(node, more) {
    const body = node.lastChild, log = this.log;
    const logBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    const boxBottom = node.open && body.scrollHeight - body.scrollTop - body.clientHeight < 24;
    body.firstChild.appendData(more);
    if (boxBottom) body.scrollTop = body.scrollHeight;
    if (logBottom) log.scrollTop = log.scrollHeight;
  }

  // The streaming thinking block is complete (or cut off). One that stayed
  // empty (no summary came) leaves nothing behind.
  endThinking() {
    const t = this.thinking, node = this.thinkingEl;
    this.thinking = null;
    this.thinkingEl = null;
    if (!t || !node) return;
    if (!t.text.trim()) {
      node.remove();
      return;
    }
    // Claude Code's own measure when its `assistant` event came, else the page's.
    this.setThought(node, node.thoughtMs || Math.max(1, performance.now() - t.start));
  }

  onAssistant(ev) {
    if (ev.error === "authentication_failed") {
      // Claude's own text says "Please run /login", which Nimium has no use for.
      this.note("Not signed in to Claude Code. Run “claude auth login” in a terminal, then send again.", true, "none");
      if (!this.replaying) {
        this.authFailed = true;
        claudeBanner.show("signedOut");
      }
      return;
    }
    if (ev.error) {
      this.note(`${textOf(ev.message?.content) || ev.error}`, true, "none");
      return;
    }
    if (!ev.parent_tool_use_id && !this.agent) {
      this.setContext(ev.message?.usage, ev.message?.model);
      this.noteCache(ev.message?.usage, ev.message?.id, Chat.eventTime(ev));
    }
    this.feedTasks(ev);
    for (const block of ev.message?.content ?? []) {
      if (block.type === "text") {
        // Already shown from the stream; render only what the stream missed.
        // A main-chain reply can be forked from (subagents' entries are in
        // their own transcripts).
        const uuid = ev.parent_tool_use_id || this.agent ? "" : ev.uuid ?? "";
        if (this.openTextBlocks > 0 && !this.replaying) {
          this.openTextBlocks--;
          this.markForkable(this.streamed.shift(), uuid);
        } else if (block.text && this.shown) {
          this.append(this.replyNode(block.text, true, uuid));
          if (!this.replaying) this.drawDiagrams();
        }
      } else if (block.type === "thinking") {
        // Shown from the stream already: its time becomes the one Claude
        // Code measured. Else (a redraw, the transcript) drawn closed when
        // it has text. A subagent's thinking isn't shown.
        if (ev.parent_tool_use_id) continue;
        const ms = Number.isSafeInteger(ev.thinking_duration_ms) && ev.thinking_duration_ms > 0 ? ev.thinking_duration_ms : 0;
        if (this.thoughts.length > 0 && !this.replaying) {
          // The event comes before the block's `content_block_stop`, so a
          // node still streaming keeps the time for `endThinking`.
          const node = this.thoughts.shift();
          if (ms && node?.isConnected) {
            node.thoughtMs = ms;
            if (!node.classList.contains("streaming")) this.setThought(node, ms);
          }
        } else if (typeof block.thinking === "string" && block.thinking.trim() && this.shown) {
          this.append(this.thinkingNode(block.thinking, ms));
        }
      } else if (block.type === "tool_use") {
        if (taskMod?.isTaskCall(block)) continue;   // shown in the task list, no card
        // A subagent's final report, sent as a tool call (see "subagents"):
        // drawn as its reply.
        if (block.name === "SubagentHandback" && typeof block.input?.message === "string") {
          if (this.shown) this.append(this.replyNode(block.input.message, true));
          continue;
        }
        if (!this.replaying) this.setStatus(`running ${block.name}…`);
        const path = filePathOf(block.input);
        if (EDIT_TOOLS.has(block.name) && typeof path === "string" && !this.replaying) {
          this.edits.set(block.id, path);
        }
        if (isAgentCall(block)) {   // see "subagents"
          this.agentInfo(block.id, typeof block.input?.description === "string" ? block.input.description : "");
        }
        if (!this.shown) continue;
        let card;
        if (isAgentCall(block)) {
          card = this.agentCard(block);
        } else {
          card = el("div", "tool");
          const place = EDIT_PLACE_TOOLS.has(block.name) ? () => editPlace(card, block.input) : null;
          card.append(el("span", "name", block.name), detailNode("span", "detail", block.input, "", place));
        }
        this.tools.set(block.id, card);
        this.append(card);
        if (this.replaying) this.placeItems(this.itemsBy().byTool.get(block.id));   // its approval
      }
    }
    // The entry a fork was made at (only ever in a transcript).
    if (this.replaying && ev.uuid && !ev.parent_tool_use_id && ev.uuid === this.taskCutAt()) this.cutTasks();
    schedulePathCheck();   // the server has noted this event's paths (see "paths in replies' text")
  }

  onUser(ev) {
    const content = ev.message?.content;
    if (!Array.isArray(content)) return;
    this.feedTasks(ev);
    // The event's `tool_use_result` belongs to its one tool result (see "tool cards").
    const single = content.filter((b) => b?.type === "tool_result").length === 1;
    for (const block of content) {
      if (block.type === "prompt") {
        // Only in transcripts: live prompts are shown when they are sent.
        this.finishTasks();   // the turn before it ended
        if (this.shown) this.append(el("div", "msg user", block.text));
        if (!this.target) this.cache.newTurn = true;   // its next call starts the turn
      } else if (block.type === "task_notification") {
        // The prompt of the turn Claude Code started when a background
        // subagent ended (only in transcripts; see "subagents").
        this.finishTasks();   // the turn before it ended
        if (!this.target) this.cache.newTurn = true;
        const summary = String(block.summary ?? "");
        if (!this.rootChat().agents.has(block.tool_use_id) && !summary.startsWith("Agent ")) {
          // A command Claude ran in the background ("Background command
          // "<description>" completed (exit code 0)").
          this.commandNote(agentEnd(block.status) || "done", /"(.*)"/.exec(summary)?.[1] || "");
          continue;
        }
        const info = this.agentInfo(block.tool_use_id ?? "");
        info.background = true;
        info.state = agentEnd(block.status) || "done";
        if (Number.isFinite(block.tool_uses)) info.tools = block.tool_uses;
        if (Number.isFinite(block.duration_ms)) info.ms = block.duration_ms;
        this.drawAgent(info);
        const name = info.description || /"(.*)"/.exec(block.summary ?? "")?.[1] || "a subagent";
        this.note(`↳ Subagent ${AGENT_VERBS[info.state]}: ${name}`, info.state === "failed", "none");
      } else if (block.type === "tool_result") {
        const path = this.edits.get(block.tool_use_id);
        this.edits.delete(block.tool_use_id);
        if (path && !block.is_error) {
          document.dispatchEvent(new CustomEvent("nimium:file-changed", { detail: { path } }));
        }
        const card = this.tools.get(block.tool_use_id);
        const agent = this.rootChat().agents.get(block.tool_use_id);
        if (agent) this.agentResult(agent, block, single ? ev.tool_use_result : null);
        if (!card) continue;
        if (!agent) card.classList.add(block.is_error ? "failed" : "done");
        if (block.is_error && agent?.state !== "stopped") card.append(el("pre", "output", textOf(block.content).slice(0, 2000)));
        else if (single) card.editPlace = patchPlace(ev.tool_use_result?.structuredPatch);
      } else if (block.type === "text" && block.text.startsWith("[Request interrupted")) {
        this.endStreaming();
        this.note("Stopped.", false, "none");
      }
    }
  }

  onControlRequest(ev) {
    const req = ev.request;
    if (req?.subtype !== "can_use_tool") return;
    // After a reload a request can come both live and from `claudeSessionState`.
    if (this.seen.has(ev.request_id)) return;
    this.seen.add(ev.request_id);
    this.setStatus("waiting for approval");
    // A subagent's tool (`agent_id`, see "subagents"): the card names it.
    if (typeof req.agent_id === "string" && req.agent_id) {
      req.subagent = this.agentByAgentId(req.agent_id)?.description || "";
    }
    document.dispatchEvent(new CustomEvent("nimium:approval-waiting", { detail: { sessionId: this.id } }));
    if (!this.shown) return;   // drawn by `rebuild`, from claudeSessionState
    const card = this.approvalCard(req);
    card.anchor = this.lastUuid;   // where it goes back after a redraw, once answered
    const actions = el("div", "actions");
    const allow = el("button", "primary", "Allow");
    const deny = el("button", "", "Deny");
    allow.addEventListener("click", () => this.answer(card, ev, true));
    deny.addEventListener("click", () => this.answer(card, ev, false));
    actions.append(allow, deny);
    card.append(actions);
    this.append(card);
    this.asks.set(ev.request_id, card);
    if (chats.get(activeId) === this) allow.focus();
  }

  // Claude Code gave up an approval request (the subagent that asked, or
  // the turn, was stopped; see "background work"): its card says so and
  // takes no answer. Not kept: a redraw no longer gets the request.
  onControlCancel(ev) {
    const card = this.asks.get(ev.request_id);
    this.seen.add(ev.request_id);
    if (!card || card.classList.contains("answered")) return;
    this.asks.delete(ev.request_id);
    card.classList.add("answered");
    $(".question", card).append(el("strong", "", "  Cancelled."));
    this.refresh();   // the status line no longer waits for it
  }

  // An approval card without its buttons: the question and what's asked.
  approvalCard(req) {
    const card = el("div", "approval");
    const q = el("p", "question");
    const who = typeof req.subagent !== "string" ? "Claude"
              : req.subagent ? `The subagent “${req.subagent}”` : "A subagent";
    q.append(`${who} wants to use `, el("strong", "", String(req.display_name || req.tool_name || "a tool")));
    if (toolDetail(req.input) || req.description) {
      q.append(": ", detailNode("code", "", req.input, req.description));
    }
    card.append(q);
    const body = req.input?.command ?? req.input?.content ?? req.input?.new_string;
    if (typeof body === "string" && body.length) card.append(el("pre", "", body.slice(0, ITEM_TEXT_MAX)));
    return card;
  }

  markAnswered(card, allow) {
    card.classList.add("answered");
    $(".question", card).append(el("strong", "", allow ? "  Allowed." : "  Denied."));
  }

  onResult(ev) {
    document.dispatchEvent(new CustomEvent("nimium:turn-ended", { detail: { sessionId: this.id } }));
    this.endStreaming();
    this.openTextBlocks = 0;
    this.streamed = [];
    this.thoughts = [];
    this.pending = Math.max(0, this.pending - 1);
    this.finishTasks();
    if (typeof ev.total_cost_usd === "number") this.cost = ev.total_cost_usd;
    if (typeof ev.duration_ms === "number") this.lastTurnMs = ev.duration_ms;
    for (const [model, u] of Object.entries(ev.modelUsage ?? {})) {
      if (u?.contextWindow > 0) contextWindows.set(model, u.contextWindow);
    }
    const size = contextWindows.get(this.meter.model);
    if (size) this.learnedContext(size, this.meter.compactAt);
    this.drawCache();
    // Stop mid-reply ends a turn `aborted_streaming`, Stop while a tool
    // runs `aborted_tools`: stopped, not failed ("Stopped." says so).
    const stopped = ev.terminal_reason === "aborted_streaming" || ev.terminal_reason === "aborted_tools";
    if (ev.startup_failure_reason === "resume_target_not_found") {
      // Claude Code exits right after this: its "exited" note would say to
      // send again, which fails the same way.
      this.note("This chat's transcript isn't in Claude Code's folder any more, so Claude can't " +
        "resume it. Start a new chat to go on.", true);
      this.quietExit = true;
      if (!this.replaying) claudeBanner.check();
    } else if (ev.is_error && !stopped && ev.terminal_reason !== "api_error") {
      const errors = Array.isArray(ev.errors) ? ev.errors.filter((e) => typeof e === "string").join(" ") : "";
      this.note(`Turn failed: ${ev.result || errors || ev.terminal_reason || ev.subtype}`, true);
    }
    if (this.authFailed) {
      // A process that failed to sign in may not notice a later
      // `claude auth login`: start a fresh one on the next message.
      this.authFailed = false;
      this.quietExit = true;
      neel.claudeStop(this.id).catch(() => { /* already gone */ });
    }
    this.refresh();
  }
}

// --- subagents' tabs (see "subagents" in the header) -------------------------------

// A subagent's read-only tab: drawn from its transcript, read again while
// it runs. `sessions`: where its files may be (its chat's session, then a
// fork's parent, whose folder has the calls the fork copied).
class SubagentView extends Chat {
  constructor(root, toolUseId, title) {
    super({ id: `agent-${toolUseId}`, title, agent: { root, toolUseId } });
    this.sessions = [...new Set([root.id, root.fork?.from].filter(Boolean))];
    this.next = 0;            // the transcript byte the next read starts at
    this.finished = false;    // nothing more will come: no more reads
    this.closed = false;
    this.reading = null;      // the read in flight
    this.again = false;       // read once more when it ends
    this.timer = 0;
    this.misses = 0;          // reads that found no transcript
    this.first = true;
    this.sawFinished = false; // a read said it has finished (its last record may still come)
    this.setStatus("loading…");
  }

  restore() {
    this.ready = this.read();
    return this.ready;
  }

  // A live message of the subagent arrived: read now, unless it's drawn.
  wake(uuid) {
    if (!uuid || !this.seen.has(uuid)) this.read();
  }

  async read() {
    if (this.closed || this.finished) return;
    if (this.reading) { this.again = true; return; }
    clearTimeout(this.timer);
    this.reading = this.readOnce();
    try { await this.reading; } finally { this.reading = null; }
    if (this.again) { this.again = false; return this.read(); }
    if (!this.closed && !this.finished) this.timer = setTimeout(() => this.read(), SUBAGENT_READ_MS);
  }

  async readOnce() {
    const id = this.agent.toolUseId, root = this.rootChat();
    let data = null;
    try {
      for (const sid of this.sessions) {
        data = await neel.subagentTranscript(sid, id, this.next);
        if (data.found) { this.sessions = [sid]; break; }
      }
    } catch (e) {
      this.finished = true;
      this.note(`Could not read the subagent's transcript: ${e.message}`, true, "none");
      this.drawState(this.agentInfo(id));
      return;
    }
    if (this.closed) return;
    const info = this.agentInfo(id, data?.description ?? "");
    if (!data?.found) {
      // Not written yet (it is starting), or not there: an old Claude Code,
      // a moved or deleted transcript.
      if (!root.running || ++this.misses >= SUBAGENT_MISSES) {
        this.finished = true;
        this.note("This subagent's transcript wasn't found in ~/.claude/projects: it hasn't started, " +
                  "or it was moved or deleted.", false, "none");
      }
      this.drawState(info);
      return;
    }
    Object.assign(root.agentStates, data.agents ?? {});
    if (data.background) info.background = true;
    if (data.description && this.title === "⤷ Subagent") this.setTitle(`⤷ ${data.description}`);
    const log = this.log;
    const atBottom = this.first || log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    this.replaying = true;
    try { for (const ev of data.events) this.handle(ev); } finally { this.replaying = false; }
    this.next = data.next;
    if (data.events.length) {
      if (atBottom) log.scrollTop = log.scrollHeight;
      this.drawDiagrams();
    }
    this.first = false;
    if (data.finished || data.stopped) {
      // meta.json says so about 0.1 s before the last record is written:
      // done once a read after that brings nothing new. A stopped one
      // never finishes (see "background work").
      if (this.sawFinished && !data.events.length) this.finished = true;
      this.sawFinished = true;
      if (!agentEnded(info.state)) info.state = data.finished ? "done" : "stopped";
    } else if (!root.running) {
      this.finished = true;   // its Claude Code is gone: it never will
      if (!agentEnded(info.state)) info.state = "stopped";
    }
    this.drawAgent(info);
  }

  // The tab's dot and the header's status line.
  drawState(info) {
    const running = !this.finished && !this.closed;
    this.tab.classList.toggle("busy", running);
    this.setStatus(agentStatusText(info) || (running ? "running…" : ""));
  }

  refresh() {
    this.stopBtn.hidden = true;
  }

  dispose() {
    this.closed = true;
    clearTimeout(this.timer);
    if (agentViews.get(this.agent.toolUseId) === this) agentViews.delete(this.agent.toolUseId);
  }
}

// Opens (or shows) the tab of the subagent the `Agent` call `toolUseId`
// started, clicked in `from` (a chat or a subagent's tab): right after
// `from`'s tab, after the subagent tabs of its chat that follow it.
function openAgent(from, toolUseId) {
  if (!toolUseId) return;
  const open = agentViews.get(toolUseId);
  if (open) { activate(open.id); return; }
  const root = from.rootChat();
  if (!chats.has(root.id)) return;
  const info = root.agents.get(toolUseId);
  const view = new SubagentView(root, toolUseId, `⤷ ${info?.description || "Subagent"}`);
  agentViews.set(toolUseId, view);
  const order = [...chats.values()];
  let i = order.indexOf(from);
  if (i < 0) i = order.indexOf(root);
  while (i + 1 < order.length && order[i + 1].agent?.root === root) i++;
  order[i].tab.after(view.tab);
  order.splice(i + 1, 0, view);
  chats.clear();
  for (const c of order) chats.set(c.id, c);
  activate(view.id);
  view.restore();
}

// --- reviewing Claude's edits ---
// Decided 2026-12-03 (docs/chat.md, docs/editor.md "Reviewing Claude's
// edits"). Above every chat's message box (asides have none), a bar
// "4 files changed · Undo all · Keep all" while files are under review,
// whichever chat changed them (one review per workspace). Its summary
// opens the list of files, each with its `+added −removed` counts, green
// for a file Claude created and amber for one it changed; a click opens
// the file at its first change (`nimiumEditor.openChange`). The list and
// the Keep / Undo calls are review.js's (`window.nimiumReview`); Undo all
// asks there. Redrawn on `nimium:review-changed`.

function setupReviewStrip(chat) {
  const strip = chat.reviewStrip = $(".review-strip", chat.pane);
  const toggle = $(".review-toggle", strip);
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(open));
    $(".review-files", strip).hidden = !open;
  });
  $(".review-undo-all", strip).addEventListener("click", () => window.nimiumReview?.undoAll());
  $(".review-keep-all", strip).addEventListener("click", () => window.nimiumReview?.keepAll());
  $(".review-files", strip).addEventListener("click", (e) => {
    const row = e.target.closest?.(".review-file");
    if (row) window.nimiumEditor?.openChange(row.dataset.path);
  });
  drawReviewStrip(chat);
}

function drawReviewStrip(chat) {
  const strip = chat.reviewStrip;
  const files = window.nimiumReview?.files() ?? [];
  strip.hidden = !!chat.aside || files.length === 0;
  if (strip.hidden) return;
  $(".review-summary", strip).textContent = `${files.length} file${files.length === 1 ? "" : "s"} changed`;
  $(".review-files", strip).replaceChildren(...files.map((f) => {
    const row = el("button", `review-file ${f.created ? "review-created" : "review-changed"}`);
    row.type = "button";
    row.dataset.path = f.path;
    row.title = `${f.path} (${f.created ? "created" : "changed"} · open at the first change)`;
    const slash = f.path.lastIndexOf("/");
    row.append(el("span", "review-name", f.path.slice(slash + 1)),
               el("span", "review-dir", slash > 0 ? f.path.slice(0, slash) : ""),
               el("span", "review-added", `+${f.added}`),
               el("span", "review-removed", `−${f.removed}`));
    const li = el("li");
    li.append(row);
    return li;
  }));
}

document.addEventListener("nimium:review-changed", () => {
  for (const chat of chats.values()) drawReviewStrip(chat);
  for (const aside of asides.values()) drawReviewStrip(aside);
});

// --- earlier chats ---------------------------------------------------------------

function ago(seconds) {
  const d = Date.now() / 1000 - seconds;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  if (d < 7 * 86400) return `${Math.round(d / 86400)} d ago`;
  return `on ${new Date(seconds * 1000).toLocaleDateString()}`;
}

const IS_WIN_PAGE = /^win/i.test(navigator.userAgentData?.platform ?? navigator.platform);
const BIN = IS_WIN_PAGE ? "Recycle Bin" : "Trash";   // as editor.js says it

// Row icons (16x16, stroked): an eye, the eye crossed out, a bin.
const EYE_D = "M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Zm6.5 2a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z";
const EYE_OFF_D = EYE_D + "M2.5 2.5l11 11";
const BIN_D = "M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.5 6.5v5M9.5 6.5v5";

// The clock button's dropdown of earlier chats. Each row has an eye (hide
// the chat: it moves into the folded "Hidden chats (N)" at the bottom,
// with a crossed-out eye that shows it again) and a delete button (asks
// first, then `deleteChat`). Hidden is Nimium's own state
// (`.nimium/hidden-chats.json` through `neel.setChatHidden`); an open tab
// stays open. The filter searches hidden chats too, and opens the hidden
// section while it has matches there (decided 2026-12-02).
const pastChats = {
  items: [],
  hiddenOpen: false,   // the hidden section, as the user left it while the dropdown is open
  root: $("#history"),
  filter: $("#history-filter"),
  list: $("#history-list"),
  button: $("#history-btn"),
  get isOpen() { return !this.root.hidden; },

  async open() {
    this.root.hidden = false;
    this.button.setAttribute("aria-expanded", "true");
    this.filter.value = "";
    this.hiddenOpen = false;
    this.filter.focus();
    this.showMessage("Loading…");
    try {
      this.items = await neel.chatHistory();
    } catch (e) {
      this.items = [];
      this.showMessage(`Could not list earlier chats: ${e.message}`, true);
      return;
    }
    if (this.isOpen) this.render();
  },

  close(focusButton = false) {
    if (!this.isOpen) return;
    this.root.hidden = true;
    this.button.setAttribute("aria-expanded", "false");
    if (focusButton) this.button.focus();
  },

  showMessage(text, isError = false) {
    this.list.replaceChildren(el("li", isError ? "history-msg error" : "history-msg", text));
  },

  render() {
    const q = this.filter.value.trim().toLowerCase();
    const shown = this.items.filter((c) =>
      !q || c.title.toLowerCase().includes(q) || c.origin.toLowerCase().includes(q));
    if (!shown.length) {
      this.showMessage(this.items.length ? "No chats match." : "No earlier chats in this folder.");
      return;
    }
    const visible = shown.filter((c) => !c.hidden);
    const hidden = shown.filter((c) => c.hidden);
    const rows = visible.map((c) => this.row(c));
    if (!visible.length) rows.push(el("li", "history-msg", q ? "No visible chats match." : "Every chat is hidden."));
    if (hidden.length) {
      const li = el("li");
      const d = el("details", "history-hidden");
      d.append(el("summary", "", `Hidden chats (${hidden.length})`));
      const ul = el("ul", "history-sublist");
      ul.append(...hidden.map((c) => this.row(c)));
      d.append(ul);
      d.open = this.hiddenOpen || !!q;
      d.addEventListener("toggle", () => { if (!q) this.hiddenOpen = d.open; });
      li.append(d);
      rows.push(li);
    }
    this.list.replaceChildren(...rows);
  },

  row(c) {
    const li = el("li", "history-row");
    li.dataset.id = c.id;
    const b = el("button", "history-item");
    b.type = "button";
    b.title = c.title;
    const meta = el("span", "history-meta",
      `${c.origin} · ${c.prompts} ${c.prompts === 1 ? "prompt" : "prompts"} · ${ago(c.modified)}`);
    if (chats.has(c.id)) meta.append(el("span", "history-open", "open"));
    b.append(el("span", "history-title", c.title), meta);
    b.addEventListener("click", () => openPastChat(c));
    const eye = el("button", "history-act history-eye");
    eye.type = "button";
    eye.title = c.hidden ? "Show this chat in the list again" : "Hide this chat (it moves to Hidden chats)";
    eye.setAttribute("aria-label", c.hidden ? `Show ${c.title} again` : `Hide ${c.title}`);
    eye.append(icon("history-icon", c.hidden ? EYE_OFF_D : EYE_D));
    eye.addEventListener("click", () => this.setHidden(c, !c.hidden));
    const del = el("button", "history-act history-del");
    del.type = "button";
    del.title = "Delete this chat (Del)";
    del.setAttribute("aria-label", `Delete ${c.title}`);
    del.append(icon("history-icon", BIN_D));
    del.addEventListener("click", () => this.remove(c));
    li.append(b, eye, del);
    return li;
  },

  // The focusable rows and the hidden section's summary, as shown.
  navigable() {
    return [...this.list.querySelectorAll(".history-item, .history-hidden > summary")]
      .filter((n) => n.getClientRects().length > 0);
  },

  // After a redraw: the focus back on chat `id`'s `part` ("item", "eye"),
  // else on the row now at `index`, else the filter.
  refocus(id, part, index) {
    const row = this.list.querySelector(`.history-row[data-id="${CSS.escape(id)}"]`);
    const target = row?.querySelector(`.history-${part}`);
    if (target?.getClientRects().length) { target.focus(); return; }
    const items = this.navigable();
    (items[Math.min(index, items.length - 1)] ?? this.filter).focus();
  },

  async setHidden(c, hidden) {
    const index = this.navigable().indexOf(this.list.querySelector(
      `.history-row[data-id="${CSS.escape(c.id)}"] .history-item`));
    c.hidden = hidden;
    this.render();
    this.refocus(c.id, "eye", Math.max(index, 0));
    try {
      await neel.setChatHidden(c.id, hidden);
    } catch (e) {
      c.hidden = !hidden;
      if (this.isOpen) this.render();
      window.nimiumEditor?.notice(`Could not ${hidden ? "hide" : "show"} the chat: ${e.message}`, true);
    }
  },

  // Deletes a chat for Claude Code everywhere, after asking (decided
  // 2026-12-02): its tab here closes first (stopping its process), then the
  // server moves the transcript and the rest Claude Code keeps of it to the
  // Recycle Bin / Trash and forgets Nimium's own state for it.
  async remove(c) {
    const item = this.list.querySelector(`.history-row[data-id="${CSS.escape(c.id)}"] .history-item`);
    const index = Math.max(this.navigable().indexOf(item), 0);
    let question = `Delete the chat "${c.title}"?\n\n` +
      "Its transcript goes to the trash, and the chat is gone for Claude Code everywhere: " +
      "the claude command, IDEs, the Claude desktop app and so on.";
    if (chats.has(c.id)) {
      question += `\n\nIt is open in a tab here${chats.get(c.id).running ? ", with Claude running" : ""}: ` +
        "the tab closes first.";
    }
    const open = await chatOpenIn(c.id);
    if (open.place) {
      question += `\n\nIt is open in ${open.place} right now: Claude Code there may write to it again after the delete.`;
    } else if (!open.known && maybeOpenElsewhere(c)) {
      question += `\n\nThis chat was active in the ${c.origin} ${ago(c.modified)}. ` +
        "If it is still open there, Claude Code may write to it again after the delete.";
    }
    if (!confirm(question)) { item?.focus(); return; }
    if (chats.has(c.id)) await closeChat(c.id);
    let left;
    try {
      left = await neel.deleteChat(c.id);
    } catch (e) {
      window.nimiumEditor?.notice(`Could not delete the chat "${c.title}": ${e.message}`, true);
      if (this.isOpen) { this.render(); this.refocus(c.id, "item", index); }
      return;
    }
    this.items = this.items.filter((x) => x.id !== c.id);
    if (this.isOpen) { this.render(); this.refocus("", "item", index); }
    window.nimiumEditor?.notice(left?.length
      ? `Deleted the chat "${c.title}", but could not move ${left.join("; ")}`
      : `Moved the chat "${c.title}" to the ${BIN}`, !!left?.length);
  },

  onKey(e) {
    const items = this.navigable();
    const i = items.indexOf(document.activeElement);
    if (e.key === "Escape") {
      e.preventDefault();
      this.close(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      items[Math.min(i + 1, items.length - 1)]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (i <= 0) this.filter.focus(); else items[i - 1].focus();
    } else if (e.key === "Enter" && document.activeElement === this.filter) {
      e.preventDefault();
      items.find((n) => n.classList.contains("history-item"))?.click();
    } else if (e.key === "Delete" && document.activeElement?.classList.contains("history-item")) {
      e.preventDefault();
      const id = document.activeElement.closest(".history-row")?.dataset.id;
      const c = this.items.find((x) => x.id === id);
      if (c) this.remove(c);
    }
  },
};

const openingPast = new Set();   // ids being opened from the history list

// Where another Claude Code has chat `id` open right now (`place`, "" for
// nowhere), and whether that could be told (`known`: Claude Code keeps the
// files it's read from; history.nim "Chats open elsewhere").
async function chatOpenIn(id) {
  try {
    const r = await neel.chatOpenIn(id);
    return { place: typeof r?.place === "string" ? r.place : "", known: r?.known === true };
  } catch (_) {
    return { place: "", known: false };   // the server is gone
  }
}

// Recently written by another app, which may still have it open: the
// guess when that can't be told (`chatOpenIn`'s `known`).
const maybeOpenElsewhere = (c) => c.origin !== "Nimium" && Date.now() / 1000 - c.modified < 600;

async function openPastChat(past) {
  pastChats.close();
  if (chats.has(past.id)) { activate(past.id); return; }
  if (openingPast.has(past.id)) return;   // a second click while the first is asking
  openingPast.add(past.id);
  try {
    // Keep the model it last answered with when the picker has it, else its family.
    const model = choices?.models.find((m) => m.value === past.model)?.value
      ?? ["opus", "sonnet", "haiku", "fable"].find((a) => past.model?.includes(a)) ?? "";
    const open = await chatOpenIn(past.id);
    if (chats.has(past.id)) { activate(past.id); return; }
    if (open.place) { await openPastAsFork(past, model, open.place); return; }
    const chat = new Chat({ id: past.id, title: past.title, model, resumable: true });
    chats.set(chat.id, chat);
    saveChats();
    activate(chat.id);
    chat.restore(false, { ...past, openUnknown: !open.known });
  } finally {
    openingPast.delete(past.id);
  }
}

// A chat another Claude Code has open right now (`openIn`, from
// `neel.chatOpenIn`) opens as a fork of it (decided 2026-12-04, chat.md
// "Chats open in another app"), so the two processes never write to one
// transcript: up to its newest entry now, what the log shows. A fork of
// that same entry not sent yet is shown again instead of a second one.
async function openPastAsFork(past, model, openIn) {
  let at = "";
  try { at = (await neel.chatTranscript(past.id, "", 1)).events.at(-1)?.uuid ?? ""; }
  catch (_) { /* no transcript: the fork copies all of it */ }
  const same = [...chats.values()].find((c) =>
    !c.aside && !c.agent && !c.resumable && c.fork?.from === past.id && c.fork.at === at);
  if (same) { activate(same.id); return; }
  const title = await freeTitle(`↳ ${past.title.replace(/^↳ /, "")}`);
  const chat = new Chat({ title, model, fork: { from: past.id, at } });
  chats.set(chat.id, chat);
  saveChats();
  activate(chat.id);
  chat.restore(false, { ...past, openIn });
}

// --- Claude Code not installed / not signed in -----------------------------------

const claudeBanner = {
  root: $("#claude-banner"),
  title: $("#claude-banner .claude-banner-title"),
  msg: $("#claude-banner .claude-banner-msg"),
  cmd: $("#claude-banner .claude-banner-cmd"),
  install: $("#claude-banner .claude-banner-install"),
  copy: $("#claude-banner .claude-banner-copy"),
  recheck: $("#claude-banner .claude-banner-recheck"),
  checking: null,

  // `kind`: "missing" or "signedOut". `detail`: the check's error, as a tooltip.
  show(kind, detail = "") {
    const missing = kind === "missing";
    this.title.textContent = missing ? "Claude Code isn't installed" : "Claude Code isn't signed in";
    this.msg.textContent = missing
      ? "The chat runs the claude command, and Nimium can't find it. Install Claude Code, then check again. The editor works without it."
      : "Run this in a terminal and sign in, then check again:";
    this.title.title = detail;
    this.cmd.textContent = "claude auth login";
    this.cmd.hidden = missing;
    this.copy.hidden = missing;
    this.install.hidden = !missing;
    this.root.hidden = false;
  },

  hide() { this.root.hidden = true; },

  // Asks the server; shows or hides the banner. `byUser`: say so when all is well.
  check(byUser = false) {
    if (this.checking) return this.checking;
    this.recheck.disabled = true;
    this.recheck.textContent = "Checking…";
    this.checking = (async () => {
      try {
        const s = await neel.claudeAvailability();
        if (!s.installed) this.show("missing", s.error);
        else if (s.authKnown && !s.loggedIn) this.show("signedOut");
        else {
          if (byUser && !this.root.hidden) window.nimiumEditor?.notice(`Claude Code ${s.version} is ready.`);
          this.hide();
        }
      } catch (_) {
        // The check itself failed (server gone): leave the banner as it is.
      } finally {
        this.recheck.disabled = false;
        this.recheck.textContent = "Check again";
        this.checking = null;
      }
    })();
    return this.checking;
  },
};

claudeBanner.recheck.addEventListener("click", () => claudeBanner.check(true));
$("#claude-banner .claude-banner-close").addEventListener("click", () => claudeBanner.hide());
claudeBanner.copy.addEventListener("click", async () => {
  const { copy, cmd } = claudeBanner;
  const ok = await copyText(cmd.textContent, cmd);
  copy.textContent = ok ? "Copied" : "Press Ctrl+C";
  setTimeout(() => { copy.textContent = "Copy command"; }, 1500);
});

// --- tabs ------------------------------------------------------------------------

function activate(id) {
  activeId = id;
  for (const c of chats.values()) {
    const on = c.id === id;
    c.tab.classList.toggle("active", on);
    c.tab.setAttribute("aria-selected", String(on));
    c.pane.classList.toggle("active", on);
    if (!on) {
      c.closeDetails();
      c.closePicker();
      c.hide();
    }
  }
  for (const c of chats.values()) c.drawCache();   // only the active chat's clock keeps a timer
  chats.get(id)?.rebuild();
  chats.get(id)?.tab.scrollIntoView({ block: "nearest", inline: "nearest" });   // a bar that scrolls
  $("#empty").hidden = chats.size > 0;
  showAsides();
  const shown = chats.get(id);
  (shown?.agent ? shown.log : shown?.input)?.focus();   // a subagent's tab has no message box
  document.dispatchEvent(new CustomEvent("nimium:chat-activated", { detail: { sessionId: id } }));
}

function newChat(opts) {
  const chat = new Chat(opts);
  chats.set(chat.id, chat);
  saveChats();
  activate(chat.id);
  return chat;
}

// /clear, /new or /reset typed in a chat (see "slash commands"): a new chat
// in a new tab, as the + button makes, with `from`'s model, effort and mode
// (Claude Code's /clear keeps them too), named `name` when one was typed
// (its `/clear [name]`); `from` stays as it is.
async function clearChat(from, name) {
  const short = name.replace(/\s+/g, " ").slice(0, 80).trim();
  const title = short ? await freeTitle(short) : "New chat";
  newChat({ title, model: from.model, effort: from.effort, mode: from.mode });
}

// Forks (see "forks"): a new tab right after `parent`'s with the
// conversation up to the reply `at`, same model, effort and mode, named
// "↳ <title>" (numbered when taken, see "names"). Nothing starts until its
// first message.
async function forkChat(parent, at) {
  if (!at) return;
  const title = await freeTitle(`↳ ${parent.title.replace(/^↳ /, "")}`);
  if (!chats.has(parent.id)) return;   // closed meanwhile
  const chat = new Chat({
    title,
    model: parent.model, effort: parent.effort, mode: parent.mode,
    fork: { from: parent.transcriptId(), at },
    context: parent.meter.max ? { model: parent.meter.model, max: parent.meter.max, compactAt: parent.meter.compactAt } : null,
    tools: parent.toolNames,
  });
  parent.tab.after(chat.tab);
  const order = [...chats.values()];
  order.splice(order.indexOf(parent) + 1, 0, chat);
  chats.clear();
  for (const c of order) chats.set(c.id, c);
  saveChats();
  activate(chat.id);
  chat.restore(false);
}

// --- side questions (see the header) --------------------------------------------

const asides = new Map();   // the chat's id -> its aside (a Chat with `aside` set)

const ASIDE_NOTE = "[A side question, asked in Nimium apart from the main conversation: " +
  "only Read, Grep and Glob work here, and nothing from this side thread goes back " +
  "into the main conversation.]\n\n";

// The first message after Keep as fork: without it Claude goes on refusing
// to edit, since the conversation says it can't.
const KEPT_NOTE = "[The user kept this side question as a chat of its own: it is no " +
  "longer read-only, and every tool works again.]\n\n";

const asideOf = (sessionId) => [...asides.values()].find((a) => a.id === sessionId);

// The panel shows the active chat's aside, and is hidden when it has none.
function showAsides() {
  let shown = null;
  for (const [id, a] of asides) {
    a.pane.classList.toggle("active", id === activeId);
    if (id === activeId) shown = a;
    else { a.closeDetails(); a.closePicker(); }
  }
  asidePanel?.show(shown?.pane ?? null);
}

// Opens `parent`'s aside, or shows the one it has. `at`: the reply it asks
// from ("" = the whole conversation); `quote`: text selected in the chat,
// quoted in the message box for the question to follow; `question`: sent
// at once (/btw). An aside that has asked nothing yet starts again from
// the new place; one that has keeps its conversation.
async function openAside(parent, { at = "", quote = "", question = "" } = {}) {
  let a = asides.get(parent.id);
  if (a && !a.resumable && at !== a.asideAt) {
    discardAsideChat(a);
    a = null;
  }
  if (!a) {
    // A fork of what the chat's log shows: its own transcript, or for a
    // fork not sent yet, its parent's up to the fork's place. A chat with
    // nothing on disk yet gets a plain read-only session.
    const from = parent.resumable ? parent.id : parent.fork?.from ?? "";
    const forkAt = parent.resumable ? at : parent.fork ? at || parent.fork.at : "";
    a = new Chat({
      title: `Aside · ${parent.title}`,
      model: parent.model, effort: parent.effort, mode: parent.mode,
      fork: from ? { from, at: forkAt } : null,
      context: parent.meter.max ? { model: parent.meter.model, max: parent.meter.max, compactAt: parent.meter.compactAt } : null,
      tools: parent.toolNames,
      aside: parent,
    });
    a.asideAt = at;
    asides.set(parent.id, a);
  }
  showAsides();
  if (quote) {
    const ta = a.input;
    const q = quote.replace(/\s+$/, "").split(/\r?\n/).map((l) => (l ? `> ${l}` : ">")).join("\n");
    const v = ta.value;
    ta.value = (v.trim() ? v.replace(/\s*$/, "\n\n") : "") + q + "\n\n";
    ta.setSelectionRange(ta.value.length, ta.value.length);
    a.fitInput();
  }
  if (question) {
    a.input.value = (a.input.value ? a.input.value : "") + question;
    a.submit();
  }
  a.input.focus();
}

// Stops an aside and deletes its session (nothing to delete before its
// first message). Its panel goes with it.
function discardAsideChat(a) {
  asides.delete(a.aside.id);
  speech?.stopFor(a.id);
  a.closeDetails();
  a.closePicker();
  a.pane.remove();
  a.quietExit = true;
  if (a.running || a.resumable) {
    neel.discardAside(a.id).catch((e) =>
      window.nimiumEditor?.notice(`Couldn't delete the side question's session: ${e.message ?? e}`, true));
  }
}

function closeAside(a) {
  const parent = a.aside;
  discardAsideChat(a);
  showAsides();
  if (chats.get(activeId) === parent) parent.input.focus();
}

// Keep as fork: the aside becomes a chat tab right after its chat's, named
// like a fork, redrawn from its transcript (the conversation it copied and
// its own questions), with every tool from its next message.
async function keepAside(a) {
  const parent = a.aside;
  if (!a.resumable) return;
  await a.ready;
  try {
    a.quietExit = true;   // its read-only process is stopped
    await neel.keepAside(a.id);
  } catch (e) {
    a.quietExit = false;
    window.nimiumEditor?.notice(`Couldn't keep the side question: ${e.message ?? e}`, true);
    return;
  }
  asides.delete(parent.id);
  a.running = false;
  a.pending = 0;
  a.taskCut = a.lastUuid || await a.newestInTranscript();   // its own tasks start after it
  a.fork = null;
  a.keptNote = true;   // its next message says it can edit again
  a.becomeChat();
  if (chats.has(parent.id)) parent.tab.after(a.tab);
  else $("#tab-list").append(a.tab);
  const order = [...chats.values()];
  order.splice(chats.has(parent.id) ? order.indexOf(parent) + 1 : order.length, 0, a);
  chats.clear();
  for (const c of order) chats.set(c.id, c);
  a.hide();   // drawn again from the transcript by `activate`
  activate(a.id);
  showAsides();
  await a.rename(`↳ ${parent.title.replace(/^↳ /, "")}`);   // also saves chats.json
}

// Insert in chat: `text` (an aside's reply, its Markdown, or a part of it
// selected) goes into the chat's message box at its cursor, quoted under a
// label with the question it answers, on lines of its own. Never sent.
function insertFromAside(a, replyNode, text = replyNode?.replyText ?? "") {
  const parent = a.aside;
  if (!parent || !text.trim()) return;
  if (!chats.has(parent.id)) {
    window.nimiumEditor?.notice("The chat this side question is about is closed.", true);
    return;
  }
  // The question: the user message before the reply, without its quote.
  let q = replyNode ?? null;
  while (q && !q.matches(".msg.user")) q = q.previousElementSibling;
  const asked = (q?.textContent ?? "").split(/\r?\n/).filter((l) => !/^\s*>/.test(l))
    .join(" ").replace(/\s+/g, " ").trim();
  const short = asked.length > 120 ? asked.slice(0, 120).trimEnd() + "…" : asked;
  const label = short ? `(From a side question: "${short}")` : "(From a side question)";
  const quoted = text.replace(/\s+$/, "").split(/\r?\n/).map((l) => (l.trim() ? `> ${l}` : ">")).join("\n");
  if (activeId !== parent.id) activate(parent.id);
  window.nimiumLayout?.showPanel("chat");
  const ta = parent.input;
  const at = ta.selectionEnd, v = ta.value;
  const before = at === 0 ? "" : v[at - 1] === "\n" ? (at > 1 && v[at - 2] === "\n" ? "" : "\n") : "\n\n";
  ta.setRangeText(`${before}${label}\n${quoted}\n\n`, at, at, "end");
  parent.fitInput();
  ta.focus();
}

// The panel and the selection button (aside.js): "Ask aside" on text
// selected in a chat's log, "Insert in chat" in an aside's.
let asidePanel = null;
import("./aside.js").then(({ setupAsides }) => {
  asidePanel = setupAsides({
    panel: $("#aside"),
    // The chat or aside whose log holds `node`, if any.
    logOf(node) {
      const c = chats.get(activeId);
      if (c?.agent) return null;   // no side questions about a subagent's tab
      if (c?.log.contains(node)) return { kind: "chat", owner: c, log: c.log };
      const a = c && asides.get(c.id);
      if (a?.log.contains(node)) return { kind: "aside", owner: a, log: a.log };
      return null;
    },
    ask: (chat, text) => openAside(chat, { quote: text }),
    insert: (aside, text, node) => insertFromAside(aside, node?.closest?.(".msg") ?? aside.log.lastElementChild, text),
    close() { const a = asides.get(activeId); if (a) closeAside(a); },
  });
  showAsides();
}).catch((e) => console.warn("No side questions: aside.js not loaded:", e));

// Chat tabs are dragged along the bar (tabdrag.js, decided 2026-12-02); the
// new order goes into `chats` and so into chats.json, which keeps it across
// reloads and restarts.
import("./tabdrag.js").then(({ setupTabDrag }) => setupTabDrag($("#tab-list"), {
  selector: ".tab",
  onMove(tab) {
    const place = new Map([...$("#tab-list").children].map((t, i) => [t, i]));
    const order = [...chats.values()].sort((a, b) => (place.get(a.tab) ?? 1e9) - (place.get(b.tab) ?? 1e9));
    chats.clear();
    for (const c of order) chats.set(c.id, c);
    saveChats();
    const moved = order.find((c) => c.tab === tab);
    if (moved) activate(moved.id);
  },
})).catch((e) => console.warn("Chat tabs can't be moved: tabdrag.js not loaded:", e));

async function closeChat(id) {
  const chat = chats.get(id);
  if (!chat) return;
  // Its subagents' tabs go with it (see "subagents").
  for (const view of [...agentViews.values()]) if (view.rootChat() === chat) closeChat(view.id);
  chat.dispose?.();
  const ids = [...chats.keys()];
  if (asides.has(id)) discardAsideChat(asides.get(id));
  speech?.stopFor(id);   // its reply stops being read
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
  const chat = chats.get(sessionId) ?? asideOf(sessionId);
  if (!chat) return;
  for (const line of lines) {
    let ev;
    try { ev = JSON.parse(line); } catch (_) { continue; }
    ev.nimiumAt = Date.now();   // when it arrived, for the cache clock (it may be handled later)
    if (chat.loading) chat.queue.push([ev, line.length]);
    else chat.handle(ev, line.length);
  }
});

$("#new-tab").addEventListener("click", () => newChat());
// A plain wheel over the tab bar scrolls it sideways, as in VS Code (editor.js
// does the same for the editor's). Sideways deltas (trackpads) and
// Ctrl/Cmd+wheel are left to the browser.
$("#tab-list").addEventListener("wheel", (e) => {
  const bar = e.currentTarget;
  if (e.deltaX || !e.deltaY || e.ctrlKey || e.metaKey || bar.scrollWidth <= bar.clientWidth) return;
  const before = bar.scrollLeft;
  bar.scrollLeft += e.deltaMode === 1 ? e.deltaY * 20 : e.deltaY;   // 1: lines (Firefox)
  if (bar.scrollLeft !== before) e.preventDefault();
}, { passive: false });
pastChats.button.addEventListener("click", () => (pastChats.isOpen ? pastChats.close() : pastChats.open()));
pastChats.filter.addEventListener("input", () => pastChats.render());
pastChats.root.addEventListener("keydown", (e) => pastChats.onKey(e));
document.addEventListener("mousedown", (e) => {
  if (pastChats.isOpen && !pastChats.root.contains(e.target) && !pastChats.button.contains(e.target)) {
    pastChats.close();
  }
});

// --- read aloud and Tidy ---
// Decided 2026-12-03 (docs/chat.md "Voice"). speech.js reads replies aloud
// (the speaker icon on each reply, the voice bar above the message box);
// tidy.js is the Tidy button left of Send. Both are imported here like
// slashlist.js, and both use Haiku through `haikuCall`: the server's lean
// `claude -p` (nimium/haiku.nim) streams its text back as `haikuText`
// pushes {id, text, done, error, kind}, matched here by id, the way `info`
// answers are. Missing or signed-out Claude Code shows the banner; the
// callers say anything else. A page reload cancels every call (startup).

const haikuCalls = new Map();   // id -> {onText, resolve, reject}
let haikuSeq = 0;

// Starts a call: `start(id)` is the neel call that starts it, `onText(text)`
// gets its text as it streams. Returns {id, done, cancel}: `done` settles
// when it ends, rejected with an Error whose `kind` is the server's
// ("missing", "signedOut", "timeout", "cancelled", "").
function haikuCall(start, onText) {
  const id = `haiku-${Date.now().toString(36)}-${++haikuSeq}`;
  const done = new Promise((resolve, reject) => haikuCalls.set(id, { onText, resolve, reject }));
  start(id).catch((e) => {
    const w = haikuCalls.get(id);
    haikuCalls.delete(id);
    const err = new Error(e?.message ?? String(e));
    err.kind = /not found/i.test(err.message) ? "missing" : "";
    if (err.kind === "missing") claudeBanner.check();
    w?.reject(err);
  });
  return { id, done, cancel: () => neel.haikuCancel(id).catch(() => { /* already over */ }) };
}

neel.expose("haikuText", (p) => {
  const w = haikuCalls.get(p?.id);
  if (!w) return;
  if (p.text) { try { w.onText?.(p.text); } catch (e) { console.error(e); } }
  if (!p.done) return;
  haikuCalls.delete(p.id);
  if (!p.error) { w.resolve(); return; }
  const err = new Error(p.error);
  err.kind = p.kind ?? "";
  if (err.kind === "missing" || err.kind === "signedOut") claudeBanner.check();
  w.reject(err);
});

const TIDY_REPLIES = 5;           // replies whose code spans give Tidy names
let attachTidyButton = null;      // tidy.js's attachTidy, once loaded
import("./tidy.js").then((m) => {
  attachTidyButton = m.attachTidy;
  for (const c of [...chats.values(), ...asides.values()]) c.attachTidy();
}).catch((e) => console.warn("No Tidy button: tidy.js not loaded:", e));

let speech = null;   // speech.js's {toggle, decorate, stopFor, attachBar}, once loaded
import("./speech.js").then(({ setupSpeech }) => {
  speech = setupSpeech({ haikuCall, notice: (text, isError) => window.nimiumEditor?.notice(text, isError) });
  for (const c of chats.values()) speech.attachBar(c.voiceBar);
}).catch((e) => console.warn("No read aloud: speech.js not loaded:", e));

// --- references in the message box ---
// "(Reference: <path>)", or "(Reference: <path>, lines: 12-30)" from the
// editor, goes in at the message box's cursor, inline, so it can sit in the
// middle of a sentence (decided 2026-12-02): a space on each side where the
// text has none, the cursor after it. Nothing is copied: Claude reads the
// file itself. With no chat open, a new one takes it.
//
// --- files dropped on the chat ---
// A file or folder dragged from Explorer / Finder onto the chat adds
// "(Reference: <absolute path>)" (file or folder alike) to the active
// chat's message box; nothing is copied. Chrome never gives the page a path,
// so `neel.locateDropped` asks the file manager what is selected (the dragged
// item is) and matches name, size and date (src/nimium/shell.nim). A
// `text/uri-list` of file:// URLs, where a browser gives one, is used as is
// (Chrome on Ubuntu 26.04 gives none for a drag from Files, 2026-12-09).
// What can't be found (Linux file managers have no way to ask; a drag from
// another app) gets a notice: copy the path in the file manager and paste it.
// A row dragged from Nimium's own tree (editor.js) carries its
// workspace-relative path as TREE_TYPE and adds "(Reference: <that path>)",
// relative like Mod+L's (decided 2026-12-02). A folder ends in a slash,
// from the tree and from the OS alike, so Claude can tell it from a file.
// A tree drag never has "Files", so it is never taken for one from the OS.
// While a drag the chat takes is over it, the active chat's message box
// wears the tree's gold drop outline (`.ref-drop`).

const PLATFORM = navigator.userAgentData?.platform ?? navigator.platform;
const COPY_PATH_HINT = /^win/i.test(PLATFORM) ? "In File Explorer, Ctrl+Shift+C copies a file's path."
  : /mac/i.test(PLATFORM) ? "In Finder, Option+Cmd+C copies a file's path."
  : "In most file managers, Ctrl+C on a file and Ctrl+V here pastes its path.";

const isFileDrag = (e) => e.dataTransfer?.types.includes("Files") ?? false;
const TREE_TYPE = "application/x-nimium-path";   // editor.js's DRAG_TYPE
const isTreeDrag = (e) => !isFileDrag(e) && (e.dataTransfer?.types.includes(TREE_TYPE) ?? false);

const reference = (path, lines) => `(Reference: ${path}${lines ? `, ${lines}` : ""})`;

// `refs` are {path, lines?} ("lines: 12-30" / "line: 12"). Text the box
// has selected stays: the references go in after it.
function insertReferences(refs) {
  if (!refs.length) return;
  let chat = chats.get(activeId) ?? newChat();
  if (chat.agent) {   // a subagent's tab has no message box: its chat's
    chat = chat.rootChat();
    activate(chat.id);
  }
  window.nimiumLayout?.showPanel("chat");
  const ta = chat.input;
  const at = ta.selectionEnd, v = ta.value;
  const before = at > 0 && !/\s/.test(v[at - 1]) ? " " : "";
  const after = at < v.length && /\s/.test(v[at]) ? "" : " ";
  ta.setRangeText(before + refs.map((r) => reference(r.path, r.lines)).join(" ") + after, at, at, "end");
  chat.fitInput();
  ta.focus();
}

async function referenceDropped(dt) {
  const notice = (text, isError) => window.nimiumEditor?.notice(text, isError);
  // Read the DataTransfer before the first await: Chrome empties it after the drop.
  const items = [];
  for (const item of dt.items) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    const file = item.getAsFile();
    const isDir = entry?.isDirectory ?? false;
    items.push({
      name: entry?.name ?? file?.name ?? "", isDir,
      size: isDir ? 0 : file?.size ?? 0,
      mtime: isDir ? 0 : (file?.lastModified ?? 0) / 1000,
    });
  }
  const uris = dt.getData("text/uri-list").split(/\r?\n/).filter((u) => u.startsWith("file://"));
  if (!items.length) return;
  let paths;
  if (uris.length === items.length) {
    paths = uris.map((u) => {
      const p = decodeURIComponent(new URL(u).pathname);
      return /^\/[a-z]:/i.test(p) ? p.slice(1).replace(/\//g, "\\") : p;
    });
  } else {
    try {
      paths = await neel.locateDropped(items);
    } catch (e) {
      notice(`Could not look up the dropped files: ${e.message}`, true);
      return;
    }
  }
  const refs = [];
  const missing = [];
  items.forEach((item, i) => {
    if (paths[i]) refs.push({ path: item.isDir ? withSlash(paths[i]) : paths[i] });
    else missing.push(item.name);
  });
  insertReferences(refs);
  if (missing.length) {
    notice(`Couldn't tell where ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} on disk. ` +
           `Copy the path in your file manager and paste it into the message. ${COPY_PATH_HINT}`, true);
  }
}

// A folder's absolute path from the OS ends in its own separator.
const withSlash = (p) => /[\\/]$/.test(p) ? p : p + (p.includes("\\") && !p.includes("/") ? "\\" : "/");

function dropCue(on) {
  for (const c of chats.values()) c.input.classList.toggle("ref-drop", on && c.id === activeId);
}

$("#chat").addEventListener("dragover", (e) => {
  if (!isFileDrag(e) && !isTreeDrag(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  dropCue(true);
});
// Leaving the chat, Escape, or a drag from the OS leaving the window.
$("#chat").addEventListener("dragleave", (e) => {
  if (!$("#chat").contains(e.relatedTarget)) dropCue(false);
});
document.addEventListener("dragend", () => dropCue(false));
$("#chat").addEventListener("drop", (e) => {
  if (isTreeDrag(e)) {
    e.preventDefault();
    dropCue(false);
    const path = e.dataTransfer.getData(TREE_TYPE);
    if (path) insertReferences([{ path }]);
    return;
  }
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dropCue(false);
  referenceDropped(e.dataTransfer);
});

// For the power button (power.js): chats with a turn still open, which
// shutting down would interrupt (an approval waiting counts too), or with
// something running in the background, which it would stop.
// For the chat's find bar (chatfind.js): the active chat's tab, pane and log.
// A click outside a chat's open popover (or in another chat) closes it.
document.addEventListener("pointerdown", (e) => {
  for (const c of [...chats.values(), ...asides.values()]) {
    if (!c.pop.hidden && !c.pop.contains(e.target) && !c.meterBtn.contains(e.target)) c.closeDetails();
    if (!c.pickPop.hidden && !c.pickPop.contains(e.target) && !c.modelBtn.contains(e.target)
        && !c.modeBtn.contains(e.target) && !c.cacheBtn.contains(e.target)) c.closePicker();
  }
});

// The cache clock is drawn again when the page comes back into view or
// focus (see "prompt cache"): its timer is the active chat's, while visible.
const redrawCacheClock = () => chats.get(activeId)?.drawCache();
document.addEventListener("visibilitychange", redrawCacheClock);
window.addEventListener("focus", redrawCacheClock);

window.nimiumChat = {
  busyCount: () => [...chats.values(), ...asides.values()]
    .filter((c) => c.pending > 0 || (c.running && c.background.length > 0)).length,
  active() {
    const c = chats.get(activeId);
    return c ? { id: c.id, tab: c.tab, pane: c.pane, log: c.log } : null;
  },
  // Mod+L in the editor (editor.js): [{path, lines?}] into the message box.
  addReferences: insertReferences,
};

// Mod+A with the focus in the active chat (its tab, its messages, the
// pane) selects that chat's messages only, never the page with the editor
// and the tree (decided 2026-11-30). The message box and the model picker
// keep their own.
window.addEventListener("keydown", (e) => {
  const mod = /mac|iphone|ipad/i.test(PLATFORM) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.shiftKey || e.altKey || e.key.toLowerCase() !== "a" || e.defaultPrevented) return;
  const c = chats.get(activeId);
  const a = c && asides.get(c.id);
  const focus = document.activeElement;
  if (!c || !focus) return;
  const log = a?.pane.contains(focus) ? a.log : c.pane.contains(focus) || c.tab.contains(focus) ? c.log : null;
  if (!log || focus.matches("input, textarea, select")) return;
  e.preventDefault();
  window.getSelection().selectAllChildren(log);
});

(async () => {
  workspace = await neel.workspaceRoot();
  $("#workspace").textContent = workspace;
  document.title = `Nimium — ${workspace.split(/[\\/]/).pop()}`;
  claudeBanner.check();  // not awaited: the page doesn't wait for claude
  // Read aloud and Tidy calls from before a reload are dropped (see "read aloud and Tidy").
  neel.haikuCancel("").catch((e) => console.warn("Haiku calls not cancelled:", e));
  // Side questions left from before the reload are thrown away (see "side questions").
  neel.discardAsides().then((errors) => {
    for (const m of errors) console.warn("Side question not deleted:", m);
  }, (e) => console.warn("Side questions not discarded:", e));
  await Promise.all([mdReady, tasksReady]);   // replies are drawn as Markdown from the start

  const saved = await neel.loadChatList();
  for (const s of saved) chats.set(s.id, new Chat(s));
  // Sessions still running in this Nimium process (the page was reloaded).
  const live = new Set(await neel.claudeSessions());
  activate(saved.length ? saved[0].id : null);
  for (const c of chats.values()) c.restore(live.has(c.id));
  loadChoices();         // not awaited: the pickers fill in when it answers
})();
