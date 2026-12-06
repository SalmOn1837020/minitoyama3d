import maplibregl from 'maplibre-gl';
import * as THREE from 'three';
import { getSunVector, type LightingPhase } from '../map/lighting';
import type { ActiveVehicle, VehicleType } from '../transit/engine';

const ORIGIN_LNG = 137.2133;
const ORIGIN_LAT = 36.7016;

interface SmoothState {
  lng: number;
  lat: number;
  bearing: number;
  line: string;
  vehicleType: VehicleType;
  mesh: THREE.Group;
  ring: THREE.Mesh;
  delayRing: THREE.Mesh;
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
  panto: new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6 }),
  ring: new THREE.MeshBasicMaterial({ color: 0x2563eb, side: THREE.DoubleSide }),
  delayRing: new THREE.MeshBasicMaterial({ color: 0xf59e0b, side: THREE.DoubleSide }),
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

function buildVehicleMesh(type: VehicleType, colorHex: string): { group: THREE.Group; ring: THREE.Mesh; delayRing: THREE.Mesh } {
  if (type === 'shinkansen') return buildShinkansenMesh();
  if (type === 'rail') return buildRailMesh(colorHex);
  if (type === 'bus') return buildBusMesh(colorHex);
  return buildTramMesh(colorHex);
}

export class TramLayer implements maplibregl.CustomLayerInterface {
  readonly id = 'toyama-vehicles-3d';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;

  private map: maplibregl.Map | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();

  private originMercator = maplibregl.MercatorCoordinate.fromLngLat([ORIGIN_LNG, ORIGIN_LAT], 0);
  private meterScale = this.originMercator.meterInMercatorCoordinateUnits();
  private originMatrix = new THREE.Matrix4();

  private vehicles: ActiveVehicle[] = [];
  private smoothMap = new Map<string, SmoothState>();
  private selectedId: string | null = null;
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

  setVehicles(vehicles: ActiveVehicle[]): void {
    this.vehicles = vehicles;
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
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
    const s = this.smoothMap.get(id);
    return s ? { lng: s.lng, lat: s.lat, bearing: s.bearing } : null;
  }

  onAdd(map: maplibregl.Map, gl: WebGLRenderingContext): void {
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
    this.renderer?.dispose();
    this.renderer = null;
    this.map = null;
  }

  render(_gl: WebGLRenderingContext, args: maplibregl.CustomRenderMethodInput): void {
    if (!this.map || !this.renderer) return;

    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0.001, (now - this.lastFrameMs) / 1000));
    this.lastFrameMs = now;

    const activeIds = new Set<string>();
    const zoom = this.map.getZoom();
    // Bold miniature scale across both prefecture-wide overview (zoom 10) and Toyama Station close-up (zoom 15.5)
    const baseScale = Math.max(2.2, Math.min(28, Math.pow(2, 16.4 - zoom) * 1.15));

    for (const v of this.vehicles) {
      activeIds.add(v.id);
      let state = this.smoothMap.get(v.id);
      if (!state || state.line !== v.line || state.vehicleType !== v.vehicleType) {
        if (state) this.scene.remove(state.mesh);
        const built = buildVehicleMesh(v.vehicleType, v.color);
        this.scene.add(built.group);
        state = {
          lng: v.lng,
          lat: v.lat,
          bearing: v.bearing,
          line: v.line,
          vehicleType: v.vehicleType,
          mesh: built.group,
          ring: built.ring,
          delayRing: built.delayRing,
        };
        this.smoothMap.set(v.id, state);
      }

      const alpha = v.source === 'live' ? 1 - Math.exp(-3.2 * dt) : 1 - Math.exp(-16 * dt);
      const jumpSq = (v.lng - state.lng) ** 2 + (v.lat - state.lat) ** 2;
      if (jumpSq > 0.0004) {
        state.lng = v.lng;
        state.lat = v.lat;
        state.bearing = v.bearing;
      } else {
        state.lng += (v.lng - state.lng) * alpha;
        state.lat += (v.lat - state.lat) * alpha;
        state.bearing = lerpAngleDeg(state.bearing, v.bearing, alpha);
      }

      const mc = maplibregl.MercatorCoordinate.fromLngLat([state.lng, state.lat], 0);
      const xMeters = (mc.x - this.originMercator.x) / this.meterScale;
      const yMeters = -(mc.y - this.originMercator.y) / this.meterScale;

      // Elevate Shinkansen slightly onto its viaduct deck above street level
      const zLift = v.vehicleType === 'shinkansen' ? 8.5 : 0.6;
      const typeMul = v.vehicleType === 'bus' ? 0.78 : v.vehicleType === 'shinkansen' ? 1.15 : 1.0;

      state.mesh.position.set(xMeters, yMeters, zLift);
      state.mesh.rotation.set(0, 0, (-state.bearing * Math.PI) / 180);
      state.mesh.scale.setScalar(baseScale * typeMul);
      const isSelected = v.id === this.selectedId;
      state.ring.visible = isSelected;
      state.delayRing.visible = !isSelected && v.delaySec >= 180;
    }

    for (const [id, state] of this.smoothMap.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(state.mesh);
        this.smoothMap.delete(id);
      }
    }

    const m = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix);
    this.camera.projectionMatrix = m.multiply(this.originMatrix);

    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
  }
}
