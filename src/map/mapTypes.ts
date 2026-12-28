import type { RailDiagram } from './railDiagram.ts';
import type { LightingPhase } from './lighting.ts';
import type { MapDimension, ViewPresetKey } from './viewPresets.ts';

export interface ChaseStopMarker {
  name: string;
  eta: string;
  lng: number;
  lat: number;
  isNext: boolean;
}

export interface SelectedRouteOverlay {
  color: string;
  coords: [number, number][];
  stops: ChaseStopMarker[];
}

export interface BaseToyamaMapHandle {
  readonly dimension: MapDimension;
  railDiagram: RailDiagram;
  setBuildings3dEnabled(enabled: boolean): void;
  setPlateauClipBounds(boundsList: ReadonlyArray<readonly [number, number, number, number]>): void;
  setMountains3dEnabled(enabled: boolean): void;
  setSignalsEnabled(enabled: boolean): void;
  setTrafficEnabled(enabled: boolean): void;
  setWifiEnabled(enabled: boolean): void;
  setChaseMode(active: boolean): void;
  setChaseStops(stops: ChaseStopMarker[]): void;
  setSelectedRoute(route: SelectedRouteOverlay | null): void;
  setWaitingSignals(signalIds: ReadonlySet<string>): void;
  setLighting(phase: LightingPhase): void;
  setLineFilter(visibleLines: Set<string>): void;
  flyToPreset(key: ViewPresetKey): void;
  flyToPoint(lng: number, lat: number, zoom?: number): void;
  destroy(): void;
}
