"""Spike: stopping background work (2026-12-04). Findings in FINDINGS.md
"Stopping background work".

Runs one Haiku session with Nimium's flags (no `initialize`, like a chat),
allows every approval, has a subagent count for 40 seconds, then stops it,
printing the task events as they come and logging every line to
`logs/stop-<case>.jsonl`.

  python stop_spike.py <case>

Cases:
  stoptask     a background subagent, stopped with `stop_task` after the
               turn's `result`
  stoptask-fg  a foreground subagent, stopped with `stop_task` while the
               main turn waits on it
  int-idle     a background subagent, then the interrupt with no turn open
  int-turn     a background subagent, then the interrupt while the main
               turn runs a command of its own
  int-turn-aff int-turn after an `initialize` with `perTaskStopAffordance`
               (not run yet)
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import uuid

CASE = sys.argv[1]
WORK = os.path.join(tempfile.gettempdir(), "nimium-stopspike-" + CASE)
LOGDIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "logs")
os.makedirs(WORK, exist_ok=True)
os.makedirs(LOGDIR, exist_ok=True)

# As claude.nim's childEnv does when a Claude app started Nimium.
env = {k: v for k, v in os.environ.items()
       if not k.upper().startswith(("CLAUDE", "ANTHROPIC"))}
env["CLAUDE_CODE_ENABLE_TODO_TOOLS"] = "1"
args = ["claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json",
        "--verbose", "--include-partial-messages", "--session-id", str(uuid.uuid4()),
        "--permission-prompt-tool", "stdio", "--model", "haiku"]
proc = subprocess.Popen(args, cwd=WORK, env=env, stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                        text=True, encoding="utf-8", bufsize=1,
                        shell=(os.name == "nt"))
log = open(os.path.join(LOGDIR, f"stop-{CASE}.jsonl"), "w", encoding="utf-8")
t0 = time.time()
lock = threading.Lock()
st = {"results": 0, "agent": None, "notif": None, "main_cmd": False, "sub_cmd": False}

LOOP = "for i in $(seq 1 40); do echo $i; sleep 1; done"  # a plain `sleep 40` is blocked


def say(*a):
    print(f"{time.time() - t0:6.1f}", *a, flush=True)


def send(obj):
    with lock:
        log.write(json.dumps({"t": round(time.time() - t0, 3), "in": obj}) + "\n")
        proc.stdin.write(json.dumps(obj) + "\n")
        proc.stdin.flush()


def control(rid, request):
    say(">>>", request["subtype"], request.get("task_id", ""))
    send({"type": "control_request", "request_id": rid, "request": request})


def reader():
    for line in proc.stdout:
        line = line.strip()
        if not line:
            continue
        with lock:
            log.write(json.dumps({"t": round(time.time() - t0, 3), "out": line}) + "\n")
            log.flush()
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        ty, sub = ev.get("type"), ev.get("subtype")
        if ty == "control_request" and ev["request"].get("subtype") == "can_use_tool":
            r = ev["request"]
            say("allow", r.get("tool_name"), "(subagent)" if r.get("agent_id") else "")
            send({"type": "control_response", "response": {
                "subtype": "success", "request_id": ev["request_id"],
                "response": {"behavior": "allow", "updatedInput": r.get("input", {})}}})
        elif ty in ("control_response", "control_cancel_request"):
            say(ty, json.dumps(ev.get("response", ev))[:200])
        elif ty == "system" and sub in ("task_started", "task_updated", "task_notification",
                                        "background_tasks_changed"):
            say(sub, json.dumps({k: ev[k] for k in ("task_id", "status", "patch", "tasks")
                                 if k in ev})[:200])
            if sub == "task_started" and ev.get("task_type") == "local_agent" and not st["agent"]:
                st["agent"] = ev.get("task_id")
            if sub == "task_notification" and ev.get("task_id") == st["agent"]:
                st["notif"] = ev.get("status")
        elif ty == "system" and sub == "init":
            say("init")
        elif ty == "assistant":
            for b in ev["message"].get("content", []):
                if b.get("type") == "tool_use" and b["name"] == "Bash":
                    who = "sub_cmd" if ev.get("parent_tool_use_id") else "main_cmd"
                    st[who] = True
                    say(who, b["input"].get("command"))
        elif ty == "result":
            st["results"] += 1
            say("result", st["results"], ev.get("subtype"), ev.get("terminal_reason"))


threading.Thread(target=reader, daemon=True).start()


def wait(cond, secs):
    end = time.time() + secs
    while time.time() < end and not cond() and proc.poll() is None:
        time.sleep(0.1)
    return cond()


if CASE == "int-turn-aff":
    control("init1", {"subtype": "initialize", "perTaskStopAffordance": True})
    time.sleep(1)
background = "false" if CASE == "stoptask-fg" else "true"
prompt = (f"Use your Agent tool once, with run_in_background {background} and model haiku. "
          f"Tell the subagent to run the Bash command `{LOOP}` (not in the background) and "
          "then reply with its output. ")
if CASE.startswith("int-turn"):
    prompt += (f"After launching it, run the Bash command `{LOOP}` yourself (not in the "
               "background), then reply with the word ok.")
elif CASE != "stoptask-fg":
    prompt += "After launching it, reply with the word ok and do nothing else."
send({"type": "user", "parent_tool_use_id": None, "message": {"role": "user", "content": prompt}})

if CASE.startswith("int-turn"):
    wait(lambda: st["main_cmd"] and st["sub_cmd"], 90)
    time.sleep(3)
    control("int1", {"subtype": "interrupt"})
else:
    wait(lambda: (st["results"] >= 1 or CASE == "stoptask-fg") and st["sub_cmd"], 90)
    time.sleep(3)
    if CASE == "int-idle":
        control("int1", {"subtype": "interrupt"})
    else:
        control("stop1", {"subtype": "stop_task", "task_id": st["agent"]})
wait(lambda: st["notif"] is not None, 70)
time.sleep(15)  # a turn Claude Code starts by itself, if any
say("end: the subagent's status", st["notif"], "results", st["results"])
proc.stdin.close()
try:
    proc.wait(30)
except subprocess.TimeoutExpired:
    proc.kill()
log.close()
