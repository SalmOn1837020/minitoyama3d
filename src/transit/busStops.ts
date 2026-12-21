import { buildShapeIndex, pointAlongShape, type ToyamaDataset } from './engine.ts';

export interface BusStop {
  name: string;
  lng: number;
  lat: number;
  kind: 'bus';
  lines: string[];
}

/**
 * Derive deduplicated bus stops directly from the loaded GTFS trips and shapes
 * so bus stops stay in sync with weekly updates without bloating toyama.json.
 */
export function deriveBusStops(
  dataset: ToyamaDataset,
  shapeIndex: Map<string, number[]> = buildShapeIndex(dataset.shapes),
): BusStop[] {
  const busLineCodes = new Set(
    dataset.lines.filter((l) => l.vehicleType === 'bus').map((l) => l.code),
  );
  if (busLineCodes.size === 0) return [];

  const buckets = new Map<
    string,
    { sumLng: number; sumLat: number; count: number; lines: Set<string> }
  >();
  // Cache projected stop coordinate per (shapeId, roundedAlong) so shared shapes are cheap
  const posCache = new Map<string, [number, number]>();

  for (const trip of dataset.trips) {
    if (!busLineCodes.has(trip.line)) continue;
    const shape = dataset.shapes[trip.shapeId];
    const cum = shapeIndex.get(trip.shapeId);
    if (!shape || !cum || shape.coords.length === 0) continue;

    for (const [, , along, nameIdx] of trip.stops) {
      const name = dataset.stopNames[nameIdx];
      if (!name) continue;
      const cacheKey = `${trip.shapeId}:${Math.round(along)}`;
      let pt = posCache.get(cacheKey);
      if (!pt) {
        const res = pointAlongShape(shape.coords, cum, along);
        pt = [res.lng, res.lat];
        posCache.set(cacheKey, pt);
      }
      let bucket = buckets.get(name);
      if (!bucket) {
        bucket = { sumLng: 0, sumLat: 0, count: 0, lines: new Set() };
        buckets.set(name, bucket);
      }
      bucket.sumLng += pt[0];
      bucket.sumLat += pt[1];
      bucket.count += 1;
      bucket.lines.add(trip.line);
    }
  }

  const out: BusStop[] = [];
  for (const [name, b] of buckets.entries()) {
    out.push({
      name,
      lng: Number((b.sumLng / b.count).toFixed(5)),
      lat: Number((b.sumLat / b.count).toFixed(5)),
      kind: 'bus',
      lines: [...b.lines],
    });
  }
  return out;
}
