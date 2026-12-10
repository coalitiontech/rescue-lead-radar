// Outreach drafts for water-damage leads.
// Deterministic templates always work; if Claude API credentials are available the draft is personalized by Claude.
import { COMPANY } from './config.js';

const first = (owner) => {
  if (!owner) return 'Neighbor';
  if (/LLC|INC|TRUST|CORP|PROPERT|HOLDING|LP\b|BANK|ASSOC|CHURCH|COUNTY|CITY/i.test(owner)) return 'Property Owner';
  return 'Homeowner';
};

// NWS report codes -> plain language for homeowner-facing copy.
const PLAIN = {
  'TSTM WND DMG': 'thunderstorm wind damage', 'NON-TSTM WND DMG': 'wind damage', 'TSTM WND GST': 'thunderstorm winds',
  'SNOW/ICE DMG': 'ice storm damage', 'FREEZING RAIN': 'ice storm', 'HAIL': 'hail', 'TORNADO': 'tornado',
  'FLASH FLOOD': 'flash flooding', 'FLOOD': 'flooding', 'HEAVY RAIN': 'heavy rain',
};
const plainType = (type) => PLAIN[type] || String(type).toLowerCase().replace(/\(news\)/, '').trim();

const HOOK = {
  flood: (t) => `the flooding reported near you on ${fmtDate(t.date)}`,
  storm: (t) => `the ${plainType(t.type)} reported near you on ${fmtDate(t.date)}`,
  freeze: (t) => `the hard freeze (${t.magnitude ?? ''}°F) that hit ${t.areas?.[0] || 'your area'} ${t.prep ? 'this week' : 'on ' + fmtDate(t.date)}`,
  fire: (t) => `the fire response near you on ${fmtDate(t.date)}`,
  water: (t) => `the water-main break reported near you on ${fmtDate(t.date)}`,
};

const CHECK = {
  flood: 'water in a crawl space or basement, damp carpet or baseboards, a musty smell, or warped flooring',
  storm: 'ceiling stains, wet attic insulation, water around windows, or a roof leak after the storm',
  freeze: 'low water pressure, a hissing sound in walls, a sudden jump in your water bill, or damp spots under sinks and in the crawl space',
  fire: 'standing water or soaked drywall from fire-hose water — it starts growing mold within 48 hours even if the fire was small',
  water: 'water in the crawl space or basement or soil washing against the foundation',
};

export function fmtDate(iso) {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
}

export function templateOutreach(lead) {
  const t = lead.trigger;
  const k = HOOK[t.kind] ? t.kind : 'flood';
  const who = first(lead.owner);
  const addr = lead.address || (lead.areas?.[0] ? `homes in ${lead.areas[0]}` : 'your home');
  const prep = t.prep;
  const letter = prep
    ? `Dear ${who},\n\nThe National Weather Service is forecasting ${t.kind === 'freeze' ? 'a hard freeze' : 'flooding'} for ${lead.areas?.[0] || 'your area'}. ` +
      `${t.kind === 'freeze' ? 'Atlanta homes are not built for sustained cold: pipes in crawl spaces and exterior walls split, and the leak shows up when they thaw.' : 'Homes along this creek have flooded before at these water levels.'}\n\n` +
      `Three quick steps tonight: ${t.kind === 'freeze' ? 'drip faucets on exterior walls, open sink cabinets, and know where your main water shut-off is.' : 'move valuables off basement floors, clear gutters and drains, and know where your main water shut-off is.'}\n\n` +
      `If water gets in, ${COMPANY.name} answers 24/7 at ${COMPANY.phone} and is typically on site within 90 minutes. We dry to IICRC S500 standards and work directly with your insurance company.\n\n— The ${COMPANY.name} team, ${COMPANY.address}`
    : `Dear ${who},\n\nWe're reaching out to ${addr} because of ${HOOK[k](t)}. Water damage is not always visible on day one. Look for ${CHECK[k]}.\n\n` +
      `Within 24–48 hours, trapped moisture turns into mold and the repair cost climbs fast. A free moisture inspection (thermal camera + moisture meter) takes about 30 minutes and gives you documentation for an insurance claim.\n\n` +
      `${COMPANY.name} is local (${COMPANY.address}), available 24/7, and helps homeowners file claims with State Farm, Allstate, Nationwide, Liberty Mutual and others.\n\nCall or text ${COMPANY.phone}.\n\n— The ${COMPANY.name} team`;
  const sms = prep
    ? `${COMPANY.name}: ${t.kind === 'freeze' ? 'Hard freeze' : 'Flooding'} expected in ${lead.areas?.[0] || 'your area'}. If water gets in, we're on call 24/7: ${COMPANY.phone}. Reply STOP to opt out.`
    : `${COMPANY.name} (Atlanta): After ${HOOK[k](t)}, we're offering free moisture checks. 24/7, ~90-min response, insurance help: ${COMPANY.phone}. Reply STOP to opt out.`;
  const callScript = `Hi, this is ___ with ${COMPANY.name}, the water-damage restoration company on Memorial Drive. ` +
    `We're checking on homes near ${lead.street || lead.areas?.[0] || 'you'} after ${HOOK[k](t)}. Have you noticed ${CHECK[k].split(',')[0]}? ` +
    `We can do a free 30-minute moisture inspection today and document it for insurance.`;
  const doorHanger = `${prep ? 'BE READY' : 'WE WERE IN YOUR NEIGHBORHOOD'} — ${HOOK[k](t)}. Free moisture inspection • 24/7 • 90-min response • Insurance help • ${COMPANY.phone}`;
  return { letter, sms, callScript, doorHanger, engine: 'template' };
}

let client = null;
async function getClient() {
  if (client !== null) return client;
  try {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    client = new Anthropic();
  } catch { client = false; }
  return client;
}

export async function aiOutreach(lead) {
  const base = templateOutreach(lead);
  const c = await getClient();
  if (!c || (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN && !process.env.ANTHROPIC_PROFILE)) {
    return { ...base, note: 'Template draft (set ANTHROPIC_API_KEY to enable Claude-personalized drafts).' };
  }
  const facts = {
    company: COMPANY,
    trigger: { type: lead.trigger.type, kind: lead.trigger.kind, date: lead.trigger.date, details: lead.trigger.details?.slice(0, 600), upcoming: !!lead.trigger.prep, source: lead.trigger.source },
    property: { address: lead.address, city: lead.city, yearBuilt: lead.yearBuilt, floodZone: lead.floodZone, ownerType: first(lead.owner), street: lead.street },
    score: lead.score, tier: lead.tier,
  };
  try {
    const response = await c.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: {
        effort: 'low',
        format: {
          type: 'json_schema',
          schema: {
            type: 'object', additionalProperties: false,
            required: ['letter', 'sms', 'callScript', 'doorHanger'],
            properties: { letter: { type: 'string' }, sms: { type: 'string' }, callScript: { type: 'string' }, doorHanger: { type: 'string' } },
          },
        },
      },
      system: 'You write outreach for a licensed, local water-damage restoration company in metro Atlanta. ' +
        'Tone: calm, neighborly, specific, helpful; never alarmist, never claim to know the home is damaged, never invent facts, ' +
        'never mention the owner by name, keep within the facts given. Letter <=170 words; SMS <=300 characters and ends with "Reply STOP to opt out."; ' +
        'call script <=80 words; door hanger <=35 words. Always include the phone number.',
      messages: [{ role: 'user', content: `Write outreach for this lead. Facts (JSON):\n${JSON.stringify(facts)}` }],
    });
    if (response.stop_reason === 'refusal') return { ...base, note: 'Claude declined; template used.' };
    const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    return { ...JSON.parse(text), engine: response.model };
  } catch (e) {
    return { ...base, note: 'Claude unavailable (' + (e.status || e.message) + '); template used.' };
  }
}
