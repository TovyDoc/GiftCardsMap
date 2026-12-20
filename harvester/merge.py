"""Merge data/<source>.json files into data/places.json, the file the app reads.

- maps each card's own categories to one shared set of category groups;
- gives BuyMe chains (which have no branch list) the branches of the same chain
  from the Swish list, matched by name only (marked with "branches_from");
- adds coordinates from the geocoding cache;
- adds a short description from data/descriptions.json (keyed by desc_key(name)).

Usage: python -m harvester.merge [--geocode-limit N]
"""
import os
import re
import sys

from harvester.common import load_json, now_iso, write_json
from harvester.geocode import geocode, query_for

DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")

CARDS = {
    "buyme": {"name": "BUYME ALL", "url": "https://buyme.co.il/supplier/13438757"},
    "swish": {"name": "Swish Unique כללית", "url": "https://swish.co.il/home/day-giftcard/product-72261"},
}

# group -> (labels, source categories of both cards)
GROUPS = {
    "food":      ({"he": "מסעדות וקולינריה", "ru": "Рестораны и еда", "en": "Food & dining"},
                  ["מסעדות ובתי קפה", "מסעדות וקולינריה", "יקבים וקולינריה"]),
    "groceries": ({"he": "סופרמרקטים ופארם", "ru": "Супермаркеты и аптеки", "en": "Groceries & pharmacy"},
                  ["רשתות שיווק מזון ופארמה"]),
    "fashion":   ({"he": "אופנה", "ru": "Одежда и обувь", "en": "Fashion"},
                  ["אופנה ולייף סטייל", "אופנה ושופינג"]),
    "home":      ({"he": "לבית", "ru": "Для дома", "en": "Home"},
                  ["הכל לבית", "לבית", "צרכנות"]),
    "hotels":    ({"he": "מלונות ונופש", "ru": "Отели и отдых", "en": "Hotels"},
                  ["אירוח ונופש", "מלונות ונופש"]),
    "spa":       ({"he": "ספא וטיפוח", "ru": "Спа и уход", "en": "Spa & beauty"},
                  ["ספא וטיפולים משלימים", "ספא וימי כיף", "טיפוח ויופי", "לגוף ולנפש"]),
    "leisure":   ({"he": "בילוי, חוויות ותרבות", "ru": "Досуг и культура", "en": "Leisure & culture"},
                  ["בילוי ופנאי", "חוויות", "תרבות ופנאי", "תרבות"]),
    "fitness":   ({"he": "ספורט וכושר", "ru": "Спорт и фитнес", "en": "Fitness"},
                  ["בריאות וכושר"]),
    "kids":      ({"he": "תינוקות וילדים", "ru": "Дети", "en": "Kids"},
                  ["תינוקות וילדים"]),
    "workshops": ({"he": "סדנאות והעשרה", "ru": "Мастер-классы", "en": "Workshops"},
                  ["סדנאות והעשרה"]),
    "online":    ({"he": "רכישה אונליין", "ru": "Онлайн-покупки", "en": "Online shopping"},
                  ["רכישה אונליין"]),
    "other":     ({"he": "אחר", "ru": "Другое", "en": "Other"}, []),
}
GROUP_OF = {cat: g for g, (_, cats) in GROUPS.items() for cat in cats}


def _norm(name):
    name = (name or "").lower().replace("&amp;", "&")
    name = re.sub(r"[^\w\s&]", " ", name)
    return re.sub(r"\s+", " ", name).strip()


def desc_key(name):
    """Key of data/descriptions.json: lowercased name, non-word runs to one space."""
    return re.sub(r"[^\w]+", " ", (name or "").lower()).strip()


def _swish_chain_index(swish_places):
    """Normalized name / alias -> Swish place with branches (only unambiguous names)."""
    index, dupes = {}, set()
    for p in swish_places:
        if not p["branches"]:
            continue
        for key in {_norm(p["name"])} | {_norm(k) for k in p["keywords"]}:
            if key in index and index[key]["id"] != p["id"]:
                dupes.add(key)
            index[key] = p
    for k in dupes:
        del index[k]
    return index


def borrow_branches(buyme_places, swish_places):
    index = _swish_chain_index(swish_places)
    count = 0
    for p in buyme_places:
        if p["branches"] or p["online"] and not p.get("branch_locator_url"):
            continue
        if "נבחרים" in (p["name"] or ""):  # "selected branches": the full list would be wrong
            continue
        parts = [p["name"]] + re.split(r"\s[-–|]\s", p["name"] or "")
        hit = next((index[_norm(x)] for x in parts if _norm(x) in index), None)
        if hit:
            p["branches"] = [dict(b) for b in hit["branches"]]
            p["branches_from"] = hit["id"]
            count += 1
    return count


def build(geocode_limit=500, log=print):
    sources = {}
    for name in CARDS:
        data = load_json(os.path.join(DATA_DIR, f"{name}.json"))
        if data:
            sources[name] = data
        else:
            log(f"merge: {name}.json missing, skipped")
    if not sources:
        raise RuntimeError("merge: no source data")

    if "buyme" in sources and "swish" in sources:
        n = borrow_branches(sources["buyme"]["places"], sources["swish"]["places"])
        log(f"merge: {n} BuyMe chains got branches from Swish")

    places = [p for s in sources.values() for p in s["places"]]
    queries = [query_for(b) for p in places for b in p["branches"]]
    cache = geocode(queries, os.path.join(DATA_DIR, "geocache.json"), limit=geocode_limit, log=log)

    descriptions = load_json(os.path.join(DATA_DIR, "descriptions.json")) or {}
    located = described = 0
    for p in places:
        p["group"] = GROUP_OF.get(p.get("category"), "other")
        p["description"] = descriptions.get(desc_key(p["name"]))
        described += bool(p["description"])
        for b in p["branches"]:
            hit = cache.get(query_for(b))
            if hit:
                b["lat"], b["lng"] = hit[0], hit[1]
                if len(hit) > 2:
                    b["approx"] = True  # city centre only
                located += 1
            for k in [k for k, v in b.items() if v is None]:
                del b[k]  # keep the file small
        for k in [k for k, v in p.items() if v is None or v == []]:
            if k != "branches":
                del p[k]

    total = sum(len(p["branches"]) for p in places)
    log(f"merge: {len(places)} places, {total} branches, {located} with coordinates, "
        f"{described} with descriptions")
    write_json(os.path.join(DATA_DIR, "places.json"), {
        "updated": now_iso(),
        "sources": {k: v.get("updated") for k, v in sources.items()},
        "cards": CARDS,
        "groups": {g: labels for g, (labels, _) in GROUPS.items()},
        "places": places,
    }, compact=True)


if __name__ == "__main__":
    limit = int(sys.argv[sys.argv.index("--geocode-limit") + 1]) if "--geocode-limit" in sys.argv else 500
    build(geocode_limit=limit)
