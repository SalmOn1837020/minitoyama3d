import 'maplibre-gl/dist/maplibre-gl.css';
import { createToyamaMap, type ViewPresetKey } from './map/createMap';
import { resolveLightingPhase, type LightingMode } from './map/lighting';
import { TramLayer } from './render/TramLayer';
import type { RtSnapshot } from './transit/decodeGtfsRt';
import {
  buildShapeIndex,
  computeActiveVehicles,
  getDayLabelJst,
  getJstParts,
  type ActiveVehicle,
  type ToyamaDataset,
} from './transit/engine';

const POLL_MS = 15_000;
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

function parseViewParam(raw: string | null): ViewPresetKey {
  if (raw === 'prefecture' || raw === 'city' || raw === 'station' || raw === 'takaoka') return raw;
  return 'city';
}

function parseLightParam(raw: string | null): LightingMode {
  if (raw === 'day' || raw === 'sunset' || raw === 'night') return raw;
  return 'auto';
}

async function boot(): Promise<void> {
  const mapEl = getEl<HTMLDivElement>('map');
  const clockTimeEl = getEl<HTMLSpanElement>('clock-time');
  const clockServiceEl = getEl<HTMLSpanElement>('clock-service');
  const activeCountEl = getEl<HTMLSpanElement>('active-count');
  const liveCountEl = getEl<HTMLSpanElement>('live-count');
  const feedStatusEl = getEl<HTMLSpanElement>('feed-status');
  const lineListEl = getEl<HTMLDivElement>('line-list');
  const stateBannerEl = getEl<HTMLElement>('state-banner');
  const timeScrubberEl = getEl<HTMLElement>('time-scrubber');
  const simSliderEl = getEl<HTMLInputElement>('sim-slider');
  const simSpeedEl = getEl<HTMLSpanElement>('sim-speed');
  const btnLive = getEl<HTMLButtonElement>('btn-live');
  const btnRush = getEl<HTMLButtonElement>('btn-rush');
  const btnBuildings = getEl<HTMLButtonElement>('btn-buildings');
  const btnRefresh = getEl<HTMLButtonElement>('btn-refresh');
  const btnAllLines = getEl<HTMLButtonElement>('btn-all-lines');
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

  const params = new URLSearchParams(window.location.search);
  let liveMode = params.get('mode') !== 'rush';
  let activeView: ViewPresetKey = parseViewParam(params.get('view'));
  let lightMode: LightingMode = parseLightParam(params.get('light'));
  let buildings3dEnabled = true;
  let simSpeed = 10;

  let simEpochMs = Date.parse('2026-06-08T08:00:00+09:00');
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
  let followMode: FollowMode = 'none';
  let activeVehicles: ActiveVehicle[] = [];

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
  const mapHandle = await createToyamaMap(mapEl, dataset, activeView, (vehicleId) => {
    selectedId = vehicleId;
    vehicleLayer.setSelected(vehicleId);
    renderDetail();
  });
  mapHandle.map.addLayer(vehicleLayer);

  function syncUrl(): void {
    const u = new URL(window.location.href);
    u.searchParams.set('mode', liveMode ? 'live' : 'rush');
    u.searchParams.set('view', activeView);
    u.searchParams.set('light', lightMode);
    window.history.replaceState({}, '', u.toString());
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

  function renderDetail(): void {
    const v = activeVehicles.find((item) => item.id === selectedId);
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
    updateModeUi();
    syncUrl();
    void pollGtfsRt();
  });

  btnRush.addEventListener('click', () => {
    liveMode = false;
    simEpochMs = Date.parse('2026-06-08T08:00:00+09:00');
    simSliderEl.value = String(8 * 3600);
    if (simSpeed === 0) simSpeed = 10;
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
  });

  btnRefresh.addEventListener('click', () => {
    void pollGtfsRt();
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

  updateModeUi();
  updateViewButtons();
  updateLightButtons();
  updateSpeedButtons();
  updateFollowButtons();
  void pollGtfsRt();
  window.setInterval(() => void pollGtfsRt(), POLL_MS);

  let lastUiUpdateMs = 0;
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

    activeVehicles = computeActiveVehicles({
      dataset,
      shapeIndex,
      tripById,
      lineByCode,
      epochMs,
      rt: rtSnapshot,
      liveMode,
      visibleLines,
    });

    vehicleLayer.setLighting(phase, parts.secOfDay);
    vehicleLayer.setVehicles(activeVehicles);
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

      const liveTotal = activeVehicles.filter((v) => v.source === 'live').length;
      activeCountEl.textContent = String(activeVehicles.length);
      liveCountEl.textContent = liveMode ? String(liveTotal) : '0';

      if (!liveMode) {
        feedStatusEl.textContent = simSpeed === 0 ? '時刻表シミュレーション一時停止' : '時刻表シミュレーション中';
      }

      const counts = new Map<string, number>();
      for (const v of activeVehicles) counts.set(v.line, (counts.get(v.line) ?? 0) + 1);
      for (const [code, el] of lineCountEls.entries()) {
        el.textContent = String(counts.get(code) ?? 0);
      }

      if (liveMode && rtError) {
        stateBannerEl.hidden = false;
        stateBannerEl.className = 'state-banner is-error';
        stateBannerEl.textContent = `リアルタイム配信へ接続できません（${rtError}）。時刻表ベースで表示しています。`;
      } else if (activeVehicles.length === 0) {
        stateBannerEl.hidden = false;
        stateBannerEl.className = 'state-banner';
        stateBannerEl.textContent =
          '現在表示中の系統で運行している車両はありません。営業時間外の場合は「朝ラッシュ 08:00」で運行の様子を確認できます。';
      } else {
        stateBannerEl.hidden = true;
      }

      mapHandle.updateHitPoints(activeVehicles);
      if (selectedId) renderDetail();
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

void boot();
