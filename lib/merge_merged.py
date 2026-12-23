import json, sys
try:
    answer = json.load(sys.stdin)
except ValueError:
    print("failed"); sys.exit()
errors = " ".join(str(e.get("message", "")) for e in answer.get("errors") or [] if isinstance(e, dict)).lower()
if not errors and (answer.get("data") or {}).get("mergePullRequest") is not None:
    print("merged")
elif "head" in errors:
    print("new-commit")
else:
    print("failed")
