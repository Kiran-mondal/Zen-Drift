#!/usr/bin/env python3
"""Tell IndexNow that the site changed.

Bing, Yandex and a few others accept a POST of the URLs that changed and crawl them
within minutes instead of waiting for the next sitemap sweep. Google does not use
IndexNow - for Google it is the sitemap in Search Console.

The key is public by design: it is hosted at /<key>.txt so the service can check that
whoever submits URLs for this site owns it. It is not a secret, and no other secret
belongs in this file.
"""
import json
import re
import sys
import urllib.request
from pathlib import Path

SITE = "https://zendrift.quarry.dpdns.org"
KEY = "67c520948f1547bab1f52c2508954428"
ROOT = Path(__file__).resolve().parent.parent
ENDPOINT = "https://api.indexnow.org/indexnow"


def urls() -> list[str]:
    """Every public page, read from the sitemap so the two cannot drift apart."""
    text = (ROOT / "public" / "sitemap.xml").read_text(encoding="utf-8")
    return re.findall(r"<loc>([^<]+)</loc>", text)


def main() -> int:
    if not (ROOT / "public" / f"{KEY}.txt").is_file():
        print(f"missing key file public/{KEY}.txt", file=sys.stderr)
        return 1
    body = json.dumps({
        "host": SITE.split("//", 1)[1],
        "key": KEY,
        "keyLocation": f"{SITE}/{KEY}.txt",
        "urlList": urls(),
    }).encode()
    request = urllib.request.Request(
        ENDPOINT, data=body,
        headers={"Content-Type": "application/json; charset=utf-8"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            print(f"IndexNow: {response.status} for {len(urls())} urls")
            return 0 if response.status in (200, 202) else 1
    except Exception as exc:                      # noqa: BLE001 - a report, not a crash
        print(f"IndexNow failed: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
