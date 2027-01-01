import mapboxgl from 'mapbox-gl';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { getSunVector, type LightingPhase } from '../map/lighting';
import {
  boundsIntersect,
  buildEnuFromGltfMatrix,
  collectLoadedVisibleBounds,
  ecefToLlh,
  parseB3dm,
  PLATEAU_CITIES,
  selectVisiblePlateauTiles,
  type PlateauCityConfig,
  type SelectedPlateauTile,
  type TilesetNode,
} from './plateauTiles';

// Anchor scene origin between Takaoka and Imizu so float32 local offsets stay within ~15km (< 1mm jitter)
const ORIGIN_LNG = 137.05;
const ORIGIN_LAT = 36.75;
const MIN_PLATEAU_ZOOM = 12.5;
const MAX_VISIBLE_TILES = 12;
const MAX_CACHED_TILES = 28;
const MAX_INFLIGHT = 3;

interface CityRuntime {
  config: PlateauCityConfig;
  status: 'idle' | 'loading' | 'ready' | 'failed';
  root: TilesetNode | null;
  baseUrl: string;
}

interface CachedTile {
  url: string;
  cityId: PlateauCityConfig['id'];
  bounds: [number, number, number, number];
  group: THREE.Group;
  lastUsedMs: number;
  centerLng: number;
  centerLat: number;
  centerHeightM: number;
  minHeightM: number;
  enuMatrix: THREE.Matrix4;
  lastGroundM: number;
}

export class PlateauLayer implements mapboxgl.CustomLayerInterface {
  readonly id = 'toyama-plateau-3d';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;
  readonly slot = 'middle';

  private map: mapboxgl.Map | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private gltfLoader: GLTFLoader;
  private dracoLoader: DRACOLoader;

  private originMercator = mapboxgl.MercatorCoordinate.fromLngLat([ORIGIN_LNG, ORIGIN_LAT], 0);
  private meterScale = this.originMercator.meterInMercatorCoordinateUnits();
  private originMatrix: THREE.Matrix4;

  private ambient: THREE.AmbientLight;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private buildingMat: THREE.MeshStandardMaterial;

  private enabled = true;
  private disposed = false;
  private lastSyncMs = 0;
  private inflight = new Set<string>();
  private failed = new Set<string>();
  private cache = new Map<string, CachedTile>();
  private pendingQueue: Array<{ cityId: PlateauCityConfig['id']; tile: SelectedPlateauTile }> = [];
  private visibleUrls = new Set<string>();
  private cities: CityRuntime[];
  private onClipBoundsChange?: (boundsList: ReadonlyArray<readonly [number, number, number, number]>) => void;
  private lastClipKey = '';

  constructor(options?: {
    enabled?: boolean;
    onClipBoundsChange?: (boundsList: ReadonlyArray<readonly [number, number, number, number]>) => void;
  }) {
    this.enabled = options?.enabled !== false;
    this.onClipBoundsChange = options?.onClipBoundsChange;
    this.originMatrix = new THREE.Matrix4()
      .makeTranslation(this.originMercator.x, this.originMercator.y, this.originMercator.z)
      .scale(new THREE.Vector3(this.meterScale, -this.meterScale, this.meterScale));

    this.ambient = new THREE.AmbientLight(0xffffff, 0.72);
    this.hemi = new THREE.HemisphereLight(0xf8fafc, 0x94a3b8, 0.55);
    this.sun = new THREE.DirectionalLight(0xfff7ed, 1.15);
    this.sun.position.set(140, -100, 240);
    this.scene.add(this.ambient, this.hemi, this.sun);

    this.buildingMat = new THREE.MeshStandardMaterial({
      color: 0xe6e4de,
      roughness: 0.88,
      metalness: 0.04,
      side: THREE.DoubleSide,
    });

    this.dracoLoader = new DRACOLoader();
    this.dracoLoader.setDecoderPath('/draco/');
    this.gltfLoader = new GLTFLoader();
    this.gltfLoader.setDRACOLoader(this.dracoLoader);

    this.cities = PLATEAU_CITIES.map((config) => ({
      config,
      status: 'idle',
      root: null,
      baseUrl: config.tilesetUrl.replace(/tileset\.json$/, ''),
    }));
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.emitClipBounds();
    this.map?.triggerRepaint();
  }

  private emitClipBounds(): void {
    if (!this.onClipBoundsChange) return;
    const loadedBounds = new Map<string, readonly [number, number, number, number]>();
    for (const [url, entry] of this.cache.entries()) {
      loadedBounds.set(url, entry.bounds);
    }
    const activeBounds = collectLoadedVisibleBounds(this.visibleUrls, loadedBounds, this.enabled);
    const key = activeBounds.map((b) => b.map((n) => n.toFixed(5)).join(',')).sort().join('|');
    if (key === this.lastClipKey) return;
    this.lastClipKey = key;
    this.onClipBoundsChange(activeBounds);
  }

  setLighting(phase: LightingPhase, secOfDay: number): void {
    const [sx, sy, sz] = getSunVector(phase, secOfDay);
    this.sun.position.set(sx, sy, sz);

    if (phase === 'night') {
      this.ambient.color.setHex(0x64748b);
      this.ambient.intensity = 0.55;
      this.hemi.color.setHex(0x475569);
      this.hemi.groundColor.setHex(0x1e293b);
      this.sun.color.setHex(0x93c5fd);
      this.sun.intensity = 0.65;
      this.buildingMat.color.setHex(0x6e7b91);
    } else if (phase === 'sunset') {
      this.ambient.color.setHex(0xfed7aa);
      this.ambient.intensity = 0.7;
      this.hemi.color.setHex(0xfdba74);
      this.hemi.groundColor.setHex(0x7c6f64);
      this.sun.color.setHex(0xff9b54);
      this.sun.intensity = 1.25;
      this.buildingMat.color.setHex(0xe5dcd1);
    } else if (phase === 'dawn') {
      this.ambient.color.setHex(0xfde8dc);
      this.ambient.intensity = 0.72;
      this.hemi.color.setHex(0xfef2f2);
      this.hemi.groundColor.setHex(0x94a3b8);
      this.sun.color.setHex(0xffc9a3);
      this.sun.intensity = 1.1;
      this.buildingMat.color.setHex(0xe6e1da);
    } else {
      this.ambient.color.setHex(0xffffff);
      this.ambient.intensity = 0.72;
      this.hemi.color.setHex(0xf8fafc);
      this.hemi.groundColor.setHex(0x94a3b8);
      this.sun.color.setHex(0xfff7ed);
      this.sun.intensity = 1.15;
      this.buildingMat.color.setHex(0xe6e4de);
    }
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
    this.disposed = true;
    for (const entry of this.cache.values()) {
      this.disposeTile(entry);
    }
    this.cache.clear();
    this.pendingQueue = [];
    this.buildingMat.dispose();
    this.dracoLoader.dispose();
    this.renderer?.dispose();
    this.renderer = null;
    this.map = null;
  }

  private disposeTile(entry: CachedTile): void {
    this.scene.remove(entry.group);
    entry.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose();
        if (Array.isArray(obj.material)) {
          for (const m of obj.material) {
            if (m !== this.buildingMat) m.dispose();
          }
        } else if (obj.material && obj.material !== this.buildingMat) {
          obj.material.dispose();
        }
      }
    });
  }

  private async ensureTileset(city: CityRuntime): Promise<void> {
    if (city.status !== 'idle') return;
    city.status = 'loading';
    try {
      const res = await fetch(city.config.tilesetUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { root?: TilesetNode };
      if (this.disposed) return;
      if (!json.root) throw new Error('Missing tileset root');
      city.root = json.root;
      city.status = 'ready';
      this.lastSyncMs = 0;
      this.map?.triggerRepaint();
    } catch {
      city.status = 'failed';
    }
  }

  private syncViewportTiles(nowMs: number): void {
    if (!this.map) return;
    const zoom = this.map.getZoom();
    if (zoom < MIN_PLATEAU_ZOOM) {
      this.visibleUrls.clear();
      this.emitClipBounds();
      return;
    }

    const bounds = this.map.getBounds();
    if (!bounds) return;
    const viewportBounds: [number, number, number, number] = [
      bounds.getWest(),
      bounds.getSouth(),
      bounds.getEast(),
      bounds.getNorth(),
    ];
    const center = this.map.getCenter();

    const nextVisible = new Set<string>();
    const toFetch: Array<{ cityId: PlateauCityConfig['id']; tile: SelectedPlateauTile }> = [];

    for (const city of this.cities) {
      if (!boundsIntersect(city.config.bounds, viewportBounds)) continue;
      if (city.status === 'idle') {
        void this.ensureTileset(city);
        continue;
      }
      if (city.status !== 'ready' || !city.root) continue;

      const picked = selectVisiblePlateauTiles({
        root: city.root,
        baseUrl: city.baseUrl,
        viewportBounds,
        cameraLng: center.lng,
        cameraLat: center.lat,
        zoom,
        maxTiles: MAX_VISIBLE_TILES,
      });

      for (const tile of picked) {
        nextVisible.add(tile.url);
        const cached = this.cache.get(tile.url);
        if (cached) {
          cached.lastUsedMs = nowMs;
        } else if (!this.inflight.has(tile.url) && !this.failed.has(tile.url)) {
          toFetch.push({ cityId: city.config.id, tile });
        }
      }
    }

    this.visibleUrls = nextVisible;
    for (const [url, entry] of this.cache.entries()) {
      entry.group.visible = nextVisible.has(url);
      if (entry.group.visible) this.updateTileGround(entry);
    }

    if (toFetch.length > 0) {
      toFetch.sort((a, b) => a.tile.distSq - b.tile.distSq);
      this.pendingQueue = toFetch;
      this.pumpQueue();
    }
    this.evictCache();
    this.emitClipBounds();
  }

  private pumpQueue(): void {
    while (this.inflight.size < MAX_INFLIGHT && this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift()!;
      if (this.cache.has(next.tile.url) || this.inflight.has(next.tile.url) || this.failed.has(next.tile.url)) {
        continue;
      }
      this.inflight.add(next.tile.url);
      void this.loadTile(next.cityId, next.tile);
    }
  }

  private async loadTile(cityId: PlateauCityConfig['id'], tile: SelectedPlateauTile): Promise<void> {
    try {
      const res = await fetch(tile.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (this.disposed) return;

      const parsed = parseB3dm(buf);
      if (!parsed.rtcCenter) throw new Error('Missing RTC_CENTER');
      const llh = ecefToLlh(parsed.rtcCenter[0], parsed.rtcCenter[1], parsed.rtcCenter[2]);

      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
        this.gltfLoader.parse(parsed.glb, '', resolve, reject);
      });
      if (this.disposed) return;

      const group = new THREE.Group();
      group.matrixAutoUpdate = false;
      gltf.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (obj.geometry && !obj.geometry.getAttribute('normal')) {
            obj.geometry.computeVertexNormals();
          }
          if (Array.isArray(obj.material)) {
            for (const m of obj.material) m.dispose();
          } else if (obj.material) {
            obj.material.dispose();
          }
          obj.material = this.buildingMat;
        }
      });
      group.add(gltf.scene);

      const enuMatrix = new THREE.Matrix4().fromArray(buildEnuFromGltfMatrix(llh.lon, llh.lat));
      const entry: CachedTile = {
        url: tile.url,
        cityId,
        bounds: tile.bounds,
        group,
        lastUsedMs: performance.now(),
        centerLng: llh.lon,
        centerLat: llh.lat,
        centerHeightM: llh.height,
        minHeightM: tile.minHeightM,
        enuMatrix,
        lastGroundM: Number.NaN,
      };
      this.updateTileGround(entry);
      group.visible = this.visibleUrls.has(tile.url);
      this.scene.add(group);
      this.cache.set(tile.url, entry);

      this.evictCache();
      this.emitClipBounds();
      this.map?.triggerRepaint();
    } catch {
      this.failed.add(tile.url);
    } finally {
      this.inflight.delete(tile.url);
      if (!this.disposed) this.pumpQueue();
    }
  }

  private updateTileGround(entry: CachedTile): void {
    if (!this.map) return;
    const terrainElev = this.map.queryTerrainElevation([entry.centerLng, entry.centerLat], { exaggerated: true }) ?? 0;
    if (Math.abs(terrainElev - entry.lastGroundM) < 0.05) return;
    entry.lastGroundM = terrainElev;

    // Ground the tile's lowest foundation flush onto Mapbox's rendered surface (cancelling WGS84 geoid + flat-DEM delta)
    const altitudeM = terrainElev + (entry.centerHeightM - entry.minHeightM) - 0.3;
    const tileMc = mapboxgl.MercatorCoordinate.fromLngLat([entry.centerLng, entry.centerLat], altitudeM);
    const tx = (tileMc.x - this.originMercator.x) / this.meterScale;
    const ty = -(tileMc.y - this.originMercator.y) / this.meterScale;
    const tz = (tileMc.z - this.originMercator.z) / this.meterScale;
    const localScale = tileMc.meterInMercatorCoordinateUnits() / this.meterScale;

    const place = new THREE.Matrix4()
      .makeTranslation(tx, ty, tz)
      .scale(new THREE.Vector3(localScale, localScale, localScale))
      .multiply(entry.enuMatrix);
    entry.group.matrix.copy(place);
  }

  private evictCache(): void {
    if (this.cache.size <= MAX_CACHED_TILES) return;
    const candidates = [...this.cache.values()]
      .filter((entry) => !this.visibleUrls.has(entry.url))
      .sort((a, b) => a.lastUsedMs - b.lastUsedMs);
    while (this.cache.size > MAX_CACHED_TILES && candidates.length > 0) {
      const victim = candidates.shift()!;
      this.disposeTile(victim);
      this.cache.delete(victim.url);
    }
  }

  render(_gl: WebGL2RenderingContext, matrix: number[]): void {
    if (!this.enabled || !this.map || !this.renderer) return;
    const zoom = this.map.getZoom();
    if (zoom < MIN_PLATEAU_ZOOM) {
      if (this.visibleUrls.size > 0) {
        this.visibleUrls.clear();
        this.emitClipBounds();
      }
      return;
    }

    const now = performance.now();
    if (now - this.lastSyncMs >= 250) {
      this.lastSyncMs = now;
      this.syncViewportTiles(now);
    }
    if (this.visibleUrls.size === 0) return;

    this.camera.projectionMatrix = new THREE.Matrix4().fromArray(matrix).multiply(this.originMatrix);
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
  }
}
