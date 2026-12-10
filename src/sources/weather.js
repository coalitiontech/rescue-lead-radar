// Weather-driven triggers: NWS alerts, NWS Local Storm Reports, NWS warning polygons, freeze analysis.
import { getJSON, getText, parseCSV, nearestArea, pointInPolygon, polygonCentroid, log } from '../util.js';
import {
  SERVICE_AREAS, COUNTIES, BBOX, NWS_WFO, NWS_ALERT_TRIGGERS, LSR_TRIGGERS, FREEZE, LOOKBACK_DAYS,
} from '../config.js';

const UGCS = new Set(Object.values(COUNTIES).map((c) => c.ugc));
const SAMES = new Set(Object.values(COUNTIES).map((c) => '0' + c.fips));
const inBox = (lat, lon) => lat >= BBOX.ymin && lat <= BBOX.ymax && lon >= BBOX.xmin && lon <= BBOX.xmax;
const isoMinus = (days) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 16) + 'Z';

// ---------- 1. NWS active + recent alerts (api.weather.gov) ----------
export async function nwsAlerts() {
  const out = [];
  const seen = new Set();
  const urls = [
    'https://api.weather.gov/alerts/active?area=GA',
    'https://api.weather.gov/alerts?area=GA&limit=500',
  ];
  for (const url of urls) {
    let data;
    try { data = await getJSON(url, { ttlMin: 5, headers: { Accept: 'application/geo+json' } }); }
    catch (e) { log('nws alerts failed', e.message); continue; }
    for (const f of data.features || []) {
      const p = f.properties;
      const trig = NWS_ALERT_TRIGGERS[p.event];
      if (!trig || p.messageType === 'Cancel' || seen.has(p.id)) continue;
      const ugc = p.geocode?.UGC || [];
      const same = p.geocode?.SAME || [];
      const counties = Object.entries(COUNTIES)
        .filter(([, c]) => ugc.includes(c.ugc) || same.includes('0' + c.fips))
        .map(([n]) => n);
      // Zone-based products (freeze etc.) use GAZ zone codes: match by areaDesc county names instead.
      if (!counties.length) {
        for (const n of Object.keys(COUNTIES)) if ((p.areaDesc || '').includes(n)) counties.push(n);
      }
      if (!counties.length && !ugc.some((u) => UGCS.has(u)) && !same.some((s) => SAMES.has(s))) continue;
      seen.add(p.id);
      const areas = SERVICE_AREAS.filter((a) => counties.includes(a.county) &&
        (!f.geometry || pointInPolygon(a.lon, a.lat, f.geometry) || f.geometry == null));
      // When a warning polygon exists only keep it if it actually touches a service area (or nearby).
      let center = null;
      if (f.geometry) {
        center = polygonCentroid(f.geometry);
        const near = nearestArea(center.lat, center.lon, SERVICE_AREAS);
        if (near.distanceMi > 12 && !areas.length) continue;
      }
      out.push({
        id: 'nws-' + p.id.split(':').pop(),
        source: 'NWS Alert (api.weather.gov)',
        sourceUrl: p['@id'] || p.id,
        type: p.event,
        kind: trig.kind,
        prep: !!trig.prep,
        base: trig.base,
        title: p.headline || p.event,
        date: p.onset || p.sent,
        expires: p.ends || p.expires,
        active: new Date(p.ends || p.expires) > new Date(),
        counties,
        areas: (areas.length ? areas : SERVICE_AREAS.filter((a) => counties.includes(a.county))).map((a) => a.name),
        lat: center?.lat ?? null,
        lon: center?.lon ?? null,
        geometry: f.geometry || null,
        radiusMi: 0,
        details: (p.description || '').slice(0, 1200),
        instruction: (p.instruction || '').slice(0, 600),
        severity: p.severity,
      });
    }
  }
  return out;
}

// ---------- 2. NWS Local Storm Reports via Iowa Environmental Mesonet ----------
export async function localStormReports(days = LOOKBACK_DAYS) {
  const url = `https://mesonet.agron.iastate.edu/cgi-bin/request/gis/lsr.py?wfo%5B%5D=${NWS_WFO}` +
    `&sts=${isoMinus(days)}&ets=${new Date().toISOString().slice(0, 16)}Z&fmt=csv`;
  const rows = parseCSV(await getText(url, { ttlMin: 20, timeoutMs: 120000 }));
  const out = [];
  for (const r of rows) {
    const trig = LSR_TRIGGERS[r.TYPETEXT];
    if (!trig) continue;
    const lat = +r.LAT, lon = +r.LON, mag = Number.isFinite(parseFloat(r.MAG)) ? parseFloat(r.MAG) : null;
    if (!inBox(lat, lon) || !COUNTIES[r.COUNTY]) continue;
    if (trig.minMag && (mag == null || mag < trig.minMag)) continue;
    const { area, distanceMi } = nearestArea(lat, lon, SERVICE_AREAS);
    const v = r.VALID; // YYYYMMDDHHMM UTC
    const date = `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T${v.slice(8, 10)}:${v.slice(10, 12)}:00Z`;
    // Water-entry keywords in the free-text remark push severity up.
    const remark = r.REMARK || '';
    let base = trig.base;
    if (/home|house|residen|basement|apartment|water (entered|in)|inside|roof/i.test(remark)) base = Math.min(40, base + 6);
    // Road-only flooding with no mention of structures is a weaker homeowner signal.
    if (/road|roadway|highway|interstate|ramp|underpass|street flooding|closed/i.test(remark) && !/home|house|residen|basement|apartment|yard|property/i.test(remark)) base = Math.max(10, base - 10);
    if (/tree (fell|down|on)\s*(on|onto|into)?\s*(a\s*)?(home|house|residence|roof)/i.test(remark)) base = Math.min(40, base + 10);
    out.push({
      id: `lsr-${v}-${r.TYPECODE}-${lat}-${lon}`,
      source: 'NWS Local Storm Report (IEM)',
      sourceUrl: `https://mesonet.agron.iastate.edu/lsr/#${NWS_WFO}/${v}/${v}`,
      type: r.TYPETEXT,
      kind: trig.kind,
      base,
      title: `${r.TYPETEXT}${mag != null ? ' ' + mag : ''} — ${r.CITY}, ${r.COUNTY} Co.`,
      date,
      counties: [r.COUNTY],
      areas: distanceMi < 6 ? [area.name] : [],
      lat, lon,
      radiusMi: trig.radiusMi,
      magnitude: mag,
      details: remark,
      reporter: r.SOURCE,
      active: false,
    });
  }
  return out;
}

// ---------- 3. Recent NWS warning polygons (flash flood / flood / severe) via IEM ----------
export async function warningPolygons(days = 30) {
  const url = `https://mesonet.agron.iastate.edu/geojson/sbw.geojson?wfo=${NWS_WFO}&sts=${isoMinus(days)}&ets=${new Date().toISOString().slice(0, 16)}Z`;
  let data;
  try { data = JSON.parse(await getText(url, { ttlMin: 30, timeoutMs: 150000 })); }
  catch (e) { log('IEM warning polygons unavailable:', e.message); return []; }
  const NAMES = { FF: 'Flash Flood Warning', FL: 'Flood Warning', FA: 'Flood Advisory', TO: 'Tornado Warning', SV: 'Severe Thunderstorm Warning' };
  const out = [];
  for (const f of data.features || []) {
    const p = f.properties;
    if (p.significance !== 'W' && p.phenomena !== 'FA') continue;
    const event = NAMES[p.phenomena];
    if (!event || !f.geometry) continue;
    const areas = SERVICE_AREAS.filter((a) => pointInPolygon(a.lon, a.lat, f.geometry));
    if (!areas.length) continue;
    const c = polygonCentroid(f.geometry);
    out.push({
      id: `sbw-${p.wfo}-${p.phenomena}-${p.eventid}-${(p.issue || '').slice(0, 4)}`,
      source: 'NWS Warning Polygon (IEM archive)',
      sourceUrl: `https://mesonet.agron.iastate.edu/vtec/#${(p.issue || '').slice(0, 4)}-O-NEW-K${p.wfo}-${p.phenomena}-W-${String(p.eventid).padStart(4, '0')}`,
      type: event,
      kind: NWS_ALERT_TRIGGERS[event].kind,
      base: NWS_ALERT_TRIGGERS[event].base,
      title: `${event} covering ${areas.map((a) => a.name).join(', ')}`,
      date: p.issue,
      expires: p.expire,
      active: new Date(p.expire) > new Date(),
      counties: [...new Set(areas.map((a) => a.county))],
      areas: areas.map((a) => a.name),
      lat: c.lat, lon: c.lon,
      geometry: f.geometry,
      radiusMi: 0,
      details: `Storm-based warning ${p.phenomena}.${p.eventid} issued ${p.issue} until ${p.expire}.`,
    });
  }
  return out;
}

// ---------- 4. Freeze analysis per service area (Open-Meteo, NOAA/ECMWF models) ----------
export async function freezeAnalysis(pastDays = Math.max(LOOKBACK_DAYS, 365)) {
  const lats = SERVICE_AREAS.map((a) => a.lat).join(',');
  const lons = SERVICE_AREAS.map((a) => a.lon).join(',');
  const fmt = (d) => d.toISOString().slice(0, 10);
  // Archive (ERA5 reanalysis) for history, forecast endpoint for the last week + next 16 days.
  const archiveUrl = `https://archive-api.open-meteo.com/v1/archive?latitude=${lats}&longitude=${lons}` +
    `&start_date=${fmt(new Date(Date.now() - pastDays * 864e5))}&end_date=${fmt(new Date(Date.now() - 6 * 864e5))}` +
    '&hourly=temperature_2m&temperature_unit=fahrenheit&timezone=America%2FNew_York';
  const fcUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    '&hourly=temperature_2m&temperature_unit=fahrenheit&timezone=America%2FNew_York&past_days=7&forecast_days=16';
  const [archive, forecast] = await Promise.all([
    getJSON(archiveUrl, { ttlMin: 720 }).catch((e) => { log('freeze archive failed', e.message); return null; }),
    getJSON(fcUrl, { ttlMin: 60 }),
  ]);
  const toArr = (d) => (d == null ? [] : Array.isArray(d) ? d : [d]);
  const arr = toArr(forecast).map((loc, i) => {
    const a = toArr(archive)[i];
    if (!a) return loc;
    const seen = new Set(loc.hourly.time);
    const time = [], temperature_2m = [];
    a.hourly.time.forEach((t, k) => { if (!seen.has(t)) { time.push(t); temperature_2m.push(a.hourly.temperature_2m[k]); } });
    return { hourly: { time: [...time, ...loc.hourly.time], temperature_2m: [...temperature_2m, ...loc.hourly.temperature_2m] } };
  });
  const series = [];
  const triggers = [];
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  arr.forEach((loc, i) => {
    const area = SERVICE_AREAS[i];
    const byDay = {};
    loc.hourly.time.forEach((t, k) => {
      const d = t.slice(0, 10), v = loc.hourly.temperature_2m[k];
      if (v == null) return;
      (byDay[d] ||= { min: 99, hrsBelow25: 0, hrsBelow20: 0 });
      byDay[d].min = Math.min(byDay[d].min, v);
      if (v <= 25) byDay[d].hrsBelow25++;
      if (v <= 20) byDay[d].hrsBelow20++;
    });
    const days = Object.entries(byDay).map(([date, s]) => ({ date, ...s, min: Math.round(s.min * 10) / 10 }));
    series.push({ area: area.name, days });
    // Group consecutive freeze days into a single event per area.
    let ev = null;
    const flush = () => {
      if (!ev) return;
      const future = ev.start > today;
      const severe = ev.min <= FREEZE.hardFreezeF || ev.hrs25 >= FREEZE.burstHoursBelow25 * 2;
      triggers.push({
        id: `frz-${area.name}-${ev.start}`,
        source: 'Freeze analysis (Open-Meteo hourly, NOAA GFS/HRRR)',
        sourceUrl: `https://forecast.weather.gov/MapClick.php?lat=${area.lat}&lon=${area.lon}`,
        type: future ? 'Forecast hard freeze' : severe ? 'Hard freeze (burst-pipe risk)' : 'Freeze (pipe risk)',
        kind: 'freeze',
        prep: future,
        base: future ? 14 : severe ? 32 : 20,
        title: `${future ? 'Forecast: ' : ''}${ev.min}°F low, ${ev.hrs25} hrs ≤25°F — ${area.name}`,
        date: ev.start + 'T06:00:00-05:00',
        // Pipes usually split during the thaw: outreach window opens the day after the last freeze day.
        thawDate: ev.end,
        active: future || (new Date(ev.end) >= new Date(Date.now() - 5 * 864e5)),
        counties: [area.county],
        areas: [area.name],
        lat: area.lat, lon: area.lon,
        radiusMi: 0,
        magnitude: ev.min,
        details: `${ev.start} → ${ev.end}: minimum ${ev.min}°F, ${ev.hrs25} hours at or below 25°F, ${ev.hrs20} hours at or below 20°F. ` +
          'Metro-Atlanta homes (crawl spaces, exterior-wall supply lines, pre-1980 galvanized/copper) burst most often on the thaw.',
      });
      ev = null;
    };
    for (const d of days) {
      const qualifies = d.min <= FREEZE.freezeF - 3 && (d.min <= FREEZE.hardFreezeF || d.hrsBelow25 >= FREEZE.burstHoursBelow25);
      if (qualifies) {
        if (!ev) ev = { start: d.date, end: d.date, min: d.min, hrs25: 0, hrs20: 0 };
        ev.end = d.date; ev.min = Math.min(ev.min, d.min); ev.hrs25 += d.hrsBelow25; ev.hrs20 += d.hrsBelow20;
      } else flush();
    }
    flush();
  });
  return { triggers, series };
}
