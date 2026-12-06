import 'maplibre-gl/dist/maplibre-gl.css';
import { createToyamaMap, type ViewPresetKey } from './map/createMap';
import { resolveLightingPhase, type LightingMode } from './map/lighting';
import { TramLayer } from './render/TramLayer';
import {
  fetchToyamaWeather,
  WeatherOverlay,
  type LiveWeather,
  type WeatherMode,
} from './render/WeatherOverlay';
import { buildShareUrl, parseShareState } from './ui/shareState';
import type { RtSnapshot } from './transit/decodeGtfsRt';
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

const POLL_MS = 15_000;
const DELAY_THRESHOLD_SEC = 180;
type FollowMode = 'none' | 'overhead' | 'chase';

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
  const searchResultsEl = getEl<HTMLDivElement>('search-results');
  const lineListEl = getEl<HTMLDivElement>('line-list');
  const stateBannerEl = getEl<HTMLElement>('state-banner');
  const timeScrubberEl = getEl<HTMLElement>('time-scrubber');
  const simSliderEl = getEl<HTMLInputElement>('sim-slider');
  const simSpeedEl = getEl<HTMLSpanElement>('sim-speed');
  const btnLive = getEl<HTMLButtonElement>('btn-live');
  const btnRush = getEl<HTMLButtonElement>('btn-rush');
  const btnBuildings = getEl<HTMLButtonElement>('btn-buildings');
  const btnMountains = getEl<HTMLButtonElement>('btn-mountains');
  const btnShare = getEl<HTMLButtonElement>('btn-share');
  const btnInstall = getEl<HTMLButtonElement>('btn-install');
  const btnTogglePanel = getEl<HTMLButtonElement>('btn-toggle-panel');
  registerPwa(btnInstall);
  const opsPanelEl = getEl<HTMLElement>('ops-panel');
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
  const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];
  const lightButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-light]')];
  const speedButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-speed]')];
  const weatherButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-weather]')];

  const initial = parseShareState(window.location.search);
  let liveMode = initial.liveMode;
  let activeView: ViewPresetKey = initial.view;
  let lightMode: LightingMode = initial.light;
  let weatherMode: WeatherMode = initial.weather;
  let buildings3dEnabled = initial.buildings3d;
  let mountains3dEnabled = initial.mountains3d;
  let panelOpen = !window.matchMedia('(max-width: 60rem)').matches;
  let delayedOnly = false;
  let simSpeed = 10;
  let liveWeather: LiveWeather | null = null;
  const weatherOverlay = new WeatherOverlay(weatherCanvasEl);

  const dayStartMs = Date.parse('2026-06-08T00:00:00+09:00');
  let simEpochMs = initial.simSec !== undefined ? dayStartMs + initial.simSec * 1000 : Date.parse('2026-06-08T08:00:00+09:00');
  let lastTickMs = performance.now();

  let dataset: ToyamaDataset;
  try {
    const res = await fetch('/data/toyama.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    dataset = (await res.json()) as ToyamaDataset;
  } catch (err) {
    feedStatusEl.textContent = '路線データの読み込みに失敗しました';
    stateBannerEl.hidden = false;
    stateBannerEl.className = 'state-banner is-error';
    stateBannerEl.textContent = `toyama.jsonを取得できませんでした（${err instanceof Error ? err.message : '不明なエラー'}）。npm run data:build を確認してください。`;
    return;
  }

  const shapeIndex = buildShapeIndex(dataset.shapes);
  const tripById = new Map(dataset.trips.map((t) => [t.id, t]));
  const lineByCode = new Map(dataset.lines.map((l) => [l.code, l]));
  const visibleLines = new Set(dataset.lines.map((l) => l.code));

  let rtSnapshot: RtSnapshot | null = null;
  let rtError: string | null = null;
  let selectedId: string | null = null;
  let selectedStation: TransitStation | null = null;
  let followMode: FollowMode = 'none';
  let allActiveVehicles: ActiveVehicle[] = [];
  let displayedVehicles: ActiveVehicle[] = [];

  const lineCountEls = new Map<string, HTMLSpanElement>();
  const lineRowEls = new Map<string, HTMLButtonElement>();
  lineListEl.innerHTML = '';
  for (const line of dataset.lines) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'line-row';
    btn.setAttribute('aria-pressed', 'true');
    const rtBadge = line.hasRt ? '<span class="rt-tag">live</span>' : '';
    btn.innerHTML = `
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

  const vehicleLayer = new TramLayer();

  function selectVehicle(vehicleId: string): void {
    selectedStation = null;
    stationBoardEl.hidden = true;
    selectedId = vehicleId;
    vehicleLayer.setSelected(vehicleId);
    if (!panelOpen) {
      panelOpen = true;
      updatePanelUi();
    }
    renderDetail();
    opsPanelEl.scrollTop = 0;
  }

  function selectStation(station: TransitStation): void {
    selectedId = null;
    followMode = 'none';
    updateFollowButtons();
    vehicleLayer.setSelected(null);
    detailEl.hidden = true;
    selectedStation = station;
    if (!panelOpen) {
      panelOpen = true;
      updatePanelUi();
    }
    renderStationBoard(liveMode ? Date.now() : simEpochMs);
    opsPanelEl.scrollTop = 0;
  }

  const mapHandle = await createToyamaMap(
    mapEl,
    dataset,
    {
      view: activeView,
      camera: initial.camera,
      buildings3d: buildings3dEnabled,
      mountains3d: mountains3dEnabled,
    },
    selectVehicle,
    selectStation,
  );
  mapHandle.map.addLayer(vehicleLayer);

  function buildCurrentShareUrl(includeCamera: boolean): string {
    const c = mapHandle.map.getCenter();
    return buildShareUrl(window.location.href, {
      liveMode,
      view: activeView,
      light: lightMode,
      weather: weatherMode,
      buildings3d: buildings3dEnabled,
      mountains3d: mountains3dEnabled,
      simSec: liveMode ? undefined : getJstParts(simEpochMs).secOfDay,
      camera: includeCamera
        ? {
            lng: c.lng,
            lat: c.lat,
            zoom: mapHandle.map.getZoom(),
            pitch: mapHandle.map.getPitch(),
            bearing: mapHandle.map.getBearing(),
          }
        : undefined,
    });
  }

  function syncUrl(): void {
    window.history.replaceState({}, '', buildCurrentShareUrl(false));
  }

  function updatePanelUi(): void {
    opsPanelEl.classList.toggle('is-collapsed', !panelOpen);
    btnTogglePanel.classList.toggle('is-active', panelOpen);
    btnTogglePanel.setAttribute('aria-expanded', String(panelOpen));
    btnTogglePanel.textContent = panelOpen ? 'パネル' : 'パネル表示';
  }

  function updateModeUi(): void {
    btnLive.classList.toggle('is-active', liveMode);
    btnLive.setAttribute('aria-pressed', String(liveMode));
    btnRush.classList.toggle('is-active', !liveMode);
    btnRush.setAttribute('aria-pressed', String(!liveMode));
    timeScrubberEl.hidden = liveMode;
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

  function updateFollowButtons(): void {
    btnFollow.classList.toggle('is-active', followMode === 'overhead');
    btnFollow.setAttribute('aria-pressed', String(followMode === 'overhead'));
    btnChase.classList.toggle('is-active', followMode === 'chase');
    btnChase.setAttribute('aria-pressed', String(followMode === 'chase'));
  }

  function renderStationBoard(epochMs: number): void {
    if (!selectedStation) {
      stationBoardEl.hidden = true;
      return;
    }
    stationBoardEl.hidden = false;
    stationKindEl.textContent = selectedStation.kind === 'tram' ? '電停' : '鉄道駅';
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
        }
      });
    }
  }

  function renderDetail(): void {
    const v = displayedVehicles.find((item) => item.id === selectedId);
    if (!v) {
      detailEl.hidden = true;
      followMode = 'none';
      updateFollowButtons();
      return;
    }
    detailEl.hidden = false;
    detailSwatchEl.dataset.line = v.line;
    detailTitleEl.textContent = lineByCode.get(v.line)?.name ?? v.line;
    detailHeadsignEl.textContent = v.headsign;
    detailStopsEl.textContent = v.stopped
      ? `${v.currentStop} 停車中`
      : `${v.currentStop} → ${v.nextStop}`;

    if (v.delaySec >= 60) {
      const min = Math.round(v.delaySec / 60);
      detailDelayEl.innerHTML = `<span class="delay-badge">+${min}分遅れ</span>`;
    } else {
      detailDelayEl.textContent = '定刻どおり';
    }

    if (v.source === 'live') {
      detailSourceEl.textContent = `GTFS-RT GPS（${v.vehicleLabel || 'リアルタイム'}）`;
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

  // Quick search across stations & lines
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
      if (hits.length >= 6) break;
    }

    for (const line of dataset.lines) {
      if (hits.length >= 8) break;
      if (line.name.toLowerCase().includes(q) || line.desc.toLowerCase().includes(q)) {
        hits.push({
          label: line.name,
          meta: '路線',
          onPick: () => {
            visibleLines.add(line.code);
            const rowBtn = lineRowEls.get(line.code);
            if (rowBtn) {
              rowBtn.classList.remove('is-hidden');
              rowBtn.setAttribute('aria-pressed', 'true');
            }
            mapHandle.setLineFilter(visibleLines);
            const tracks = dataset.lineTracks[line.code];
            if (tracks && tracks.length > 0 && tracks[0].length > 0) {
              const mid = tracks[0][Math.floor(tracks[0].length / 2)];
              mapHandle.flyToPoint(mid[0], mid[1], line.vehicleType === 'tram' ? 14.4 : 12.2);
            }
          },
        });
      }
    }
    return hits;
  }

  let currentHits: SearchHit[] = [];
  function renderSearchResults(): void {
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
        searchInputEl.value = '';
        searchResultsEl.hidden = true;
      });
      searchResultsEl.appendChild(btn);
    }
  }

  searchInputEl.addEventListener('input', renderSearchResults);
  searchInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && currentHits.length > 0) {
      e.preventDefault();
      currentHits[0].onPick();
      searchInputEl.value = '';
      searchResultsEl.hidden = true;
    } else if (e.key === 'Escape') {
      searchInputEl.value = '';
      searchResultsEl.hidden = true;
    }
  });

  async function pollGtfsRt(): Promise<void> {
    if (!liveMode) return;
    feedStatusEl.textContent = 'GTFS-RTを取得しています';
    try {
      const res = await fetch('/api/gtfs-rt');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const snap = (await res.json()) as RtSnapshot;
      rtSnapshot = snap;
      rtError = null;
      const synced = formatClock(getJstParts(snap.fetchedAt).secOfDay);
      feedStatusEl.textContent = `GTFS-RT 同期済 ${synced}`;
    } catch (err) {
      rtError = err instanceof Error ? err.message : '接続エラー';
      feedStatusEl.textContent = 'GTFS-RT取得失敗（時刻表で補間中）';
    }
  }

  btnLive.addEventListener('click', () => {
    liveMode = true;
    btnBuildings.classList.toggle('is-active', buildings3dEnabled);
  btnBuildings.setAttribute('aria-pressed', String(buildings3dEnabled));
  btnMountains.classList.toggle('is-active', mountains3dEnabled);
  btnMountains.setAttribute('aria-pressed', String(mountains3dEnabled));
  updatePanelUi();
  updateModeUi();
    syncUrl();
    void pollGtfsRt();
  });

  btnRush.addEventListener('click', () => {
    liveMode = false;
    simEpochMs = Date.parse('2026-06-08T08:00:00+09:00');
    simSliderEl.value = String(8 * 3600);
    if (simSpeed === 0) simSpeed = 10;
    btnBuildings.classList.toggle('is-active', buildings3dEnabled);
  btnBuildings.setAttribute('aria-pressed', String(buildings3dEnabled));
  btnMountains.classList.toggle('is-active', mountains3dEnabled);
  btnMountains.setAttribute('aria-pressed', String(mountains3dEnabled));
  updatePanelUi();
  updateModeUi();
    updateSpeedButtons();
    syncUrl();
  });

  simSliderEl.addEventListener('input', () => {
    const sec = Number(simSliderEl.value);
    const dayStart = Date.parse('2026-06-08T00:00:00+09:00');
    simEpochMs = dayStart + sec * 1000;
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
      updateFollowButtons();
      updateViewButtons();
      mapHandle.flyToPreset(key);
      syncUrl();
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
    syncUrl();
  });

  btnMountains.addEventListener('click', () => {
    mountains3dEnabled = !mountains3dEnabled;
    btnMountains.classList.toggle('is-active', mountains3dEnabled);
    btnMountains.setAttribute('aria-pressed', String(mountains3dEnabled));
    mapHandle.setMountains3dEnabled(mountains3dEnabled);
    syncUrl();
  });

  btnTogglePanel.addEventListener('click', () => {
    panelOpen = !panelOpen;
    updatePanelUi();
  });

  let shareResetTimer: number | null = null;
  btnShare.addEventListener('click', async () => {
    const shareUrl = buildCurrentShareUrl(true);
    window.history.replaceState({}, '', shareUrl);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        btnShare.textContent = 'コピー済';
      } else {
        btnShare.textContent = 'URL更新済';
      }
    } catch {
      btnShare.textContent = 'URL更新済';
    }
    btnShare.classList.add('is-active');
    if (shareResetTimer !== null) window.clearTimeout(shareResetTimer);
    shareResetTimer = window.setTimeout(() => {
      btnShare.textContent = 'URL共有';
      btnShare.classList.remove('is-active');
    }, 2000);
  });

  for (const btn of weatherButtons) {
    btn.addEventListener('click', () => {
      weatherMode = btn.dataset.weather as WeatherMode;
      updateWeatherButtons();
      syncUrl();
    });
  }

  btnRefresh.addEventListener('click', () => {
    void pollGtfsRt();
  });

  btnDelayedOnly.addEventListener('click', () => {
    delayedOnly = !delayedOnly;
    btnDelayedOnly.classList.toggle('is-active', delayedOnly);
    btnDelayedOnly.setAttribute('aria-pressed', String(delayedOnly));
  });

  for (const [code, rowBtn] of lineRowEls.entries()) {
    rowBtn.addEventListener('click', () => {
      if (visibleLines.has(code)) {
        visibleLines.delete(code);
        rowBtn.classList.add('is-hidden');
        rowBtn.setAttribute('aria-pressed', 'false');
      } else {
        visibleLines.add(code);
        rowBtn.classList.remove('is-hidden');
        rowBtn.setAttribute('aria-pressed', 'true');
      }
      mapHandle.setLineFilter(visibleLines);
    });
  }

  btnAllLines.addEventListener('click', () => {
    delayedOnly = false;
    btnDelayedOnly.classList.remove('is-active');
    btnDelayedOnly.setAttribute('aria-pressed', 'false');
    for (const [code, rowBtn] of lineRowEls.entries()) {
      visibleLines.add(code);
      rowBtn.classList.remove('is-hidden');
      rowBtn.setAttribute('aria-pressed', 'true');
    }
    mapHandle.setLineFilter(visibleLines);
  });

  btnFollow.addEventListener('click', () => {
    if (!selectedId) return;
    followMode = followMode === 'overhead' ? 'none' : 'overhead';
    updateFollowButtons();
  });

  btnChase.addEventListener('click', () => {
    if (!selectedId) return;
    followMode = followMode === 'chase' ? 'none' : 'chase';
    updateFollowButtons();
    if (followMode === 'chase') {
      const s = vehicleLayer.getSmoothedState(selectedId);
      if (s) {
        mapHandle.map.flyTo({ center: [s.lng, s.lat], zoom: 16.0, pitch: 72, bearing: s.bearing, duration: 750 });
      }
    }
  });

  btnCloseDetail.addEventListener('click', () => {
    selectedId = null;
    followMode = 'none';
    updateFollowButtons();
    vehicleLayer.setSelected(null);
    detailEl.hidden = true;
  });

  btnCloseStation.addEventListener('click', () => {
    selectedStation = null;
    stationBoardEl.hidden = true;
  });

  btnBuildings.classList.toggle('is-active', buildings3dEnabled);
  btnBuildings.setAttribute('aria-pressed', String(buildings3dEnabled));
  btnMountains.classList.toggle('is-active', mountains3dEnabled);
  btnMountains.setAttribute('aria-pressed', String(mountains3dEnabled));
  updatePanelUi();
  updateModeUi();
  updateViewButtons();
  updateLightButtons();
  updateWeatherButtons();
  updateSpeedButtons();
  updateFollowButtons();
  void pollGtfsRt();
  void refreshWeather();
  window.setInterval(() => void pollGtfsRt(), POLL_MS);
  window.setInterval(() => void refreshWeather(), 600_000);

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

    const epochMs = liveMode ? Date.now() : simEpochMs;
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
    });

    displayedVehicles = delayedOnly
      ? allActiveVehicles.filter((v) => v.delaySec >= DELAY_THRESHOLD_SEC)
      : allActiveVehicles;

    const resolvedWeather = weatherMode === 'auto' ? (liveWeather?.effect ?? 'clear') : weatherMode;
    weatherOverlay.setState(resolvedWeather, phase === 'night');
    weatherOverlay.tick(dtSec);

    vehicleLayer.setLighting(phase, parts.secOfDay);
    vehicleLayer.setVehicles(displayedVehicles);
    mapHandle.setLighting(phase);
    document.documentElement.dataset.theme = phase === 'night' ? 'night' : 'platform';
    mapHandle.map.triggerRepaint();

    if (followMode !== 'none' && selectedId) {
      const s = vehicleLayer.getSmoothedState(selectedId);
      if (s) {
        if (followMode === 'chase') {
          mapHandle.map.easeTo({ center: [s.lng, s.lat], bearing: s.bearing, pitch: 72, duration: 220 });
        } else {
          mapHandle.map.easeTo({ center: [s.lng, s.lat], duration: 180 });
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

      if (!liveMode) {
        feedStatusEl.textContent = simSpeed === 0 ? '時刻表シミュレーション一時停止' : '時刻表シミュレーション中';
      }

      const counts = new Map<string, number>();
      for (const v of displayedVehicles) counts.set(v.line, (counts.get(v.line) ?? 0) + 1);
      for (const [code, el] of lineCountEls.entries()) {
        el.textContent = String(counts.get(code) ?? 0);
      }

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
          '現在表示中の系統で運行している車両はありません。営業時間外の場合は「朝ラッシュ 08:00」で運行の様子を確認できます。';
      } else {
        stateBannerEl.hidden = true;
      }

      mapHandle.updateHitPoints(displayedVehicles);
      if (selectedId) renderDetail();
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
