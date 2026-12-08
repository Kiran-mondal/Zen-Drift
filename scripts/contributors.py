"""Draw the contributors marquee from the repository itself.

Anyone with a commit - one line or a thousand - gets a chip. The list comes from
GitHub's contributors endpoint, so it never drifts from the truth: if a pull
request is merged, the next run adds the name.
"""

from __future__ import annotations

import base64
import json
import os
import urllib.error
import urllib.request
from pathlib import Path

REPO = os.getenv("GITHUB_REPOSITORY", "Kiran-mondal/Zen-Drift")

# A login is not a name. Add a line here and the chip reads properly; anyone not
# listed keeps their login, so a new contributor is never left out while waiting
# for a mapping.
DISPLAY_NAMES = {
    # two logins, one person: the three commits under "kiran" were made with a
    # noreply address that belongs to a second account. Kiran has one account.
    "kiran-mondal": "Kiran Mondal",
    "kiran": "Kiran Mondal",
    "nightshift": "Night Shift",
    "dipankarmondal85": "Dipankar Mondal",
}
OUT = Path(__file__).resolve().parent.parent / "docs" / "contributors.svg"
WIDTH = 1100
HEIGHT = 80


def fetch() -> list[dict]:
    url = f"https://api.github.com/repos/{REPO}/contributors?per_page=100&anon=0"
    request = urllib.request.Request(url, headers={
        "accept": "application/vnd.github+json",
        "user-agent": "zendrift-contributors",
    })
    token = os.getenv("GITHUB_TOKEN")
    if token:
        request.add_header("authorization", f"Bearer {token}")
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read().decode("utf-8"))


def avatar_data(url: str) -> str | None:
    """A contributor's picture, small and inline.

    GitHub renders a README's SVG as an image, and an image cannot fetch another
    file - so the avatar is downloaded here and embedded as data, not linked.
    """
    if not url:
        return None
    small = f"{url.split('?')[0]}?s=64"
    try:
        request = urllib.request.Request(small, headers={"user-agent": "zendrift-contributors"})
        with urllib.request.urlopen(request, timeout=15) as response:
            raw = response.read()
        if not raw or len(raw) > 200_000:
            return None
        return "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
    except Exception:  # noqa: BLE001 - a missing picture is not a missing person
        return None


def label(entry: dict) -> tuple[str, str]:
    login = entry.get("login") or entry.get("name") or "someone"
    name = DISPLAY_NAMES.get(login.lower(), login)
    count = int(entry.get("contributions") or 0)
    role = "1 commit" if count == 1 else f"{count} commits"
    return name, role


def chip(name: str, role: str, x: int, avatar: str | None = None, clip: str = "") -> tuple[str, int]:
    width = 70 + len(name) * 9.6 + len(role) * 6.4
    picture = (
        f'    <image x="{6}" y="24" width="32" height="32" clip-path="url(#{clip})" '
        f'preserveAspectRatio="xMidYMid slice" href="{avatar}"/>\n'
        if avatar else
        f'    <circle cx="22" cy="40" r="16" fill="#22374d"/>\n'
        f'    <text x="22" y="45" fill="#9fb0c6" font-size="14" font-weight="700" '
        f'text-anchor="middle" font-family="system-ui, sans-serif">{name[:1].upper()}</text>\n'
    )
    svg = (
        f'  <g transform="translate({x} 0)">\n'
        f'    <rect x="0" y="18" width="{width}" height="44" rx="22" fill="#111c2a" stroke="#26374d"/>\n'
        + picture +
        f'    <text x="46" y="45" fill="#eaf1fb" font-size="15" font-weight="700" '
        f'font-family="system-ui, sans-serif">{name}</text>\n'
        f'    <text x="{50 + len(name) * 9.2:.0f}" y="45" fill="#7f8fa6" font-size="11" '
        f'font-family="system-ui, sans-serif">{role}</text>\n'
        f'  </g>'
    )
    return svg, width


def build(people: list[dict]) -> str:
    entries = [(label(p)[0], label(p)[1], avatar_data(p.get("avatar_url", ""))) for p in people]
    if not entries:
        entries = [("Kiran Mondal", "owner", None)]
    entries.append(("You?", "one line is enough", None))

    clips = "".join(
        f'    <clipPath id="c{i}"><circle cx="22" cy="40" r="16"/></clipPath>\n'
        for i, entry in enumerate(entries) if entry[2]
    )

    chips: list[str] = []
    x = 24
    for _ in range(2):                     # drawn twice, so the loop has no seam
        for i, (name, role, avatar) in enumerate(entries):
            svg, width = chip(name, role, x, avatar, f"c{i}")
            chips.append(svg)
            x += width + 18
    half = x / 2

    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" '
        f'viewBox="0 0 {WIDTH} {HEIGHT}" role="img" aria-label="ZenDrift contributors">\n'
        f'  <title>ZenDrift contributors</title>\n'
        f'  <defs>\n'
        + clips +
        f'    <linearGradient id="fade" x1="0" y1="0" x2="1" y2="0">\n'
        f'      <stop offset="0" stop-color="#070c12" stop-opacity="1"/>\n'
        f'      <stop offset="0.08" stop-color="#070c12" stop-opacity="0"/>\n'
        f'      <stop offset="0.92" stop-color="#070c12" stop-opacity="0"/>\n'
        f'      <stop offset="1" stop-color="#070c12" stop-opacity="1"/>\n'
        f'    </linearGradient>\n'
        f'  </defs>\n'
        f'  <rect width="{WIDTH}" height="{HEIGHT}" fill="#070c12"/>\n'
        f'  <g>\n'
        f'    <animateTransform attributeName="transform" type="translate"\n'
        f'      from="0 0" to="{-half:.0f} 0" dur="18s" repeatCount="indefinite"/>\n'
        + "\n".join(chips) + "\n"
        f'  </g>\n'
        f'  <rect width="{WIDTH}" height="{HEIGHT}" fill="url(#fade)"/>\n'
        f'</svg>\n'
    )


def main() -> int:
    try:
        people = fetch()
    except Exception as exc:  # noqa: BLE001 - a rate limit must not break the build
        print(f"could not read contributors: {exc}")
        return 0

    people = [p for p in people if (p.get("type") or "User") != "Bot"]

    merged: dict[str, dict] = {}
    for entry in people:
        name, _ = label(entry)
        slot = merged.setdefault(name, {"login": name, "contributions": 0,
                                        "avatar_url": entry.get("avatar_url", "")})
        slot["contributions"] += int(entry.get("contributions") or 0)
        if not slot["avatar_url"]:
            slot["avatar_url"] = entry.get("avatar_url", "")
    people = sorted(merged.values(), key=lambda e: -e["contributions"])
    svg = build(people)
    if OUT.exists() and OUT.read_text() == svg:
        print("contributors unchanged")
        return 0
    OUT.write_text(svg)
    print(f"contributors written: {len(people)} names")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
