# Global Mobility Index

This dashboard shows how far people travel from home. It uses the Movement Distribution data from Meta Data for Good, published on the Humanitarian Data Exchange (HDX).

Each day, the data gives the share of phone pings at four distances from the home of the device. The distances are 0 km, 0–10 km, 10–100 km, and 100+ km. The dashboard covers 218 countries and about 39,000 districts.

The live page is at https://ebtihaj-khan.github.io/far-from-home-observatory/

## What you can do

- Compare up to eight countries or districts.
- Switch between the share of pings and the change from the usual level of each place. The usual level is the mean for the same weekday from 8 Sep to 5 Oct 2026.
- View the combined share of trips of 10 km or more.
- See marked days on the comparison chart when the share at home was far from usual for that weekday, and days when many countries were unusual at once.
- See the weekly rhythm of staying at home.
- See where each country sits on a mobility profile.
- See the spread between the districts of a country.
- Find unusual days.
- Find local hotspots, which are regions where the share at home or the share of trips of 10 km or more left the usual level of each area.
- Find similar places. The panel lists the countries with the same weekly routine, or the countries that move together with a country that you choose. A click adds a match to your comparison.
- See every country on a world map, with a day slider and zoom.
- See every area of one country by date on a heatmap. The colour shows the change from the usual level of the area. A block of colour shows a regional event.
- See a data quality badge for each place and each country. The badge rates how noisy the daily values are.

## How it works

- `scripts/update.py` gets the file list from HDX and compares it with `data/state.json`. It streams only new or changed files. It does not save the raw files. It uses only the Python standard library.
- `data/areas/<YYYY-MM>/<ISO3>.json` holds all districts of one country for one month. An update changes only the files of the current month. This keeps the git history small.
- `data/countries.json` holds one daily series for each country. Each value is the plain average of a fixed set of areas. An area joins the set when it has data on at least 90% of days. The script rebuilds this file from the stored area files after each update.
- `data/checked.json` holds the time of the last daily check. The page shows it as "Last updated". The workflow commits it every day, even when HDX has no new file. This daily commit also keeps GitHub from pausing the schedule.
- `data/derived/events.json` lists the unusual days. The daily update recalculates it. A day is listed when the share at home is at least 5 robust standard deviations and at least 1 point from the median for that weekday.
- `data/derived/hotspots.json` lists local hotspots for each country with at least 20 areas. The daily update recalculates it. An area counts when its change is at least 4 robust standard deviations of its own variation and of the variation of the other areas that day. The change also needs at least 2 points for the home share and 1.5 points for trips of 10 km or more. One area needs 2 days in a row. A one-day change counts when 3 or more neighbouring areas show it.
- `data/geo/countries.json` holds the country outlines for the Map tab. `scripts/build_geo.py` builds it from Natural Earth (public domain). The Map tab colours each country with the same series as the dashboard. It is not rebuilt in the daily update.
- `data/derived/quality.json` holds, for each country, the number of areas and the share of area-days with a negative value in the last 90 days. The page calculates the badge from the series on screen.
- `.github/workflows/update.yml` runs the script every day at 03:17 UTC. It checks the result, commits the data, and opens an issue if a step fails. GitHub Pages deploys each new commit.
- `index.html` and the files in `assets/` make the dashboard. The project has no build step. The d3 library (version 7.9.0) is in the repository.

## Run the project on your computer

```
python scripts/update.py            # check HDX and process new files
python scripts/update.py --force    # process all files that HDX lists again
python scripts/update.py --local a.csv b.csv   # seed from downloaded files, oldest first
python -m http.server               # then open http://localhost:8000
```

`config.json` has three settings.

- `dataset_id` is the HDX dataset.
- `countries` is a list of country codes to keep. An empty list keeps all countries.
- `min_areas` is the smallest number of areas that a file must have.

## Data checks

The script stops and commits nothing when a file has one of these faults.

- The header is different.
- A distance band is unknown.
- The file has no rows.
- The file has fewer areas than `min_areas`.
- The distance shares do not add up to about 1.

## Notes

- Browsers keep scripts in the cache for 10 minutes. After you change `assets/app.js` or `assets/style.css`, increase the `?v=` number on their links in `index.html`.
- HDX no longer lists the two August 2026 files. The repository keeps their data from earlier downloads. A `--force` run cannot rebuild August.
- The dashboard does not weight shares by population. The data has no counts of people.
- Rankings exclude countries with fewer than 20 areas. The values of these countries are mostly noise.
- GitHub stops scheduled workflows after 60 days without a commit. The workflow commits `data/checked.json` every day, so the repo never goes quiet.

## Licence

- Code: MIT.
- Data: CC BY 4.0. The source is Meta Data for Good, through HDX. Read `LICENSE-DATA.md`.
- Fonts: Barlow and Barlow Condensed, SIL Open Font License 1.1. The files are in `assets/fonts/`.
