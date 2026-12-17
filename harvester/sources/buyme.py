"""BUYME ALL harvester.

Based on harvester/sources/buyme.py from github.com/shmuel2023/giftwallet.
The card's businesses come from one public JSON: https://buyme.co.il/brands/<id>/options.
The site is behind Cloudflare, which blocks plain HTTP clients; curl_cffi with a
Chrome TLS fingerprint passes without a headless browser.

BuyMe gives a street address only for single-location businesses. Chains have just a
link to their own branch locator; their branches are filled in later by merge.py
when the same chain is on the Swish list.
"""
import json

from curl_cffi import requests

from harvester.common import clean, html_to_text

BASE = "https://buyme.co.il"
SUPPLIER_ID = 13438757  # BUYME ALL
FILES = f"{BASE}/files/"
MIN_PLACES = 700  # the list had ~1400 places in Dec 2026; fewer means something broke

REGION_NATIONWIDE = 3015  # "סניפים בפריסה ארצית"
REGION_ONLINE = 3038      # "מימוש אונליין"
MARKETING_CATEGORIES = {"אל תפספסו", "חדש על המדף", "מחבקים מילואימניקים"}


def _url(u):
    """Drop BuyMe's utm tracking suffix."""
    u = clean(u)
    if not u:
        return None
    for marker in ("?utm_", "&utm_"):
        if marker in u:
            u = u[:u.index(marker)]
    return u.rstrip("/?") or None


def _search_terms(raw):
    try:
        terms = json.loads(raw or "[]")
    except ValueError:
        return []
    # Drop internal tags (#tag#) and test markers
    return [t.strip() for t in terms if t and t.strip() and not t.startswith("#") and t != "בדיקה"]


def fetch_raw(log=print):
    try:
        r = requests.get(f"{BASE}/brands/{SUPPLIER_ID}/options", impersonate="chrome", timeout=90,
                         headers={"Accept": "application/json", "Referer": f"{BASE}/brands/{SUPPLIER_ID}"})
        r.raise_for_status()
        return r.json()
    except Exception as e:
        # Cloudflare blocks datacenter IPs (e.g. GitHub Actions) for plain clients
        log(f"buyme: direct request failed ({e}); trying a headless browser")
        return _fetch_with_browser(log)


def _fetch_with_browser(log):
    """Open the card page in headless Chromium (passes the Cloudflare check),
    then fetch the JSON from inside the page."""
    import time
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--disable-blink-features=AutomationControlled"])
        page = browser.new_page(locale="he-IL", user_agent=(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"))
        page.goto(f"{BASE}/brands/{SUPPLIER_ID}", wait_until="domcontentloaded", timeout=90000)
        text = None
        for _ in range(12):  # Cloudflare challenge may take a few seconds
            time.sleep(5)
            text = page.evaluate(
                "async (id) => { const r = await fetch(`/brands/${id}/options`,"
                " {headers: {Accept: 'application/json'}}); return r.ok ? r.text() : null; }",
                SUPPLIER_ID)
            if text and text.lstrip().startswith("{"):
                break
        browser.close()
    if not text or not text.lstrip().startswith("{"):
        raise RuntimeError("buyme: blocked also in headless browser")
    log("buyme: fetched via headless browser")
    return json.loads(text)


def harvest(previous=None, log=print):
    raw = fetch_raw(log)
    places, seen = [], set()
    for b in raw.get("brands", []):
        if b["id"] in seen:
            continue
        seen.add(b["id"])
        region_ids = {r["region_id"] for r in b.get("supplier_regions") or []}
        cats = [c["name"] for c in b.get("categories_on_brands") or []
                if c["name"] not in MARKETING_CATEGORIES]
        address = clean(b.get("googleMapAddr"))
        places.append({
            "id": f"buyme:{b['id']}",
            "card": "buyme",
            "name": clean(b.get("title")),
            "category": cats[0] if cats else None,
            "keywords": _search_terms(b.get("searchTerms")),
            "website": _url(b.get("siteWeb") or b.get("siteLink")),
            "logo": FILES + b["logo"] if b.get("logo") else None,
            "online": bool(b.get("online_redeem")) or REGION_ONLINE in region_ids,
            "terms": html_to_text(b.get("smallPrint")) or None,
            "phone": clean(b.get("phone")),
            "reservation_url": _url(b.get("reservation_url")),
            "branch_locator_url": _url(b.get("siteAddress")),
            "nationwide": REGION_NATIONWIDE in region_ids,
            # BuyMe address is one "street, city" string
            "branches": [{"name": None, "city": None, "address": address,
                          "phone": clean(b.get("phone"))}] if address else [],
        })
    log(f"buyme: {len(places)} places, {sum(1 for p in places if p['branches'])} with address")
    if len(places) < MIN_PLACES:
        raise RuntimeError(f"buyme: only {len(places)} places, expected >= {MIN_PLACES}")
    return places
