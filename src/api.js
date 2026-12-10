// Transport-agnostic API: the Node server and the static (browser-only) build both route through handle().
import { getState, getLead, allLeads, updateLead, playbookList, ensurePlaybookLevel } from './engine.js';
import { aiOutreach, templateOutreach } from './outreach.js';
import { parcelsByIds } from './enrich/parcels.js';
import { parseCSV } from './util.js';
import { COMPANY } from './config.js';

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
export const toCSV = (cols, rows) => [cols.map((c) => csvCell(c[0])).join(','), ...rows.map((r) => cols.map((c) => csvCell(c[1](r))).join(','))].join('\n');

const LEAD_COLS = [
  ['Lead ID', (l) => l.id], ['Score', (l) => l.score], ['Quality', (l) => l.tier], ['Status', (l) => l.status],
  ['Event Date', (l) => l.date], ['Trigger', (l) => l.trigger.type], ['Trigger Kind', (l) => l.trigger.kind], ['Prep (upcoming)', (l) => (l.trigger.prep ? 'yes' : '')],
  ['Source', (l) => l.source], ['Source URL', (l) => l.sourceUrl], ['Lead Type', (l) => l.leadType],
  ['Property Address', (l) => l.address], ['City', (l) => l.city], ['ZIP', (l) => l.zip], ['County', (l) => l.county],
  ['Owner', (l) => l.ownerName || l.owner], ['Owner Type', (l) => l.ownerType || (l.leadType === 'Area' ? 'Area campaign' : '')], ['Owner (county record)', (l) => l.owner], ['Mailing Address', (l) => l.mailingAddress], ['Owner Occupied', (l) => (l.ownerOccupied == null ? '' : l.ownerOccupied ? 'yes' : 'no')],
  ['Phone', (l) => l.phone], ['Email', (l) => l.email], ['Parcel ID', (l) => l.parcelId], ['Year Built', (l) => l.yearBuilt],
  ['Land Use', (l) => l.landUse], ['Value', (l) => l.value], ['Flood Zone', (l) => l.floodZone], ['Distance mi', (l) => l.distanceMi],
  ['Street Match', (l) => l.street], ['Lat', (l) => l.lat], ['Lon', (l) => l.lon], ['Score Reasons', (l) => l.reasons.join(' | ')],
  ['Notes', (l) => l.notes], ['Job Value', (l) => l.jobValue],
];

const json = (body, status = 200) => ({ status, type: 'application/json', body });
const csv = (body, filename) => ({ status: 200, type: 'text/csv; charset=utf-8', body, filename });

/**
 * @param {string} method  GET | POST
 * @param {string} pathWithQuery  e.g. /api/state
 * @param {string} [rawBody]  request body text
 * @param {{ ai?: boolean }} [opts]  ai=false skips the Claude call (browser build)
 */
export async function handle(method, pathWithQuery, rawBody = '', opts = {}) {
  const url = new URL(pathWithQuery, 'http://x');
  const p = url.pathname;
  let m;
  if (p === '/api/health') return json({ ok: true, refreshedAt: getState().refreshedAt });
  if (p === '/api/state') return json(getState());

  if ((m = p.match(/^\/api\/leads\/(.+)\/outreach$/))) {
    const lead = getLead(decodeURIComponent(m[1]));
    if (!lead) return json({ error: 'not found' }, 404);
    return json(opts.ai === false ? { ...templateOutreach(lead), note: 'Template draft. Claude drafts need the server version with ANTHROPIC_API_KEY.' } : await aiOutreach(lead));
  }
  if ((m = p.match(/^\/api\/leads\/(.+)$/)) && method === 'POST') {
    return json(updateLead(decodeURIComponent(m[1]), JSON.parse(rawBody || '{}')));
  }
  if (p === '/api/export.csv') {
    const body = method === 'POST' ? JSON.parse(rawBody || '{}') : {};
    const ids = body.ids ? new Set(body.ids) : null;
    const rows = allLeads().filter((l) => !ids || ids.has(l.id));
    return csv(toCSV(LEAD_COLS, rows), `rescue-water-leads-${new Date().toISOString().slice(0, 10)}.csv`);
  }
  if ((m = p.match(/^\/api\/playbooks\/([A-Z0-9]+)\/([\d.]+)\/list\.csv$/))) {
    const { p: pb, lvl } = playbookList(m[1], m[2]);
    if (!lvl) return json({ error: 'not found' }, 404);
    await ensurePlaybookLevel(pb, lvl);
    const parcels = await parcelsByIds(lvl.parcelIds || []);
    return csv(toCSV([
      ['Gauge', () => pb.gauge], ['Stage ft', () => lvl.stage], ['Category', () => lvl.category], ['Street', (x) => lvl.parcelStreets?.[x.parcelId] || ''],
      ['Property Address', (x) => x.address], ['City', (x) => x.city], ['ZIP', (x) => x.zip], ['Owner', (x) => x.owner],
      ['Mailing Address', (x) => x.mailingAddress], ['Owner Occupied', (x) => (x.ownerOccupied ? 'yes' : 'no')],
      ['Parcel ID', (x) => x.parcelId], ['Year Built', (x) => x.yearBuilt], ['Land Use', (x) => x.landUse],
    ], parcels), `playbook-${m[1]}-${m[2]}ft.csv`);
  }
  if ((m = p.match(/^\/api\/playbooks\/([A-Z0-9]+)\/([\d.]+)\/draft$/))) {
    const { p: pb, lvl } = playbookList(m[1], m[2]);
    if (!lvl) return json({ error: 'not found' }, 404);
    await ensurePlaybookLevel(pb, lvl);
    const prep = url.searchParams.get('prep') === '1';
    const t = {
      type: prep ? 'Flood preparedness' : `${pb.gauge} at ${lvl.stage} ft`, kind: 'flood', prep, date: new Date().toISOString(),
      details: lvl.statement, areas: [pb.nearestArea],
    };
    const d = templateOutreach({ trigger: t, areas: [pb.nearestArea], street: lvl.streets.slice(0, 3).join(', '), address: `homes on ${lvl.streets.slice(0, 2).join(' and ')}` });
    const intro = prep
      ? `Dear Neighbor,\n\nYour street (${lvl.streets.slice(0, 3).join(', ')}) is one the National Weather Service lists as flooding when ${pb.gauge} reaches ${lvl.stage} ft. Homes on these streets have flooded at this level before.\n\n`
      : `Dear Neighbor,\n\n${pb.gauge} has reached ${lvl.stage} ft today. At this level, NWS reports: "${lvl.statement.slice(0, 220)}…"\n\n`;
    const letter = intro + (prep
      ? `Before storm season: keep a phone number handy, photograph your crawl space/basement now (useful for insurance), clear yard drains, and raise valuables off lower floors.\n\nIf water gets in, ${COMPANY.name} answers 24/7 at ${COMPANY.phone}, arrives in about 90 minutes, extracts and dries to IICRC S500 standards, and works directly with your insurer.\n\n— ${COMPANY.name}, ${COMPANY.address}`
      : `If water reached your crawl space, basement or ground floor, the first 24–48 hours decide whether it stays a drying job or becomes a mold job. ${COMPANY.name} is on call 24/7 at ${COMPANY.phone}, with free moisture inspections and insurance-claim documentation.\n\n— ${COMPANY.name}, ${COMPANY.address}`);
    return json({ gauge: pb.gauge, streets: lvl.streets, parcelCount: lvl.parcelCount || 0, letter, sms: d.sms, doorHanger: d.doorHanger });
  }
  if (p === '/api/import-monday' && method === 'POST') {
    // Accepts a Monday.com board export. Matches on Lead ID column, else on property address.
    const rows = parseCSV(rawBody);
    const leads = allLeads();
    const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const byAddr = new Map(leads.filter((l) => l.address).map((l) => [norm(l.address), l]));
    let matched = 0, booked = 0, revenue = 0;
    for (const r of rows) {
      const key = Object.keys(r);
      const get = (re) => r[key.find((k) => re.test(k))];
      const id = get(/lead.?id/i);
      const lead = (id && leads.find((l) => l.id === id)) || byAddr.get(norm(get(/address|location|property/i)));
      if (!lead) continue;
      matched++;
      const st = String(get(/status|stage/i) || '');
      const value = parseFloat(String(get(/value|amount|revenue|invoice|total/i) || '').replace(/[^0-9.]/g, '')) || '';
      const status = /paid|closed.?won|complete/i.test(st) ? 'Paid' : /book|sched|won|in.?progress|job/i.test(st) ? 'Job Booked' : /inspect/i.test(st) ? 'Inspection Booked' : /contact|call|reach/i.test(st) ? 'Contacted' : /lost|no|dead/i.test(st) ? 'Not a fit' : null;
      if (status === 'Paid' || status === 'Job Booked') booked++;
      if (status === 'Paid') revenue += +value || 0;
      updateLead(lead.id, { status: status || undefined, jobValue: value === '' ? undefined : value });
    }
    return json({ rows: rows.length, matched, booked, revenue });
  }
  return null; // not an API route
}
