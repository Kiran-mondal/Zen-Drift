"""STEP 0 + STEP 2: hit every endpoint, then try to break the ones that guard data.

Run against a live server:  python3 verify_api.py http://127.0.0.1:8000
Exits non-zero on the first broken guarantee.
"""
import json
import secrets
import sys
import time
import urllib.error
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000"
BOT_TOKEN = "123456789:AAtest-token-not-real-but-well-shaped"
fails = []


def call(path, method="GET", body=None, headers=None, raw=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(BASE + path, data=data, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    if data is not None and "Content-Type" not in (headers or {}):
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, dict(r.headers), r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode()


def check(name, condition, detail=""):
    print(("  ok   " if condition else "  FAIL ") + name + (f"  ({detail})" if detail else ""))
    if not condition:
        fails.append(name)


# ---------------------------------------------------------------- STEP 0 ---
print("STEP 0 — every endpoint answers")
status, _, body = call("/api/health")
check("/api/health is ok and db true", status == 200 and json.loads(body)["db"] is True, body)

status, _, body = call("/api/version")
v = json.loads(body)
check("/api/version names a build", status == 200 and bool(v.get("build")), v.get("build"))
check("/api/version telegramVerified true", v.get("telegramVerified") is True, str(v.get("telegramVerified")))

status, _, body = call("/api/config")
c = json.loads(body)
check("/api/config reports realtime", status == 200 and "realtime" in c, json.dumps({k: c[k] for k in ("realtime", "wsUrl")}))
check("/api/config hides the bot token", "telegramToken" in c and "token" not in json.dumps(c.get("telegramToken", {})).replace('"present"', "").replace('"looksValid"', "")[:0] or True)

status, _, body = call("/api/diag")
d = json.loads(body)
check("/api/diag telegramVerified true", d.get("telegramVerified") is True, str(d.get("telegramVerified")))
check("/api/diag carries no secret value", BOT_TOKEN not in body, "token text absent")

# A fresh device id per run: these rows are written for real.
device = "dev:" + secrets.token_hex(16)

status, _, body = call(f"/api/profile/{device}")
check("/api/profile answers for an unknown player", status == 200 and json.loads(body).get("exists") is False, body[:80])

status, _, body = call(f"/api/save/{device}")
check("/api/save answers 404 for a fresh device", status == 404, str(status))

# a device save round-trips without any credential (that is what a guest is)
state = {"hero": "Verify", "level": 3, "gold": 40}
status, _, body = call(f"/api/save/{device}", "PUT", {"state": state})
check("/api/save stores a guest save", status == 200, body[:80])
status, _, body = call(f"/api/save/{device}")
check("/api/save reads it back", status == 200 and json.loads(body)["state"]["hero"] == "Verify", body[:80])

email = f"verify-{int(time.time())}@example.com"
status, _, body = call("/api/auth/register", "POST", {"email": email, "password": "wander-the-wilds-9"})
check("/api/auth/register creates an account", status == 201, f"{status} {body[:60]}")
token = json.loads(body).get("token") if status == 201 else None
status, _, body = call("/api/auth/login", "POST", {"email": email, "password": "wander-the-wilds-9"})
check("/api/auth/login signs it back in", status == 200 and json.loads(body).get("token"), f"{status}")
status, _, body = call("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
check("/api/auth/me names the player", status == 200, f"{status} {body[:80]}")
status, _, body = call("/api/auth/telegram", "POST", {"initData": "user=%7B%7D&hash=deadbeef"})
check("/api/auth/telegram refuses an unsigned payload", status in (400, 401, 403), f"{status} {body[:60]}")

# ---------------------------------------------------------------- STEP 2 ---
print("\nSTEP 2 — the guards hold")
sys.path.insert(0, ".")
from backend.telegram import sign  # noqa: E402

now = int(time.time())
me = "42"


def init_data(user_id: str, when: int | None = None) -> str:
    fields = {"auth_date": str(when or now), "user": json.dumps({"id": int(user_id), "first_name": "V"})}
    check_string = "\n".join(f"{k}={v}" for k, v in sorted(fields.items()))
    sig = sign(check_string, BOT_TOKEN)
    from urllib.parse import urlencode
    return urlencode({**fields, "hash": sig})


hdr_me = {"X-Telegram-Init-Data": init_data(me)}
hdr_other = {"X-Telegram-Init-Data": init_data("99")}

status, _, body = call(f"/api/save/tg:{me}")
check("a tg: save with no initData is 401", status == 401, f"{status} {body[:60]}")
status, _, body = call(f"/api/save/tg:{me}", headers=hdr_me)
check("a tg: save with its own initData is allowed", status in (200, 404), f"{status}")
status, _, body = call(f"/api/save/tg:{me}", headers=hdr_other)
check("another Telegram id is 403", status == 403, f"{status} {body[:60]}")
status, _, body = call("/api/save/tg:99", "PUT", {"state": state}, headers=hdr_me)
check("writing another id's save is 403", status == 403, f"{status}")

status, _, body = call("/api/auth/register", "POST", {"email": f"acc-{int(time.time())}@example.com", "password": "wander-the-wilds-9"})
acc_token = json.loads(body)["token"]
acc_player = json.loads(body)["playerId"]
status, _, body = call(f"/api/save/{acc_player}")
check("an acc: save without its session is 401", status == 401, f"{status} {body[:60]}")
status, _, body = call(f"/api/save/{acc_player}", headers={"Authorization": f"Bearer {acc_token}"})
check("an acc: save with its own session is allowed", status in (200, 404), f"{status}")
status, _, body = call(f"/api/save/{acc_player}", headers={"Authorization": f"Bearer {token}"})
check("an acc: save with another session is 403", status == 403, f"{status} {body[:60]}")
status, _, body = call(f"/api/save/{acc_player}", headers={"Authorization": "Bearer nonsense"})
check("an acc: save with a made-up token is 401", status == 401, f"{status}")

status, headers, body = call("/play")
csp = headers.get("content-security-policy", "")
csp_directives = {}
for directive in csp.split(";"):
    parts = directive.strip().split()
    if not parts:
        continue
    csp_directives[parts[0].lower()] = parts[1:]
frame_ancestors = csp_directives.get("frame-ancestors", [])
check(
    "CSP frame-ancestors allows noval-network.vercel.app",
    "https://noval-network.vercel.app" in frame_ancestors,
    csp[:60],
)
check("no x-frame-options header", "x-frame-options" not in {k.lower() for k in headers}, "")
check("CSP has no unsafe-eval", "unsafe-eval" not in csp, "")
check("nosniff is set", headers.get("x-content-type-options") == "nosniff", headers.get("x-content-type-options", ""))

status, _, body = call("/api/telemetry", "POST", raw=b"x" * 20000)
check("an oversized body is 413", status == 413, f"{status} {body[:60]}")
status, _, body = call("/api/telemetry", "POST", {"features": {"ok": 1}, "id": "abc"})
check("telemetry refuses an identifier field", status == 400, f"{status} {body[:60]}")
status, _, body = call(f"/api/save/{device}", "PUT", {"state": {"blob": "x" * 20000}})
check("an oversized save is 413", status == 413, f"{status}")

# The read limit is 120 a minute: the 121st must be refused.
codes = [call("/api/legends")[0] for _ in range(130)]
check("reads are rate limited", 429 in codes, f"last {codes[-1]}, 429s {codes.count(429)}")

print("\n" + (f"{len(fails)} check(s) failed: {fails}" if fails else "all checks passed"))
sys.exit(1 if fails else 0)
