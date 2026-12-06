export type Coordinate = [number, number];
type Vector = [number, number];

const ORIGIN: Coordinate = [137.2, 36.7];
const NORTH_METRES = 111319.49;
const EAST_METRES = NORTH_METRES * Math.cos(ORIGIN[1] * Math.PI / 180);
const SAMPLE_METRES = 30;
const CORRIDOR_METRES = 45;
const CELL_METRES = 64;
const PARALLEL_COSINE = Math.cos(18 * Math.PI / 180);
const ZERO: Vector = [0, 0];

interface AdjacentRoute {
  reference: number;
  normal: Vector;
  separation: number;
}
interface Lane extends AdjacentRoute {
  rank: number;
}
interface Vertex {
  adjacent?: AdjacentRoute[];
  coordinate: Coordinate;
  original: boolean;
  point: Vector;
  along: number;
  lane?: Lane;
  shift: Vector;
}
interface Segment {
  line: string;
  order: number;
  start: Vertex;
  end: Vertex;
  tangent: Vector;
  length: number;
  direction: number;
}
interface Match {
  segment: Segment;
  fraction: number;
  distance: number;
  delta: Vector;
}

function metres([lng, lat]: Coordinate): Vector {
  return [(lng - ORIGIN[0]) * EAST_METRES, (lat - ORIGIN[1]) * NORTH_METRES];
}

function shifted([lng, lat]: Coordinate, [east, north]: Vector): Coordinate {
  return [lng + east / EAST_METRES, lat + north / NORTH_METRES];
}

function project(segment: Segment, point: Vector): Match {
  const dx = point[0] - segment.start.point[0];
  const dy = point[1] - segment.start.point[1];
  const [tx, ty] = segment.tangent;
  const length = Math.max(0, Math.min(segment.length, dx * tx + dy * ty));
  const delta: Vector = [dx - tx * length, dy - ty * length];
  return { segment, fraction: length / segment.length, distance: Math.hypot(...delta), delta };
}

function sample(coords: Coordinate[]): Vertex[] {
  if (!coords.length) return [];
  const vertices: Vertex[] = [{ coordinate: coords[0], original: true, point: metres(coords[0]), along: 0, shift: ZERO }];
  for (const end of coords.slice(1)) {
    const start = vertices[vertices.length - 1];
    const dx = (end[0] - start.coordinate[0]) * EAST_METRES;
    const dy = (end[1] - start.coordinate[1]) * NORTH_METRES;
    const length = Math.hypot(dx, dy);
    if (!length) continue;
    const steps = Math.ceil(length / SAMPLE_METRES);
    for (let i = 1; i <= steps; i++) {
      const fraction = i / steps;
      const coordinate = i === steps ? end : shifted(start.coordinate, [dx * fraction, dy * fraction]);
      vertices.push({ coordinate, original: i === steps, point: metres(coordinate), along: start.along + length * fraction, shift: ZERO });
    }
  }
  return vertices;
}

// 短い接近は交差とみなし、独立した並走区間として分離しない。
function removeShortLanes(vertices: Vertex[]): void {
  let first = 0;
  while (first < vertices.length) {
    const lane = vertices[first].lane;
    let last = first + 1;
    while (last < vertices.length && vertices[last].lane?.reference === lane?.reference
        && vertices[last].lane?.rank === lane?.rank) last++;
    if (lane && vertices[last - 1].along - vertices[first].along < 90) {
      for (let i = first; i < last; i++) vertices[i].lane = undefined;
    }
    first = last;
  }
}

// 分岐の両側を距離ベースの窓で補間する。頂点の密度が違う区間でも急に折れない。
function updateShifts(vertices: Vertex[], spacing: number, fade: number): void {
  if (!fade || !vertices.some((vertex) => vertex.lane)) {
    for (const vertex of vertices) vertex.shift = ZERO;
    return;
  }
  const shifts: Vector[] = vertices.map(({ lane }) => {
    if (!lane || !spacing) return ZERO;
    const amount = Math.max(0, lane.rank * spacing - lane.separation) * fade;
    return [lane.normal[0] * amount, lane.normal[1] * amount];
  });
  // 距離で重み付けした移動平均を2回通すと三角窓になり、長い並走区間でも計算量は頂点数に比例する。
  const halfWindow = Math.max(32.5, spacing);
  const blurred = averageWithin(vertices, averageWithin(vertices, shifts, halfWindow), halfWindow);
  for (let i = 0; i < vertices.length; i++) vertices[i].shift = blurred[i];
}

function averageWithin(vertices: Vertex[], values: Vector[], radius: number): Vector[] {
  const result: Vector[] = [];
  let left = 0, right = 0, east = 0, north = 0, total = 0;
  function include(index: number, sign: number): void {
    const prev = vertices[Math.max(0, index - 1)], next = vertices[Math.min(vertices.length - 1, index + 1)];
    const weight = (next.along - prev.along) * 0.5 * sign;
    east += values[index][0] * weight;
    north += values[index][1] * weight;
    total += weight;
  }
  for (const vertex of vertices) {
    while (right < vertices.length && vertices[right].along <= vertex.along + radius) include(right++, 1);
    while (vertices[left].along < vertex.along - radius) include(left++, -1);
    result.push(total && (Math.abs(east) > 1e-5 || Math.abs(north) > 1e-5) ? [east / total, north / total] : ZERO);
  }
  return result;
}

function pointKey(point: Vector): string {
  return Math.round(point[0] * 100) + ',' + Math.round(point[1] * 100);
}

/** 実軌道を基準にし、近接する別路線だけを縮尺に応じて分離する。 */
export class RailDiagram {
  private readonly paths = new Map<string, Vertex[][]>();
  private readonly cells = new Map<string, Segment[]>();
  private visible = new Set<string>();
  private zoom = NaN;

  constructor(tracks: Record<string, Coordinate[][]>) {
    for (const [order, [line, lines]] of Object.entries(tracks).entries()) {
      const paths = lines.map(sample);
      this.paths.set(line, paths);
      const indexed = new Map<string, Segment>();
      for (const [part, path] of paths.entries()) {
        if (path.length < 2) continue;
        const first = path[0].point;
        const last = path[path.length - 1].point;
        let direction = Math.sign(Math.abs(last[0] - first[0]) > Math.abs(last[1] - first[1])
          ? last[0] - first[0] : last[1] - first[1]) || 1;
        for (let i = 1; i < path.length; i++) {
          const start = path[i - 1], end = path[i];
          const length = end.along - start.along;
          const tangent: Vector = [(end.point[0] - start.point[0]) / length, (end.point[1] - start.point[1]) / length];
          const middle: Vector = [(start.point[0] + end.point[0]) / 2, (start.point[1] + end.point[1]) / 2];
          // 折返し・往復形状の同じ線路では、先に登録した区間と同じ向きを基準にする。
          const a = pointKey(start.point), b = pointKey(end.point);
          const id = a < b ? a + '/' + b : b + '/' + a;
          const duplicate = indexed.get(id);
          if (duplicate) {
            direction = duplicate.direction * Math.sign(tangent[0] * duplicate.tangent[0] + tangent[1] * duplicate.tangent[1]);
            continue;
          }
          if (part > 0) {
            let nearest = 15;
            for (const previous of this.nearby(middle)) {
              if (previous.line !== line) continue;
              const dot = tangent[0] * previous.tangent[0] + tangent[1] * previous.tangent[1];
              if (Math.abs(dot) < PARALLEL_COSINE) continue;
              const distance = project(previous, middle).distance;
              if (distance + 0.01 >= nearest) continue;
              nearest = distance;
              direction = previous.direction * Math.sign(dot);
              if (distance < 0.01) break;
            }
          }
          const segment = { line, order, start, end, length, tangent, direction };
          indexed.set(id, segment);
          // 1 区間は 30 m 以内なので、中心のセルと隣接 8 セルで候補を取得できる。
          const key = this.key(...middle);
          const cell = this.cells.get(key);
          if (cell) cell.push(segment);
          else this.cells.set(key, [segment]);
        }
      }
    }

    for (const [order, paths] of [...this.paths.values()].entries()) {
      for (const path of paths) {
        for (let i = 0; path.length > 1 && i < path.length; i++) {
          const vertex = path[i];
          const prev = path[Math.max(0, i - 1)].point;
          const next = path[Math.min(i + 1, path.length - 1)].point;
          const dx = next[0] - prev[0], dy = next[1] - prev[1];
          const length = Math.hypot(dx, dy);
          const matches = new Map<number, Match>();
          for (const segment of this.nearby(vertex.point)) {
            if (segment.order >= order || Math.abs(dx * segment.tangent[0] + dy * segment.tangent[1]) < length * PARALLEL_COSINE) continue;
            const match = project(segment, vertex.point);
            if (match.distance <= CORRIDOR_METRES && match.distance < (matches.get(segment.order)?.distance ?? Infinity)) {
              matches.set(segment.order, match);
            }
          }
          if (!matches.size) continue;
          vertex.adjacent = [...matches].sort(([a], [b]) => a - b).map(([reference, { segment, delta }]) => {
            const normal: Vector = [-segment.tangent[1] * segment.direction, segment.tangent[0] * segment.direction];
            return { reference, normal, separation: delta[0] * normal[0] + delta[1] * normal[1] };
          });
        }
      }
    }
    this.setVisibleLines(new Set(this.paths.keys()));
  }

  setVisibleLines(lines: ReadonlySet<string>): boolean {
    // 検出済みの並走候補から可視なものだけを選び直す。バスの切替では再計算しない。
    const next = new Set([...this.paths.keys()].filter((line) => lines.has(line)));
    if (next.size === this.visible.size && [...next].every((line) => this.visible.has(line))) return false;
    this.visible = next;
    const enabled = [...this.paths.keys()].map((line) => next.has(line));
    for (const [line, paths] of this.paths) {
      const sides = new Map<number, Lane[]>();
      for (const path of paths) {
        for (const vertex of path) {
          vertex.lane = undefined;
          if (!next.has(line) || !vertex.adjacent) continue;
          const active = vertex.adjacent.filter(({ reference }) => enabled[reference]);
          if (active.length) vertex.lane = { ...active[0], rank: active.length };
        }
        removeShortLanes(path);
        for (const { lane } of path) {
          if (!lane) continue;
          const side = sides.get(lane.reference);
          if (side) side.push(lane);
          else sides.set(lane.reference, [lane]);
        }
      }
      // 同一路線の行先違い・逆順形状でも、同じ基準路線に対して同じ側を使う。
      for (const lanes of sides.values()) {
        if (lanes.reduce((sum, lane) => sum + lane.separation, 0) >= -lanes.length) continue;
        for (const lane of lanes) {
          lane.normal = [-lane.normal[0], -lane.normal[1]];
          lane.separation *= -1;
        }
      }
    }
    if (Number.isFinite(this.zoom)) this.updateGeometry();
    return true;
  }

  private key(x: number, y: number): string {
    return Math.floor(x / CELL_METRES) + ',' + Math.floor(y / CELL_METRES);
  }

  private *nearby(point: Vector): Generator<Segment> {
    for (let x = -1; x <= 1; x++) {
      for (let y = -1; y <= 1; y++) {
        const cell = this.cells.get(this.key(point[0] + x * CELL_METRES, point[1] + y * CELL_METRES));
        if (cell) yield* cell;
      }
    }
  }

  setZoom(zoom: number): boolean {
    // GeoJSON を描画フレームごとに再タイル化せず、1/4 ズーム単位で線と車両を一緒に切り替える。
    const level = Math.max(9, Math.min(17, Math.round(zoom * 4) / 4));
    if (level === this.zoom) return false;
    this.zoom = level;
    this.updateGeometry();
    return true;
  }

  private updateGeometry(): void {
    const spacing = 8 * EAST_METRES * 360 / (512 * 2 ** this.zoom);
    const fade = Math.min(1, 17 - this.zoom);
    for (const paths of this.paths.values()) {
      for (const path of paths) updateShifts(path, spacing, fade);
    }
  }

  coordinates(line: string, part: number): Coordinate[] {
    return (this.paths.get(line)?.[part] ?? []).filter((v) => v.original || v.shift[0] || v.shift[1])
      .map(({ coordinate, shift }) => shifted(coordinate, shift));
  }

  private closest(line: string, coordinate: Coordinate, bearing?: number): Match | undefined {
    const point = metres(coordinate);
    let best: Match | undefined;
    for (const segment of this.nearby(point)) {
      if (segment.line !== line) continue;
      const match = project(segment, point);
      if (match.distance > CORRIDOR_METRES || (best && match.distance >= best.distance)) continue;
      if (bearing !== undefined) {
        const angle = bearing * Math.PI / 180;
        if (Math.abs(Math.sin(angle) * segment.tangent[0] + Math.cos(angle) * segment.tangent[1]) < 0.4) continue;
      }
      best = match;
    }
    return best;
  }

  private displacement(best: Match): { shift: Vector; turn: number } {
    const { start, end, tangent, length } = best.segment;
    const dx = end.shift[0] - start.shift[0], dy = end.shift[1] - start.shift[1];
    const turn = Math.atan2(tangent[0] * length + dx, tangent[1] * length + dy) - Math.atan2(...tangent);
    return { shift: [start.shift[0] + best.fraction * dx, start.shift[1] + best.fraction * dy], turn: turn * 180 / Math.PI };
  }

  vehicle(line: string, coordinate: Coordinate, bearing: number, liveTarget?: Coordinate): { lng: number; lat: number; bearing: number } {
    if (!this.visible.has(line) || (this.zoom >= 17 && !liveTarget)) return { lng: coordinate[0], lat: coordinate[1], bearing };
    let best = this.closest(line, coordinate, bearing);
    let position = coordinate;
    if (liveTarget) {
      // GPS 更新間を補間する点が急カーブの内側を横切る場合も、車体は軌道上に置く。
      if (!best) {
        position = liveTarget;
        best = this.closest(line, liveTarget, bearing);
      }
      if (best) position = shifted(position, [-best.delta[0], -best.delta[1]]);
    }
    if (!best) return { lng: position[0], lat: position[1], bearing };
    const { shift, turn } = this.displacement(best);
    const [lng, lat] = shifted(position, shift);
    return { lng, lat, bearing: (bearing + turn + 360) % 360 };
  }

  station(lines: Iterable<string>, coordinate: Coordinate): Coordinate {
    if (this.zoom >= 17) return coordinate;
    let east = 0, north = 0, count = 0;
    for (const line of lines) {
      if (!this.visible.has(line)) continue;
      const best = this.closest(line, coordinate);
      if (!best) continue;
      const { shift } = this.displacement(best);
      east += shift[0]; north += shift[1]; count++;
    }
    return count ? shifted(coordinate, [east / count, north / count]) : coordinate;
  }
}
