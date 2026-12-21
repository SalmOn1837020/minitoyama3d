export type ViewPresetKey = 'prefecture' | 'city' | 'station' | 'takaoka';
export type MapDimension = '3d' | '2d';

export const VIEW_PRESETS: Record<
  ViewPresetKey,
  { center: [number, number]; zoom: number; pitch: number; bearing: number }
> = {
  // Toyama Prefecture wide view: Takaoka, Toyama City, Uozu, and Tateyama lines
  prefecture: { center: [137.17, 36.71], zoom: 10.7, pitch: 52, bearing: 18 },
  // Toyama City center with 3D buildings, Shinkansen, Ainokaze, trams, and buses
  city: { center: [137.2135, 36.6965], zoom: 13.8, pitch: 58, bearing: 108 },
  // Toyama Station hub close-up
  station: { center: [137.2133, 36.6995], zoom: 15.2, pitch: 56, bearing: 25 },
  // Takaoka Station, Shin-Takaoka Shinkansen, Manyosen tram, Himi & Johana lines
  takaoka: { center: [137.026, 36.758], zoom: 12.6, pitch: 56, bearing: 28 },
};
