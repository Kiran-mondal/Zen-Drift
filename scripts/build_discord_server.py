#!/usr/bin/env python3
"""Build the ZenDrift Discord server in one run.

Why this exists: the Discord app connected to the assistant can only READ. It holds
identity and guild-read scopes, so it can list servers and your membership and
nothing else - no channel, no role, no webhook, no message. No permission you grant
inside Discord changes that, because permissions are not tools.

So the building happens here, on your machine, with your own bot token. The token is
read from the environment and never printed, never written to a file, never sent
anywhere except to discord.com.

Usage
    export DISCORD_BOT_TOKEN='...'      # from the Developer Portal, Bot tab
    export GUILD_ID='1391987641330831453'
    python3 build_discord_server.py

Safe to run twice: anything that already exists by name is skipped, and nothing is
ever deleted. It only adds.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request

API = "https://discord.com/api/v10"
TOKEN = os.environ.get("DISCORD_BOT_TOKEN", "").strip()
GUILD = os.environ.get("GUILD_ID", "").strip()

# type 4 is a category, type 0 a text channel, type 2 a voice channel
STRUCTURE = [
    ("INFO", 4, [
        ("announcements", 0, "Release notes and event dates. Read-only for everyone."),
        ("rules", 0, "Short. Read once."),
        ("roadmap", 0, "What is done, what is next"),
    ]),
    ("ZENDRIFT", 4, [
        ("general", 0, "Anything about ZenDrift."),
        ("screenshots", 0, "Your best moments. Full screen, no crops."),
        ("bug-reports", 0, "One bug per message: what you did, what happened, what you expected."),
        ("suggestions", 0, "Ideas. Say what problem it solves, not just what to add."),
    ]),
    ("DEV", 4, [
        ("dev-log", 0, "What changed today, in one or two lines."),
        ("commits", 0, "Every push, posted by GitHub."),
        ("pull-requests", 0, "Opened, merged, closed - posted by GitHub."),
        ("builds", 0, "Deployments, posted by GitHub."),
    ]),
    ("ASSETS", 4, [
        ("models", 0, "The asset shelf. Name, size, where it is used."),
        ("maps", 0, "Plains, desert, mountain - renders and layout notes."),
        ("concepts", 0, "Sketches and references before anything is modelled."),
    ]),
    ("VOICE", 4, [
        ("General", 2, ""),
        ("Playtest", 2, ""),
        ("Dev room", 2, ""),
    ]),
]

ROLES = [
    ("Maintainer", 0x3B7DD8, True),
    ("Contributor", 0x3FA96A, False),
    ("Tester", 0x8A6FD1, False),
    ("Player", 0x6B7787, False),
]

# channels that get a GitHub webhook, so the repo posts without anyone typing
WEBHOOK_CHANNELS = ("commits", "pull-requests", "builds")


def call(method: str, path: str, body: dict | None = None):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(
        API + path,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bot {TOKEN}",
            "Content-Type": "application/json",
            "User-Agent": "ZenDrift-Server-Builder (local, one run)",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:300]
        raise SystemExit(f"{method} {path} -> {exc.code}: {detail}") from None


def main() -> None:
    if not TOKEN:
        raise SystemExit("Set DISCORD_BOT_TOKEN first (Developer Portal -> Bot -> Reset Token).")
    if not GUILD:
        raise SystemExit("Set GUILD_ID (right-click the server -> Copy Server ID).")

    me = call("GET", "/users/@me")
    print(f"bot      : {me.get('username')}#{me.get('discriminator', '0')}")

    guild = call("GET", f"/guilds/{GUILD}")
    print(f"server   : {guild.get('name')} ({GUILD})")

    existing_channels = {c["name"]: c for c in call("GET", f"/guilds/{GUILD}/channels")}
    existing_roles = {r["name"]: r for r in call("GET", f"/guilds/{GUILD}/roles")}

    for name, colour, hoist in ROLES:
        if name in existing_roles:
            print(f"role     : {name} already there")
            continue
        call("POST", f"/guilds/{GUILD}/roles", {
            "name": name,
            "color": colour,
            "hoist": hoist,
            "mentionable": True,
        })
        print(f"role     : {name} created")

    made_webhooks = []
    for category, kind, children in STRUCTURE:
        parent = existing_channels.get(category)
        if parent:
            parent_id = parent["id"]
            print(f"category : {category} already there")
        else:
            parent_id = call("POST", f"/guilds/{GUILD}/channels", {
                "name": category, "type": kind, "position": 0,
            })["id"]
            print(f"category : {category} created")

        for name, channel_type, topic in children:
            channel = existing_channels.get(name)
            if channel:
                print(f"  channel: #{name} already there")
                continue
            body = {"name": name, "type": channel_type, "parent_id": parent_id}
            if topic:
                body["topic"] = topic
            channel = call("POST", f"/guilds/{GUILD}/channels", body)
            print(f"  channel: #{name} created")

            if name in WEBHOOK_CHANNELS:
                hook = call("POST", f"/channels/{channel['id']}/webhooks", {"name": "GitHub"})
                made_webhooks.append((name, hook["url"]))

    if made_webhooks:
        print("\nGitHub webhooks - add /github to the end of each URL:")
        in_ci = os.environ.get("GITHUB_ACTIONS") == "true"
        for name, url in made_webhooks:
            if in_ci:
                # a public repo's workflow log is public: mask, then print masked
                print(f"::add-mask::{url}/github")
                print(f"  #{name:14s} (masked - copy it from Channel settings > Integrations)")
            else:
                print(f"  #{name:14s} {url}/github")
    else:
        print("\nNo new webhooks - the channels already existed.")

    print("\nDone. Nothing was deleted.")


if __name__ == "__main__":
    main()
