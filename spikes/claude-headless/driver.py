"""Spike: drive the Claude Code CLI headlessly over stream-json, the way Nimium's
Nim backend would. Logs every stdout line so we can see the real wire format.

Usage: python driver.py <scenario> <workdir> <logdir>
Scenarios: basic, deny, approve, denyband, interrupt, resume <session-id>
"""
import json
import os
import subprocess
import sys
import threading
import time
import uuid

SCENARIO, WORKDIR, LOGDIR = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(WORKDIR, exist_ok=True)
os.makedirs(LOGDIR, exist_ok=True)

# Start from a clean environment: drop everything the host Claude app injected,
# so the child behaves like a claude launched by a standalone Nimium.
env = {k: v for k, v in os.environ.items()
       if not k.upper().startswith(("CLAUDE", "ANTHROPIC"))}

session_id = str(uuid.uuid4())
args = ["claude", "-p",
        "--input-format", "stream-json",
        "--output-format", "stream-json",
        "--verbose", "--include-partial-messages",
        "--model", "haiku",
        ]
if SCENARIO == "resume":
    session_id = sys.argv[4]
    args += ["--resume", session_id]
else:
    args += ["--session-id", session_id]
if SCENARIO in ("approve", "denyband"):
    args += ["--permission-prompt-tool", "stdio"]
if SCENARIO == "interrupt":
    args += ["--permission-prompt-tool", "stdio"]

log = open(os.path.join(LOGDIR, f"{SCENARIO}.jsonl"), "w", encoding="utf-8")
t0 = time.time()


def note(direction, obj):
    log.write(json.dumps({"t": round(time.time() - t0, 3), "dir": direction,
                          "msg": obj}) + "\n")
    log.flush()


proc = subprocess.Popen(args, cwd=WORKDIR, env=env, stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                        text=True, encoding="utf-8", bufsize=1,
                        shell=(os.name == "nt"))

results = []          # result events seen so far
first_delta = threading.Event()
lock = threading.Lock()


def send(obj):
    note("in", obj)
    with lock:
        proc.stdin.write(json.dumps(obj) + "\n")
        proc.stdin.flush()


def user(text):
    send({"type": "user", "parent_tool_use_id": None,
          "message": {"role": "user", "content": text}})


def reader():
    for line in proc.stdout:
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            note("out-raw", line)
            continue
        note("out", ev)
        kind = ev.get("type")
        if kind == "stream_event":
            first_delta.set()
        elif kind == "result":
            results.append(ev)
        elif kind == "control_request":
            req = ev.get("request", {})
            if req.get("subtype") == "can_use_tool":
                if SCENARIO == "denyband":
                    decision = {"behavior": "deny",
                                "message": "The user declined this in the IDE."}
                else:  # approve, echoing the input back unchanged
                    decision = {"behavior": "allow",
                                "updatedInput": req.get("input", {})}
                send({"type": "control_response", "response": {
                    "subtype": "success", "request_id": ev["request_id"],
                    "response": decision}})


def stderr_reader():
    for line in proc.stderr:
        note("stderr", line.rstrip())


threading.Thread(target=reader, daemon=True).start()
threading.Thread(target=stderr_reader, daemon=True).start()


def wait_results(n, timeout=120):
    end = time.time() + timeout
    while len(results) < n and time.time() < end and proc.poll() is None:
        time.sleep(0.1)
    return len(results) >= n


if SCENARIO == "basic":
    user("Reply with exactly the word: pong")
    wait_results(1)
    user("Now reply with exactly the word: ping")
    wait_results(2)
elif SCENARIO in ("deny", "approve", "denyband"):
    user("Use the Write tool to create a file named hello.txt containing "
         "the text hi. Do nothing else.")
    wait_results(1)
elif SCENARIO == "interrupt":
    user("Count from 1 to 300, one number per line, no other text.")
    first_delta.wait(60)
    time.sleep(1.5)
    send({"type": "control_request", "request_id": "req_int_1",
          "request": {"subtype": "interrupt"}})
    wait_results(1, timeout=30)
    user("Reply with exactly the word: alive")
    wait_results(2)

elif SCENARIO == "resume":
    user("What exact word did you reply with first in this conversation?")
    wait_results(1)

proc.stdin.close()
try:
    rc = proc.wait(timeout=60)
except subprocess.TimeoutExpired:
    proc.kill()
    rc = "killed"
time.sleep(0.5)
note("exit", {"code": rc, "session_id_sent": session_id,
              "elapsed": round(time.time() - t0, 1)})
log.close()
print(f"{SCENARIO}: exit={rc} results={len(results)}")
