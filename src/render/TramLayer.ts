import mapboxgl from 'mapbox-gl';
import type { RailDiagram } from '../map/railDiagram';
import * as THREE from 'three';
import { getSunVector, type LightingPhase } from '../map/lighting.ts';
import type { ActiveVehicle, VehicleType } from '../transit/engine';

const ORIGIN_LNG = 137.2133;
const ORIGIN_LAT = 36.7016;

interface SmoothState {
  displayed: { lng: number; lat: number; bearing: number };
  lng: number;
  lat: number;
  bearing: number;
  liveryKey: string;
  vehicleType: VehicleType;
  mesh: THREE.Group;
  ring: THREE.Mesh;
  delayRing: THREE.Mesh;
}

// Authentic Toyama tram livery palettes (Centram 3 colors, Portram 7 rainbow colors, Manyosen Aitram red/blue)
const CENTRAM_COLORS = ['#f1f5f9', '#94a3b8', '#1e293b'];
const PORTRAM_COLORS = ['#dc2626', '#ea580c', '#eab308', '#65a30d', '#16a34a', '#2563eb', '#7c3aed'];
const MANYOSEN_COLORS = ['#dc2626', '#dc2626', '#0284c7'];

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function resolveLiveryColor(v: ActiveVehicle): string {
  const seed = hashStr(v.vehicleLabel || v.tripId);
  if (v.line === 'tram_3') return CENTRAM_COLORS[seed % CENTRAM_COLORS.length];
  if (v.line === 'tram_456') return PORTRAM_COLORS[seed % PORTRAM_COLORS.length];
  if (v.line === 'manyosen') return MANYOSEN_COLORS[seed % MANYOSEN_COLORS.length];
  return v.color;
}

function lerpAngleDeg(from: number, to: number, t: number): number {
  let diff = ((to - from + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return (from + diff * t + 360) % 360;
}

const SHARED = {
  roof: new THREE.MeshStandardMaterial({ color: 0xe9eef4, roughness: 0.52, metalness: 0.1 }),
  silver: new THREE.MeshStandardMaterial({ color: 0xdbe3ec, roughness: 0.36, metalness: 0.3 }),
  ivory: new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.28, metalness: 0.15 }),
  w7Blue: new THREE.MeshStandardMaterial({ color: 0x004b93, roughness: 0.35, metalness: 0.2 }),
  w7Copper: new THREE.MeshStandardMaterial({ color: 0xb87333, roughness: 0.35, metalness: 0.45 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x161b26, roughness: 0.18, metalness: 0.65 }),
  head: new THREE.MeshBasicMaterial({ color: 0xffefc2 }),
  tail: new THREE.MeshBasicMaterial({ color: 0xe11d48 }),
  navGreen: new THREE.MeshBasicMaterial({ color: 0x22c55e }),
  panto: new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6 }),
  ring: new THREE.MeshBasicMaterial({ color: 0x2563eb, side: THREE.DoubleSide }),
  delayRing: new THREE.MeshBasicMaterial({ color: 0xf59e0b, side: THREE.DoubleSide }),
  signalRing: new THREE.MeshBasicMaterial({ color: 0xef4444, side: THREE.DoubleSide }),
  stopPillarNext: new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.72 }),
  stopPillarLater: new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.58 }),
  stopCapNext: new THREE.MeshBasicMaterial({ color: 0x60a5fa }),
  stopCapLater: new THREE.MeshBasicMaterial({ color: 0xfbbf24 }),
};

const colorMatCache = new Map<string, THREE.MeshStandardMaterial>();
function getBodyMat(hex: string): THREE.MeshStandardMaterial {
  let mat = colorMatCache.get(hex);
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(hex), roughness: 0.4, metalness: 0.15 });
    colorMatCache.set(hex, mat);
  }
  return mat;
}

function addRings(group: THREE.Group, inner: number, outer: number): { ring: THREE.Mesh; delayRing: THREE.Mesh } {
  const geo = new THREE.RingGeometry(inner, outer, 24);
  const ring = new THREE.Mesh(geo, SHARED.ring);
  ring.position.set(0, 0, 0.35);
  ring.visible = false;
  const delayRing = new THREE.Mesh(geo, SHARED.delayRing);
  delayRing.position.set(0, 0, 0.3);
  delayRing.visible = false;
  group.add(ring, delayRing);
  return { ring, delayRing };
}

// Hokuriku Shinkansen W7/E7: streamlined ivory body, cobalt roof, copper stripe, tapered nose cones
function buildShinkansenMesh(): { group: THREE.Group; ring: THREE.Mesh; delayRing: THREE.Mesh } {
  const group = new THREE.Group();
  const w = 3.4;
  const bodyLen = 30;

  const lower = new THREE.Mesh(new THREE.BoxGeometry(w, bodyLen, 1.8), SHARED.ivory);
  lower.position.set(0, 0, 1.15);
  group.add(lower);

  const copper = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, bodyLen + 0.2, 0.32), SHARED.w7Copper);
  copper.position.set(0, 0, 1.95);
  group.add(copper);

  const glass = new THREE.Mesh(new THREE.BoxGeometry(w + 0.04, bodyLen - 0.6, 0.8), SHARED.glass);
  glass.position.set(0, 0, 2.45);
  group.add(glass);

  const roof = new THREE.Mesh(new THREE.BoxGeometry(w - 0.2, bodyLen, 0.72), SHARED.w7Blue);
  roof.position.set(0, 0, 3.15);
  group.add(roof);

  // Aerodynamic nose cones at front (+Y) and rear (-Y)
  const noseGeo = new THREE.ConeGeometry(w * 0.52, 6.2, 4);
  noseGeo.rotateY(Math.PI / 4);
  const frontNose = new THREE.Mesh(noseGeo, SHARED.ivory);
  frontNose.position.set(0, bodyLen / 2 + 3.0, 1.55);
  group.add(frontNose);

  const rearNose = new THREE.Mesh(noseGeo, SHARED.ivory);
  rearNose.rotation.z = Math.PI;
  rearNose.position.set(0, -(bodyLen / 2 + 3.0), 1.55);
  group.add(rearNose);

  const head = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.35, 0.4), SHARED.head);
  head.position.set(0, bodyLen / 2 + 4.4, 1.35);
  group.add(head);

  const tail = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.35, 0.4), SHARED.tail);
  tail.position.set(0, -(bodyLen / 2 + 4.4), 1.35);
  group.add(tail);

  return { group, ...addRings(group, 14, 17.5) };
}

// Regional 3-car train (Ainokaze 521 series, JR Takayama/Himi/Johana, Chitetsu Railway)
function buildRailMesh(colorHex: string): { group: THREE.Group; ring: THREE.Mesh; delayRing: THREE.Mesh } {
  const group = new THREE.Group();
  const stripeMat = getBodyMat(colorHex);
  const w = 2.95;
  const carLen = 9.4;

  for (const offsetY of [-10.0, 0, 10.0]) {
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, carLen, 1.5), SHARED.silver);
    body.position.set(0, offsetY, 1.0);
    group.add(body);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, carLen + 0.02, 0.55), stripeMat);
    stripe.position.set(0, offsetY, 1.25);
    group.add(stripe);

    const glass = new THREE.Mesh(new THREE.BoxGeometry(w + 0.04, carLen - 0.3, 1.05), SHARED.glass);
    glass.position.set(0, offsetY, 2.25);
    group.add(glass);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(w - 0.16, carLen - 0.1, 0.45), SHARED.roof);
    roof.position.set(0, offsetY, 3.0);
    group.add(roof);
  }

  const ac = new THREE.Mesh(new THREE.BoxGeometry(1.6, 5.2, 0.42), SHARED.panto);
  ac.position.set(0, 0, 3.4);
  group.add(ac);

  const head = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.28, 0.38), SHARED.head);
  head.position.set(0, 14.8, 1.15);
  group.add(head);

  const tail = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.28, 0.38), SHARED.tail);
  tail.position.set(0, -14.8, 1.15);
  group.add(tail);

  return { group, ...addRings(group, 11.5, 14.5) };
}

// Toyama low-floor 2-car articulated tram (Centram / Portram / Manyosen Aitram)
function buildTramMesh(colorHex: string): { group: THREE.Group; ring: THREE.Mesh; delayRing: THREE.Mesh } {
  const group = new THREE.Group();
  const bodyMat = getBodyMat(colorHex);
  const w = 2.6;
  const carLen = 8.4;

  for (const offsetY of [-4.6, 4.6]) {
    const lower = new THREE.Mesh(new THREE.BoxGeometry(w, carLen, 1.35), bodyMat);
    lower.position.set(0, offsetY, 0.95);
    group.add(lower);

    const glass = new THREE.Mesh(new THREE.BoxGeometry(w + 0.04, carLen - 0.2, 1.15), SHARED.glass);
    glass.position.set(0, offsetY, 2.2);
    group.add(glass);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(w - 0.15, carLen - 0.1, 0.38), SHARED.roof);
    roof.position.set(0, offsetY, 2.98);
    group.add(roof);
  }

  const joint = new THREE.Mesh(new THREE.BoxGeometry(w - 0.45, 1.1, 2.55), SHARED.glass);
  joint.position.set(0, 0, 1.6);
  group.add(joint);

  const ac = new THREE.Mesh(new THREE.BoxGeometry(1.5, 3.2, 0.42), SHARED.panto);
  ac.position.set(0, 3.2, 3.35);
  group.add(ac);

  const head = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.22, 0.35), SHARED.head);
  head.position.set(0, 8.86, 1.05);
  group.add(head);

  const tail = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.22, 0.35), SHARED.tail);
  tail.position.set(0, -8.86, 1.05);
  group.add(tail);

  return { group, ...addRings(group, 6.8, 8.8) };
}

// Toyama Chitetsu transit bus (compact single-deck silhouette)
function buildBusMesh(colorHex: string): { group: THREE.Group; ring: THREE.Mesh; delayRing: THREE.Mesh } {
  const group = new THREE.Group();
  const bodyMat = getBodyMat(colorHex);
  const w = 2.45;
  const len = 10.2;

  const lower = new THREE.Mesh(new THREE.BoxGeometry(w, len, 1.35), bodyMat);
  lower.position.set(0, 0, 0.9);
  group.add(lower);

  const glass = new THREE.Mesh(new THREE.BoxGeometry(w + 0.04, len - 0.3, 1.1), SHARED.glass);
  glass.position.set(0, 0.15, 2.1);
  group.add(glass);

  const roof = new THREE.Mesh(new THREE.BoxGeometry(w - 0.1, len - 0.1, 0.36), SHARED.roof);
  roof.position.set(0, 0, 2.82);
  group.add(roof);

  const head = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.2, 0.3), SHARED.head);
  head.position.set(0, len / 2 + 0.06, 0.9);
  group.add(head);

  const tail = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.2, 0.3), SHARED.tail);
  tail.position.set(0, -(len / 2 + 0.06), 0.9);
  group.add(tail);

  return { group, ...addRings(group, 5.2, 6.8) };
}

// Commercial jetliner (Toyama Kitokito Airport ANA / regional jet silhouette), nose along +Y
function buildFlightMesh(): { group: THREE.Group; ring: THREE.Mesh; delayRing: THREE.Mesh } {
  const group = new THREE.Group();

  // Fuselage cylinder along Y
  const fuselage = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.4, 24, 10), SHARED.ivory);
  fuselage.position.set(0, 0, 2.2);
  group.add(fuselage);

  // Nose cone (+Y)
  const nose = new THREE.Mesh(new THREE.ConeGeometry(1.7, 5.2, 10), SHARED.ivory);
  nose.position.set(0, 14.5, 2.2);
  group.add(nose);

  // Cockpit / cabin window band
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(3.46, 18.5, 0.72), SHARED.glass);
  cabin.position.set(0, 1.2, 2.5);
  group.add(cabin);

  // Main swept wings
  const wingGeo = new THREE.BoxGeometry(26, 4.2, 0.55);
  const wings = new THREE.Mesh(wingGeo, SHARED.silver);
  wings.position.set(0, -0.5, 1.8);
  group.add(wings);

  // Under-wing twin jet engines (ANA cobalt blue)
  for (const ex of [-5.2, 5.2]) {
    const eng = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.85, 4.4, 8), SHARED.w7Blue);
    eng.position.set(ex, 1.2, 1.1);
    group.add(eng);
  }

  // Tailplane & vertical stabilizer (ANA cobalt blue)
  const hTail = new THREE.Mesh(new THREE.BoxGeometry(10.5, 2.4, 0.42), SHARED.silver);
  hTail.position.set(0, -11.0, 2.6);
  group.add(hTail);

  const vFin = new THREE.Mesh(new THREE.BoxGeometry(0.55, 5.0, 6.0), SHARED.w7Blue);
  vFin.position.set(0, -10.5, 5.2);
  group.add(vFin);

  // Wingtip navigation lights (port red -X, starboard green +X) & landing light (+Y)
  const portLight = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), SHARED.tail);
  portLight.position.set(-13.1, -0.5, 2.0);
  group.add(portLight);

  const stbdLight = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), SHARED.navGreen);
  stbdLight.position.set(13.1, -0.5, 2.0);
  group.add(stbdLight);

  const noseLight = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.5, 0.5), SHARED.head);
  noseLight.position.set(0, 16.5, 1.6);
  group.add(noseLight);

  return { group, ...addRings(group, 14, 17.5) };
}

function buildVehicleMesh(type: VehicleType, colorHex: string): { group: THREE.Group; ring: THREE.Mesh; delayRing: THREE.Mesh } {
  if (type === 'flight') return buildFlightMesh();
  if (type === 'shinkansen') return buildShinkansenMesh();
  if (type === 'rail') return buildRailMesh(colorHex);
  if (type === 'bus') return buildBusMesh(colorHex);
  return buildTramMesh(colorHex);
}

export function vehicleModelAltitude(
  vehicle: Pick<ActiveVehicle, 'vehicleType' | 'altitudeMeters'>,
  terrainElevation: number | null | undefined,
): number {
  const ground = terrainElevation ?? 0;
  // 飛行高度は滑走路で 0 m になる対地高度なので、地形の標高に一度だけ加える。
  if (vehicle.vehicleType === 'flight') return ground + vehicle.altitudeMeters + 1.5;
  if (vehicle.vehicleType === 'shinkansen') return ground + (vehicle.altitudeMeters > 0 ? vehicle.altitudeMeters : 8.5);
  return ground + Math.max(0, vehicle.altitudeMeters) + 0.6;
}

export class TramLayer implements mapboxgl.CustomLayerInterface {
  readonly id = 'toyama-vehicles-3d';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;
  readonly slot = 'top';

  private map: mapboxgl.Map | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();

  private originMercator = mapboxgl.MercatorCoordinate.fromLngLat([ORIGIN_LNG, ORIGIN_LAT], 0);
  private meterScale = this.originMercator.meterInMercatorCoordinateUnits();
  private originMatrix = new THREE.Matrix4();

  private railDiagram: RailDiagram | null = null;
  private vehicles: ActiveVehicle[] = [];
  private smoothMap = new Map<string, SmoothState>();
  private chaseStops: Array<{ lng: number; lat: number; isNext: boolean }> = [];
  private stopBeacons: Array<{ group: THREE.Group; pillar: THREE.Mesh; cap: THREE.Mesh; base: THREE.Mesh }> = [];
  private selectedId: string | null = null;
  private chaseMode = false;
  private lastFrameMs = performance.now();
  private ambient: THREE.AmbientLight;
  private sun: THREE.DirectionalLight;
  private fill: THREE.DirectionalLight;
  private lastNightState: boolean | null = null;

  constructor() {
    this.originMatrix = new THREE.Matrix4()
      .makeTranslation(this.originMercator.x, this.originMercator.y, this.originMercator.z)
      .scale(new THREE.Vector3(this.meterScale, -this.meterScale, this.meterScale));

    this.ambient = new THREE.AmbientLight(0xffffff, 0.95);
    this.sun = new THREE.DirectionalLight(0xfff7ed, 1.15);
    this.sun.position.set(120, -90, 220);
    this.fill = new THREE.DirectionalLight(0xcbd5e1, 0.5);
    this.fill.position.set(-100, 120, 100);
    this.scene.add(this.ambient, this.sun, this.fill);
  }

  setRailDiagram(diagram: RailDiagram): void {
    this.railDiagram = diagram;
  }

  setVehicles(vehicles: ActiveVehicle[]): void {
    this.vehicles = vehicles;
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
  }

  setChaseMode(active: boolean): void {
    this.chaseMode = active;
  }

  setChaseStops(stops: Array<{ lng: number; lat: number; isNext: boolean }>): void {
    this.chaseStops = stops;
  }

  setLighting(phase: LightingPhase, secOfDay: number): void {
    const [sx, sy, sz] = getSunVector(phase, secOfDay);
    this.sun.position.set(sx, sy, sz);

    const isNight = phase === 'night';
    if (isNight) {
      this.ambient.color.setHex(0x6c84b5);
      this.ambient.intensity = 0.65;
      this.sun.color.setHex(0x93c5fd);
      this.sun.intensity = 0.7;
      this.fill.intensity = 0.3;
    } else if (phase === 'sunset') {
      this.ambient.color.setHex(0xffe1c7);
      this.ambient.intensity = 0.85;
      this.sun.color.setHex(0xff9b54);
      this.sun.intensity = 1.35;
      this.fill.intensity = 0.4;
    } else if (phase === 'dawn') {
      this.ambient.color.setHex(0xfce7e0);
      this.ambient.intensity = 0.88;
      this.sun.color.setHex(0xffc9a3);
      this.sun.intensity = 1.2;
      this.fill.intensity = 0.45;
    } else {
      this.ambient.color.setHex(0xffffff);
      this.ambient.intensity = 0.95;
      this.sun.color.setHex(0xfff7ed);
      this.sun.intensity = 1.15;
      this.fill.intensity = 0.5;
    }

    // Light up warm cabin windows at night (Mini Tokyo 3D night-train glow)
    if (this.lastNightState !== isNight) {
      this.lastNightState = isNight;
      if (isNight) {
        SHARED.glass.color.setHex(0xffe7a8);
        SHARED.glass.emissive.setHex(0xffbd4a);
        SHARED.glass.emissiveIntensity = 0.9;
      } else {
        SHARED.glass.color.setHex(0x161b26);
        SHARED.glass.emissive.setHex(0x000000);
        SHARED.glass.emissiveIntensity = 0;
      }
      SHARED.glass.needsUpdate = true;
    }
  }

  getSmoothedState(id: string): { lng: number; lat: number; bearing: number } | null {
    return this.smoothMap.get(id)?.displayed ?? null;
  }

  vehicleAt(point: { x: number; y: number }): string | null {
    if (!this.map || !this.renderer) return null;
    const canvas = this.map.getCanvas();
    const screen = new THREE.Vector3();
    let best: string | null = null;
    let bestDistance = 24;
    for (const [id, state] of this.smoothMap) {
      screen.copy(state.mesh.position).applyMatrix4(this.camera.projectionMatrix);
      if (screen.z < -1 || screen.z > 1) continue;
      const x = (1 + screen.x) * canvas.clientWidth / 2;
      const y = (1 - screen.y) * canvas.clientHeight / 2;
      const distance = Math.hypot(point.x - x, point.y - y);
      if (distance < bestDistance) {
        best = id;
        bestDistance = distance;
      }
    }
    return best;
  }

  onAdd(map: mapboxgl.Map, gl: WebGL2RenderingContext): void {
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({
      canvas: map.getCanvas(),
      context: gl,
      antialias: true,
    });
    this.renderer.autoClear = false;
  }

  onRemove(): void {
    for (const s of this.smoothMap.values()) {
      this.scene.remove(s.mesh);
    }
    this.smoothMap.clear();
    for (const b of this.stopBeacons) {
      this.scene.remove(b.group);
    }
    this.stopBeacons = [];
    this.renderer?.dispose();
    this.renderer = null;
    this.map = null;
  }

  render(_gl: WebGL2RenderingContext, matrix: number[]): void {
    if (!this.map || !this.renderer) return;

    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0.001, (now - this.lastFrameMs) / 1000));
    this.lastFrameMs = now;

    const activeIds = new Set<string>();
    const zoom = this.map.getZoom();
    // True 1:1 meter scale in close-up 1st-person Window View so oncoming vehicles pass at realistic street size
    const minScale = this.chaseMode ? 1.0 : 2.2;
    const baseScale = Math.max(minScale, Math.min(28, Math.pow(2, 16.4 - zoom) * 1.15));

    for (const v of this.vehicles) {
      activeIds.add(v.id);
      const liveryColor = resolveLiveryColor(v);
      const liveryKey = `${v.vehicleType}:${liveryColor}`;
      let state = this.smoothMap.get(v.id);
      if (!state || state.liveryKey !== liveryKey) {
        if (state) this.scene.remove(state.mesh);
        const built = buildVehicleMesh(v.vehicleType, liveryColor);
        this.scene.add(built.group);
        state = {
          displayed: { lng: v.lng, lat: v.lat, bearing: v.bearing },
          lng: v.lng,
          lat: v.lat,
          bearing: v.bearing,
          liveryKey,
          vehicleType: v.vehicleType,
          mesh: built.group,
          ring: built.ring,
          delayRing: built.delayRing,
        };
        this.smoothMap.set(v.id, state);
      }

      const alpha = v.source === 'live' ? 1 - Math.exp(-12 * dt) : 1 - Math.exp(-16 * dt);
      const jumpSq = (v.lng - state.lng) ** 2 + (v.lat - state.lat) ** 2;
      const onRails = v.vehicleType === 'tram' || v.vehicleType === 'rail' || v.vehicleType === 'shinkansen';
      if (jumpSq > 0.0025 || onRails) {
        state.lng = v.lng;
        state.lat = v.lat;
        state.bearing = v.bearing;
      } else {
        state.lng += (v.lng - state.lng) * alpha;
        state.lat += (v.lat - state.lat) * alpha;
        state.bearing = lerpAngleDeg(state.bearing, v.bearing, alpha);
      }

      state.displayed = onRails && this.railDiagram
        ? this.railDiagram.vehicle(v.line, [state.lng, state.lat], state.bearing, v.source === 'live' ? [v.lng, v.lat] : undefined)
        : { lng: state.lng, lat: state.lat, bearing: state.bearing };
      const position: [number, number] = [state.displayed.lng, state.displayed.lat];
      const terrainElevation = this.map.queryTerrainElevation(position, { exaggerated: true });
      const mc = mapboxgl.MercatorCoordinate.fromLngLat(position, vehicleModelAltitude(v, terrainElevation));
      const xMeters = (mc.x - this.originMercator.x) / this.meterScale;
      const yMeters = -(mc.y - this.originMercator.y) / this.meterScale;
      const zMeters = (mc.z - this.originMercator.z) / this.meterScale;

      const typeMul =
        v.vehicleType === 'bus'
          ? 0.78
          : v.vehicleType === 'shinkansen'
            ? 1.15
            : v.vehicleType === 'flight'
              ? 1.35
              : 1.0;

      state.mesh.position.set(xMeters, yMeters, zMeters);
      state.mesh.rotation.order = 'ZXY';
      state.mesh.rotation.set((v.pitchDeg * Math.PI) / 180, 0, (-state.displayed.bearing * Math.PI) / 180);
      state.mesh.scale.setScalar(baseScale * typeMul);
      const isSelected = v.id === this.selectedId;
      const inCabView = isSelected && this.chaseMode;
      // Hide host vehicle mesh in 1st-person cab view so own roof never blocks the windshield; reappears if zoomed out
      state.mesh.visible = !(inCabView && zoom >= 16.8);
      state.ring.visible = isSelected && !this.chaseMode;
      if (!isSelected && v.waitingSignalId) {
        state.delayRing.material = SHARED.signalRing;
        state.delayRing.visible = true;
      } else if (!isSelected && v.delaySec >= 180) {
        state.delayRing.material = SHARED.delayRing;
        state.delayRing.visible = true;
      } else {
        state.delayRing.visible = false;
      }
    }

    for (const [id, state] of this.smoothMap.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(state.mesh);
        this.smoothMap.delete(id);
      }
    }

    // 3D vertical beacons over upcoming stops in Window View so stations stand out cleanly at eye level
    const beaconCount = this.chaseMode ? Math.min(4, this.chaseStops.length) : 0;
    while (this.stopBeacons.length < beaconCount) {
      const group = new THREE.Group();
      const base = new THREE.Mesh(new THREE.RingGeometry(2.4, 3.8, 20), SHARED.ring);
      base.position.set(0, 0, 0.35);
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, 22, 10), SHARED.stopPillarNext);
      pillar.rotation.x = Math.PI / 2;
      pillar.position.set(0, 0, 11.2);
      const cap = new THREE.Mesh(new THREE.OctahedronGeometry(2.1, 0), SHARED.stopCapNext);
      cap.position.set(0, 0, 23.5);
      group.add(base, pillar, cap);
      this.scene.add(group);
      this.stopBeacons.push({ group, pillar, cap, base });
    }
    const beaconScale = Math.max(1.0, Math.min(3.5, Math.pow(2, 16.5 - zoom) * 0.75));
    for (let i = 0; i < this.stopBeacons.length; i++) {
      const b = this.stopBeacons[i];
      if (i >= beaconCount) {
        b.group.visible = false;
        continue;
      }
      const st = this.chaseStops[i];
      const elev = this.map.queryTerrainElevation([st.lng, st.lat], { exaggerated: true }) ?? 0;
      const mc = mapboxgl.MercatorCoordinate.fromLngLat([st.lng, st.lat], Math.max(0, elev));
      b.group.position.set(
        (mc.x - this.originMercator.x) / this.meterScale,
        -(mc.y - this.originMercator.y) / this.meterScale,
        (mc.z - this.originMercator.z) / this.meterScale,
      );
      b.group.scale.setScalar(beaconScale * (st.isNext ? 1.15 : 0.8));
      b.pillar.material = st.isNext ? SHARED.stopPillarNext : SHARED.stopPillarLater;
      b.cap.material = st.isNext ? SHARED.stopCapNext : SHARED.stopCapLater;
      b.base.material = st.isNext ? SHARED.ring : SHARED.delayRing;
      b.group.visible = true;
    }

    this.camera.projectionMatrix.fromArray(matrix).multiply(this.originMatrix);

    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
  }
}
