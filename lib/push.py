# Tells the owner's devices that a preview they wait for is ready, or failed.
#
#   push.py key                            makes the key, publishes its public half
#   push.py send PROJECT NUMBER up|failed  tells every device
#
# Web Push without any content: the push service of the phone (Apple, Google,
# Mozilla, Microsoft) learns that something happened, never what. The device
# asks the panel, on the tailnet, for the words (/nouvelle.json).
#
# The private key stays in $ROOT/push.pem (mode 600). A device is the file
# requests/push-<hash>.json the panel wrote: its address is checked again here.
# Prints counts only, never an address.
import base64, glob, json, os, re, subprocess, sys, time
ROOT, PUBLIC, REQUESTS = os.environ["ROOT"], os.environ["PUBLIC_DIR"], os.environ["REQUESTS_DIR"]
KEY = os.path.join(ROOT, "push.pem")
SHOWN = os.path.join(PUBLIC, "push.json")
MAX_DEVICES = 20
# The browsers' own services, and nothing else: a request file must not make
# the server call another address.
ENDPOINT = re.compile(
    r"(https://(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com"
    r"|[a-z0-9-]{1,40}\.push\.apple\.com|[a-z0-9-]{1,40}\.notify\.windows\.com))"
    r"/[A-Za-z0-9_\-./:=%?&~+]{1,900}"
)


def b64(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def openssl(*args, data=None):
    return subprocess.run(["openssl", *args], input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=10).stdout


def publish(last=None):
    shown = {"key": b64(openssl("pkey", "-in", KEY, "-pubout", "-outform", "DER")[-65:]), "last": last}
    tmp = SHOWN + ".tmp"
    with open(tmp, "w") as f:
        json.dump(shown, f)
    os.chmod(tmp, 0o644)
    os.replace(tmp, SHOWN)
    return shown["key"]


def make_key():
    if not os.path.exists(KEY):
        pem = openssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256")
        tmp = KEY + ".tmp"
        with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as f:
            f.write(pem)
        os.replace(tmp, KEY)
    if not os.path.exists(SHOWN):
        publish()


def raw_signature(der):
    """r then s, 32 bytes each, out of openssl's DER."""
    at, out = 2, b""
    for _ in range(2):
        size = der[at + 1]
        out += der[at + 2:at + 2 + size].lstrip(b"\0").rjust(32, b"\0")
        at += 2 + size
    return out


def token(audience):
    claims = {"aud": audience, "exp": int(time.time()) + 3600, "sub": "https://apercus." + os.environ["DOMAIN"]}
    head = ".".join(b64(json.dumps(part, separators=(",", ":")).encode()) for part in ({"typ": "JWT", "alg": "ES256"}, claims))
    return head + "." + b64(raw_signature(openssl("dgst", "-sha256", "-sign", KEY, data=head.encode())))


def send(project, number, state):
    key = publish({"project": project, "number": int(number), "state": state, "at": int(time.time())})
    told = gone = failed = 0
    for path in sorted(glob.glob(os.path.join(glob.escape(REQUESTS), "push-*.json")))[:MAX_DEVICES]:
        try:
            with open(path) as f:
                endpoint = json.load(f)["endpoint"]
            match = ENDPOINT.fullmatch(endpoint)
        except (OSError, ValueError, KeyError, TypeError):
            match = None
        if not match:
            failed += 1
            continue
        # The token goes through curl's standard input, never its command line.
        config = 'url = "%s"\nheader = "Authorization: vapid t=%s, k=%s"\n' % (endpoint, token(match[1]), key)
        status = subprocess.run(
            ["curl", "-K", "-", "-sS", "--proto", "=https", "--max-time", "8", "-X", "POST", "-H", "TTL: 900",
             "-H", "Urgency: high", "-H", "Content-Length: 0", "-o", "/dev/null", "-w", "%{http_code}"],
            input=config.encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        ).stdout.decode()
        if status in ("404", "410"):
            # The device took its permission back.
            os.unlink(path)
            gone += 1
        elif status.startswith("2"):
            told += 1
        else:
            failed += 1
    if told or gone or failed:
        print("%d told, %d gone, %d not reached" % (told, gone, failed))


if sys.argv[1] == "key":
    make_key()
else:
    make_key()
    send(*sys.argv[2:5])
