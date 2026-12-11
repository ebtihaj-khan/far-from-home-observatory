#!/usr/bin/env python3
"""Check HDX for new Movement Distribution files and fold them into data/.

Standard library only. Raw files are streamed and never written to disk.

  python scripts/update.py                  check HDX, process anything new
  python scripts/update.py --local F [F..]  seed from files you already downloaded
  python scripts/update.py --force          reprocess every remote resource

Output layout (all under data/):
  areas/<YYYY-MM>/<ISO3>.json   one file per country per month, every area
  countries.json                one daily series per country (mean of its areas)
  meta.json                     what the dashboard shows in its header
  state.json                    resources already processed
"""
import argparse
import csv
import io
import json
import os
import statistics
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
CKAN = "https://data.humdata.org/api/3/action/package_show?id="
HEADER = ["gadm_id", "gadm_name", "country", "polygon_level",
          "home_to_ping_distance_category", "distance_category_ping_fraction", "ds"]
BAND = {"0": 0, "(0, 10)": 1, "[10, 100)": 2, "100+": 3}
SCALE = 10000  # shares are stored as integers in units of 0.0001


def load_config():
    with open(os.path.join(ROOT, "config.json"), encoding="utf-8") as f:
        return json.load(f)


def read_json(path, default):
    if not os.path.exists(path):
        return default
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"), ensure_ascii=False, sort_keys=True)
        f.write("\n")
    os.replace(tmp, path)


def http_open(url, tries=4):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "far-from-home-observatory/1.0"})
            return urllib.request.urlopen(req, timeout=120)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last = e
            time.sleep(5 * (i + 1))
    raise RuntimeError(f"could not open {url}: {last}")


def list_remote(dataset_id):
    with http_open(CKAN + dataset_id) as r:
        pkg = json.load(r)["result"]
    out = []
    for res in pkg["resources"]:
        if (res.get("format") or "").lower() != "csv":
            continue
        out.append({"id": res["id"], "name": res["name"], "size": res.get("size"),
                    "last_modified": res.get("last_modified"), "url": res["download_url"]})
    out.sort(key=lambda r: r["last_modified"] or "")
    return pkg, out


def parse(stream, countries, label):
    """Read one movement file. Returns {(country, area_id): [name, level, {date: [4 ints|None]}]}."""
    text = io.TextIOWrapper(stream, encoding="utf-8-sig", newline="")
    rows = csv.reader(text)
    header = next(rows)
    if header != HEADER:
        raise RuntimeError(f"{label}: unexpected header {header}")
    keep = set(countries) if countries else None
    acc = {}
    n = 0
    for r in rows:
        if len(r) != 7:
            raise RuntimeError(f"{label}: malformed row {r}")
        iso = r[2]
        if keep is not None and iso not in keep:
            continue
        b = BAND.get(r[4])
        if b is None:
            raise RuntimeError(f"{label}: unknown distance band {r[4]!r}")
        a = acc.get((iso, r[0]))
        if a is None:
            a = acc[(iso, r[0])] = [r[1], int(r[3]), {}]
        vals = a[2].get(r[6])
        if vals is None:
            vals = a[2][r[6]] = [None, None, None, None]
        vals[b] = round(float(r[5]) * SCALE)
        n += 1
    return acc, n


def validate(acc, n, cfg, label):
    if n == 0:
        raise RuntimeError(f"{label}: no rows kept")
    if len(acc) < cfg.get("min_areas", 1):
        raise RuntimeError(f"{label}: only {len(acc)} areas, expected at least {cfg.get('min_areas')}")
    dev = cnt = 0
    for _, (_, _, days) in zip(range(2000), acc.values()):
        for v in days.values():
            if None not in v:
                dev += abs(sum(v) - SCALE)
                cnt += 1
    if cnt and dev / cnt / SCALE > 0.05:
        raise RuntimeError(f"{label}: distance shares do not add to 1 (mean deviation {dev / cnt / SCALE:.3f})")


def merge_areas(acc):
    """Write per-country per-month files. Newer data overwrites older data for the same area and date."""
    groups = {}
    for (iso, aid), (name, level, days) in acc.items():
        for date, vals in days.items():
            groups.setdefault((date[:7], iso), {}).setdefault(aid, [name, level, {}])[2][date] = vals
    for (month, iso), areas in groups.items():
        path = os.path.join(DATA, "areas", month, iso + ".json")
        old = read_json(path, None)
        merged = {}
        if old:
            nd = len(old["dates"])
            for aid, name, level, flat in old["areas"]:
                merged[aid] = [name, level, {d: flat[i * 4:i * 4 + 4] for i, d in enumerate(old["dates"])}]
        for aid, (name, level, days) in areas.items():
            m = merged.setdefault(aid, [name, level, {}])
            m[0], m[1] = name, level
            m[2].update(days)
        dates = sorted({d for m in merged.values() for d in m[2]})
        out = []
        for aid in sorted(merged):
            name, level, days = merged[aid]
            flat = []
            for d in dates:
                flat.extend(days.get(d, [None] * 4))
            out.append([aid, name, level, flat])
        write_json(path, {"dates": dates, "areas": out})


PANEL_MIN = 0.9  # an area joins the country panel when it has data on this share of the country's dates
DAY_MIN = 0.8    # a day counts when this share of the panel has data


def country_panel(areas):
    """Daily country mean over a fixed panel of areas.
    areas: {area_id: [level, {date: [4 ints]}]}. Returns ({date: [4 ints]}, panel size) or None."""
    dates = sorted({d for _, days in areas.values() for d in days})
    need = PANEL_MIN * len(dates)
    eligible = [a for a in areas.values() if len(a[1]) >= need]
    if not eligible:
        return None
    finest = max(a[0] for a in eligible)
    panel = [a[1] for a in eligible if a[0] == finest]
    out = {}
    for d in dates:
        vs = [days[d] for days in panel if d in days]
        if len(vs) < DAY_MIN * len(panel):
            continue
        out[d] = [round(sum(v[b] for v in vs) / len(vs)) for b in range(4)]
    return out, len(panel)


EVENT_Z = 5            # robust z-score of the daily home share against the usual for that weekday
EVENT_MIN_PTS = 1.0    # and a difference of at least this many points
EVENT_WINDOW = 120     # days of continuous data used to find the usual level
EVENT_MIN_DAYS = 56
EVENT_MIN_AREAS = 20   # same cutoff as the dashboard rankings
SHARED_MIN = 5         # countries unusual on the same day


def find_events(result):
    """Flag days when the home share of a country was far from usual for that weekday.
    Usual = median of the same weekday over the latest continuous run of daily data."""
    from datetime import date
    per_country, by_day = {}, {}
    for iso, c in result.items():
        if c["n"] < EVENT_MIN_AREAS:
            continue
        dates = [date.fromisoformat(d) for d in c["dates"]]
        vals = [c["v"][i * 4] / SCALE for i in range(len(dates))]
        start = len(dates) - 1
        while start > 0 and (dates[start] - dates[start - 1]).days <= 3:
            start -= 1
        idx = [i for i in range(start, len(dates)) if (dates[-1] - dates[i]).days < EVENT_WINDOW]
        if len(idx) < EVENT_MIN_DAYS:
            continue
        by_wd = {}
        for i in idx:
            by_wd.setdefault(dates[i].weekday(), []).append(vals[i])
        usual = {w: statistics.median(a) for w, a in by_wd.items()}
        res = [vals[i] - usual[dates[i].weekday()] for i in idx]
        mad = max(statistics.median(abs(r) for r in res), 0.0005)
        for i, r in zip(idx, res):
            z = r / (1.4826 * mad)
            if abs(z) >= EVENT_Z and abs(r) * 100 >= EVENT_MIN_PTS:
                d = c["dates"][i]
                per_country.setdefault(iso, []).append([d, round(z, 1), round(r * 100, 2), round(vals[i], 4), round(usual[dates[i].weekday()], 4)])
                day = by_day.setdefault(d, [0, 0, 0])
                day[0] += 1
                day[1 if r > 0 else 2] += 1
    days = sorted([d, *v] for d, v in by_day.items() if v[0] >= SHARED_MIN)
    return {"band": 0, "z_min": EVENT_Z, "min_points": EVENT_MIN_PTS, "window_days": EVENT_WINDOW,
            "shared_min": SHARED_MIN, "countries": per_country, "days": days}


def rebuild_countries():
    """Rebuild countries.json from every stored area file, one country at a time."""
    root = os.path.join(DATA, "areas")
    months = sorted(m for m in os.listdir(root) if m[:2] == "20")
    isos = sorted({fn[:-5] for m in months for fn in os.listdir(os.path.join(root, m)) if fn.endswith(".json")})
    result = {}
    for iso in isos:
        areas = {}
        for m in months:
            f = read_json(os.path.join(root, m, iso + ".json"), None)
            if not f:
                continue
            for aid, _name, level, flat in f["areas"]:
                a = areas.setdefault(aid, [level, {}])
                for k, d in enumerate(f["dates"]):
                    v = flat[k * 4:k * 4 + 4]
                    if None not in v:
                        a[1][d] = v
        res = country_panel(areas)
        if not res or not res[0]:
            continue
        series, n = res
        dates = sorted(series)
        result[iso] = {"dates": dates, "v": [x for d in dates for x in series[d]], "n": n}
    if len(result) < 20:
        raise RuntimeError(f"country rebuild produced only {len(result)} countries")
    write_json(os.path.join(DATA, "countries.json"), result)
    events = find_events(result)
    os.makedirs(os.path.join(DATA, "derived"), exist_ok=True)
    write_json(os.path.join(DATA, "derived", "events.json"), events)
    print(f"events: {sum(len(v) for v in events['countries'].values())} flagged days in {len(events['countries'])} countries, {len(events['days'])} shared days", flush=True)
    return len(result)


def write_meta(cfg, pkg, state):
    cs = read_json(os.path.join(DATA, "countries.json"), {})
    dates = sorted({d for c in cs.values() for d in c["dates"]})
    months = sorted(m for m in os.listdir(os.path.join(DATA, "areas")) if m[:2] == "20") if os.path.isdir(os.path.join(DATA, "areas")) else []
    write_json(os.path.join(DATA, "meta.json"), {
        "dataset_id": cfg["dataset_id"],
        "source_title": (pkg or {}).get("title", "Movement Distribution"),
        "source_url": "https://data.humdata.org/dataset/" + cfg["dataset_id"],
        "first_date": dates[0] if dates else None,
        "last_date": dates[-1] if dates else None,
        "n_dates": len(dates),
        "n_countries": len(cs),
        "months": months,
        "checked_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "resources_processed": len(state),
        "scale": SCALE,
    })


def ingest(stream, cfg, label):
    acc, n = parse(stream, cfg.get("countries"), label)
    validate(acc, n, cfg, label)
    merge_areas(acc)
    print(f"{label}: {n} rows, {len(acc)} areas", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--local", nargs="*", help="seed from downloaded files, oldest first")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--rebuild", action="store_true", help="rebuild countries.json from stored area files and stop")
    args = ap.parse_args()
    cfg = load_config()
    state_path = os.path.join(DATA, "state.json")
    state = read_json(state_path, {})
    pkg = None
    try:
        pkg, remote = list_remote(cfg["dataset_id"])
    except RuntimeError as e:
        if not args.local:
            raise
        print("warning:", e)
        remote = []

    pending = {}
    stamp = lambda: datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    if args.rebuild:
        print(f"rebuilt {rebuild_countries()} countries", flush=True)
    elif args.local:
        for path in args.local:
            with open(path, "rb") as f:
                ingest(f, cfg, os.path.basename(path))
            size = os.path.getsize(path)
            for r in remote:
                if str(r["size"]) == str(size) and r["id"] not in state:
                    pending[r["id"]] = {k: r[k] for k in ("name", "size", "last_modified", "url")}
                    pending[r["id"]]["processed_at"] = stamp()
                    break
        print(f"rebuilt {rebuild_countries()} countries", flush=True)
    else:
        todo = [r for r in remote if args.force or r["id"] not in state
                or state[r["id"]].get("last_modified") != r["last_modified"]
                or str(state[r["id"]].get("size")) != str(r["size"])]
        print(f"{len(remote)} resources on HDX, {len(todo)} new or changed", flush=True)
        for r in todo:
            with http_open(r["url"]) as resp:
                ingest(resp, cfg, r["name"])
            pending[r["id"]] = {k: r[k] for k in ("name", "size", "last_modified", "url")}
            pending[r["id"]]["processed_at"] = stamp()
        if not todo:
            return 0
        print(f"rebuilt {rebuild_countries()} countries", flush=True)
    # Record the files as processed only after the country rebuild has worked.
    state.update(pending)
    write_json(state_path, state)
    write_meta(cfg, pkg, state)
    return 0


if __name__ == "__main__":
    sys.exit(main())
