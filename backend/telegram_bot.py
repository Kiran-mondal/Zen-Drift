"""The bot side of ZenDrift.

Telegram sends every update to one webhook URL. This module answers the two
things a player actually does in a chat: say hello, and ask how to play.

The reply is words, not a button. A Play button under a greeting looks like a
dead end to someone who has just met the bot; a short letter that explains what
the game is and where to open it does not.
"""

from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request

log = logging.getLogger("zendrift.bot")

# What the last Bot API call did. A webhook that swallows its errors leaves
# everyone guessing; this is read by /api/diag.
LAST_ERROR: str | None = None
LAST_OK: bool | None = None

API = "https://api.telegram.org/bot{token}/{method}"

WELCOME = (
    "Hi {name} — you're in.\n\n"
    "Sign in with one tap:\n"
    "open the game, tap Continue as {name}.\n\n"
    "{url}\n\n"
    "Whirl cuts everything around you and calls your pet. Camp takes you home.\n"
    "Night hits harder — sleep it off."
)

HELP = (
    "Three things:\n"
    "Move — joystick, left thumb\n"
    "Attack — right button\n"
    "Whirl — a spin, and your pet comes\n\n"
    "/start — the way in"
)

CLIP_CAPTION = "How it plays: move, swing, whirl."


def _call(token: str, method: str, payload: dict, timeout: float = 3.5) -> bool:
    """One Bot API call. A failure is logged, never raised: a webhook must answer."""
    body = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        API.format(token=token, method=method),
        data=body,
        headers={"content-type": "application/json"},
        method="POST",
    )
    global LAST_ERROR, LAST_OK
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            LAST_OK = 200 <= response.status < 300
            LAST_ERROR = None
            return LAST_OK
    except urllib.error.HTTPError as exc:  # a bad token, a blocked chat
        detail = ""
        try:
            detail = json.loads(exc.read().decode("utf-8")).get("description", "")
        except Exception:  # noqa: BLE001 - the code alone is enough
            pass
        LAST_OK = False
        LAST_ERROR = f"{exc.code} {detail}"[:120]
        log.warning("telegram %s failed: %s", method, LAST_ERROR)
        return False
    except Exception as exc:  # noqa: BLE001 - the webhook must still answer 200
        LAST_OK = False
        LAST_ERROR = str(exc)[:120]
        log.warning("telegram %s failed: %s", method, LAST_ERROR)
        return False


def _send(token: str, payload: dict) -> bool:
    """sendMessage, with one retry. Returns True if Telegram took it."""
    if _call(token, "sendMessage", payload):
        return True
    return _call(token, "sendMessage", payload)


def handle_update(update: dict, token: str, game_url: str) -> dict:
    """Answer one update. Returns a small dict for the webhook's own reply."""
    message = update.get("message") or update.get("edited_message") or {}
    text = (message.get("text") or "").strip()
    chat = (message.get("chat") or {}).get("id")

    if not chat:
        return {"ok": True, "handled": False}

    lowered = text.lower()
    sender = (message.get("from") or {})
    name = (sender.get("first_name") or sender.get("username") or "wanderer").strip()[:24]

    if lowered.startswith("/start"):
        _send(token, {
            "chat_id": chat,
            "text": WELCOME.format(name=name, url=game_url),
        })
        # the clip does the explaining the words cannot
        _call(token, "sendAnimation", {
            "chat_id": chat,
            "animation": f"{game_url.rstrip('/')}/gameplay.gif",
            "caption": CLIP_CAPTION,
        })
        return {"ok": True, "handled": True, "reply": "welcome"}

    if lowered.startswith("/help") or lowered in ("help", "how", "?"):
        _send(token, {"chat_id": chat, "text": HELP})
        return {"ok": True, "handled": True, "reply": "help"}

    # anything else gets the door in words, not silence
    _send(token, {
        "chat_id": chat,
        "text": f"ZenDrift — free, no download.\n{game_url}\n\nSend /start.",
    })
    return {"ok": True, "handled": True, "reply": "nudge"}


def bot_send(token: str, chat_id: int, text: str) -> bool:
    """One message to one chat. Used by the launch announcement."""
    return _call(token, "sendMessage", {"chat_id": chat_id, "text": text})

def api_call(token: str, method: str, payload: dict | None = None, timeout: float = 6.0) -> dict:
    """One Bot API call that returns Telegram's answer.

    `_call` swallows failures because a webhook must always answer 200. The
    webhook repair routes need the opposite: they have to say what Telegram
    replied, so a refusal is raised with its description.
    """
    body = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = urllib.request.Request(
        API.format(token=token, method=method),
        data=body,
        headers={"content-type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            answer = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = json.loads(exc.read().decode("utf-8")).get("description", "")
        except Exception:  # noqa: BLE001 - the code alone is enough
            pass
        raise RuntimeError(f"{exc.code} {detail}".strip()[:160]) from exc
    if not answer.get("ok"):
        raise RuntimeError(str(answer.get("description") or f"{method} was refused")[:160])
    return answer.get("result") or {}
