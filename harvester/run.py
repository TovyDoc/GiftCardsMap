"""Run harvesters and update data/<source>.json safely.

Usage: python -m harvester.run [buyme] [swish]   (default: all sources, then merge)

The old file is kept when a source fails or returns suspiciously few places.
Every run is recorded in data/status.json; the exit code is 1 if any source failed,
so a scheduler (e.g. GitHub Actions) reports the failure.
"""
import os
import sys
import traceback

from harvester import merge
from harvester.common import load_json, now_iso, write_json
from harvester.sources import buyme, swish

SOURCES = {"buyme": buyme, "swish": swish}
DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
MIN_RATIO = 0.8  # new count below 80% of the previous count is treated as a failure


def run_source(name):
    path = os.path.join(DATA_DIR, f"{name}.json")
    old = load_json(path, {})
    old_places = old.get("places", [])
    places = SOURCES[name].harvest(previous=old_places)
    if old_places and len(places) < len(old_places) * MIN_RATIO:
        raise RuntimeError(f"{name}: {len(places)} places vs {len(old_places)} before; old data kept")
    write_json(path, {"source": name, "updated": now_iso(), "count": len(places), "places": places})
    return len(places)


def main(names):
    os.makedirs(DATA_DIR, exist_ok=True)
    status_path = os.path.join(DATA_DIR, "status.json")
    status = load_json(status_path, {})
    ok = True
    for name in names:
        entry = status.get(name, {})
        entry["last_run"] = now_iso()
        try:
            entry["count"] = run_source(name)
            entry["last_success"] = entry["last_run"]
            entry["error"] = None
        except Exception as e:
            ok = False
            entry["error"] = str(e)
            traceback.print_exc()
            print(f"FAILED: {name}: {e}", file=sys.stderr)
        status[name] = entry
    write_json(status_path, status)
    # Rebuild places.json from whatever source files are current (old ones if a source failed)
    try:
        merge.build()
    except Exception as e:
        ok = False
        traceback.print_exc()
        print(f"FAILED: merge: {e}", file=sys.stderr)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:] or list(SOURCES)))
