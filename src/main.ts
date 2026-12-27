import { VIEW_PRESETS, type MapDimension, type ViewPresetKey } from './map/viewPresets';
import type { SelectedRouteOverlay } from './map/mapTypes';
import type { ToyamaMap3DHandle } from './map/createMap';
import type { ToyamaMap2DHandle } from './map/createMap2d';
import type { PlateauLayer } from './render/PlateauLayer';
import type { TramLayer } from './render/TramLayer';
import type mapboxglType from 'mapbox-gl';
import {
  DEFAULT_MAP_FOV,
  FollowCamera,
  WINDOW_SEAT_OFFSETS,
  type FollowMode,
  type WindowSeat,
} from './map/followCamera';
import { resolveLightingPhase, type LightingMode } from './map/lighting';
import { Vehicle2DLayer } from './render/Vehicle2DLayer';
import { deriveBusStops } from './transit/busStops';
import type { WifiSpot } from './transit/wifiSpots';
import {
  fetchToyamaWeather,
  WeatherOverlay,
  type LiveWeather,
  type WeatherMode,
} from './render/WeatherOverlay';
import { attachBottomSheetGestures, type SheetState } from './ui/bottomSheet';
import { toggleLineVisibility } from './ui/lineFilter';
import { buildShareUrl, parseShareState } from './ui/shareState';
import type { RtSnapshot } from './transit/decodeGtfsRt';
import { computeNextPollDelayMs, LiveTracker } from './transit/liveTracker';
import {
  buildShapeIndex,
  computeActiveVehicles,
  computeStationDepartures,
  getDayLabelJst,
  getJstParts,
  type ActiveVehicle,
  type ToyamaDataset,
  type TransitStation,
} from './transit/engine';

const MAPBOX_AUTH_MESSAGE =
  'Mapbox の認証に失敗しました。公開トークンの権限と、このサイトが許可 URL に含まれているかを確認してください。';
const DELAY_THRESHOLD_SEC = 180;
const HINT_STORAGE_KEY = 'minitoyama3d_hint_dismissed';

function formatClock(secOfDay: number): string {
  const total = Math.floor(((secOfDay % 86400) + 86400) % 86400);
  const h = String(Math.floor(total / 3600)).padStart(2, '0');
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function formatHm(secOfDay: number): string {
  const total = Math.floor(((secOfDay % 86400) + 86400) % 86400);
  const h = String(Math.floor(total / 3600)).padStart(2, '0');
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  return `${h}:${m}`;
}

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function registerPwa(installBtn: HTMLButtonElement): void {
  if ('serviceWorker' in navigator) {
    const reg = (): void => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    };
    if (document.readyState === 'complete') reg();
    else window.addEventListener('load', reg);
  }

  let deferredPrompt: BeforeInstallPromptEvent | null = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    installBtn.hidden = false;
  });

  installBtn.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      installBtn.hidden = true;
      deferredPrompt = null;
    }
  });

  window.addEventListener('appinstalled', () => {
    installBtn.hidden = true;
    deferredPrompt = null;
  });
}

async function boot(): Promise<void> {
  const mapEl = getEl<HTMLDivElement>('map');
  const weatherCanvasEl = getEl<HTMLCanvasElement>('weather-canvas');
  const weatherInfoEl = getEl<HTMLSpanElement>('weather-info');
  const clockTimeEl = getEl<HTMLSpanElement>('clock-time');
  const clockServiceEl = getEl<HTMLSpanElement>('clock-service');
  const activeCountEl = getEl<HTMLSpanElement>('active-count');
  const liveCountEl = getEl<HTMLSpanElement>('live-count');
  const delayedCountEl = getEl<HTMLSpanElement>('delayed-count');
  const feedStatusEl = getEl<HTMLSpanElement>('feed-status');
  const searchInputEl = getEl<HTMLInputElement>('station-search');
  const btnClearSearch = getEl<HTMLButtonElement>('btn-clear-search');
  const searchResultsEl = getEl<HTMLDivElement>('search-results');
  const lineListEl = getEl<HTMLDivElement>('line-list');
  const stateBannerEl = getEl<HTMLElement>('state-banner');
  const timeScrubberEl = getEl<HTMLElement>('time-scrubber');
  const simSliderEl = getEl<HTMLInputElement>('sim-slider');
  const simSpeedEl = getEl<HTMLSpanElement>('sim-speed');
  const btnSettings = getEl<HTMLButtonElement>('btn-settings');
  const btnCloseSettings = getEl<HTMLButtonElement>('btn-close-settings');
  const settingsPopoverEl = getEl<HTMLElement>('settings-popover');
  const btnBuildings = getEl<HTMLButtonElement>('btn-buildings');
  const btnMountains = getEl<HTMLButtonElement>('btn-mountains');
  const btnSignals = getEl<HTMLButtonElement>('btn-signals');
  const btnTraffic = getEl<HTMLButtonElement>('btn-traffic');
  const btnWifi = getEl<HTMLButtonElement>('btn-wifi');
  const btnShare = getEl<HTMLButtonElement>('btn-share');
  const btnInstall = getEl<HTMLButtonElement>('btn-install');
  const btnMobileDim = getEl<HTMLButtonElement>('btn-mobile-dim');
  const btnTogglePanel = getEl<HTMLButtonElement>('btn-toggle-panel');
  const btnMobileMode = getEl<HTMLButtonElement>('btn-mobile-mode');
  const opsPanelEl = getEl<HTMLElement>('ops-panel');
  const sheetHandleEl = getEl<HTMLDivElement>('sheet-handle');
  const sheetBodyEl = getEl<HTMLDivElement>('sheet-body');
  const sheetSummaryEl = getEl<HTMLSpanElement>('sheet-summary');
  const sheetToggleLabelEl = getEl<HTMLSpanElement>('sheet-toggle-label');
  const mapHintEl = getEl<HTMLDivElement>('map-hint');
  const btnDismissHint = getEl<HTMLButtonElement>('btn-dismiss-hint');
  const followBarEl = getEl<HTMLDivElement>('follow-bar');
  const followSwatchEl = getEl<HTMLSpanElement>('follow-swatch');
  const followLabelEl = getEl<HTMLSpanElement>('follow-label');
  const chaseHudEl = getEl<HTMLDivElement>('chase-hud');
  const chaseNextLabelEl = getEl<HTMLSpanElement>('chase-next-label');
  const chaseNextStopEl = getEl<HTMLSpanElement>('chase-next-stop');
  const chaseNextEtaEl = getEl<HTMLSpanElement>('chase-next-eta');
  const btnTripodZoom = getEl<HTMLButtonElement>('btn-tripod-zoom');
  const btnFollowSwitch = getEl<HTMLButtonElement>('btn-follow-switch');
  const btnFollowStop = getEl<HTMLButtonElement>('btn-follow-stop');
  const seatButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-seat]')];
  const toastEl = getEl<HTMLDivElement>('toast');
  const btnRefresh = getEl<HTMLButtonElement>('btn-refresh');
  const btnAllLines = getEl<HTMLButtonElement>('btn-all-lines');
  const btnDelayedOnly = getEl<HTMLButtonElement>('btn-delayed-only');
  const stationBoardEl = getEl<HTMLElement>('station-board');
  const stationKindEl = getEl<HTMLSpanElement>('station-kind');
  const stationTitleEl = getEl<HTMLHeadingElement>('station-title');
  const stationEmptyEl = getEl<HTMLDivElement>('station-empty');
  const stationTableEl = getEl<HTMLTableElement>('station-table');
  const stationTbodyEl = getEl<HTMLTableSectionElement>('station-tbody');
  const btnCloseStation = getEl<HTMLButtonElement>('btn-close-station');
  const wifiDetailEl = getEl<HTMLElement>('wifi-detail');
  const wifiTitleEl = getEl<HTMLHeadingElement>('wifi-title');
  const wifiTitleEnEl = getEl<HTMLParagraphElement>('wifi-title-en');
  const wifiSsidEl = getEl<HTMLElement>('wifi-ssid');
  const wifiAddressEl = getEl<HTMLElement>('wifi-address');
  const wifiUrlRowEl = getEl<HTMLDivElement>('wifi-url-row');
  const wifiUrlEl = getEl<HTMLAnchorElement>('wifi-url');
  const btnCloseWifi = getEl<HTMLButtonElement>('btn-close-wifi');
  const detailEl = getEl<HTMLElement>('tram-detail');
  const detailSwatchEl = getEl<HTMLSpanElement>('detail-swatch');
  const detailTitleEl = getEl<HTMLHeadingElement>('detail-title');
  const detailHeadsignEl = getEl<HTMLElement>('detail-headsign');
  const detailStopsEl = getEl<HTMLElement>('detail-stops');
  const detailDelayEl = getEl<HTMLElement>('detail-delay');
  const detailSourceEl = getEl<HTMLElement>('detail-source');
  const detailUpcomingEl = getEl<HTMLTableElement>('detail-upcoming');
  const detailUpcomingBodyEl = getEl<HTMLTableSectionElement>('detail-upcoming-body');
  const btnFollow = getEl<HTMLButtonElement>('btn-follow');
  const btnChase = getEl<HTMLButtonElement>('btn-chase');
  const btnCloseDetail = getEl<HTMLButtonElement>('btn-close-detail');

  const dimButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-dim]')];
  const modeButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-mode]')];
  const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];
  const lightButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-light]')];
  const speedButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-speed]')];
  const weatherButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-weather]')];
  const simPresetButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-sim-sec]')];

  registerPwa(btnInstall);

  const mobileMq = window.matchMedia('(max-width: 60rem)');
  const isMobile = (): boolean => mobileMq.matches;

  const stageEl = followBarEl.closest<HTMLElement>('.stage');
  let panelOpen = true;
  let panelOpenBeforeChase: boolean | null = null;
  let sheetState: SheetState = 'peek';
  let settingsOpen = false;
  let hasMapError = false;

  function updatePanelUi(): void {
    opsPanelEl.classList.toggle('is-collapsed', !panelOpen);
    btnTogglePanel.classList.toggle('is-active', panelOpen);
    btnTogglePanel.setAttribute('aria-expanded', String(panelOpen));
    btnTogglePanel.textContent = panelOpen ? 'パネル' : 'パネル表示';
  }

  function setSheetState(next: SheetState): void {
    sheetState = next;
    opsPanelEl.dataset.sheet = next;
    sheetHandleEl.setAttribute('aria-expanded', String(next !== 'peek'));
    sheetToggleLabelEl.textContent = next === 'peek' ? 'メニューを開く ▲' : '閉じる ▼';
  }

  attachBottomSheetGestures(
    sheetHandleEl,
    opsPanelEl,
    () => sheetState,
    (next) => setSheetState(next),
    isMobile,
  );

  function showMapError(message: string): void {
    if (hasMapError) return;
    hasMapError = true;
    panelOpen = true;
    updatePanelUi();
    if (isMobile()) setSheetState('half');
    sheetBodyEl.scrollTop = 0;
    sheetBodyEl.prepend(stateBannerEl);
    stateBannerEl.hidden = false;
    stateBannerEl.className = 'state-banner is-error';
    stateBannerEl.textContent = message;
    feedStatusEl.textContent = '地図を表示できません';
    sheetSummaryEl.textContent = '地図を表示できません';
  }

  const accessToken = (import.meta.env.VITE_MAPBOX_ACCESS_TOKEN ?? '').trim();

  const initial = parseShareState(window.location.search);
  let activeDimension: MapDimension = accessToken ? initial.dimension : '2d';
  let liveMode = initial.liveMode;
  let activeView: ViewPresetKey = initial.view;
  let lightMode: LightingMode = initial.light;
  let weatherMode: WeatherMode = initial.weather;
  let buildings3dEnabled = initial.buildings3d;
  let mountains3dEnabled = initial.mountains3d;
  let signalsEnabled = true;
  let trafficEnabled = false;
  let wifiEnabled = true;
  let delayedOnly = false;
  let simSpeed = 10;
  let liveWeather: LiveWeather | null = null;
  let saved3dAngles = {
    pitch: initial.camera?.pitch ?? VIEW_PRESETS[activeView].pitch,
    bearing: initial.camera?.bearing ?? VIEW_PRESETS[activeView].bearing,
  };
  const weatherOverlay = new WeatherOverlay(weatherCanvasEl);

  const dayStartMs = Date.parse('2026-06-08T00:00:00+09:00');
  let simEpochMs =
    initial.simSec !== undefined ? dayStartMs + initial.simSec * 1000 : Date.parse('2026-06-08T08:00:00+09:00');
  let lastTickMs = performance.now();

  let toastTimer: number | null = null;
  function showToast(message: string): void {
    toastEl.textContent = message;
    toastEl.hidden = false;
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
  }

  function dismissHint(): void {
    mapHintEl.hidden = true;
    try {
      window.localStorage.setItem(HINT_STORAGE_KEY, '1');
    } catch {
      // Ignore storage failures in private browsing modes
    }
  }

  try {
    if (window.localStorage.getItem(HINT_STORAGE_KEY) !== '1') {
      mapHintEl.hidden = false;
    }
  } catch {
    mapHintEl.hidden = false;
  }
  btnDismissHint.addEventListener('click', dismissHint);

  function setSettingsOpen(open: boolean): void {
    settingsOpen = open;
    settingsPopoverEl.hidden = !open;
    btnSettings.classList.toggle('is-active', open);
    btnSettings.setAttribute('aria-expanded', String(open));
    if (open && isMobile() && sheetState !== 'peek') {
      setSheetState('peek');
    }
  }

  let dataset: ToyamaDataset;
  let wifiSpots: WifiSpot[] = [];
  const wifiFetchPromise = fetch('/data/wifi.json')
    .then(async (res) => {
      if (!res.ok) return [] as WifiSpot[];
      const json = (await res.json()) as { spots?: WifiSpot[] };
      return Array.isArray(json.spots) ? json.spots : [];
    })
    .catch(() => [] as WifiSpot[]);
  try {
    const res = await fetch('/data/toyama.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    dataset = (await res.json()) as ToyamaDataset;
    wifiSpots = await wifiFetchPromise;
  } catch (err) {
    feedStatusEl.textContent = '路線データの読み込みに失敗しました';
    stateBannerEl.hidden = false;
    stateBannerEl.className = 'state-banner is-error';
    stateBannerEl.textContent = `toyama.jsonを取得できませんでした（${err instanceof Error ? err.message : '不明なエラー'}）。npm run data:build を確認してください。`;
    if (isMobile()) setSheetState('half');
    return;
  }

  const shapeIndex = buildShapeIndex(dataset.shapes);
  const busStops = deriveBusStops(dataset, shapeIndex);
  const tripById = new Map(dataset.trips.map((t) => [t.id, t]));
  const lineByCode = new Map(dataset.lines.map((l) => [l.code, l]));
  const allLineCodes = dataset.lines.map((l) => l.code);
  const initialLines = initial.lines
    ? initial.lines.filter((code) => lineByCode.has(code))
    : [];
  let visibleLines = new Set(initialLines.length > 0 ? initialLines : allLineCodes);

  let rtSnapshot: RtSnapshot | null = null;
  let rtError: string | null = null;
  let selectedId: string | null = null;
  let selectedStation: TransitStation | null = null;
  let selectedWifi: WifiSpot | null = null;
  let followMode: FollowMode = 'none';
  let allActiveVehicles: ActiveVehicle[] = [];
  let displayedVehicles: ActiveVehicle[] = [];

  const lineCountEls = new Map<string, HTMLSpanElement>();
  const lineRowEls = new Map<string, HTMLButtonElement>();
  lineListEl.innerHTML = '';
  for (const line of dataset.lines) {
    const shown = visibleLines.has(line.code);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = shown ? 'line-row' : 'line-row is-hidden';
    btn.setAttribute('aria-pressed', String(shown));
    const rtBadge = line.hasRt ? '<span class="rt-tag">live</span>' : '';
    btn.innerHTML = `
      <span class="line-check" aria-hidden="true">✓</span>
      <span class="line-swatch" data-line="${line.code}"></span>
      <span class="line-info">
        <span class="line-name-row">
          <span class="line-name">${line.name}</span>
          ${rtBadge}
        </span>
        <span class="line-desc">${line.desc}</span>
      </span>
      <span class="num line-count">0</span>
    `;
    const countEl = btn.querySelector('.line-count') as HTMLSpanElement;
    lineCountEls.set(line.code, countEl);
    lineRowEls.set(line.code, btn);
    lineListEl.appendChild(btn);
  }

  let vehicle3dLayer: TramLayer | null = null;
  const vehicle2dLayer = new Vehicle2DLayer();
  const liveTracker = new LiveTracker();
  const followCam = new FollowCamera();
  let enteringFollow = false;
  let applyingFollowCam = false;
  let userZooming = false;
  let lastWheelMs = 0;
  let tripodControlsActive = false;
  let appliedFov = DEFAULT_MAP_FOV;
  let switchingDimension = false;

  type AnyMapHandle = ToyamaMap3DHandle | ToyamaMap2DHandle;
  let mapHandle!: AnyMapHandle;
  let plateauLayer: PlateauLayer | null = null;
  let mapboxRef: typeof mapboxglType | null = null;
  let mapboxAuthErrCtor: (new () => Error) | null = null;

  function setSelectedVehicleOnLayers(id: string | null): void {
    vehicle3dLayer?.setSelected(id);
    vehicle2dLayer.setSelected(id);
  }

  function getSmoothedVehicleState(id: string): { lng: number; lat: number; bearing: number } | null {
    if (activeDimension === '3d') return vehicle3dLayer?.getSmoothedState(id) ?? null;
    return vehicle2dLayer.getSmoothedState(id);
  }

  function openPanelForContext(): void {
    if (isMobile()) {
      setSheetState('half');
    } else if (!panelOpen) {
      panelOpen = true;
      updatePanelUi();
    }
    sheetBodyEl.scrollTop = 0;
  }

  function clearSelection(): void {
    selectedId = null;
    selectedStation = null;
    selectedWifi = null;
    followMode = 'none';
    enteringFollow = false;
    followCam.reset();
    setSelectedVehicleOnLayers(null);
    detailEl.hidden = true;
    stationBoardEl.hidden = true;
    wifiDetailEl.hidden = true;
    updateFollowUi();
  }

  function renderWifiDetail(): void {
    if (!selectedWifi) {
      wifiDetailEl.hidden = true;
      return;
    }
    wifiDetailEl.hidden = false;
    wifiTitleEl.textContent = selectedWifi.name;
    if (selectedWifi.nameEn) {
      wifiTitleEnEl.textContent = selectedWifi.nameEn;
      wifiTitleEnEl.hidden = false;
    } else {
      wifiTitleEnEl.textContent = '';
      wifiTitleEnEl.hidden = true;
    }
    wifiSsidEl.textContent = selectedWifi.ssid || 'TOYAMA Free Wi-Fi';
    wifiAddressEl.textContent = selectedWifi.address || '—';
    if (selectedWifi.url && /^https?:\/\//i.test(selectedWifi.url)) {
      wifiUrlEl.href = selectedWifi.url;
      wifiUrlRowEl.hidden = false;
    } else {
      wifiUrlEl.removeAttribute('href');
      wifiUrlRowEl.hidden = true;
    }
  }

  function selectVehicle(vehicleId: string): void {
    dismissHint();
    setSettingsOpen(false);
    selectedStation = null;
    selectedWifi = null;
    stationBoardEl.hidden = true;
    wifiDetailEl.hidden = true;
    selectedId = vehicleId;
    setSelectedVehicleOnLayers(vehicleId);
    openPanelForContext();
    renderDetail();
    updateFollowUi();
  }

  function selectStation(station: TransitStation): void {
    dismissHint();
    setSettingsOpen(false);
    selectedId = null;
    selectedWifi = null;
    followMode = 'none';
    enteringFollow = false;
    followCam.reset();
    setSelectedVehicleOnLayers(null);
    detailEl.hidden = true;
    wifiDetailEl.hidden = true;
    selectedStation = station;
    updateFollowUi();
    openPanelForContext();
    renderStationBoard(liveMode ? Date.now() : simEpochMs);
  }

  function selectWifi(spot: WifiSpot): void {
    dismissHint();
    setSettingsOpen(false);
    selectedId = null;
    selectedStation = null;
    followMode = 'none';
    enteringFollow = false;
    followCam.reset();
    setSelectedVehicleOnLayers(null);
    detailEl.hidden = true;
    stationBoardEl.hidden = true;
    selectedWifi = spot;
    updateFollowUi();
    openPanelForContext();
    renderWifiDetail();
  }

  function handleEmptyMapClick(): void {
    setSettingsOpen(false);
    searchResultsEl.hidden = true;
    if (followMode === 'none' && (selectedId || selectedStation || selectedWifi)) {
      clearSelection();
      if (isMobile()) setSheetState('peek');
    } else if (isMobile() && sheetState !== 'peek') {
      setSheetState('peek');
    }
  }

  const activePointers = new Map<number, { x: number; y: number }>();
  let prevPinchDist = 0;

  function currentPinchDist(): number {
    if (activePointers.size < 2) return 0;
    const [a, b] = [...activePointers.values()];
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function setTripodMode(enabled: boolean): void {
    const next = enabled && mapHandle?.dimension === '3d';
    if (tripodControlsActive === next) return;
    tripodControlsActive = next;
    activePointers.clear();
    prevPinchDist = 0;
    if (!mapHandle || mapHandle.dimension !== '3d') return;
    const m = mapHandle.map;
    if (next) {
      m.stop();
      m.dragPan.disable();
      m.dragRotate.disable();
      m.scrollZoom.disable();
      m.touchZoomRotate.disable();
      m.touchPitch.disable();
      m.doubleClickZoom.disable();
      m.getCanvas().style.cursor = 'grab';
    } else {
      m.dragPan.enable();
      m.dragRotate.enable();
      m.scrollZoom.enable();
      m.touchZoomRotate.enable();
      m.touchPitch.enable();
      m.doubleClickZoom.enable();
      m.getCanvas().style.cursor = '';
      if (Math.abs(appliedFov - DEFAULT_MAP_FOV) > 0.05) {
        m.setVerticalFieldOfView(DEFAULT_MAP_FOV);
        appliedFov = DEFAULT_MAP_FOV;
      }
    }
  }

  function syncOverheadCamFromMap(): void {
    if (followMode !== 'overhead') return;
    const c = mapHandle.map.getCenter();
    followCam.syncFromCamera({
      lng: c.lng,
      lat: c.lat,
      bearing: mapHandle.map.getBearing(),
    });
  }

  function attachMapInteractions(handle: AnyMapHandle): void {
    const mapContainer: HTMLElement = handle.map.getCanvasContainer();

    if (handle.dimension === '3d') {
      // Tripod-mounted cabin camera gestures: 1-finger/left-drag pans & tilts in place, wheel/pinch/+/- zooms optical lens
      mapContainer.addEventListener('pointerdown', (e) => {
        if (!tripodControlsActive) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        prevPinchDist = currentPinchDist();
        if (e.pointerType === 'mouse') handle.map.getCanvas().style.cursor = 'grabbing';
        try {
          mapContainer.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer capture failures
        }
      });

      mapContainer.addEventListener('pointermove', (e) => {
        if (!tripodControlsActive) return;
        const prev = activePointers.get(e.pointerId);
        if (!prev) return;
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (activePointers.size >= 2) {
          const dist = currentPinchDist();
          if (prevPinchDist > 12 && dist > 12) {
            followCam.zoomFovByFactor(prevPinchDist / dist);
            updateFollowUi();
          }
          prevPinchDist = dist;
        } else if (dx !== 0 || dy !== 0) {
          followCam.panTiltByPixels(dx, dy);
          updateFollowUi();
        }
      });

      const endTripodPointer = (e: PointerEvent): void => {
        if (!activePointers.delete(e.pointerId)) return;
        prevPinchDist = currentPinchDist();
        if (activePointers.size === 0 && tripodControlsActive) {
          handle.map.getCanvas().style.cursor = 'grab';
        }
      };
      mapContainer.addEventListener('pointerup', endTripodPointer);
      mapContainer.addEventListener('pointercancel', endTripodPointer);

      mapContainer.addEventListener('dblclick', (e) => {
        if (!tripodControlsActive) return;
        e.preventDefault();
        followCam.toggleTelephoto();
        updateFollowUi();
      });
    }

    mapContainer.addEventListener(
      'wheel',
      (e) => {
        if (tripodControlsActive && handle.dimension === '3d') {
          e.preventDefault();
          const delta = e.deltaMode === 1 ? e.deltaY * 24 : e.deltaY;
          const factor = Math.exp(Math.max(-240, Math.min(240, delta)) * 0.0018);
          followCam.zoomFovByFactor(factor);
          updateFollowUi();
        } else {
          lastWheelMs = performance.now();
        }
      },
      { passive: false },
    );

    // Overhead follow gesture coexistence (wheel / pinch / +/- zoom stays native)
    const onZoomStart = (e: { originalEvent?: unknown }): void => {
      if (applyingFollowCam || tripodControlsActive) return;
      if (enteringFollow && !e.originalEvent) return;
      enteringFollow = false;
      userZooming = true;
    };
    const onZoomEnd = (): void => {
      if (!userZooming) return;
      userZooming = false;
      syncOverheadCamFromMap();
    };
    const onMoveEnd = (): void => {
      if (!enteringFollow) return;
      enteringFollow = false;
      syncOverheadCamFromMap();
    };
    // Cancel overhead follow on deliberate manual map pan (tripod mode stays bolted to the train)
    const onDragStart = (e: { originalEvent?: unknown }): void => {
      if (followMode !== 'overhead') return;
      const orig = e.originalEvent;
      if (typeof TouchEvent !== 'undefined' && orig instanceof TouchEvent && orig.touches.length > 1) return;
      if (orig instanceof MouseEvent && orig.button !== 0) return;
      if (userZooming) return;
      followMode = 'none';
      enteringFollow = false;
      followCam.reset();
      updateFollowUi();
      showToast('手動操作のため追尾を解除しました');
    };

    if (handle.dimension === '3d') {
      handle.map.on('zoomstart', onZoomStart);
      handle.map.on('zoomend', onZoomEnd);
      handle.map.on('moveend', onMoveEnd);
      handle.map.on('dragstart', onDragStart);
    } else {
      handle.map.on('zoomstart', onZoomStart);
      handle.map.on('zoomend', onZoomEnd);
      handle.map.on('moveend', onMoveEnd);
      handle.map.on('dragstart', onDragStart);
    }
  }

  async function mountMap(
    dim: MapDimension,
    camera?: { lng: number; lat: number; zoom: number; pitch: number; bearing: number },
  ): Promise<AnyMapHandle> {
    const currentTime = getJstParts(liveMode ? Date.now() : simEpochMs);
    const phase = resolveLightingPhase(lightMode, currentTime.secOfDay);

    if (dim === '3d') {
      const mod3d = await import('./map/runtime3d');
      mapboxRef = mod3d.mapboxgl;
      mapboxAuthErrCtor = mod3d.MapboxAuthorizationError;
      const next3dLayer = new mod3d.TramLayer();
      next3dLayer.setSelected(selectedId);
      const handle3d = await mod3d.createToyamaMap(
        mapEl,
        dataset,
        {
          accessToken,
          onAuthorizationError: () => {
            void switchMapDimension('2d', 'Mapbox の認証に失敗したため 2Dマップ（OpenFreeMap）に切り替えました');
          },
          view: activeView,
          camera,
          buildings3d: buildings3dEnabled,
          mountains3d: mountains3dEnabled,
          signalsEnabled,
          trafficEnabled,
          visibleLines,
          lightingPhase: phase,
          busStops,
          wifiSpots,
          wifiEnabled,
        },
        (point) => next3dLayer.vehicleAt(point),
        selectVehicle,
        selectStation,
        handleEmptyMapClick,
        selectWifi,
      );
      const loadedPlateauCities = new Set<string>();
      const nextPlateau = new mod3d.PlateauLayer({
        enabled: buildings3dEnabled,
        onCityLoaded: (cityId) => {
          loadedPlateauCities.add(cityId);
          handle3d.setPlateauClipBounds(
            mod3d.PLATEAU_CITIES.filter((c) => loadedPlateauCities.has(c.id)).map((c) => c.bounds),
          );
        },
      });
      handle3d.map.addLayer(nextPlateau);
      next3dLayer.setRailDiagram(handle3d.railDiagram);
      handle3d.map.addLayer(next3dLayer);
      plateauLayer = nextPlateau;
      vehicle3dLayer = next3dLayer;
      appliedFov = DEFAULT_MAP_FOV;
      attachMapInteractions(handle3d);
      return handle3d;
    }

    const mod2d = await import('./map/runtime2d');
    const handle2d = await mod2d.createToyamaMap2D(
      mapEl,
      dataset,
      {
        view: activeView,
        camera: camera ? { lng: camera.lng, lat: camera.lat, zoom: camera.zoom } : undefined,
        signalsEnabled,
        visibleLines,
        lightingPhase: phase,
        busStops,
        wifiSpots,
        wifiEnabled,
      },
      (point) => vehicle2dLayer.vehicleAt(point),
      selectVehicle,
      selectStation,
      handleEmptyMapClick,
      selectWifi,
    );
    vehicle2dLayer.setSelected(selectedId);
    vehicle2dLayer.setNight(phase === 'night');
    vehicle2dLayer.attach(handle2d.map, handle2d.railDiagram);
    attachMapInteractions(handle2d);
    return handle2d;
  }

  for (const btn of [btnBuildings, btnMountains, btnTraffic]) {
    btn.disabled = activeDimension === '2d';
    btn.title = activeDimension === '2d' ? '3Dモード専用の設定です' : '';
  }
  for (const btn of dimButtons) {
    const match = btn.dataset.dim === activeDimension;
    btn.classList.toggle('is-active', match);
    btn.setAttribute('aria-pressed', String(match));
  }
  btnMobileDim.textContent = activeDimension === '2d' ? '3Dへ' : '2D';

  try {
    mapHandle = await mountMap(activeDimension, initial.camera);
  } catch (error) {
    const isAuthErr = Boolean(mapboxAuthErrCtor && error instanceof mapboxAuthErrCtor);
    if (activeDimension === '3d') {
      try {
        activeDimension = '2d';
        mapEl.innerHTML = '';
        mapHandle = await mountMap('2d', initial.camera);
        showToast(
          isAuthErr
            ? 'Mapbox の認証に失敗したため 2Dマップ（OpenFreeMap）で表示しています'
            : '3D地図の初期化に失敗したため 2Dマップ（OpenFreeMap）で表示しています',
        );
      } catch {
        showMapError(
          isAuthErr
            ? MAPBOX_AUTH_MESSAGE
            : '地図を読み込めませんでした。ネットワーク接続を確認して、再読み込みしてください。',
        );
        return;
      }
    } else {
      showMapError('2D地図（OpenFreeMap）を読み込めませんでした。ネットワーク接続を確認して再読み込みしてください。');
      return;
    }
  }

  // Route Mapbox NavigationControl +/- and compass buttons to tripod optical zoom & front-reset in Window View
  mapEl.addEventListener(
    'click',
    (e) => {
      if (!tripodControlsActive || mapHandle.dimension !== '3d') return;
      const target = e.target as HTMLElement | null;
      const btn = target?.closest('button');
      if (!btn) return;
      if (btn.classList.contains('mapboxgl-ctrl-zoom-in')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        followCam.zoomFovByFactor(0.8);
        updateFollowUi();
      } else if (btn.classList.contains('mapboxgl-ctrl-zoom-out')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        followCam.zoomFovByFactor(1.25);
        updateFollowUi();
      } else if (btn.classList.contains('mapboxgl-ctrl-compass')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const activeVehicle = selectedId ? displayedVehicles.find((v) => v.id === selectedId) : undefined;
        followCam.resetTripodHead(activeVehicle?.vehicleType ?? 'tram');
        updateFollowUi();
      }
    },
    { capture: true },
  );

  function buildCurrentShareUrl(includeCamera: boolean): string {
    const c = mapHandle.map.getCenter();
    return buildShareUrl(window.location.href, {
      dimension: activeDimension,
      liveMode,
      view: activeView,
      light: lightMode,
      weather: weatherMode,
      buildings3d: buildings3dEnabled,
      mountains3d: mountains3dEnabled,
      simSec: liveMode ? undefined : getJstParts(simEpochMs).secOfDay,
      lines: [...visibleLines],
      allLineCodes,
      camera: includeCamera
        ? {
            lng: c.lng,
            lat: c.lat,
            zoom: mapHandle.map.getZoom(),
            pitch: activeDimension === '3d' ? mapHandle.map.getPitch() : 0,
            bearing: activeDimension === '3d' ? mapHandle.map.getBearing() : 0,
          }
        : undefined,
    });
  }

  function syncUrl(): void {
    window.history.replaceState({}, '', buildCurrentShareUrl(false));
  }

  function updateDimensionUi(): void {
    const is2d = activeDimension === '2d';
    for (const btn of dimButtons) {
      const match = btn.dataset.dim === activeDimension;
      btn.classList.toggle('is-active', match);
      btn.setAttribute('aria-pressed', String(match));
    }
    btnMobileDim.textContent = is2d ? '3Dへ' : '2D';
    for (const btn of [btnBuildings, btnMountains, btnTraffic]) {
      btn.disabled = is2d;
      btn.title = is2d ? '3Dモード専用の設定です' : '';
    }
  }

  async function switchMapDimension(nextDim: MapDimension, customToast?: string): Promise<boolean> {
    if (switchingDimension) return false;
    if (nextDim === activeDimension) return true;
    if (nextDim === '3d' && !accessToken) {
      updateDimensionUi();
      showToast('3D表示には Mapbox 公開トークン（VITE_MAPBOX_ACCESS_TOKEN）の設定が必要です');
      return false;
    }

    switchingDimension = true;
    const prevDim = activeDimension;
    const prevCenter = mapHandle.map.getCenter();
    const prevZoom = mapHandle.map.getZoom();
    if (prevDim === '3d') {
      saved3dAngles =
        followMode === 'chase'
          ? { pitch: VIEW_PRESETS[activeView].pitch, bearing: VIEW_PRESETS[activeView].bearing }
          : { pitch: mapHandle.map.getPitch(), bearing: mapHandle.map.getBearing() };
    }
    if (nextDim === '2d' && followMode === 'chase') {
      followMode = selectedId ? 'overhead' : 'none';
      enteringFollow = false;
      followCam.reset();
    }

    setTripodMode(false);
    vehicle2dLayer.detach();
    plateauLayer = null;
    vehicle3dLayer = null;
    mapHandle.destroy();
    mapEl.innerHTML = '';

    activeDimension = nextDim;
    updateDimensionUi();

    const targetCam = {
      lng: prevCenter.lng,
      lat: prevCenter.lat,
      zoom: prevZoom,
      pitch: nextDim === '3d' ? saved3dAngles.pitch : 0,
      bearing: nextDim === '3d' ? saved3dAngles.bearing : 0,
    };

    try {
      mapHandle = await mountMap(nextDim, targetCam);
      updateFollowUi();
      syncUrl();
      showToast(
        customToast ??
          (nextDim === '2d' ? '2Dマップ（OpenFreeMap）に切り替えました' : '3Dマップ（Mapbox）に切り替えました'),
      );
      return true;
    } catch (err) {
      const fallbackDim: MapDimension = nextDim === '3d' ? '2d' : prevDim;
      activeDimension = fallbackDim;
      updateDimensionUi();
      mapEl.innerHTML = '';
      try {
        mapHandle = await mountMap(fallbackDim, targetCam);
      } catch {
        showMapError('地図の再読み込みに失敗しました。ページを再読み込みしてください。');
      }
      updateFollowUi();
      syncUrl();
      showToast(
        mapboxAuthErrCtor && err instanceof mapboxAuthErrCtor
          ? MAPBOX_AUTH_MESSAGE
          : `${nextDim.toUpperCase()}マップへの切り替えに失敗しました`,
      );
      return false;
    } finally {
      switchingDimension = false;
    }
  }

  function updateModeUi(): void {
    const targetMode = liveMode ? 'live' : 'rush';
    for (const btn of modeButtons) {
      const match = btn.dataset.mode === targetMode;
      btn.classList.toggle('is-active', match);
      btn.setAttribute('aria-pressed', String(match));
    }
    btnMobileMode.textContent = liveMode ? 'LIVE' : '時刻再生';
    btnMobileMode.classList.toggle('is-sim', !liveMode);
    timeScrubberEl.hidden = liveMode;
  }

  function setLiveMode(nextLive: boolean): void {
    liveMode = nextLive;
    if (!liveMode) {
      liveTracker.clear();
      if (simSpeed === 0) simSpeed = 10;
      simSliderEl.value = String(Math.floor(getJstParts(simEpochMs).secOfDay));
      updateSpeedButtons();
      openPanelForContext();
      showToast('時刻再生モードに切り替えました');
    } else {
      showToast('リアルタイム表示に戻りました');
      void pollGtfsRt();
    }
    updateModeUi();
    syncUrl();
  }

  function updateViewButtons(): void {
    for (const btn of viewButtons) {
      const match = btn.dataset.view === activeView;
      btn.classList.toggle('is-active', match);
      btn.setAttribute('aria-pressed', String(match));
    }
  }

  function updateLightButtons(): void {
    for (const btn of lightButtons) {
      const match = btn.dataset.light === lightMode;
      btn.classList.toggle('is-active', match);
      btn.setAttribute('aria-pressed', String(match));
    }
  }

  btnMobileDim.addEventListener('click', () => {
    void switchMapDimension(activeDimension === '2d' ? '3d' : '2d');
  });

  function updateWeatherButtons(): void {
    for (const btn of weatherButtons) {
      const match = btn.dataset.weather === weatherMode;
      btn.classList.toggle('is-active', match);
      btn.setAttribute('aria-pressed', String(match));
    }
  }

  async function refreshWeather(): Promise<void> {
    const w = await fetchToyamaWeather();
    if (!w) return;
    liveWeather = w;
    weatherInfoEl.textContent = `富山 ${w.tempC.toFixed(1)}°C ${w.label}`;
  }

  function updateSpeedButtons(): void {
    for (const btn of speedButtons) {
      const match = Number(btn.dataset.speed) === simSpeed;
      btn.classList.toggle('is-active', match);
      btn.setAttribute('aria-pressed', String(match));
    }
    simSpeedEl.textContent = simSpeed === 0 ? '一時停止' : `${simSpeed}倍速`;
  }

  function buildSelectedRouteOverlay(v: ActiveVehicle | null | undefined): SelectedRouteOverlay | null {
    if (!v) return null;
    const trip = tripById.get(v.tripId);
    const shape = trip ? dataset.shapes[trip.shapeId] : undefined;
    const onRails = v.vehicleType === 'tram' || v.vehicleType === 'rail' || v.vehicleType === 'shinkansen';
    const rawCoords = shape?.coords ?? [];
    const coords: [number, number][] = onRails
      ? rawCoords.map((pt) => mapHandle.railDiagram.station([v.line], pt))
      : rawCoords;
    const stops = v.upcomingStops.map((st, idx) => {
      const [lng, lat] = onRails
        ? mapHandle.railDiagram.station([v.line], [st.lng, st.lat])
        : [st.lng, st.lat];
      return { name: st.name, eta: formatHm(st.arrSec), lng, lat, isNext: idx === 0 };
    });
    return { color: v.color, coords, stops };
  }

  function updateFollowUi(): void {
    const isChase = followMode === 'chase';
    const activeVehicle = selectedId ? displayedVehicles.find((v) => v.id === selectedId) : null;
    const chaseActive = isChase && Boolean(activeVehicle);
    stageEl?.classList.toggle('is-chase-mode', chaseActive);
    if (!chaseActive && panelOpenBeforeChase !== null) {
      panelOpen = panelOpenBeforeChase;
      panelOpenBeforeChase = null;
      updatePanelUi();
    }
    vehicle3dLayer?.setChaseMode(isChase);
    mapHandle.setChaseMode(isChase);
    mapHandle.setSelectedRoute(buildSelectedRouteOverlay(activeVehicle));
    setTripodMode(isChase);
    btnFollow.classList.toggle('is-active', followMode === 'overhead');
    btnFollow.setAttribute('aria-pressed', String(followMode === 'overhead'));
    btnChase.classList.toggle('is-active', isChase);
    btnChase.setAttribute('aria-pressed', String(isChase));

    if (followMode !== 'none' && activeVehicle) {
      const lineName = lineByCode.get(activeVehicle.line)?.name ?? activeVehicle.line;
      followSwatchEl.dataset.line = activeVehicle.line;
      if (isChase) {
        const staleTag = activeVehicle.gpsStale ? ' · GPS遅延' : '';
        followLabelEl.textContent = `${lineName} · ${activeVehicle.headsign}${staleTag}`;
        btnFollowSwitch.textContent = '俯瞰へ';
        btnFollowStop.textContent = '降車';
        if (activeVehicle.waitingSignalId) {
          chaseNextLabelEl.textContent = activeVehicle.waitingKind === 'crossing' ? '踏切待ち' : '信号待ち';
          chaseNextStopEl.textContent =
            activeVehicle.waitingSignalName ?? (activeVehicle.waitingKind === 'crossing' ? '踏切' : '交差点信号');
        } else if (activeVehicle.stopped) {
          chaseNextLabelEl.textContent = '停車中';
          chaseNextStopEl.textContent = activeVehicle.currentStop;
        } else {
          chaseNextLabelEl.textContent = 'つぎは';
          chaseNextStopEl.textContent = activeVehicle.nextStop;
        }
        const nextEta = activeVehicle.upcomingStops[0]?.arrSec;
        const delayTxt = activeVehicle.delaySec >= 60 ? ` (+${Math.round(activeVehicle.delaySec / 60)}分)` : '';
        chaseNextEtaEl.textContent = nextEta !== undefined ? `${formatHm(nextEta)}${delayTxt}` : delayTxt.trim();
        btnTripodZoom.textContent = `${followCam.getZoomMultiplier().toFixed(1)}x`;
        const onRails =
          activeVehicle.vehicleType === 'tram' ||
          activeVehicle.vehicleType === 'rail' ||
          activeVehicle.vehicleType === 'shinkansen';
        const chaseStops = activeVehicle.upcomingStops.map((st, idx) => {
          const [lng, lat] = onRails
            ? mapHandle.railDiagram.station([activeVehicle.line], [st.lng, st.lat])
            : [st.lng, st.lat];
          return { name: st.name, eta: formatHm(st.arrSec), lng, lat, isNext: idx === 0 };
        });
        mapHandle.setChaseStops(chaseStops);
        vehicle3dLayer?.setChaseStops(chaseStops);
        const activeSeat = followCam.getActiveSeat();
        for (const btn of seatButtons) {
          const match = btn.dataset.seat === activeSeat;
          btn.classList.toggle('is-active', match);
          btn.setAttribute('aria-pressed', String(match));
        }
        chaseHudEl.hidden = false;
      } else {
        const statusText = activeVehicle.gpsStale
          ? 'GPS遅延'
          : activeVehicle.waitingSignalId
            ? activeVehicle.waitingKind === 'crossing'
              ? '踏切待ち'
              : '信号待ち'
            : activeVehicle.stopped
              ? `${activeVehicle.currentStop} 停車`
              : `次: ${activeVehicle.nextStop}`;
        followLabelEl.textContent = `俯瞰追尾: ${lineName} · ${statusText}`;
        btnFollowSwitch.textContent = '車窓へ';
        btnFollowStop.textContent = '解除';
        chaseHudEl.hidden = true;
        mapHandle.setChaseStops([]);
        vehicle3dLayer?.setChaseStops([]);
      }
      followBarEl.hidden = false;
    } else {
      chaseHudEl.hidden = true;
      followBarEl.hidden = true;
      mapHandle.setChaseStops([]);
      vehicle3dLayer?.setChaseStops([]);
    }
  }

  function renderStationBoard(epochMs: number): void {
    if (!selectedStation) {
      stationBoardEl.hidden = true;
      return;
    }
    stationBoardEl.hidden = false;
    stationKindEl.textContent =
      selectedStation.kind === 'tram' ? '電停' : selectedStation.kind === 'bus' ? 'バス停' : '鉄道駅';
    stationTitleEl.textContent = selectedStation.name;

    const deps = computeStationDepartures({
      dataset,
      lineByCode,
      stationName: selectedStation.name,
      epochMs,
      rt: rtSnapshot,
      liveMode,
      visibleLines,
      limit: 8,
    });

    if (deps.length === 0) {
      stationEmptyEl.hidden = false;
      stationTableEl.hidden = true;
      stationTbodyEl.innerHTML = '';
      return;
    }

    stationEmptyEl.hidden = true;
    stationTableEl.hidden = false;
    stationTbodyEl.innerHTML = deps
      .map((d) => {
        const minText = d.minRemaining <= 0 ? 'まもなく' : `あと${d.minRemaining}分`;
        const delayTag = d.delaySec >= 60 ? ` <span class="delay-badge">+${Math.round(d.delaySec / 60)}分</span>` : '';
        return `
          <tr class="board-row" data-trip-id="${d.tripId}">
            <td>
              <div class="board-dest">
                <span class="line-swatch" data-line="${d.line}"></span>
                <span>${d.headsign}</span>
              </div>
            </td>
            <td class="board-time">
              <span class="board-min">${minText}</span>
              ${formatHm(d.depSec)}${delayTag}
            </td>
          </tr>
        `;
      })
      .join('');

    for (const row of stationTbodyEl.querySelectorAll<HTMLTableRowElement>('tr[data-trip-id]')) {
      row.addEventListener('click', () => {
        const tid = row.dataset.tripId;
        const match = allActiveVehicles.find((v) => v.tripId === tid);
        if (match) {
          selectVehicle(match.id);
          mapHandle.flyToPoint(match.lng, match.lat, 15.2);
        } else {
          showToast('この便は発車前のため地図上にまだありません');
        }
      });
    }
  }

  function renderDetail(): void {
    const v = displayedVehicles.find((item) => item.id === selectedId);
    if (!v) {
      detailEl.hidden = true;
      if (followMode !== 'none') {
        followMode = 'none';
        enteringFollow = false;
        followCam.reset();
        showToast('運行終了のため追尾を終了しました');
      }
      updateFollowUi();
      return;
    }
    detailEl.hidden = false;
    detailSwatchEl.dataset.line = v.line;
    detailTitleEl.textContent = lineByCode.get(v.line)?.name ?? v.line;
    detailHeadsignEl.textContent = v.headsign;
    detailStopsEl.textContent =
      v.stopped && !v.waitingSignalId ? `${v.currentStop} 停車中` : `${v.currentStop} → ${v.nextStop}`;

    const waitLabel = v.waitingKind === 'crossing' ? '踏切待ち' : '信号待ち';
    const signalTag = v.waitingSignalId
      ? `<span class="signal-badge">${waitLabel}（${v.waitingSignalName ?? (v.waitingKind === 'crossing' ? '踏切' : '交差点')}）</span>`
      : '';
    if (v.delaySec >= 60) {
      const min = Math.round(v.delaySec / 60);
      detailDelayEl.innerHTML = `${signalTag}<span class="delay-badge">+${min}分遅れ</span>`;
    } else if (signalTag) {
      detailDelayEl.innerHTML = `${signalTag}定刻どおり`;
    } else {
      detailDelayEl.textContent = '定刻どおり';
    }

    if (v.source === 'live') {
      const ageText = typeof v.gpsAgeSec === 'number' ? `・${v.gpsAgeSec}秒前` : '';
      const stateText = v.gpsStale
        ? '通信遅延'
        : v.waitingSignalId
          ? v.waitingKind === 'crossing'
            ? '踏切待ち'
            : '信号待ち'
          : v.stopped
            ? '実測停車'
            : '推定走行';
      detailSourceEl.textContent = `GTFS-RT GPS（${v.vehicleLabel || '実測'}${ageText} / ${stateText}）`;
    } else if (v.source === 'gtfs-schedule') {
      detailSourceEl.textContent = '時刻表補間（GTFS-JP）';
    } else {
      detailSourceEl.textContent = '運行ダイヤ推計（OSM軌道）';
    }

    if (v.upcomingStops.length > 0) {
      detailUpcomingEl.hidden = false;
      detailUpcomingBodyEl.innerHTML = v.upcomingStops
        .map((st) => `<tr><td>${st.name}</td><td>${formatHm(st.arrSec)}</td></tr>`)
        .join('');
    } else {
      detailUpcomingEl.hidden = true;
      detailUpcomingBodyEl.innerHTML = '';
    }
  }

  interface SearchHit {
    label: string;
    meta: string;
    onPick: () => void;
  }

  function buildSearchHits(query: string): SearchHit[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits: SearchHit[] = [];

    for (const st of dataset.stations) {
      if (st.name.toLowerCase().includes(q)) {
        hits.push({
          label: st.name,
          meta: st.kind === 'tram' ? '電停' : '鉄道駅',
          onPick: () => {
            mapHandle.flyToPoint(st.lng, st.lat, st.kind === 'tram' ? 15.2 : 13.8);
            selectStation(st);
          },
        });
      }
      if (hits.length >= 5) break;
    }

    for (const stop of busStops) {
      if (hits.length >= 7) break;
      if (stop.name.toLowerCase().includes(q)) {
        hits.push({
          label: stop.name,
          meta: 'バス停',
          onPick: () => {
            mapHandle.flyToPoint(stop.lng, stop.lat, 15.4);
            selectStation(stop);
          },
        });
      }
    }

    for (const line of dataset.lines) {
      if (hits.length >= 8) break;
      if (line.name.toLowerCase().includes(q) || line.desc.toLowerCase().includes(q)) {
        hits.push({
          label: line.name,
          meta: '路線',
          onPick: () => {
            const next = new Set(visibleLines);
            next.add(line.code);
            applyVisibleLines(next);
            const tracks = dataset.lineTracks[line.code];
            if (tracks && tracks.length > 0 && tracks[0].length > 0) {
              const mid = tracks[0][Math.floor(tracks[0].length / 2)];
              mapHandle.flyToPoint(mid[0], mid[1], line.vehicleType === 'tram' ? 14.4 : 12.2);
            }
            if (isMobile()) setSheetState('peek');
            showToast(`${line.name}を表示しました`);
          },
        });
      }
    }

    const isWifiKeyword = q === 'wifi' || q === 'wi-fi' || q === 'ワイファイ' || q === 'わいふぁい';
    let wifiAdded = 0;
    for (const spot of wifiSpots) {
      if (hits.length >= 10 || wifiAdded >= 3) break;
      const matches =
        isWifiKeyword ||
        spot.name.toLowerCase().includes(q) ||
        (spot.nameEn?.toLowerCase().includes(q) ?? false) ||
        spot.address.toLowerCase().includes(q) ||
        spot.ssid.toLowerCase().includes(q);
      if (matches) {
        wifiAdded++;
        hits.push({
          label: spot.name,
          meta: 'Wi-Fi',
          onPick: () => {
            if (!wifiEnabled) {
              wifiEnabled = true;
              btnWifi.classList.add('is-active');
              btnWifi.setAttribute('aria-pressed', 'true');
              mapHandle.setWifiEnabled(true);
            }
            mapHandle.flyToPoint(spot.lng, spot.lat, 16.8);
            selectWifi(spot);
          },
        });
      }
    }
    return hits;
  }

  let currentHits: SearchHit[] = [];
  function clearSearch(): void {
    searchInputEl.value = '';
    btnClearSearch.hidden = true;
    searchResultsEl.hidden = true;
    searchResultsEl.innerHTML = '';
    currentHits = [];
  }

  function renderSearchResults(): void {
    const hasText = searchInputEl.value.trim().length > 0;
    btnClearSearch.hidden = !hasText;
    currentHits = buildSearchHits(searchInputEl.value);
    if (currentHits.length === 0) {
      searchResultsEl.hidden = true;
      searchResultsEl.innerHTML = '';
      return;
    }
    searchResultsEl.hidden = false;
    searchResultsEl.innerHTML = '';
    for (const hit of currentHits) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'search-item';
      btn.setAttribute('role', 'option');
      btn.innerHTML = `<span>${hit.label}</span><span class="search-item-meta">${hit.meta}</span>`;
      btn.addEventListener('click', () => {
        hit.onPick();
        clearSearch();
      });
      searchResultsEl.appendChild(btn);
    }
  }

  searchInputEl.addEventListener('focus', () => {
    setSettingsOpen(false);
    if (isMobile() && sheetState === 'peek') setSheetState('half');
  });
  searchInputEl.addEventListener('input', renderSearchResults);
  btnClearSearch.addEventListener('pointerdown', (e) => {
    e.preventDefault();
  });
  btnClearSearch.addEventListener('click', () => {
    clearSearch();
    searchInputEl.focus();
  });
  searchInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && currentHits.length > 0) {
      e.preventDefault();
      currentHits[0].onPick();
      clearSearch();
    } else if (e.key === 'Escape') {
      clearSearch();
      searchInputEl.blur();
    }
  });

  let pollTimerId: number | null = null;
  let clockOffsetMs = 0;
  let lastFeedTimeMs = 0;
  let estimatedFeedPeriodMs = 20_000;

  function scheduleNextPoll(hadFreshUpdate: boolean): void {
    if (pollTimerId !== null) {
      window.clearTimeout(pollTimerId);
      pollTimerId = null;
    }
    if (!liveMode) return;
    const delayMs = computeNextPollDelayMs({
      lastFeedTimeMs,
      estimatedPeriodMs: estimatedFeedPeriodMs,
      serverNowMs: Date.now() + clockOffsetMs,
      hadFreshUpdate,
    });
    pollTimerId = window.setTimeout(() => {
      pollTimerId = null;
      void pollGtfsRt();
    }, delayMs);
  }

  async function pollGtfsRt(manual = false): Promise<void> {
    if (!liveMode) return;
    if (manual) feedStatusEl.textContent = 'GTFS-RTを取得しています';
    const reqStart = Date.now();
    let hadFreshUpdate = false;
    try {
      const res = await fetch('/api/gtfs-rt');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const snap = (await res.json()) as RtSnapshot;
      const reqEnd = Date.now();
      if (snap.fetchedAt > 0 && reqEnd - reqStart < 5_000) {
        const rawOffset = snap.fetchedAt - (reqStart + reqEnd) / 2;
        // Ignore small (<3s) jitter caused by edge cache age; compensate real device clock skew
        clockOffsetMs = Math.abs(rawOffset) > 3_000 ? rawOffset : 0;
      }
      // Ignore out-of-order cached snapshots older than the feed we already hold
      if (rtSnapshot && snap.feedTimestamp > 0 && rtSnapshot.feedTimestamp > 0 && snap.feedTimestamp < rtSnapshot.feedTimestamp) {
        if (manual) showToast('最新データを表示中です');
        return;
      }
      const feedMs = snap.feedTimestamp > 0 ? snap.feedTimestamp * 1000 : snap.fetchedAt;
      hadFreshUpdate = feedMs > lastFeedTimeMs;
      if (hadFreshUpdate) {
        const delta = lastFeedTimeMs > 0 ? feedMs - lastFeedTimeMs : 0;
        if (delta >= 10_000 && delta <= 35_000) {
          estimatedFeedPeriodMs = Math.round(estimatedFeedPeriodMs * 0.6 + delta * 0.4);
        }
        lastFeedTimeMs = feedMs;
      }
      rtSnapshot = snap;
      rtError = null;
      const synced = formatClock(getJstParts(feedMs).secOfDay);
      const ageSec = Math.max(0, Math.round((Date.now() + clockOffsetMs - feedMs) / 1000));
      feedStatusEl.textContent = `GTFS-RT GPS ${synced}（${ageSec}秒前）`;
      if (manual) showToast('最新の運行データを取得しました');
    } catch (err) {
      rtError = err instanceof Error ? err.message : '接続エラー';
      feedStatusEl.textContent = 'GTFS-RT取得失敗（時刻表で補間中）';
      if (manual) showToast('リアルタイム取得に失敗しました');
    } finally {
      scheduleNextPoll(hadFreshUpdate);
    }
  }

  for (const btn of modeButtons) {
    btn.addEventListener('click', () => {
      setLiveMode(btn.dataset.mode === 'live');
    });
  }

  btnMobileMode.addEventListener('click', () => {
    setLiveMode(!liveMode);
  });

  for (const btn of simPresetButtons) {
    btn.addEventListener('click', () => {
      const sec = Number(btn.dataset.simSec);
      simEpochMs = dayStartMs + sec * 1000;
      simSliderEl.value = String(sec);
      showToast(`${btn.textContent?.trim() ?? ''} に移動しました`);
      syncUrl();
    });
  }

  simSliderEl.addEventListener('input', () => {
    const sec = Number(simSliderEl.value);
    simEpochMs = dayStartMs + sec * 1000;
  });

  for (const btn of speedButtons) {
    btn.addEventListener('click', () => {
      simSpeed = Number(btn.dataset.speed);
      updateSpeedButtons();
    });
  }

  for (const btn of viewButtons) {
    btn.addEventListener('click', () => {
      const key = btn.dataset.view as ViewPresetKey;
      activeView = key;
      followMode = 'none';
      enteringFollow = false;
      followCam.reset();
      updateFollowUi();
      updateViewButtons();
      mapHandle.flyToPreset(key);
      if (isMobile()) setSheetState('peek');
      syncUrl();
    });
  }

  for (const btn of dimButtons) {
    btn.addEventListener('click', () => {
      const nextDim = btn.dataset.dim as MapDimension;
      void switchMapDimension(nextDim);
    });
  }

  for (const btn of lightButtons) {
    btn.addEventListener('click', () => {
      lightMode = btn.dataset.light as LightingMode;
      updateLightButtons();
      syncUrl();
    });
  }

  btnBuildings.addEventListener('click', () => {
    buildings3dEnabled = !buildings3dEnabled;
    btnBuildings.classList.toggle('is-active', buildings3dEnabled);
    btnBuildings.setAttribute('aria-pressed', String(buildings3dEnabled));
    mapHandle.setBuildings3dEnabled(buildings3dEnabled);
    plateauLayer?.setEnabled(buildings3dEnabled);
    syncUrl();
  });

  btnMountains.addEventListener('click', () => {
    mountains3dEnabled = !mountains3dEnabled;
    btnMountains.classList.toggle('is-active', mountains3dEnabled);
    btnMountains.setAttribute('aria-pressed', String(mountains3dEnabled));
    mapHandle.setMountains3dEnabled(mountains3dEnabled);
    syncUrl();
  });

  btnSignals.addEventListener('click', () => {
    signalsEnabled = !signalsEnabled;
    btnSignals.classList.toggle('is-active', signalsEnabled);
    btnSignals.setAttribute('aria-pressed', String(signalsEnabled));
    mapHandle.setSignalsEnabled(signalsEnabled);
  });

  btnTraffic.addEventListener('click', () => {
    trafficEnabled = !trafficEnabled;
    btnTraffic.classList.toggle('is-active', trafficEnabled);
    btnTraffic.setAttribute('aria-pressed', String(trafficEnabled));
    mapHandle.setTrafficEnabled(trafficEnabled);
    showToast(trafficEnabled ? '渋滞情報を表示しました（緑:順調・黄:混雑・赤:渋滞）' : '渋滞情報を非表示にしました');
  });

  btnWifi.addEventListener('click', () => {
    wifiEnabled = !wifiEnabled;
    btnWifi.classList.toggle('is-active', wifiEnabled);
    btnWifi.setAttribute('aria-pressed', String(wifiEnabled));
    mapHandle.setWifiEnabled(wifiEnabled);
    showToast(
      wifiEnabled ? `Free Wi-Fiスポットを表示しました（${wifiSpots.length}件）` : 'Free Wi-Fiスポットを非表示にしました',
    );
  });

  btnSettings.addEventListener('click', () => {
    setSettingsOpen(!settingsOpen);
  });

  btnCloseSettings.addEventListener('click', () => {
    setSettingsOpen(false);
  });

  btnTogglePanel.addEventListener('click', () => {
    panelOpenBeforeChase = null;
    panelOpen = !panelOpen;
    updatePanelUi();
  });

  btnShare.addEventListener('click', async () => {
    const shareUrl = buildCurrentShareUrl(true);
    window.history.replaceState({}, '', shareUrl);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        showToast('現在の視点URLをコピーしました');
      } else {
        showToast('アドレスバーのURLを更新しました');
      }
    } catch {
      showToast('アドレスバーのURLを更新しました');
    }
    setSettingsOpen(false);
  });

  for (const btn of weatherButtons) {
    btn.addEventListener('click', () => {
      weatherMode = btn.dataset.weather as WeatherMode;
      updateWeatherButtons();
      syncUrl();
    });
  }

  btnRefresh.addEventListener('click', () => {
    void pollGtfsRt(true);
  });

  btnDelayedOnly.addEventListener('click', () => {
    delayedOnly = !delayedOnly;
    btnDelayedOnly.classList.toggle('is-active', delayedOnly);
    btnDelayedOnly.setAttribute('aria-pressed', String(delayedOnly));
    showToast(delayedOnly ? '3分以上遅延の車両のみ表示します' : '全車両を表示します');
  });

  function applyVisibleLines(next: Set<string>): void {
    visibleLines = next;
    for (const [code, rowBtn] of lineRowEls.entries()) {
      const shown = visibleLines.has(code);
      rowBtn.classList.toggle('is-hidden', !shown);
      rowBtn.setAttribute('aria-pressed', String(shown));
    }
    mapHandle.setLineFilter(visibleLines);
    syncUrl();
  }

  for (const [code, rowBtn] of lineRowEls.entries()) {
    rowBtn.addEventListener('click', () => {
      applyVisibleLines(toggleLineVisibility(visibleLines, allLineCodes, code));
    });
  }

  btnAllLines.addEventListener('click', () => {
    delayedOnly = false;
    btnDelayedOnly.classList.remove('is-active');
    btnDelayedOnly.setAttribute('aria-pressed', 'false');
    applyVisibleLines(new Set(allLineCodes));
    showToast('すべての路線を表示しました');
  });

  async function startFollow(mode: Exclude<FollowMode, 'none'>): Promise<void> {
    if (!selectedId) return;
    if (mode === 'chase' && activeDimension === '2d') {
      if (!accessToken) {
        showToast('車窓ビュー（3D）には Mapbox 公開トークン（VITE_MAPBOX_ACCESS_TOKEN）の設定が必要です');
        return;
      }
      const switched = await switchMapDimension('3d');
      if (!switched) return;
      followMode = 'none';
    }
    followMode = followMode === mode ? 'none' : mode;
    followCam.reset();
    enteringFollow = false;
    updateFollowUi();
    if (followMode === 'none') {
      showToast('追尾を解除しました');
      return;
    }
    const s = getSmoothedVehicleState(selectedId);
    const activeVehicle = displayedVehicles.find((v) => v.id === selectedId);
    if (followMode === 'chase' && mapHandle.dimension === '3d') {
      const free = mapHandle.map.getFreeCameraOptions();
      const pos = free.position;
      const ll = pos ? pos.toLngLat() : mapHandle.map.getCenter();
      followCam.configureCab(activeVehicle?.vehicleType ?? 'tram');
      followCam.syncFromCamera({
        lng: ll.lng,
        lat: ll.lat,
        altitudeMeters: pos ? pos.toAltitude() : undefined,
        pitch: mapHandle.map.getPitch(),
        bearing: mapHandle.map.getBearing(),
        fov: appliedFov,
      });
      if (!isMobile() && panelOpen) {
        panelOpenBeforeChase = true;
        panelOpen = false;
        updatePanelUi();
      }
      updateFollowUi();
      showToast('車内三脚カメラに乗車（ドラッグで首振り・ホイール/ピンチで光学ズーム）');
    } else {
      if (s) {
        enteringFollow = true;
        if (mapHandle.dimension === '3d') {
          mapHandle.map.flyTo({
            center: [s.lng, s.lat],
            zoom: 14.8,
            pitch: 48,
            duration: 600,
          });
        } else {
          mapHandle.map.flyTo({
            center: [s.lng, s.lat],
            zoom: Math.max(mapHandle.map.getZoom(), 14.4),
            pitch: 0,
            bearing: 0,
            duration: 600,
          });
        }
      }
      showToast('俯瞰追尾を開始しました');
    }
    if (isMobile()) setSheetState('peek');
  }

  btnFollow.addEventListener('click', () => {
    void startFollow('overhead');
  });
  btnChase.addEventListener('click', () => {
    void startFollow('chase');
  });

  for (const btn of seatButtons) {
    btn.addEventListener('click', () => {
      if (followMode !== 'chase' || !selectedId) return;
      const seat = btn.dataset.seat as WindowSeat;
      followCam.setBearingOffset(WINDOW_SEAT_OFFSETS[seat]);
      updateFollowUi();
    });
  }

  btnTripodZoom.addEventListener('click', () => {
    if (followMode !== 'chase' || !selectedId) return;
    const activeVehicle = displayedVehicles.find((v) => v.id === selectedId);
    followCam.resetTripodHead(activeVehicle?.vehicleType ?? 'tram');
    updateFollowUi();
  });

  btnFollowSwitch.addEventListener('click', () => {
    if (followMode === 'chase') void startFollow('overhead');
    else void startFollow('chase');
  });

  btnFollowStop.addEventListener('click', () => {
    const wasChase = followMode === 'chase';
    followMode = 'none';
    enteringFollow = false;
    followCam.reset();
    updateFollowUi();
    showToast(wasChase ? '車窓ビューから降車しました' : '追尾を解除しました');
  });

  btnCloseDetail.addEventListener('click', () => {
    clearSelection();
    if (isMobile()) setSheetState('peek');
  });

  btnCloseStation.addEventListener('click', () => {
    selectedStation = null;
    stationBoardEl.hidden = true;
    if (isMobile()) setSheetState('peek');
  });

  btnCloseWifi.addEventListener('click', () => {
    selectedWifi = null;
    wifiDetailEl.hidden = true;
    if (isMobile()) setSheetState('peek');
  });

  // Global keyboard shortcuts & click-outside dismissal
  document.addEventListener('keydown', (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
      e.preventDefault();
      if (!isMobile() && !panelOpen) {
        panelOpen = true;
        updatePanelUi();
      }
      searchInputEl.focus();
    } else if (e.key === 'Escape') {
      if (settingsOpen) {
        setSettingsOpen(false);
      } else if (!searchResultsEl.hidden) {
        clearSearch();
      } else if (selectedId || selectedStation || selectedWifi) {
        clearSelection();
        if (isMobile()) setSheetState('peek');
      }
    }
  });

  document.addEventListener('pointerdown', (e) => {
    const target = e.target as Node | null;
    if (!target) return;
    if (settingsOpen && !settingsPopoverEl.contains(target) && !btnSettings.contains(target)) {
      setSettingsOpen(false);
    }
    if (
      !searchResultsEl.hidden &&
      !searchResultsEl.contains(target) &&
      target !== searchInputEl &&
      !btnClearSearch.contains(target)
    ) {
      searchResultsEl.hidden = true;
    }
  });

  function updateServiceBanner(): void {
    if (hasMapError) return;
    if (liveMode && rtError) {
      stateBannerEl.hidden = false;
      stateBannerEl.className = 'state-banner is-error';
      stateBannerEl.textContent = `リアルタイム配信へ接続できません（${rtError}）。時刻表ベースで表示しています。`;
    } else if (delayedOnly && displayedVehicles.length === 0) {
      stateBannerEl.hidden = false;
      stateBannerEl.className = 'state-banner';
      stateBannerEl.textContent = '現在3分以上遅れている車両はありません。「遅延のみ」を解除すると全車両を表示します。';
    } else if (displayedVehicles.length === 0) {
      stateBannerEl.hidden = false;
      stateBannerEl.className = 'state-banner';
      stateBannerEl.textContent =
        '現在表示中の系統で運行している車両はありません。営業時間外の場合は「時刻再生」で運行の様子を確認できます。';
    } else {
      stateBannerEl.hidden = true;
    }
  }

  btnBuildings.classList.toggle('is-active', buildings3dEnabled);
  btnBuildings.setAttribute('aria-pressed', String(buildings3dEnabled));
  btnMountains.classList.toggle('is-active', mountains3dEnabled);
  btnMountains.setAttribute('aria-pressed', String(mountains3dEnabled));
  setSheetState('peek');
  updatePanelUi();
  updateDimensionUi();
  updateModeUi();
  updateViewButtons();
  updateLightButtons();
  updateWeatherButtons();
  updateSpeedButtons();
  updateFollowUi();
  void pollGtfsRt();
  void refreshWeather();
  window.setInterval(() => void refreshWeather(), 600_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && liveMode) {
      void pollGtfsRt();
    }
  });

  let lastUiUpdateMs = 0;
  let lastBoardUpdateMs = 0;
  function frame(nowMs: number): void {
    const dtSec = Math.min(0.2, Math.max(0, (nowMs - lastTickMs) / 1000));
    lastTickMs = nowMs;

    if (!liveMode && simSpeed > 0) {
      simEpochMs += dtSec * 1000 * simSpeed;
      const sec = getJstParts(simEpochMs).secOfDay;
      if (sec > 84600 || sec < 19800) {
        simEpochMs = Date.parse('2026-06-08T05:30:00+09:00');
      }
    }

    const epochMs = liveMode ? Date.now() + clockOffsetMs : simEpochMs;
    const parts = getJstParts(epochMs);
    const phase = resolveLightingPhase(lightMode, parts.secOfDay);

    allActiveVehicles = computeActiveVehicles({
      dataset,
      shapeIndex,
      tripById,
      lineByCode,
      epochMs,
      rt: rtSnapshot,
      liveMode,
      visibleLines,
      liveTracker: liveMode ? liveTracker : undefined,
    });
    if (liveMode) liveTracker.prune(epochMs);

    displayedVehicles = delayedOnly
      ? allActiveVehicles.filter((v) => v.delaySec >= DELAY_THRESHOLD_SEC)
      : allActiveVehicles;

    const resolvedWeather = weatherMode === 'auto' ? (liveWeather?.effect ?? 'clear') : weatherMode;
    weatherOverlay.setState(resolvedWeather, phase === 'night');
    weatherOverlay.tick(dtSec);

    document.documentElement.dataset.theme = phase === 'night' ? 'night' : 'platform';

    if (switchingDimension) {
      requestAnimationFrame(frame);
      return;
    }

    if (mapHandle.dimension === '3d') {
      plateauLayer?.setLighting(phase, parts.secOfDay);
      vehicle3dLayer?.setLighting(phase, parts.secOfDay);
      vehicle3dLayer?.setVehicles(displayedVehicles);
      mapHandle.setLighting(phase);
      mapHandle.map.triggerRepaint();
    } else {
      vehicle2dLayer.setNight(phase === 'night');
      vehicle2dLayer.setVehicles(displayedVehicles);
      vehicle2dLayer.tick(dtSec);
      mapHandle.setLighting(phase);
    }

    const pauseOverhead =
      followMode === 'overhead' && (enteringFollow || userZooming || nowMs - lastWheelMs < 220);

    if (followMode !== 'none' && selectedId && !pauseOverhead) {
      const s = getSmoothedVehicleState(selectedId);
      if (s) {
        const activeVehicle = displayedVehicles.find((v) => v.id === selectedId);
        const groundElev =
          followMode === 'chase' && mapHandle.dimension === '3d'
            ? (mapHandle.map.queryTerrainElevation([s.lng, s.lat], { exaggerated: true }) ?? 0)
            : 0;
        const nextCam = followCam.step({
          mode: followMode,
          vehicleLng: s.lng,
          vehicleLat: s.lat,
          vehicleBearing: s.bearing,
          vehicleAltitudeMeters: activeVehicle?.altitudeMeters ?? 0,
          groundElevationMeters: groundElev,
          dtSec,
        });
        applyingFollowCam = true;
        try {
          if (nextCam.kind === 'first-person' && mapHandle.dimension === '3d' && mapboxRef) {
            if (Math.abs(nextCam.fov - appliedFov) > 0.05) {
              mapHandle.map.setVerticalFieldOfView(nextCam.fov);
              appliedFov = nextCam.fov;
            }
            const free = mapHandle.map.getFreeCameraOptions();
            free.position = mapboxRef.MercatorCoordinate.fromLngLat(nextCam.position, nextCam.altitudeMeters);
            free.setPitchBearing(nextCam.pitch, nextCam.bearing);
            mapHandle.map.setFreeCameraOptions(free);
          } else if (nextCam.kind === 'overhead') {
            if (mapHandle.dimension === '3d') {
              mapHandle.map.jumpTo({ center: nextCam.center });
            } else {
              mapHandle.map.jumpTo({ center: nextCam.center });
            }
          }
        } finally {
          applyingFollowCam = false;
        }
      }
    }

    if (nowMs - lastUiUpdateMs >= 250) {
      lastUiUpdateMs = nowMs;
      const dayLabel = getDayLabelJst(epochMs, dataset.calendars);
      clockTimeEl.textContent = formatClock(parts.secOfDay);
      clockServiceEl.textContent = `${dayLabel} JST`;
      if (!liveMode) simSliderEl.value = String(Math.floor(parts.secOfDay));

      const liveTotal = allActiveVehicles.filter((v) => v.source === 'live').length;
      const delayedTotal = allActiveVehicles.filter((v) => v.delaySec >= DELAY_THRESHOLD_SEC).length;
      activeCountEl.textContent = String(displayedVehicles.length);
      liveCountEl.textContent = liveMode ? String(liveTotal) : '0';
      delayedCountEl.textContent = String(delayedTotal);
      sheetSummaryEl.textContent = liveMode
        ? `運行 ${displayedVehicles.length}台 · GPS ${liveTotal} · 遅延 ${delayedTotal}`
        : `時刻再生 ${displayedVehicles.length}台 · ${formatHm(parts.secOfDay)}`;

      if (!liveMode) {
        feedStatusEl.textContent = simSpeed === 0 ? '時刻表シミュレーション一時停止' : '時刻表シミュレーション中';
      } else if (rtSnapshot && !rtError) {
        const feedMs = rtSnapshot.feedTimestamp > 0 ? rtSnapshot.feedTimestamp * 1000 : rtSnapshot.fetchedAt;
        const synced = formatClock(getJstParts(feedMs).secOfDay);
        const ageSec = Math.max(0, Math.round((epochMs - feedMs) / 1000));
        feedStatusEl.textContent = `GTFS-RT GPS ${synced}（${ageSec}秒前）`;
      }

      const counts = new Map<string, number>();
      for (const v of displayedVehicles) counts.set(v.line, (counts.get(v.line) ?? 0) + 1);
      for (const [code, el] of lineCountEls.entries()) {
        el.textContent = String(counts.get(code) ?? 0);
      }

      const waitingSignals = new Set<string>();
      for (const v of displayedVehicles) {
        if (v.waitingSignalId) waitingSignals.add(v.waitingSignalId);
      }
      mapHandle.setWaitingSignals(waitingSignals);

      updateServiceBanner();

      if (selectedId) {
        renderDetail();
        updateFollowUi();
      }
      if (selectedStation && nowMs - lastBoardUpdateMs >= 2000) {
        lastBoardUpdateMs = nowMs;
        renderStationBoard(epochMs);
      }
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

void boot();
