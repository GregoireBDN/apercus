import json, os, sys
try:
    pr = json.load(sys.stdin)["data"]["repository"]["pullRequest"]
except (ValueError, KeyError, TypeError):
    print("failed"); sys.exit()
if not pr or pr.get("state") != "OPEN" or pr.get("isDraft"):
    print("refused")
elif pr.get("headRefOid") != os.environ["SHA"]:
    print("new-commit")
else:
    print("id", pr["id"])
