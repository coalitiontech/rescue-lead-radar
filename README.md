# Lead Radar: Rescue Restoration water-damage leads

Turns public records into qualified water-damage restoration leads across Rescue Restoration's metro-Atlanta service area. Leads carry a date, source, quality score and owner contact.

| Trigger | Public source |
|---|---|
| Flash flood / flood / severe / freeze warnings | NWS alerts (api.weather.gov), NWS warning polygons (IEM) |
| Street-level flooding, trees on homes, ice | NWS Local Storm Reports (IEM) |
| Repeat-flood streets | NOAA NWPS creek gauges + their official street impact statements |
| Hard freeze / burst pipes | Open-Meteo hourly temperatures (12-month history + 16-day forecast) |
| Fire / water / storm damage at an exact address | DeKalb County building permits |
| House fires, water-main breaks, flooding | Atlanta local news (Google News RSS) |
| Owner name, mailing address, class, value | Fulton, DeKalb, Cobb tax parcels; City of Atlanta |
| Flood zone | FEMA NFHL |

## Run locally

```bash
npm install
npm start            # http://localhost:5173
```

## Data: a fixed 30-day snapshot

The dashboard does not pull new data, automatically or with a button. It shows a fixed snapshot of the last 30 days (set by `WINDOW_DAYS`), saved in `data/state.json` and shipped with the static site as `static/data.json`.

To take a new snapshot (pulls every public source once, then rebuilds `static/`):

```bash
npm run snapshot
```

Run it from a US connection: the Cobb County parcel layer blocks requests from outside the US.

Optional environment variables:

| Variable | Default | What it does |
|---|---|---|
| `PORT` | 5173 | Web server port |
| `WINDOW_DAYS` | 30 | Days of events kept in the snapshot |
| `DASHBOARD_PASSWORD` | off | When set, browsers prompt for this password |
| `ANTHROPIC_API_KEY` | off | Claude writes the outreach drafts (templates otherwise) |
| `MAX_PARCELS_PER_TRIGGER` | 30 | Most properties pulled around one storm report |

## Static version (HTML/CSS/JS only, no server)

`static/` is a server-free build: `index.html`, `styles.css`, `app.js` and `lead-engine.js`. plus `data.json`, the fixed data snapshot. The page loads only that file and never contacts the public sources. Upload the folder to any static host (GitHub Pages, Netlify, S3, cPanel) or test it locally:

```bash
node scripts/serve-static.mjs        # http://localhost:5180
```

After changing anything in `src/` or `public/`, rebuild it (this re-packs the existing snapshot; it doesn't pull new data):

```bash
node scripts/build-static.mjs
```

Differences from the server version:
- Lead status, notes and job values live in that visitor's browser. Share them with CSV export and the Monday.com import.
- Outreach drafts use the built-in templates (a Claude API key can't be kept secret in a public page).
- Flood-street mail lists are matched to parcels when the snapshot is taken and ship with it.
- Password: build with `STATIC_PASSWORD=yourpassword node scripts/build-static.mjs` to put a password screen in front of the dashboard. Only a hash of the password goes into the page, and a browser stays unlocked after the first correct entry. This keeps casual visitors out but isn't real security: the files are public, and the data comes from public sources anyway. Without `STATIC_PASSWORD` there's no password screen.

The live copy is served by GitHub Pages from the `gh-pages` branch. After a rebuild, publish it with:

```bash
git push origin $(git subtree split --prefix static):gh-pages --force
```

## Deploy to Render

1. Push this folder to a GitHub repository. Keep it private: it is the client's tool.
2. In Render, go to **New → Blueprint**, pick the repo, and Render reads `render.yaml`.
3. When asked, optionally set `DASHBOARD_PASSWORD` and `ANTHROPIC_API_KEY`, then click **Apply**.
4. The server shows the snapshot in `data/`; take one with `npm run snapshot` before deploying. Then open the `https://rescue-lead-radar.onrender.com` URL Render shows.

`render.yaml` uses the **Starter** plan (always on) with a **1 GB disk** for `data/`, so lead statuses survive deploys. It runs in the US **Ohio** region so Cobb County parcels and FEMA flood zones are reachable. On the free plan, the service sleeps after 15 minutes idle and loses saved data on restart.

## Contact data & compliance

Public records provide the owner name and mailing address, which is enough for direct mail, door hangers and visits. Phone and email are not public record and need a skip-trace vendor plus TCPA/DNC scrubbing before calls or texts.
