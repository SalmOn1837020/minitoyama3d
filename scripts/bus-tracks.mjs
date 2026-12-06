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
