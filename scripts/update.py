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


def country_series(acc):
    """Mean share per country per day, over the finest polygon level the country has."""
    finest = {}
    for (iso, _), (_, level, _) in acc.items():
        finest[iso] = max(finest.get(iso, 0), level)
    sums = {}
    counts = {}
    for (iso, _), (_, level, days) in acc.items():
        if level != finest[iso]:
            continue
        counts[iso] = counts.get(iso, 0) + 1
        for d, v in days.items():
            s = sums.setdefault((iso, d), [[0, 0] for _ in range(4)])
            for b in range(4):
                if v[b] is not None:
                    s[b][0] += v[b]
                    s[b][1] += 1
    out = {}
    for (iso, d), s in sums.items():
        if all(c for _, c in s):
            out.setdefault(iso, {})[d] = [round(t / c) for t, c in s]
    return out, counts


def merge_countries(series, counts):
    path = os.path.join(DATA, "countries.json")
    cur = read_json(path, {})
    for iso, days in series.items():
        c = cur.get(iso)
        by = {}
        if c:
            for i, d in enumerate(c["dates"]):
                by[d] = c["v"][i * 4:i * 4 + 4]
        by.update(days)
        dates = sorted(by)
        cur[iso] = {"dates": dates, "v": [x for d in dates for x in by[d]],
                    "n": max(counts.get(iso, 0), (c or {}).get("n", 0))}
    write_json(path, cur)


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
    series, counts = country_series(acc)
    merge_countries(series, counts)
    print(f"{label}: {n} rows, {len(acc)} areas", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--local", nargs="*", help="seed from downloaded files, oldest first")
    ap.add_argument("--force", action="store_true")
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

    if args.local:
        for path in args.local:
            with open(path, "rb") as f:
                ingest(f, cfg, os.path.basename(path))
            size = os.path.getsize(path)
            for r in remote:
                if str(r["size"]) == str(size) and r["id"] not in state:
                    state[r["id"]] = {k: r[k] for k in ("name", "size", "last_modified", "url")}
                    state[r["id"]]["processed_at"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
                    break
            write_json(state_path, state)
    else:
        todo = [r for r in remote if args.force or r["id"] not in state
                or state[r["id"]].get("last_modified") != r["last_modified"]
                or str(state[r["id"]].get("size")) != str(r["size"])]
        print(f"{len(remote)} resources on HDX, {len(todo)} new or changed", flush=True)
        for r in todo:
            with http_open(r["url"]) as resp:
                ingest(resp, cfg, r["name"])
            state[r["id"]] = {k: r[k] for k in ("name", "size", "last_modified", "url")}
            state[r["id"]]["processed_at"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            write_json(state_path, state)
        if not todo:
            return 0
    write_meta(cfg, pkg, state)
    return 0


if __name__ == "__main__":
    sys.exit(main())
