export interface WifiSpot {
  id: string;
  name: string;
  nameEn?: string;
  address: string;
  ssid: string;
  url?: string;
  lng: number;
  lat: number;
}

interface SparqlBindingValue {
  type: string;
  value: string;
}

export interface SparqlJsonResponse {
  results?: {
    bindings?: Array<Record<string, SparqlBindingValue | undefined>>;
  };
}

function sanitizeUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return undefined;
}

function predicateKey(uri: string): string {
  const hashIdx = uri.lastIndexOf('#');
  const raw = hashIdx >= 0 ? uri.slice(hashIdx + 1) : uri;
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

function parseCoordinate(raw: string | undefined): number {
  if (!raw) return NaN;
  return Number(raw.replace(/,/g, '').trim());
}

/**
 * Parse SPARQL JSON bindings (`SELECT ?s ?p ?o WHERE { ?s ?p ?o }`)
 * from the Toyama Prefecture Free Wi-Fi endpoint into normalized WifiSpot records.
 * Repairs known official CSV coordinate typos (stray commas and missing leading `1` on longitude).
 */
export function parseWifiSparqlTriples(json: SparqlJsonResponse): WifiSpot[] {
  const bindings = json.results?.bindings ?? [];
  const grouped = new Map<string, Record<string, string>>();

  for (const row of bindings) {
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

  const byId = new Map<string, WifiSpot>();
  for (const [subject, rec] of grouped.entries()) {
    const name = (rec['名称'] || '').trim();
    const lat = parseCoordinate(rec['緯度']);
    let lng = parseCoordinate(rec['経度']);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    // Repair missing leading '1' on Toyama longitudes (e.g. 37.21397 -> 137.21397)
    if (lng >= 36.5 && lng <= 37.9) {
      lng += 100;
    }

    // Sanity bounds around Toyama Prefecture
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

  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
}
