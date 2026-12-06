export type SheetState = 'peek' | 'half' | 'full';

/** Cycle sheet state on handle tap: collapsed opens to half, expanded collapses to peek. */
export function cycleSheetState(current: SheetState): SheetState {
  return current === 'peek' ? 'half' : 'peek';
}

/** Resolve next snap state from vertical drag delta (negative = dragged up, positive = dragged down). */
export function resolveDragSnap(current: SheetState, deltaY: number, thresholdPx = 44): SheetState {
  if (Math.abs(deltaY) < thresholdPx) return current;
  if (deltaY < 0) {
    if (current === 'peek') return deltaY < -180 ? 'full' : 'half';
    return 'full';
  }
  if (current === 'full') return deltaY > 180 ? 'peek' : 'half';
  return 'peek';
}

export function attachBottomSheetGestures(
  handleEl: HTMLElement,
  panelEl: HTMLElement,
  getState: () => SheetState,
  setState: (next: SheetState) => void,
  isMobile: () => boolean,
): void {
  let startY = 0;
  let lastDeltaY = 0;
  let dragging = false;
  let moved = false;

  handleEl.addEventListener('pointerdown', (e) => {
    if (!isMobile() || e.button !== 0) return;
    dragging = true;
    moved = false;
    startY = e.clientY;
    lastDeltaY = 0;
    panelEl.classList.add('is-dragging');
    handleEl.setPointerCapture(e.pointerId);
  });

  handleEl.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    lastDeltaY = e.clientY - startY;
    if (Math.abs(lastDeltaY) > 6) moved = true;
    const clamped = Math.max(-220, Math.min(220, lastDeltaY));
    panelEl.style.setProperty('--sheet-drag-y', `${clamped}px`);
  });

  const finish = (e: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    panelEl.classList.remove('is-dragging');
    panelEl.style.removeProperty('--sheet-drag-y');
    if (handleEl.hasPointerCapture(e.pointerId)) {
      handleEl.releasePointerCapture(e.pointerId);
    }
    if (!moved) {
      setState(cycleSheetState(getState()));
      return;
    }
    setState(resolveDragSnap(getState(), lastDeltaY));
  };

  handleEl.addEventListener('pointerup', finish);
  handleEl.addEventListener('pointercancel', finish);

  handleEl.addEventListener('keydown', (e) => {
    if (!isMobile()) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setState(cycleSheetState(getState()));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setState(resolveDragSnap(getState(), -80));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setState(resolveDragSnap(getState(), 80));
    }
  });
}
