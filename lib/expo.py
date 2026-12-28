# The phone app of the open pull requests, for one project (projects/<name>.conf's
# MOBILE_WORKFLOW). Three commands, on the files the engine names:
#
#   read      GitHub's comments and runs -> $OUT, what is published and what runs
#   asked     what the panel asks and was not sent yet: `<n> <id> <publish|cut>`
#   record N ID DO OUTCOME    what became of a request, in $ASKED
#
# The project's workflow says where its app is in a comment of the pull
# request (scripts/mobile-preview/ there). Only the comment GitHub Actions
# wrote counts, and only the parts that match in full: anyone can comment on a
# public repository.
import calendar, json, os, re, sys, time

MARKER = re.compile(r"<!-- (?:[a-z][a-z0-9]{0,19}-)?mobile-preview -->")
CUT = "<!-- expo:cut -->"
ADDRESS = re.compile(
    r"exp://u\.expo\.dev/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
    r"\?runtime-version=exposdk%3A[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}&channel-name=pr-([1-9][0-9]{0,5})(?![0-9A-Za-z_-])"
)
# The name the workflow gives a run asked from the panel.
ASKED_RUN = re.compile(r"Expo pr-([1-9][0-9]{0,5}) (publish|cut) ([0-9a-z]{1,32})")


def load(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def table(path):
    value = load(path)
    return value if isinstance(value, dict) else {}


def save(path, value):
    with open(path + ".tmp", "w") as f:
        json.dump(value, f)
    os.replace(path + ".tmp", path)


def moment(value):
    try:
        return calendar.timegm(time.strptime(str(value), "%Y-%m-%dT%H:%M:%SZ"))
    except ValueError:
        return 0


def published(comment):
    """`(number, what its comment says)`, or None for any other comment."""
    if not isinstance(comment, dict):
        return None
    user = comment.get("user") if isinstance(comment.get("user"), dict) else {}
    body = str(comment.get("body") or "")
    number = re.search(r"/issues/([1-9][0-9]{0,5})$", str(comment.get("issue_url") or ""))
    if user.get("login") != "github-actions[bot]" or user.get("type") != "Bot" or not number or not MARKER.match(body):
        return None
    n = number.group(1)
    said = {"url": "", "commit": "", "server": "", "cut": CUT in body, "at": moment(comment.get("updated_at"))}
    address = ADDRESS.search(body)
    if address and address.group(1) == n and not said["cut"]:
        commit = re.search(r"^Commit \x60([0-9a-f]{7})\x60, serveur (https://[a-z0-9.-]{1,100})(?= )", body, re.M)
        said["url"] = address.group(0)
        said["commit"] = commit.group(1) if commit else ""
        said["server"] = commit.group(2) if commit else ""
    return n, said


def read():
    meta = table(os.environ["META"])
    before = table(os.environ["OUT"])
    comments, runs = load(os.environ["COMMENTS"]), load(os.environ["RUNS"])
    runs = runs.get("workflow_runs") if isinstance(runs, dict) else None
    out = {}
    # A comment GitHub no longer lists (the last hundred only) is remembered.
    for n in meta:
        old = before.get(n) if isinstance(before.get(n), dict) else {}
        out[n] = {"said": old.get("said"), "run": old.get("run")}
    for comment in reversed(comments if isinstance(comments, list) else []):
        found = published(comment)
        if found and found[0] in out:
            out[found[0]]["said"] = found[1]
    # Newest first: each pull request's latest run.
    latest = {}
    for run in runs if isinstance(runs, list) else []:
        if not isinstance(run, dict):
            continue
        asked = ASKED_RUN.fullmatch(str(run.get("display_title") or ""))
        if run.get("event") == "repository_dispatch" and asked:
            numbers, do, ask = [asked.group(1)], asked.group(2), asked.group(3)
        elif run.get("event") == "pull_request":
            sha = run.get("head_sha")
            numbers, do, ask = [n for n in meta if sha and meta[n].get("sha") == sha], "publish", ""
        else:
            continue
        for n in numbers:
            latest.setdefault(n, {
                "do": do, "ask": ask,
                "over": run.get("status") == "completed",
                "failed": run.get("conclusion") in ("failure", "timed_out", "startup_failure"),
                "at": moment(run.get("run_started_at") or run.get("created_at")),
            })
    for n in out:
        out[n]["run"] = latest.get(n, out[n]["run"])
    save(os.environ["OUT"], out)


def asked():
    done = table(os.environ["ASKED"])
    for n in table(os.environ["META"]):
        try:
            with open(os.path.join(os.environ["REQUESTS_DIR"], "%s-pr-%s.json" % (os.environ["PROJECT"], n)), "rb") as f:
                raw = f.read(4097)
            ask = json.loads(raw).get("expo") if len(raw) <= 4096 else None
        except (OSError, ValueError, AttributeError):
            continue
        if not isinstance(ask, dict) or set(ask) != {"id", "do"} or ask["do"] not in ("publish", "cut"):
            continue
        if not isinstance(ask["id"], str) or not re.fullmatch(r"[0-9a-z]{1,32}", ask["id"]):
            continue
        if (done.get(n) or {}).get("id") != ask["id"]:
            print(n, ask["id"], ask["do"])


def record(n, ask, do, outcome):
    meta, done = table(os.environ["META"]), table(os.environ["ASKED"])
    # A closed pull request is forgotten.
    done = {k: v for k, v in done.items() if k in meta}
    done[n] = {"id": ask, "do": do, "outcome": outcome, "at": int(time.time())}
    save(os.environ["ASKED"], done)


if __name__ == "__main__":
    {"read": read, "asked": asked, "record": record}[sys.argv[1]](*sys.argv[2:])
