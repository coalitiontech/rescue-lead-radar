// Lead quality score (0-100) for WATER DAMAGE restoration likelihood + bookability.
// Transparent, rule-based so the team can see *why* a lead is Hot.
import { SCORE_TIERS } from './config.js';
import { hoursAgo } from './util.js';

export function scoreLead({ trigger, property, distanceMi, onImpactStreet }) {
  const reasons = [];
  // 1) Trigger severity (0-40)
  let sev = trigger.base;
  reasons.push(`${trigger.type}: +${sev}`);

  // 2) Proximity / exposure certainty (0-20)
  let prox = 0;
  if (onImpactStreet) { prox = 20; reasons.push('On a street NWS lists as flooding at this stage: +20'); }
  else if (distanceMi != null) {
    prox = distanceMi <= 0.15 ? 18 : distanceMi <= 0.3 ? 15 : distanceMi <= 0.5 ? 11 : distanceMi <= 1 ? 6 : 2;
    reasons.push(`${distanceMi.toFixed(2)} mi from report: +${prox}`);
  } else if (trigger.geometry || trigger.kind === 'freeze') { prox = 8; reasons.push('Inside affected warning area: +8'); }

  // 3) Recency (0-20) — water damage escalates to mold in 24-48h; first call wins.
  const anchor = trigger.kind === 'freeze' && trigger.thawDate ? trigger.thawDate + 'T12:00:00-05:00' : trigger.date;
  const h = hoursAgo(anchor);
  let rec;
  if (trigger.prep) { rec = 10; reasons.push('Upcoming event — preparedness window: +10'); }
  else if (h <= 24) rec = 20; else if (h <= 72) rec = 16; else if (h <= 168) rec = 11; else if (h <= 720) rec = 6; else if (h <= 2160) rec = 3; else rec = 1;
  if (!trigger.prep) reasons.push(`${h < 48 ? Math.round(h) + ' h' : Math.round(h / 24) + ' days'} since event: +${rec}`);

  // 4) Property susceptibility + bookability (0-20)
  let prop = 0;
  if (property) {
    const yb = +property.yearBuilt || 0;
    if (yb && yb < 1960) { prop += 7; reasons.push(`Built ${yb} (old supply lines): +7`); }
    else if (yb && yb < 1985) { prop += 5; reasons.push(`Built ${yb}: +5`); }
    else if (yb && yb < 2000) { prop += 2; reasons.push(`Built ${yb}: +2`); }
    const z = (property.floodZone || '').toUpperCase();
    if (/^(A|AE|AO|AH|VE|V)\b/.test(z)) { prop += 7; reasons.push(`FEMA flood zone ${z}: +7`); }
    else if (/0\.2|X500|SHADED/.test(z)) { prop += 3; reasons.push('500-yr floodplain: +3'); }
    if (property.residential) { prop += 3; reasons.push('Residential: +3'); }
    if (property.ownerOccupied) { prop += 3; reasons.push('Owner-occupied (decision maker on site): +3'); }
    if (property.basement) { prop += 2; reasons.push('Basement: +2'); }
    prop = Math.min(prop, 20);
  }
  const score = Math.max(0, Math.min(100, Math.round(sev + prox + rec + prop)));
  const tier = SCORE_TIERS.find((t) => score >= t.min).tier;
  return { score, tier, reasons, parts: { severity: sev, proximity: prox, recency: rec, property: prop } };
}
