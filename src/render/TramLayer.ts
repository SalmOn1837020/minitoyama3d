import maplibregl from 'maplibre-gl';
import * as THREE from 'three';
import type { ActiveTram } from '../transit/engine';

const ORIGIN_LNG = 137.2133;
const ORIGIN_LAT = 36.7016;

interface SmoothState {
  lng: number;
  lat: number;
  bearing: number;
  line: string;
  color: string;
  mesh: THREE.Group;
  ring: THREE.Mesh;
}

function lerpAngleDeg(from: number, to: number, t: number): number {
  let diff = ((to - from + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return (from + diff * t + 360) % 360;
}

// Toyama low-floor 2-car articulated tram (Centram / Portram silhouette), oriented along +Y (North)
function buildTramMesh(colorHex: string): { group: THREE.Group; ring: THREE.Mesh } {
  const group = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(colorHex),
    roughness: 0.42,
    metalness: 0.15,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: 0xe9eef4,
    roughness: 0.55,
    metalness: 0.1,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x161b26,
    roughness: 0.18,
    metalness: 0.65,
  });
  const headMat = new THREE.MeshBasicMaterial({ color: 0xffefc2 });
  const tailMat = new THREE.MeshBasicMaterial({ color: 0xe11d48 });
  const pantographMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6 });

  const carWidth = 2.6;
  const carLength = 8.4;
  const carHeight = 3.1;

  for (const offsetY of [-4.6, 4.6]) {
    // Lower line-colored body
    const lower = new THREE.Mesh(new THREE.BoxGeometry(carWidth, carLength, 1.35), bodyMat);
    lower.position.set(0, offsetY, 0.95);
    group.add(lower);

    // Panoramic window band
    const glass = new THREE.Mesh(new THREE.BoxGeometry(carWidth + 0.04, carLength - 0.2, 1.15), glassMat);
    glass.position.set(0, offsetY, 2.2);
    group.add(glass);

    // Roof cap
    const roof = new THREE.Mesh(new THREE.BoxGeometry(carWidth - 0.15, carLength - 0.1, 0.38), roofMat);
    roof.position.set(0, offsetY, carHeight - 0.12);
    group.add(roof);
  }

  // Articulated gangway joint in the middle
  const joint = new THREE.Mesh(new THREE.BoxGeometry(carWidth - 0.45, 1.1, 2.55), glassMat);
  joint.position.set(0, 0, 1.6);
  group.add(joint);

  // Roof AC & pantograph bar
  const ac = new THREE.Mesh(new THREE.BoxGeometry(1.5, 3.2, 0.42), pantographMat);
  ac.position.set(0, 3.2, carHeight + 0.25);
  group.add(ac);

  // Front headlights (+Y) and rear taillights (-Y)
  const frontLight = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.22, 0.35), headMat);
  frontLight.position.set(0, 8.86, 1.05);
  group.add(frontLight);

  const rearLight = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.22, 0.35), tailMat);
  rearLight.position.set(0, -8.86, 1.05);
  group.add(rearLight);

  // Selection ring hidden unless active
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(6.8, 8.6, 24),
    new THREE.MeshBasicMaterial({ color: 0x2563eb, side: THREE.DoubleSide }),
  );
  ring.position.set(0, 0, 0.35);
  ring.visible = false;
  group.add(ring);

  return { group, ring };
}

export class TramLayer implements maplibregl.CustomLayerInterface {
  readonly id = 'toyama-trams-3d';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;

  private map: maplibregl.Map | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();

  private originMercator = maplibregl.MercatorCoordinate.fromLngLat([ORIGIN_LNG, ORIGIN_LAT], 0);
  private meterScale = this.originMercator.meterInMercatorCoordinateUnits();
  private originMatrix = new THREE.Matrix4();

  private trams: ActiveTram[] = [];
  private smoothMap = new Map<string, SmoothState>();
  private selectedId: string | null = null;
  private lastFrameMs = performance.now();

  constructor() {
    this.originMatrix = new THREE.Matrix4()
      .makeTranslation(this.originMercator.x, this.originMercator.y, this.originMercator.z)
      .scale(new THREE.Vector3(this.meterScale, -this.meterScale, this.meterScale));

    const ambient = new THREE.AmbientLight(0xffffff, 0.95);
    const sun = new THREE.DirectionalLight(0xfff7ed, 1.15);
    sun.position.set(120, -90, 220);
    const fill = new THREE.DirectionalLight(0xcbd5e1, 0.5);
    fill.position.set(-100, 120, 100);
    this.scene.add(ambient, sun, fill);
  }

  setTrams(trams: ActiveTram[]): void {
    this.trams = trams;
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
  }

  getSmoothedPosition(id: string): { lng: number; lat: number } | null {
    const s = this.smoothMap.get(id);
    return s ? { lng: s.lng, lat: s.lat } : null;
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
    // Bold miniature scale so 3D trams stand out clearly among 3D buildings at every zoom level
    const visualScale = Math.max(2.2, Math.min(14, Math.pow(2, 16.4 - zoom) * 1.15));

    for (const tram of this.trams) {
      activeIds.add(tram.id);
      let state = this.smoothMap.get(tram.id);
      if (!state || state.line !== tram.line) {
        if (state) this.scene.remove(state.mesh);
        const built = buildTramMesh(tram.color);
        this.scene.add(built.group);
        state = {
          lng: tram.lng,
          lat: tram.lat,
          bearing: tram.bearing,
          line: tram.line,
          color: tram.color,
          mesh: built.group,
          ring: built.ring,
        };
        this.smoothMap.set(tram.id, state);
      }

      // Smoothly ease GPS updates so live vehicles glide instead of jumping
      const alpha = tram.source === 'live' ? 1 - Math.exp(-3.2 * dt) : 1 - Math.exp(-16 * dt);
      const jumpSq = (tram.lng - state.lng) ** 2 + (tram.lat - state.lat) ** 2;
      if (jumpSq > 0.0001) {
        state.lng = tram.lng;
        state.lat = tram.lat;
        state.bearing = tram.bearing;
      } else {
        state.lng += (tram.lng - state.lng) * alpha;
        state.lat += (tram.lat - state.lat) * alpha;
        state.bearing = lerpAngleDeg(state.bearing, tram.bearing, alpha);
      }

      const elevation = this.map.queryTerrainElevation([state.lng, state.lat]) ?? 0;
      const mc = maplibregl.MercatorCoordinate.fromLngLat([state.lng, state.lat], elevation);

      const xMeters = (mc.x - this.originMercator.x) / this.meterScale;
      const yMeters = -(mc.y - this.originMercator.y) / this.meterScale;
      const zMeters = (mc.z - this.originMercator.z) / this.meterScale;

      state.mesh.position.set(xMeters, yMeters, zMeters + 0.5);
      // Bearing 0 = North (+Y), 90 = East (+X) => clockwise rotation around +Z
      state.mesh.rotation.set(0, 0, (-state.bearing * Math.PI) / 180);
      state.mesh.scale.setScalar(visualScale);
      state.ring.visible = tram.id === this.selectedId;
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
