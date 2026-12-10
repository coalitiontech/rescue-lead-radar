// NWS National Water Prediction Service creek/river gauges.
// Each gauge carries official "impact statements" listing the streets that flood at each stage —
// we turn those into pre-built repeat-flood street playbooks that fire the moment a gauge crosses a stage.
import { getJSON, nearestArea, log } from '../util.js';
import { BBOX, SERVICE_AREAS, GAUGE_CATEGORY_POINTS } from '../config.js';

const NWPS = 'https://api.water.noaa.gov/nwps/v1';
const CAT_ORDER = ['action', 'minor', 'moderate', 'major'];

// Pull street names out of NWS impact prose, e.g.
// "...along Peachtree Park Drive...Fairhaven Circle...Peachtree Battle Avenue and Circle..."
const SUFFIX = '(?:Drive|Dr|Road|Rd|Avenue|Ave|Way|Circle|Cir|Court|Ct|Lane|Ln|Street|St|Place|Pl|Trail|Trl|Parkway|Pkwy|Boulevard|Blvd|Terrace|Ter|Highway|Hwy|Run|Crossing|Bend|Point|Path|Walk)';
const STREET_RE = new RegExp(`((?:[A-Z][a-zA-Z']+\\s){1,4})${SUFFIX}(?:\\s+and\\s+(${SUFFIX}))?\\b`, 'g');
const STOP = /^(The|A|Water|Homes|Sections|Portions|Parts|Near|Along|Flooding|Major|Minor|Moderate|Serious|Significant|Several|Numerous|Many|Some|Backyards|Businesses|Apartments|Parking|Lots|Interstate|Bridge|Gage|Creek|River|North|South|East|West)\s/;

export function extractStreets(text) {
  const found = new Set();
  for (const m of text.matchAll(STREET_RE)) {
    let name = m[0].replace(/\s+and\s+\w+$/, '').trim();
    while (STOP.test(name)) name = name.replace(STOP, '');
    const suffix = name.split(' ').pop();
    if (name.split(' ').length < 2) continue;
    if (/^(Interstate|I|US|GA|Highway|Georgia|State)\b/.test(name) || /Highway$/.test(name)) continue;
    found.add(name);
    if (m[2]) found.add(name.replace(new RegExp(`${suffix}$`), m[2])); // "Peachtree Battle Avenue and Circle"
  }
  return [...found];
}

export async function listGauges() {
  const url = `${NWPS}/gauges?bbox.xmin=${BBOX.xmin}&bbox.ymin=${BBOX.ymin}&bbox.xmax=${BBOX.xmax}&bbox.ymax=${BBOX.ymax}&srid=EPSG_4326`;
  const d = await getJSON(url, { ttlMin: 10, timeoutMs: 90000, retries: 5 });
  return d.gauges || [];
}

async function gaugeDetail(lid) {
  return getJSON(`${NWPS}/gauges/${lid}`, { ttlMin: 720, timeoutMs: 60000, retries: 3 });
}

function categoryForStage(stage, cats) {
  let cat = null;
  for (const c of CAT_ORDER) if (cats?.[c]?.stage > 0 && stage >= cats[c].stage) cat = c;
  return cat;
}

// Returns { gauges: [...status], playbooks: [...], triggers: [...] }
export async function gaugeWatch() {
  const list = await listGauges();
  const gauges = [], playbooks = [], triggers = [];
  // Fetch details in small batches; the NWPS API is occasionally slow.
  const queue = [...list];
  const worker = async () => {
    while (queue.length) {
      const g = queue.shift();
      let d;
      try { d = await gaugeDetail(g.lid); } catch (e) { log('gauge', g.lid, e.message); d = null; }
      const { area, distanceMi } = nearestArea(g.latitude, g.longitude, SERVICE_AREAS);
      const obs = g.status?.observed || d?.status?.observed || {};
      const fc = g.status?.forecast || d?.status?.forecast || {};
      const cats = d?.flood?.categories || {};
      const impacts = (d?.flood?.impacts || []).map((i) => ({ stage: i.stage, statement: i.statement, streets: extractStreets(i.statement) }));
      const obsCat = categoryForStage(obs.primary, cats);
      const fcCat = fc.primary > -999 ? categoryForStage(fc.primary, cats) : null;
      const rec = {
        lid: g.lid, name: g.name, county: d?.county || null, lat: g.latitude, lon: g.longitude,
        nearestArea: area.name, distanceMi: Math.round(distanceMi * 10) / 10,
        stage: obs.primary ?? null, unit: obs.primaryUnit || 'ft', flowKcfs: obs.secondary ?? null,
        observedAt: obs.validTime || null, observedCategory: obsCat || obs.floodCategory || null,
        forecastStage: fc.primary > -999 ? fc.primary : null, forecastAt: fc.primary > -999 ? fc.validTime : null,
        forecastCategory: fcCat,
        categories: cats,
        historicCrest: d?.flood?.crests?.historic?.[0] || null,
        recentCrests: (d?.flood?.crests?.recent || []).slice(0, 3),
        hydrograph: `https://water.noaa.gov/gauges/${g.lid}`,
        impactsCount: impacts.length,
        inService: d?.inService?.enabled ?? true,
      };
      gauges.push(rec);

      if (impacts.length && distanceMi < 8) {
        const stageNow = Math.max(rec.stage ?? -99, rec.forecastStage ?? -99);
        playbooks.push({
          id: 'pb-' + g.lid, lid: g.lid, gauge: g.name, nearestArea: area.name, county: rec.county,
          lat: g.latitude, lon: g.longitude, hydrograph: rec.hydrograph,
          currentStage: rec.stage, forecastStage: rec.forecastStage, categories: cats,
          levels: impacts.sort((a, b) => a.stage - b.stage).map((i) => ({
            ...i,
            category: categoryForStage(i.stage, cats) || 'below action',
            armed: stageNow >= i.stage - 2 && stageNow < i.stage,
            triggered: stageNow >= i.stage,
          })),
        });
      }

      const worst = [obsCat, fcCat].filter(Boolean).sort((a, b) => CAT_ORDER.indexOf(b) - CAT_ORDER.indexOf(a))[0];
      if (worst && distanceMi < 8) {
        const stageNow = Math.max(rec.stage ?? -99, rec.forecastStage ?? -99);
        const hit = impacts.filter((i) => stageNow >= i.stage).sort((a, b) => b.stage - a.stage)[0];
        triggers.push({
          id: `gauge-${g.lid}-${(rec.observedAt || '').slice(0, 13)}`,
          source: 'NWS/USGS creek gauge (NWPS)',
          sourceUrl: rec.hydrograph,
          type: `Gauge ${worst} flood stage`,
          kind: 'flood',
          prep: !obsCat && !!fcCat,
          base: GAUGE_CATEGORY_POINTS[worst],
          title: `${g.name}: ${rec.stage} ${rec.unit} (${obsCat || 'forecast ' + fcCat})`,
          date: rec.observedAt || new Date().toISOString(),
          active: true,
          counties: rec.county ? [rec.county] : [],
          areas: [area.name],
          lat: g.latitude, lon: g.longitude,
          radiusMi: 0.8,
          streets: hit?.streets || [],
          details: hit?.statement || `Gauge at ${worst} stage.`,
          gaugeLid: g.lid,
        });
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  gauges.sort((a, b) => a.distanceMi - b.distanceMi);
  playbooks.sort((a, b) => b.levels.length - a.levels.length);
  return { gauges, playbooks, triggers };
}
