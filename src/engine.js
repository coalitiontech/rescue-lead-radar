// Orchestrates collectors -> triggers -> property enrichment -> scored leads, and persists pipeline state.
import { nwsAlerts, localStormReports, warningPolygons, freezeAnalysis } from './sources/weather.js';
import { gaugeWatch } from './sources/gauges.js';
import { INCIDENT_SOURCES } from './sources/incidents.js';
import { seedParcels, parcelsNear, parcelsOnStreets, floodZonesFor, addAtlantaValues, PARCEL_SOURCES } from './enrich/parcels.js';
import { scoreLead } from './scoring.js';
import { SERVICE_AREAS, WINDOW_DAYS, LOOKBACK_DAYS, MAX_PARCELS_PER_TRIGGER, NWS_WFO, IS_BROWSER } from './config.js';
import { DATA_DIR, readJSONFile, writeJSONFile, storageReady, haversineMi, log, ownerName, ownerType } from './util.js';

export const STATUSES = ['New', 'Contacted', 'Inspection Booked', 'Job Booked', 'Paid', 'Not a fit'];
const LEADS_FILE = DATA_DIR + '/leads.json';
const STATE_FILE = DATA_DIR + '/state.json';
const EMPTY = { refreshedAt: null, triggers: [], playbooks: [], gauges: [], freeze: { series: [], triggers: [] }, sources: [] };

let state = EMPTY, pipeline = {}, leads = [];
let refreshing = false;
let building = null; // leads collected so far during a refresh (shown live in the browser build)
let progress = null;
// The browser build maps playbook streets to parcels on demand (hundreds of queries); the server does it up front.
const PLAYBOOKS_UPFRONT = !IS_BROWSER;

/** Load persisted state (sync on Node; awaits IndexedDB in the browser). */
export async function init() {
  await storageReady;
  if (IS_BROWSER) {
    // Static build: a fixed snapshot shipped with the site (data.json). Nothing is fetched from the public sources.
    const snap = await fetch('data.json', { cache: 'no-cache' }).then((r) => r.json());
    seedParcels(snap.parcels || {});
    state = snap.state;
  } else {
    state = readJSONFile(STATE_FILE, EMPTY);
  }
  state = applyWindow(state);
  pipeline = readJSONFile(LEADS_FILE, {}); // id -> {status, notes, jobValue, history}
  leads = state.leads || [];
}

/** Keep only events from the WINDOW_DAYS before the snapshot time; drop forecasts. */
export function applyWindow(st) {
  if (!st?.refreshedAt) return st;
  const to = new Date(st.refreshedAt).getTime(), from = to - WINDOW_DAYS * 864e5;
  const inWin = (x) => { const t = new Date(x.date).getTime(); return !x.prep && !x.trigger?.prep && t >= from && t <= to; };
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  return {
    ...st,
    windowFrom: new Date(from).toISOString(),
    triggers: (st.triggers || []).filter(inWin),
    leads: (st.leads || []).filter(inWin),
    freeze: st.freeze && {
      ...st.freeze,
      triggers: (st.freeze.triggers || []).filter(inWin),
      series: (st.freeze.series || []).map((x) => ({ ...x, days: x.days.filter((d) => d.date >= day(from) && d.date <= day(to)) })),
    },
  };
}
if (!IS_BROWSER) await init();

export function getState() {
  return {
    refreshedAt: state.refreshedAt, windowFrom: state.windowFrom, windowDays: WINDOW_DAYS, refreshing, progress, mode: IS_BROWSER ? 'static' : 'server',
    areas: SERVICE_AREAS.map((a) => a.name), statuses: STATUSES,
    sources: state.sources, triggers: state.triggers.map(({ geometry, ...t }) => ({ ...t, geometry: simplify(geometry) })),
    playbooks: state.playbooks.map((p) => ({ ...p, levels: p.levels.map(({ parcelIds, parcelStreets, ...l }) => l) })),
    freeze: { triggers: state.freeze.triggers, series: state.freeze.series.map((x) => ({ area: x.area, days: x.days.map((d) => ({ date: d.date, min: d.min })) })) },
    // Slim lead rows: full trigger text lives once in `triggers` (joined by triggerId in the browser).
    leads: (refreshing && building && building.length > leads.length ? building : leads).map((l) => {
      const { type, kind, title, prep, date, magnitude } = l.trigger;
      return { ...withPipeline(l), trigger: { type, kind, title, prep, date, magnitude } };
    }),
  };
}
function simplify(g) {
  if (!g) return null;
  const thin = (ring) => ring.filter((_, i) => i % Math.ceil(ring.length / 80 || 1) === 0 || i === ring.length - 1);
  if (g.type === 'Polygon') return { type: 'Polygon', coordinates: g.coordinates.map(thin) };
  if (g.type === 'MultiPolygon') return { type: 'MultiPolygon', coordinates: g.coordinates.map((p) => p.map(thin)) };
  return g;
}
function withPipeline(l) {
  const p = pipeline[l.id] || {};
  return { ...l, ownerName: ownerName(l.owner), ownerType: ownerType(l.owner), status: p.status || 'New', notes: p.notes || '', jobValue: p.jobValue || '' };
}
export function getLead(id) { const l = leads.find((x) => x.id === id); return l ? withPipeline(l) : null; }
export function allLeads() { return leads.map(withPipeline); }
export function updateLead(id, { status, notes, jobValue }) {
  const p = (pipeline[id] ||= { history: [] });
  if (status && status !== p.status) { p.history.push({ status, at: new Date().toISOString() }); p.status = status; }
  if (notes != null) p.notes = notes;
  if (jobValue != null) p.jobValue = jobValue;
  writeJSONFile(LEADS_FILE, pipeline);
  return withPipeline(leads.find((x) => x.id === id) || { id });
}

// --------------- refresh ---------------
async function timed(name, what, url, fn) {
  const t = Date.now();
  try {
    const v = await fn();
    const count = Array.isArray(v) ? v.length : v?.triggers ? (v.gauges?.length ?? v.triggers.length) : null;
    return { v, src: { name, what, url, ok: true, count, ms: Date.now() - t } };
  } catch (e) {
    log('source failed', name, e.message);
    return { v: null, src: { name, what, url, ok: false, error: e.message, ms: Date.now() - t } };
  }
}

/** Pull all public sources and rebuild leads. Only run from the command line (npm run snapshot); the dashboard never calls it. */
export async function refresh() {
  if (refreshing || IS_BROWSER) return;
  refreshing = true;
  const t0 = Date.now();
  progress = { phase: 'Pulling weather, gauge, freeze and permit records…', done: 0, total: 0 };
  log('refresh start');
  try {
    const results = await Promise.all([
      timed('NWS active & recent alerts', 'Flash flood / flood / freeze / severe warnings for Fulton, DeKalb, Cobb', 'https://api.weather.gov/alerts?area=GA', nwsAlerts),
      timed('NWS Local Storm Reports', `Spotter/EM/public reports: flooding, trees on homes, ice (last ${Math.max(LOOKBACK_DAYS, 365)} days)`, `https://mesonet.agron.iastate.edu/lsr/#${NWS_WFO}`, () => localStormReports(Math.max(LOOKBACK_DAYS, 365))),
      timed('NWS warning polygons', 'Storm-based warning polygons touching service areas (last 45 days)', 'https://mesonet.agron.iastate.edu/vtec/', () => warningPolygons(45)),
      timed('Creek & river gauges (NWPS)', 'Observed/forecast stage vs flood categories + street impact statements', 'https://water.noaa.gov/', gaugeWatch),
      timed('Freeze analysis', 'Hourly temps per service area: 12-month history + 16-day forecast', 'https://open-meteo.com/', () => freezeAnalysis()),
      ...INCIDENT_SOURCES.map((s) => timed(s.name, s.what, s.url, s.fetch)),
    ]);
    const [alerts, lsr, sbw, gauges, freeze, ...incidents] = results;
    const triggers = [
      ...(alerts.v || []), ...(lsr.v || []), ...(sbw.v || []), ...(gauges.v?.triggers || []), ...(freeze.v?.triggers || []),
      ...incidents.flatMap((r) => r.v || []),
    ];
    const playbooks = gauges.v?.playbooks || state.playbooks || [];
    // Keep playbook parcel lists already mapped in an earlier run.
    for (const pb of playbooks) {
      const old = state.playbooks?.find((x) => x.lid === pb.lid);
      pb.levels.forEach((l) => { const o = old?.levels.find((x) => x.stage === l.stage && x.statement === l.statement); if (o?.parcelIds) Object.assign(l, { parcelIds: o.parcelIds, parcelStreets: o.parcelStreets, parcelCount: o.parcelCount }); });
      pb.streetCount = new Set(pb.levels.flatMap((l) => l.streets)).size;
    }
    if (PLAYBOOKS_UPFRONT) { progress.phase = 'Mapping flood-street playbooks to parcels…'; await mapPlaybooks(playbooks); }
    state = { ...state, playbooks, triggers }; // show triggers + playbooks while leads build
    const newLeads = await buildLeads(triggers, playbooks);
    state = {
      refreshedAt: new Date().toISOString(),
      triggers, playbooks,
      gauges: gauges.v?.gauges || state.gauges,
      freeze: freeze.v || state.freeze,
      sources: [...results.map((r) => r.src), ...PARCEL_SOURCES.map((p) => ({ ...p, ok: p.ok ?? null }))],
    };
    state = applyWindow({ ...state, leads: newLeads });
    leads = state.leads;
    writeJSONFile(STATE_FILE, { ...state, leads });
    building = null; progress = null;
    log(`refresh done: ${triggers.length} triggers, ${leads.length} leads in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  } catch (e) {
    log('refresh error', e.stack);
  } finally { refreshing = false; building = null; progress = null; }
}

/** Map one playbook level's streets to parcels if not done yet (browser build: on demand). */
export async function ensurePlaybookLevel(pb, lvl) {
  if (lvl.parcelIds || IS_BROWSER) return; // the snapshot already carries mapped parcels
  const parcels = await parcelsOnStreets({ streets: lvl.streets, lat: pb.lat, lon: pb.lon, radiusMi: 1.3 });
  lvl.parcelCount = parcels.length;
  lvl.parcelIds = parcels.map((x) => x.parcelId);
  lvl.parcelStreets = Object.fromEntries(parcels.map((x) => [x.parcelId, x.matchedStreet]));
  writeJSONFile(STATE_FILE, { ...state, leads });
}

// Pre-map every playbook level's streets to parcels (cached per street).
async function mapPlaybooks(playbooks) {
  const q = [...playbooks];
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (q.length) {
      const p = q.shift();
      const all = new Set();
      for (const lvl of p.levels) {
        lvl.streets.forEach((s) => all.add(s));
        try {
          const parcels = await parcelsOnStreets({ streets: lvl.streets, lat: p.lat, lon: p.lon, radiusMi: 1.3 });
          lvl.parcelCount = parcels.length;
          lvl.parcelIds = parcels.map((x) => x.parcelId);
          lvl.parcelStreets = Object.fromEntries(parcels.map((x) => [x.parcelId, x.matchedStreet]));
        } catch (e) { lvl.parcelCount = null; }
      }
      p.streetCount = all.size;
    }
  }));
}

function areaLead(trigger, areaName) {
  const a = SERVICE_AREAS.find((x) => x.name === areaName);
  const s = scoreLead({ trigger, property: null, distanceMi: null });
  return {
    id: `${trigger.id}::area::${areaName}`, leadType: 'Area', triggerId: trigger.id,
    date: trigger.date, source: trigger.source, sourceUrl: trigger.sourceUrl,
    trigger: pickTrigger(trigger), areas: [areaName], city: areaName, county: a?.county,
    lat: a?.lat ?? trigger.lat, lon: a?.lon ?? trigger.lon, distanceMi: null,
    ...s,
  };
}
const pickTrigger = (t) => ({ type: t.type, kind: t.kind, title: t.title, details: t.details, prep: !!t.prep, base: t.base, date: t.date, magnitude: t.magnitude, thawDate: t.thawDate, source: t.source });

function propertyLead(trigger, prop, { distanceMi = null, street = null } = {}) {
  const s = scoreLead({ trigger, property: prop, distanceMi, onImpactStreet: !!street });
  const { area } = nearestAreaName(prop.lat, prop.lon);
  return {
    id: `${trigger.id}::${prop.parcelId}`, leadType: 'Property', triggerId: trigger.id,
    date: trigger.date, source: trigger.source, sourceUrl: trigger.sourceUrl, trigger: pickTrigger(trigger),
    areas: trigger.areas?.length ? trigger.areas : [area], street,
    address: prop.address, city: prop.city || area, zip: prop.zip, county: prop.county,
    owner: prop.owner, mailingAddress: prop.mailingAddress, ownerOccupied: prop.ownerOccupied,
    phone: null, email: null,
    parcelId: prop.parcelId, yearBuilt: prop.yearBuilt, landUse: prop.landUse, value: prop.value, sqft: prop.sqft,
    floodZone: prop.floodZone, lat: prop.lat, lon: prop.lon,
    distanceMi: distanceMi != null ? Math.round(distanceMi * 100) / 100 : null,
    ...s,
  };
}
function nearestAreaName(lat, lon) {
  let best = SERVICE_AREAS[0], bd = Infinity;
  for (const a of SERVICE_AREAS) { const d = haversineMi(lat, lon, a.lat, a.lon); if (d < bd) { bd = d; best = a; } }
  return { area: best.name, d: bd };
}

async function withFlood(props) {
  await floodZonesFor(props).catch(() => {}); // one FEMA query per cluster, point-in-polygon locally
  await addAtlantaValues(props).catch(() => {});
  return props;
}

async function buildLeads(triggers, playbooks) {
  const out = [];
  building = out;
  // Only events in the snapshot window; forecasts ("prep") are left out of a fixed snapshot.
  const cutoff = Date.now() - WINDOW_DAYS * 864e5;
  const queue = triggers.filter((t) => !t.prep && new Date(t.date).getTime() >= cutoff && new Date(t.date).getTime() <= Date.now());
  progress = { phase: 'Matching events to properties (owner, mailing address, flood zone)…', done: 0, total: queue.length };
  const worker = async () => {
    while (queue.length) {
      const t = queue.shift();
      progress.done++;
      try {
        // A) Point reports (storm reports, incidents, gauges): parcels around the point / on impacted streets.
        if (t.lat != null && t.radiusMi > 0) {
          let props = [];
          if (t.streets?.length) {
            props = (await parcelsOnStreets({ streets: t.streets, lat: t.lat, lon: t.lon, radiusMi: 1.3 })).map((p) => ({ p, street: p.matchedStreet }));
          }
          if (!props.length) {
            props = (await parcelsNear({ lat: t.lat, lon: t.lon, radiusMi: t.exactProperty ? 0.03 : t.radiusMi, limit: t.exactProperty ? 1 : MAX_PARCELS_PER_TRIGGER, residentialOnly: !t.exactProperty }))
              .map((p) => ({ p, d: haversineMi(t.lat, t.lon, p.lat, p.lon) }));
          }
          await withFlood(props.map((x) => x.p));
          if (props.length) props.forEach(({ p, d, street }) => out.push(propertyLead(t, p, { distanceMi: d ?? null, street })));
          else (t.areas?.length ? t.areas : [nearestAreaName(t.lat, t.lon).area]).forEach((a) => out.push(areaLead(t, a)));
          continue;
        }
        // B) Freeze: each affected area gets an area campaign + the oldest homes near the area centre (burst-pipe profile).
        if (t.kind === 'freeze') {
          for (const a of t.areas || []) {
            out.push(areaLead(t, a));
            const area = SERVICE_AREAS.find((x) => x.name === a);
            // Property-level follow-up only for recent freezes (pipes burst on the thaw); older ones stay area campaigns.
            if (!area || t.prep || Date.now() - new Date(t.thawDate || t.date).getTime() > 30 * 864e5) continue;
            const props = await parcelsNear({ lat: area.lat, lon: area.lon, radiusMi: 0.6, limit: 12, residentialOnly: true, maxYearBuilt: 1965 }).catch(() => []);
            await withFlood(props);
            props.forEach((p) => out.push(propertyLead(t, p, {})));
          }
          continue;
        }
        // C) Polygon / county-wide warnings: area campaigns for each covered service area.
        for (const a of t.areas || []) out.push(areaLead(t, a));
      } catch (e) {
        log('lead build failed for', t.id, e.message);
        (t.areas || []).forEach((a) => out.push(areaLead(t, a)));
      }
    }
  };
  await Promise.all(Array.from({ length: IS_BROWSER ? 10 : 4 }, worker));
  // De-dupe: same property hit by multiple triggers keeps every trigger lead (distinct events), but drop exact dupes.
  const byId = new Map(out.map((l) => [l.id, l]));
  return [...byId.values()].sort((a, b) => b.score - a.score);
}

export function playbookList(lid, stage) {
  const p = state.playbooks.find((x) => x.lid === lid);
  const lvl = p?.levels.find((l) => l.stage === +stage);
  return { p, lvl };
}
