#!/usr/bin/env bash
# Refuse a compose configuration that would give its containers the host.
#
#   check-compose-policy.sh [--allow-bind PATH]... [--json FILE] [-- COMPOSE-ARGS...]
#
# A compose file merged on a project's main runs on the server as `deploy`, who
# is root through Docker: the engine runs this check before any `pull` / `up`.
# The server's root-owned copy (/usr/local/lib/capi/, from the infra
# repository) wins over this one, which comes from Capi's deploy/.
#
# It reads `docker compose COMPOSE-ARGS --profile '*' config --format json`
# (every profile, so `migrate` and `capi-mcp` are checked too), run in the
# current directory, or the JSON in FILE (`-` for stdin), and refuses, for
# every service:
#   - privileged, network_mode / pid / ipc / uts / userns_mode / cgroup on the
#     host or another container, volumes_from;
#   - devices, device_cgroup_rules;
#   - cap_add, except the `db` service's five (Postgres' entrypoint), and a
#     service that does not drop ALL capabilities;
#   - security_opt without no-new-privileges:true, or with an unconfined
#     seccomp / apparmor profile, label:disable or systempaths=unconfined;
#   - a bind mount (or a config / secret file) other than the exact paths given
#     with --allow-bind (the preview panel's own files), and the Docker socket
#     always; a mount type other than volume, tmpfs or an allowed bind;
# and, at the top level, a volume whose driver options bind a host path, and a
# network on the host's (or none) driver.
#
# Prints one line per refusal (the service and the setting, never a value of
# the environment) and exits 1; exits 0 when the configuration passes, 2 on a
# usage error or a configuration compose cannot read.
set -euo pipefail

allow_binds=()
json=
while (($#)); do
  case $1 in
    --allow-bind)
      [[ -n ${2:-} ]] || { echo "usage: --allow-bind PATH" >&2; exit 2; }
      allow_binds+=("$2")
      shift 2 ;;
    --json)
      [[ -n ${2:-} ]] || { echo "usage: --json FILE" >&2; exit 2; }
      json=$2
      shift 2 ;;
    --) shift; break ;;
    *) echo "usage: $0 [--allow-bind PATH]... [--json FILE] [-- COMPOSE-ARGS...]" >&2; exit 2 ;;
  esac
done

command -v python3 >/dev/null 2>&1 || { echo "compose policy: python3 is required" >&2; exit 2; }

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
if [[ -n $json ]]; then
  if [[ $json == - ]]; then cat >"$tmp"; else cat -- "$json" >"$tmp"; fi
elif ! docker compose "$@" --profile '*' config --format json >"$tmp"; then
  echo "compose policy: compose cannot read the configuration" >&2
  exit 2
fi

python3 -I - "$tmp" "${allow_binds[@]}" <<'PY'
import json
import os
import sys

path, allowed = sys.argv[1], {os.path.normpath(p) for p in sys.argv[2:]}
try:
    with open(path, encoding="utf-8") as f:
        config = json.load(f)
except (OSError, ValueError):
    print("compose policy: the configuration is not JSON", file=sys.stderr)
    sys.exit(2)
if not isinstance(config, dict):
    print("compose policy: the configuration is not an object", file=sys.stderr)
    sys.exit(2)

# Postgres' entrypoint changes the owner of its data folder, then drops to
# the postgres user: these five, nothing else, and only in `db`.
CAP_ALLOW = {"db": {"CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"}}
NAMESPACE_KEYS = ("network_mode", "pid", "ipc", "uts", "userns_mode", "cgroup")
UNCONFINED = ("seccomp:unconfined", "seccomp=unconfined", "apparmor:unconfined",
              "apparmor=unconfined", "label:disable", "label=disable",
              "systempaths=unconfined")
NNP = ("no-new-privileges:true", "no-new-privileges=true", "no-new-privileges")

refusals = []


def refuse(where, what):
    refusals.append(f"{where}: {what}")


def caps(values):
    return {str(v).upper().removeprefix("CAP_") for v in values or []}


def check_bind(where, source):
    source = os.path.normpath(str(source or ""))
    if "docker.sock" in source or source.rstrip("/") in ("/var/run", "/run"):
        refuse(where, "mounts the Docker socket")
    elif source not in allowed:
        refuse(where, f"bind mount of a host path ({source})")


services = config.get("services") or {}
if not isinstance(services, dict):
    print("compose policy: services is not an object", file=sys.stderr)
    sys.exit(2)

for name, svc in sorted(services.items()):
    where = f"service {name}"
    if not isinstance(svc, dict):
        refuse(where, "is not an object")
        continue
    if svc.get("privileged"):
        refuse(where, "privileged")
    for key in NAMESPACE_KEYS:
        value = str(svc.get(key) or "")
        if value == "host" or value.startswith(("container:", "service:")):
            refuse(where, f"{key}: {value}")
    if svc.get("volumes_from"):
        refuse(where, "volumes_from")
    if svc.get("devices"):
        refuse(where, "devices")
    if svc.get("device_cgroup_rules"):
        refuse(where, "device_cgroup_rules")

    added = caps(svc.get("cap_add")) - CAP_ALLOW.get(name, set())
    if added:
        refuse(where, "cap_add " + ", ".join(sorted(added)))
    if "ALL" not in caps(svc.get("cap_drop")):
        refuse(where, "does not drop ALL capabilities")

    opts = [str(o).strip() for o in svc.get("security_opt") or []]
    if not any(o in NNP for o in opts):
        refuse(where, "security_opt without no-new-privileges:true")
    for o in opts:
        if o in UNCONFINED or o.startswith("no-new-privileges") and o not in NNP:
            refuse(where, f"security_opt {o}")

    for mount in svc.get("volumes") or []:
        if not isinstance(mount, dict):
            refuse(where, "unreadable volume entry")
            continue
        kind = mount.get("type")
        target = mount.get("target", "?")
        if kind == "bind":
            check_bind(f"{where} → {target}", mount.get("source"))
        elif kind == "volume":
            if not mount.get("source"):
                continue  # anonymous volume
        elif kind != "tmpfs":
            refuse(f"{where} → {target}", f"mount type {kind}")

    for key in ("configs", "secrets"):
        for ref in svc.get(key) or []:
            source = ref.get("source") if isinstance(ref, dict) else ref
            top = (config.get(key) or {}).get(source) or {}
            if isinstance(top, dict) and top.get("file"):
                check_bind(f"{where} → {key[:-1]} {source}", top["file"])

for name, vol in sorted((config.get("volumes") or {}).items()):
    opts = (vol or {}).get("driver_opts") or {}
    if any(k in opts for k in ("device", "o", "type")) or (vol or {}).get("driver") not in (None, "local"):
        refuse(f"volume {name}", "driver options or driver other than a plain named volume")

for name, net in sorted((config.get("networks") or {}).items()):
    net = net or {}
    if net.get("driver") in ("host", "none") or net.get("name") in ("host", "none"):
        refuse(f"network {name}", "the host's network")

for line in refusals:
    print(f"compose policy: refused, {line}")
sys.exit(1 if refusals else 0)
PY
