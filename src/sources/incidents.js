// Incident triggers: fires (fire-hose water = water damage), water-main breaks, and permits that reveal water damage.
// No metro-Atlanta fire department publishes an open incident feed, so we use:
//  1) DeKalb County building-permit applications (fire damage, water damage, flood, burst pipe, mold) — exact address.
//  2) Local news RSS (Google News) for house/apartment fires and water-main breaks — area-level, with article link.
import { getJSON, getText, nearestArea, log } from '../util.js';
import { SERVICE_AREAS, COUNTIES, IS_BROWSER } from '../config.js';

const DEKALB_PERMITS = 'https://dcgis.dekalbcountyga.gov/mapping/rest/services/Building_Permit_Applications/MapServer/0/query';

async function dekalbPermits(days = 120) {
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const where = `applicationDateTime >= DATE '${since}' AND (WorkTypeDescription LIKE 'Fire Damage%' OR WorkTypeDescription LIKE 'FIRE DAMAGE%' ` +
    `OR UPPER(comments) LIKE '%WATER DAMAGE%' OR UPPER(comments) LIKE '%FLOOD%' OR UPPER(comments) LIKE '%BURST%' ` +
    `OR UPPER(comments) LIKE '%PIPE BREAK%' OR UPPER(comments) LIKE '%MOLD%' OR UPPER(comments) LIKE '%TREE FELL%' OR UPPER(comments) LIKE '%TREE DAMAGE%' OR UPPER(comments) LIKE '%STORM DAMAGE%')`;
  const qs = new URLSearchParams({
    where, outFields: 'applicationDateTime,applicationNumber,locationLine1,WorkTypeDescription,comments,status,declaredValuation',
    returnGeometry: 'true', outSR: '4326', orderByFields: 'applicationDateTime DESC', resultRecordCount: '500', f: 'json',
  });
  const d = await getJSON(`${DEKALB_PERMITS}?${qs}`, { ttlMin: 60, timeoutMs: 60000 });
  if (d.error) throw new Error(d.error.message);
  const out = [];
  for (const f of d.features || []) {
    const a = f.attributes, g = f.geometry;
    if (!g) continue;
    const { area, distanceMi } = nearestArea(g.y, g.x, SERVICE_AREAS);
    if (distanceMi > 6) continue;
    const text = `${a.WorkTypeDescription || ''} ${a.comments || ''}`;
    const fire = /fire/i.test(a.WorkTypeDescription || '') && !/electrical only/i.test(a.WorkTypeDescription || '');
    const kind = fire ? 'fire' : /burst|pipe/i.test(text) ? 'freeze' : /tree|storm/i.test(text) ? 'storm' : 'flood';
    out.push({
      id: `permit-dekalb-${a.applicationNumber}`,
      source: 'DeKalb County building permits',
      sourceUrl: DEKALB_PERMITS.replace('/query', '') + `/query?where=applicationNumber%3D'${a.applicationNumber}'&outFields=*&f=html`,
      type: fire ? 'Fire-damage repair permit' : 'Damage repair permit',
      kind,
      // Permit = repair already in motion: contractor may be set, but water mitigation/mold is often separate.
      base: fire ? 30 : 26,
      title: `${a.WorkTypeDescription} — ${String(a.locationLine1 || '').trim()}`,
      date: new Date(a.applicationDateTime).toISOString(),
      counties: ['DeKalb'], areas: [area.name],
      lat: g.y, lon: g.x, radiusMi: 0.02, // the permitted property itself
      details: `Permit #${a.applicationNumber} (${a.status}). ${a.comments || ''}${a.declaredValuation ? ` Declared valuation $${Math.round(a.declaredValuation).toLocaleString()}.` : ''}`,
      active: false,
      exactProperty: true,
    });
  }
  return out;
}

// --------- news RSS ---------
const NEWS_QUERIES = [
  { kind: 'fire', type: 'House / apartment fire (news)', base: 30, q: '("house fire" OR "apartment fire" OR "home fire") (Atlanta OR DeKalb OR "Fulton County" OR "Cobb County" OR Decatur OR Smyrna OR Mableton OR Brookhaven OR Dunwoody OR "Sandy Springs" OR Stonecrest OR "South Fulton") when:14d' },
  { kind: 'water', type: 'Water-main break (news)', base: 24, q: '("water main break" OR "water main" OR "boil water") (Atlanta OR DeKalb OR Decatur OR Smyrna OR Brookhaven OR "Sandy Springs" OR "Cobb County") Georgia when:14d' },
  { kind: 'flood', type: 'Flooding (news)', base: 26, q: '(flooding OR "flash flood" OR "flooded homes") (Atlanta OR DeKalb OR Decatur OR Smyrna OR Mableton OR Brookhaven OR "Sandy Springs" OR "South Fulton") Georgia when:14d' },
];
const ATL_SOURCES = /^(11alive|wsb|95\.5 wsb|fox ?5 atlanta|atlanta news first|the atlanta journal-constitution|ajc|cbs news|wxia|patch|decaturish|rough draft atlanta|marietta daily journal|appen media|the champion|reporter newspapers|atlanta intown|georgia public broadcasting|wabe)/i;
const PLACE_ALIASES = [
  ...SERVICE_AREAS.map((a) => [a.name, a.name]),
  ['Roswell', 'North Fulton'], ['Alpharetta', 'North Fulton'], ['Johns Creek', 'North Fulton'], ['Milton', 'North Fulton'],
  ['East Point', 'South Fulton'], ['College Park', 'South Fulton'], ['Union City', 'South Fulton'], ['Fairburn', 'South Fulton'],
  ['Lithonia', 'Stonecrest'], ['Tucker', 'Decatur'], ['Chamblee', 'Brookhaven'], ['Doraville', 'Brookhaven'], ['Clarkston', 'Decatur'],
  ['Kirkwood', 'East Lake'], ['Buckhead', 'Atlanta'], ['Midtown', 'Atlanta'], ['Grant Park', 'Glenwood Park'], ['Ormewood', 'East Atlanta'],
  ['Austell', 'Mableton'], ['Vinings', 'Smyrna'], ['Marietta', 'Smyrna'], ['DeKalb', 'Decatur'], ['Cobb', 'Smyrna'], ['Fulton', 'Atlanta'], ['Atlanta', 'Atlanta'],
];
const unxml = (s) => String(s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/<[^>]+>/g, ' ').trim();

async function newsRSS() {
  const out = [];
  for (const nq of NEWS_QUERIES) {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(nq.q)}&hl=en-US&gl=US&ceid=US:en`;
    let xml;
    try { xml = await getText(url, { ttlMin: 30, timeoutMs: 30000 }); } catch (e) { log('news rss failed', e.message); continue; }
    for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const it = m[1];
      const title = unxml((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
      const link = unxml((it.match(/<link>([\s\S]*?)<\/link>/) || [])[1]);
      const date = new Date(unxml((it.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1]));
      const src = unxml((it.match(/<source[^>]*>([\s\S]*?)<\/source>/) || [])[1]);
      if (!ATL_SOURCES.test(src) || /vegas/i.test(src)) continue;
      if (/\b(Ohio|Pennsylvania|Indiana|Illinois|Kentucky|Texas|California|Florida|Alabama|Tennessee|Carolina|New York|Missouri)\b/i.test(title)) continue;
      if (nq.kind === 'fire' && !/fire/i.test(title)) continue;
      if (nq.kind === 'water' && !/water main|boil water|water outage/i.test(title)) continue;
      if (nq.kind === 'flood' && !/flood/i.test(title)) continue;
      const hit = PLACE_ALIASES.find(([k]) => new RegExp(`\\b${k}\\b`, 'i').test(title));
      if (!hit) continue;
      const area = SERVICE_AREAS.find((a) => a.name === hit[1]);
      // Street-level hint: "on Main Street", "Memorial Drive home"
      const street = (title.match(/\b(?:on|along|near)\s+((?:[A-Z][\w']+\s){1,3}(?:Street|St|Road|Rd|Drive|Dr|Avenue|Ave|Way|Lane|Ln|Court|Ct|Circle|Parkway|Pkwy|Boulevard|Blvd|Place|Pl|Trail))\b/) || [])[1];
      out.push({
        id: 'news-' + Buffer.from(link).toString('base64url').slice(-24),
        source: `Local news · ${src || 'Google News'}`,
        sourceUrl: link,
        type: nq.type, kind: nq.kind, base: nq.base,
        title, date: date.toISOString(),
        counties: [area.county], areas: [area.name],
        lat: area.lat, lon: area.lon, radiusMi: 0,
        details: `${title}${street ? `\nStreet mentioned: ${street}` : ''}\nArea-level lead: confirm the exact address from the article, then canvass the immediate neighbors (shared walls in apartments and townhomes often get water damage too).`,
        street: street || null,
        active: Date.now() - date.getTime() < 3 * 864e5,
      });
    }
  }
  const seen = new Set();
  return out.filter((t) => (seen.has(t.title) ? false : seen.add(t.title)));
}

export const INCIDENT_SOURCES = ([
  { name: 'DeKalb building permits (fire / water / storm damage)', what: 'Exact-address repair permits for fire, water, flood, burst-pipe, mold and storm damage', url: DEKALB_PERMITS.replace('/query', ''), fetch: () => dekalbPermits(180) },
  { browserBlocked: true, name: 'Local news (fires, water-main breaks, flooding)', what: 'Google News RSS from Atlanta outlets, matched to service areas', url: 'https://news.google.com/rss', fetch: newsRSS },
]).filter((s) => !(IS_BROWSER && s.browserBlocked)); // Google News sends no CORS headers
export const incidentTriggers = async () => (await Promise.all(INCIDENT_SOURCES.map((s) => s.fetch().catch(() => [])))).flat();
void COUNTIES;
