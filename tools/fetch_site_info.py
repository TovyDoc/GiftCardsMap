"""Collect <title> and meta description from each place's own website.

Used as source material for the short Russian descriptions in data/descriptions.json.
Output: work/siteinfo.json {website: {"title": ..., "description": ...} or null}.
Usage: .venv\\Scripts\\python.exe -m tools.fetch_site_info
"""
import html
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor

from curl_cffi import requests

OUT = "work/siteinfo.json"
META_RE = re.compile(r'<meta\s[^>]*>', re.I | re.S)
ATTR_RE = re.compile(r'([\w:-]+)\s*=\s*("([^"]*)"|\'([^\']*)\')', re.S)
TITLE_RE = re.compile(r'<title[^>]*>(.*?)</title>', re.I | re.S)


def _text(s):
    s = html.unescape(html.unescape(s or ""))
    return re.sub(r"\s+", " ", s).strip()[:400] or None


def _decode(r):
    raw = r.content[:400_000]
    m = re.search(rb'charset=["\']?([\w-]+)', raw[:3000], re.I)
    for enc in ([m.group(1).decode()] if m else []) + ["utf-8", "cp1255"]:
        try:
            return raw.decode(enc)
        except (LookupError, UnicodeDecodeError):
            pass
    return raw.decode("utf-8", "replace")


def fetch(url):
    try:
        r = requests.get(url if url.startswith("http") else "https://" + url,
                         impersonate="chrome", timeout=20, allow_redirects=True)
        if r.status_code >= 400:
            return url, None
        page = _decode(r)
    except Exception:
        return url, None
    info = {"title": None, "description": None}
    m = TITLE_RE.search(page)
    if m:
        info["title"] = _text(m.group(1))
    for tag in META_RE.findall(page):
        attrs = {k.lower(): (v1 or v2) for k, _, v1, v2 in ATTR_RE.findall(tag)}
        key = (attrs.get("name") or attrs.get("property") or "").lower()
        if key in ("description", "og:description") and attrs.get("content") and not info["description"]:
            info["description"] = _text(attrs["content"])
    return url, info if (info["title"] or info["description"]) else None


def main():
    places = json.load(open("data/places.json", encoding="utf-8"))["places"]
    old = json.load(open(OUT, encoding="utf-8")) if os.path.exists(OUT) else {}
    urls = sorted({p["website"] for p in places if p.get("website")} - set(old))
    print(f"fetching {len(urls)} sites")
    with ThreadPoolExecutor(max_workers=16) as pool:
        for i, (url, info) in enumerate(pool.map(fetch, urls), 1):
            old[url] = info
            if i % 200 == 0:
                print(f"{i}/{len(urls)}", flush=True)
    os.makedirs("work", exist_ok=True)
    json.dump(old, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("ok", sum(1 for v in old.values() if v), "of", len(old))


if __name__ == "__main__":
    main()
