import ipaddress, json, os, re
out = ["-", "-", "-"]
try:
    with open(os.environ["REQUEST"], "rb") as f:
        raw = f.read(4097)
    request = json.loads(raw) if len(raw) <= 4096 else {}
except (OSError, ValueError):
    request = {}
merge = request.get("merge") if isinstance(request, dict) else None
def tailnet(value):
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return False
    return any(address in ipaddress.ip_network(net) for net in ("100.64.0.0/10", "fd7a:115c:a1e0::/48"))
if (
    isinstance(merge, dict)
    and set(merge) == {"id", "sha", "client"}
    and isinstance(merge["id"], str) and re.fullmatch(r"[0-9a-z]{1,32}", merge["id"])
    and isinstance(merge["sha"], str) and re.fullmatch(r"[0-9a-f]{40}", merge["sha"])
):
    # An address that is not the tailnet's is passed as "-": refused below.
    client = merge["client"] if isinstance(merge["client"], str) and tailnet(merge["client"]) else "-"
    out = [merge["id"], merge["sha"], client]
elif merge is not None:
    out = ["invalid", "-", "-"]
print(*out)
