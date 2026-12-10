// Central configuration: service area, triggers, scoring weights.
// Everything here is tuned for Rescue Restoration's WATER DAMAGE RESTORATION service only.

export const COMPANY = {
  name: 'Rescue Restoration',
  phone: '404-726-0254',
  email: 'service@rescuega.com',
  address: '1052 Memorial Drive SE, Atlanta, GA 30316',
  site: 'https://rescuega.com/services/water-restoration/',
  promise: '24/7 emergency response, ~90 minute arrival, IICRC S500 drying, insurance-claim help',
};

// Service areas published on rescuega.com/locations (19 areas) mapped to county + centroid.
export const SERVICE_AREAS = [
  { name: 'Atlanta', county: 'Fulton', lat: 33.7490, lon: -84.3880, primary: true },
  { name: 'Atkins Park', county: 'Fulton', lat: 33.7835, lon: -84.3530 },
  { name: 'Avondale Estates', county: 'DeKalb', lat: 33.7712, lon: -84.2671 },
  { name: 'Brookhaven', county: 'DeKalb', lat: 33.8651, lon: -84.3366, primary: true },
  { name: 'Cabbagetown', county: 'Fulton', lat: 33.7489, lon: -84.3633 },
  { name: 'Candler Park', county: 'DeKalb', lat: 33.7637, lon: -84.3393 },
  { name: 'Decatur', county: 'DeKalb', lat: 33.7748, lon: -84.2963 },
  { name: 'Druid Hills', county: 'DeKalb', lat: 33.7807, lon: -84.3260 },
  { name: 'Dunwoody', county: 'DeKalb', lat: 33.9462, lon: -84.3346 },
  { name: 'East Atlanta', county: 'DeKalb', lat: 33.7398, lon: -84.3460 },
  { name: 'East Lake', county: 'DeKalb', lat: 33.7529, lon: -84.3060 },
  { name: 'Edgewood', county: 'Fulton', lat: 33.7555, lon: -84.3433 },
  { name: 'Glenwood Park', county: 'Fulton', lat: 33.7408, lon: -84.3600 },
  { name: 'Mableton', county: 'Cobb', lat: 33.8187, lon: -84.5824, primary: true },
  { name: 'North Fulton', county: 'Fulton', lat: 34.0232, lon: -84.3616, primary: true },
  { name: 'Sandy Springs', county: 'Fulton', lat: 33.9304, lon: -84.3733, primary: true },
  { name: 'Smyrna', county: 'Cobb', lat: 33.8840, lon: -84.5144 },
  { name: 'South Fulton', county: 'Fulton', lat: 33.5950, lon: -84.5700, primary: true },
  { name: 'Stonecrest', county: 'DeKalb', lat: 33.7085, lon: -84.1349 },
];

export const COUNTIES = {
  Fulton: { fips: '13121', ugc: 'GAC121' },
  DeKalb: { fips: '13089', ugc: 'GAC089' },
  Cobb: { fips: '13067', ugc: 'GAC067' },
};

// Bounding box that covers every service area plus a margin.
export const BBOX = { xmin: -84.78, ymin: 33.52, xmax: -84.05, ymax: 34.12 };

export const NWS_WFO = 'FFC'; // NWS Peachtree City office covers metro Atlanta
export const USER_AGENT = 'RescueLeadRadar/0.1 (water-damage-lead-research)';

// --- Trigger definitions -------------------------------------------------
// base = trigger severity points (0-40) feeding the lead score.
export const NWS_ALERT_TRIGGERS = {
  'Flash Flood Emergency': { base: 40, kind: 'flood' },
  'Flash Flood Warning': { base: 36, kind: 'flood' },
  'Flood Warning': { base: 30, kind: 'flood' },
  'Flood Advisory': { base: 18, kind: 'flood' },
  'Flood Watch': { base: 10, kind: 'flood', prep: true },
  'Flash Flood Watch': { base: 10, kind: 'flood', prep: true },
  'Tornado Warning': { base: 30, kind: 'storm' },
  'Severe Thunderstorm Warning': { base: 20, kind: 'storm' },
  'Tropical Storm Warning': { base: 30, kind: 'storm' },
  'Hurricane Warning': { base: 36, kind: 'storm' },
  'Hard Freeze Warning': { base: 32, kind: 'freeze' },
  'Hard Freeze Watch': { base: 14, kind: 'freeze', prep: true },
  'Freeze Warning': { base: 22, kind: 'freeze' },
  'Extreme Cold Warning': { base: 34, kind: 'freeze' },
  'Cold Weather Advisory': { base: 16, kind: 'freeze' },
  'Winter Storm Warning': { base: 26, kind: 'freeze' },
  'Ice Storm Warning': { base: 28, kind: 'freeze' },
  'Winter Weather Advisory': { base: 12, kind: 'freeze' },
};

// NWS Local Storm Report types that plausibly put water inside a home.
export const LSR_TRIGGERS = {
  'FLASH FLOOD': { base: 40, kind: 'flood', radiusMi: 0.6 },
  'FLOOD': { base: 34, kind: 'flood', radiusMi: 0.6 },
  'HEAVY RAIN': { base: 22, kind: 'flood', radiusMi: 0.8, minMag: 2.0 },
  'TORNADO': { base: 34, kind: 'storm', radiusMi: 0.6 },
  'TSTM WND DMG': { base: 20, kind: 'storm', radiusMi: 0.3 },
  'NON-TSTM WND DMG': { base: 16, kind: 'storm', radiusMi: 0.3 },
  'HAIL': { base: 14, kind: 'storm', radiusMi: 0.5, minMag: 1.0 },
  'SNOW/ICE DMG': { base: 22, kind: 'freeze', radiusMi: 0.4 },
  'FREEZING RAIN': { base: 14, kind: 'freeze', radiusMi: 0.5, minMag: 0.25 },
  'WILDFIRE': { base: 20, kind: 'fire', radiusMi: 0.3 },
};

// Burst-pipe risk in the Atlanta climate: homes are not built for sustained cold.
export const FREEZE = {
  hardFreezeF: 20, // NWS FFC hard-freeze criterion
  freezeF: 28,
  // Hours at/below 25F that empirically drive pipe bursts in un-insulated southern crawl spaces.
  burstHoursBelow25: 6,
};

// NWPS gauge flood categories -> severity points.
export const GAUGE_CATEGORY_POINTS = { action: 12, minor: 26, moderate: 34, major: 40 };

export const SCORE_TIERS = [
  { min: 70, tier: 'Hot', color: '#e5484d' },
  { min: 50, tier: 'Warm', color: '#f5a524' },
  { min: 0, tier: 'Nurture', color: '#3e8ed0' },
];

export const IS_BROWSER = typeof window !== 'undefined' && typeof document !== 'undefined';

export const REFRESH_MINUTES = Number(process.env.REFRESH_MINUTES || 15);
// The dashboard shows a fixed snapshot of this many days (no live refresh). Rebuild with: npm run snapshot
export const WINDOW_DAYS = Number(process.env.WINDOW_DAYS || 30);
export const LOOKBACK_DAYS = Number(process.env.LOOKBACK_DAYS || 120);
export const MAX_PARCELS_PER_TRIGGER = Number(process.env.MAX_PARCELS_PER_TRIGGER || 30);
