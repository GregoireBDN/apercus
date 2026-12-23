import json, os, sys
try:
    login = json.load(sys.stdin)["UserProfile"]["LoginName"]
except (ValueError, KeyError, TypeError):
    sys.exit(1)
sys.exit(0 if isinstance(login, str) and login.lower() == os.environ["OWNER"].lower() else 1)
