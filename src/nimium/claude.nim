## nimium/claude.nim - Claude Code sessions as child processes.
##
## Each chat tab is one long-lived `claude -p` process speaking stream-json on
## stdin/stdout (wire format: `spikes/claude-headless/FINDINGS.md`). This
## module starts, feeds, interrupts and stops those processes, and hands
## every stdout line to an `EventSink`. It knows nothing about Neel or the
## page: `nimium.nim` supplies a sink that forwards the lines to the window.
##
## Threading. Every session has one owner thread that alone touches its
## `Process` (osproc refs are not safe to share). Other threads (Neel's
## workers, running the exposed procs) talk to it through the session's
## `Channel[Command]`, looked up in a registry guarded by `registryLock`.
## The owner loop drains commands, then reads whatever stdout has ready
## (waiting at most `PollMs`), splits it into lines and calls the sink once
## per batch, so a fast token stream becomes a few pushes, not hundreds.
##
## Events. Lines from claude are passed through verbatim. The module adds its
## own events, also one JSON object per line, all `{"type":"nimium",...}`:
## `started` (pid), `stderr` (a non-JSON output line, `text`), `error`
## (`message`) and `exited` (`code`; always the last event of a session).
##
## Approvals. Sessions run with `--permission-prompt-tool stdio` by default.
## The owner thread remembers each `can_use_tool` request's input, so
## `respondPermission` only needs the request id; an allow echoes the
## original input back. Requests still open when the session stops are
## denied. One Claude Code gives up (`control_cancel_request` with its
## `request_id`: the subagent that asked was stopped, or the turn) stops
## waiting; the line still goes to the page, which marks its card.
##
## Info requests. `requestInfo` writes a control request that only reads
## (`get_context_usage`, the data behind `/context`; `get_usage`, behind
## `/usage`). Neither sends anything to the model or spends tokens. The
## answer is an ordinary `control_response` line with the same `request_id`,
## passed through like any other line, so the page matches it itself.
##
## Settings. A session starts with the chat's model, effort and permission
## mode (`--model`, `--effort`, `--permission-mode`; empty = the user's own
## Claude Code settings) and `--allow-dangerously-skip-permissions`, which
## only makes bypass available. `changeSetting` changes them while it runs,
## for the next turn: `set_model`, `apply_flag_settings` with `effortLevel`,
## `set_permission_mode` (checked on 2.1.330; bypass is refused without that
## flag). `claudeOptions` asks a short-lived claude what the pickers offer,
## and the slash commands for the message box's `/` list.
##
## Thinking (decided 2026-12-03, docs/chat.md "Thinking blocks"). The first
## line every process gets is `ThinkingDisplayLine`, a `set_max_thinking_tokens`
## control request with only `thinking_display: "summarized"` (checked on
## 2.1.330: it applies to the first turn, and leaves the thinking budget
## alone): thinking blocks then stream the API's summary of the model's
## thinking, which the chat shows in a folded box. Without it Claude Code's
## default (`updates`) sends them empty. The hidden flag
## `--thinking-display summarized` does the same, but claude refuses to
## start with a flag it doesn't know, so a Claude Code without it would
## break every chat; a control request it doesn't know only gets an error
## `control_response` (the page ignores answers it didn't ask for) and the
## chat goes on without thinking text. A user's `showThinkingSummaries`
## setting wins over the request. It changes what reaches the page, not
## how much the model thinks (that's the effort). FINDINGS.md has the
## events.
##
## Forks (decided 2026-12-02). A fork's first start copies another
## session's conversation, up to one of its transcript entries, into a new
## session under the fork's own id: `--resume <parent> --fork-session
## --session-id <id> --resume-session-at <entry>` (the last one is hidden
## in `--help`; FINDINGS.md), with `--name` for its title. Claude Code
## writes the fork's transcript only with its first message, so until then
## the caller starts it this way again; after that it is a session like
## any other (`resume`). Files on disk are never touched.
##
## Read-only sessions (decided 2026-12-03, docs/chat.md "Side questions").
## A side question ("aside") is a fork that may only read. Its tool list
## must stay the chat's, or the fork would miss the chat's prompt cache
## (tools come first in the cached prefix), so `--tools` and deny rules
## are out. Instead the process registers a PreToolUse hook over the
## control protocol (an `initialize` request with `hooks`, sent first) and
## answers each `hook_callback` request itself on the owner thread: a tool
## in `ReadOnlyTools` gets no decision (the user's permission rules apply
## as usual), every other one is denied with a reason Claude sees. The
## callbacks never reach the sink. A Claude Code that refuses the hook
## (`initialize` answered with an error) would run every tool, so the
## process is killed at once. Checked on 2.1.330 (FINDINGS.md).
##
## Names (decided 2026-12-02). A chat's title is stored in Claude Code
## itself (`custom-title` records, which its own lists and Nimium's history
## list read), one of three ways depending on the process: a new session
## gets `--name` when it starts, a running one `rename_session` (as the
## hosting app, `source: "host"`, which Claude Code counts as the user's
## own rename; `renameSession`), and one with a transcript and no process
## a short-lived `claude --resume <id> --name <title>` that gets no message
## (`renameStored`; no tokens). Which titles are free is history.nim's.
##
## Turns. `openTurns` counts the user messages written minus the `result`
## events seen, for the page's busy state after a reload. Claude Code also
## starts turns with no message: when a background subagent ends, it runs
## one turn for its `task_notification` (FINDINGS.md "Subagents"). Every
## turn starts with a `system` / `init` event, so one that arrives while no
## turn is open counts as one; its `result` closes it. When a message is
## written just before such a turn starts, that turn's `init` finds the
## count above 0 and its `result` brings it back to 0; the message's own
## turn then counts itself through its `init`. Each turn is counted once.
##
## Background work (decided 2026-12-04, docs/chat.md "Stopping background
## work"). A background subagent, or a command Claude runs in the
## background, keeps going after the turn's `result`. Claude Code reports
## what runs with `background_tasks_changed` (`tasks`: id, type,
## description); the owner thread keeps the last list for `sessionState`.
## Nimium sends no `initialize` for chats, so Claude Code's interrupt stops
## background subagents (and the commands they started) too, even with no
## turn open, and starts no turn after. It leaves the commands Claude
## itself started in the background, so `interrupt` (the chat's Stop)
## sends a `stop_task` for each of those after it (`leftByInterrupt`; no
## turn follows those either). `stopTask` stops one task (`stop_task`,
## a subagent's card): background or foreground, Claude Code answers it
## with an empty success and ends the task with a `task_notification`
## whose status is `stopped`; for a background one it then starts a turn
## by itself to report it. Checked on 2.1.330 (FINDINGS.md "Stopping
## background work").
##
## Page reloads. The page loses its state when it reloads, while the
## sessions keep running. `sessionState` tells it what it cannot rebuild
## from the transcript on disk: whether a turn is in progress, the
## `can_use_tool` requests still waiting for an answer (their original
## lines, to be handled like fresh events) and what runs in the background.
##
## Environment. A chat's claude should behave like `claude` typed in the
## user's own terminal, so it gets Nimium's whole environment. The exception
## is a Nimium started by a Claude app (a Claude Code shell sets
## `CLAUDECODE`, the desktop app's preview `CLAUDE_AGENT_SDK_VERSION`): that
## app's own `CLAUDE*` / `ANTHROPIC*` variables would make the child act as
## part of the app's session, so every such variable is dropped, the user's
## own ones (`ANTHROPIC_API_KEY`, `CLAUDE_CONFIG_DIR`) included.
##
## Task lists (decided 2026-12-03, docs/chat.md "Task list"). A chat's
## process also gets `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` (`taskTools`,
## `sessionEnv`), which headless sessions need for Claude Code's
## `TaskCreate` / `TaskUpdate` tools; the page draws the chat's task list
## from those calls. Only the chats' processes get it: not asides (an aside
## without it still reads its chat's whole prompt cache; FINDINGS.md "Task
## lists"), and not `childEnv`'s other users (the terminal's shells, where
## a `claude` typed by the user stays as it is, and the Haiku calls).
##
## Availability. `claudeStatus` checks without spending tokens whether claude
## can be used at all: `claude --version` (installed) and `claude auth
## status` (signed in), both with the chats' environment. A missing
## executable also makes `startSession` raise, before any thread starts.

import std/[os, osproc, streams, strtabs, strutils, sequtils, json, locks,
            tables, times, atomics, sysrand]
import pipes, spawn

type
  EventSink* = proc(ctx: int; sessionId: string; lines: seq[string]) {.nimcall, gcsafe.}
    ## Receives a batch of event lines (JSON text) for one session. Called on
    ## the session's owner thread; `ctx` is the value given to `startSession`
    ## (Nimium passes the Neel window id).

  SessionOptions* = object
    cwd*: string             ## working directory; "" = this process's cwd
    resume*: bool            ## true: `--resume <id>`, false: `--session-id <id>`
    forkFrom*: string        ## a fork's first start: copy this session's conversation into `<id>`
    forkAt*: string          ## ... up to and including this transcript entry ("" = all of it)
    name*: string            ## `--name`: the session's title in Claude Code's lists ("" = none)
    model*: string           ## "" = claude's default
    effort*: string          ## "" = claude's default (the user's settings)
    permissionMode*: string  ## "" = claude's default
    allowBypass*: bool       ## `--allow-dangerously-skip-permissions`: bypass can be switched on later
    approvals*: bool = true  ## send approval requests to the page
    readOnly*: bool          ## only `ReadOnlyTools` may run (see "Read-only sessions")
    extraArgs*: seq[string]  ## appended to the claude command line
    claudePath*: string      ## "" = find `claude` on PATH
    keepHostEnv*: bool       ## true: never drop CLAUDE* / ANTHROPIC* (see `childEnv`)
    taskTools*: bool         ## `TaskToolsVar` in its environment (see "Task lists")

  ClaudeSessionError* = object of CatchableError

  CommandKind = enum
    ckLine        ## write `line` to stdin
    ckPermission  ## answer a `can_use_tool` request
    ckClose       ## interrupt, close stdin, kill after `CloseGraceMs`
    ckStop        ## interrupt, then `stop_task` what it leaves (see "Background work")

  Command = object
    kind: CommandKind
    line: string        # ckLine
    turn: bool          # ckLine: a user message (starts a turn)
    requestId: string   # ckPermission
    allow: bool
    message: string

  Session = object
    id: string
    opts: SessionOptions
    sink: EventSink
    ctx: int
    commands: Channel[Command]
    thread: Thread[ptr Session]
    done: Atomic[bool]
    stateLock: Lock      # guards the fields below (owner writes, `sessionState` reads)
    openTurns: int       # turns open: messages written and unprompted `init`s, minus `result`s (see "Turns")
    waiting: seq[tuple[requestId, line: string]]  # unanswered can_use_tool requests
    background: seq[BackgroundTask]  # the last `background_tasks_changed` list

  BackgroundTask* = object
    ## One task running in the background (see "Background work").
    taskId*: string        ## `task_id`: a subagent's agent id, or a command's id
    kind*: string          ## `task_type`: "local_agent", "local_bash", ...
    description*: string
    parentTaskId*: string  ## the subagent that started it; "" for the chat's own

  SessionState* = object
    running*: bool         ## the process is up
    openTurns*: int        ## turns sent and not yet finished
    pending*: seq[string]  ## unanswered `can_use_tool` request lines, oldest first
    background*: seq[BackgroundTask]  ## what runs in the background now

  ClaudeStatus* = object
    installed*: bool       ## `claude --version` ran and exited 0
    version*: string       ## "2.1.325"; "" when not installed
    authKnown*: bool       ## `claude auth status` gave a JSON answer
    loggedIn*: bool        ## ... and it says signed in
    authMethod*: string    ## "claude.ai", "api_key", "none", ...
    error*: string         ## why not installed, or why the sign-in is unknown

const
  PollMs = 10            ## longest wait for output before re-checking commands
  MaxBatchLines = 256    ## flush a batch at this many lines even mid-burst
  MaxBatchMs = 30        ## ... or when it has been collecting this long
  CloseGraceMs = 5_000   ## after closing stdin, kill if still running
  ThinkingDisplayLine* = """{"type":"control_request","request_id":"nimium-thinking",""" &
    """"request":{"subtype":"set_max_thinking_tokens","thinking_display":"summarized"}}"""
    ## Sent first to every process: thinking summaries (see "Thinking" in the header).
  TaskToolsVar* = "CLAUDE_CODE_ENABLE_TODO_TOOLS"
    ## Set to "1" for a session with `taskTools` (see "Task lists").
  ReadOnlyTools* = ["Read", "Grep", "Glob", "ToolSearch"]
    ## What a read-only session may run (ToolSearch only loads deferred
    ## tools' descriptions, which are then refused like any other).
  ReadOnlyHook = "nimium-read-only"
  ReadOnlyInitLine = """{"type":"control_request","request_id":"nimium-hooks",""" &
    """"request":{"subtype":"initialize","hooks":{"PreToolUse":[{"hookCallbackIds":["""" &
    ReadOnlyHook & """"]}]}}}"""
  ReadOnlyRefusal* = "Refused: this is a read-only side question in Nimium. Only Read, " &
    "Grep and Glob work here; the user can make changes from the main chat."

var
  registryLock: Lock
  registry {.guard: registryLock.}: Table[string, ptr Session]

initLock(registryLock)

# --- helpers ---------------------------------------------------------------------

proc newSessionId*(): string =
  ## A random UUID v4, the form `--session-id` requires.
  var b: array[16, byte]
  if not urandom(b):
    raise newException(OSError, "could not read random bytes for a session id")
  b[6] = (b[6] and 0x0f) or 0x40
  b[8] = (b[8] and 0x3f) or 0x80
  var hex = ""
  for x in b: hex.add toLowerAscii(toHex(x))
  hex[0..7] & "-" & hex[8..11] & "-" & hex[12..15] & "-" & hex[16..19] & "-" & hex[20..31]

proc nimiumEvent(subtype: string; fields: openArray[(string, JsonNode)] = []): string =
  var n = %*{"type": "nimium", "subtype": subtype}
  for (k, v) in fields: n[k] = v
  $n

proc userMessageLine(text: string): string =
  $(%*{"type": "user", "parent_tool_use_id": newJNull(),
       "message": {"role": "user", "content": text}})

proc controlResponseLine(requestId: string; decision: JsonNode): string =
  $(%*{"type": "control_response", "response": {
        "subtype": "success", "request_id": requestId, "response": decision}})

proc backgroundTasks*(event: JsonNode): seq[BackgroundTask] =
  ## The tasks of a `background_tasks_changed` event (see "Background
  ## work"); entries without a `task_id` are skipped.
  for t in event{"tasks"}.getElems:
    let id = t{"task_id"}.getStr
    if id.len > 0:
      result.add BackgroundTask(taskId: id, kind: t{"task_type"}.getStr,
                                description: t{"description"}.getStr,
                                parentTaskId: t{"parent_task_id"}.getStr)

proc leftByInterrupt*(tasks: openArray[BackgroundTask]): seq[string] =
  ## The ids of the tasks Claude Code's interrupt leaves running (see
  ## "Background work"): commands, not under a subagent it stops (a
  ## command of a subagent that is no longer listed counts too).
  var agents: seq[string]
  for t in tasks:
    if t.kind == "local_agent": agents.add t.taskId
  for t in tasks:
    if t.kind != "local_agent" and t.parentTaskId notin agents: result.add t.taskId

proc stopTaskLine*(requestId, taskId: string): string =
  ## The control request that stops one task (see "Background work").
  $(%*{"type": "control_request", "request_id": requestId,
       "request": {"subtype": "stop_task", "task_id": taskId}})

proc readOnlyDecision*(request: JsonNode): JsonNode =
  ## The answer to a read-only session's `hook_callback` request (its
  ## `request` object; see "Read-only sessions"): `{}` (no decision) for a
  ## tool in `ReadOnlyTools`, else a PreToolUse deny with `ReadOnlyRefusal`.
  let tool = request{"input", "tool_name"}.getStr
  if tool in ReadOnlyTools: return newJObject()
  %*{"hookSpecificOutput": {"hookEventName": "PreToolUse",
     "permissionDecision": "deny", "permissionDecisionReason": ReadOnlyRefusal}}

proc claudeCommand*(opts: SessionOptions): tuple[exe: string; pre: seq[string]] =
  ## The executable to start and any arguments that go before claude's own.
  ## An npm install puts a `claude.cmd` shim on PATH on Windows, which
  ## CreateProcess cannot start directly, so that goes through `cmd /c`.
  ## Raises `ClaudeSessionError` when claude isn't found (also used by
  ## nimium/haiku).
  let exe = if opts.claudePath.len > 0: opts.claudePath else: findExe("claude")
  if exe.len == 0 or not fileExists(exe):
    raise newException(ClaudeSessionError,
      "Claude Code not found (looked for " &
      (if opts.claudePath.len > 0: opts.claudePath else: "`claude` on PATH") & ")")
  when defined(windows):
    if exe.toLowerAscii.endsWith(".cmd") or exe.toLowerAscii.endsWith(".bat"):
      return (getEnv("COMSPEC", "cmd.exe"), @["/d", "/s", "/c", exe])
  (exe, @[])

proc claudeArgs(id: string; opts: SessionOptions): seq[string] =
  result = @["-p", "--input-format", "stream-json", "--output-format", "stream-json",
             "--verbose", "--include-partial-messages"]
  if opts.forkFrom.len > 0:
    # A fork (see the header): the parent's conversation in a new session
    # under our own id; the parent's transcript is left as it is.
    result.add ["--resume", opts.forkFrom, "--fork-session", "--session-id", id]
    if opts.forkAt.len > 0:
      result.add ["--resume-session-at", opts.forkAt]
  else:
    result.add(if opts.resume: "--resume" else: "--session-id")
    result.add id
  if opts.name.len > 0:
    result.add ["--name", opts.name]
  if opts.approvals:
    result.add ["--permission-prompt-tool", "stdio"]
  if opts.model.len > 0:
    result.add ["--model", opts.model]
  if opts.effort.len > 0:
    result.add ["--effort", opts.effort]
  if opts.permissionMode.len > 0:
    result.add ["--permission-mode", opts.permissionMode]
  if opts.allowBypass:
    result.add "--allow-dangerously-skip-permissions"
  result.add opts.extraArgs

proc startedByClaudeApp*(): bool =
  ## Nimium itself runs under a Claude app (a Claude Code shell, the desktop
  ## app's preview), whose variables must not reach the chats.
  existsEnv("CLAUDECODE") or existsEnv("CLAUDE_AGENT_SDK_VERSION")

proc childEnv*(keepHost = false): StringTableRef =
  ## The environment for a claude child: nil (inherit everything, as a
  ## terminal would) unless Nimium was started by a Claude app; then this
  ## process's environment without any CLAUDE* / ANTHROPIC* variable, so the
  ## child uses the user's own `claude auth login`.
  if keepHost or not startedByClaudeApp(): return nil
  result = newStringTable(modeCaseSensitive)
  for k, v in envPairs():
    let u = k.toUpperAscii
    if not (u.startsWith("CLAUDE") or u.startsWith("ANTHROPIC")):
      result[k] = v

proc sessionEnv*(opts: SessionOptions): StringTableRef =
  ## A session's environment: `childEnv`, plus `TaskToolsVar` when it has
  ## `taskTools` (see "Task lists"); nil (inherit) when that adds nothing.
  result = childEnv(opts.keepHostEnv)
  if not opts.taskTools: return
  if result.isNil:
    result = newStringTable(modeCaseSensitive)
    for k, v in envPairs(): result[k] = v
  result[TaskToolsVar] = "1"

proc runQuick(cmd: tuple[exe: string; pre: seq[string]]; args: seq[string];
              env: StringTableRef; timeoutMs: int;
              workingDir = ""): tuple[output: string; code: int] =
  ## Runs a short claude command to the end, its stdin closed at once (`-p`
  ## would wait for it); code -1 when it had to be killed.
  let p = startChild(cmd.exe, workingDir = workingDir, args = cmd.pre & args,
                       env = env, options = {poStdErrToStdOut})
  defer: p.close()
  try: p.inputStream.close() except CatchableError: discard
  let deadline = epochTime() + timeoutMs / 1000
  while true:
    let (chunk, eof) = readAvailable(p, 20)
    result.output.add chunk
    if eof: break
    if chunk.len == 0 and not p.running:
      while true:  # drain what it wrote before exiting
        let (rest, restEof) = readAvailable(p, 0)
        result.output.add rest
        if restEof or rest.len == 0: break
      break
    if epochTime() > deadline:
      p.kill()
      discard p.waitForExit(2_000)
      return (result.output, -1)
  result.code = p.waitForExit(2_000)

proc claudeStatus*(claudePath = ""; keepHostEnv = false;
                   timeoutMs = 10_000): ClaudeStatus {.gcsafe.} =
  ## Whether claude can be used, without spending tokens: `claude --version`,
  ## then `claude auth status` (JSON; exit 1 when signed out). About 0.3 s
  ## on Windows. An unreadable auth answer (an older CLI without the command)
  ## leaves `authKnown` false, so the page doesn't claim a missing sign-in.
  ## The account's email in that answer is never kept.
  let opts = SessionOptions(claudePath: claudePath)
  var cmd: tuple[exe: string; pre: seq[string]]
  try:
    cmd = claudeCommand(opts)
  except ClaudeSessionError as e:
    return ClaudeStatus(error: e.msg)
  proc gist(output: string): string =
    ## The output's first line, short enough for a banner.
    let lines = output.strip.splitLines
    result = if lines.len > 0: lines[0] else: ""
    if result.len > 200: result = result[0 ..< 200] & "…"
  let env = childEnv(keepHostEnv)
  try:
    let (output, code) = runQuick(cmd, @["--version"], env, timeoutMs)
    if code != 0:
      return ClaudeStatus(error: "`claude --version` failed (" &
        (if code == -1: "no answer" else: "exit " & $code) & "): " & gist(output))
    result.installed = true
    let words = output.splitWhitespace
    if words.len > 0: result.version = words[0]
  except CatchableError as e:
    return ClaudeStatus(error: "could not run claude: " & e.msg)
  try:
    let (output, _) = runQuick(cmd, @["auth", "status", "--json"], env, timeoutMs)
    let a = output.find('{')
    let b = output.rfind('}')
    if a < 0 or b < a:
      result.error = "`claude auth status` gave no answer: " & gist(output)
      return
    let n = parseJson(output[a .. b])
    if n{"loggedIn"}.isNil or n{"loggedIn"}.kind != JBool:
      result.error = "`claude auth status` has no loggedIn field"
      return
    result.authKnown = true
    result.loggedIn = n["loggedIn"].getBool
    result.authMethod = n{"authMethod"}.getStr
  except CatchableError as e:
    result.error = "`claude auth status`: " & e.msg

proc claudeOptions*(cwd: string; claudePath = ""; keepHostEnv = false;
                    timeoutMs = 20_000): JsonNode {.gcsafe.} =
  ## What the model, effort and mode pickers offer, without spending tokens:
  ## a short-lived `claude -p` asked `initialize`, `list_models` and
  ## `get_settings` (about 1.5 s on Windows), started in `cwd` so the
  ## workspace's own settings count. Returns
  ## `{models, model, effort, mode, effortLevel, modelEfforts, defaultMode}`:
  ## each model's `value` (an alias or a full name, "default" for claude's
  ## default), `resolvedModel`, `displayName`, `description` and
  ## `supportedEffortLevels` (empty: no effort setting); the default model
  ## and its effort as claude resolves them; the current permission mode;
  ## the effort settings (`effortLevel`, per resolved model) and
  ## `permissions.defaultMode`, "" where unset; `commands`, the slash
  ## commands and skills `initialize` lists for a headless session (`name`,
  ## `description`, `argumentHint`, `aliases`; internal `__` names left
  ## out), for the chat's `/` list and the commands the page handles itself. The account's details in `initialize` are never kept.
  ## Raises when claude doesn't answer.
  let cmd = claudeCommand(SessionOptions(claudePath: claudePath))
  let p = startChild(cmd.exe, workingDir = cwd, env = childEnv(keepHostEnv),
    args = cmd.pre & @["-p", "--input-format", "stream-json", "--output-format",
                        "stream-json", "--verbose"])
  defer:
    if p.running: p.kill()
    discard p.waitForExit(2_000)
    p.close()
  for (id, subtype) in [("i", "initialize"), ("m", "list_models"), ("s", "get_settings")]:
    p.inputStream.writeLine $(%*{"type": "control_request", "request_id": id,
                                 "request": {"subtype": subtype}})
  p.inputStream.flush()
  var answers = initTable[string, JsonNode]()
  var buf = ""
  let deadline = epochTime() + timeoutMs / 1000
  while answers.len < 3 and epochTime() < deadline:
    let (chunk, eof) = readAvailable(p, 20)
    buf.add chunk
    var nl = buf.find('\n')
    while nl >= 0:
      let line = buf[0 ..< nl].strip
      buf = buf[nl + 1 .. ^1]
      nl = buf.find('\n')
      if not line.startsWith("{"): continue
      try:
        let ev = parseJson(line)
        let r = ev{"response"}
        if ev{"type"}.getStr == "control_response" and r != nil and r.kind == JObject:
          let id = r{"request_id"}.getStr
          if r{"subtype"}.getStr != "success":
            raise newException(ClaudeSessionError, "claude: " & r{"error"}.getStr("no answer"))
          answers[id] = r{"response"}
      except JsonParsingError: discard
    if eof: break
  try: p.inputStream.close() except CatchableError: discard
  if answers.len < 3:
    raise newException(ClaudeSessionError, "Claude Code didn't list its models")
  proc str(n: JsonNode; path: varargs[string]): string =
    var n = n
    for k in path:
      if n == nil or n.kind != JObject: return ""
      n = n{k}
    if n != nil and n.kind == JString: n.getStr else: ""
  var models = newJArray()
  for m in answers["m"]{"models"}.getElems:
    if m.kind != JObject or m{"value"}.getStr.len == 0: continue
    var levels = newJArray()
    if m{"supportsEffort"}.getBool:
      for l in m{"supportedEffortLevels"}.getElems:
        if l.kind == JString: levels.add l
    models.add %*{"value": m{"value"}.getStr, "resolvedModel": m{"resolvedModel"}.getStr,
                  "displayName": m{"displayName"}.getStr, "description": m{"description"}.getStr,
                  "supportedEffortLevels": levels}
  var commands = newJArray()
  for c in answers["i"]{"commands"}.getElems:
    if c.kind != JObject: continue
    let name = c{"name"}.getStr
    if name.len == 0 or name.startsWith("__"): continue   # `__remote-workflow`: internal
    var aliases = newJArray()
    for a in c{"aliases"}.getElems:
      if a.kind == JString and a.getStr.len > 0: aliases.add a
    commands.add %*{"name": name, "description": c{"description"}.getStr,
                    "argumentHint": c{"argumentHint"}.getStr, "aliases": aliases}
  let s = answers["s"]
  var efforts = newJObject()
  let ms = s{"effective", "modelSettings"}
  if ms != nil and ms.kind == JObject:
    for model, v in ms.pairs:
      let e = str(v, "effortLevel")
      if e.len > 0: efforts[model] = %e
  result = %*{"models": models,
              "model": str(s, "applied", "model"), "effort": str(s, "applied", "effort"),
              "mode": str(answers["i"], "current_permission_mode"),
              "effortLevel": str(s, "effective", "effortLevel"), "modelEfforts": efforts,
              "defaultMode": str(s, "effective", "permissions", "defaultMode"),
              "commands": commands}

# --- owner thread ----------------------------------------------------------------

proc runSession(s: ptr Session) {.thread.} =
  let id = s.id
  let sink = s.sink
  let ctx = s.ctx

  proc emit(lines: seq[string]) =
    if lines.len > 0:
      try: sink(ctx, id, lines)
      except CatchableError: discard  # a failing sink must not kill the session

  var p: Process
  try:
    let (exe, pre) = claudeCommand(s.opts)
    let cwd = if s.opts.cwd.len > 0: s.opts.cwd else: getCurrentDir()
    p = startChild(exe, workingDir = cwd, args = pre & claudeArgs(id, s.opts),
                     env = sessionEnv(s.opts), options = {poStdErrToStdOut})
  except CatchableError as e:
    emit @[nimiumEvent("error", {"message": %e.msg}),
           nimiumEvent("exited", {"code": %(-1)})]
    s.done.store(true)
    return

  emit @[nimiumEvent("started", {"pid": %p.processID})]
  let input = p.inputStream
  var stdinOpen = true
  var killAt = 0.0             # epochTime after which a closing session is killed
  var partial = ""             # bytes after the last newline
  var pendingInputs = initTable[string, JsonNode]()  # can_use_tool id -> input
  var batch: seq[string]
  var lastFlush = epochTime()
  var hookRefused = false      # a read-only session's hook was refused: kill it
  # The read-only hook (see "Read-only sessions") and thinking summaries
  # (see "Thinking"), before any message.
  try:
    if s.opts.readOnly: input.write(ReadOnlyInitLine & "\n")
    input.write(ThinkingDisplayLine & "\n")
    input.flush()
  except CatchableError as e:
    batch.add nimiumEvent("error", {"message": %("stdin: " & e.msg)})

  proc writeLine(line: string) =
    if not stdinOpen: return
    try:
      input.write(line)
      input.write('\n')
      input.flush()
    except CatchableError as e:
      batch.add nimiumEvent("error", {"message": %("stdin: " & e.msg)})

  proc answer(requestId: string; allow: bool; message: string) =
    let original = pendingInputs.getOrDefault(requestId, newJObject())
    pendingInputs.del requestId
    withLock s.stateLock:
      for i in countdown(s.waiting.high, 0):
        if s.waiting[i].requestId == requestId: s.waiting.delete i
    let decision =
      if allow: %*{"behavior": "allow", "updatedInput": original}
      else: %*{"behavior": "deny",
                "message": if message.len > 0: message else: "The user declined this."}
    writeLine controlResponseLine(requestId, decision)

  proc takeLine(line: string) =
    let line = line.strip(leading = false, chars = {'\r'})
    if line.len == 0: return
    if line[0] != '{':
      batch.add nimiumEvent("stderr", {"text": %line})
      return
    if "\"subtype\":\"init\"" in line and "\"type\":\"system\"" in line:
      # A turn Claude Code started by itself (see "Turns"): counted as open.
      try:
        let ev = parseJson(line)
        if ev{"type"}.getStr == "system" and ev{"subtype"}.getStr == "init":
          withLock s.stateLock:
            if s.openTurns == 0: s.openTurns = 1
      except CatchableError: discard
    if "\"background_tasks_changed\"" in line:
      try:
        let ev = parseJson(line)
        if ev{"type"}.getStr == "system" and ev{"subtype"}.getStr == "background_tasks_changed":
          let tasks = backgroundTasks(ev)
          withLock s.stateLock: s.background = tasks
      except CatchableError: discard
    if "\"control_cancel_request\"" in line:
      # Claude Code gave up a request (see "Approvals"): no longer waiting.
      try:
        let ev = parseJson(line)
        if ev{"type"}.getStr == "control_cancel_request":
          let rid = ev{"request_id"}.getStr
          pendingInputs.del rid
          withLock s.stateLock:
            for i in countdown(s.waiting.high, 0):
              if s.waiting[i].requestId == rid: s.waiting.delete i
      except CatchableError: discard
    if "\"can_use_tool\"" in line:   # cheap filter before parsing
      try:
        let ev = parseJson(line)
        if ev{"type"}.getStr == "control_request" and
            ev{"request", "subtype"}.getStr == "can_use_tool":
          let rid = ev["request_id"].getStr
          pendingInputs[rid] = ev{"request", "input"}
          withLock s.stateLock: s.waiting.add (rid, line)
      except CatchableError: discard
    elif s.opts.readOnly and "\"hook_callback\"" in line:
      # Answered here, never passed on (see "Read-only sessions").
      try:
        let ev = parseJson(line)
        let r = ev{"request"}
        if ev{"type"}.getStr == "control_request" and r != nil and
            r{"subtype"}.getStr == "hook_callback":
          writeLine controlResponseLine(ev{"request_id"}.getStr, readOnlyDecision(r))
          return
      except CatchableError: discard
    elif s.opts.readOnly and "\"nimium-hooks\"" in line:
      # A Claude Code that refuses the hook would run every tool: killed.
      try:
        let r = parseJson(line){"response"}
        if r != nil and r{"request_id"}.getStr == "nimium-hooks" and
            r{"subtype"}.getStr != "success":
          hookRefused = true
          batch.add nimiumEvent("error", {"message": %("Claude Code refused to make " &
            "this session read-only (" & r{"error"}.getStr("no reason given") & "), so it was stopped.")})
      except CatchableError: discard
    elif "\"type\":\"result\"" in line:  # key order varies: confirm by parsing
      try:
        if parseJson(line){"type"}.getStr == "result":
          withLock s.stateLock: s.openTurns = max(0, s.openTurns - 1)
      except CatchableError: discard
    batch.add line

  proc takeChunk(chunk: string) =
    partial.add chunk
    var start = 0
    while true:
      let nl = partial.find('\n', start)
      if nl < 0: break
      takeLine partial[start ..< nl]
      start = nl + 1
      if batch.len >= MaxBatchLines:
        emit batch
        batch.setLen 0
    partial = partial[start .. ^1]

  while true:
    # 1. commands from other threads
    while true:
      let (ok, cmd) = s.commands.tryRecv()
      if not ok: break
      case cmd.kind
      of ckLine:
        writeLine cmd.line
        if cmd.turn and stdinOpen:
          withLock s.stateLock: inc s.openTurns
      of ckPermission:
        answer(cmd.requestId, cmd.allow, cmd.message)
      of ckStop:
        writeLine $(%*{"type": "control_request", "request_id": "nimium-int-" & $epochTime(),
                       "request": {"subtype": "interrupt"}})
        var left: seq[string]
        withLock s.stateLock: left = leftByInterrupt(s.background)
        for taskId in left:
          writeLine stopTaskLine("nimium-stop-" & taskId, taskId)
      of ckClose:
        if stdinOpen:
          for rid in toSeq(pendingInputs.keys):
            answer(rid, false, "The session was closed.")
          writeLine $(%*{"type": "control_request", "request_id": "nimium-close",
                         "request": {"subtype": "interrupt"}})
          try: input.close() except CatchableError: discard
          stdinOpen = false
          killAt = epochTime() + CloseGraceMs / 1000
    # 2. output (waits up to PollMs when idle)
    let (chunk, eof) = readAvailable(p, PollMs)
    if chunk.len > 0:
      takeChunk chunk
    elif eof or not p.running:
      while true:  # drain what the process wrote before exiting
        let (rest, restEof) = readAvailable(p, 0)
        if rest.len > 0: takeChunk rest
        if restEof or rest.len == 0: break
      if partial.len > 0: takeLine partial
      break
    # 3. flush when output pauses, or every MaxBatchMs during a long burst
    let now = epochTime()
    if batch.len > 0 and (chunk.len == 0 or now - lastFlush >= MaxBatchMs / 1000):
      emit batch
      batch.setLen 0
      lastFlush = now
    if not stdinOpen and now > killAt and p.running:
      batch.add nimiumEvent("error", {"message": %"claude did not exit; killed"})
      p.kill()
    if hookRefused and p.running:
      p.kill()

  var code = -1
  try: code = p.waitForExit(2_000)
  except CatchableError: discard
  if p.running:
    p.kill()
  try: p.close() except CatchableError: discard
  batch.add nimiumEvent("exited", {"code": %code})
  emit batch
  s.done.store(true)

# --- registry --------------------------------------------------------------------

proc reap(s: ptr Session) =
  ## Joins a finished owner thread and frees the session.
  joinThread(s.thread)
  s.commands.close()
  deinitLock(s.stateLock)
  reset(s[])
  deallocShared(s)

proc post(id: string; cmd: sink Command) {.gcsafe.} =
  withLock registryLock:
    {.cast(gcsafe).}:
      let s = registry.getOrDefault(id)
      if s.isNil:
        raise newException(ClaudeSessionError, "no Claude session " & id)
      if s.done.load:
        raise newException(ClaudeSessionError, "Claude session " & id & " has ended")
      s.commands.send(cmd)

proc startSession*(id: string; opts: SessionOptions; sink: EventSink;
                   ctx = 0) {.gcsafe.} =
  ## Starts a claude process for session `id` (a UUID; see `newSessionId`).
  ## Events go to `sink`. An ended session with the same id is cleaned up
  ## first, so restarting a crashed tab is `startSession(id, resume = true)`.
  ## Raises `ClaudeSessionError` when `id` is already running or claude
  ## can't be found. Failing to start a found claude is reported through the
  ## sink, not raised.
  doAssert not sink.isNil
  discard claudeCommand(opts)
  withLock registryLock:
    {.cast(gcsafe).}:
      let old = registry.getOrDefault(id)
      if not old.isNil:
        if not old.done.load:
          raise newException(ClaudeSessionError, "Claude session " & id & " is already running")
        registry.del id
        reap(old)
      let s = createShared(Session)
      s.id = id
      s.opts = opts
      s.sink = sink
      s.ctx = ctx
      s.commands.open()
      initLock(s.stateLock)
      createThread(s.thread, runSession, s)
      registry[id] = s

proc sendUserMessage*(id, text: string) {.gcsafe.} =
  ## Queues a user turn. Claude runs queued turns one after another.
  post(id, Command(kind: ckLine, line: userMessageLine(text), turn: true))

proc interrupt*(id: string) {.gcsafe.} =
  ## Stop: ends the running turn and everything running in the background
  ## (see "Background work"); the session stays usable.
  post(id, Command(kind: ckStop))

proc stopTask*(id, requestId, taskId: string) {.gcsafe.} =
  ## Stops one task of the session, a subagent or a background command (see
  ## "Background work"); the answer arrives as a `control_response` event
  ## with `requestId`, the task's end as its `task_notification`.
  if taskId.len == 0:
    raise newException(ValueError, "no task id")
  post(id, Command(kind: ckLine, line: stopTaskLine(requestId, taskId)))

const InfoRequests* = ["get_context_usage", "get_usage"]
  ## Control requests `requestInfo` sends: they only read (see the header).

proc requestInfo*(id, requestId, subtype: string) {.gcsafe.} =
  ## Asks the session's claude for `subtype` (one of `InfoRequests`); the
  ## answer arrives as a `control_response` event with `requestId`.
  if subtype notin InfoRequests:
    raise newException(ValueError, "not an info request: " & subtype)
  post(id, Command(kind: ckLine, line: $(%*{"type": "control_request",
    "request_id": requestId, "request": {"subtype": subtype}})))

proc settingRequest*(kind, value: string): JsonNode =
  ## The control request that changes a running session's `kind`:
  ## `model` (`set_model`; "" = claude's default), `effort`
  ## (`apply_flag_settings` with `effortLevel`) or `mode`
  ## (`set_permission_mode`). See "Settings" in the header.
  case kind
  of "model":
    result = %*{"subtype": "set_model"}
    if value.len > 0: result["model"] = %value
  of "effort":
    result = %*{"subtype": "apply_flag_settings",
                "settings": {"effortLevel": (if value.len > 0: %value else: newJNull())}}
  of "mode":
    if value.len == 0: raise newException(ValueError, "no permission mode")
    result = %*{"subtype": "set_permission_mode", "mode": value}
  else:
    raise newException(ValueError, "not a setting: " & kind)

proc changeSetting*(id, requestId, kind, value: string) {.gcsafe.} =
  ## Changes the model, effort or permission mode of a running session for
  ## its next turn. The answer arrives as a `control_response` event with
  ## `requestId` (an error, e.g. bypass without `allowBypass`, comes there).
  let request = settingRequest(kind, value)
  post(id, Command(kind: ckLine, line: $(%*{"type": "control_request",
    "request_id": requestId, "request": request})))

proc renameSession*(id, title: string) {.gcsafe.} =
  ## Renames a running session (see "Names" in the header). Its answer, a
  ## `control_response`, and `session_title_changed` arrive as events.
  post(id, Command(kind: ckLine, line: $(%*{"type": "control_request",
    "request_id": "nimium-name-" & $epochTime(),
    "request": {"subtype": "rename_session", "title": title, "source": "host",
                "session_id": id}})))

proc renameStored*(cwd, id, title: string; claudePath = ""; keepHostEnv = false;
                   timeoutMs = 20_000) {.gcsafe.} =
  ## Renames a session that has a transcript in `cwd`'s project folder and
  ## no process (see "Names" in the header): `claude --resume <id> --name
  ## <title>` with no message adds the title records and exits (about 1.2 s
  ## on Windows). Raises when claude doesn't confirm the new title.
  let cmd = claudeCommand(SessionOptions(claudePath: claudePath))
  let (output, code) = runQuick(cmd, @["-p", "--input-format", "stream-json",
    "--output-format", "stream-json", "--verbose", "--resume", id, "--name", title],
    childEnv(keepHostEnv), timeoutMs, cwd)
  if code != 0 or "\"session_title_changed\"" notin output:
    var why = ""
    for line in output.splitLines:
      if line.strip.len > 0 and not line.startsWith("{"):
        why = line.strip
        break
    if why.len > 200: why = why[0 ..< 200] & "…"
    raise newException(ClaudeSessionError, "Claude Code didn't rename the chat (" &
      (if code == -1: "no answer" else: "exit " & $code) &
      (if why.len > 0: ": " & why else: "") & ")")

proc respondPermission*(id, requestId: string; allow: bool; message = "") {.gcsafe.} =
  ## Answers a `can_use_tool` request. Allow runs the tool with its original
  ## input; deny sends `message` to Claude as the tool's error.
  post(id, Command(kind: ckPermission, requestId: requestId, allow: allow,
                   message: message))

proc isRunning*(id: string): bool {.gcsafe.} =
  withLock registryLock:
    {.cast(gcsafe).}:
      let s = registry.getOrDefault(id)
      result = not s.isNil and not s.done.load

proc sessionState*(id: string): SessionState {.gcsafe.} =
  ## What a reloaded page needs to restore a running session's tab. All
  ## fields are empty for an unknown or ended session.
  withLock registryLock:
    {.cast(gcsafe).}:
      let s = registry.getOrDefault(id)
      if s.isNil or s.done.load: return
      result.running = true
      withLock s.stateLock:
        result.openTurns = s.openTurns
        for w in s.waiting: result.pending.add w.line
        result.background = s.background

proc sessionIds*(): seq[string] {.gcsafe.} =
  ## Every running session.
  withLock registryLock:
    {.cast(gcsafe).}:
      for id, s in registry:
        if not s.done.load: result.add id

proc stopSession*(id: string) {.gcsafe.} =
  ## Interrupts, closes stdin and waits for the process to exit (killing it
  ## after `CloseGraceMs`). The `exited` event is the last one sent. Does
  ## nothing for an unknown id.
  var s: ptr Session
  withLock registryLock:
    {.cast(gcsafe).}:
      s = registry.getOrDefault(id)
      if s.isNil: return
      registry.del id
      if not s.done.load:
        s.commands.send(Command(kind: ckClose))
  {.cast(gcsafe).}:
    reap(s)

proc stopAll*() {.gcsafe.} =
  ## Stops every session, all at once. Call before the app exits.
  var all: seq[ptr Session]
  withLock registryLock:
    {.cast(gcsafe).}:
      for _, s in registry: all.add s
      registry.clear()
      for s in all:
        if not s.done.load:
          s.commands.send(Command(kind: ckClose))
  {.cast(gcsafe).}:
    for s in all: reap(s)
