import json, os, re, statistics, sys
from datetime import datetime
try:
    runs = json.load(sys.stdin).get("workflow_runs") or []
except (ValueError, AttributeError):
    sys.exit(0)
# How long the last successful builds took, in seconds: the panel's countdown.
def seconds(run):
    try:
        start, end = (datetime.fromisoformat(str(run[k]).replace("Z", "+00:00")) for k in ("run_started_at", "updated_at"))
        return (end - start).total_seconds()
    except (KeyError, TypeError, ValueError):
        return 0
lengths = [s for s in (seconds(r) for r in runs if isinstance(r, dict) and r.get("conclusion") == "success") if 10 < s < 3600][:9]
takes = round(statistics.median(lengths)) if lengths else 0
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
    # Its page on GitHub: what went wrong is there.
    link = str(run.get("html_url") or "")
    if not re.fullmatch(r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/actions/runs/[0-9]+", link):
        link = ""
    if run.get("status") != "completed":
        out[n] = {"state": "building", "since": since, "takes": takes}
    elif run.get("conclusion") == "failure":
        out[n] = {"state": "build-failed", "since": since, "run": link}
    else:
        out[n] = {"state": "no-image", "since": ""}
tmp = os.environ["OUT"] + ".tmp"
with open(tmp, "w") as f:
    json.dump(out, f)
os.replace(tmp, os.environ["OUT"])
