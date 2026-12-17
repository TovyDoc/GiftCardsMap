"""Swish Unique harvester.

How the site delivers data (found by inspecting network traffic):
- The product page is a Next.js app. The full list of places ("chains") is embedded
  in the page HTML as React Server Components payload (self.__next_f.push(...)).
- Branches of a chain are loaded on click by a Next.js server action
  "getBranchesByChain": POST to the page URL with header `next-action: <id>` and
  body `[chainId, categoryNumber, null]`. The action id changes on every site deploy,
  so it is looked up in the page's JS chunks on each run.
"""
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor

from harvester.common import clean, html_to_text, http

BASE = "https://swish.co.il"
PRODUCT = 72261
PAGE_URL = f"{BASE}/home/day-giftcard/product-{PRODUCT}"
ONLINE_TAG = "רכישה אונליין"
MIN_PLACES = 500  # the list had ~1076 places in Dec 2026; fewer means something broke


def _flight_text(page):
    """Concatenate the RSC payload chunks embedded in the HTML."""
    parts = []
    for m in re.finditer(r'self\.__next_f\.push\((\[.*?\])\)</script>', page, re.S):
        try:
            arr = json.loads(m.group(1))
        except ValueError:
            continue
        if len(arr) > 1 and isinstance(arr[1], str):
            parts.append(arr[1])
    return "".join(parts)


def _json_objects_at(text, pattern):
    """Decode every JSON object whose start matches the regex pattern."""
    dec = json.JSONDecoder()
    for m in re.finditer(pattern, text):
        try:
            yield dec.raw_decode(text, m.start())[0]
        except ValueError:
            pass


def _text_rows(text):
    """Collect RSC text rows "<id>:T<hex byte length>,<text>".
    Long strings are sent this way and referenced from JSON as "$<id>"."""
    data = text.encode("utf-8")
    rows = {}
    for m in re.finditer(rb'([0-9a-f]{1,8}):T([0-9a-f]+),', data):
        start = m.end()
        rows[m.group(1).decode()] = data[start:start + int(m.group(2), 16)].decode("utf-8", "replace")
    return rows


def _resolve(value, rows):
    """Replace an RSC reference "$<id>" with its text; unescape "$$"."""
    if not isinstance(value, str) or not value.startswith("$"):
        return value
    if value.startswith("$$"):
        return value[1:]
    if value == "$undefined":
        return None
    ref = value[1:]
    if ref in rows:
        return rows[ref]
    raise RuntimeError(f"unresolved RSC reference {value!r}")


def _find_action_id(page):
    for src in sorted(set(re.findall(r'/_next/static/chunks/[0-9a-f]+\.js', page))):
        js = http(BASE + src)
        m = re.search(r'createServerReference\)\("([0-9a-f]+)",[^)]*?"getBranchesByChain"\)', js)
        if m:
            return m.group(1)
    raise RuntimeError("server action getBranchesByChain not found in JS chunks")


def _fetch_branches(action_id, chain):
    body = json.dumps([chain["chainId"], chain["categoryNumber"], None]).encode()
    text = http(PAGE_URL, data=body, headers={
        "Accept": "text/x-component",
        "Content-Type": "text/plain;charset=UTF-8",
        "next-action": action_id,
    })
    # The result row ("1:{...}") is not always on its own line, so search by content
    for obj in _json_objects_at(text, r'\{"status":(?:true|false),"data":\{"branchesByChainID"'):
        if not obj.get("status"):
            raise RuntimeError(f"action returned status=false for chain {chain['chainId']}")
        branches = obj["data"]["branchesByChainID"] or []
        if any(isinstance(b.get("mustToKnow"), str) and b["mustToKnow"].startswith("$") for b in branches):
            rows = _text_rows(text)
            for b in branches:
                b["mustToKnow"] = _resolve(b.get("mustToKnow"), rows)
        return branches
    raise RuntimeError(f"no action result for chain {chain['chainId']}")


def _branch(b, chain_terms):
    street = " ".join(x for x in (clean(b.get("storeAddress")), clean(b.get("storeStreetNumber"))) if x)
    out = {
        "name": clean(b.get("branchName")),
        "city": clean(b.get("cityName")),
        "address": street or None,
        "phone": clean(b.get("phone")),
    }
    if b.get("kosher") == "1":
        out["kosher"] = True
    terms = html_to_text(b.get("mustToKnow"))
    if terms and terms != chain_terms:
        out["terms"] = terms  # branch-specific conditions only
    return out


def harvest(previous=None, workers=4, log=print):
    """Return a list of places. `previous` (old places list) is used as a fallback
    for chains whose branch request failed, so one bad request does not wipe data."""
    prev_by_id = {p["id"]: p for p in (previous or [])}

    page = http(PAGE_URL)
    flight = _flight_text(page)
    rows = _text_rows(flight)
    chains = {}
    for o in _json_objects_at(flight, r'\{"categoryNumber":'):
        if "chainId" in o and "storeName" in o:
            for k, v in o.items():
                o[k] = _resolve(v, rows)
            chains[o["chainId"]] = o
    chains = list(chains.values())
    log(f"swish: {len(chains)} places in list")
    if len(chains) < MIN_PLACES:
        raise RuntimeError(f"swish: only {len(chains)} places, expected >= {MIN_PLACES}")

    action_id = _find_action_id(page)
    log(f"swish: action id {action_id}")

    def work(c):
        try:
            return c, _fetch_branches(action_id, c), None
        except Exception as e:
            return c, None, e

    results = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for i, res in enumerate(pool.map(work, chains), 1):
            results.append(res)
            if i % 100 == 0:
                log(f"swish: {i}/{len(chains)}")

    # Bot protection sometimes answers 403 under load: retry failures slowly, one by one
    retry = [k for k, (_, _, err) in enumerate(results) if err is not None]
    if retry:
        log(f"swish: retrying {len(retry)} failed branch requests")
        time.sleep(30)
        for k in retry:
            results[k] = work(results[k][0])
            time.sleep(2)

    places, failed = [], 0
    for c, branches, err in results:
        pid = f"swish:{c['chainId']}"
        terms = html_to_text(c.get("mustToKnow"))
        online = (clean(c.get("tagName")) == ONLINE_TAG)
        if err is not None:
            failed += 1
            log(f"swish: branches failed for {pid}, keeping previous branches: {err}")
            branch_list = prev_by_id.get(pid, {}).get("branches", [])
        else:
            branch_list = [_branch(b, terms) for b in branches]
        # Online shops come with a dummy branch ("מיקומים שונים", address "."); drop those
        branch_list = [b for b in branch_list if b["city"] and "שונים" not in b["city"]]
        places.append({
            "id": pid,
            "card": "swish",
            "name": clean(c.get("storeName")),
            "category": clean(c.get("tagName")),
            "keywords": [k for k in (clean(x) for x in (c.get("searchKeyWords") or "").split(";")) if k],
            "website": clean(c.get("webSite")),
            "logo": clean(c.get("logo")),
            "online": online,
            "terms": terms or None,
            "branches": branch_list,
        })

    log(f"swish: done, {len(places)} places, "
        f"{sum(len(p['branches']) for p in places)} branches, {failed} branch requests failed")
    if failed > len(chains) * 0.1:
        raise RuntimeError(f"swish: {failed} of {len(chains)} branch requests failed")
    return places
