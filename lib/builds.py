import json, os, re, sys
try:
    runs = json.load(sys.stdin).get("workflow_runs") or []
except (ValueError, AttributeError):
    sys.exit(0)
out = {}
for item in os.environ["WAITING"].split():
    n, sha = item.split(":", 1)
    # The latest run of that commit (GitHub lists the newest first).
    run = next((r for r in runs if isinstance(r, dict) and r.get("head_sha") == sha), None)
    if not run:
        out[n] = {"state": "no-image", "since": ""}
        continue
    since = str(run.get("run_started_at") or run.get("created_at") or "")
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", since):
        since = ""
    if run.get("status") != "completed":
        out[n] = {"state": "building", "since": since}
    elif run.get("conclusion") == "failure":
        out[n] = {"state": "build-failed", "since": since}
    else:
        out[n] = {"state": "no-image", "since": ""}
tmp = os.environ["OUT"] + ".tmp"
with open(tmp, "w") as f:
    json.dump(out, f)
os.replace(tmp, os.environ["OUT"])
