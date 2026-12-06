import { readFileSync } from 'node:fs';

const LNG_METERS = 111_320 * Math.cos(36.7 * Math.PI / 180);
const LAT_METERS = 110_970;
const MAX_ANCHOR_OFFSET_M = 80;
const OFFSET_WEIGHT = 4;

function distance(a, b) {
  return Math.hypot((a[0] - b[0]) * LNG_METERS, (a[1] - b[1]) * LAT_METERS);
}

// GTFS の停留場はホーム上にあるため、平行な上下線も候補に残して経路全体で選ぶ。
function projectAnchor(point, edges, parallelTrackMargin) {
  const projections = edges.map((edge) => {
    const { from, to, length } = edge;
    const dx = (to[0] - from[0]) * LNG_METERS;
    const dy = (to[1] - from[1]) * LAT_METERS;
    const t = Math.min(1, Math.max(0, ((point[0] - from[0]) * LNG_METERS * dx
      + (point[1] - from[1]) * LAT_METERS * dy) / (length * length)));
    const coord = [from[0] + t * (to[0] - from[0]), from[1] + t * (to[1] - from[1])];
    return { edge, t, offset: distance(coord, point), coord };
  });
  const nearest = projections.reduce((min, p) => Math.min(min, p.offset), Infinity);
  if (nearest > MAX_ANCHOR_OFFSET_M) {
    throw new Error(`Route point ${point} is ${nearest.toFixed(1)} m from the track network`);
  }
  return projections.filter((p) => p.offset <= nearest + parallelTrackMargin);
}

function trackEdges(ways) {
  return ways.flatMap(({ nodes, oneway }) => nodes.slice(1).flatMap(([id, x, y], index) => {
    const [previous, lng, lat] = nodes[index];
    const from = [lng, lat];
    const to = [x, y];
    const length = distance(from, to);
    return length ? [{ start: previous, end: id, from, to, length, oneway }] : [];
  }));
}

function splitAtStops(edges, anchors, parallelTrackMargin) {
  const projected = anchors.map((point) => projectAnchor(point, edges, parallelTrackMargin));
  const cuts = new Map();
  for (const candidates of projected) {
    for (const candidate of candidates) {
      if (!cuts.has(candidate.edge)) cuts.set(candidate.edge, []);
      cuts.get(candidate.edge).push(candidate);
    }
  }
  const graph = new Map();
  const coords = new Map();
  let nextVirtualId = -1;
  function add(from, to, length) {
    if (!graph.has(from)) graph.set(from, []);
    graph.get(from).push({ to, length });
  }
  for (const edge of edges) {
    const { start, end, from, to, length, oneway } = edge;
    coords.set(start, from);
    coords.set(end, to);
    let previous = start;
    let lastT = 0;
    for (const cut of (cuts.get(edge) || []).sort((a, b) => a.t - b.t)) {
      const { t } = cut;
      cut.id = t === lastT ? previous : t === 1 ? end : nextVirtualId--;
      if (cut.id !== previous) {
        coords.set(cut.id, cut.coord);
        if (oneway !== -1) add(previous, cut.id, (t - lastT) * length);
        if (oneway !== 1) add(cut.id, previous, (t - lastT) * length);
        previous = cut.id;
        lastT = t;
      }
    }
    if (previous !== end) {
      if (oneway !== -1) add(previous, end, (1 - lastT) * length);
      if (oneway !== 1) add(end, previous, (1 - lastT) * length);
    }
  }
  return { graph, coords, projected };
}

// 複線・分岐・折り返しがあるため、各停留場で最寄りの線へ飛ばずに、つながった経路を選ぶ。
function continueToAnchor(graph, states, candidates) {
  const targets = new Set(candidates.map((p) => p.id));
  const best = new Map(states.map((state) => [state.id, state]));
  const queue = [...states];
  while (queue.length && targets.size) {
    queue.sort((a, b) => b.cost - a.cost);
    const current = queue.pop();
    if (best.get(current.id) !== current) continue;
    targets.delete(current.id);
    for (const { to, length } of graph.get(current.id) || []) {
      const cost = current.cost + length;
      if (cost >= (best.get(to)?.cost ?? Infinity)) continue;
      const state = { id: to, cost, previous: current };
      best.set(to, state);
      queue.push(state);
    }
  }
  return candidates.filter((p) => best.has(p.id)).map(({ id, offset }) => {
    const path = best.get(id);
    return { ...path, cost: path.cost + OFFSET_WEIGHT * offset };
  });
}

export function createTrackMatcher(networksByKey, { parallelTrackMargin = 12 } = {}) {
  const networks = new Map(Object.entries(networksByKey).map(([key, ways]) => [key, trackEdges(ways)]));
  return (line, anchors) => {
    const edges = networks.get(line);
    if (!edges?.length || anchors.length < 2) throw new Error(`Incomplete track network or route for ${line}`);
    const { graph, coords, projected } = splitAtStops(edges, anchors, parallelTrackMargin);
    let states = projected[0].map(({ id, offset }) => ({ id, cost: OFFSET_WEIGHT * offset, previous: null }));
    for (let i = 1; i < projected.length; i++) {
      states = continueToAnchor(graph, states, projected[i]);
      if (!states.length) throw new Error(`No connected ${line} track to route point ${i}: ${anchors[i]}`);
    }
    let path = states.reduce((best, state) => best.cost < state.cost ? best : state);
    const result = [];
    while (path) {
      result.push(coords.get(path.id));
      path = path.previous;
    }
    return result.reverse();
  };
}

export function createTramTrackMatcher() {
  const snapshot = JSON.parse(readFileSync(new URL('../data/rail/tram-tracks.json', import.meta.url), 'utf8'));
  return createTrackMatcher(snapshot.networks);
}
