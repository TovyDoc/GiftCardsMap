"""Shared helpers: HTTP with retries, HTML cleanup, safe JSON writing."""
import gzip
import html
import json
import os
import re
import time
import urllib.request
from datetime import datetime, timezone

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")


def http(url, data=None, headers=None, retries=3, timeout=90):
    """GET (or POST when data is given) and return the decoded body."""
    hdrs = {"User-Agent": UA, "Accept-Encoding": "gzip", "Accept-Language": "he,en;q=0.8"}
    hdrs.update(headers or {})
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, data=data, headers=hdrs,
                                         method="POST" if data is not None else "GET")
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
                return raw.decode("utf-8")
        except Exception as e:  # network errors, HTTP 5xx, bot protection
            last_err = e
            time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"request failed: {url}: {last_err}")


def html_to_text(s):
    """Turn the sites' Word-style HTML snippets into plain text lines."""
    if not s:
        return ""
    s = re.sub(r"(?i)<br\s*/?>|</p>|</li>|</div>", "\n", s)
    s = re.sub(r"(?i)<li[^>]*>", "\n- ", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(html.unescape(s)).replace("\xa0", " ")
    lines = [re.sub(r"\s+", " ", x).strip() for x in s.splitlines()]
    return "\n".join(x for x in lines if x)


def clean(s):
    """Trim a string field; map empty / placeholder values to None."""
    if s is None:
        return None
    s = re.sub(r"\s+", " ", str(s)).strip()
    return None if s in ("", ".", "0", "-") else s


def now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_json(path, default=None):
    if not os.path.exists(path):
        return default
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path, obj, compact=False):
    """Write atomically, so a crash never leaves a half-written file."""
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        if compact:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)
