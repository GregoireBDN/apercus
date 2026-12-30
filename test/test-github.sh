#!/usr/bin/env bash
# Checks are strings evaluated later by `check` (single quotes on purpose).
# shellcheck disable=SC2016,SC2034
# Tests how bin/apercus reads GitHub's lists (github_read): with the owner's
# token when GitHub takes it, without one at a slow pace, and what the index
# tells the panel when the list of pull requests cannot be read. No Docker,
# network or server.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT
srv=$work/srv
mkdir -p "$work/bin" "$work/projects" "$srv/public" "$srv/requests"
cp "$here/../projects/capi.conf" "$here/../projects/capi.env" "$work/projects/"

# No image exists: every pull request is listed, none has a preview.
printf '#!/usr/bin/env bash\n[[ $1 != manifest ]]\n' >"$work/bin/docker"
# Fake GitHub: records « token|none <list> » for each reading, answers the
# status of $SENT/status-token or $SENT/status-none (200 without the file),
# with the pull requests of $SENT/pulls.json.
cat >"$work/bin/curl" <<'SHIM'
#!/usr/bin/env bash
auth=none out='' headers='' url=${*: -1}
if [[ " $* " == *" -K - "* ]]; then grep -q 'Bearer test-token-0123' && auth=token; fi
while (($#)); do
  case $1 in
    -o) out=$2 ;;
    -D) headers=$2 ;;
  esac
  shift
done
case $url in
  */pulls\?*) list=pulls ;;
  */issues/comments\?*) list=comments ;;
  */mobile-preview.yml/*) list=mobile ;;
  *) list=runs ;;
esac
echo "$auth $list" >>"$SENT/reads"
status=$(cat "$SENT/status-$auth" 2>/dev/null || echo 200)
if [[ $status == 200 ]]; then
  case $list in
    pulls) cp "$SENT/pulls.json" "$out" ;;
    comments) echo '[]' >"$out" ;;
    runs | mobile) echo '{"workflow_runs": []}' >"$out" ;;
  esac
  printf 'ETag: "abc123"\r\n' >"$headers"
fi
echo "$status"
SHIM
chmod +x "$work/bin/"*
export SENT=$work PATH="$work/bin:$PATH" APERCUS_ROOT=$srv APERCUS_PROJECTS=$work/projects
export PREVIEW_GITHUB_RAW=$work/raw PREVIEW_AUTO_START=all
# Run by test-engine.sh, whose files replace GitHub: here the fake curl does.
unset PREVIEW_PULLS_DIR PREVIEW_RUNS_DIR PREVIEW_ANONYMOUS_EVERY
printf '[{"number":7,"title":"Title 7","labels":[],"updated_at":"%s","head":{"sha":"%040d","repo":{"full_name":"GregoireBDN/capi"}}}]' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" 7 >"$work/pulls.json"

fails=0
check() {
  if eval "$2"; then echo "ok   - $1"; else
    echo "FAIL - $1"
    fails=$((fails + 1))
  fi
}
run() { "$here/../bin/apercus" "$@" >>"$work/log" 2>&1; }
reads() { grep -c "^$1\$" "$work/reads" 2>/dev/null || true; }
index() { python3 -I -c "import json; d=json.load(open('$srv/public/index.json')); print($1)"; }
fresh() {
  rm -rf "${srv:?}/capi" "$work/reads" "$work"/status-*
}

echo "# with a token GitHub takes: every list, every sync"
printf 'GITHUB_TOKEN=test-token-0123\n' >"$srv/github.env"
run sync && run sync
check "the pull requests are read with the token each time, never without" '[[ $(reads "token pulls") -eq 2 && $(reads "none pulls") -eq 0 ]]'
check "the image builds and the comments too" '[[ $(reads "token runs") -eq 2 && $(reads "token comments") -eq 2 && $(reads "token mobile") -eq 2 && -z $(grep "^none" "$work/reads") ]]'
check "the panel is told nothing" '[[ $(index "d[\"github\"]") == "{'"'"'unread'"'"': [], '"'"'every'"'"': 0}" ]]'

echo "# a token GitHub refuses: without it, slowly"
fresh
echo 401 >"$work/status-token"
run sync && run sync && run sync
check "the token is tried once, then left alone" '[[ $(reads "token pulls") -eq 1 ]]'
check "the list is read once without it, then from its last answer" '[[ $(reads "none pulls") -eq 1 && $(index "[p[\"number\"] for p in d[\"previews\"]]") == "[7]" ]]'
check "the panel is told the pace: 50 answers an hour for one project's three lists" '[[ $(index "d[\"github\"][\"every\"]") == 216 ]]'
check "the log names the list and the status, never the token" 'grep -q "capi: GitHub refused the token for pulls (401)" "$work/log" && ! grep -q "test-token" "$work/log"'
touch -d '6 minutes ago' "$srv/capi/.cache/".*.refused "$srv/capi/.cache/".*.asked
rm "$work/status-token"
run sync
check "five minutes later it is tried again, and the pace is the usual one" '[[ $(reads "token pulls") -eq 2 && $(reads "none pulls") -eq 1 && $(index "d[\"github\"][\"every\"]") == 0 ]]'

echo "# no token: within GitHub's 60 answers an hour"
fresh
: >"$srv/github.env"
for _ in 1 2 3 4 5; do run sync; done
check "five syncs, each list asked once, the phone app's runs never" '[[ $(sort "$work/reads" | tr "\n" ",") == "none comments,none pulls,none runs," ]]'
check "two projects share them: twice as slow" '[[ $(cp "$work/projects/capi.conf" "$work/projects/other.conf"; APERCUS_ROOT=$srv bash -c "source <(sed -n \"/^projects()/,/^}/p;/^valid_project()/p;/^log()/p;/^anonymous_every()/,/^}/p\" \"$here/../bin/apercus\"); PROJECTS_DIR=$work/projects; anonymous_every"; rm "$work/projects/other.conf") == 432 ]]'
touch -d '4 minutes ago' "$srv/capi/.cache/.pulls.asked"
run sync
check "asked again once its turn has come" '[[ $(reads "none pulls") -eq 2 ]]'

echo "# GitHub does not answer: the panel says so"
echo 403 >"$work/status-none"
touch -d '4 minutes ago' "$srv/capi/.cache/.pulls.asked"
run sync && rc=0 || rc=$?
check "the sync fails and the index names the project" '[[ $rc -ne 0 && $(index "d[\"github\"][\"unread\"]") == "['"'"'Capi'"'"']" ]]'
rm "$work/status-none"
touch -d '4 minutes ago' "$srv/capi/.cache/.pulls.asked"
run sync
check "read again: nothing more to say" '[[ $(index "d[\"github\"][\"unread\"]") == "[]" ]]'

if ((fails)); then
  cat "$work/log"
  echo "$fails check(s) failed"
  exit 1
fi
echo "all GitHub reading checks passed"
