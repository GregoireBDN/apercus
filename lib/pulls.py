import datetime, json, os, re, sys
repo = os.environ["REPO"].lower()
meta = {}
limit = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=int(os.environ["MAX_AGE_DAYS"]))
rows = []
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
    if updated < limit or not re.fullmatch(r"[0-9a-f]{40}", sha):
        continue
    labels = [str(l.get("name", ""))[:50] for l in pr.get("labels") or [] if isinstance(l, dict)]
    visual = "visuel" in labels
    rows.append((visual, updated, int(pr["number"]), sha))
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
    }
tmp = os.environ["META"] + ".tmp"
with open(tmp, "w") as f:
    json.dump(meta, f)
os.replace(tmp, os.environ["META"])
for visual, updated, number, sha in sorted(rows, reverse=True):
    print(number, sha, int(visual), int(updated.timestamp()))
