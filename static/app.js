/* Lead Radar dashboard (vanilla JS + Leaflet) */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtD = (iso) => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) : '—';
const fmtDay = (iso) => iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }) : '—';
const money = (n) => '$' + Math.round(n || 0).toLocaleString();
const TIER_COLOR = { Hot: '#e91d30', Warm: '#c07a10', Nurture: '#5b6873' };
const KIND_LABEL = { flood: 'Flood', storm: 'Storm', freeze: 'Freeze', fire: 'Fire', water: 'Water main' };

let S = null; // server state
let sortKey = 'score', sortDir = -1, selected = null;
let map, layer, trigLayer;

// Server build: HTTP API. Static build (window.LR_READY from lead-engine.js): same routes, in the browser.
const STATIC = !!window.LR_READY;
async function api(path, opts = {}) {
  if (STATIC) {
    const LR = await window.LR_READY;
    const r = await LR.api.handle(opts.method || 'GET', path, opts.body || '', { ai: false });
    if (!r || r.status >= 400) throw new Error(JSON.stringify(r?.body || 'not found'));
    return r.body;
  }
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (!r.ok) throw new Error(await r.text());
  return r.headers.get('content-type')?.includes('json') ? r.json() : r.text();
}
async function download(path, filename, opts = {}) {
  const body = await api(path, opts);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8' }));
  a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.style.display = 'block'; setTimeout(() => (t.style.display = 'none'), 2600); }

// ---------------- load ----------------
async function load() {
  S = await api('/api/state');
  renderHeader(); renderKPIs(); fillFilters(); renderLeads(); renderTriggers(); renderPlaybooks(); renderFreeze(); renderResults(); renderSources();
}

function renderHeader() {
  $('#refreshInfo').innerHTML = S.refreshedAt
    ? `Data: ${fmtDay(S.windowFrom)} to ${fmtDay(S.refreshedAt)}<br>Last ${S.windowDays} days, fixed snapshot`
    : 'No data yet';
}

function renderKPIs() {
  const L = S.leads;
  const d3 = L.filter((l) => ageH(l) <= 72);
  const hot = L.filter((l) => l.tier === 'Hot');
  const activeTrig = S.triggers.filter((t) => t.active);
  const booked = L.filter((l) => ['Job Booked', 'Paid'].includes(l.status));
  const paid = L.filter((l) => l.status === 'Paid');
  const k = [
    { v: activeTrig.length, l: 'Active at snapshot time', alert: activeTrig.some((t) => !t.prep) },
    { v: d3.length.toLocaleString(), l: 'New in last 72 h' },
    { v: hot.length.toLocaleString(), l: 'Hot leads (score 70+)' },
    { v: L.length.toLocaleString(), l: 'Total qualified leads' },
    { v: L.filter((l) => l.mailingAddress).length.toLocaleString(), l: 'With owner mailing address' },
    { v: `${booked.length} / ${money(paid.reduce((a, l) => a + (+l.jobValue || 0), 0))}`, l: 'Jobs booked / paid revenue' },
  ];
  $('#kpis').innerHTML = k.map((x) => `<div class="kpi ${x.alert ? 'alert' : ''}"><div class="v">${x.v}</div><div class="l">${x.l}</div></div>`).join('');
}
// Event date as YYYY-MM-DD in Atlanta time, to compare with the From/To date inputs.
const etDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
// Ages for filters and KPIs are measured from the snapshot time, so "last 3 days" means the snapshot's last 3 days.
const asOf = () => (S?.refreshedAt ? new Date(S.refreshedAt).getTime() : Date.now());
const ageH = (l) => (asOf() - new Date(l.date).getTime()) / 36e5;

function fillFilters() {
  if (S.windowFrom) { // date pickers only offer days inside the snapshot
    ['#fFrom', '#fTo'].forEach((id) => { $(id).min = etDay(S.windowFrom); $(id).max = etDay(S.refreshedAt); });
  }
  const fa = $('#fArea');
  if (fa.options.length <= 1) S.areas.forEach((a) => fa.add(new Option(a, a)));
  const fs = $('#fStatus');
  if (fs.options.length <= 1) S.statuses.forEach((a) => fs.add(new Option(a, a)));
}

// ---------------- leads ----------------
function filtered() {
  const q = $('#q').value.toLowerCase().trim();
  const tier = $('#fTier').value, kind = $('#fKind').value, area = $('#fArea').value, st = $('#fStatus').value;
  const dsel = $('#fDays').value, days = +dsel, contact = $('#fContact').checked, otype = $('#fOwner').value;
  return S.leads.filter((l) => {
    if (tier && l.tier !== tier) return false;
    if (kind && l.trigger.kind !== kind) return false;
    if (area && l.city !== area && !(l.areas || []).includes(area)) return false;
    if (st && l.status !== st) return false;
    if (contact && !l.mailingAddress) return false;
    if (otype === 'Property' && l.leadType !== 'Property') return false;
    if (otype && otype !== 'Property' && l.ownerType !== otype) return false;
    if (dsel === 'custom') {
      const d = etDay(l.date), from = $('#fFrom').value, to = $('#fTo').value;
      if ((from && d < from) || (to && d > to)) return false;
    } else if (!l.trigger.prep && ageH(l) > days * 24) return false;
    if (q && !`${l.address} ${l.owner} ${l.ownerName} ${l.ownerType} ${l.street} ${l.trigger.type} ${l.trigger.title} ${l.city} ${l.parcelId}`.toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => {
    const va = sortVal(a), vb = sortVal(b);
    return (va > vb ? 1 : va < vb ? -1 : 0) * sortDir;
  });
}
function sortVal(l) {
  if (sortKey === 'date') return new Date(l.date).getTime();
  if (sortKey === 'type') return l.trigger.type;
  if (sortKey === 'score') return l.score * 1e10 + new Date(l.date).getTime() / 1e3;
  return l[sortKey] ?? '';
}

function renderLeads() {
  const rows = filtered();
  const show = rows.slice(0, 600);
  $('#leadTable tbody').innerHTML = show.map((l) => `
    <tr data-id="${esc(l.id)}" class="${selected === l.id ? 'sel' : ''}">
      <td><span class="score ${l.tier}">${l.score}</span></td>
      <td class="nw">${fmtDay(l.date)}<div class="muted small">${l.trigger.prep ? '<span class="prep">Prep</span>' : relAge(l)}</div></td>
      <td><span class="kind">${KIND_LABEL[l.trigger.kind] || l.trigger.kind}</span>${esc(l.trigger.type)}<div class="muted small">${esc(l.source)}</div></td>
      <td>${esc(l.address || (l.leadType === 'Area' ? 'Area campaign · ' + (l.areas || []).join(', ') : '—'))}<div class="muted small">${esc([l.city, l.zip, l.county && l.county + ' Co.'].filter(Boolean).join(' · '))}${l.distanceMi != null ? ' · ' + l.distanceMi.toFixed(2) + ' mi' : ''}</div></td>
      <td>${ownerCell(l)}</td>
      <td>${esc(l.yearBuilt || '—')}</td>
      <td>${esc(l.floodZone || '—')}</td>
      <td><span class="muted small">${esc(l.status)}</span></td>
    </tr>`).join('');
  $('#leadCount').textContent = `${rows.length.toLocaleString()} leads match${rows.length > show.length ? ', showing top ' + show.length : ''} · Hot ${rows.filter((r) => r.tier === 'Hot').length} · Warm ${rows.filter((r) => r.tier === 'Warm').length} · Nurture ${rows.filter((r) => r.tier === 'Nurture').length}`;
  $$('#leadTable tbody tr').forEach((tr) => tr.onclick = () => openLead(tr.dataset.id));
  drawMap(show);
}
function ownerCell(l) {
  if (l.leadType === 'Area') return `<span class="muted">Neighborhood campaign, no single owner</span><div class="muted small">Door hangers and geo-targeted ads for ${esc((l.areas || []).join(', '))}</div>`;
  if (!l.owner) return '<span class="muted">Owner lookup pending</span>';
  const occ = l.ownerOccupied ? 'Owner-occupied' : l.ownerOccupied === false ? 'Absentee owner' : '';
  return `<b>${esc(l.ownerName || l.owner)}</b><div class="muted small">${esc([l.ownerType, occ].filter(Boolean).join(' · '))}</div>` +
    (l.mailingAddress ? `<div class="muted small">${esc(l.mailingAddress)}</div>` : '');
}
const relAge = (l) => { const h = (Date.now() - new Date(l.date).getTime()) / 36e5; return h < 1 ? 'just now' : h < 48 ? Math.round(h) + ' h ago' : Math.round(h / 24) + ' days ago'; };

function initMap() {
  map = L.map('map', { preferCanvas: true }).setView([33.82, -84.38], 10);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors', maxZoom: 19, className: 'map-tiles' }).addTo(map);
  trigLayer = L.layerGroup().addTo(map);
  layer = L.layerGroup().addTo(map);
  const hq = L.circleMarker([33.7403, -84.3577], { radius: 7, color: '#ffffff', fillColor: '#006aac', fillOpacity: 1, weight: 2 }).addTo(map);
  hq.bindTooltip('Rescue Restoration HQ · 1052 Memorial Dr SE');
}
function drawMap(rows) {
  if (!map) return;
  layer.clearLayers(); trigLayer.clearLayers();
  const shownTrig = new Set(rows.map((r) => r.triggerId));
  for (const t of S.triggers) {
    if (!shownTrig.has(t.id)) continue;
    if (t.geometry) L.geoJSON(t.geometry, { style: { color: t.kind === 'freeze' ? '#5b6873' : '#006aac', weight: 1, fillOpacity: 0.03 } }).addTo(trigLayer);
    else if (t.lat != null && t.radiusMi) L.circle([t.lat, t.lon], { radius: t.radiusMi * 1609, color: '#006aac', weight: 1, fillOpacity: 0.04 }).addTo(trigLayer);
  }
  for (const l of rows) {
    if (l.lat == null) continue;
    const m = L.circleMarker([l.lat, l.lon], { radius: l.leadType === 'Area' ? 9 : 5, color: TIER_COLOR[l.tier], fillColor: TIER_COLOR[l.tier], fillOpacity: 0.75, weight: 1 });
    m.bindTooltip(`<b>${esc(l.address || l.areas?.join(', '))}</b><br>${esc(l.trigger.type)} · ${l.score}`);
    m.on('click', () => openLead(l.id));
    m.addTo(layer);
  }
}

// ---------------- drawer ----------------
async function openLead(id) {
  const l = S.leads.find((x) => x.id === id); if (!l) return;
  selected = id;
  $$('#leadTable tbody tr').forEach((tr) => tr.classList.toggle('sel', tr.dataset.id === id));
  if (l.lat != null && map) map.setView([l.lat, l.lon], Math.max(map.getZoom(), 14));
  const t = { ...l.trigger, ...(S.triggers.find((x) => x.id === l.triggerId) || {}) };
  const kv = [
    ['Event date', fmtD(l.date)], ['Trigger', `${esc(t.type)}${t.prep ? ' <span class="prep">Prep</span>' : ''}`],
    ['Source', `${esc(l.source)} · <a href="${esc(l.sourceUrl)}" target="_blank" rel="noopener">View record</a>`],
    ['Property', esc(l.address || '—')], ['City / ZIP / County', esc([l.city, l.zip, l.county].filter(Boolean).join(' · ') || '—')],
    ...(l.leadType === 'Area'
      ? [['Owner', `<span class="muted">Neighborhood campaign: many homes, no single owner.</span> <a href="#" onclick="return areaLeads('${esc((l.areas || [])[0] || '')}')">Show property leads in ${esc((l.areas || [])[0] || 'this area')}</a>`]]
      : [['Owner', l.owner ? `<b>${esc(l.ownerName || l.owner)}</b>${l.ownerName && l.ownerName !== l.owner ? `<div class="muted small">County record: ${esc(l.owner)}</div>` : ''}` : '—'],
         ['Owner type', esc(l.ownerType || '—') + (['Business', 'Trust / estate', 'Lender', 'Nonprofit / church'].includes(l.ownerType)
           ? ` · <a href="https://opencorporates.com/companies?q=${encodeURIComponent(l.owner)}&jurisdiction_code=us_ga" target="_blank" rel="noopener">Look up officers and registered agent</a>` : '')]]),
    ['Mailing address', esc(l.mailingAddress || '—')],
    ['Owner-occupied', l.ownerOccupied == null ? '—' : l.ownerOccupied ? 'Yes (mailing = site)' : 'No — absentee / landlord'],
    ['Phone / email', l.phone || l.email ? esc([l.phone, l.email].filter(Boolean).join(' · ')) : '<span class="muted">Not public record. Flag for skip-trace and scrub against DNC first.</span>'],
    ['Parcel ID', esc(l.parcelId || '—')], ['Year built', esc(l.yearBuilt || '—')], ['Land use', esc(l.landUse || '—')],
    ['Assessed / appraised', l.value ? money(l.value) : '—'], ['Living area', l.sqft ? l.sqft.toLocaleString() + ' sq ft' : '—'],
    ['FEMA flood zone', esc(l.floodZone || '—')], ['Distance to report', l.distanceMi != null ? l.distanceMi.toFixed(2) + ' mi' : '—'],
    ['Street match', esc(l.street || '—')],
  ];
  $('#drawerBody').innerHTML = `
    <button class="close" onclick="closeDrawer()" aria-label="Close">×</button>
    <div><span class="score ${l.tier}">${l.score}</span> <span class="tier ${l.tier}">${l.tier}</span> <span class="kind">· ${KIND_LABEL[t.kind]}</span></div>
    <h2>${esc(l.address || 'Area campaign: ' + (l.areas || []).join(', '))}</h2>
    <div class="muted">${esc(t.title)}</div>
    <div class="kv">${kv.map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join('')}</div>
    <div class="sec"><div class="sec-h"><b>Why this score</b></div><ul class="reasons">${l.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>
    <div class="sec"><div class="sec-h"><b>Event details from the public record</b></div><p class="details">${esc(t.details || '—')}</p></div>
    <div class="sec">
      <div class="sec-h"><b>Pipeline</b></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <select id="dStatus">${S.statuses.map((s) => `<option ${s === l.status ? 'selected' : ''}>${s}</option>`).join('')}</select>
        <input id="dValue" type="number" placeholder="Job value $" value="${esc(l.jobValue || '')}" style="width:130px">
        <button class="btn sm" id="dSave">Save</button>
      </div>
      <textarea id="dNotes" placeholder="Notes: call outcome, inspection time, adjuster" style="min-height:60px;margin-top:8px">${esc(l.notes || '')}</textarea>
    </div>
    <div class="sec">
      <div class="sec-h"><b>Outreach draft</b><button class="btn sm ghost" id="dGen">Draft</button></div>
      <div class="out-tabs">${['letter', 'doorHanger', 'callScript', 'sms'].map((k, i) => `<button data-k="${k}" class="${i ? '' : 'active'}">${{ letter: 'Mail letter', doorHanger: 'Door hanger', callScript: 'Call script', sms: 'SMS (opt-in only)' }[k]}</button>`).join('')}</div>
      <textarea id="dOut" placeholder="Click Draft to write outreach for this lead."></textarea>
      <div id="dOutNote" class="muted small"></div>
    </div>`;
  $('#drawer').classList.add('open');
  $('#dSave').onclick = async () => {
    const body = { status: $('#dStatus').value, notes: $('#dNotes').value, jobValue: $('#dValue').value };
    const upd = await api('/api/leads/' + encodeURIComponent(id), { method: 'POST', body: JSON.stringify(body) });
    Object.assign(l, upd); toast('Saved'); renderKPIs(); renderLeads(); renderResults();
  };
  let drafts = null, cur = 'letter';
  $$('.out-tabs button').forEach((b) => b.onclick = () => { $$('.out-tabs button').forEach((x) => x.classList.remove('active')); b.classList.add('active'); cur = b.dataset.k; if (drafts) $('#dOut').value = drafts[cur] || ''; });
  $('#dGen').onclick = async () => {
    $('#dGen').textContent = 'Drafting…';
    try {
      drafts = await api('/api/leads/' + encodeURIComponent(id) + '/outreach');
      $('#dOut').value = drafts[cur] || '';
      $('#dOutNote').textContent = drafts.note || ('Drafted by ' + drafts.engine);
    } finally { $('#dGen').textContent = 'Redraft'; }
  };
}
window.areaLeads = (area) => {
  closeDrawer(); $('#q').value = ''; $('#fArea').value = area; $('#fOwner').value = 'Property'; renderLeads(); return false;
};
window.closeDrawer = () => { $('#drawer').classList.remove('open'); selected = null; };

// ---------------- triggers ----------------
function renderTriggers() {
  const leadsBy = {};
  S.leads.forEach((l) => (leadsBy[l.triggerId] = (leadsBy[l.triggerId] || 0) + 1));
  const ts = [...S.triggers].sort((a, b) => (b.active - a.active) || new Date(b.date) - new Date(a.date));
  $('#triggerList').innerHTML = ts.length ? ts.slice(0, 300).map((t) => `
    <div class="row ${t.active && !t.prep ? 'active' : ''}">
      <div><div>${fmtDay(t.date)}</div><div class="kind">${KIND_LABEL[t.kind]}</div>${t.active ? '<div class="flag Hot">Active now</div>' : ''}${t.prep ? '<div class="prep">Prep</div>' : ''}</div>
      <div>
        <h4>${esc(t.title)}</h4>
        <div class="meta">${esc((t.areas || []).join(', ') || (t.counties || []).join(', ') + ' Co.')} · ${esc(t.source)} · <a href="${esc(t.sourceUrl)}" target="_blank" rel="noopener">Record</a></div>
        <p>${esc(t.details || '')}</p>
      </div>
      <div class="side"><div class="count">${(leadsBy[t.id] || 0).toLocaleString()}</div><div class="muted small">leads</div>
        <button class="btn sm ghost" style="margin-top:4px" onclick="filterTrigger('${esc(t.id)}')">View leads</button></div>
    </div>`).join('') : '<div class="pad muted">No triggers in this snapshot.</div>';
}
window.filterTrigger = (id) => {
  const t = S.triggers.find((x) => x.id === id);
  $('#q').value = t.type; $('#fKind').value = t.kind; $('#fDays').value = '9999'; syncDateRange();
  switchTab('leads'); renderLeads();
};

// ---------------- playbooks ----------------
// Feet below the first flood category (minor, else action); negative = already above it. Unknown sorts last.
const ftToFlood = (p) => {
  const c = p.categories || {}, flood = c.minor?.stage ?? c.action?.stage;
  return p.currentStage == null || flood == null ? Infinity : flood - p.currentStage;
};
const PB_SORTS = {
  levels: (a, b) => b.levels.length - a.levels.length,
  name: (a, b) => String(a.gauge).localeCompare(String(b.gauge)),
  stage: (a, b) => (b.currentStage ?? -Infinity) - (a.currentStage ?? -Infinity),
  nearFlood: (a, b) => ftToFlood(a) - ftToFlood(b),
};
const pbSortEl = $('#pbSort');
pbSortEl.value = PB_SORTS[localStorage.getItem('lr-pb-sort')] ? localStorage.getItem('lr-pb-sort') : 'levels';
pbSortEl.addEventListener('change', () => { localStorage.setItem('lr-pb-sort', pbSortEl.value); renderPlaybooks(); });

function renderPlaybooks() {
  const open = new Set([...document.querySelectorAll('.pb.open')].map((el) => el.id));
  const pbs = [...(S.playbooks || [])].sort(PB_SORTS[pbSortEl.value] || PB_SORTS.levels);
  if (!pbs.length) { $('#playbookList').innerHTML = '<div class="muted">No gauge data in this snapshot.</div>'; return; }
  $('#playbookList').innerHTML = pbs.map((p) => {
    const cats = p.categories || {};
    const stages = p.levels.map((l) => l.stage);
    const lo = Math.min(p.currentStage ?? Infinity, ...stages, cats.action?.stage ?? Infinity);
    const base = Number.isFinite(lo) ? Math.max(0, Math.floor(lo - 2)) : 0; // elevation-style gauges (e.g. 814 ft) start near their range
    const max = Math.max(...stages, cats.major?.stage || 0, p.currentStage || 0) * 1.03 || 30;
    const pos = (v) => Math.max(0, Math.min(100, ((v - base) / (max - base)) * 100));
    const order = ['action', 'minor', 'moderate', 'major'].filter((k) => cats[k]?.stage != null);
    const segs = order.map((k, i) => { const a = pos(cats[k].stage), b = i + 1 < order.length ? pos(cats[order[i + 1]].stage) : 100; return `<div class="seg ${k}" style="left:${a}%;width:${b - a}%" title="${k} ${cats[k].stage} ft"></div>`; }).join('');
    const ft = ftToFlood(p);
    const trig = p.levels.filter((l) => l.triggered).length, armed = p.levels.filter((l) => l.armed).length;
    const totalParcels = p.levels.reduce((a, l) => a + (l.parcelCount || 0), 0);
    return `<div class="pb${open.has('pb-' + p.lid) ? ' open' : ''}" id="pb-${esc(p.lid)}">
      <div class="pb-head" onclick="this.parentElement.classList.toggle('open')">
        <div><span class="name">${esc(p.gauge)}</span> <span class="muted small mono">${esc(p.lid)}</span> <span class="muted small">· near ${esc(p.nearestArea)} · ${esc(p.county || '')} Co.</span>
          <div class="small" style="color:var(--ink-2)">Now <b>${p.currentStage ?? '—'} ft</b>${p.forecastStage != null ? ' · forecast ' + p.forecastStage + ' ft' : ''}${Number.isFinite(ft) ? (ft > 0 ? ' · <b>' + ft.toFixed(1) + ' ft</b> below flood stage' : ' · <b class="flag Hot">above flood stage</b>') : ''}<span class="muted"> · action ${cats.action?.stage ?? '—'} · minor ${cats.minor?.stage ?? '—'} · moderate ${cats.moderate?.stage ?? '—'} · major ${cats.major?.stage ?? '—'} ft</span></div>
          <div class="gaugebar">${segs}${p.currentStage != null ? `<div class="mk" style="left:${pos(p.currentStage)}%" title="Now ${p.currentStage} ft"></div>` : ''}</div></div>
        <div class="side">${trig ? `<div class="flag Hot">${trig} level${trig > 1 ? 's' : ''} triggered</div>` : armed ? `<div class="flag Warm">${armed} level${armed > 1 ? 's' : ''} within 2 ft</div>` : '<div class="flag idle">Standing by</div>'}
          <div class="muted small">${p.levels.length} impact levels · ${p.streetCount || 0} streets · ${totalParcels.toLocaleString()} parcels mapped</div>
          <a class="small" href="${esc(p.hydrograph)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">Hydrograph</a></div>
      </div>
      <div class="pb-body">${p.levels.map((l) => `
        <div class="level ${l.triggered ? 'triggered' : l.armed ? 'armed' : ''}">
          <div><div class="stage">${l.stage} ft</div><div class="muted small">${esc(l.category)}</div></div>
          <div class="small">${esc(l.statement)}<div class="streets">${l.streets.map((s) => `<span>${esc(s)}</span>`).join('')}</div></div>
          <div class="small">${l.parcelCount != null ? `<b>${l.parcelCount}</b> parcels on these streets` : '<span class="muted">Parcels are looked up when you download the list</span>'}
            <div class="acts">
              <button class="btn sm ghost" onclick="pbList(this,'${esc(p.lid)}',${l.stage})">Mail list (CSV)</button>
              <button class="btn sm ghost" onclick="pbDraft('${esc(p.lid)}',${l.stage},false)">Same-day flood letter</button>
              <button class="btn sm ghost" onclick="pbDraft('${esc(p.lid)}',${l.stage},true)">Pre-season prep piece</button>
            </div></div>
        </div>`).join('')}</div>
    </div>`;
  }).join('');
}
window.pbList = async (btn, lid, stage) => {
  const t = btn.textContent; btn.textContent = 'Looking up parcels…'; btn.disabled = true;
  try { await download(`/api/playbooks/${lid}/${stage}/list.csv`, `playbook-${lid}-${stage}ft.csv`); S = await api('/api/state'); renderPlaybooks(); }
  catch (e) { toast('Parcel lookup failed: ' + e.message); }
  finally { btn.textContent = t; btn.disabled = false; }
};
window.pbDraft = async (lid, stage, prep) => {
  const d = await api(`/api/playbooks/${lid}/${stage}/draft?prep=${prep ? 1 : 0}`);
  $('#drawerBody').innerHTML = `<button class="close" onclick="closeDrawer()" aria-label="Close">×</button><h2>${prep ? 'Preparedness piece' : 'Same-day flood outreach'}</h2>
    <div class="muted">${esc(d.gauge)} · ${stage} ft · ${d.parcelCount} parcels · streets: ${esc(d.streets.join(', '))}</div>
    <h4>Mail letter</h4><textarea style="min-height:260px">${esc(d.letter)}</textarea>
    <h4>Door hanger</h4><textarea style="min-height:70px">${esc(d.doorHanger)}</textarea>
    <h4>Text (opt-in list only)</h4><textarea style="min-height:70px">${esc(d.sms)}</textarea>`;
  $('#drawer').classList.add('open');
};

// ---------------- freeze ----------------
function renderFreeze() {
  const fz = S.freeze || { series: [], triggers: [] };
  // Chart: daily min across all areas (coldest) — SVG
  const days = {};
  fz.series.forEach((s) => s.days.forEach((d) => { days[d.date] = Math.min(days[d.date] ?? 99, d.min); }));
  const pts = Object.entries(days).sort();
  if (pts.length) {
    const W = Math.max(900, pts.length * 3), H = 220, pad = 34;
    const vals = pts.map((p) => p[1]); const lo = Math.min(10, ...vals), hi = Math.max(...vals);
    const x = (i) => pad + (i / (pts.length - 1)) * (W - pad - 10), y = (v) => H - pad - ((v - lo) / (hi - lo)) * (H - pad - 12);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    const ti = pts.findIndex((p) => p[0] >= today);
    const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
    const months = pts.map((p, i) => [p[0], i]).filter(([d]) => d.endsWith('-01'));
    $('#freezeChart').innerHTML = `<div class="muted small">Coldest daily low across the 19 service areas, °F. Last 30 days of the snapshot.</div>
      <svg width="${W}" height="${H}" style="display:block;font-family:var(--mono)">
        <line x1="${pad}" x2="${W}" y1="${y(20)}" y2="${y(20)}" stroke="#e91d30" stroke-dasharray="4 3"/><text x="${pad + 2}" y="${y(20) - 3}" fill="#c8102e" font-size="10">20°F hard freeze</text>
        <line x1="${pad}" x2="${W}" y1="${y(32)}" y2="${y(32)}" stroke="#6b7279" stroke-dasharray="2 4"/><text x="${pad + 2}" y="${y(32) - 3}" fill="#6b7279" font-size="10">32°F</text>
        ${ti > 0 ? `<rect x="${x(ti)}" y="0" width="${W - x(ti)}" height="${H - pad}" fill="#eef2f5"/><text x="${x(ti) + 4}" y="12" fill="#4b5257" font-size="10">Forecast</text>` : ''}
        <path d="${path}" fill="none" stroke="#006aac" stroke-width="1.3"/>
        ${pts.map((p, i) => p[1] <= 20 ? `<circle cx="${x(i)}" cy="${y(p[1])}" r="2.6" fill="#e91d30"><title>${p[0]}: ${p[1]}°F</title></circle>` : '').join('')}
        ${months.map(([d, i]) => `<text x="${x(i)}" y="${H - 14}" fill="#6b7279" font-size="10">${new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short' })}</text>`).join('')}
        ${[lo, 32, hi].map((v) => `<text x="2" y="${y(v) + 3}" fill="#6b7279" font-size="10">${Math.round(v)}°</text>`).join('')}
      </svg>`;
  }
  const ev = [...fz.triggers].sort((a, b) => new Date(b.date) - new Date(a.date));
  $('#freezeEvents').innerHTML = ev.length ? ev.map((t) => `<div class="row ${t.active ? 'active' : ''}">
      <div><div>${fmtDay(t.date)}</div><div class="muted small">Thaw ${esc(t.thawDate)}</div>${t.prep ? '<div class="prep">Forecast · prep</div>' : ''}</div>
      <div><h4>${esc(t.title)}</h4><p>${esc(t.details)}</p></div>
      <div class="side"><button class="btn sm ghost" onclick="filterTrigger('${esc(t.id)}')">View leads</button></div></div>`).join('')
    : '<div class="pad muted">No freeze events in the window.</div>';
}

// ---------------- results ----------------
function renderResults() {
  const L = S.leads;
  const steps = S.statuses.filter((s) => s !== 'Not a fit');
  const idx = (s) => steps.indexOf(s);
  const reached = (s) => L.filter((l) => idx(l.status) >= idx(s)).length;
  const maxN = Math.max(1, L.length);
  const paidRev = L.filter((l) => l.status === 'Paid').reduce((a, l) => a + (+l.jobValue || 0), 0);
  const booked = reached('Job Booked');
  $('#funnel').innerHTML = `<h3>Pilot funnel (all time)</h3>` + steps.map((s) => {
    const n = reached(s);
    return `<div class="funnel-row"><div>${s}</div><div><div class="funnel-bar${s === 'Paid' ? ' paid' : ''}" style="width:${Math.max(0.5, (n / maxN) * 100)}%"></div></div><div><b>${n.toLocaleString()}</b></div></div>`;
  }).join('') + `<div class="kv" style="border-top:1px solid var(--rule-2);padding-top:10px"><div>Booked jobs</div><div><b>${booked}</b></div><div>Paid revenue</div><div><b>${money(paidRev)}</b></div>
    <div>Avg paid job</div><div>${money(paidRev / Math.max(1, L.filter((l) => l.status === 'Paid').length))}</div>
    <div>Lead-to-booked rate</div><div>${L.length ? ((booked / L.length) * 100).toFixed(2) : 0}%</div>
    <div>Contacted-to-booked rate</div><div>${reached('Contacted') ? ((booked / reached('Contacted')) * 100).toFixed(1) : 0}%</div></div>`;
  const kinds = {};
  L.forEach((l) => { const k = (kinds[l.trigger.kind] ||= { n: 0, b: 0, r: 0 }); k.n++; if (idx(l.status) >= idx('Job Booked')) k.b++; if (l.status === 'Paid') k.r += +l.jobValue || 0; });
  $('#byKind').innerHTML = `<table><tr><th>Trigger</th><th>Leads</th><th>Booked</th><th>Paid $</th></tr>${Object.entries(kinds).map(([k, v]) => `<tr><td>${KIND_LABEL[k]}</td><td>${v.n.toLocaleString()}</td><td>${v.b}</td><td>${money(v.r)}</td></tr>`).join('')}</table>`;
}
$('#mondayFile').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const res = await api('/api/import-monday', { method: 'POST', headers: { 'Content-Type': 'text/csv' }, body: await f.text() });
  $('#importResult').textContent = `Matched ${res.matched} of ${res.rows} Monday.com rows to radar leads (${res.booked} booked, ${money(res.revenue)} paid).`;
  load();
};

// ---------------- sources ----------------
function renderSources() {
  if (!S.sources?.length) { $('#sourceStatus').innerHTML = '<div class="pad muted">Source status appears after the first pull finishes.</div>'; return; }
  $('#sourceStatus').innerHTML = `<table><thead><tr><th>Status</th><th>Source</th><th>What it provides</th><th style="text-align:right">Records</th><th style="text-align:right">Time</th><th>Endpoint</th></tr></thead><tbody>${S.sources.map((s) => `<tr>
    <td>${s.ok ? '<span class="flag ok">OK</span>' : s.ok === false ? '<span class="flag Hot">Error</span>' : '<span class="flag idle">Idle</span>'}</td>
    <td><b>${esc(s.name)}</b>${s.error ? `<div class="small flag Hot" style="font-weight:400">${esc(s.error)}</div>` : ''}</td>
    <td class="muted">${esc(s.what)}</td>
    <td style="text-align:right">${s.count != null ? s.count.toLocaleString() : '—'}</td>
    <td style="text-align:right" class="muted">${s.ms ? (s.ms / 1000).toFixed(1) + ' s' : '—'}</td>
    <td class="url"><a href="${esc(s.url)}" target="_blank" rel="noopener" title="${esc(s.url)}">${esc(s.url.replace(/^https?:\/\//, ''))}</a></td></tr>`).join('')}</tbody></table>`;
}

// ---------------- wiring ----------------
function switchTab(name) {
  $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  if (name === 'leads' && map) setTimeout(() => map.invalidateSize(), 50);
}
$$('.tabs button').forEach((b) => b.onclick = () => switchTab(b.dataset.tab));
['#q', '#fTier', '#fKind', '#fArea', '#fDays', '#fFrom', '#fTo', '#fStatus', '#fOwner', '#fContact'].forEach((s) => $(s).addEventListener('input', renderLeads));
$$('#leadTable th').forEach((th) => th.onclick = () => { const k = th.dataset.sort; sortDir = sortKey === k ? -sortDir : -1; sortKey = k; renderLeads(); });
$('#fDays').addEventListener('input', syncDateRange);
function syncDateRange() {
  const custom = $('#fDays').value === 'custom';
  $('#dateRange').hidden = !custom;
  if (custom && !$('#fFrom').value && !$('#fTo').value) {
    // Start with the whole snapshot so the table isn't empty while picking dates.
    $('#fFrom').value = $('#fFrom').min; $('#fTo').value = $('#fTo').max;
    renderLeads();
  }
}
$('#exportBtn').onclick = () => download('/api/export.csv', `rescue-water-leads-${new Date().toISOString().slice(0, 10)}.csv`,
  { method: 'POST', body: JSON.stringify({ ids: filtered().map((l) => l.id) }) });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
initMap();
if (STATIC) {
  // No server: loads the fixed snapshot (data.json) shipped with the site. Nothing is refreshed.
  window.LR_READY.then(load).catch((e) => { $('#refreshInfo').textContent = 'Engine failed to start: ' + e.message; });
} else {
  load();
}
