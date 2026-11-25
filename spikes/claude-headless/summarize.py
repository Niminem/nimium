import json, sys
for l in open(sys.argv[1], encoding="utf-8"):
    e = json.loads(l); m = e["msg"]; d = e["dir"]
    if d != "out":
        print(e["t"], d.upper(), json.dumps(m)[:500]); continue
    t = m.get("type")
    if t == "stream_event":
        ev = m["event"]; dl = ev.get("delta") or {}
        print(e["t"], "stream", ev.get("type"), dl.get("type", ""), json.dumps(dl.get("text", dl.get("partial_json", "")))[:60]); continue
    if t == "system" and m.get("subtype") == "init":
        print(e["t"], "INIT perm=%s model=%s apiKeySource=%s" % (m.get("permissionMode"), m.get("model"), m.get("apiKeySource"))); continue
    if t in ("assistant", "user"):
        print(e["t"], t.upper(), json.dumps(m["message"]["content"])[:400]); continue
    if t == "result":
        print(e["t"], "RESULT", m.get("subtype"), "is_error=", m.get("is_error"), "terminal=", m.get("terminal_reason"), "stop=", m.get("stop_reason"), "cost=", m.get("total_cost_usd"), "denials=", json.dumps(m.get("permission_denials"))[:300], "result=", repr(m.get("result"))[:120]); continue
    print(e["t"], t, m.get("subtype"), json.dumps(m)[:400])
