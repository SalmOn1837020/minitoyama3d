import type { StyleSpecification } from 'maplibre-gl';
import type { LightingPhase } from './lighting.ts';

export const OPENFREEMAP_STYLES = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
} as const;

const JAPANESE_NAME_EXPR = ['coalesce', ['get', 'name:ja'], ['get', 'name']];

/** Resolve whether 2D OpenFreeMap should use the dark or light basemap for a lighting phase. */
export function resolveOpenFreeMapTheme(phase: LightingPhase): 'light' | 'dark' {
  return phase === 'night' ? 'dark' : 'light';
}

/**
 * Customize an OpenFreeMap MapLibre style specification for transit map clarity:
 * - Declutters POI / transit stop icons that collide with our live station & signal layers.
 * - Switches place/water/road labels from two-line Latin+CJK to clean Japanese-first labels.
 */
export function customizeOpenFreeMapStyle(raw: StyleSpecification): StyleSpecification {
  if (!raw || !Array.isArray(raw.layers)) return raw;

  const layers = raw.layers
    .filter((layer) => {
      if (layer.type !== 'symbol') return true;
      const srcLayer = 'source-layer' in layer ? layer['source-layer'] : undefined;
      // Hide noisy commercial POIs & duplicate station/bus-stop labels so transit lines stand out
      if (srcLayer === 'poi' || srcLayer === 'aerodrome_label') return false;
      return true;
    })
    .map((layer) => {
      if (layer.type !== 'symbol' || !layer.layout || !('text-field' in layer.layout)) {
        return layer;
      }
      const srcLayer = 'source-layer' in layer ? layer['source-layer'] : undefined;
      if (srcLayer === 'place' || srcLayer === 'water_name' || srcLayer === 'transportation_name') {
        return {
          ...layer,
          layout: {
            ...layer.layout,
            'text-field': JAPANESE_NAME_EXPR as never,
          },
        };
      }
      return layer;
    });

  return { ...raw, layers };
}

const styleCache = new Map<'light' | 'dark', StyleSpecification>();

export async function loadOpenFreeMapStyle(theme: 'light' | 'dark'): Promise<StyleSpecification | string> {
  const cached = styleCache.get(theme);
  if (cached) return cached;

  const url = OPENFREEMAP_STYLES[theme];
  try {
    const res = await fetch(url);
    if (!res.ok) return url;
    const json = (await res.json()) as StyleSpecification;
    const customized = customizeOpenFreeMapStyle(json);
    styleCache.set(theme, customized);
    return customized;
  } catch {
    return url;
  }
}
