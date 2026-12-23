import json, os
try:
    with open(os.environ["META"]) as f:
        info = json.load(f).get(os.environ["N"], {})
except (OSError, ValueError, AttributeError):
    info = {}
labels = set(os.environ["REVIEW_LABELS"].split(","))
sha = str(info.get("sha") or "")
review = not info.get("draft") and bool(labels & set(info.get("labels") or []))
if not review:
    print("-")
elif len(sha) == 40 and os.environ["VERSION"].endswith("-" + sha[:7]):
    print(sha)
