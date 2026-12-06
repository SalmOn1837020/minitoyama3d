import { readFileSync } from 'node:fs';

const roadData = JSON.parse(readFileSync(new URL('../data/bus/road-segments.json', import.meta.url), 'utf8'));

function pointKey([lng, lat]) {
  return `${lng.toFixed(6)},${lat.toFixed(6)}`;
}

const viaBySegment = new Map(roadData.sections.map(({ endpoints: [from, to], via }) => [
  `${pointKey(from)};${pointKey(to)}`,
  via.map(([, lng, lat]) => [lng, lat]),
]));

export function completeBusShape(coords) {
  if (coords.length < 2) return coords;
  const completed = [coords[0]];
  let previous = pointKey(coords[0]);
  for (const point of coords.slice(1)) {
    const current = pointKey(point);
    // 照合済みの連続する2点だけを進行方向どおりに補う。公式データに中間点が増えたら自動でそちらを使う。
    const via = viaBySegment.get(`${previous};${current}`);
    if (via) completed.push(...via);
    completed.push(point);
    previous = current;
  }
  return completed;
}

const { approaches } = JSON.parse(readFileSync(new URL('../data/bus/boarding-approaches.json', import.meta.url), 'utf8'));

const entriesByStart = new Map();
for (const approach of approaches) {
  for (const entry of approach.entries) {
    const original = [...entry.points, approach.originalStop].map(pointKey);
    entriesByStart.set(original[0], { approach, entry, original });
  }
}

export function matchBusBoardings(coords) {
  const keys = coords.map(pointKey);
  const path = [];
  const movedVertices = new Map();
  const arrivals = [];
  const matches = (start, sequence) => sequence.every((value, j) => value === keys[start + j]);

  for (let i = 0; i < coords.length; i++) {
    path.push(coords[i]);
    const candidate = entriesByStart.get(keys[i]);
    if (!candidate || !matches(i, candidate.original)) continue;
    const { approach, entry, original } = candidate;
    const stopIndex = i + original.length - 1;
    const atEnd = stopIndex === coords.length - 1;
    const exit = approach.through;
    // 新しい経由点や別の出庫経路が配信された場合は、その便の公式形状を優先する。
    if (atEnd ? !approach.terminal : !matches(stopIndex + 1, exit.original.map(pointKey))) continue;
    path.push(...approach.arrival, approach.position);
    movedVertices.set(stopIndex, approach.position);
    arrivals.push({ entry, approach });
    i = stopIndex;
    if (!atEnd) {
      path.push(...exit.via);
      // 最後の一致点で元の経路に復帰する。
      i += exit.original.length - 1;
    }
  }
  if (!arrivals.length) return;
  return {
    path,
    relocateMeasurePoints: (points) => points.map((point, i) => {
      const position = movedVertices.get(i);
      return position ? { ...point, lng: position[0], lat: position[1] } : point;
    }),
    relocateStops: (stops) => stops.map((stop, i) => {
      // 循環便では同じ標柱を複数回通る。確認した停留所から到着するときだけ移動する。
      const match = arrivals.find(({ entry, approach }) =>
        stops[i - 1]?.stopId === entry.fromStopId && stop.stopId === approach.stopId &&
        pointKey([stop.lng, stop.lat]) === pointKey(approach.originalStop));
      if (!match) return stop;
      const [lng, lat] = match.approach.position;
      return { ...stop, lng, lat };
    }),
  };
}

// 往復・区間便が共有する線分を重ね描きせず、枝線や反対車線の異なる経路は残す。
export function collectBusTracks(shapes) {
  const tracks = [];
  const seen = new Set();
  for (const points of shapes) {
    let track;
    for (let i = 1; i < points.length; i++) {
      const start = points[i - 1];
      const end = points[i];
      const a = start.join(',');
      const b = end.join(',');
      if (a === b) continue;
      const edge = a < b ? `${a};${b}` : `${b};${a}`;
      if (seen.has(edge)) {
        track = undefined;
        continue;
      }
      seen.add(edge);
      if (!track) {
        track = [start];
        tracks.push(track);
      }
      track.push(end);
    }
  }
  return tracks;
}
