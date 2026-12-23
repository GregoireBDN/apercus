import json, sys
try:
    answer = json.load(sys.stdin)
except ValueError:
    print("failed"); sys.exit()
errors = " ".join(str(e.get("message", "")) for e in answer.get("errors") or [] if isinstance(e, dict)).lower()
if not errors and (answer.get("data") or {}).get("enablePullRequestAutoMerge") is not None:
    print("asked")
elif "clean status" in errors:
    print("clean")
elif "head" in errors and ("expected" in errors or "oid" in errors):
    print("new-commit")
else:
    print("failed")
