# One project's part of the index: its previews and the looks they can take.
import glob, hashlib, json, os, re, time
root, domain, repo = os.environ["PREVIEWS_DIR"], os.environ["DOMAIN"], os.environ["REPO"]
project, project_label = os.environ["PROJECT"], os.environ["LABEL"]
# The looks offered on the panel, in order: value and label.
looks = []
for pair in os.environ["LOOKS"].split(","):
    value, _, label = pair.partition("=")
    value, label = value.strip(), " ".join(label.split())[:20]
    if re.fullmatch(r"[a-z][a-z0-9-]{0,19}", value) and value not in [l["value"] for l in looks]:
        looks.append({"value": value, "label": label or value})
values = [l["value"] for l in looks]
default_look = os.environ["DEFAULT_LOOK"] if os.environ["DEFAULT_LOOK"] in values else (values or ["staging"])[0]
review_labels = set(os.environ["REVIEW_LABELS"].split(","))
try:
    with open(os.environ["META"]) as f:
        meta = json.load(f)
except (OSError, ValueError):
    meta = {}
try:
    with open(os.environ["BUILDS"]) as f:
        builds = json.load(f)
    if not isinstance(builds, dict):
        builds = {}
except (OSError, ValueError):
    builds = {}
def table(path):
    try:
        with open(path) as f:
            value = json.load(f)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}
# The phone app of pull request N in Expo Go (lib/expo.py), or None when the
# project has none. `none` (never published), `building`, `ready`, `cutting`,
# `cut` or `failed`; `url` whenever a version can be opened, even an older one.
expo_seen = table(os.path.join(root, ".expo.json"))
expo_asked = table(os.path.join(root, ".expo-asked.json"))
# A request GitHub shows no run for after this long is lost.
EXPO_LOST = 180
def expo_of(n, sha, own):
    if not os.environ.get("MOBILE_WORKFLOW"):
        return None
    seen = expo_seen.get(n) or {}
    said, run, ask = seen.get("said") or {}, seen.get("run") or {}, expo_asked.get(n) or {}
    answered, started, sent = said.get("at") or 0, run.get("at") or 0, ask.get("at") or 0
    # A push does not publish again what the owner cut: that run says nothing.
    if said.get("cut") and not run.get("ask"):
        run, started = {}, 0
    state, since = ("cut" if said.get("cut") else "ready" if said.get("url") else "none"), 0
    going = {"publish": "building", "cut": "cutting"}
    if ask and run.get("ask") != ask.get("id") and sent > max(started, answered):
        state, since = "failed", sent
        if ask.get("outcome") == "sent" and time.time() - sent < EXPO_LOST:
            state = going.get(ask.get("do"), "building")
    elif run and not run.get("over"):
        state, since = going.get(run.get("do"), "building"), started
    elif run.get("failed") and started > answered:
        state, since = "failed", started
    commit = str(said.get("commit") or "")
    return {
        "state": state,
        "url": str(said.get("url") or ""),
        "commit": commit,
        "behind": bool(commit and sha and not sha.startswith(commit)),
        # The app calls this preview, and not staging: it must be running.
        "needsPreview": said.get("server") == own,
        "since": iso(since) if since else "",
        "asked": str(ask.get("id") or ""),
    }
def read(path):
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return ""
def hash_of(folder, name):
    try:
        with open(os.path.join(os.environ["PUBLIC_DIR"], folder, name), "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()[:8]
    except OSError:
        return ""
def env(text, key):
    values = re.findall(r"^" + key + r"=(.*)$", text, re.M)
    return values[-1] if values else ""
def merge_state(d):
    try:
        with open(os.path.join(d, ".merge")) as f:
            m = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(m, dict):
        return None
    return {k: str(m.get(k, ""))[:40] for k in ("id", "outcome", "at")}
# The steps kept by open_pulls, checked again: text and an optional path.
def clean_steps(value):
    out = []
    for step in value if isinstance(value, list) else []:
        if not isinstance(step, dict):
            continue
        text = " ".join(str(step.get("text") or "").split())[:200]
        where = str(step.get("path") or "")
        if not re.fullmatch(r"/[A-Za-z0-9/_.~?=&%-]{0,100}", where):
            where = ""
        if text:
            out.append({"text": text, "path": where})
    return out[:8]
def iso(at):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at))
# How long a start takes here, in seconds, as the last ones did (`took` in
# bin/apercus); 0 when none was timed yet.
def took(action):
    value = read(os.path.join(root, ".took-" + action)).strip()
    return int(value) if re.fullmatch(r"[1-9][0-9]{0,4}", value) else 0
STEPS = ("images", "data", "site")
REASONS = ("config", "refused", "images", "data", "start", "health")
# Why a preview the owner opened does not run yet: its commit's images.
WAITS = ("building", "build-failed", "no-image")
previews = []
for d in glob.glob(os.path.join(root, "pr-*")):
    n = d.rsplit("pr-", 1)[1]
    if not re.fullmatch(r"[1-9][0-9]{0,5}", n) or not os.path.isdir(d):
        continue
    text = read(os.path.join(d, ".env"))
    version = env(text, "PREVIEW_VERSION")
    build = builds.get(n) if isinstance(builds.get(n), dict) else {}
    info = meta.get(n, {})
    # removing (its pull request is closed) > starting (being deployed or
    # woken) > asleep (stopped, its data kept; opened, it waits for its first
    # images or for a place) > up > failed (its last deploy) > starting
    # (nothing deployed yet).
    if os.path.exists(os.path.join(d, ".removing")):
        state = "removing"
    elif os.path.exists(os.path.join(d, ".deploying")):
        state = "starting"
    elif os.path.exists(os.path.join(d, ".asleep")):
        state = "asleep"
        if info.get("want") in ("on", "auto"):
            state = build["state"] if not version and build.get("state") in WAITS else "queued"
    else:
        state = "up" if version else ("failed" if read(os.path.join(d, ".failed")) else "starting")
    labels = info.get("labels", [])
    sha = str(info.get("sha") or "")
    # Woken as it is, or deployed again for a newer commit: what it does now,
    # else what its next start will do.
    since, action = "", "wake" if sha and version.endswith("-" + sha[:7]) else "deploy"
    if state == "starting":
        try:
            since = iso(os.stat(os.path.join(d, ".deploying")).st_mtime)
            action = read(os.path.join(d, ".deploying")).strip() or action
        except OSError:
            pass
    elif state == "building":
        since = str(build.get("since") or "")[:20]
    elif state == "failed":
        since = iso(os.stat(os.path.join(d, ".failed")).st_mtime)
    step = read(os.path.join(d, ".step")).strip()
    why = (read(os.path.join(d, ".failed")).split() + ["", ""])[1]
    review = not info.get("draft") and bool(review_labels & set(labels))
    # The commit under test: the pull request's head, when it is the one running.
    tested = sha if review and len(sha) == 40 and version.endswith("-" + sha[:7]) else ""
    thread = str(info.get("thread") or "")
    if not re.fullmatch(os.environ["THREAD_LINK_PATTERN"], thread):
        thread = ""
    previews.append({
        "project": project,
        "number": int(n),
        "label": project_label + " #" + n,
        "title": info.get("title") or "Pull request #" + n,
        "summary": str(info.get("summary") or "")[:200],
        "labels": labels,
        "visual": "visuel" in labels,
        "state": state,
        # A newer commit of a running preview whose images are being built.
        "updating": state == "up" and build.get("state") == "building",
        "since": since,
        # Where a full start is (a wake has no steps); why the last one failed.
        "step": step if state == "starting" and step in STEPS else "",
        "why": why if state == "failed" and why in REASONS else "",
        "run": str(build.get("run") or ""),
        # Seconds: its next start (or the one under way), and its images.
        "takes": took(action if action in ("wake", "deploy") else "deploy"),
        "buildTakes": build.get("takes") or 0,
        "version": version,
        "url": "https://%s-pr-%s.%s" % (project, n, domain),
        "pullUrl": "https://github.com/%s/pull/%s" % (repo, n),
        "review": review,
        "sha": tested,
        "threadUrl": thread,
        "steps": clean_steps(info.get("steps")),
        "merge": merge_state(d),
        "look": env(text, "PREVIEW_APP_ENVIRONMENT") or default_look,
        "autoSignIn": (env(text, "PREVIEW_AUTO_SIGN_IN") or "true") == "true",
        "reset": read(os.path.join(d, ".reset")).strip(),
    })
# Every other open pull request: no preview. Asked for, or due by itself, it
# waits for its images (being built, failed, none for this commit) or for a
# place (`queued`); else it is `idle`, until the owner starts it.
known = {p["number"] for p in previews}
for n, info in meta.items():
    if not re.fullmatch(r"[1-9][0-9]{0,5}", n) or int(n) in known or not isinstance(info, dict):
        continue
    build = builds.get(n) if isinstance(builds.get(n), dict) else {}
    wanted = info.get("want") in ("on", "auto")
    state = "idle"
    if wanted:
        state = build["state"] if build.get("state") in WAITS else "queued"
    labels = info.get("labels", [])
    thread = str(info.get("thread") or "")
    if not re.fullmatch(os.environ["THREAD_LINK_PATTERN"], thread):
        thread = ""
    previews.append({
        "project": project, "number": int(n), "label": project_label + " #" + n,
        "title": info.get("title") or "Pull request #" + n,
        "summary": str(info.get("summary") or "")[:200],
        "labels": labels, "visual": "visuel" in labels,
        "state": state, "updating": False, "since": str(build.get("since") or "")[:20] if wanted else "",
        "run": str(build.get("run") or ""), "takes": took("deploy"), "buildTakes": build.get("takes") or 0,
        "version": "", "url": "https://%s-pr-%s.%s" % (project, n, domain),
        "pullUrl": "https://github.com/%s/pull/%s" % (repo, n),
        "review": not info.get("draft") and bool(review_labels & set(labels)),
        "sha": "", "threadUrl": thread, "merge": None,
        "look": default_look, "autoSignIn": True, "reset": "",
    })
for p in previews:
    info = meta.get(str(p["number"]), {})
    # `on` or `off`: what the owner asked; `auto`: it starts by itself.
    p["want"] = info.get("want") if info.get("want") in ("on", "off", "auto") else ""
    p["expo"] = expo_of(str(p["number"]), str(info.get("sha") or ""), p["url"])
    # The picture of its site, if one was taken; its hash goes in its address.
    p["image"] = hash_of("images", "%s-pr-%d.jpg" % (project, p["number"])) if p["version"] else ""
    p["draft"] = info.get("draft") is True
    p["updated"] = info.get("updated") if isinstance(info.get("updated"), int) else 0
# Those with a preview first, then those that wait, then the rest.
waiting = ("queued",) + WAITS
previews.sort(key=lambda p: ((p["state"] in ("asleep", "idle")) * 2 + (p["state"] in waiting), not p["visual"], -p["number"]))
# Its hash goes in the logo's address: browsers keep an image, a new one shows
# at once.
logo_hash = hash_of("logos", os.environ["LOGO"]) if os.environ["LOGO"] else ""
part = {"name": project, "label": project_label, "logo": os.environ["LOGO"], "logoHash": logo_hash, "looks": looks, "previews": previews}
tmp = os.path.join(root, ".index.json.%d.tmp" % os.getpid())
with open(tmp, "w") as f:
    json.dump(part, f, ensure_ascii=False)
os.replace(tmp, os.path.join(root, ".index.json"))
