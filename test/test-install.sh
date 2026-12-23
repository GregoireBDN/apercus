#!/usr/bin/env bash
# bin/install on a made-up /srv: fake docker, systemctl and tailscale, a real
# git for infra. No root, no server. Run by test-engine.sh too, so by CI.
# shellcheck disable=SC2016 # the checks are expanded by eval
set -uo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "${work:?}"' EXIT
failures=0
check() {
  if eval "$2"; then echo "ok    $1"; else echo "FAIL  $1"; failures=$((failures + 1)); fi
}

mkdir -p "$work/bin"
cat >"$work/bin/docker" <<'F'
#!/usr/bin/env bash
echo "docker $*" >>"$WORK/calls"
case "$*" in
  *'caddy validate'*) [[ ! -e $WORK/caddy-refuses ]] ;;
  'volume ls'*) cat "$WORK/volumes" 2>/dev/null || true ;;
esac
F
cat >"$work/bin/systemctl" <<'F'
#!/usr/bin/env bash
echo "systemctl $*" >>"$WORK/calls"
[[ $1 != show ]] || echo inactive
F
printf '#!/bin/sh\nexit 0\n' >"$work/bin/tailscale"
chmod +x "$work/bin/"*

infra_commit() { git -C "$work/infra" -c user.name=t -c user.email=t@t commit -qam "$1"; }

# A server as it is today, and an infra main one commit ahead of it.
setup() {
  rm -rf -- "${work:?}/srv" "${work:?}/infra" "${work:?}/infra.git" "${work:?}/units"
  rm -f -- "${work:?}"/{calls,volumes,caddy-refuses}
  mkdir -p "$work"/{units,infra/caddy,infra/portal/config,srv/apercus/app}
  printf 'top\n\n\n\nold route\n\n\n\nbottom\n' >"$work/infra/caddy/Caddyfile"
  echo 'old compose' >"$work/infra/caddy/compose.yml"
  echo 'old tiles' >"$work/infra/portal/config/services.yaml"
  git init -q -b main "$work/infra"
  git -C "$work/infra" add -A
  infra_commit old
  cp -R "$work/infra/caddy" "$work/infra/portal" "$work/srv/"
  sed -i 's/^old route$/reverse_proxy apercus-panel:8080/' "$work/infra/caddy/Caddyfile"
  echo 'new compose' >"$work/infra/caddy/compose.yml"
  echo 'new tiles' >"$work/infra/portal/config/services.yaml"
  infra_commit new
  git clone -q --bare "$work/infra" "$work/infra.git"
  git -C "$work/infra" remote add origin "$work/infra.git"
  cp -R "$repo/bin" "$repo/systemd" "$work/srv/apercus/app/"
  mkdir -p "$work/srv/capi-previews/"{pr-12,pr-7,preview-panel}
  echo 'GITHUB_TOKEN=secret-value' >"$work/srv/capi-previews/github.env"
  printf '#!/usr/bin/env bash\necho "old $*" >>"$WORK/calls"\nrm -rf -- "${0%%/*}/pr-${2:?}"\n' >"$work/srv/capi-previews/preview.sh"
  chmod +x "$work/srv/capi-previews/preview.sh"
}
run() {
  WORK=$work PATH=$work/bin:$PATH APERCUS_TEST=1 APERCUS_USER=$(id -un) APERCUS_SRV=$work/srv \
    APERCUS_UNITS_DIR=$work/units bash "$work/srv/apercus/app/bin/install" "$@" >"$work/out" 2>&1
}
# line PATTERN — where the first call that matches is.
line() { grep -n -m1 -e "$1" "$work/calls" | cut -d: -f1; }
srv=$work/srv

setup
run "$work/infra"
check "the switch succeeds" "[[ $? == 0 ]]"
check "the old previews are removed by their own script" 'grep -qx "old remove 12" "$work/calls" && grep -qx "old remove 7" "$work/calls"'
check "Caddy accepts the files before the old engine stops" '(($(line "caddy validate") < $(line "disable --now capi-previews.timer")))'
check "the old timer stops before its previews go" '(($(line "disable --now capi-previews.timer") < $(line "old remove")))'
check "the new timer starts after they are gone" '(($(line "old remove 7") < $(line "enable --now apercus")))'
check "the old folder is kept aside" '[[ ! -e $srv/capi-previews && -f $srv/capi-previews.old/preview.sh ]]'
check "the token is copied, private, never shown" '[[ $(stat -c %a "$srv/apercus/github.env") == 600 ]] && cmp -s "$srv/apercus/github.env" "$srv/capi-previews.old/github.env" && ! grep -q secret-value "$work/out"'
check "the panel runs as the engine's user" 'grep -qx "PANEL_UID=$(id -u)" "$srv/apercus/panel.env"'
check "the units are installed" '[[ $(ls "$work/units" | wc -l) == 4 ]]'
check "Caddy and the portal have the new files" 'grep -q apercus-panel "$srv/caddy/Caddyfile" && grep -q "new tiles" "$srv/portal/config/services.yaml"'

rm -f "$work/calls"
run "$work/infra"
check "a second run changes nothing more" "[[ $? == 0 ]] && ! grep -q 'old remove' \"\$work/calls\""

run --undo
check "undo succeeds" "[[ $? == 0 ]]"
check "undo: the old folder, files and timer are back" '[[ -f $srv/capi-previews/preview.sh ]] && grep -qx "old route" "$srv/caddy/Caddyfile" && grep -qx "old compose" "$srv/caddy/compose.yml" && grep -q "enable --now capi-previews.timer" "$work/calls"'
check "undo: the new timer stops first" '(($(line "disable --now apercus.timer") < $(line "enable --now capi-previews.timer")))'

setup
touch "$work/caddy-refuses"
run "$work/infra"
check "a refused Caddyfile stops it" "[[ $? != 0 ]]"
check "the previous files are back, the old engine untouched" 'grep -qx "old route" "$srv/caddy/Caddyfile" && [[ -d $srv/capi-previews/pr-12 ]] && ! grep -q "systemctl disable" "$work/calls"'

setup
echo 'another app, not in infra' >>"$srv/caddy/Caddyfile"
run "$work/infra"
check "what the server has and infra has not is kept" "[[ $? == 0 ]] && grep -qx 'another app, not in infra' \"\$srv/caddy/Caddyfile\" && grep -q apercus-panel \"\$srv/caddy/Caddyfile\" && ! grep -qx 'old route' \"\$srv/caddy/Caddyfile\""
run --undo
check "undo: and still there after going back" 'grep -qx "another app, not in infra" "$srv/caddy/Caddyfile" && grep -qx "old route" "$srv/caddy/Caddyfile"'

setup
sed -i 's/^old route$/changed by hand/' "$srv/caddy/Caddyfile"
run "$work/infra"
check "a change by hand where the new route goes stops it, nothing done" "[[ $? != 0 ]] && grep -qx 'changed by hand' \"\$srv/caddy/Caddyfile\" && [[ ! -e \$srv/apercus/public ]] && ! grep -q systemctl \"\$work/calls\" 2>/dev/null"

setup
echo capi-pr-9_db_data >"$work/volumes"
run "$work/infra"
check "a volume left by an old preview stops it before the new engine" "[[ $? != 0 ]] && ! grep -q 'enable --now apercus' \"\$work/calls\" && [[ -d \$srv/capi-previews ]]"

setup
git -C "$work/infra.git" update-ref refs/heads/main main~1
run "$work/infra"
check "an infra main without the route stops it" "[[ $? != 0 ]] && [[ ! -e \$work/calls || -z \$(grep systemctl \"\$work/calls\") ]]"

if ((failures)); then echo "$failures check(s) failed"; sed -n 1,20p "$work/out"; exit 1; fi
echo "all checks passed"
