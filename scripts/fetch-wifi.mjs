import fs from 'node:fs';
import path from 'node:path';

const ENDPOINT =
  'https://uedayou.net/ldapinavi/api/toyamapref-8458ebfc-03b8-477d-8356-89c516764858/01466646/sparql';
const OUT_FILE = path.resolve('public/data/wifi.json');
const QUERY = 'SELECT ?s ?p ?o WHERE { ?s ?p ?o }';

function sanitizeUrl(raw) {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : undefined;
}

function predicateKey(uri) {
  const hashIdx = uri.lastIndexOf('#');
  const raw = hashIdx >= 0 ? uri.slice(hashIdx + 1) : uri;
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

function parseCoordinate(raw) {
  if (!raw) return NaN;
  return Number(raw.replace(/,/g, '').trim());
}

const res = await fetch(`${ENDPOINT}?query=${encodeURIComponent(QUERY)}`, {
  headers: { Accept: 'application/sparql-results+json' },
  signal: AbortSignal.timeout(20_000),
});
if (!res.ok) throw new Error(`HTTP ${res.status} fetching Toyama Free Wi-Fi SPARQL`);
const json = await res.json();

const grouped = new Map();
for (const row of json.results?.bindings ?? []) {
  const s = row.s?.value?.trim();
  const p = row.p?.value?.trim();
  const o = row.o?.value?.trim();
  if (!s || !p || o === undefined) continue;
  let rec = grouped.get(s);
  if (!rec) {
    rec = {};
    grouped.set(s, rec);
  }
  rec[predicateKey(p)] = o;
}

const byId = new Map();
for (const [subject, rec] of grouped.entries()) {
  const name = (rec['名称'] || '').trim();
  const lat = parseCoordinate(rec['緯度']);
  let lng = parseCoordinate(rec['経度']);
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

  // Repair missing leading '1' on Toyama longitudes (e.g. 37.21397 -> 137.21397)
  if (lng >= 36.5 && lng <= 37.9) {
    lng += 100;
  }

  if (lat < 36.1 || lat > 37.1 || lng < 136.5 || lng > 137.9) continue;

  const id = (rec['ＮＯ'] || rec['NO'] || subject).trim();
  if (byId.has(id)) continue;

  const nameEn = (rec['名称_英語'] || '').trim() || undefined;
  const url = sanitizeUrl(rec['ＵＲＬ'] || rec['URL']);
  const ssid = (rec['ＳＳＩＤ'] || rec['SSID'] || 'TOYAMA Free Wi-Fi').trim();

  byId.set(id, {
    id,
    name,
    ...(nameEn ? { nameEn } : {}),
    address: (rec['住所'] || '').trim(),
    ssid,
    ...(url ? { url } : {}),
    lng: Number(lng.toFixed(5)),
    lat: Number(lat.toFixed(5)),
  });
}

const spots = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
if (spots.length === 0) {
  throw new Error('No Toyama Free Wi-Fi spots parsed from SPARQL response');
}

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(
  OUT_FILE,
  JSON.stringify({ meta: { builtAt: new Date().toISOString(), source: ENDPOINT }, spots }, null, 2),
);
console.log(`Saved ${spots.length} Toyama Free Wi-Fi spots to ${OUT_FILE}`);
