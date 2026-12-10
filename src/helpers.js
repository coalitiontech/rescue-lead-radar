// Pure helpers shared by the Node server and the browser build.

// Minimal RFC4180 CSV parser (quoted fields, embedded commas/newlines).
export function parseCSV(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...rest] = rows;
  return rest.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

export function haversineMi(lat1, lon1, lat2, lon2) {
  const R = 3958.8, toR = (d) => (d * Math.PI) / 180;
  const dLat = toR(lat2 - lat1), dLon = toR(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Ray-casting point in polygon; coords are [lon,lat] rings (GeoJSON).
export function pointInPolygon(lon, lat, geometry) {
  if (!geometry) return false;
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
  for (const poly of polys) {
    const ring = poly[0];
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if (((yi > lat) !== (yj > lat)) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}

export function polygonCentroid(geometry) {
  const ring = geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.coordinates[0][0];
  let x = 0, y = 0;
  for (const [lx, ly] of ring) { x += lx; y += ly; }
  return { lon: x / ring.length, lat: y / ring.length };
}

export function nearestArea(lat, lon, areas) {
  let best = null, bd = Infinity;
  for (const a of areas) {
    const d = haversineMi(lat, lon, a.lat, a.lon);
    if (d < bd) { bd = d; best = a; }
  }
  return { area: best, distanceMi: bd };
}

export const hoursAgo = (iso) => (Date.now() - new Date(iso).getTime()) / 3600000;

// Owner classification from the county "owner" field (no lookups; pattern only).
const OWNER_TYPES = [
  ['Government', /\b(COUNTY|CITY OF|STATE OF|HOUSING AUTH|BOARD OF EDUC|UNITED STATES|SCHOOL DIST|AUTHORITY|DEPT OF)\b/],
  ['Lender', /\b(BANK|MORTGAGE|FEDERAL NATIONAL|FEDERAL HOME LOAN|SECRETARY OF HOUSING|LOAN SERVICING)\b/],
  ['Nonprofit / church', /\b(CHURCH|MINISTR\w*|TEMPLE|SYNAGOGUE|MOSQUE|CONGREGATION|DIOCESE|FOUNDATION|HOMEOWNERS|ASSOCIATION|ASSOC|CONDOMINIUM)\b/],
  ['Trust / estate', /\b(TRUST|TRUSTEE|TRUSTEES|TR|ESTATE OF|REVOCABLE|LIVING TR)\b/],
  ['Business', /\b(LLC|L L C|INC|CORP|CORPORATION|CO|COMPANY|LP|LLP|LTD|PARTNERS|PARTNERSHIP|HOLDING|HOLDINGS|PROPERTIES|PROPERTY|INVESTMENTS?|REALTY|CAPITAL|VENTURES|GROUP|ENTERPRISES|DEVELOPMENT|RENTALS?|HOMES)\b/],
];
export function ownerType(owner) {
  if (!owner) return null;
  const o = String(owner).toUpperCase().replace(/[.,]/g, ' ');
  for (const [type, re] of OWNER_TYPES) if (re.test(o)) return type;
  return 'Individual';
}
// County rolls are ALL CAPS; title-case for reading, keeping suffixes and entity abbreviations upper-case.
const KEEP_UPPER = new Set(['LLC', 'LP', 'LLP', 'INC', 'II', 'III', 'IV', 'JR', 'SR', 'USA', 'US', 'GA', 'LTD', 'TR', 'ATL', 'NA', 'SFR', 'JV', 'PC', 'PLLC', 'REIT']);
const KEEP_LOWER = new Set(['of', 'the', 'and', 'for', 'de', 'at']);
export function ownerName(owner) {
  if (!owner) return null;
  return String(owner).trim().replace(/\s+/g, ' ').split(' ').map((w, i) => {
    const bare = w.replace(/[^A-Za-z]/g, '').toUpperCase();
    if (KEEP_UPPER.has(bare) || /^[A-Z]$/i.test(bare)) return w.toUpperCase();
    if (i > 0 && KEEP_LOWER.has(w.toLowerCase())) return w.toLowerCase();
    return w.toLowerCase().replace(/(^|[-'’(/&])([a-z])/g, (_, p, c) => p + c.toUpperCase()).replace(/^Mc([a-z])/, (_, c) => 'Mc' + c.toUpperCase());
  }).join(' ');
}
