#!/usr/bin/env bash
# Checks are strings evaluated later by `check` (single quotes on purpose).
# shellcheck disable=SC2016,SC2034
# Tests bin/apercus against a fake `docker` on PATH and a file of pull requests
# instead of GitHub's API: no Docker, network or server needed. Needs Linux
# userland (flock, GNU date) and python3, e.g. CI or
#   docker run --rm -v "$PWD":/w -w /w python:3.12 bash test/test-engine.sh
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT
mkdir -p "$work/bin"

# Fake docker. `manifest inspect` succeeds for the tags listed in
# $FAKE_STATE/images; `compose` calls are recorded as `<project> <command>`
# in $FAKE_STATE/calls, fail when `<project> <command>` is listed in
# $FAKE_STATE/fail, and `config` prints the last compose file with
# ${PREVIEW_NUMBER} replaced from .env (enough for the alias checks); the
# MCP adapter is a service only with COMPOSE_PROFILES=remote-mcp, like the
# real profile. The host's images are the `repository:tag` lines of
# $FAKE_STATE/local: `compose pull` adds the preview's, `image ls REPO`
# lists those of REPO, `image rm` removes one (refused when it is listed in
# $FAKE_STATE/in-use, like an image a container uses) and is recorded in
# $FAKE_STATE/image-calls. `config --format json` (the compose policy, #918)
# prints $FAKE_STATE/policy.json, or no service, and records
# `<project> policy` in $FAKE_STATE/policy-calls.
cat >"$work/bin/docker" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
if [[ $1 == manifest ]]; then
  grep -qx -- "${3##*:}" "$FAKE_STATE/images" 2>/dev/null
  exit
fi
if [[ $1 == image && $2 == ls ]]; then
  grep -- "^${*: -1}:" "$FAKE_STATE/local" 2>/dev/null || true
  exit 0
fi
if [[ $1 == image && $2 == rm ]]; then
  echo "rm $3" >>"$FAKE_STATE/image-calls"
  if grep -qx -- "$3" "$FAKE_STATE/in-use" 2>/dev/null; then exit 1; fi
  grep -vx -- "$3" "$FAKE_STATE/local" >"$FAKE_STATE/local.tmp" || true
  mv -f "$FAKE_STATE/local.tmp" "$FAKE_STATE/local"
  exit 0
fi
if [[ $1 == volume && $2 == ls ]]; then
  cat "$FAKE_STATE/volumes" 2>/dev/null || true
  exit 0
fi
if [[ $1 == volume ]]; then
  echo "volume $*" >>"$FAKE_STATE/calls"
  exit 0
fi
if [[ $1 == rm || "$1 $2" == 'image inspect' ]]; then exit 0; fi
if [[ $1 == run ]]; then
  echo "$*" >>"$FAKE_STATE/browser"
  [[ $* != *apercus-picture* ]] || cat "$FAKE_STATE/picture" 2>/dev/null || true
  exit 0
fi
[[ $1 == compose ]] || { echo "fake docker: unexpected $*" >&2; exit 99; }
shift
project= files=() args=()
while (($#)); do
  case $1 in
    -p) project=$2; shift 2 ;;
    -f) files+=("$2"); shift 2 ;;
    --env-file) shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
cmd=${args[0]}
# Like compose: the files require CAPI_VERSION, from the environment
# (the panel's do not).
if ((${#files[@]})) && [[ $project != apercus-panel ]]; then
  version=${CAPI_VERSION:-${TEMPLY_VERSION:-}}
  if [[ -z $version ]]; then
    echo "required variable CAPI_VERSION is missing a value" >&2
    exit 1
  fi
fi
if [[ " ${args[*]} " == *" --format json "* ]]; then
  echo "$project policy" >>"$FAKE_STATE/policy-calls"
  cat "$FAKE_STATE/policy.json" 2>/dev/null || echo '{"services":{}}'
  exit 0
fi
if [[ $cmd == config ]]; then
  n=$(sed -n 's/^PREVIEW_NUMBER=//p' .env)
  if [[ ${args[1]:-} == --services ]]; then
    printf 'db\napi\nweb\n'
    if grep -qx 'COMPOSE_PROFILES=remote-mcp' .env; then echo capi-mcp; fi
  else
    # The override's `!override` replaces production's aliases: print it.
    sed "s/\${PREVIEW_NUMBER}/$n/g" "${files[-1]}"
  fi
  exit 0
fi
# What the index said while a preview was being removed or pulled.
if [[ $cmd == down || $cmd == pull ]]; then
  cp "$APERCUS_ROOT/public/index.json" "$FAKE_STATE/index-at-$cmd.json" 2>/dev/null || true
fi
[[ $cmd == run ]] && cmd="run ${args[*]: -1}"
if [[ $cmd == pull ]]; then
  printf "ghcr.io/gregoirebdn/${project%%-*}-%s:%s\\n" api "$version" web "$version" >>"$FAKE_STATE/local"
fi
echo "$project $cmd" >>"$FAKE_STATE/calls"
if grep -qx -- "$project $cmd" "$FAKE_STATE/fail" 2>/dev/null; then exit 1; fi
SHIM
chmod +x "$work/bin/docker"

# Fake tailscale: `whois --json <address>` prints $FAKE_STATE/whois/<address>,
# or fails like an unknown address. Every call is recorded.
cat >"$work/bin/tailscale" <<'SHIM'
#!/usr/bin/env bash
echo "tailscale $*" >>"$FAKE_STATE/tailscale"
[[ $1 == whois && $2 == --json ]] || exit 99
cat "$FAKE_STATE/whois/$3" 2>/dev/null
SHIM
chmod +x "$work/bin/tailscale"

# Fake curl, for GitHub's GraphQL API only (the pull request list comes from a
# file). It records the operation of each call in $FAKE_STATE/github, the
# command line in $FAKE_STATE/curl-args and whether the token came through
# the config on its standard input, and answers from $FAKE_STATE/gh-head (the
# pull request's head commit) and $FAKE_STATE/gh-enable (an error answer).
cat >"$work/bin/curl" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
echo "$*" >>"$FAKE_STATE/curl-args"
config=$(cat)
if [[ $config == 'url = '* ]]; then
  echo "$config" >>"$FAKE_STATE/pushed"
  if [[ $config == *gone* ]]; then printf 410; else printf 201; fi
  exit 0
fi
grep -q 'header = "Authorization: Bearer test-token-0123"' <<<"$config" && auth=token || auth=none
data=
for arg in "$@"; do [[ $arg == @* ]] && data=$(cat "${arg#@}"); done
case $data in
  *enablePullRequestAutoMerge*) op=enable ;;
  *mergePullRequest*) op=merge ;;
  *pullRequest\(number*) op=query ;;
  *) op=unknown ;;
esac
echo "$op $auth" >>"$FAKE_STATE/github"
case $op in
  query) printf '{"data":{"repository":{"pullRequest":{"id":"PR_node","headRefOid":"%s","state":"OPEN","isDraft":false}}}}' "$(cat "$FAKE_STATE/gh-head")" ;;
  enable) cat "$FAKE_STATE/gh-enable" 2>/dev/null || echo '{"data":{"enablePullRequestAutoMerge":{"clientMutationId":null}}}' ;;
  merge) echo '{"data":{"mergePullRequest":{"clientMutationId":null}}}' ;;
  *) exit 22 ;;
esac
SHIM
chmod +x "$work/bin/curl"

srv=$work/srv
state=$work/state
export PATH="$work/bin:$PATH" APERCUS_ROOT=$srv FAKE_STATE=$state
raw=$work/raw
panel=$(cd "$here/../panel" && pwd)
projects=$work/projects
mkdir -p "$work/pulls" "$work/runs"
export PREVIEW_GITHUB_RAW=$raw APERCUS_PROJECTS=$projects PREVIEW_COMPOSE_POLICY=$here/../lib/check-compose-policy.sh
# Every recent pull request starts by itself, but where a test says otherwise.
export PREVIEW_AUTO_START=all
export PREVIEW_PULLS_DIR=$work/pulls PREVIEW_RUNS_DIR=$work/runs HEALTH_RETRIES=2 HEALTH_INTERVAL=0

fails=0
check() {
  if eval "$2"; then
    echo "ok   - $1"
  else
    echo "FAIL - $1"
    fails=$((fails + 1))
  fi
}

reset() {
  rm -rf "${work:?}/srv" "${work:?}/state"
  mkdir -p "$srv/public" "$srv/requests" "$state" "$projects"
  rm -f "${projects:?}"/*
  cp "$here/../projects/capi.conf" "$here/../projects/capi.env" "$projects/"
  mkdir -p "$raw/GregoireBDN/capi/main"
  cp "$here"/fixtures/docker-compose.*.yml "$raw/GregoireBDN/capi/main/"
  : >"$state/calls"
  echo '{"workflow_runs": []}' >"$work/runs/capi.json"
}

sha() { printf '%040d' "$1" | tr 0 "${2:-a}"; }
ago() { date -u -d "$1 ago" +%Y-%m-%dT%H:%M:%SZ; }
# pulls 'number:minutes-ago[:repo[:sha letter[:label]]]' ...
pulls() {
  local spec n min repo letter label out=()
  for spec in "$@"; do
    IFS=: read -r n min repo letter label <<<"$spec"
    out+=("{\"number\":$n,\"title\":\"Title $n\",\"labels\":[${label:+{\"name\":\"$label\"\}}],\"updated_at\":\"$(ago "$min minutes")\",\"head\":{\"sha\":\"$(sha "$n" "${letter:-a}")\",\"repo\":{\"full_name\":\"${repo:-GregoireBDN/capi}\"}}}")
  done
  local joined
  joined=$(printf '%s,' "${out[@]}")
  echo "[${joined%,}]" >"$PREVIEW_PULLS_DIR/capi.json"
}
image() { echo "pr-$1-$(sha "$1" "${2:-a}" | cut -c1-7)" >>"$state/images"; }
calls() { cat "$state/calls"; }
run() { "$here/../bin/apercus" "$@" >"$work/out" 2>&1; local rc=$?; cat "$work/out" >>"$work/all"; return $rc; }

echo "# a pull request with its images gets a preview"
reset
pulls 12:5
image 12
run sync && rc=0 || rc=$?
check "sync succeeds" '[[ $rc -eq 0 ]]'
check "pull, migrate, seed, demo, up in order" '[[ "$(calls)" == "capi-pr-12 pull
capi-pr-12 run dist/database/migrate.js
capi-pr-12 run dist/database/seed.js
capi-pr-12 run --if-empty
capi-pr-12 up
capi-pr-12 exec" ]]'
check ".env has its own secrets and the version" 'grep -q "^CAPI_VERSION=pr-12-aaaaaaa$" "$srv/capi/pr-12/.env" && grep -q "^DB_VOLUME=capi-pr-12_db_data$" "$srv/capi/pr-12/.env" && grep -Eq "^JWT_SECRET=[0-9a-f]{64}$" "$srv/capi/pr-12/.env"'
check ".env is private" '[[ $(stat -c %a "$srv/capi/pr-12/.env") == 600 ]]'
check ".env has the API's database password" 'grep -Eq "^APP_DB_PASSWORD=[0-9a-f]{64}$" "$srv/capi/pr-12/.env"'
secret=$(grep JWT_SECRET "$srv/capi/pr-12/.env")

echo "# a picture of the site on its card"
shot=$srv/public/images/capi-pr-12.jpg
check "nothing recognisable: no picture, no failure" '[[ ! -e $shot ]] && grep -q "capi-pr-12: no picture" "$work/out"'
check "the browser has no right, no file and no way out" 'for word in "--cap-drop ALL" --read-only "no-new-privileges" "--network previews" "--memory 512m" "MAP \* caddy"; do grep -- "apercus-browser --rm" "$state/browser" | grep -q -- "$word" || exit 1; done; ! grep -qE -- "-v |--volume|--mount|docker.sock|--privileged" "$state/browser"'
: >"$state/browser"
run sync
check "once per version" '[[ ! -s $state/browser ]]'
{ printf '\xff\xd8'; head -c 9000 /dev/zero; } >"$state/picture"
rm "$srv/capi/pr-12/.picture"
run sync
check "taken: published, and named in the index" '[[ -s $shot && $(stat -c %a "$shot") == 644 ]] && grep -Eq "\"image\": \"[0-9a-f]{8}\"" "$srv/public/index.json"'

echo "# the owner's devices are told when a site is ready"
check "the key: private in the folder, its public half published" '[[ $(stat -c %a "$srv/push.pem") == 600 ]] && grep -Eq "\"key\": \"B[A-Za-z0-9_-]{86}\"" "$srv/public/push.json" && ! grep -rq "PRIVATE KEY" "$srv/public"'
device() { echo "{\"endpoint\": \"$2\"}" >"$srv/requests/push-$1.json"; }
device a https://web.push.apple.com/QAbc
device b https://fcm.googleapis.com/fcm/send/gone
device c https://evil.example/web.push.apple.com/x
device d 'https://web.push.apple.com/x\"\nurl = \"https://evil.example/'
run sync
check "nothing new: nobody is told" '[[ ! -e $state/pushed ]]'
pulls 12:5 13:4
image 13
run sync
check "ready: each known service once, no other address" '[[ $(grep -c "^url" "$state/pushed") == 2 ]] && ! grep -q evil "$state/pushed"'
check "a device gone is forgotten" '[[ -e $srv/requests/push-a.json && ! -e $srv/requests/push-b.json ]]'
check "what was ready is published, the token is not in a command line" 'grep -q "\"number\": 13, \"state\": \"up\"" "$srv/public/push.json" && ! grep -q vapid "$state/curl-args"'
check "signed by the key, for that service" 'python3 - "$state/pushed" "$srv/push.pem" <<"PY"
import base64, json, re, subprocess, sys, tempfile
line = re.search(r"apple.*\n.*vapid t=([^,]+), k=", open(sys.argv[1]).read())
head, claims, sign = line[1].split(".")
un = lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
assert json.loads(un(claims))["aud"] == "https://web.push.apple.com"
raw = un(sign)
assert len(raw) == 64
def part(b):
    b = b.lstrip(b"\0")
    b = b"\0" + b if b[0] > 127 else b
    return b"\x02" + bytes([len(b)]) + b
body = part(raw[:32]) + part(raw[32:])
pub = subprocess.run(["openssl", "pkey", "-in", sys.argv[2], "-pubout"], capture_output=True, check=True).stdout
with tempfile.NamedTemporaryFile() as p, tempfile.NamedTemporaryFile() as s:
    p.write(pub); p.flush(); s.write(b"\x30" + bytes([len(body)]) + body); s.flush()
    subprocess.run(["openssl", "dgst", "-sha256", "-verify", p.name, "-signature", s.name], input=(head + "." + claims).encode(), check=True, stdout=subprocess.DEVNULL)
PY'
: >"$state/pushed"
pulls 12:5 13:4:GregoireBDN/capi:b
image 13 b
run sync
check "a newer commit of a site already open tells nobody" '[[ ! -s $state/pushed ]]'
pulls 12:5
run sync
check "closed: its picture goes too" '[[ ! -e $srv/public/images/capi-pr-13.jpg ]]'

reset
pulls 12:5
image 12
run sync
secret=$(grep JWT_SECRET "$srv/capi/pr-12/.env")

echo "# the same commit again does nothing"
: >"$state/calls"
run sync
check "no call" '[[ -z "$(calls)" ]]'

echo "# a new commit is deployed, secrets kept"
pulls 12:1::b
image 12 b
run sync
check "deployed pr-12-bbbbbbb" 'grep -q "^CAPI_VERSION=pr-12-bbbbbbb$" "$srv/capi/pr-12/.env"'
check "same JWT secret" '[[ $(grep JWT_SECRET "$srv/capi/pr-12/.env") == "$secret" ]]'

echo "# a new commit still building keeps the running preview"
: >"$state/calls"
pulls 12:1::c
run sync
check "nothing removed or deployed" '[[ -z "$(calls)" ]] && [[ -d $srv/capi/pr-12 ]]'

echo "# forks, stale pull requests and pull requests without images get none"
reset
pulls 20:5:someone/capi 21:$((8 * 24 * 60)) 22:5
image 20
image 21
run sync
check "no deploy" '[[ -z "$(calls)" ]] && [[ ! -e $srv/capi/pr-20 && ! -e $srv/capi/pr-21 && ! -e $srv/capi/pr-22 ]]'

echo "# at most MAX_PREVIEWS, the most recently updated first"
reset
pulls 31:40 32:10 33:20 34:30
for n in 31 32 33 34; do image $n; done
run sync
check "32, 33, 34 deployed, not 31" '[[ -d $srv/capi/pr-32 && -d $srv/capi/pr-33 && -d $srv/capi/pr-34 && ! -e $srv/capi/pr-31 ]]'

echo "# a closed pull request's preview is removed, with its volume"
pulls 32:10 33:20
: >"$state/calls"
run sync
check "pr-34 down -v, directory gone" '[[ "$(calls)" == "capi-pr-34 down" ]] && [[ ! -e $srv/capi/pr-34 ]]'

echo "# remove by hand"
: >"$state/calls"
run remove capi 33
check "pr-33 removed" '[[ "$(calls)" == "capi-pr-33 down" ]] && [[ ! -e $srv/capi/pr-33 ]]'
check "refuses a name that is not a number" '! "$here/../bin/apercus" remove capi "../capi" >/dev/null 2>&1'

echo "# a failed deploy stops the preview and is not retried for that commit"
reset
pulls 40:5
image 40
echo "capi-pr-40 run dist/database/migrate.js" >"$state/fail"
run sync && rc=0 || rc=$?
check "sync fails" '[[ $rc -ne 0 ]]'
check "stopped, failure recorded" '[[ "$(tail -n 1 "$state/calls")" == "capi-pr-40 down" ]] && grep -qx pr-40-aaaaaaa "$srv/capi/pr-40/.failed"'
: >"$state/calls"
run sync
check "same commit not retried" '[[ -z "$(calls)" ]]'
check "the panel is told why" 'grep -q "\"why\": \"data\"" "$srv/public/index.json"'
touch -d '1 minute ago' "$srv/capi/pr-40/.failed"
echo "{\"preview\":{\"want\":\"on\",\"at\":$(date +%s)}}" >"$srv/requests/capi-pr-40.json"
run apply || true
check "asked again by the owner: tried again" 'calls | grep -q migrate.js'
: >"$state/calls"
run apply || true
check "once per ask" '! calls | grep -q migrate.js'
rm "$srv/requests/capi-pr-40.json"
rm "$state/fail"
pulls 40:1::b
image 40 b
run sync
check "next commit deployed, failure cleared" 'grep -q "^CAPI_VERSION=pr-40-bbbbbbb$" "$srv/capi/pr-40/.env" && [[ ! -e $srv/capi/pr-40/.failed ]]'

echo "# a stopped preview (failed deploy) is still removed when its pull request closes"
reset
pulls 40:5
image 40
echo "capi-pr-40 run dist/database/migrate.js" >"$state/fail"
run sync || true
rm "$state/fail"
pulls 41:5
: >"$state/calls"
run sync
check "pr-40 down -v despite its empty version" '[[ "$(calls)" == *"capi-pr-40 down"* ]] && [[ ! -e $srv/capi/pr-40 ]]'

echo "# a removal whose compose files fail still removes the volume"
reset
pulls 42:5
image 42
run sync
echo "capi-pr-42 down" >"$state/fail"
pulls 43:5
: >"$state/calls"
run sync || true
check "pr-42 removed by name, volume too" '[[ "$(calls)" == *"volume volume rm -f capi-pr-42_db_data"* ]] && [[ ! -e $srv/capi/pr-42 ]]'

echo "# a volume left without its preview is removed"
reset
pulls 44:5
image 44
printf 'capi-pr-44_db_data\ncapi-pr-611_db_data\nfinances_db_data\ncapi-pr-x_db_data\n' >"$state/volumes"
run sync
check "611's volume removed, 44 and the others kept" '[[ "$(calls)" == *"volume volume rm -f capi-pr-611_db_data"* ]] && [[ "$(calls)" != *"rm -f capi-pr-44_db_data"* && "$(calls)" != *finances_db_data* && "$(calls)" != *capi-pr-x* ]] && [[ -d $srv/capi/pr-44 ]]'

echo "# a preview never takes production's or staging's alias"
reset
pulls 50:5
image 50
sed -i 's/- capi-pr-${PREVIEW_NUMBER}-web/- capi-web/' "$raw/GregoireBDN/capi/main/docker-compose.preview.yml"
run sync && rc=0 || rc=$?
check "refused before any pull" '[[ $rc -ne 0 ]] && ! grep -q pull "$state/calls" && grep -q "web would answer as capi-web" "$work/out"'

echo "# a preview never joins production's network"
reset
pulls 51:5
image 51
run sync
check "on its own network, named in .env" 'grep -qx PREVIEW_NETWORK=previews "$srv/capi/pr-51/.env" && grep -q "pr-51 up" "$state/calls"'
reset
pulls 52:5
image 52
sed -i 's/name: ${PREVIEW_NETWORK:-previews}/name: proxy/' "$raw/GregoireBDN/capi/main/docker-compose.preview.yml"
run sync && rc=0 || rc=$?
check "refused before any pull when it names proxy" '[[ $rc -ne 0 ]] && ! grep -q pull "$state/calls" && grep -q "it would join the proxy network" "$work/out"'
reset
pulls 53:5
image 53
printf '  proxy:\n    external: true\n' >>"$raw/GregoireBDN/capi/main/docker-compose.preview.yml"
run sync && rc=0 || rc=$?
check "refused when it declares proxy" '[[ $rc -ne 0 ]] && ! grep -q pull "$state/calls" && grep -q "it would join the proxy network" "$work/out"'

echo "# pull requests labelled visuel take the slots first"
reset
pulls 71:5 72:40:::visuel 73:10 74:20
for n in 71 72 73 74; do image $n; done
run sync
check "72 (visuel), 71, 73 deployed, not 74" '[[ -d $srv/capi/pr-71 && -d $srv/capi/pr-72 && -d $srv/capi/pr-73 && ! -e $srv/capi/pr-74 ]]'
index() { python3 -I -c "import json,sys; d=json.load(open('$srv/public/index.json')); print($1)"; }
check "index: this sync's time and the timer's pause" '[[ $(index "d[\"checkEvery\"]") == 30 && $(index "d[\"checkedAt\"]") =~ ^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$ ]]'
cp "$srv/public/index.json" "$work/index-synced.json"
check "index lists the three, visual first, then the one that waits for a place" '[[ $(index "[(p[\"number\"], p[\"state\"]) for p in d[\"previews\"]]") == "[(72, '"'"'up'"'"'), (73, '"'"'up'"'"'), (71, '"'"'up'"'"'), (74, '"'"'queued'"'"')]" ]]'
check "index: visual list, title, address, settings" '[[ $(index "[(p[\"number\"], p[\"title\"], p[\"url\"], p[\"look\"], p[\"autoSignIn\"]) for p in d[\"visual\"]]") == "[(72, '"'"'Title 72'"'"', '"'"'https://capi-pr-72.gbodin.cloud'"'"', '"'"'local'"'"', True)]" ]]'
check "new previews: the Dév (local) look, demo sign-in on" 'grep -qx PREVIEW_APP_ENVIRONMENT=local "$srv/capi/pr-72/.env" && grep -qx PREVIEW_AUTO_SIGN_IN=true "$srv/capi/pr-72/.env"'

echo "# settings from the panel: allow-list only"
cp "$srv/capi/pr-72/.env" "$work/env-before"
# main's override changed since the deploy (a fix merged, no new commit here)
echo "# main's newer override" >>"$raw/GregoireBDN/capi/main/docker-compose.preview.yml"
cat >"$srv/requests/capi-pr-72.json" <<'JSON'
{"look": "local", "autoSignIn": false, "DATABASE_URL": "postgres://x@capi-db/finances", "look2": "x"}
JSON
: >"$state/calls"
run apply && rc=0 || rc=$?
check "apply succeeds" '[[ $rc -eq 0 ]]'
check "look and sign-in written" 'grep -qx PREVIEW_APP_ENVIRONMENT=local "$srv/capi/pr-72/.env" && grep -qx PREVIEW_AUTO_SIGN_IN=false "$srv/capi/pr-72/.env"'
check "nothing else in .env changed" '[[ "$(grep -v ^PREVIEW_ "$srv/capi/pr-72/.env")" == "$(grep -v ^PREVIEW_ "$work/env-before")" ]]'
check "api and web recreated, nothing else" '[[ "$(calls)" == "capi-pr-72 up" ]]'
check "main's compose files installed before recreating" 'cmp -s "$raw/GregoireBDN/capi/main/docker-compose.preview.yml" "$srv/capi/pr-72/docker-compose.preview.yml"'
check "unknown keys logged as a count only" 'grep -q "pr-72: ignored 2 setting(s)" "$work/out" && ! grep -q finances "$work/out"'
check "apply keeps the last sync's time" '[[ $(index "d[\"checkedAt\"]") == $(python3 -I -c "import json; print(json.load(open(\"$work/index-synced.json\"))[\"checkedAt\"])") ]]'
check "index shows the applied settings" '[[ $(index "[(p[\"look\"], p[\"autoSignIn\"]) for p in d[\"visual\"]]") == "[('"'"'local'"'"', False)]" ]]'
: >"$state/calls"
run apply
check "same settings again: no call" '[[ -z "$(calls)" ]]'
check "index: the looks offered, in order, with their labels" '[[ $(index "[(l[\"value\"], l[\"label\"]) for l in d[\"projects\"][0][\"looks\"]]") == "[('"'"'local'"'"', '"'"'Dév'"'"')]" ]]'
echo '{"look": "local"}' >"$srv/requests/capi-pr-72.json"
run apply
check "the local look (Dév) is allowed" 'grep -qx PREVIEW_APP_ENVIRONMENT=local "$srv/capi/pr-72/.env"'
echo '{"look": "staging", "autoSignIn": false}' >"$srv/requests/capi-pr-72.json"
run apply
echo '{"look": "staging"}' >"$srv/requests/capi-pr-73.json"
run apply
check "neither production nor staging is offered on a preview" 'grep -qx PREVIEW_APP_ENVIRONMENT=local "$srv/capi/pr-73/.env"'

echo "# a value outside the allow-list keeps the default"
echo '{"look": "prod-data", "autoSignIn": "yes"}' >"$srv/requests/capi-pr-73.json"
: >"$state/calls"
run apply
check "pr-73 untouched" '[[ -z "$(calls)" ]] && grep -qx PREVIEW_APP_ENVIRONMENT=local "$srv/capi/pr-73/.env"'
echo '[1, 2]' >"$srv/requests/capi-pr-73.json"
run apply && rc=0 || rc=$?
check "a request that is not an object changes nothing" '[[ $rc -eq 0 ]] && grep -qx PREVIEW_AUTO_SIGN_IN=true "$srv/capi/pr-73/.env"'

echo "# fresh demo data, once per request"
echo '{"reset": "a1b2c3"}' >"$srv/requests/capi-pr-71.json"
: >"$state/calls"
run apply
check "seed-demo --reset run" '[[ "$(calls)" == "capi-pr-71 run --reset" ]]'
: >"$state/calls"
run apply
check "not run again" '[[ -z "$(calls)" ]]'
echo '{"reset": "../../x"}' >"$srv/requests/capi-pr-71.json"
run apply
check "an invalid reset id is ignored" '[[ -z "$(calls)" ]]'

echo "# a removed preview loses its request"
run remove capi 71
check "request and index entry gone" '[[ ! -e $srv/requests/capi-pr-71.json ]] && [[ $(index "[p[\"number\"] for p in d[\"previews\"] if p[\"state\"] == \"up\"]") == "[72, 73]" ]]'

echo "# merge from the panel: who waits for review, the tested commit, the thread link"
reset
mkdir -p "$state/whois"
THREAD='https://claude.ai/code/project/chan_01Abc?thread=cmsg_01Def'
python3 -I - "$PREVIEW_PULLS_DIR/capi.json" "$(ago '5 minutes')" "$THREAD" <<'PY'
import json, sys
path, updated, thread = sys.argv[1:]
def pr(n, labels, body="", draft=False, title=None):
    return {"number": n, "title": title or "Title %d" % n, "labels": [{"name": l} for l in labels], "draft": draft,
            "body": body, "updated_at": updated,
            "head": {"sha": str(n) * 20, "repo": {"full_name": "GregoireBDN/capi"}}}
json.dump([
    pr(80, ["visuel"], "<!-- x -->\n_Requested by **G** · [project thread](%s)_\n\n## Summary\n\n- not a step\n\n## Aperçu\n\n<!-- un titre -->\n**Comptes** sur une ligne\nChaque compte <i>tient</i>\nsur une seule ligne.\n\n## À tester\n\n<!-- 1. a comment -->\n1. `/comptes` **Comptes** › touche un compte → la liste <b>tient</b>\n2. `javascript:x` Budget\n- [ ] Tout en bas\n\n## How tested\n\n1. pnpm test\n" % thread),
    pr(81, [], "[project thread](https://evil.example/?thread=x)", title="feat(web)!: show the month bar"),
    pr(82, ["à-valider"], "[project thread](%s\"><script>)" % thread, draft=True),
], open(path, "w"))
PY
# These pull requests' head commits: their number, 20 times.
head_of() { printf '%s' "$1$1$1$1$1$1$1$1$1$1$1$1$1$1$1$1$1$1$1$1"; }
SHA80=$(head_of 80)
for n in 80 81 82; do echo "pr-$n-$(head_of $n | cut -c1-7)" >>"$state/images"; done
(
  umask 077
  printf 'GITHUB_TOKEN=test-token-0123\nGITHUB_TOKEN_EXPIRES=%s\nPREVIEW_OWNER_LOGIN=owner@example.com\n' \
    "$(date -u -d '200 days' +%F)" >"$srv/github.env"
)
echo '{"UserProfile":{"LoginName":"owner@example.com"}}' >"$state/whois/100.101.102.103"
echo '{"UserProfile":{"LoginName":"friend@example.com"}}' >"$state/whois/100.101.102.104"
echo "$SHA80" >"$state/gh-head"
run sync
check "index: 80 waits for review, with its tested commit and thread" '[[ $(index "[(p[\"review\"], p[\"sha\"], p[\"threadUrl\"]) for p in d[\"previews\"] if p[\"number\"] == 80][0]") == "(True, '"'"'$SHA80'"'"', '"'"'$THREAD'"'"')" ]]'
check "index: 80's test steps, plain text, paths checked" '[[ $(index "[(s[\"text\"], s[\"path\"]) for p in d[\"previews\"] if p[\"number\"] == 80 for s in p[\"steps\"]]") == "[('"'"'Comptes › touche un compte → la liste tient'"'"', '"'"'/comptes'"'"'), ('"'"'javascript:x Budget'"'"', '"'"''"'"'), ('"'"'Tout en bas'"'"', '"'"''"'"')]" ]]'
check "index: 80's title and sentence from its Aperçu section" '[[ $(index "[(p[\"title\"], p[\"summary\"]) for p in d[\"previews\"] if p[\"number\"] == 80][0]") == "('"'"'Comptes sur une ligne'"'"', '"'"'Chaque compte tient sur une seule ligne.'"'"')" ]]'
check "index: no Aperçu section, the title without its commit type" '[[ $(index "[(p[\"title\"], p[\"summary\"]) for p in d[\"previews\"] if p[\"number\"] in (81, 82)]") == "[('"'"'Title 82'"'"', '"'"''"'"'), ('"'"'Show the month bar'"'"', '"'"''"'"')]" ]]'
check "index: no test section, no steps" '[[ $(index "[p[\"steps\"] for p in d[\"previews\"] if p[\"number\"] == 81][0]") == "[]" ]]'
check "index: 81 (no label) and 82 (draft) do not; bad links dropped" '[[ $(index "[(p[\"number\"], p[\"review\"], p[\"sha\"], p[\"threadUrl\"]) for p in d[\"previews\"] if p[\"number\"] != 80]") == "[(82, False, '"'"''"'"', '"'"''"'"'), (81, False, '"'"''"'"', '"'"''"'"')]" ]]'
check "index: merge token enabled, expiry far, never the token" '[[ $(index "(d[\"mergeToken\"][\"enabled\"], d[\"mergeToken\"][\"expiresSoon\"])") == "(True, False)" ]] && ! grep -q test-token "$srv/public/index.json"'
check "sync calls nothing on GitHub" '[[ ! -e $state/github ]]'

ask() { printf '{"look": "staging", "merge": {"id": "%s", "sha": "%s", "client": "%s"}}' "$2" "$3" "$4" >"$srv/requests/capi-pr-$1.json"; }
outcome() { python3 -I -c "import json; print(json.load(open('$srv/capi/pr-$1/.merge'))['outcome'])"; }
github() { cat "$state/github" 2>/dev/null; }
clear_github() { rm -f "$state/github" "$state/tailscale"; }

ask 80 m1 "$SHA80" 100.101.102.103
run apply
check "owner's merge: auto-merge asked, token on stdin" '[[ $(outcome 80) == asked && "$(github)" == "query token
enable token" ]]'
check "the card's answer is in the index" '[[ $(index "[p[\"merge\"][\"outcome\"] for p in d[\"previews\"] if p[\"number\"] == 80][0]") == asked ]]'
check "the token is in no command line, log or index" '! grep -rq test-token "$state/curl-args" "$work/all" "$srv/public" "$srv/capi/pr-80"'
check "the journal has the number and outcome only" 'grep -q "pr-80: merge asked" "$work/out" && ! grep -q -e 100.101 -e owner@ "$work/all"'
clear_github
run apply
check "same request again: not sent twice" '[[ -z "$(github)" ]]'

ask 80 m2 "$(head_of 79)" 100.101.102.103
run apply
check "another commit than the running one: refused, nothing sent" '[[ $(outcome 80) == new-commit && -z "$(github)" ]]'

ask 80 m3 "$SHA80" 100.101.102.103
head_of 99 >"$state/gh-head"
run apply
check "a push after the test: refused by the head check" '[[ $(outcome 80) == new-commit && "$(github)" == "query token" ]]'
echo "$SHA80" >"$state/gh-head"
clear_github

echo '{"errors":[{"message":"Pull request is in clean status"}]}' >"$state/gh-enable"
ask 80 m4 "$SHA80" 100.101.102.103
run apply
check "already mergeable: merged at once, bound to the commit" '[[ $(outcome 80) == merged && "$(github)" == "query token
enable token
merge token" ]]'
rm "$state/gh-enable"
clear_github

ask 80 m5 "$SHA80" 100.101.102.104
run apply
check "another tailnet login: refused, nothing sent" '[[ $(outcome 80) == refused && -z "$(github)" ]]'
clear_github
ask 80 m6 "$SHA80" 192.168.1.20
run apply
check "an address outside the tailnet: refused without whois" '[[ $(outcome 80) == refused && -z "$(github)" && ! -e $state/tailscale ]]'
printf '{"merge": {"id": "m7", "sha": "%s", "client": "100.101.102.103", "force": true}}' "$SHA80" >"$srv/requests/capi-pr-80.json"
run apply
check "an unknown key: refused, nothing sent" '[[ $(outcome 80) == refused && -z "$(github)" ]]'
ask 81 m8 "$(head_of 81)" 100.101.102.103
run apply
check "a pull request not waiting for review: refused" '[[ $(outcome 81) == refused && -z "$(github)" ]]'

sed -i '/^PREVIEW_OWNER_LOGIN=/d' "$srv/github.env"
ask 80 m9 "$SHA80" 100.101.102.103
run apply
check "no owner login set: refused (fail closed)" '[[ $(outcome 80) == refused && -z "$(github)" ]]'
echo 'PREVIEW_OWNER_LOGIN=owner@example.com' >>"$srv/github.env"
sed -i '/^GITHUB_TOKEN=/d' "$srv/github.env"
ask 80 m10 "$SHA80" 100.101.102.103
run apply
check "no token: refused, nothing sent" '[[ $(outcome 80) == no-token && -z "$(github)" ]]'
check "index: merge off without a token" '[[ $(index "d[\"mergeToken\"][\"enabled\"]") == False ]]'
printf 'GITHUB_TOKEN=test-token-0123\nGITHUB_TOKEN_EXPIRES=%s\n' "$(date -u -d '10 days' +%F)" >>"$srv/github.env"
run apply
check "index: expiry within a month shown" '[[ $(index "(d[\"mergeToken\"][\"enabled\"], d[\"mergeToken\"][\"expiresSoon\"])") == "(True, True)" ]]'

echo "# states: building, build failed, starting, updating, removing"
reset
# runs 'number:status[:conclusion[:sha letter]]' ...
runs() {
  local spec n status conclusion letter out=()
  for spec in "$@"; do
    IFS=: read -r n status conclusion letter <<<"$spec"
    out+=("{\"head_sha\":\"$(sha "$n" "${letter:-a}")\",\"status\":\"$status\",\"conclusion\":$([[ -n $conclusion ]] && echo "\"$conclusion\"" || echo null),\"run_started_at\":\"2026-11-29T08:00:00Z\",\"updated_at\":\"2026-11-29T08:05:00Z\"}")
  done
  local joined
  joined=$(printf '%s,' "${out[@]}")
  echo "{\"workflow_runs\":[${joined%,}]}" >"$work/runs/capi.json"
}
state_of() { index "{p[\"number\"]: p[\"state\"] for p in d[\"previews\"]}.get($1)"; }
pulls 81:5 82:6 83:7
image 81
runs 82:in_progress 83:completed:failure 80:completed:success
run sync
check "81 up, 82 building, 83 build failed" '[[ $(state_of 81) == up && $(state_of 82) == building && $(state_of 83) == build-failed ]]'
check "building has its start, no preview directory" '[[ $(index "[p[\"since\"] for p in d[\"previews\"] if p[\"number\"] == 82][0]") == 2026-11-29T08:00:00Z && ! -e $srv/capi/pr-82 ]]'
check "while pulling, 81 was starting" '[[ $(python3 -I -c "import json; print({p[\"number\"]: p[\"state\"] for p in json.load(open(\"$state/index-at-pull.json\"))[\"previews\"]}.get(81))") == starting ]]'
check "building says how long the last images took" '[[ $(index "[p[\"buildTakes\"] for p in d[\"previews\"] if p[\"number\"] == 82][0]") == 300 ]]'
check "while starting, its start is known" '[[ $(python3 -I -c "import json; print({p[\"number\"]: p[\"since\"] for p in json.load(open(\"$state/index-at-pull.json\"))[\"previews\"]}.get(81))") =~ ^20[0-9-]+T[0-9:]+Z$ ]]'
check "how long it took is kept for the next start" '[[ $(index "[p[\"takes\"] for p in d[\"previews\"] if p[\"number\"] == 82][0]") =~ ^[1-9] && -s $srv/capi/.took-deploy ]]'
check "no .deploying left" '[[ ! -e $srv/capi/pr-81/.deploying ]]'
pulls 81:1::b
runs 81:queued::b
run sync
check "81 still up, updating" '[[ $(state_of 81) == up && $(index "[p[\"updating\"] for p in d[\"previews\"] if p[\"number\"] == 81]") == "[True]" ]]'
pulls 82:6
runs
run sync
check "while removing, 81 was removing" '[[ $(python3 -I -c "import json; print({p[\"number\"]: p[\"state\"] for p in json.load(open(\"$state/index-at-down.json\"))[\"previews\"]}.get(81))") == removing ]]'
check "then gone; a finished build without images says so" '[[ $(index "[(p[\"number\"], p[\"state\"]) for p in d[\"previews\"]]") == "[(82, '"'"'no-image'"'"')]" ]]'

echo "# previews on demand: only what waits for the owner starts by itself"
reset
ask() { echo "{\"preview\": {\"want\": \"$2\", \"at\": $3}}" >"$srv/requests/capi-pr-$1.json"; }
wants() { index "[(p[\"number\"], p[\"state\"], p[\"want\"]) for p in sorted(d[\"previews\"], key=lambda p: p[\"number\"])]"; }
mkdir -p "$srv/requests"
NOW=$(date +%s)
pulls 101:5 102:6:::à-valider 103:20000
for n in 101 102 103 104 105 106 107; do image $n; done
PREVIEW_AUTO_START=review run sync
check "102 (à valider) is up; 101 and the old 103 are listed, idle" '[[ $(wants) == "[(101, '"'"'idle'"'"', '"'"''"'"'), (102, '"'"'up'"'"', '"'"'auto'"'"'), (103, '"'"'idle'"'"', '"'"''"'"')]" ]]'
check "index: three by themselves, six in all" '[[ $(index "(d[\"slots\"][\"auto\"], d[\"slots\"][\"max\"], d[\"slots\"][\"last\"])") == "(3, 6, None)" ]]'
ask 101 on $((NOW - 6000))
ask 103 on $((NOW - 5000))
PREVIEW_AUTO_START=review run sync
check "asked on the panel: 101 and the old 103 start" '[[ $(wants) == "[(101, '"'"'up'"'"', '"'"'on'"'"'), (102, '"'"'up'"'"', '"'"'auto'"'"'), (103, '"'"'up'"'"', '"'"'on'"'"')]" ]]'
check "the ask is no unknown setting" '! grep -q "ignored" "$work/out"'
pulls 101:5 102:6:::à-valider 103:20000 104:1 105:2:::à-valider
ask 104 on $((NOW - 4000))
: >"$state/calls"
PREVIEW_AUTO_START=review run sync
check "a fourth asked goes past three; 102 stays; 105 waits for a place" '[[ $(wants) == "[(101, '"'"'up'"'"', '"'"'on'"'"'), (102, '"'"'up'"'"', '"'"'auto'"'"'), (103, '"'"'up'"'"', '"'"'on'"'"'), (104, '"'"'up'"'"', '"'"'on'"'"'), (105, '"'"'queued'"'"', '"'"'auto'"'"')]" ]] && ! grep -q down "$state/calls"'
ask 102 off $((NOW - 3000))
PREVIEW_AUTO_START=review run sync
check "stopped on the panel: 102 sleeps and stays so, its data kept" '[[ $(index "[(p[\"state\"], p[\"want\"]) for p in d[\"previews\"] if p[\"number\"] == 102]") == "[('"'"'asleep'"'"', '"'"'off'"'"')]" && -d $srv/capi/pr-102 ]] && grep -qx "capi-pr-102 stop" "$state/calls" && ! grep -q "capi-pr-102 down" "$state/calls"'
check "still three asked running: 105 keeps waiting" '[[ $(index "[p[\"state\"] for p in d[\"previews\"] if p[\"number\"] == 105]") == "['"'"'queued'"'"']" ]]'
ask 104 off $((NOW - 2000))
PREVIEW_AUTO_START=review run sync
check "a place freed: 105 starts by itself" '[[ $(index "[p[\"state\"] for p in d[\"previews\"] if p[\"number\"] == 105]") == "['"'"'up'"'"']" && -e $srv/capi/pr-104/.asleep ]]'
pulls 101:5 103:20000 105:2:::à-valider 106:1 107:1
ask 106 on $((NOW - 1000))
ask 107 on $((NOW - 500))
MAX_RUNNING=4 PREVIEW_AUTO_START=review run sync
check "the ceiling: the asked ones first, what started by itself gives its place" '[[ $(wants) == "[(101, '"'"'up'"'"', '"'"'on'"'"'), (103, '"'"'up'"'"', '"'"'on'"'"'), (105, '"'"'queued'"'"', '"'"'auto'"'"'), (106, '"'"'up'"'"', '"'"'on'"'"'), (107, '"'"'up'"'"', '"'"'on'"'"')]" ]]'
check "index: the oldest ask is the next to give its place" '[[ $(index "d[\"slots\"][\"last\"]") == "{'"'"'project'"'"': '"'"'capi'"'"', '"'"'number'"'"': 101}" ]]'
echo '{"preview": {"want": "on", "at": "soon"}}' >"$srv/requests/capi-pr-105.json"
ask 107 maybe 8000
MAX_RUNNING=4 PREVIEW_AUTO_START=review run sync
check "an ask that is not on or off with its time asks nothing" '[[ $(index "[(p[\"number\"], p[\"want\"]) for p in d[\"previews\"] if p[\"number\"] in (105, 107)]") == "[(105, '"'"'auto'"'"'), (107, '"'"''"'"')]" && -e $srv/capi/pr-107/.asleep ]]'

echo "# asleep by default: a preview runs only when the owner opens it"
reset
export PREVIEW_AUTO_START=none
settled() { grep -v " exec" "$state/calls" | tr '\n' ' '; }
pulls 110:5:::visuel 111:5
image 110
image 111
run sync
check "even one to validate waits for him" '[[ $(state_of 110) == idle && $(state_of 111) == idle && -z "$(calls)" ]]'
check "index: nothing starts by itself, two hours awake" '[[ $(index "(d[\"slots\"][\"autoStart\"], d[\"sleepAfter\"])") == "('"'"'none'"'"', 7200)" ]]'
ask 110 on "$(date +%s)"
run apply
check "opened: apply deploys it, without waiting for the timer" '[[ $(state_of 110) == up ]] && grep -qx "capi-pr-110 pull" "$state/calls"'
: >"$state/calls"
run apply
check "opened again while it runs: nothing to do" '[[ -z "$(calls)" ]]'
ask 110 off "$(date +%s)"
run apply
check "stopped: apply only stops its containers" '[[ $(state_of 110) == asleep && "$(settled)" == "capi-pr-110 stop " ]]'
check "its commit stays known: it can be merged as it was tested" '[[ $(index "[p[\"sha\"] for p in d[\"previews\"] if p[\"number\"] == 110][0]") == "$(sha 110)" ]]'
run sync
run sync
check "it sleeps on, its images kept" '[[ $(state_of 110) == asleep && "$(settled)" == "capi-pr-110 stop " ]] && grep -q "capi-api:pr-110-aaaaaaa" "$state/local"'
echo "{\"autoSignIn\": false, \"preview\": {\"want\": \"on\", \"at\": $(date +%s)}}" >"$srv/requests/capi-pr-110.json"
: >"$state/calls"
run apply
check "opened again: only started, on the settings asked meanwhile" '[[ $(state_of 110) == up && "$(settled)" == "capi-pr-110 up " ]] && grep -qx PREVIEW_AUTO_SIGN_IN=false "$srv/capi/pr-110/.env"'
: >"$state/calls"
ask 110 on $(($(date +%s) - 7300))
run sync
check "two hours after the last opening it goes to sleep" '[[ $(state_of 110) == asleep && "$(settled)" == "capi-pr-110 stop " && $(index "[p[\"want\"] for p in d[\"previews\"] if p[\"number\"] == 110]") == "['"'"''"'"']" ]]'

echo "# asleep, then a new commit, a wake that fails, a closed pull request"
pulls 110:1::b:visuel 111:5
: >"$state/calls"
run sync
check "a new commit does not wake it" '[[ $(state_of 110) == asleep && -z "$(calls)" ]]'
ask 110 on "$(date +%s)"
run apply
check "opened before the new images: the version it had" '[[ $(state_of 110) == up && "$(settled)" == "capi-pr-110 up " ]]'
image 110 b
ask 110 off "$(date +%s)"
run apply
ask 110 on "$(date +%s)"
: >"$state/calls"
run apply
check "opened with them: the new version, its data migrated, not seeded again" 'grep -qx CAPI_VERSION=pr-110-bbbbbbb "$srv/capi/pr-110/.env" && grep -q "run dist/database/migrate.js" "$state/calls" && ! grep -q -e --reset -e down "$state/calls" && [[ $(state_of 110) == up ]]'
ask 110 off "$(date +%s)"
run apply
ask 110 on "$(date +%s)"
echo "capi-pr-110 up" >"$state/fail"
: >"$state/calls"
run apply || true
check "one that does not come back is deployed again, then says it failed" '[[ $(state_of 110) == failed ]] && grep -qx "capi-pr-110 pull" "$state/calls"'
rm "$state/fail"
ask 110 off "$(date +%s)"
run apply
check "a failed one stopped: asleep, its failure forgotten" '[[ $(state_of 110) == asleep && ! -e $srv/capi/pr-110/.failed ]]'
ask 110 on "$(date +%s)"
run apply
check "opened again: tried again" '[[ $(state_of 110) == up ]]'
ask 110 off "$(date +%s)"
run apply
pulls 111:5
: >"$state/calls"
run sync
check "its pull request closed: all of it goes, asleep or not" '[[ "$(calls)" == "capi-pr-110 down" && ! -e $srv/capi/pr-110 && ! -e $srv/requests/capi-pr-110.json ]] && ! grep -q "pr-110-" "$state/local"'

echo "# a stop waits for nobody"
ask 111 on "$(date +%s)"
run apply
ask 111 off "$(date +%s)"
: >"$state/calls"
(
  flock 9
  sleep 4
) 9>"$srv/.lock" &
"$here/../bin/apercus" apply >/dev/null 2>&1 &
sleep 2
check "stopped while another run holds the lock" '[[ $(state_of 111) == asleep && "$(settled)" == "capi-pr-111 stop " ]]'
wait
: >"$srv/capi/pr-111/.deploying"
rm "$srv/capi/pr-111/.asleep"
: >"$state/calls"
PREVIEW_APPLY_WAIT=0 flock "$srv/.lock" "$here/../bin/apercus" apply >/dev/null 2>&1 || true
check "but never one that is being deployed" '[[ -z "$(calls)" ]]'
export PREVIEW_AUTO_START=all

echo "# images no preview runs are removed from the host"
reset
pulls 90:5 91:5
image 90
image 91
run sync
local_images() { sort "$state/local" 2>/dev/null | tr '\n' ' '; }
check "the running previews' images are kept" '[[ "$(local_images)" == "ghcr.io/gregoirebdn/capi-api:pr-90-aaaaaaa ghcr.io/gregoirebdn/capi-api:pr-91-aaaaaaa ghcr.io/gregoirebdn/capi-web:pr-90-aaaaaaa ghcr.io/gregoirebdn/capi-web:pr-91-aaaaaaa " ]]'
# Left from before: a closed pull request's, staging's, production's, another
# repository's and one a container still uses.
cat >>"$state/local" <<'EOF2'
ghcr.io/gregoirebdn/capi-api:pr-7-1234567
ghcr.io/gregoirebdn/capi-web:pr-7-1234567
ghcr.io/gregoirebdn/capi-api:sha-1234567
ghcr.io/gregoirebdn/capi-web:v0.3.1
ghcr.io/gregoirebdn/other-app:pr-7-1234567
ghcr.io/gregoirebdn/capi-api:pr-8-7654321
EOF2
echo ghcr.io/gregoirebdn/capi-api:pr-8-7654321 >"$state/in-use"
pulls 90:1::b 91:5
image 90 b
run sync
check "an older commit's, a closed pull request's images go" '! grep -Eq "pr-90-aaaaaaa|pr-7-" <(grep capi- "$state/local")'
check "the new commit's and the other preview's stay" '[[ $(grep -Ec "capi-(api|web):pr-(90-bbbbbbb|91-aaaaaaa)$" "$state/local") == 4 ]]'
check "staging, production and another repository untouched" 'grep -qx ghcr.io/gregoirebdn/capi-api:sha-1234567 "$state/local" && grep -qx ghcr.io/gregoirebdn/capi-web:v0.3.1 "$state/local" && grep -qx ghcr.io/gregoirebdn/other-app:pr-7-1234567 "$state/local"'
check "never asked to remove them" '! grep -Eq "sha-|v0\.3\.1|other-app" "$state/image-calls"'
check "one still in use is kept and said" 'grep -qx ghcr.io/gregoirebdn/capi-api:pr-8-7654321 "$state/local" && grep -q "could not remove 1 preview image" "$work/out"'
pulls 91:5
run sync
check "a closed preview's images go with it" '! grep -q "pr-90-" "$state/local" && [[ ! -e $srv/capi/pr-90 ]]'
check "the log counts them, never more" 'grep -q "removed 2 preview image(s)" "$work/out"'
: >"$state/image-calls"
run sync
check "nothing left to remove: only the image in use is tried" '[[ "$(cat "$state/image-calls")" == "rm ghcr.io/gregoirebdn/capi-api:pr-8-7654321" ]]'
mkdir -p "$srv/capi/pr-91"
run remove capi 91
check "remove N takes its images too" '! grep -q "pr-91-" "$state/local"'

echo "# the GitHub API failing changes nothing"
reset
mkdir -p "$srv/capi/pr-60"
echo "not json" >"$PREVIEW_PULLS_DIR/capi.json"
run sync && rc=0 || rc=$?
check "fails, preview kept" '[[ $rc -ne 0 && -d $srv/capi/pr-60 && -z "$(calls)" ]]'

echo "# the compose policy refuses a preview's configuration before any pull"
reset
pulls 12:5
image 12
privileged='{"services":{"api":{"privileged":true,"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"]}}}'
echo "$privileged" >"$state/policy.json"
run sync || true
check "checked as capi-pr-12" 'grep -qx "capi-pr-12 policy" "$state/policy-calls"'
check "nothing pulled or started" '! grep -Eq "capi-pr-12 (pull|run|up)" "$state/calls"'
check "says why" 'grep -q "compose policy: refused, service api: privileged" "$work/out" && grep -q "pr-12: refused by the compose policy" "$work/out"'

echo "# the settings panel starts only with a configuration the policy accepts"
reset
pulls
printf 'PANEL_UID=1000\nPANEL_GID=1000\n' >"$srv/panel.env"
run sync || true
check "panel checked and started" 'grep -qx "apercus-panel policy" "$state/policy-calls" && grep -qx "apercus-panel up" "$state/calls"'
: >"$state/calls"
echo '{"services":{"panel":{"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],"volumes":[{"type":"bind","source":"/srv/capi/.env","target":"/e"}]}}}' >"$state/policy.json"
run sync || true
check "panel with another bind mount not started" '! grep -q "apercus-panel up" "$state/calls" && grep -q "panel: refused by the compose policy" "$work/out"'
echo '{"services":{"panel":{"cap_drop":["ALL"],"security_opt":["no-new-privileges:true"],"volumes":[{"type":"bind","source":"'"$panel"'/server.mjs","target":"/app/server.mjs"},{"type":"bind","source":"'"$srv"'/requests","target":"/data/requests"}]}}}' >"$state/policy.json"
run sync || true
check "panel with its own files started" 'grep -qx "apercus-panel up" "$state/calls"'

echo "# two projects on the same server"
# A second project, set up like the first one.
second() {
  sed -e 's/LABEL=Capi/LABEL=Temply/' -e 's/capi/temply/g' -e "s/^VERSION_VARS=.*/VERSION_VARS=TEMPLY_VERSION/" \
    "$projects/capi.conf" >"$projects/temply.conf"
  sed 's/=capi/=temply/' "$projects/capi.env" >"$projects/temply.env"
  mkdir -p "$raw/GregoireBDN/temply/main"
  for f in prod preview; do
    sed 's/capi/temply/g; s/CAPI/TEMPLY/g' "$raw/GregoireBDN/capi/main/docker-compose.$f.yml" \
      >"$raw/GregoireBDN/temply/main/docker-compose.$f.yml"
  done
  echo '{"workflow_runs": []}' >"$work/runs/temply.json"
}
# shellcheck disable=SC2001 # a pattern with groups
# pulls_of PROJECT spec... — pull requests of that project.
pulls_of() {
  local project=$1 spec out=()
  shift
  for spec in "$@"; do out+=("$(sed "s#^\([0-9]*:[0-9]*\):*#\1:GregoireBDN/$project:#" <<<"$spec")"); done
  cp "$PREVIEW_PULLS_DIR/capi.json" "$work/pulls-kept.json" 2>/dev/null || true
  pulls "${out[@]}"
  if [[ $project != capi ]]; then
    mv "$PREVIEW_PULLS_DIR/capi.json" "$PREVIEW_PULLS_DIR/$project.json"
    cp "$work/pulls-kept.json" "$PREVIEW_PULLS_DIR/capi.json"
  fi
}
reset
second
pulls_of capi 12:1 13:2 14:3
pulls_of temply 12:60
for n in 12 13 14; do image $n; done
run sync && rc=0 || rc=$?
check "each gets a slot first, 3 in all: capi 12 and 13, temply 12" '[[ $rc -eq 0 && -d $srv/capi/pr-12 && -d $srv/capi/pr-13 && -d $srv/temply/pr-12 && ! -e $srv/capi/pr-14 ]]'
check "the same number twice: two stacks, two addresses" '[[ $(index "sorted(p[\"url\"] for p in d[\"previews\"] if p[\"number\"] == 12)") == "['"'"'https://capi-pr-12.gbodin.cloud'"'"', '"'"'https://temply-pr-12.gbodin.cloud'"'"']" ]]'
check "their own settings: version variable, volume" 'grep -qx TEMPLY_VERSION=pr-12-aaaaaaa "$srv/temply/pr-12/.env" && grep -qx DB_VOLUME=temply-pr-12_db_data "$srv/temply/pr-12/.env" && ! grep -q CAPI "$srv/temply/pr-12/.env"'
check "index: the projects, and each preview's" '[[ $(index "[(p[\"name\"], p[\"label\"]) for p in d[\"projects\"]]") == "[('"'"'capi'"'"', '"'"'Capi'"'"'), ('"'"'temply'"'"', '"'"'Temply'"'"')]" && $(index "[p[\"label\"] for p in d[\"previews\"]][-1]") == "Temply #12" ]]'
check "each project's images kept, whatever the other runs" '[[ $(grep -c "temply-.*:pr-12-aaaaaaa" "$state/local") == 2 && $(grep -c "capi-.*:pr-1[23]-aaaaaaa" "$state/local") == 4 ]]'

echo '<svg xmlns="http://www.w3.org/2000/svg"/>' >"$projects/capi.svg"
run apply
check "a project's logo is published, none for the other" '[[ $(index "[p[\"logo\"] for p in d[\"projects\"]]") == "['"'"'capi.svg'"'"', '"'"''"'"']" ]] && cmp -s "$projects/capi.svg" "$srv/public/logos/capi.svg"'

echo '{"autoSignIn": false}' >"$srv/requests/temply-pr-12.json"
: >"$state/calls"
run apply
check "a setting reaches its project only" '[[ "$(calls)" == "temply-pr-12 up" ]] && grep -qx PREVIEW_AUTO_SIGN_IN=true "$srv/capi/pr-12/.env"'

: >"$state/calls"
pulls_of capi 13:2 14:3
run sync
check "capi 12 closed: capi 14 takes the slot, temply 12 untouched" '[[ -d $srv/capi/pr-14 && ! -e $srv/capi/pr-12 && -d $srv/temply/pr-12 ]] && ! grep -q temply "$state/calls"'

echo "# more projects than slots, GitHub silent for one, a project removed"
echo "not json" >"$PREVIEW_PULLS_DIR/capi.json"
pulls_of temply 12:60 15:1
image 15
: >"$state/calls"
run sync && rc=0 || rc=$?
check "capi unreadable: its two stay and count, temply goes on with one" '[[ $rc -ne 0 && -d $srv/capi/pr-13 && -d $srv/capi/pr-14 && -d $srv/temply/pr-15 && -e $srv/temply/pr-12/.asleep ]] && ! grep -q "^capi" "$state/calls"'
pulls_of capi 13:2 14:3
rm "$projects/temply.conf"
printf 'temply-pr-15_db_data\ntemply-pr-15_documents\ncapi-pr-13_db_data\n' >"$state/volumes"
: >"$state/calls"
run sync
check "a project whose file is gone: its previews and volumes go" '[[ ! -e $srv/temply/pr-15 ]] && grep -qx "temply-pr-15 down" "$state/calls" && grep -q "rm -f temply-pr-15_documents" "$state/calls" && ! grep -q "rm -f capi" "$state/calls"'
reset
second
pulls_of capi 12:5
pulls_of temply 12:1
image 12
MAX_PREVIEWS=1 run sync
check "one slot, two projects: the most recent one" '[[ -d $srv/temply/pr-12 && ! -e $srv/capi/pr-12 ]]'
reset
second
pulls_of capi
pulls_of temply 12:1
image 12
sed -i 's/- temply-pr-${PREVIEW_NUMBER}-web/- capi-pr-12-web/' "$raw/GregoireBDN/temply/main/docker-compose.preview.yml"
run sync || true
check "a project never answers for another one's preview" '! grep -q "temply-pr-12 pull" "$state/calls" && grep -q "web would answer as capi-pr-12-web" "$work/out"'
rm "$raw/GregoireBDN/temply/main/docker-compose.preview.yml" && rm -rf "${srv:?}/temply"
: >"$state/calls"
run sync || true
check "no compose file: nothing started, tried again next time" '[[ -z "$(calls)" && ! -e $srv/temply/pr-12/.failed ]]'
check "an unknown project, or a path, is refused" '! "$here/../bin/apercus" remove other 3 >/dev/null 2>&1 && ! "$here/../bin/apercus" remove ../capi 3 >/dev/null 2>&1'

if ((fails)); then
  cat "$work/all"
  echo "$fails check(s) failed"
  exit 1
fi
echo "all checks passed"

# The phone apps opened in Expo Go, how GitHub's lists are read, and the
# server's install script: here, so that CI runs them with the engine. Each has
# its own directory, so they run side by side.
pids=()
for name in expo github install; do
  bash "$here/test-$name.sh" >"$work/$name.log" 2>&1 &
  pids+=("$name:$!")
done
for pid in "${pids[@]}"; do
  wait "${pid#*:}" || fails=1
  cat "$work/${pid%%:*}.log"
done
((fails == 0))
