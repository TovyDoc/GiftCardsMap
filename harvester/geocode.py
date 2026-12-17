"""Address -> coordinates via OpenStreetMap Nominatim, with a permanent cache.

Based on harvester/geocode.py from github.com/shmuel2023/giftwallet.
Nominatim allows at most 1 request per second, so each run geocodes at most
`limit` new addresses; the cache (data/geocache.json) keeps every result,
including misses (null), so an address is looked up only once.
"""
import json
import re
import time
import urllib.parse

from harvester.common import http, load_json, write_json

URL = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "GiftCardsMap-harvester/1.0 (personal non-commercial project)"


def query_for(branch):
    """Build the lookup string for a branch: 'street N, city'."""
    parts = [branch.get("address"), branch.get("city")]
    q = ", ".join(p for p in parts if p)
    return re.sub(r"\s+", " ", q).strip() or None


ABBREVIATIONS = {'ת"א': "תל אביב", "ת``א": "תל אביב", 'י-ם': "ירושלים", 'ב"ש': "באר שבע",
                 'אזה"ת': "אזור התעשייה", 'א.ת.': "אזור התעשייה", 'א"ת': "אזור התעשייה"}


def _variants(q):
    """Progressively simpler versions of a query; the last one is the city alone."""
    out = [q]
    s = re.sub(r"\([^)]*\)", " ", q)
    for k, v in ABBREVIATIONS.items():
        s = s.replace(k, v)
    s = re.sub(r"(^|\s)(רחוב|רח'|שד'|שדרות)\s", " ", s)
    s = re.sub(r"\s+", " ", s).strip(" ,")
    out.append(s)
    city = None
    if "," in s:
        street, city = (x.strip() for x in s.rsplit(",", 1))
        out.append(re.sub(r"\s*\d+[א-ת]?\s*$", "", street).strip() + ", " + city)  # without house number
    return list(dict.fromkeys(v for v in out if v)), city


def _search(q, city_only=False):
    params = {"format": "json", "limit": 1, "countrycodes": "il", "accept-language": "he"}
    if city_only:
        params.update(city=q, featureType="settlement")  # avoid streets named after a town
    else:
        params["q"] = q
    url = URL + "?" + urllib.parse.urlencode(params)
    hits = json.loads(http(url, headers={"User-Agent": USER_AGENT}))
    time.sleep(1.1)  # Nominatim usage policy: max 1 request per second
    return (round(float(hits[0]["lat"]), 6), round(float(hits[0]["lon"]), 6)) if hits else None


def _lookup(q):
    """Return [lat, lng] for an address match, [lat, lng, "city"] for a city-only
    fallback, or None."""
    variants, city = _variants(q)
    for v in variants:
        hit = _search(v)
        if hit:
            return [hit[0], hit[1]]
    hit = _search(city, city_only=True) if city else None
    return [hit[0], hit[1], "city"] if hit else None


def geocode(queries, cache_path, limit=500, log=print):
    """Fill the cache for up to `limit` new queries; return the cache dict."""
    cache = load_json(cache_path, {})
    todo = sorted({q for q in queries if q and q not in cache})
    log(f"geocode: {len(todo)} new addresses, doing up to {limit}")
    done = 0
    try:
        for q in todo[:limit]:
            try:
                cache[q] = _lookup(q)
            except Exception as e:
                log(f"geocode failed for {q!r}: {e}")  # not cached: retried next run
            done += 1
            if done % 100 == 0:
                write_json(cache_path, cache)  # save progress on long runs
                log(f"geocode: {done}/{min(limit, len(todo))}")
    finally:
        write_json(cache_path, cache)
    return cache
