// County tax-parcel enrichment: owner name, mailing address (contact), property address, class, value.
// Fulton (county ArcGIS Online), DeKalb (Assessment View), Cobb (tax assessor daily), City of Atlanta (values),
// plus FEMA flood zone (Esri-hosted NFHL copy, FEMA NFHL fallback).
import { getJSON, haversineMi, readJSONFile, writeJSONFile, storageReady, pointInPolygon, DATA_DIR, log } from '../util.js';
import { SERVICE_AREAS } from '../config.js';

const LAYERS = [
  {
    county: 'Fulton',
    url: 'https://services1.arcgis.com/AQDHTHDrZzfsFsB5/arcgis/rest/services/Tax_Parcels/FeatureServer/0/query',
    fields: 'ParcelID,Address,Owner,OwnerAddr1,OwnerAddr2,ClassCode,LUCode,LivUnits,TaxYear',
    addrField: 'Address', resWhere: "ClassCode LIKE 'R%'",
    map: (a) => ({
      parcelId: a.ParcelID, address: a.Address, owner: a.Owner,
      mailingAddress: [a.OwnerAddr1, a.OwnerAddr2].filter(Boolean).join(', '),
      classCode: a.ClassCode, landUse: landUseLabel(a.ClassCode, a.LUCode), units: a.LivUnits, taxYear: a.TaxYear,
    }),
  },
  {
    county: 'DeKalb',
    // Hosted copy of the county's iasWorld parcels: same records as Tax_Parcels_Assessment_View, ~10x faster.
    url: 'https://dcgis.dekalbcountyga.gov/hosted/rest/services/PropertyAppraisal/Parcels_IASWorld/FeatureServer/0/query',
    fields: 'PARCELID,SITEADDRESS,ADDRESS_NUMBER,FULL_STREET_NAME,CITY,ZIP,OWNERNME1,OWNERNME2,PSTLADDRESS,PSTLCITY,PSTLSTATE,PSTLZIP5,CLASSDSCRP,TOTAPR1',
    addrField: 'SITEADDRESS', resWhere: "CLASSDSCRP LIKE 'R%'",
    map: (a) => ({
      parcelId: a.PARCELID,
      address: a.ADDRESS_NUMBER && a.FULL_STREET_NAME ? `${a.ADDRESS_NUMBER} ${a.FULL_STREET_NAME}` : a.SITEADDRESS,
      city: a.CITY, zip: a.ZIP,
      owner: [a.OWNERNME1, a.OWNERNME2].filter(Boolean).join(' & '),
      mailingAddress: [a.PSTLADDRESS, [a.PSTLCITY, a.PSTLSTATE, a.PSTLZIP5].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      classCode: a.CLASSDSCRP, landUse: landUseLabel(a.CLASSDSCRP), value: a.TOTAPR1,
    }),
  },
  {
    county: 'Cobb',
    // Cobb's server accepts US connections only; it is skipped automatically where unreachable.
    url: 'https://gis.cobbcounty.gov/gisserver/rest/services/tax/taxassessorsdaily/MapServer/0/query',
    fields: '*', addrField: 'SITUS_ADDR', resWhere: "CLASS LIKE 'R%'",
    map: (a) => ({
      parcelId: a.PIN || a.PARCELID || a.PARCEL_ID,
      address: a.SITUS_ADDR || a.SITEADDRESS,
      owner: [a.OWNER_NAM1, a.OWNER_NAM2].filter(Boolean).join(' & '),
      mailingAddress: [a.OWNER_ADDR, [a.OWNER_CITY, a.OWNER_STAT, a.OWNER_ZIP].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      classCode: a.CLASS, landUse: landUseLabel(a.CLASS), value: a.FMV_TOTAL,
    }),
  },
];

const ATL_VALUES = 'https://gis.atlantaga.gov/dpcd/rest/services/AdministrativeArea/TaxParcel/MapServer/0/query';
const FLOOD = [
  { url: 'https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/USA_Flood_Hazard_Reduced_Set_gdb/FeatureServer/0/query', emptyMeans: 'X (minimal)' },
  { url: 'https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query', emptyMeans: 'X (minimal)' },
];

export const PARCEL_SOURCES = [
  { name: 'Fulton County tax parcels', what: 'Owner, mailing address, class (373k parcels)', url: LAYERS[0].url.replace('/query', '') },
  { name: 'DeKalb County tax parcels (iasWorld)', what: 'Owner, mailing address, class, appraised value', url: LAYERS[1].url.replace('/query', '') },
  { name: 'Cobb County tax assessor (daily)', what: 'Owner, mailing address, class, value (Mableton, Smyrna)', url: LAYERS[2].url.replace('/query', '') },
  { name: 'City of Atlanta tax parcels', what: 'Appraised values for in-city parcels', url: ATL_VALUES.replace('/query', '') },
  { name: 'FEMA flood zones (NFHL)', what: 'Flood zone per property (Esri-hosted NFHL, FEMA fallback)', url: FLOOD[0].url.replace('/query', '') },
];
const srcStatus = (name, ok, error) => { const s = PARCEL_SOURCES.find((x) => x.name.startsWith(name)); if (s) { s.ok = ok; s.error = error; s.count = (s.count || 0) + (ok ? 1 : 0); } };

function landUseLabel(cls = '', lu = '') {
  const c = String(cls).toUpperCase();
  if (c.startsWith('R')) return 'Residential' + (c ? ` (${c})` : '');
  if (c.startsWith('C')) return 'Commercial (' + c + ')';
  if (c.startsWith('E')) return 'Exempt (' + c + ')';
  if (c.startsWith('I')) return 'Industrial (' + c + ')';
  if (c.startsWith('A')) return 'Agricultural (' + c + ')';
  return [cls, lu].filter(Boolean).join(' / ') || null;
}

// ---- persistent parcel store (for playbook mail lists) ----
const STORE_FILE = DATA_DIR + '/parcels.json';
const store = new Map();
let dirty = false, loaded = false;
async function loadStore() {
  if (loaded) return;
  await storageReady;
  for (const [k, v] of Object.entries(readJSONFile(STORE_FILE, {}))) if (!store.has(k)) store.set(k, v);
  loaded = true;
}
loadStore();
const flush = setInterval(() => { if (dirty && loaded) { writeJSONFile(STORE_FILE, Object.fromEntries(store)); dirty = false; } }, 15000);
flush.unref?.();
/** Load parcels shipped with a snapshot (static build). */
export function seedParcels(obj) { for (const [k, v] of Object.entries(obj)) store.set(k, v); }
export async function parcelsByIds(ids) { await loadStore(); return ids.map((id) => store.get(id)).filter(Boolean); }

const down = new Map(); // layer url -> time it failed (skip for 30 min)

function centroid(geom) {
  const ring = geom?.rings?.[0];
  if (!ring) return geom?.x != null ? { lat: geom.y, lon: geom.x } : null;
  let x = 0, y = 0;
  for (const [lx, ly] of ring) { x += lx; y += ly; }
  return { lon: x / ring.length, lat: y / ring.length };
}

function normalize(layer, f) {
  const base = layer.map(f.attributes);
  const c = f.centroid ? { lat: f.centroid.y, lon: f.centroid.x } : centroid(f.geometry);
  if (!base.parcelId || !c) return null;
  if (!base.address || /^0+\s/.test(String(base.address).trim())) return null; // vacant / unaddressed lots
  const area = SERVICE_AREAS.reduce((b, a) => (haversineMi(c.lat, c.lon, a.lat, a.lon) < haversineMi(c.lat, c.lon, b.lat, b.lon) ? a : b));
  const p = {
    ...base,
    parcelId: String(base.parcelId).trim(),
    address: titleCase(base.address), owner: base.owner?.trim() || null,
    mailingAddress: base.mailingAddress?.trim() || null,
    county: layer.county, city: titleCase(base.city) || area.name, zip: base.zip || null,
    residential: /^R/i.test(base.classCode || ''),
    lat: Math.round(c.lat * 1e6) / 1e6, lon: Math.round(c.lon * 1e6) / 1e6,
    yearBuilt: base.yearBuilt || null,
  };
  p.ownerOccupied = isOwnerOccupied(p.address, p.mailingAddress);
  if (p.ownerOccupied && !base.zip) p.zip = zipFrom(p.mailingAddress);
  const prev = store.get(p.parcelId);
  if (prev?.floodZone !== undefined) p.floodZone = prev.floodZone;
  if (prev?.value && !p.value) p.value = prev.value;
  store.set(p.parcelId, { ...prev, ...p, matchedStreet: undefined }); dirty = true;
  return p;
}
const zipFrom = (s) => (String(s || '').match(/\b(3\d{4})\b/) || [])[1] || null;
const titleCase = (s) => (s ? String(s).trim().toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Ne|Nw|Se|Sw|Ga)\b/g, (m) => m.toUpperCase()) : s);
function isOwnerOccupied(site, mail) {
  if (!site || !mail) return null;
  const n = (s) => String(s).toUpperCase().replace(/[^A-Z0-9 ]/g, '').split(/\s+/);
  const a = n(site), b = n(mail);
  return a[0] === b[0] && a[1] === b[1];
}

async function queryLayer(layer, params) {
  const since = down.get(layer.url);
  if (since && Date.now() - since < 30 * 60000) return [];
  const qs = new URLSearchParams({
    f: 'json', outSR: '4326', inSR: '4326', returnGeometry: 'true', geometryPrecision: '6', maxAllowableOffset: '0.00005',
    spatialRel: 'esriSpatialRelIntersects', outFields: layer.fields, ...params,
  });
  try {
    const d = await getJSON(`${layer.url}?${qs}`, { ttlMin: 7 * 1440, timeoutMs: 45000, retries: 1 });
    if (d.error) throw new Error(d.error.message);
    srcStatus(layer.county, true);
    return (d.features || []).map((f) => normalize(layer, f)).filter(Boolean);
  } catch (e) {
    down.set(layer.url, Date.now());
    srcStatus(layer.county, false, e.message);
    log('parcel layer down', layer.county, e.message);
    return [];
  }
}

const SUFFIX = { DRIVE: 'DR', ROAD: 'RD', AVENUE: 'AVE', WAY: 'WAY', CIRCLE: 'CIR', COURT: 'CT', LANE: 'LN', STREET: 'ST', PLACE: 'PL', TRAIL: 'TRL', PARKWAY: 'PKWY', BOULEVARD: 'BLVD', TERRACE: 'TER', RUN: 'RUN', CROSSING: 'XING', BEND: 'BND', POINT: 'PT', PATH: 'PATH', WALK: 'WALK' };

function envelope(lat, lon, radiusMi) {
  const dLat = radiusMi / 69, dLon = radiusMi / (69 * Math.cos((lat * Math.PI) / 180));
  return `${lon - dLon},${lat - dLat},${lon + dLon},${lat + dLat}`;
}

/** Parcels within radius of a point (closest first). */
export async function parcelsNear({ lat, lon, radiusMi = 0.3, limit = 30, residentialOnly = true, maxYearBuilt = null }) {
  const results = await Promise.all(LAYERS.map((layer) => queryLayer(layer, {
    geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', distance: String(radiusMi), units: 'esriSRUnit_StatuteMile',
    where: residentialOnly ? layer.resWhere : '1=1', resultRecordCount: String(Math.min(400, limit * 6)),
  })));
  let all = dedupe(results.flat());
  if (maxYearBuilt) {
    // Year built is not published in these layers; prefer older, lower-value stock as a proxy is NOT done — keep all.
    all = all.filter((p) => !p.yearBuilt || p.yearBuilt <= maxYearBuilt);
  }
  all.forEach((p) => (p._d = haversineMi(lat, lon, p.lat, p.lon)));
  all.sort((a, b) => a._d - b._d);
  return all.slice(0, limit).map(({ _d, ...p }) => p);
}

/** Parcels whose site address is on any of the named streets, within radius of the gauge. */
export async function parcelsOnStreets({ streets, lat, lon, radiusMi = 1.3, maxPerStreet = 80 }) {
  if (!streets?.length) return [];
  const out = [];
  for (const street of streets) {
    const parts = street.toUpperCase().split(/\s+/);
    const suf = parts.pop();
    const name = parts.join(' ').replace(/'/g, "''");
    const abbr = SUFFIX[suf] || suf;
    const res = await Promise.all(LAYERS.map((layer) => queryLayer(layer, {
      geometry: envelope(lat, lon, radiusMi), geometryType: 'esriGeometryEnvelope',
      where: `UPPER(${layer.addrField}) LIKE '% ${name} %' AND ${layer.resWhere}`, resultRecordCount: '1000',
    })));
    // Long arterials (e.g. Peachtree Rd) run far past the flood reach: keep the parcels nearest the gauge.
    const hits = res.flat()
      .filter((p) => { const a = ` ${String(p.address).toUpperCase()} `; return a.includes(` ${name} ${abbr} `) || a.includes(` ${name} ${suf} `); })
      .map((p) => ({ ...p, matchedStreet: street, _d: haversineMi(lat, lon, p.lat, p.lon) }))
      .sort((a, b) => a._d - b._d)
      .slice(0, maxPerStreet)
      .map(({ _d, ...p }) => p);
    out.push(...hits);
  }
  return dedupe(out);
}

function dedupe(arr) {
  const m = new Map();
  for (const p of arr) if (!m.has(p.parcelId)) m.set(p.parcelId, p);
  return [...m.values()];
}

/** FEMA flood zone at a point (cached via HTTP cache). */
export async function floodZone(lat, lon) {
  for (const src of FLOOD) {
    if (down.get(src.url) && Date.now() - down.get(src.url) < 30 * 60000) continue;
    const qs = new URLSearchParams({
      geometry: `${lon.toFixed(5)},${lat.toFixed(5)}`, geometryType: 'esriGeometryPoint', inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects', outFields: 'FLD_ZONE,ZONE_SUBTY,SFHA_TF', returnGeometry: 'false', f: 'json',
    });
    try {
      const d = await getJSON(`${src.url}?${qs}`, { ttlMin: 30 * 1440, timeoutMs: 30000, retries: 1 });
      if (d.error) throw new Error(d.error.message);
      srcStatus('FEMA', true);
      const zones = (d.features || []).map((f) => f.attributes);
      const z = zones.find((a) => a.SFHA_TF === 'T') || zones[0];
      if (!z) return src.emptyMeans;
      const sub = z.ZONE_SUBTY || '';
      return `${z.FLD_ZONE}${/FLOODWAY/i.test(sub) ? ' (floodway)' : /0\.2/.test(sub) ? ' (0.2% / 500-yr)' : ''}`;
    } catch (e) {
      down.set(src.url, Date.now());
      srcStatus('FEMA', false, e.message);
    }
  }
  return null;
}

/**
 * Flood zones for many parcels with ONE query per cluster: fetch the special-flood-hazard and 500-yr polygons
 * covering the parcels' bounding box, then point-in-polygon locally. Parcels outside every polygon are zone X.
 */
export async function floodZonesFor(props) {
  const need = props.filter((p) => p.floodZone == null);
  if (!need.length) return;
  const lats = need.map((p) => p.lat), lons = need.map((p) => p.lon);
  const pad = 0.002;
  const env = `${Math.min(...lons) - pad},${Math.min(...lats) - pad},${Math.max(...lons) + pad},${Math.max(...lats) + pad}`;
  for (const src of FLOOD) {
    if (down.get(src.url) && Date.now() - down.get(src.url) < 30 * 60000) continue;
    const qs = new URLSearchParams({
      geometry: env, geometryType: 'esriGeometryEnvelope', inSR: '4326', outSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      where: "SFHA_TF = 'T' OR ZONE_SUBTY LIKE '%0.2%'", outFields: 'FLD_ZONE,ZONE_SUBTY,SFHA_TF',
      returnGeometry: 'true', maxAllowableOffset: '0.00003', geometryPrecision: '6', f: 'json',
    });
    try {
      const d = await getJSON(`${src.url}?${qs}`, { ttlMin: 30 * 1440, timeoutMs: 45000, retries: 1 });
      if (d.error) throw new Error(d.error.message);
      srcStatus('FEMA', true);
      // SFHA polygons win over 500-yr when they overlap.
      const polys = (d.features || []).map((f) => ({ a: f.attributes, g: { type: 'Polygon', coordinates: f.geometry?.rings || [] } }))
        .sort((x, y) => (y.a.SFHA_TF === 'T') - (x.a.SFHA_TF === 'T'));
      for (const p of need) {
        // ArcGIS rings: outer + holes in one list; test each ring as its own polygon (holes rare at this scale).
        const hit = polys.find(({ g }) => g.coordinates.some((ring) => pointInPolygon(p.lon, p.lat, { type: 'Polygon', coordinates: [ring] })));
        const sub = hit?.a.ZONE_SUBTY || '';
        p.floodZone = !hit ? 'X (minimal)' : `${hit.a.FLD_ZONE}${/FLOODWAY/i.test(sub) ? ' (floodway)' : /0\.2/.test(sub) ? ' (0.2% / 500-yr)' : ''}`;
        rememberFlood(p);
      }
      return;
    } catch (e) {
      down.set(src.url, Date.now());
      srcStatus('FEMA', false, e.message);
    }
  }
}

/** Add City of Atlanta appraised values to Fulton parcels (batch by parcel id). */
export async function addAtlantaValues(parcels) {
  const need = parcels.filter((p) => p.county === 'Fulton' && !p.value);
  for (let i = 0; i < need.length; i += 80) {
    const chunk = need.slice(i, i + 80);
    const where = `PARCELID IN (${chunk.map((p) => `'${p.parcelId.replace(/'/g, "''")}'`).join(',')})`;
    try {
      const d = await getJSON(`${ATL_VALUES}?${new URLSearchParams({ where, outFields: 'PARCELID,TOT_APPR', returnGeometry: 'false', f: 'json' })}`, { ttlMin: 7 * 1440, timeoutMs: 40000, retries: 1 });
      if (d.error) throw new Error(d.error.message);
      srcStatus('City of Atlanta', true);
      const v = new Map((d.features || []).map((f) => [f.attributes.PARCELID, f.attributes.TOT_APPR]));
      chunk.forEach((p) => { if (v.get(p.parcelId)) { p.value = v.get(p.parcelId); const s = store.get(p.parcelId); if (s) s.value = p.value; } });
    } catch (e) { srcStatus('City of Atlanta', false, e.message); return; }
  }
}

export function rememberFlood(p) { const s = store.get(p.parcelId); if (s) { s.floodZone = p.floodZone; dirty = true; } }
