import type { RailDiagram } from '../map/railDiagram';
import type { ActiveVehicle } from '../transit/engine';

interface Smooth2DState {
  displayed: { lng: number; lat: number; bearing: number };
  lng: number;
  lat: number;
  bearing: number;
  vehicle: ActiveVehicle;
}

export interface ProjectableMap2D {
  project(lnglat: [number, number]): { x: number; y: number };
  getZoom(): number;
  getBearing(): number;
  getCanvas(): HTMLCanvasElement;
  getCanvasContainer(): HTMLElement;
}

// Authentic Toyama tram livery palettes (shared with 3D TramLayer)
const CENTRAM_COLORS = ['#f1f5f9', '#64748b', '#1e293b'];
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

function resolveMarkerColor(v: ActiveVehicle): string {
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

function isLightFill(hex: string): boolean {
  return hex === '#f1f5f9' || hex === '#eab308';
}

/**
 * Lightweight 60fps 2D Canvas vehicle renderer for OpenFreeMap / MapLibre mode.
 * Draws directional capsule/arrow markers, selection & delay rings, and provides
 * the exact same smoothing & hit-testing interface as 3D `TramLayer`.
 */
export class Vehicle2DLayer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private map: ProjectableMap2D | null = null;
  private railDiagram: RailDiagram | null = null;
  private vehicles: ActiveVehicle[] = [];
  private smoothMap = new Map<string, Smooth2DState>();
  private selectedId: string | null = null;
  private isNight = false;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private onResize = (): void => this.resize();

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'vehicle-2d-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.ctx = this.canvas.getContext('2d');
    window.addEventListener('resize', this.onResize);
  }

  private resize(): void {
    if (!this.map) return;
    const glCanvas = this.map.getCanvas();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, glCanvas.clientWidth || Math.floor(this.canvas.getBoundingClientRect().width));
    const h = Math.max(1, glCanvas.clientHeight || Math.floor(this.canvas.getBoundingClientRect().height));
    if (w !== this.width || h !== this.height || dpr !== this.dpr) {
      this.dpr = dpr;
      this.width = w;
      this.height = h;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
  }

  attach(map: ProjectableMap2D, railDiagram: RailDiagram): void {
    this.map = map;
    this.railDiagram = railDiagram;
    map.getCanvasContainer().appendChild(this.canvas);
    this.resize();
  }

  detach(): void {
    this.map = null;
    this.railDiagram = null;
    this.smoothMap.clear();
    if (this.ctx) {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.canvas.remove();
  }

  dispose(): void {
    this.detach();
    window.removeEventListener('resize', this.onResize);
  }

  setVehicles(vehicles: ActiveVehicle[]): void {
    this.vehicles = vehicles;
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
  }

  setNight(isNight: boolean): void {
    this.isNight = isNight;
  }

  getSmoothedState(id: string): { lng: number; lat: number; bearing: number } | null {
    return this.smoothMap.get(id)?.displayed ?? null;
  }

  vehicleAt(point: { x: number; y: number }): string | null {
    if (!this.map) return null;
    let best: string | null = null;
    let bestDist = 22;
    for (const [id, state] of this.smoothMap) {
      const p = this.map.project([state.displayed.lng, state.displayed.lat]);
      const d = Math.hypot(point.x - p.x, point.y - p.y);
      if (d < bestDist) {
        best = id;
        bestDist = d;
      }
    }
    return best;
  }

  tick(dtSec: number): void {
    if (!this.map || !this.ctx) return;
    this.resize();
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    const activeIds = new Set<string>();
    const zoom = this.map.getZoom();
    const mapBearing = this.map.getBearing();
    const zoomScale = Math.max(0.75, Math.min(1.4, (zoom - 9.5) * 0.11 + 0.75));

    for (const v of this.vehicles) {
      activeIds.add(v.id);
      let state = this.smoothMap.get(v.id);
      if (!state) {
        state = {
          displayed: { lng: v.lng, lat: v.lat, bearing: v.bearing },
          lng: v.lng,
          lat: v.lat,
          bearing: v.bearing,
          vehicle: v,
        };
        this.smoothMap.set(v.id, state);
      } else {
        state.vehicle = v;
      }

      const alpha = v.source === 'live' ? 1 - Math.exp(-12 * dtSec) : 1 - Math.exp(-16 * dtSec);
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

      state.displayed =
        onRails && this.railDiagram
          ? this.railDiagram.vehicle(
              v.line,
              [state.lng, state.lat],
              state.bearing,
              v.source === 'live' ? [v.lng, v.lat] : undefined,
            )
          : { lng: state.lng, lat: state.lat, bearing: state.bearing };
    }

    for (const id of this.smoothMap.keys()) {
      if (!activeIds.has(id)) this.smoothMap.delete(id);
    }

    // Draw non-selected first, selected vehicle on top
    let selectedState: Smooth2DState | null = null;
    for (const [id, state] of this.smoothMap) {
      if (id === this.selectedId) {
        selectedState = state;
        continue;
      }
      this.drawVehicle(ctx, state, zoomScale, mapBearing, false);
    }
    if (selectedState) {
      this.drawVehicle(ctx, selectedState, zoomScale, mapBearing, true);
    }
  }

  private drawVehicle(
    ctx: CanvasRenderingContext2D,
    state: Smooth2DState,
    zoomScale: number,
    mapBearing: number,
    isSelected: boolean,
  ): void {
    if (!this.map) return;
    const p = this.map.project([state.displayed.lng, state.displayed.lat]);
    if (p.x < -32 || p.x > this.width + 32 || p.y < -32 || p.y > this.height + 32) return;

    const v = state.vehicle;
    const typeMul =
      v.vehicleType === 'bus'
        ? 0.88
        : v.vehicleType === 'shinkansen'
          ? 1.18
          : v.vehicleType === 'flight'
            ? 1.24
            : 1.04;
    const r = 6.8 * zoomScale * typeMul;
    const fill = resolveMarkerColor(v);
    const stroke = this.isNight ? '#0f172a' : '#ffffff';
    const arrowFill = isLightFill(fill) ? '#0f172a' : '#ffffff';
    const rotRad = ((state.displayed.bearing - mapBearing) * Math.PI) / 180;

    ctx.save();
    ctx.translate(p.x, p.y);

    // Status or selection halo ring
    if (isSelected) {
      ctx.beginPath();
      ctx.arc(0, 0, r + 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 2.6;
      ctx.stroke();
    } else if (v.waitingSignalId) {
      ctx.beginPath();
      ctx.arc(0, 0, r + 4.2, 0, Math.PI * 2);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    } else if (v.delaySec >= 180) {
      ctx.beginPath();
      ctx.arc(0, 0, r + 4.2, 0, Math.PI * 2);
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }

    ctx.rotate(rotRad);

    if (v.vehicleType === 'flight') {
      // Top-down aircraft silhouette pointing North (-Y)
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.45);
      ctx.lineTo(r * 0.28, -r * 0.35);
      ctx.lineTo(r * 1.35, r * 0.25);
      ctx.lineTo(r * 1.35, r * 0.55);
      ctx.lineTo(r * 0.28, r * 0.22);
      ctx.lineTo(r * 0.24, r * 0.95);
      ctx.lineTo(r * 0.65, r * 1.25);
      ctx.lineTo(r * 0.65, r * 1.42);
      ctx.lineTo(0, r * 1.22);
      ctx.lineTo(-r * 0.65, r * 1.42);
      ctx.lineTo(-r * 0.65, r * 1.25);
      ctx.lineTo(-r * 0.24, r * 0.95);
      ctx.lineTo(-r * 0.28, r * 0.22);
      ctx.lineTo(-r * 1.35, r * 0.55);
      ctx.lineTo(-r * 1.35, r * 0.25);
      ctx.lineTo(-r * 0.28, -r * 0.35);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = stroke;
      ctx.stroke();
    } else {
      // Directional teardrop / pointed badge pointing North (-Y)
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.48);
      ctx.lineTo(r * 0.86, -r * 0.42);
      ctx.arc(0, 0, r, -Math.PI * 0.14, Math.PI * 1.14, false);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = isLightFill(fill) ? 2.0 : 1.7;
      ctx.strokeStyle = isLightFill(fill) ? '#1e293b' : stroke;
      ctx.stroke();

      // Inner forward chevron for crisp heading readability
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.72);
      ctx.lineTo(r * 0.44, r * 0.24);
      ctx.lineTo(0, r * 0.04);
      ctx.lineTo(-r * 0.44, r * 0.24);
      ctx.closePath();
      ctx.fillStyle = arrowFill;
      ctx.fill();
    }

    ctx.restore();
  }
}
