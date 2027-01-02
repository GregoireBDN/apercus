import datetime, json, os, re, sys, time
repo = os.environ["REPO"].lower()
meta = {}
limit = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=int(os.environ["MAX_AGE_DAYS"]))
rows = []
review_labels = set(os.environ["REVIEW_LABELS"].split(","))
auto_start = os.environ["AUTO_START"]
# What the owner asked on the panel for pull request N: `on` or `off` and
# when, or nothing. « Ouvrir » is worth SLEEP_AFTER seconds: every opening
# starts them again, and without a new one the preview goes back to sleep.
awake_since = time.time() - int(os.environ["SLEEP_AFTER"])
def asked(number):
    try:
        with open(os.path.join(os.environ["REQUESTS_DIR"], "%s-pr-%d.json" % (os.environ["PROJECT"], number)), "rb") as f:
            raw = f.read(4097)
        ask = json.loads(raw).get("preview") if len(raw) <= 4096 else None
    except (OSError, ValueError, AttributeError):
        return "", 0
    if not isinstance(ask, dict) or ask.get("want") not in ("on", "off"):
        return "", 0
    at = ask.get("at")
    if not isinstance(at, int) or isinstance(at, bool) or not 0 < at < 2**40:
        return "", 0
    if ask["want"] == "on" and at <= awake_since:
        return "", 0
    return ask["want"], at
def heading_of(name):
    return re.compile(r"^##[ \t]*" + re.escape(name) + r"[ \t]*(?:\n|\Z)", re.M | re.I)
heading = heading_of(os.environ["TEST_HEADING"])
summary_heading = heading_of(os.environ["SUMMARY_HEADING"])
item = re.compile(r"^[ \t]*(?:[0-9]{1,2}[.)]|[-*+])[ \t]+(?:\[[ xX]\][ \t]+)?(.+)", re.M)
path = re.compile(r"^\x60(/[A-Za-z0-9/_.~?=&%-]{0,100})\x60[ \t]*")
# A section of the body, up to the next heading, comments dropped.
def section_of(body, start):
    section = body[start.end():]
    end = re.search(r"^#{1,2}[ \t]", section, re.M)
    return re.sub(r"<!--.*?(-->|$)", "", section[: end.start() if end else None], flags=re.S)
def plain(text):
    text = re.sub(r"<[^>]*>", "", text)
    return " ".join(re.sub(r"\*\*|__|\x60", "", text).split())
# The steps of the body's test section: list items, comments and HTML dropped,
# plain text; an optional leading path in backticks, kept apart.
def steps(body):
    start = heading.search(body)
    if not start:
        return []
    section = section_of(body, start)
    out = []
    for m in item.finditer(section):
        text = m.group(1).strip()
        link = path.match(text)
        where = link.group(1) if link else ""
        text = text[link.end():] if link else text
        text = plain(text)[:200]
        if text:
            out.append({"text": text, "path": where})
        if len(out) == 8:
            break
    return out
# The owner's name for it: the summary section's first line is a short title,
# the lines after it one sentence. Else the pull request's title without its
# conventional commit type (« feat(web): »).
def named(body, title):
    start = summary_heading.search(body)
    lines = [plain(re.sub(r"^[ \t]*(?:[-*+]|#+)[ \t]+", "", l)) for l in section_of(body, start).splitlines()] if start else []
    lines = [l for l in lines if l]
    if lines:
        return lines[0][:80], " ".join(lines[1:])[:200]
    short = re.sub(r"^[a-z]+(?:\([^)]{0,40}\))?!?:[ \t]*", "", title)
    return (short[:1].upper() + short[1:] or title)[:200], ""
try:
    pulls = json.load(sys.stdin)
except ValueError:
    sys.exit("the pull request list is not JSON")
for pr in pulls:
    head = pr.get("head") or {}
    if ((head.get("repo") or {}).get("full_name") or "").lower() != repo:
        continue
    updated = datetime.datetime.fromisoformat(pr["updated_at"].replace("Z", "+00:00"))
    sha = head.get("sha") or ""
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        continue
    labels = [str(l.get("name", ""))[:50] for l in pr.get("labels") or [] if isinstance(l, dict)]
    visual = "visuel" in labels
    # A preview runs when the owner opened it, or by itself for a recent pull
    # request (AUTO_START: none, those that wait for him, or all), until he
    # stops it.
    want, at = asked(int(pr["number"]))
    review = pr.get("draft") is not True and bool(review_labels & set(labels))
    if not want and updated >= limit and (auto_start == "all" or (auto_start == "review" and review)):
        want = "auto"
    if want in ("on", "auto"):
        rows.append((at if want == "on" else 0, visual, updated, int(pr["number"]), sha))
    # The Claude thread that opened it, from the attribution line of its body.
    link = re.search(r"\[project thread\]\((https://[^)\s]{1,300})\)", str(pr.get("body") or ""))
    thread = link.group(1) if link and re.fullmatch(os.environ["THREAD_LINK_PATTERN"], link.group(1)) else ""
    title, summary = named(str(pr.get("body") or ""), str(pr.get("title") or "")[:200])
    meta[str(int(pr["number"]))] = {
        "title": title,
        "summary": summary,
        "labels": labels[:10],
        "draft": pr.get("draft") is True,
        "sha": sha,
        "thread": thread,
        "steps": steps(str(pr.get("body") or "")),
        "want": want,
        "at": at,
        "updated": int(updated.timestamp()),
    }
# Written under a name of this run's own: a stop writes them beside a sync.
def write(path, text):
    tmp = "%s.%d.tmp" % (path, os.getpid())
    with open(tmp, "w") as f:
        f.write(text)
    os.replace(tmp, path)
write(os.environ["META"], json.dumps(meta))
# Every open pull request and what is wanted of it: `<number> <on|off|auto|-> <when>`.
write(os.environ["OPEN"], "".join("%s %s %d\n" % (n, info["want"] or "-", info["at"]) for n, info in meta.items()))
for at, visual, updated, number, sha in sorted(rows, reverse=True):
    print(number, sha, int(visual), int(updated.timestamp()), at)
