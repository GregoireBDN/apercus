# The whole index, for the panel and the portal: every project's part (the
# names given as arguments, in that order), the last sync and the merge token.
import datetime, json, os, re, sys
today = datetime.datetime.now(datetime.timezone.utc).date()
# The merge token: only whether it is set and its expiry date, never itself.
expires = os.environ.get("TOKEN_EXPIRES", "")
try:
    days_left = (datetime.date.fromisoformat(expires) - today).days
except ValueError:
    expires, days_left = "", None
token = {
    "enabled": os.environ.get("TOKEN_SET") == "1" and (days_left is None or days_left >= 0),
    "expires": expires,
    "expiresSoon": days_left is not None and days_left <= int(os.environ["TOKEN_WARN_DAYS"]),
}
projects, previews = [], []
# GitHub's pull request list: the projects it could not be read for (nothing
# of theirs changes meanwhile), and the seconds between two readings while it
# is read without a token (0 with one).
unread, slow = [], 0
for name in sys.argv[1:]:
    try:
        with open(os.path.join(os.environ["ROOT"], name, ".index.json")) as f:
            part = json.load(f)
        projects.append({"name": part["name"], "label": part["label"], "logo": part["logo"], "logoHash": part.get("logoHash", ""), "looks": part["looks"]})
        previews += part["previews"]
        if os.path.exists(os.path.join(os.environ["ROOT"], name, ".unread")):
            unread.append(part["label"])
        try:
            with open(os.path.join(os.environ["ROOT"], name, ".cache", ".slow")) as f:
                slow = max(slow, int(f.read()))
        except (OSError, ValueError):
            pass
    except (OSError, ValueError, KeyError, TypeError):
        continue
# The last sync: this one, or the one the previous index named.
checked = os.environ.get("CHECKED_AT", "")
if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", checked):
    try:
        with open(os.path.join(os.environ["PUBLIC_DIR"], "index.json")) as f:
            checked = str(json.load(f).get("checkedAt") or "")
    except (OSError, ValueError, AttributeError):
        checked = ""
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", checked):
        checked = ""
try:
    every = int(os.environ.get("SYNC_EVERY", ""))
except ValueError:
    every = 30
# The ceiling reached: the preview that gives its place to the next ask.
last = None
try:
    with open(os.path.join(os.environ["ROOT"], ".last")) as f:
        name, number = f.read().split()
    last = {"project": name, "number": int(number)}
except (OSError, ValueError):
    pass
index = {
    "updatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "checkedAt": checked,
    "checkEvery": every,
    "slots": {"auto": int(os.environ["MAX_PREVIEWS"]), "max": int(os.environ["MAX_RUNNING"]), "last": last, "autoStart": os.environ["AUTO_START"]},
    # Seconds a preview stays awake after its last opening.
    "sleepAfter": int(os.environ["SLEEP_AFTER"]),
    "projects": projects,
    "previews": previews,
    "visual": [p for p in previews if p["visual"]],
    "mergeToken": token,
    "github": {"unread": unread, "every": slow},
}
tmp = os.path.join(os.environ["PUBLIC_DIR"], ".index.json.%d.tmp" % os.getpid())
with open(tmp, "w") as f:
    json.dump(index, f, ensure_ascii=False)
os.chmod(tmp, 0o644)
os.replace(tmp, os.path.join(os.environ["PUBLIC_DIR"], "index.json"))
