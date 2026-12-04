// tasklist.js - the chat's task list (decided 2026-12-03, docs/chat.md
// "Task list").
//
// Claude keeps a checklist for multi-step work with Claude Code's
// `TaskCreate` and `TaskUpdate` tools (a chat's process gets them through
// CLAUDE_CODE_ENABLE_TODO_TOOLS, claude.nim "Task lists"). `TaskList` builds
// the list from those calls and their results, live or from a transcript,
// and `attachTaskPanel` draws it in a panel above the message box: each
// task's subject, the one in progress with a spinner and its `activeForm`
// (the subject when the model left it out, as Sonnet does), done ones
// checked; a click on its head folds it to one line, the count and the
// task in progress ("2 / 4 · Creating count.nim"). `doneLine` is
// what a finished list leaves in the log. The module knows nothing of the
// chat: app.js feeds it the events, decides when a list is finished (a turn
// ends with every task done) and hides the tool cards (`isTaskCall`).
//
// How the list is built (FINDINGS.md "Task lists"):
// - A call's input is kept until its result comes, and only a result that
//   isn't an error counts. A task's id is only in its `TaskCreate` result
//   (`tool_use_result.task.id`, or "Task #3 created" in the result's text).
//   A `TaskUpdate` of a task Claude Code doesn't know comes back with
//   `success: false` (or "Task not found") and no `is_error`: skipped.
// - Ids go on across the lists of a session ("5", "6", ... after "1".."4"),
//   so one `TaskCreate` after another make one list. A `TaskCreate` starts
//   a new list when every task of the old one is done, or when its id
//   isn't above every id in it: a fork's Claude Code starts its own ids at
//   "1" again (it doesn't get its parent's `~/.claude/tasks/`). For the
//   same reason a fork drops an unfinished list where it was made
//   (`forked`; app.js knows where).
// - A list that was left unfinished (the turn stopped, Claude moved on)
//   stays and later tasks join it, as they do in Claude Code's own store.
// - `deleted` removes a task. The model may write `active_form`, `task_id`
//   or `id` (Claude Code fixes them before the tool runs, but the stream
//   shows what the model wrote): read as well.
//
// Text goes in with textContent only.

const TASK_TOOLS = new Set(["TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]);
const STATUSES = new Set(["pending", "in_progress", "completed"]);

// A tool call the chat shows no card for: a task tool, or the ToolSearch
// that loads them (its query names task tools only).
export function isTaskCall(block) {
  if (TASK_TOOLS.has(block?.name)) return true;
  const query = block?.name === "ToolSearch" ? block.input?.query : null;
  if (typeof query !== "string" || !query.startsWith("select:")) return false;
  const names = query.slice(7).split(",").map((n) => n.trim()).filter(Boolean);
  return names.length > 0 && names.every((n) => TASK_TOOLS.has(n));
}

function str(v) {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

// A numeric id's number, else NaN (which no comparison is true for).
function idNumber(id) {
  return /^\d+$/.test(id) ? Number(id) : NaN;
}

function resultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b) => (b?.type === "text" && typeof b.text === "string" ? b.text : "")).join("\n");
}

export class TaskList {
  constructor() {
    this.tasks = [];         // {id, subject, activeForm, status}, in the order created
    this.calls = new Map();  // tool_use id -> {name, input}, until its result
  }

  reset() {
    this.tasks = [];
    this.calls.clear();
  }

  get done() { return this.tasks.filter((t) => t.status === "completed").length; }
  get allDone() { return this.tasks.length > 0 && this.tasks.every((t) => t.status === "completed"); }
  get active() { return this.tasks.find((t) => t.status === "in_progress") ?? null; }

  // Takes a page event (live or from the transcript, history.nim's shape);
  // true when the list changed. A subagent's calls are its own.
  feed(ev) {
    const content = ev?.message?.content;
    if (!Array.isArray(content) || ev.parent_tool_use_id) return false;
    let changed = false;
    if (ev.type === "assistant") {
      for (const b of content) {
        if (b?.type === "tool_use" && (b.name === "TaskCreate" || b.name === "TaskUpdate") && typeof b.id === "string") {
          this.calls.set(b.id, { name: b.name, input: b.input && typeof b.input === "object" ? b.input : {} });
        }
      }
    } else if (ev.type === "user") {
      const results = content.filter((b) => b?.type === "tool_result");
      for (const b of results) {
        const call = this.calls.get(b.tool_use_id);
        if (!call) continue;
        this.calls.delete(b.tool_use_id);
        if (b.is_error) continue;
        // The event's `tool_use_result` belongs to its one tool result.
        const result = results.length === 1 && ev.tool_use_result && typeof ev.tool_use_result === "object"
          ? ev.tool_use_result : null;
        const text = resultText(b.content);
        if (call.name === "TaskCreate") changed = this.created(call.input, result, text) || changed;
        else changed = this.updated(call.input, result, text) || changed;
      }
    }
    return changed;
  }

  created(input, result, text) {
    const id = str(result?.task?.id) || (/Task #(\S+) created/.exec(text)?.[1] ?? "");
    if (!id) return false;
    if (this.allDone || this.tasks.some((t) => t.id === id || idNumber(id) <= idNumber(t.id))) this.tasks = [];
    this.tasks.push({
      id,
      subject: str(input.subject).trim() || str(input.description).trim() || `Task ${id}`,
      activeForm: str(input.activeForm ?? input.active_form).trim(),
      status: "pending",
    });
    return true;
  }

  updated(input, result, text) {
    if (result?.success === false || (!result && /not found/i.test(text))) return false;
    const id = str(input.taskId ?? input.task_id ?? input.id) || str(result?.taskId);
    const i = this.tasks.findIndex((t) => t.id === id);
    if (!id || i < 0) return false;
    const task = this.tasks[i];
    const status = str(input.status);
    if (status === "deleted") {
      this.tasks.splice(i, 1);
      return true;
    }
    if (STATUSES.has(status)) task.status = status;
    const subject = str(input.subject).trim();
    if (subject) task.subject = subject;
    const activeForm = str(input.activeForm ?? input.active_form).trim();
    if (activeForm) task.activeForm = activeForm;
    return true;
  }

  // A finished list (every task done) goes: its subjects for `doneLine`,
  // or null when it isn't finished.
  close() {
    if (!this.allDone) return null;
    const subjects = this.tasks.map((t) => t.subject);
    this.tasks = [];
    return subjects;
  }

  // The conversation was forked here: the fork's Claude Code starts with no
  // tasks, so an unfinished list goes too (nothing would ever update it).
  // Returns a finished one's subjects, as `close` does.
  forked() {
    const subjects = this.close();
    this.reset();
    return subjects;
  }
}

function spinner() {
  const s = document.createElement("span");
  s.className = "task-spin";
  s.setAttribute("aria-hidden", "true");
  return s;
}

// What a task shows: the in-progress form while it runs.
function label(task) {
  return task.status === "in_progress" ? task.activeForm || task.subject : task.subject;
}

// The panel above the message box (`host`: its empty element in the pane).
// Returns `draw(list)`, which shows `list` (hidden while it's empty).
export function attachTaskPanel(host) {
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "task-toggle";
  toggle.setAttribute("aria-expanded", "true");
  toggle.title = "Claude's task list · click to fold";
  const caret = document.createElement("span");
  caret.className = "task-caret";
  caret.setAttribute("aria-hidden", "true");
  caret.textContent = "›";
  const count = document.createElement("span");
  count.className = "task-count";
  const word = document.createElement("span");
  word.className = "task-word";
  const now = document.createElement("span");
  now.className = "task-now";
  toggle.append(caret, count, word, now);
  const items = document.createElement("ol");
  items.className = "task-items";
  host.append(toggle, items);
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(open));
    toggle.title = open ? "Claude's task list · click to fold" : "Claude's task list · click to show every task";
    items.hidden = !open;
  });

  return function draw(list) {
    host.hidden = list.tasks.length === 0;
    if (host.hidden) return;
    const active = list.active;
    count.textContent = `${list.done} / ${list.tasks.length}`;
    word.textContent = list.tasks.length === 1 ? "task" : "tasks";
    now.replaceChildren();
    if (active) now.append(spinner(), label(active));
    else if (list.allDone) now.append("done");
    now.hidden = !now.firstChild;
    let activeRow = null;
    items.replaceChildren(...list.tasks.map((t) => {
      const row = document.createElement("li");
      row.className = `task-row task-${t.status === "in_progress" ? "active" : t.status === "completed" ? "done" : "pending"}`;
      const mark = document.createElement("span");
      mark.className = "task-mark";
      mark.setAttribute("aria-hidden", "true");
      if (t.status === "in_progress") mark.append(spinner());
      const text = document.createElement("span");
      text.className = "task-text";
      text.textContent = label(t);
      if (t.status === "in_progress" && text.textContent !== t.subject) row.title = t.subject;
      row.append(mark, text);
      if (t.status === "in_progress") activeRow = row;
      return row;
    }));
    // The task in progress stays in view in a long list (the list scrolls, not the page).
    if (activeRow && !items.hidden) {
      const top = activeRow.offsetTop - items.offsetTop;
      if (top < items.scrollTop) items.scrollTop = top;
      else if (top + activeRow.offsetHeight > items.scrollTop + items.clientHeight) {
        items.scrollTop = top + activeRow.offsetHeight - items.clientHeight;
      }
    }
  };
}

// The line a finished list leaves in the log: "4 / 4 tasks done", opening
// into the tasks (a <details> whose text stays on the page, for find).
export function doneLine(subjects) {
  const node = document.createElement("details");
  node.className = "task-summary";
  const summary = document.createElement("summary");
  summary.textContent = `${subjects.length} / ${subjects.length} task${subjects.length === 1 ? "" : "s"} done`;
  const list = document.createElement("ol");
  for (const s of subjects) {
    const li = document.createElement("li");
    li.textContent = s;
    list.append(li);
  }
  node.append(summary, list);
  return node;
}
