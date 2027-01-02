import json, os, re
looks = [l.split("=", 1)[0].strip() for l in os.environ["LOOKS"].split(",")]
looks = [l for l in looks if re.fullmatch(r"[a-z][a-z0-9-]{0,19}", l)] or ["staging"]
look = os.environ["DEFAULT_LOOK"] if os.environ["DEFAULT_LOOK"] in looks else looks[0]
auto, reset, dropped = "true", "-", 0
try:
    with open(os.environ["REQUEST"], "rb") as f:
        raw = f.read(4097)
    request = json.loads(raw) if len(raw) <= 4096 else None
except (OSError, ValueError):
    request = {}
if not isinstance(request, dict):
    request, dropped = {}, 1
for key, value in request.items():
    if key == "look" and value in looks:
        look = value
    elif key == "autoSignIn" and isinstance(value, bool):
        auto = "true" if value else "false"
    elif key == "reset" and isinstance(value, str) and re.fullmatch(r"[0-9a-z]{1,32}", value):
        reset = value
    elif key in ("merge", "preview", "expo", "pin"):
        pass  # read by requested_merge, open_pulls, expo_project and the panel
    else:
        dropped += 1
print(look, auto, reset, dropped)
