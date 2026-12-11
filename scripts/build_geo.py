"""Build data/geo/countries.json from the Natural Earth 50m country outlines.

Natural Earth is in the public domain. The script keeps one feature for each ISO3 code,
rounds coordinates to two decimals, and drops Antarctica. It splits the French overseas
departments out of France, because the dashboard has a separate row for each of them.

Run:  python3 -I scripts/build_geo.py
"""
import json
import os
import urllib.request

URL = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'geo', 'countries.json')

# Bounding boxes (lon0, lon1, lat0, lat1) for the parts of France that have their own ISO3 code.
FRANCE_PARTS = {
    'FRA': (-6, 10, 41, 52),
    'GUF': (-56, -50, 1, 7),
    'GLP': (-63, -60, 15.3, 17),
    'MTQ': (-62, -60, 14, 15.3),
    'MYT': (44, 46, -14, -12),
    'REU': (54, 57, -22, -20),
}


def ring(points):
    out = []
    for lon, lat in points:
        q = [round(lon, 2), round(lat, 2)]
        if not out or q != out[-1]:
            out.append(q)
    return out if len(out) >= 4 else None


def polygon(rings):
    done = [ring(r) for r in rings]
    return [r for r in done if r] if done[0] else None


def polygons(geom):
    raw = [geom['coordinates']] if geom['type'] == 'Polygon' else geom['coordinates']
    return [p for p in (polygon(r) for r in raw) if p]


def part_of_france(poly):
    xs = [p[0] for p in poly[0]]
    ys = [p[1] for p in poly[0]]
    cx, cy = sum(xs) / len(xs), sum(ys) / len(ys)
    for iso, (x0, x1, y0, y1) in FRANCE_PARTS.items():
        if x0 <= cx <= x1 and y0 <= cy <= y1:
            return iso
    return None


def main():
    with urllib.request.urlopen(URL, timeout=120) as r:
        src = json.load(r)
    groups = {}
    for f in src['features']:
        p = f['properties']
        iso = p.get('ISO_A3_EH')
        if not iso or iso == '-99':
            iso = p.get('ADM0_A3')
        if iso == 'ATA':
            continue
        polys = polygons(f['geometry'])
        if iso == 'FRA':
            for poly in polys:
                part = part_of_france(poly)
                if part:
                    groups.setdefault(part, []).append(poly)
            continue
        groups.setdefault(iso, []).extend(polys)
    feats = [{'type': 'Feature', 'properties': {'iso': iso}, 'geometry': {'type': 'MultiPolygon', 'coordinates': polys}}
             for iso, polys in sorted(groups.items()) if polys]
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w') as fh:
        json.dump({'type': 'FeatureCollection', 'features': feats}, fh, separators=(',', ':'))
    print(len(feats), 'features,', os.path.getsize(OUT) // 1024, 'KB')


main()
