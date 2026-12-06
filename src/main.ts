import 'maplibre-gl/dist/maplibre-gl.css';
import { createToyamaMap, type ViewPresetKey } from './map/createMap';
import { TramLayer } from './render/TramLayer';
import type { RtSnapshot } from './transit/decodeGtfsRt';
import {
  buildShapeIndex,
  computeActiveTrams,
  getJstParts,
  resolveServiceId,
  type ActiveTram,
  type TramDataset,
} from './transit/engine';

const POLL_MS = 15_000;
const SIM_SPEED = 10;

function formatClock(secOfDay: number): string {
  const total = Math.floor(((secOfDay % 86400) + 86400) % 86400);
  const h = String(Math.floor(total / 3600)).padStart(2, '0');
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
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
  const btnFollow = getEl<HTMLButtonElement>('btn-follow');
  const btnCloseDetail = getEl<HTMLButtonElement>('btn-close-detail');
  const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];

  // Read initial mode/view from URL
  const params = new URLSearchParams(window.location.search);
  let liveMode = params.get('mode') !== 'rush';
  const viewParam = params.get('view');
  let activeView: ViewPresetKey =
    viewParam === 'station' || viewParam === 'iwase' ? viewParam : 'tateyama';
  let buildings3dEnabled = true;

  // Simulated base: weekday morning 08:00 JST for rush simulation
  let simEpochMs = Date.parse('2026-06-08T08:00:00+09:00');
  let lastTickMs = performance.now();

  let dataset: TramDataset;
  try {
    const res = await fetch('/data/tram.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    dataset = (await res.json()) as TramDataset;
  } catch (err) {
    feedStatusEl.textContent = '路線データの読み込みに失敗しました';
    stateBannerEl.hidden = false;
    stateBannerEl.className = 'state-banner is-error';
    stateBannerEl.textContent = `tram.jsonを取得できませんでした（${err instanceof Error ? err.message : '不明なエラー'}）。npm run data:build を確認してください。`;
    return;
  }

  const shapeIndex = buildShapeIndex(dataset.shapes);
  const holidays = new Set(dataset.holidayDates);
  const tripById = new Map(dataset.trips.map((t) => [t.id, t]));
  const lineColorByCode = new Map(dataset.lines.map((l) => [l.code, l.color]));
  const lineNameByCode = new Map(dataset.lines.map((l) => [l.code, l.name]));
  const visibleLines = new Set(dataset.lines.map((l) => l.code));

  let rtSnapshot: RtSnapshot | null = null;
  let rtError: string | null = null;
  let selectedTramId: string | null = null;
  let followSelected = false;
  let activeTrams: ActiveTram[] = [];

  // Render line filter rows
  const lineCountEls = new Map<string, HTMLSpanElement>();
  const lineRowEls = new Map<string, HTMLButtonElement>();
  lineListEl.innerHTML = '';
  for (const line of dataset.lines) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'line-row';
    btn.setAttribute('aria-pressed', 'true');
    btn.innerHTML = `
      <span class="line-swatch" data-line="${line.code}"></span>
      <span class="line-info">
        <span class="line-name">${line.name}</span>
        <span class="line-desc">${line.desc}</span>
      </span>
      <span class="num line-count">0</span>
    `;
    const countEl = btn.querySelector('.line-count') as HTMLSpanElement;
    lineCountEls.set(line.code, countEl);
    lineRowEls.set(line.code, btn);
    lineListEl.appendChild(btn);
  }

  const tramLayer = new TramLayer();
  const mapHandle = await createToyamaMap(mapEl, dataset, activeView, (tramId) => {
    selectedTramId = tramId;
    tramLayer.setSelected(tramId);
    renderDetail();
  });
  mapHandle.map.addLayer(tramLayer);

  function syncUrl(): void {
    const u = new URL(window.location.href);
    u.searchParams.set('mode', liveMode ? 'live' : 'rush');
    u.searchParams.set('view', activeView);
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

  function renderDetail(): void {
    const tram = activeTrams.find((t) => t.id === selectedTramId);
    if (!tram) {
      detailEl.hidden = true;
      followSelected = false;
      btnFollow.classList.remove('is-active');
      btnFollow.setAttribute('aria-pressed', 'false');
      return;
    }
    detailEl.hidden = false;
    detailSwatchEl.dataset.line = tram.line;
    detailTitleEl.textContent = lineNameByCode.get(tram.line) ?? `${tram.line}系統`;
    detailHeadsignEl.textContent = tram.headsign;
    detailStopsEl.textContent = tram.stopped
      ? `${tram.currentStop} 停車中`
      : `${tram.currentStop} → ${tram.nextStop}`;

    if (tram.delaySec >= 60) {
      const min = Math.round(tram.delaySec / 60);
      detailDelayEl.innerHTML = `<span class="delay-badge">+${min}分遅れ</span>`;
    } else {
      detailDelayEl.textContent = '定刻どおり';
    }
    detailSourceEl.textContent =
      tram.source === 'live'
        ? `GTFS-RT GPS（${tram.vehicleLabel || '車両位置'}）`
        : '時刻表補間（GTFS-JP）';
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

  // Event wiring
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
    updateModeUi();
    syncUrl();
  });

  simSliderEl.addEventListener('input', () => {
    const sec = Number(simSliderEl.value);
    const dayStart = Date.parse('2026-06-08T00:00:00+09:00');
    simEpochMs = dayStart + sec * 1000;
  });

  for (const btn of viewButtons) {
    btn.addEventListener('click', () => {
      const key = btn.dataset.view as ViewPresetKey;
      activeView = key;
      followSelected = false;
      btnFollow.classList.remove('is-active');
      updateViewButtons();
      mapHandle.flyToPreset(key);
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
    if (!selectedTramId) return;
    followSelected = !followSelected;
    btnFollow.classList.toggle('is-active', followSelected);
    btnFollow.setAttribute('aria-pressed', String(followSelected));
  });

  btnCloseDetail.addEventListener('click', () => {
    selectedTramId = null;
    followSelected = false;
    tramLayer.setSelected(null);
    detailEl.hidden = true;
  });

  updateModeUi();
  updateViewButtons();
  void pollGtfsRt();
  window.setInterval(() => void pollGtfsRt(), POLL_MS);

  // Main 60fps simulation & render loop
  let lastUiUpdateMs = 0;
  function frame(nowMs: number): void {
    const dtSec = Math.min(0.2, Math.max(0, (nowMs - lastTickMs) / 1000));
    lastTickMs = nowMs;

    if (!liveMode) {
      simEpochMs += dtSec * 1000 * SIM_SPEED;
      const sec = getJstParts(simEpochMs).secOfDay;
      if (sec > 84600 || sec < 19800) {
        simEpochMs = Date.parse('2026-06-08T05:30:00+09:00');
      }
    }

    const epochMs = liveMode ? Date.now() : simEpochMs;
    activeTrams = computeActiveTrams({
      dataset,
      shapeIndex,
      holidays,
      tripById,
      lineColorByCode,
      epochMs,
      rt: rtSnapshot,
      liveMode,
      visibleLines,
    });

    tramLayer.setTrams(activeTrams);
    mapHandle.map.triggerRepaint();

    if (followSelected && selectedTramId) {
      const pos = tramLayer.getSmoothedPosition(selectedTramId);
      if (pos) {
        mapHandle.map.easeTo({ center: [pos.lng, pos.lat], duration: 180 });
      }
    }

    // Throttle DOM & GeoJSON hit-layer updates to 4Hz so CPU stays cool
    if (nowMs - lastUiUpdateMs >= 250) {
      lastUiUpdateMs = nowMs;
      const parts = getJstParts(epochMs);
      const service = resolveServiceId(epochMs, holidays);
      clockTimeEl.textContent = formatClock(parts.secOfDay);
      clockServiceEl.textContent = `${service} JST`;
      if (!liveMode) simSliderEl.value = String(Math.floor(parts.secOfDay));

      const liveTotal = activeTrams.filter((t) => t.source === 'live').length;
      activeCountEl.textContent = String(activeTrams.length);
      liveCountEl.textContent = liveMode ? String(liveTotal) : '0';

      if (!liveMode) {
        feedStatusEl.textContent = '時刻表シミュレーション中';
      }

      const counts = new Map<string, number>();
      for (const t of activeTrams) counts.set(t.line, (counts.get(t.line) ?? 0) + 1);
      for (const [code, el] of lineCountEls.entries()) {
        el.textContent = String(counts.get(code) ?? 0);
      }

      // Empty / error banner states
      if (liveMode && rtError) {
        stateBannerEl.hidden = false;
        stateBannerEl.className = 'state-banner is-error';
        stateBannerEl.textContent = `リアルタイム配信へ接続できません（${rtError}）。時刻表ベースで表示しています。`;
      } else if (activeTrams.length === 0) {
        stateBannerEl.hidden = false;
        stateBannerEl.className = 'state-banner';
        stateBannerEl.textContent =
          '現在表示中の系統で運行している車両はありません。営業時間外の場合は「朝ラッシュ 08:00」で運行の様子を確認できます。';
      } else {
        stateBannerEl.hidden = true;
      }

      mapHandle.updateHitPoints(activeTrams);
      if (selectedTramId) renderDetail();
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

void boot();
