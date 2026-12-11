# Far from home observatory

A static dashboard for Meta's **Movement Distribution** data on HDX. It shows what share of phone pings
come from devices at home, within 10 km, 10–100 km and 100+ km of home, for 218 countries and about
39,000 districts. You can compare up to four countries or districts side by side, and the page adds a weekly rhythm chart, a mobility profile of countries, the spread between districts and a detector for unusual days.

Live page: enable GitHub Pages (Settings, Pages, deploy from branch `main`, folder `/ (root)`).

## How it works

- `scripts/update.py` asks HDX for the dataset's file list, compares it with `data/state.json`, and
  streams only new or changed files. Raw files are never stored. It uses the Python standard library only.
- `data/areas/<YYYY-MM>/<ISO3>.json` holds every district for one country and month. Only the current
  month's files change in an update, so git history stays small.
- `data/countries.json` holds one daily series per country, the plain average of its districts.
- `.github/workflows/update.yml` runs the script every day at 03:17 UTC, validates the result, commits
  the data and opens an issue if anything fails. Pages redeploys on the push.
- `index.html` and `assets/` are the dashboard. There is no build step. d3 v7.9.0 is vendored.

## Run it yourself

```
python scripts/update.py            # check HDX, process anything new
python scripts/update.py --force    # reprocess everything HDX lists
python scripts/update.py --local a.csv b.csv   # seed from files you already downloaded, oldest first
python -m http.server               # then open http://localhost:8000
```

`config.json` sets the dataset id, an optional list of country codes to keep (empty means all) and the
minimum number of areas a file must contain.

## Checks before data is committed

The script stops and commits nothing if a file has a different header, an unknown distance band, no rows,
fewer than `min_areas` areas, or distance shares that do not add up to about 1.

## Things to know

- Browsers cache scripts for 10 minutes on Pages. When you change `assets/app.js` or `assets/style.css`, bump the `?v=` number on their links in `index.html`.

- HDX no longer lists the two August 2026 files. Their data was seeded from earlier downloads and stays in
  the repo, so a `--force` run cannot rebuild August.
- Shares are not population weighted and the data has no counts of people.
- Rankings leave out countries with fewer than 20 areas because their values are mostly noise.
- GitHub pauses scheduled workflows after 60 days without a commit. The workflow adds an empty commit
  every 45 days when there is no new data.

## Licence

Fonts: Barlow and Barlow Condensed, SIL Open Font License 1.1, served from `assets/fonts/`.

Code: MIT. Data: CC BY 4.0, from Meta Data for Good via HDX. See `LICENSE-DATA.md`.
