#!/usr/bin/env bash
# Checks are strings evaluated later by `check` (single quotes on purpose).
# shellcheck disable=SC2016,SC2034
# Tests the phone apps of the pull requests (lib/expo.py, read_expo and
# apply_expo of bin/apercus): what the index says of GitHub's comments and
# runs, and what is sent when the panel asks. No Docker, network or server.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT
srv=$work/srv
mkdir -p "$work/bin" "$work/pulls" "$work/runs" "$srv/public" "$srv/requests"

# No image exists: every pull request is listed, none has a preview.
printf '#!/usr/bin/env bash\n[[ $1 != manifest ]]\n' >"$work/bin/docker"
# Records the command line, the body and the config on stdin; answers $CODE.
cat >"$work/bin/curl" <<'SHIM'
#!/usr/bin/env bash
echo "$*" >>"$SENT/args"
grep -q 'Bearer test-token-0123' && echo token >>"$SENT/auth"
while (($#)); do
  if [[ $1 == --data-raw ]]; then echo "$2" >>"$SENT/body"; fi
  shift
done
cat "$SENT/code"
SHIM
chmod +x "$work/bin/"*
export SENT=$work PATH="$work/bin:$PATH" APERCUS_ROOT=$srv
export PREVIEW_PULLS_DIR=$work/pulls PREVIEW_RUNS_DIR=$work/runs PREVIEW_AUTO_START=none
export PREVIEW_GITHUB_RAW=$work/raw
echo 204 >"$work/code"
printf 'GITHUB_TOKEN=test-token-0123\n' >"$srv/github.env"

fails=0
check() {
  if eval "$2"; then echo "ok   - $1"; else
    echo "FAIL - $1"
    fails=$((fails + 1))
  fi
}
run() { "$here/../bin/apercus" "$@" >>"$work/log" 2>&1; }
expo() { # expo N FIELD
  python3 -c 'import json,sys; print(next(p["expo"] for p in json.load(open(sys.argv[1]))["previews"] if p["project"]=="capi" and p["number"]==int(sys.argv[2]))[sys.argv[3]])' "$srv/public/index.json" "$1" "$2"
}

# github JSON-LINES — the comments and runs GitHub lists, written in Python:
# C(n, minutes ago, commit, **changes) and R(minutes ago, **fields).
github() {
  python3 - "$work" "$1" <<'PY'
import datetime, json, sys
work, code = sys.argv[1:]
now = datetime.datetime.now(datetime.timezone.utc)
ago = lambda m: (now - datetime.timedelta(minutes=m)).strftime("%Y-%m-%dT%H:%M:%SZ")
sha = lambda n: ("%x" % n).rjust(7, "a") + "b" * 33
ID = "6a6abb04-faf4-4b92-8cde-3fb830de6766"
def C(n, m, commit=None, login="github-actions[bot]", kind="Bot", channel=None, host="u.expo.dev", server=None, cut=False, marker="<!-- capi-mobile-preview -->"):
    body = "%s\n**L'app sur l'iPhone**\n\n`exp://%s/%s?runtime-version=exposdk%%3A58.0.0&channel-name=pr-%s`\n\nCommit `%s`, serveur %s (Tailscale)." % (
        marker, host, ID, channel or n, (commit or sha(n))[:7], server or "https://capi-pr-%d.gbodin.cloud" % n)
    if cut:
        body = marker + "\n<!-- expo:cut -->\nCoupée."
    return {"issue_url": "https://api.github.com/repos/GregoireBDN/capi/issues/%d" % n, "user": {"login": login, "type": kind}, "updated_at": ago(m), "body": body}
def R(m, event="pull_request", n=0, title="x", status="completed", conclusion="success"):
    return {"event": event, "display_title": title, "head_sha": sha(n), "status": status, "conclusion": conclusion, "run_started_at": ago(m)}
def A(m, n, do, ask, **k):
    return R(m, "repository_dispatch", title="Expo pr-%d %s %s" % (n, do, ask), **k)
comments, runs, pulls = [], [], range(1, 20)
exec(code)
json.dump(comments, open(work + "/runs/capi-comments.json", "w"))
json.dump({"workflow_runs": runs}, open(work + "/runs/capi-mobile-runs.json", "w"))
json.dump({"workflow_runs": []}, open(work + "/runs/capi.json", "w"))
json.dump([{"number": n, "title": "T", "labels": [], "updated_at": ago(1), "head": {"sha": sha(n), "repo": {"full_name": "GregoireBDN/capi"}}} for n in pulls], open(work + "/pulls/capi.json", "w"))
json.dump([], open(work + "/pulls/temply.json", "w"))
PY
}
ask() { printf '{"expo": {"id": "%s", "do": "%s"}}' "$2" "$3" >"$srv/requests/capi-pr-$1.json"; }

echo "# what the index says of each pull request's app"
github '
comments = [
  C(1, 5), C(2, 5, commit="ccccccc"), C(3, 5, server="https://capi-staging.gbodin.cloud"), C(4, 5, cut=True),
  C(5, 5, login="someone", kind="User"), C(6, 5, channel=7), C(8, 5, host="evil.example"),
  C(9, 30), C(10, 30), C(11, 30, cut=True), C(13, 1),
]
runs = [
  R(1, n=9, status="in_progress", conclusion=None), R(2, n=10, conclusion="failure"),
  R(1, n=11, status="in_progress", conclusion=None), R(1, n=12, status="queued", conclusion=None),
  R(4, n=13, conclusion="failure"), A(1, 14, "publish", "aa1", status="in_progress", conclusion=None),
  A(1, 4, "cut", "aa2", status="in_progress", conclusion=None), R(1, "pull_request", n=15, title="Expo pr-16 cut zz", conclusion="cancelled"),
]'
run sync || true
check "published: its address and commit" '[[ $(expo 1 state) == ready && $(expo 1 url) == "exp://u.expo.dev/6a6abb04-faf4-4b92-8cde-3fb830de6766?runtime-version=exposdk%3A58.0.0&channel-name=pr-1" && $(expo 1 commit) == aaaaaa1 && $(expo 1 behind) == False && $(expo 1 needsPreview) == True ]]'
check "an older commit is told" '[[ $(expo 2 state) == ready && $(expo 2 behind) == True ]]'
check "one that talks to staging needs no preview" '[[ $(expo 3 needsPreview) == False ]]'
check "never published" '[[ $(expo 19 state) == none && -z $(expo 19 url) ]]'
check "someone else's comment, another channel or host: no address" '[[ $(expo 5 state) == none && $(expo 6 state) == none && $(expo 8 state) == none ]]'
check "a new version on its way keeps the address" '[[ $(expo 9 state) == building && -n $(expo 9 url) && -n $(expo 9 since) ]]'
check "a failed run" '[[ $(expo 10 state) == failed && -n $(expo 10 url) ]]'
check "a failure before the last answer is forgotten" '[[ $(expo 13 state) == ready ]]'
check "cut: a push says nothing" '[[ $(expo 11 state) == cut && -z $(expo 11 url) ]]'
check "runs asked from the panel are found by name" '[[ $(expo 14 state) == building && $(expo 4 state) == cutting ]]'
check "a pull request's title is not a run's name" '[[ $(expo 16 state) == none ]]'
check "Temply has nothing here, Capi's comment is not its own" '! grep -q temply-pr "$srv/public/index.json"'

echo "# asking from the panel"
ask 1 bb1 cut
run apply
check "sent once: the number, what to do and the id" '[[ $(cat "$work/body") == '"'"'{"event_type":"mobile-preview","client_payload":{"number":1,"do":"cut","id":"bb1"}}'"'"' ]] && grep -q "repos/GregoireBDN/capi/dispatches" "$work/args"'
check "at once on its way" '[[ $(expo 1 state) == cutting && $(expo 1 asked) == bb1 ]]'
run apply
check "never twice" '[[ $(wc -l <"$work/body") -eq 1 ]]'
check "the token only on stdin" '[[ $(cat "$work/auth") == token ]] && ! grep -rq test-token "$work/args" "$work/log" "$srv/public" "$srv/capi"'
check "nothing else is dropped or applied for it" '! grep -q "outside the allow-list" "$work/log"'
sed -i 's/"at": [0-9]*/"at": 1000/' "$srv/capi/.expo-asked.json"
run apply
check "GitHub answered since: back to what it says" '[[ $(expo 1 state) == ready ]]'
python3 - "$srv/capi/.expo-asked.json" <<'PY'
import json, sys, time
json.dump({"19": {"id": "cc1", "do": "publish", "outcome": "sent", "at": int(time.time()) - 200}}, open(sys.argv[1], "w"))
PY
rm "$srv/requests/capi-pr-1.json"
run apply
check "no run after three minutes: failed" '[[ $(expo 19 state) == failed ]]'
echo 403 >"$work/code"
ask 19 cc2 publish
run apply
check "refused by GitHub: failed" '[[ $(expo 19 state) == failed && $(expo 19 asked) == cc2 ]]'
for bad in '{"expo": {"id": "x;y", "do": "publish"}}' '{"expo": {"id": "dd", "do": "delete"}}' '{"expo": {"id": "dd", "do": "cut", "more": 1}}' '{"expo": "cut"}' '[]' 'no'; do
  echo "$bad" >"$srv/requests/capi-pr-18.json"
  run apply
done
ask 99 ee1 publish
run apply
check "an invalid request, or a closed pull request, sends nothing" '[[ $(wc -l <"$work/body") -eq 2 ]]'
: >"$srv/github.env"
echo 204 >"$work/code"
ask 17 ff1 publish
run apply
check "no token: nothing sent, failed" '[[ $(wc -l <"$work/body") -eq 2 && $(expo 17 state) == failed ]]'

echo "# GitHub lists the last comments only"
github 'comments, runs, pulls = [], [], range(3, 20)'
run sync || true
check "an app seen before is remembered, a closed one forgotten" '[[ $(expo 3 state) == ready ]] && ! grep -q "\"1\"" "$srv/capi/.expo.json"'

echo "# a project's logo follows its main branch"
logo() { python3 -c 'import json,sys; p=json.load(open(sys.argv[1]))["projects"][0]; print(p["logo"], p["logoHash"])' "$srv/public/index.json"; }
from=$work/raw/GregoireBDN/capi/main/apps/web/public/brand
mkdir -p "$from"
echo '<svg>1</svg>' >"$from/capi-icone.svg"
rm -f "$srv/capi/.logo-read"
run sync || true
first=$(logo)
check "read and served" '[[ $first == "capi.svg "???????? ]] && cmp -s "$from/capi-icone.svg" "$srv/public/logos/capi.svg"'
echo '<svg>2</svg>' >"$from/capi-icone.svg"
run sync || true
check "not asked again within ten minutes" '[[ $(logo) == "$first" ]]'
touch -d '11 minutes ago' "$srv/capi/.logo-read"
run sync || true
check "a new one shows, at a new address" '[[ $(logo) != "$first" ]] && cmp -s "$from/capi-icone.svg" "$srv/public/logos/capi.svg"'
echo '404: Not Found' >"$from/capi-icone.svg"
touch -d '11 minutes ago' "$srv/capi/.logo-read"
run sync || true
check "what is not an image keeps the previous one" 'grep -q 2 "$srv/public/logos/capi.svg"'

echo "# without a token: the links stay, five minutes apart"
unset PREVIEW_RUNS_DIR
cat >"$work/bin/curl" <<'SHIM'
#!/usr/bin/env bash
if [[ $* == *issues/comments* ]]; then echo "$*" >>"$SENT/reads"; fi
while (($#)); do if [[ $1 == -o ]]; then cp "$SENT/runs/capi-comments.json" "$2"; fi; if [[ $1 == -D ]]; then : >"$2"; fi; shift; done
echo 200
SHIM
github 'comments, pulls = [C(3, 1, commit="ddddddd")], range(3, 20)'
rm -f "$srv/capi/.cache/"*
run sync || true
run sync || true
check "read once for each project, the new commit told" '[[ $(grep -c "GregoireBDN/capi" "$work/reads") -eq 1 && $(expo 3 commit) == ddddddd ]]'

if ((fails)); then
  cat "$work/log"
  echo "$fails check(s) failed"
  exit 1
fi
echo "all phone app checks passed"
