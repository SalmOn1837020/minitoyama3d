const METERS_PER_LAT = 110970;
const METERS_PER_LNG = 111320 * Math.cos(36.7 * Math.PI / 180);

export function optionalMeasure(value) {
  if (!value?.trim()) return undefined;
  const measure = Number(value);
  return Number.isFinite(measure) && measure >= 0 ? measure : undefined;
}

export function polylineLength(coords) {
  let length = 0;
  for (let i = 1; i < coords.length; i++) {
    length += Math.hypot(
      (coords[i][0] - coords[i - 1][0]) * METERS_PER_LNG,
      (coords[i][1] - coords[i - 1][1]) * METERS_PER_LAT,
    );
  }
  return Math.round(length);
}

function createSegments(coords) {
  let start = 0;
  return coords.slice(1).flatMap(([lng, lat], i) => {
    const [fromLng, fromLat] = coords[i];
    const dx = (lng - fromLng) * METERS_PER_LNG;
    const dy = (lat - fromLat) * METERS_PER_LAT;
    const length = Math.hypot(dx, dy);
    if (!length) return [];
    const segment = { fromLng, fromLat, dx, dy, length, start };
    start += length;
    return [segment];
  });
}

function candidatesFor(segments, { lng, lat }, measured, min = 0, max = Infinity) {
  if (measured !== undefined) return [{ along: measured, cost: 0 }];
  return segments.map(({ fromLng, fromLat, dx, dy, length, start }) => {
    const x = (lng - fromLng) * METERS_PER_LNG;
    const y = (lat - fromLat) * METERS_PER_LAT;
    const lower = Math.max(0, (min - start) / length);
    const upper = Math.min(1, (max - start) / length);
    if (lower > upper) return { along: start, cost: Infinity };
    const t = Math.max(lower, Math.min(upper, (x * dx + y * dy) / (length * length)));
    return { along: start + t * length, cost: (x - t * dx) ** 2 + (y - t * dy) ** 2 };
  });
}

// 各区間への射影を距離順に比較し、停留所列全体の二乗誤差が最小となる単調経路を選ぶ。
// 始点と終点は固定しないため、同じ shape を区間便と全線便で共有できる。
function projectSequence(segments, stops, measures = []) {
  if (!stops.length) return [];
  const bounds = [];
  let max = Infinity;
  for (let i = stops.length - 1; i >= 0; i--) {
    max = measures[i] ?? max;
    bounds[i] = { max };
  }
  let min = 0;
  for (let i = 0; i < stops.length; i++) {
    min = measures[i] ?? min;
    bounds[i].min = min;
  }
  const candidates = (i, parts = segments) =>
    candidatesFor(parts, stops[i], measures[i], bounds[i].min, bounds[i].max);
  let previous = candidates(0);
  const parents = [];
  for (let i = 1; i < stops.length; i++) {
    const current = candidates(i);
    let next = 0;
    let best = -1;
    const parent = new Int32Array(current.length);
    for (const [j, candidate] of current.entries()) {
      while (next < previous.length && previous[next].along <= candidate.along + 1e-7) {
        if (best < 0 || previous[next].cost < previous[best].cost) best = next;
        next++;
      }
      parent[j] = best;
      candidate.cost += best < 0 ? Infinity : previous[best].cost;
    }
    parents.push(parent);
    previous = current;
  }
  let best = 0;
  for (let i = 1; i < previous.length; i++) if (previous[i].cost < previous[best].cost) best = i;
  if (!Number.isFinite(previous[best].cost)) throw new Error('停留所を経路上の距離順に配置できません');
  const distances = Array(stops.length);
  for (let i = stops.length - 1; i >= 0; i--) {
    distances[i] = measures[i] ?? candidates(i, [segments[best]])[0].along;
    if (i) best = parents[i - 1][best];
  }
  return distances;
}

function createMeasureLookup(coords, segments, rawPoints) {
  const indices = rawPoints.flatMap((point, i) => point.measure === undefined ? [] : [i]);
  const values = indices.map((i) => rawPoints[i].measure);
  if (values.length < 2 || values[0] === values.at(-1)) return;
  if (values.some((value, i) => i > 0 && value < values[i - 1])) return;
  // 同じ座標列では累積実距離を直接対応づける。実軌道に置換した場合は、距離値が
  // 欠けた中間点も含めて経路をたどり、環状線の始終点を区別する。
  const sameVertices = rawPoints.length === segments.length + 1 && rawPoints.every(({ lng, lat }, i) =>
    Math.abs(coords[i][0] - lng) <= 0.00000051 && Math.abs(coords[i][1] - lat) <= 0.00000051);
  const end = segments.at(-1);
  const along = sameVertices
    ? [...segments.map((segment) => segment.start), end.start + end.length]
    : projectSequence(segments, rawPoints);
  return (measure) => {
    if (measure === undefined || measure < values[0] || measure > values.at(-1)) return;
    const hi = values.findIndex((value) => value >= measure);
    if (values[hi] === measure) return along[indices[hi]];
    const lo = hi - 1;
    const t = (measure - values[lo]) / (values[hi] - values[lo]);
    return along[indices[lo]] + t * (along[indices[hi]] - along[indices[lo]]);
  };
}

export function createStopProjector(coords, rawPoints = []) {
  const segments = createSegments(coords);
  if (!segments.length) throw new Error('経路を構成する座標が不足しています');
  const lookup = createMeasureLookup(coords, segments, rawPoints);
  return (stops) => {
    const measures = lookup ? stops.map((stop) => lookup(stop.measure)) : [];
    return projectSequence(segments, stops, measures).map(Math.round);
  };
}
