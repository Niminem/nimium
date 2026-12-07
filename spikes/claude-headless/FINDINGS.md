# Spike: driving Claude Code headlessly (for Nimium's chat sidebar)

Run on 2026-11-25 against Claude Code **2.1.330** on Windows 11, using `--model haiku`
to keep it cheap. Driver: [`driver.py`](driver.py). Raw event logs go in `logs/`
(git-ignored, since they hold machine-specific paths).

```
python driver.py <basic|deny|approve|denyband|interrupt> <workdir> <logdir>
python driver.py resume <workdir> <logdir> <session-id>
python summarize.py logs/<scenario>.jsonl
```

## Process

One long-lived process per chat tab:

```
claude -p --input-format stream-json --output-format stream-json --verbose \
       --include-partial-messages --permission-prompt-tool stdio \
       --session-id <uuid>          # or --resume <uuid> to reopen a tab
```

- **Several turns in one process work.** Write one JSON line per user message.
  The process exits 0 once stdin is closed and the last turn has finished.
- **`--session-id <uuid>` is respected.** Every event carries that `session_id`,
  so Nimium picks the tab's ID itself.
- **`--resume <uuid>` in a new process restores the conversation.** It has to run
  from the same cwd. Transcripts are stored at
  `~/.claude/projects/<cwd with non-alphanumerics → '-'>/<uuid>.jsonl`.
- **Forking (checked 2026-12-02 on 2.1.330, `-p` with Haiku).**
  `--resume <old> --fork-session --session-id <new>` copies the conversation
  into a new transcript `<new>.jsonl` under the id we chose (`--session-id`
  with `--resume` is refused without `--fork-session`); the old transcript is
  untouched. Hidden `--resume-session-at <uuid>` keeps only the chain up to
  and including that entry (any chain entry, typically a turn's last
  assistant entry), so with `--fork-session` it branches from an earlier
  point. The copied records keep their `uuid` / `parentUuid` but get the new
  `sessionId`. Same with stream-json input (`tclaude` forks), where the
  fork's transcript is written only with its first message: a process
  started and closed without one leaves nothing. `--name <title>` writes
  `custom-title` and `agent-name` records into it (the history list's
  title). Files on disk are not touched; hidden
  `--rewind-files <user message uuid>` (with `--resume`, no prompt, exits)
  restores Claude's edited files to that message from `file-history`.
  `--resume-drops-turn <prompt uuid>` (with `--resume-session-at`) is a guard
  that refuses a truncating resume that would drop more than that turn.
- **`--permission-prompt-tool stdio`** sends approval requests in-band over
  stdin/stdout. No MCP server and no `initialize` handshake were needed.
- **Strip the host's environment.** When Nimium runs inside another Claude host,
  remove the `CLAUDE*`/`ANTHROPIC*` variables that host injects. The child then
  uses the user's own `claude auth login`.

## stdin → claude

| Purpose | Line |
|---|---|
| User message | `{"type":"user","parent_tool_use_id":null,"message":{"role":"user","content":"..."}}` |
| Approve a tool | `{"type":"control_response","response":{"subtype":"success","request_id":"<id>","response":{"behavior":"allow","updatedInput":{...original input...}}}}` |
| Reject a tool | `{"type":"control_response","response":{"subtype":"success","request_id":"<id>","response":{"behavior":"deny","message":"<shown to Claude as the tool error>"}}}` |
| Interrupt the turn | `{"type":"control_request","request_id":"<your id>","request":{"subtype":"interrupt"}}` |

The interrupt is answered with
`{"type":"control_response","response":{"subtype":"success","request_id":"<your id>","response":{"still_queued":[]}}}`.
**No SIGINT is needed, so Windows signal handling doesn't matter.**

## claude → stdout (one JSON object per line)

The order of one turn:

1. `system`/`init`: sent **at the start of every turn**, not only once.
   Contains `model`, `permissionMode`, `tools`, `cwd`, `apiKeySource`,
   `claude_code_version`, `slash_commands`, `skills`, `agents`, `mcp_servers`.
2. `system`/`status` with `"status":"requesting"`: the API call has started.
3. `stream_event`: raw API stream events (`message_start`,
   `content_block_start`, `content_block_delta` with `text_delta` /
   `thinking_delta` / `signature_delta`, `content_block_stop`, `message_delta`,
   `message_stop`). Render the text from the `text_delta`s.
4. `assistant`: one event **per finished content block**: `text`, `thinking`
   (text empty, only a signature, unless thinking text is on: below) or
   `tool_use` (`id`, `name`, `input`).

   **Thinking text** (checked 2026-12-03 on 2.1.330, `-p` with Haiku and
   `--thinking enabled`). By default the session's thinking display is
   `updates`: `stream_event`s carry `"thinking_display":"updates"`, the
   `thinking_delta`s are empty and the finished block has no text (every
   Nimium transcript so far). The hidden flag
   **`--thinking-display summarized`** turns it on: `thinking_delta`s
   carry the API's thinking summary a few words at a time (the events say
   `"thinking_display":"summarized"`), `system`/`thinking_tokens` events
   come between them, then one `signature_delta`, and the `assistant`
   event's `thinking` block has the whole summary. The summary is much
   shorter than the thinking (about 43 of 239 estimated tokens); output
   tokens were about the same with and without it. `omitted` is the other
   accepted value (`highlights` exists but is refused in `-p`). The
   `set_max_thinking_tokens` control request also takes
   `thinking_display` (`"summarized"`, `"omitted"`, or null to clear);
   `max_thinking_tokens` may be left out, which leaves the budget as it
   is. Written to stdin before the first user message, with no flag, it
   is answered `success` and applies to that first turn (checked
   2026-12-03, 2.1.330, Haiku). It is not applied when the
   `showThinkingSummaries` setting or the flag set the display. **Nimium
   uses the control request, not the flag** (claude.nim "Thinking"):
   claude refuses to start with an option it doesn't know (`error:
   unknown option '--…'`), while an unknown control request only gets an
   error answer.
5. Tool approval (when needed): `control_request` with `subtype: "can_use_tool"`:
   ```json
   {"type":"control_request","request_id":"<uuid>","request":{
     "subtype":"can_use_tool","tool_name":"Write","display_name":"Write",
     "input":{"file_path":"...","content":"hi"},"description":"hello.txt",
     "permission_suggestions":[{"type":"setMode","mode":"acceptEdits","destination":"session"}],
     "tool_use_id":"toolu_..."}}
   ```
   The turn waits until Nimium answers with a `control_response` (above).
6. `user`: carries the `tool_result` (`tool_use_id`, `content`, `is_error`).
   The event also has a top-level `tool_use_result`: the tool's own result
   object (a string `"Error: ..."` when the tool failed). For an Edit
   (seen 2026-12-01 on 2.1.330, Haiku):
   ```json
   {"filePath":"C:\\...\\a.txt","oldString":"seven\neight","newString":"SEVEN\nEIGHT",
    "originalFile":"<the whole file before the edit>","replaceAll":false,"userModified":false,
    "structuredPatch":[{"oldStart":4,"oldLines":7,"newStart":4,"newLines":7,
      "lines":[" four"," five"," six","-seven","-eight","+SEVEN","+EIGHT"," nine"," ten"]}]}
   ```
   `structuredPatch` is a unified diff of the file after the edit, with 3
   lines of context: the first changed line is `newStart` plus the context
   lines before the first `+`/`-` (here line 7). Write has the same fields
   (checked 2026-12-03 on 2.1.330, Haiku): `{"type": "update", "filePath",
   "content", "structuredPatch", "originalFile": "<the whole file before
   the write>", "userModified": false}` over an existing file, and `type:
   "create"` with `structuredPatch: []` and `originalFile: null` for a new
   one, so both tools tell what a file was before Claude changed it, with
   no hook needed (Nimium's review of Claude's edits takes its baselines
   from it, review.nim). `originalFile` is the file as Claude Code read it,
   not its bytes (checked 2026-12-03, 2.1.330, Haiku, on Windows): CRLF
   comes as `\n`, and a UTF-8 BOM stays as a leading `﻿`. Edit keeps
   the file's CRLF and BOM on disk; Write writes its `content` as it is,
   with `\n` line ends, so a Write over a CRLF file leaves it LF (the BOM
   stays only if `content` starts with `﻿`). Read returns `{type:
   "text", file: {...}}`. MultiEdit is gone from 2.1.330's tool list
   (`--tools MultiEdit` leaves only the others); older transcripts still
   have it. Transcripts store the same object as `toolUseResult`.
   `originalFile` makes these lines as big as the file. Nimium's tool cards
   open at the edit from it (app.js `editPlace`; history.nim passes a
   trimmed copy).
7. Further `system` events: `thinking_tokens` (an estimated running count, which
   is good for a "thinking…" indicator), `permission_denied` (when no prompt tool
   is set), and `rate_limit_event` (subscription utilisation and reset time).
8. `result`: ends the turn. It has `subtype`, `is_error`, `terminal_reason`,
   `stop_reason`, `result` (final text), `permission_denials`, `usage` and
   `total_cost_usd`. **`total_cost_usd` adds up over the whole conversation**,
   not per turn: a new process with `--resume` starts from the earlier
   processes' total (seen 2026-11-30 on 2.1.330 through `get_usage`, below).
   `modelUsage` has, per model, the tokens, `costUSD`, `contextWindow`
   (1,000,000 for Haiku) and `maxOutputTokens`; `duration_ms`, `num_turns`.

## Info requests (2.1.330, 2026-11-30)

Two more control requests only read, and answer without a message being sent
or any tokens spent (a fresh process answers them too, before its first
turn). Sent like the interrupt: `{"type":"control_request","request_id":
"<id>","request":{"subtype":"get_context_usage"}}`; the answer is a
`control_response` with that `request_id`, `subtype:"success"` and a
`response` object. Nimium uses them for the context meter's details.

- **`get_context_usage`** is the data behind `/context`: `totalTokens`,
  `maxTokens`, `percentage`, `autoCompactThreshold` (967,000 of Haiku's
  1M: the window minus a 33k buffer), `isAutoCompactEnabled`, `model`;
  `categories` (`id`, `name`, `tokens`, `kind`: `used`, `deferred`,
  `buffer`, `free`; ids seen: `system_prompt`, `system_tools`,
  `system_tools_deferred`, `mcp_instructions`, `mcp_tools_deferred`,
  `skills`, `messages`, `autocompact_buffer`, `free_space`);
  `memoryFiles`, `mcpTools` (`name`, `serverName`, `tokens`, `isLoaded`),
  `agents`, `skills.skillFrontmatter` (`name`, `source`, `tokens`),
  `mcpInstructions` (`serverName`, `tokens`), `slashCommands`;
  `messageBreakdown` (tool calls, tool results, user and assistant tokens,
  `toolCallsByType` with `name`, `callTokens`, `resultTokens`, and
  attachments by type, which don't add up to the `messages` category);
  `apiUsage` (the last call's usage, null before one); `gridRows` (the
  terminal's square grid). `totalTokens` matched the last call's input +
  cache creation + cache read exactly.
- **What a headless session doesn't get:** the response schema has
  `systemTools` and `systemPromptSections` (per-tool and per-section
  counts), but the CLI sets both to undefined on this path, and empties
  `memoryFiles` for an SDK-style session (a CLAUDE.md in the cwd was never
  listed). Sending `/context` as a user message gives the same data as a
  Markdown report in a `<synthetic>` assistant message, `total_cost_usd: 0`,
  no system tools or memory files either. The `init` event's `tools` lists
  the tool names (no counts), deferred ones included and not marked as
  such. Categories carry `isDeferred: true` next to `kind: "deferred"`.
- **Before a process's first turn** (a `--resume` started only to ask,
  2026-11-30): no `init` is sent until the first user message, and
  `get_context_usage` had no `mcp_instructions` or `mcp_tools_deferred`
  categories, which the same chat had while its earlier process was
  running (a claude.ai connector); the MCP servers apparently connect with
  the first turn.
- **`get_usage`** is the data behind `/usage`: `session` (`total_cost_usd`,
  `total_api_duration_ms`, `total_lines_added` / `_removed`,
  `model_usage`), `subscription_type` (`max`), `rate_limits_available`,
  and `rate_limits` with many code-named fields, of which `limits` is the
  readable list: `kind` (`weekly_all`, `weekly_scoped`), `group`
  (`weekly`), `percent`, `severity` (`normal`), `resets_at` (ISO),
  `scope.model.display_name`, `is_active`. Also `behaviors` (the
  `/usage` tips, e.g. a CLAUDE.md flagged as tokens on every request).
- The CLI knows many more control subtypes (`get_status`, `get_settings`,
  `mcp_status`, ...), not tried.

The context meter itself needs none of this: `message_start` (stream) and
each `assistant` event carry the call's `usage`, and transcript `assistant`
records keep it too.

The prompt cache's lifetime is in each call's `usage.cache_creation`:
`{"ephemeral_1h_input_tokens": N, "ephemeral_5m_input_tokens": 0}`.
Claude Code writes 1 h caches; in this machine's transcripts 5 min writes
were almost all subagents', plus two desktop-app chats on 2026-11-25
(likely usage overage). Nothing reports when a cache expires. One API call
is several transcript records (one per content block), each with the same
`message.id` and `usage` and its own `timestamp` (verified 2026-12-02 on
2.1.330, Windows 11).

Outcomes that were observed:

| Case | What came back |
|---|---|
| Normal turn | `result` `subtype:"success"`, `terminal_reason:"completed"` |
| Interrupted | `user` text `"[Request interrupted by user]"`, then `result` `subtype:"error_during_execution"`, `is_error:true`, `terminal_reason:"aborted_streaming"`. **The session stays usable**: the next message worked normally. |
| Tool denied (no prompt tool) | `system`/`permission_denied`, an error `tool_result`, and the denial listed in `result.permission_denials` |
| Tool denied in-band | the `message` you sent comes back as the error `tool_result`, and is also listed in `permission_denials` |
| Sign-in expired | `assistant` with `"error":"authentication_failed"` and `is_api_error_message:true`, then `result` with `is_error:true`, `terminal_reason:"api_error"`. Process exit code 1. |
| Never signed in (2.1.325) | The same, with no tokens spent: `init` has `apiKeySource:"none"`, the `assistant` has `model:"<synthetic>"` and the text "Not logged in · Please run /login", the `result` has `subtype:"success"` but `is_error:true`. The process stays up until stdin closes. A transcript is written, and `--resume` of it is accepted later. |
| `--resume` of a missing transcript (2.1.339, macOS, 2026-12-07) | Before any API call, signed in or not: stderr "No conversation found with session ID: <id>", then one `result` `subtype:"error_during_execution"`, `is_error:true`, `num_turns:0`, no `result` text, `errors:["No conversation found with session ID: <id>"]`, **`startup_failure_reason:"resume_target_not_found"`**. Process exit code 1. |

## Model, effort and permission mode (2.1.330, 2026-12-01)

Control requests like the info requests above, no tokens. Nimium uses them
for the chat's model and mode pickers.

- **`list_models`** answers `{models: [...]}`, the account's list: `value`
  (an alias, `default`, or a full name such as `claude-opus-4-8`),
  `resolvedModel`, `displayName`, `description`, `supportsEffort`,
  `supportedEffortLevels` (`low` … `max`; some older models have no
  `xhigh`, Haiku 4.5 no effort at all), `supportsFastMode`,
  `supportsAutoMode`, `supportsAdaptiveThinking`, `supportsThinkingOff`.
  14 entries on a Max-type plan: `default`, `opus`, `fable`, `sonnet`,
  `haiku`, then pinned versions. `initialize` returns the same list as
  `models`, with `current_permission_mode`, `fast_mode_state` and the
  account (email included: Nimium never keeps it).
- **`get_settings`**: `effective` (the merged settings: `effortLevel`,
  `modelSettings[<resolved model>].effortLevel`, `permissions.defaultMode`),
  `sources` and `applied` (`model` and `effort` as resolved for this
  session).
- **`set_model`** `{model}` (left out = the default) changes the model
  from the next turn; that turn's `init` shows it.
- **`apply_flag_settings`** `{settings: {effortLevel}}` changes the effort;
  `get_settings` shows it in `effective` at once.
- **`set_permission_mode`** `{mode}` answers `{mode}` and emits a `system`
  `status` event with `permissionMode`. Modes: `default` (the flag's
  `manual` is the same), `acceptEdits`, `plan`, `auto` (works headless),
  `dontAsk`, `bypassPermissions`. Bypass is refused ("the session was not
  launched with --dangerously-skip-permissions") unless the process started
  with `--allow-dangerously-skip-permissions` (allowed, not on).
- **Fast mode** is off in a headless session: `fast_mode_disabled_reason:
  "sdk_opt_in_required"`. Nimium doesn't offer it.
- **Titles**: headless (`sdk-cli`) transcripts get no `ai-title` record.
  A running session can be renamed (2.1.330, 2026-12-02):
  `{"type":"control_request","request_id":"<id>","request":{"subtype":
  "rename_session","title":"<title>","source":"host"}}`. It answers
  `control_response` `success` and sends `system` `session_title_changed`
  (`title`); the transcript gets `custom-title` and `agent-name` records
  (repeated as the session goes on; last wins), the same as `--name`. It
  worked even sent before the first message. `source` is `"remote"` (the
  default, a rename relayed from claude.ai) or `"host"` (the hosting app,
  counted as the user's own rename); optional `session_id` makes it fail
  if the process has moved to another session. A session with no process
  is renamed by `claude -p --input-format stream-json --output-format
  stream-json --verbose --resume <id> --name <title>` with stdin closed at
  once: no message, no tokens, about 1.2 s; it prints
  `session_title_changed`, appends the title records (plus `mode` and
  `cost-state` records) and exits 0. Nimium uses all three (claude.nim,
  "Names").

## Slash commands (2.1.330, Windows, 2026-12-02)

- **`initialize`** (a control request, no tokens, answered before the
  first message too) has `commands`: each `name`, `description`,
  `argumentHint` (`[issue description]`, `<optional custom summarization
  instructions>`, often "") and `builtin` (false for user and plugin
  skills). 75 in a scratch folder: built-ins (`compact`, `context`,
  `init`, `model`, `config`, `rename`, ...), bundled skills and the
  user's own, plugin skills as `plugin:name`, and one internal
  `__remote-workflow`. The list is already the headless one: interactive
  commands (`help`, `resume`, `status`, `login`, `theme`, `vim`,
  `permissions`, ...) aren't in it, nor `/btw` (the terminal's side
  question while a turn runs). The `init` event's `slash_commands`
  has names only, and only once a turn starts. Other `initialize` fields:
  `agents`, `output_style`, `available_output_styles`, `models`,
  `account`, `pid`, `claude_code_version`, `current_permission_mode`,
  `fast_mode_state`, `session_state`, `capabilities` and feature flags.
- **Sent as a user message**, a command must start the message. Local
  ones answer in the same turn with an `assistant` message whose model
  is `<synthetic>` and whose text is the output (Markdown for `/context`),
  then a `result` with `num_turns: 0` and no new cost. Bare (no
  arguments): `/config` prints its usage and keys, `/model` the current
  model and the choices, `/effort` its usage, `/output-style` the styles,
  `/usage` the plan's limits, `/mcp` a one-line summary, `/autocompact`
  the window, `/color` sets a random session color, `/rename` makes up a
  title and sends `session_title_changed`. `/agents` says its wizard was
  removed, `/focus` "isn't available here yet", `/fast` that fast mode
  isn't available in the Agent SDK. `/compact` with too little to compact
  says so. Prompt-type ones (`/doctor`, skills) run a normal model turn.
- **`/clear` changes the session id** in the same process: the next
  `result`'s `session_id` is new (and `background_tasks_changed` comes
  before it), so the conversation continues in a new transcript. Nimium
  ties a tab to its session id, so it handles `/clear` itself (chat.md).
- `/model <name>` and `/effort <level>` change the session like
  `set_model` / `apply_flag_settings`, without Nimium's pickers knowing
  (so Nimium handles them itself too).

## Aliases, /model and /effort (2.1.330, Windows, 2026-12-04)

- **`initialize`'s commands have `aliases`** (missing when none):
  `clear` has `["reset", "new"]`, `usage` `["cost", "stats"]`, `config`
  `["settings"]`, `rename` `["name"]`, `code-review` `["review", ...]`;
  a claude.ai-synced skill has its long name (`anthropic-skills:docx`) as
  an alias of the short one. An alias runs the command: `/new` sends a
  `conversation_reset` event (type, no subtype), `background_tasks_changed`,
  then an `init` and `result` with the new session id.
- **`/model`** bare: "Current model: `Haiku 5.5`", then "Usage: /model
  <name>. Available: sonnet, opus, haiku, fable, best, sonnet[1m],
  opus[1m], fable[1m], opusplan, default, or a full model ID." Unknown:
  "Model 'bogus' not found" (no change). Known: "Set model to `Sonnet
  5.5` for this session only"; the next `init`'s `model` is the new one.
  **`set_model` checks too**: an unknown model is an `error` control
  response ("Model 'bogus' not found"); `best` answers `{"model":
  "claude-opus-5-5"}`, a full id itself. **`--model` checks nothing**: a
  process started with `--model bogus` runs, lists `bogus` among
  `list_models`' values and reports it in `init`.
- **`/effort`** bare: "Usage: /effort <low|medium|high|xhigh|max|auto|
  ultracode [on|off]>". Unknown: "Unknown option: bogus. Options: ...".
  `auto`: "Effort level set to auto (this session only)", back to the
  settings'. `apply_flag_settings` takes any `effortLevel` string, even
  `bogus` (success).
- **`/config key=value`** sets a setting by key; bare, it lists them,
  `model=` among them. Not tried with an argument (it may write the
  user's settings).

## Hooks and a fork's prompt cache (2.1.330, Windows, 2026-12-03)

For side questions (read-only forks; claude.nim "Read-only sessions").

- **PreToolUse hooks over the control protocol**, as the Agent SDK does:
  an `initialize` control request with
  `"hooks": {"PreToolUse": [{"hookCallbackIds": ["<id>"]}]}` (no
  `matcher`: every tool), sent before the first message, is answered
  `success`. Each tool call then comes as a control request
  `{"subtype": "hook_callback", "callback_id": "<id>", "input":
  {"tool_name", "tool_input", "hook_event_name": "PreToolUse", ...},
  "tool_use_id"}`, waiting for a `control_response` whose `response` is
  the hook's output. `{}` decides nothing (the normal permission flow
  follows: a Read inside the cwd just runs); `{"hookSpecificOutput":
  {"hookEventName": "PreToolUse", "permissionDecision": "deny",
  "permissionDecisionReason": "..."}}` refuses it: the tool's result is
  an error `PreToolUse:<Tool> hook error: <reason>` that Claude reads, and
  nothing runs. The tool list in `init` is unchanged (32 tools either
  way), so the cached prefix is too.
- **A fork reads its parent's prompt cache**, given the same model,
  effort and tools (the system prompt is recorded per conversation and
  reused on resume; `--system-prompt-snapshot`, on by default). After a
  three-turn chat in a live process, a fork's first call read 32,364
  tokens from the cache and wrote 455. A hook doesn't change that (a fork
  with one read 30,245, without 30,178).
- **The first resume of a one-turn chat misses ~8k tokens**: its first
  call reads only up to the system prompt's breakpoint (22,249 of ~30k)
  and writes the rest again. The request's messages are the same as the
  live one's (the transcript's `api-request` records hash them alike);
  the live call's only cache breakpoint is at the start of the first
  message, more than the cache's 20-block lookback before the resumed
  request's. A live chat's second turn misses the same way (9,805
  written). After a few turns the breakpoints are near the end and a
  fork hits. Transcripts record each API request: `api-request` (params,
  `cacheControl` breakpoints, `tail`: the hashes of its messages) and
  `api-request-blob` (`hash`, `message`), `api-request-shape` (system,
  tools).

## Lean one-shot calls: read aloud and Tidy (2.1.330, Windows, 2026-12-03)

`nimium/haiku.nim` runs one short `claude -p` per call to have Haiku
rewrite a reply for speaking or clean up dictation (docs/chat.md "Voice").

| Call | First word | Total | Input tokens | Cost |
|---|---|---|---|---|
| Bare `claude -p --model haiku` | 1.75 s | 2.1 s | 28.7k (11k cache write) | $0.0025 |
| Lean: short system prompt, no tools | 2.7–4.8 s | 3.0–5.1 s | 818 | $0.0002–0.0004 |
| Lean plus `--effort low` | 1.6–1.7 s (once 3.2 s) | 2.1–2.3 s | 818 | $0.00005 |
| Lean plus `--effort low`, cwd = the repo | 4.0 s | 4.6 s | 11.2k | $0.0025 |
| Lean plus `--effort medium`, a Tidy with ~10 names | 1.5–1.8 s | 3.7–4.1 s | | |

- The flags: `-p --model haiku --effort low --system-prompt <ours>
  --tools "" --strict-mcp-config --disable-slash-commands
  --no-session-persistence --input-format stream-json --output-format
  stream-json --verbose --include-partial-messages`. About 600 of the
  ~800 input tokens are Claude Code's own.
- **Haiku 5.5 thinks by default** (about 300 thinking tokens, 2–3 s).
  `set_max_thinking_tokens` with `max_thinking_tokens: 0` and
  `--settings {"alwaysThinkingEnabled":false}` both left it thinking;
  **`--effort low` brings it to 0** (`thinking_tokens: 0` in the result).
- Tidy runs on `--effort medium` (decided 2026-12-03): on low Haiku wrote
  "Greet everyone" and "Greeter.nim" where medium wrote `greetEveryone`
  and `greeter.nim` (three dictations, same names). Read aloud stays low.
- **`--system-prompt` doesn't stop CLAUDE.md from loading**, from the
  working folder and the folders above it: in the repo the call took in
  11k tokens and Haiku took on a role from the notes. Nimium runs the call
  in an empty folder in the OS temp folder.
- `--bare` skips CLAUDE.md but takes only `ANTHROPIC_API_KEY` or an
  apiKeyHelper, never the user's login: no use here.
- `--no-session-persistence`: no transcript, nothing in the history list.
- **Closing stdin right after the one `user` line works**: claude finishes
  the turn, prints `result`, and exits 0 by itself. No need to wait for
  the `result` before closing.
- Starting the process is about 0.7 s of each call (`system/init` at
  0.6–1.1 s).

## Task lists: TaskCreate / TaskUpdate (2.1.330, Windows, 2026-12-03)

For the chat's task list panel (docs/chat.md "Task list"). Tried with
`claude -p` in a scratch folder, `--permission-mode acceptEdits`, both a
plain-text prompt and Nimium's `--input-format stream-json`, on Haiku 5.5,
Sonnet 5.5 and Opus 5.5.

- **Off by default.** A plain `claude -p` offers only `Task` (subagents)
  and `TaskStop` (background tasks); no `TodoWrite`, `TaskCreate`,
  `TaskUpdate`, `TaskList` or `TaskGet`. Claude Code's docs (Agent SDK,
  "Todo tracking") say that since v2.1.268 the task tools are on by
  default only for Opus 4.7, Sonnet 4.6, Haiku 4.5 and older models;
  newer ones, and model ids Claude Code doesn't know, get them only on
  request, because "newer models track multi-step work without a written
  todo list".
- **`CLAUDE_CODE_ENABLE_TODO_TOOLS=1` turns them on**: `TaskCreate`,
  `TaskGet`, `TaskList`, `TaskUpdate` appear in `init`'s `tools`.
  `CLAUDE_CODE_ENABLE_TASKS=1` alone does nothing here;
  `CLAUDE_CODE_ENABLE_TASKS=0` is documented to give `TodoWrite` instead
  of the four (not tried). Listing a tool in `--allowedTools` or `--tools`
  is documented to opt in too (not tried).
- **Deferred**: the model loads them first with
  `ToolSearch {"query": "select:TaskCreate,TaskUpdate"}` (result
  `{"matches": [...], "query", "total_deferred_tools"}` in
  `tool_use_result`).
- **Who uses them unasked** (the same four-step prompt, ending "Track
  your progress as you go", which names no tool): Sonnet and Opus did,
  with plain text and with stream-json input alike; Haiku never did (two
  runs), but did when the prompt named the tools. A prompt with no hint
  at all wasn't tried. The docs say Claude creates them "for most
  multi-step work" (three or more actions, a list from the user, long
  operations, or when asked).
- **The pattern** every model followed: the whole plan up front, one
  `TaskCreate` per step, then per step `TaskUpdate` to `in_progress`, the
  work, `TaskUpdate` to `completed`.
- **Shapes**: `TaskCreate {subject, description, activeForm?}`; its
  result (`tool_use_result`, also `toolUseResult` in the transcript)
  `{"task": {"id": "1", "subject", "description"}}`, so the id is only in
  the result; ids are `"1"`, `"2"`, ... per session. `TaskUpdate
  {taskId, status}`; result `{"success": true, "taskId", "updatedFields":
  ["status"], "statusChange": {"from", "to"}}`. Statuses: `pending`,
  `in_progress`, `completed`, and `deleted` (documented, removes the
  task; not seen). **`activeForm` is optional**: Opus wrote it ("Creating
  fruits.txt"), Sonnet didn't. The docs say the model may write
  `active_form`, `id` or `task_id`; Claude Code fixes them before the tool
  runs, but the stream shows what the model wrote.
- **On disk**: `~/.claude/tasks/<session id>/<n>.json` per task (`id`,
  `subject`, `description`, `activeForm`, `status`, `blocks`,
  `blockedBy`) and a `.lock`. The calls and their results are in the
  transcript as well.
- **Across turns** (Sonnet, one session, three turns, 2026-12-03): ids go
  on: a second list in the next turn got `"5"`, `"6"`, `"7"` after
  `"1"`..`"4"`. Tasks are never cleared: `TaskList` (also deferred,
  loaded by its own `ToolSearch`) returns every task of the session, the
  finished lists too, as text (`#1 [completed] Create a.txt`, one per
  line) and as `{"tasks": [{"id", "subject", "status", "blockedBy"}]}`.
- **No approvals**: with `--permission-prompt-tool stdio` in default
  mode, none of the task tools sent a `can_use_tool` request.
- **Results' text**: `TaskCreate` "Task #1 created successfully: <subject>",
  `TaskUpdate` "Updated task #1 status". **An unknown task** (`TaskUpdate`
  on an id the session doesn't have) answers "Task not found" with
  `{"success": false, "taskId", "updatedFields": [], "error": "Task not
  found"}` and **no `is_error`**.
- **Forks** (`--resume <id> --fork-session`) don't get the parent's
  `~/.claude/tasks/<id>/`: the fork's own ids start at `"1"` again, and
  updating one of the parent's tasks is that "Task not found".
- **An aside without the variable** keeps its chat's prompt cache: a
  Sonnet fork of a chat that had loaded the task tools read the same
  38,854 cached tokens with and without `CLAUDE_CODE_ENABLE_TODO_TOOLS`,
  and wrote 730 instead of 563 new ones. So asides don't get it.
- **In the transcript**: the result records' `toolUseResult` starts
  `{"task":{"id":...` (`TaskCreate`) or `{"success":...,"taskId"`
  (`TaskUpdate`). `attachment` records of type `deferred_tools_record`
  and `api-request-shape` records name the tools too (`"name":"TaskCreate"`
  in their tool lists), so a text search for the name finds more than the
  calls.
- Not tried: `TaskGet` output, `deleted`, `TodoWrite` (`CLAUDE_CODE_ENABLE_TASKS=0`).

## Subagents (2.1.330, Windows, 2026-12-04)

Three Haiku sessions with Nimium's flags (stream-json both ways,
`--include-partial-messages`, `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`): one
subagent left to its default, one with `run_in_background: false` that
started a subagent of its own, and one foreground subagent with four
`Read`s while its transcript was watched on disk. For a subagent view
(a tab per subagent, opened from its card).

- **The tool is called `Agent`.** The init event's `tools` list says
  `Task` (an alias), but the `tool_use` block's `name` is `"Agent"`, with
  `{"description", "subagent_type", "model", "prompt", "run_in_background"}`.
- **Background by default.** Left to its default, the subagent ran in the
  background (`is_backgrounded: true`). The `Agent` call's result came at
  once: text "Async agent launched successfully…" and `tool_use_result`
  `{"isAsync": true, "status": "async_launched", "agentId", "outputFile", …}`.
  The main turn went on, said "running in the background" and **ended with
  a `result`**. When the subagent finished, **a second turn started with no
  user message**: a new `system` `init`, a reply, and a **second
  `result`**. Nimium's turn counting (`openTurns`, the page's `pending`)
  assumes one `result` per message sent, so it clamps at 0. In the
  transcript the second turn's prompt is a `user` record with
  `origin: {"kind": "task-notification", …}` and string content
  `<task-notification>…</task-notification>`, which `stripContextTags`
  removes, so history shows no prompt for it.
- **`run_in_background: false`**: one turn. The `Agent` result came when
  the subagent was done: `tool_use_result` `{"status": "completed",
  "prompt", …}`, its text the subagent's reply.
- **`system` events tie a subagent to its card**, all with `task_id` (the
  agent id), most with `tool_use_id` (the `Agent` call's id):
  `task_started` (`description`, `subagent_type`, `prompt`,
  `is_backgrounded`, `spawn_depth`, `task_type: "local_agent"`),
  `task_progress` (`description` such as "Reading notes.txt",
  `last_tool_name`, `usage: {total_tokens, tool_uses, duration_ms}`),
  `task_updated` (`patch: {status: "completed", end_time}`, no
  `tool_use_id`), `task_notification` (`status`, `summary` = the
  subagent's reply, `usage`, `output_file`). A background one adds
  `background_tasks_changed` (`tasks: [...]`, empty when none run).
- **What streams live, and what doesn't.** A subagent's `assistant` and
  `user` events carry `parent_tool_use_id` (its `Agent` call),
  `agent_id`, `subagent_type` and `task_description`. **Never
  `stream_event`s**: no partial text, whole blocks only. Beyond that it
  varies:
  - background: its tool calls and results, its thinking (empty text,
    signature only) and its final reply all streamed;
  - foreground: its prompt (a `user` event with a `text` block), its tool
    calls and results; **not its thinking or its final reply** (the reply
    is only in the `Agent` result);
  - **a subagent's own subagent** (`spawn_depth: 2`): none of its
    messages streamed, only its `task_*` events (with its own `task_id`
    and `tool_use_id`).
- **Disk has everything, as it happens.** Each subagent, nested ones too,
  writes `<session>/subagents/agent-<agentId>.jsonl` (records with
  `isSidechain: true`, `agentId`, the usual `user` / `assistant` /
  `attachment` / `api-request-*` records) and `agent-<agentId>.meta.json`:
  `{"agentType", "description", "toolUseId", "spawnDepth",
  "requestShape": "foreground" | "background", "model", "finished",
  "parentAgentId"}` (`parentAgentId` only for nested ones). The `.jsonl`
  grew while the subagent ran (3, 6, 8, 10, 12 messages, polled every
  1.5 s), and **its records have the same `uuid`s as the live events**,
  so the two can be merged as main chats are. `toolUseId` is the link
  from a card to its file; for a background one the `Agent` result's
  `agentId` names it too.
- **Approvals** (checked 2026-12-04, Haiku, with `subagent_spike.nim`
  beside this file and in `nimble testclaude`): a subagent's tools follow
  the chat's permission mode (default mode: its Write asked; Auto: it
  didn't). When the mode asks, the request comes like the main thread's,
  through the same
  `can_use_tool` request on the session's stdout, with one more field,
  `agent_id` (the subagent's `task_id`); `tool_use_id` is the subagent's
  own call. Answered the same way. A background subagent asks after the
  main turn's `result`, with no turn open. Nimium keeps them in the chat,
  the card naming the subagent.
- **The unprompted turn starts with `system` / `init`**, like every turn
  (checked 2026-12-04): after the `task_notification` and
  `background_tasks_changed` (`tasks: []`), an `init`, `status`, the
  reply, then the second `result`. No `user` event for its prompt
  streams. So an `init` while no turn is open is one Claude Code started
  (claude.nim "Turns" and app.js count it so).
- `task_notification` has no `is_backgrounded`: only `task_started` says
  which kind it is (and meta.json's `requestShape`). The prompt record
  of the unprompted turn (`origin: {kind: "task-notification", producer:
  "session-task"}`, `promptSource: "system"`, `turnOrigin:
  "task_notification"`) has `<task-id>`, `<tool-use-id>`, `<status>`,
  `<summary>Agent "<description>" finished</summary>`, `<result>` and
  `<usage>` (`<tool_uses>`, `<duration_ms>`) tags.
- **meta.json's `finished`** is missing while the subagent runs and
  `true` once it's done, but it is written **about 0.1 s before the
  subagent's last record** reaches its `.jsonl` (seen 2026-12-04: a read
  right after `finished` missed the final reply). Read once more after
  it.
- **`SubagentHandback`**: a foreground subagent sometimes ends with a
  call to this tool, `{"message": "<its report>"}`, instead of a text
  reply (its transcript also has a `<system-reminder>` user record saying
  "Your final report is delivered through SubagentHandback"); its result
  is `{"success": true, "message": "Report delivered to your caller."}`.
  Seen 2026-12-04 in Nimium (foreground, Haiku); the spike's own runs
  ended with text. Nimium draws its `message` as the subagent's reply.
- A foreground `Agent` result's `toolUseResult` has `status:
  "completed"`, `agentId`, `totalToolUseCount`, `totalDurationMs`,
  `totalTokens`, `toolStats` and `usage`; a background one's `isAsync`,
  `status: "async_launched"`, `agentId`, `description`, `outputFile`.
- A foreground `Agent` call stopped with the chat's interrupt (seen
  2026-12-04, at a subagent's pending approval): its result is
  `is_error: true` with the usual rejection text ("The user doesn't want
  to proceed with this tool use. ...", plus a note that the call "was
  stopped while running"); the record's `toolUseResult` is the string
  `"User rejected tool use"` and it has `toolDenialKind: "user-rejected"`.
  Then a `user` text "[Request interrupted by user for tool use]". The
  subagent's meta.json never gets `finished`. Nimium shows it as
  Stopped, not Failed.
- A subagent's `.jsonl` has the main transcript's shape: `user` /
  `assistant` records linked by `parentUuid` through `attachment`
  records, its first record the prompt (string content, `parentUuid:
  null`), thinking with its summary text (Nimium's thinking request
  reaches subagents too).
- Not tried: `SendMessage` to continue one, what a reload of `claude`
  does to a running background subagent, Sonnet / Opus choosing
  background or foreground on their own. Stopping one: next section.

## Stopping background work (2.1.330, Windows, 2026-12-04)

Haiku sessions with Nimium's flags and no `initialize`, driven by
`stop_spike.py` beside this file (python; `stop_spike.py <case>`, cases
in its header), and in `nimble testclaude`. For Stop and a subagent
card's stop button (docs/chat.md "Stopping background work").

- **`TaskStop` is Claude's tool, not the host's.** A host has its own
  control request, **`{"subtype": "stop_task", "task_id": "<id>"}`**
  ("Stops a running task" in the binary's schema): any task id, a
  subagent's (`task_started`'s `task_id`, the agent id) or a background
  command's. Answered with an empty `success` after the task's end:
  `task_updated` (`patch: {status: "killed", end_time}`),
  `task_notification` with **`status: "stopped"`**, and
  `background_tasks_changed` without it.
  - A **background** subagent: then **Claude Code starts a turn by
    itself** (`init`, a reply, a `result`) to report the stop, as when one
    finishes. Its prompt in the transcript is the usual task-notification
    record.
  - A **foreground** subagent (the main turn waiting on its `Agent`
    call): the subagent's own running tool gets the rejection text, the
    `Agent` call's result is `is_error: true`, content `"[Request
    interrupted by user for tool use]"` (transcript: `toolUseResult`
    `"Error: [Request interrupted by user for tool use]"`,
    `toolDenialKind: "interrupted"`), and **the main turn goes on**.
  - Either way the subagent's meta.json gets **`"stoppedByUser": true`**
    and never `finished`. Stop (the interrupt) writes the same.
- **The interrupt stops background subagents** when the host sent no
  `initialize` with `perTaskStopAffordance` (Nimium's chats): every
  background subagent and the background commands they started
  (`parent_task_id`), each with `task_updated` `killed` and
  `task_notification` `stopped`. **It leaves a command the main thread
  ran in the background** (`Bash` with `run_in_background`, `local_bash`
  with no `parent_task_id`): it ran on until stdin closed (checked
  2026-12-04; `nimble testclaude` covers Nimium's answer). `stop_task` with its
  id stops it at once, and **no turn follows** (unlike a background
  subagent's). **Also with no turn open**: after the
  `result`, an interrupt still stopped them; its answer was `success`
  with `{"still_queued": []}`, and **no turn followed**. An interrupt
  while the main turn's own tool runs ends that turn with `result`
  `error_during_execution`, **`terminal_reason: "aborted_tools"`** (mid-reply
  it is `aborted_streaming`, as in the table above).
- **`perTaskStopAffordance`** (an `initialize` field, from the binary's
  schema; not tried): declares that the host has a stop control per task
  wired to `stop_task`; then an interrupt "spares running background
  agents/workflows (Stop only aborts the turn)". Its absence "fails
  closed: the interrupt kills background tasks". First initialize wins.
- **`background_tasks_changed`** comes with every change: `tasks: [{task_id,
  run_id, task_type ("local_agent", "local_bash"), subagent_type,
  description, parent_task_id?}]`, the whole list each time, `[]` when
  nothing runs. Foreground subagents are never in it.
- **Approvals of a stopped subagent are cancelled**: a subagent stopped
  while its `can_use_tool` waits (by `stop_task` or the interrupt) makes
  Claude Code send `{"type": "control_cancel_request", "request_id":
  "<the request's id>"}` (the binary's schema: "the control_response (and
  any control_cancel_request) for this request echoes it"). No answer is
  expected after it.
- `background_tasks` (`tool_use_id` optional) moves foreground tasks to
  the background, like Ctrl+B in the terminal (schema only; not tried).
- Claude Code's own rule blocks a plain `sleep N` in Bash ("Blocked:
  standalone sleep"), for subagents too, which then often rerun it in the
  background. A loop (`for i in $(seq 1 40); do echo $i; sleep 1; done`)
  runs; the spike uses one.

## Is claude usable? (2.1.325)

- `claude --version` prints `2.1.325 (Claude Code)` in about 60 ms.
- `claude auth status` prints JSON (`--text` for a sentence) in about
  0.3 s, with no network call or tokens: `loggedIn`, `authMethod`
  (`claude.ai`, `api_key`, `none`), `apiProvider`, `subscriptionType`,
  `loginExpiresAt`, and the account's `email`. Exit 0 when signed in, 1
  when not. An `ANTHROPIC_API_KEY` counts as signed in (`api_key`).
- `CLAUDE_CONFIG_DIR=<empty folder>` simulates a signed-out user without
  touching the real login.

## Implications for Nimium

- **Approvals:** use `--permission-prompt-tool stdio` and render `can_use_tool` as
  an Allow/Deny card in the chat tab. Offer `permission_suggestions` as an
  "always allow for this session" button.
- **Stop button:** send the `interrupt` control request (it also stops
  background work; "Stopping background work").
- **Reloading open files:** watch `tool_use` blocks for `Edit`/`Write`/
  `NotebookEdit` and reload those paths in the editor once the matching
  `tool_result` arrives.
- **Sign-in:** show a "run `claude auth login`" banner on `authentication_failed`
  (built: `claudeBanner` in `app.js`, also from `claude auth status` when the page loads).
- **Token streaming:** text deltas arrive in small chunks, so batch them before
  pushing to the page.

## Transcripts on disk (for chat history)

Looked at on 2.1.330 across ~40 transcripts from `cli`, `claude-desktop`,
`claude-vscode` and `sdk-cli` (Nimium) sessions. Nimium reads them in
`src/nimium/history.nim`; its header has the details.

- `~/.claude/projects/<encoded cwd>/<session>.jsonl`, compact JSON, one record
  per line. The drive letter keeps its case (`c--…` and `C--…` both occur), and
  names over 200 characters are cut and given a hash suffix. Subagent
  transcripts live in `<session>/subagents/`.
- The encoded cwd is the **real path**: symlinks resolved (seen 2026-12-05 on
  macOS, 2.1.330: a session started with cwd `/var/folders/…/T/x` wrote to
  `-private-var-folders-…-T-x`, since `/var` links to `/private/var`). So
  Nimium resolves its workspace with `expandFilename` before anything is
  compared or encoded (`workspace` in `src/nimium.nim`).
- `user` / `assistant` records have the same `message` shape as the live
  `user` / `assistant` events (one assistant record per content block) **and
  the same `uuid`**, so live events and transcript records can be matched.
- A text block being streamed is not in the transcript yet: its `assistant`
  record is written once the block is complete (seen 2026-11-30 on 2.1.330:
  a chat rebuilt from the transcript mid-reply had the prompt but not the
  reply so far). Nimium keeps the streamed text itself (`streamText` in
  `app.js`).
- The conversation is a tree (`uuid` / `parentUuid`). Compaction adds a
  `system` / `compact_boundary` record with `parentUuid: null` and
  `logicalParentUuid`. Skip records with `isSidechain` or `isMeta`.
- Most lines are internal metadata (`attachment`, `api-request*`,
  `queue-operation`, `last-prompt`, `cost-state`, …). Titles are in
  `custom-title` / `ai-title`. `-p` sessions get no `ai-title`.
- A terminal's `claude --resume` list (and `/resume`) never shows Nimium's
  chats (2.1.330, Windows, 2026-12-03): sessions whose transcript has
  `entrypoint` `sdk-cli`, `sdk-ts` or `sdk-py` are left out unless the
  list itself runs in such a session (its debug log says "filtered from
  /resume: entrypoint=sdk-cli"). A folder with only Nimium chats shows "No
  sessions in this project yet". Their `custom-title` names are there all
  the same; terminal (`cli`) and desktop sessions are listed as usual.
- Not documented, so it can change. Read it defensively and skip anything unknown.

### What Claude Code keeps per session (2.1.330, Windows, 2026-12-02)

Looked at for deleting a chat (`trashChat` in `history.nim`), across this
machine's `~/.claude`:

- In the project folder: `<session>.jsonl`, and often a `<session>/`
  folder beside it with `subagents/` (`agent-<id>.jsonl`, `.meta.json`,
  `.prefix.json`), `tool-results/` (big tool outputs and images saved
  instead of inlined) and `custom-title.json`. Nimium trashes both.
- `~/.claude/file-history/<session>/`: backups of files before edits
  (`<hash>@v1`, `@v2`, …), for rewinding; useless without the session.
  Nimium trashes it.
- `~/.claude/session-env/<session>/`: an empty folder for every session
  seen. Nimium removes it when empty.
- Shared, not per session, left alone: `~/.claude/history.jsonl` (every
  prompt typed, with `project` and `sessionId`: the terminal's up-arrow
  history), `~/.claude/sessions/<pid>.json` (live processes, "Live
  sessions" below), the project
  folder's `memory/` (auto memory, per project).
- The desktop app's own delete removes the transcript, the `<session>/`
  folder, `file-history/<session>` and `session-env/<session>`, and
  leaves a `<session>.desktop-released.json` marker (`{"v": 1,
  "releasedAt": …, "reason": "delete"}`) in the project folder.

### Live sessions (2.1.330, Windows, 2026-12-04)

- **`~/.claude/sessions/<pid>.json`, one per running process**, written
  when it starts (before any message) and removed when it exits. Seen
  for the desktop app's sessions (2.1.334), the terminal's `claude` and
  `claude -p` with stream-json input, ours included. VS Code was not
  checked. Fields: `pid`, `sessionId`, `cwd`, `startedAt` (ms),
  `procStart`, `version`, `kind` (`"interactive"`, even for `-p`),
  `entrypoint` (`claude-desktop`; `sdk-cli` for a `-p` started with the
  host's `CLAUDE*` variables dropped, as Nimium does), `name`, `status`
  (`idle` / `busy`), `updatedAt`, a peer protocol's
  `messagingSocketPath` and features. A `<pid>.<hash>.key` file beside
  it holds a peer token: never read it.
- **`sessionId` is the session the process writes**: the resumed id for
  `--resume <id>`, the fork's own id for `--resume <id> --fork-session
  --session-id <new>` (the original isn't held by the fork).
- A killed process leaves its file behind, so a file counts only while
  its `pid` lives (history.nim's `openChats`).

## Caveats

- `--permission-prompt-tool stdio` and the control messages are what the official
  Agent SDK uses, but they're **not in the public docs**. They worked on 2.1.330
  and could change, so pin and test against CLI upgrades.
- Only tested on Windows with Haiku. Running two processes at once in the same
  cwd was not tested.
