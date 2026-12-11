export interface GtfsRtFeedDef {
  key: string;
  line: string;
  vpUrl: string;
  tuUrl: string;
}

const RT_BASE = 'https://gtfs-rt-files.buscatch.jp/toyama';

const feed = (key: string, line: string, slug: string): GtfsRtFeedDef => ({
  key,
  line,
  vpUrl: `${RT_BASE}/${slug}/VehiclePositions.pb`,
  tuUrl: `${RT_BASE}/${slug}/TripUpdates.pb`,
});

/**
 * All 25 active CC0 GTFS-RT feeds across Toyama Prefecture (ordered by priority so
 * TripUpdates subrequests prioritize major operators first under Cloudflare Workers' 50-subrequest limit).
 */
export const GTFS_RT_FEEDS: readonly GtfsRtFeedDef[] = [
  feed('tram', 'tram_12', 'chitetsu_tram'),
  feed('manyosen', 'manyosen', 'manyo_line'),
  feed('bus', 'chitetsu_bus', 'chitetsu'),
  feed('kaetsuno', 'kaetsuno_bus', 'kaetsuno'),
  feed('sekaiisan', 'sekaiisan_bus', 'kaetsuno_sekaiisan'),
  feed('maidohaya', 'maidohaya_bus', 'toyama-city-maidohaya'),
  feed('kaetsuno_himi', 'kaetsuno_bus', 'kaetsuno_himi'),
  feed('takaoka', 'community_bus', 'takaoka-city'),
  feed('imizu', 'community_bus', 'imizu-city'),
  feed('kurobe', 'community_bus', 'kurobe_city_bus'),
  feed('uozu', 'community_bus', 'uozu_shimin'),
  feed('namerikawa', 'community_bus', 'namerikawa-city'),
  feed('tonami', 'community_bus', 'tonami-city'),
  feed('nanto', 'community_bus', 'nanto-city'),
  feed('oyabe', 'community_bus', 'oyabe-city'),
  feed('kamiichi', 'community_bus', 'kamiichi-town'),
  feed('tateyama', 'community_bus', 'tateyama-town'),
  feed('nyuzen', 'community_bus', 'nyuzen_noran'),
  feed('asahi', 'community_bus', 'asahimachi'),
  feed('toyama_kureha', 'community_bus', 'toyama-city-kureha'),
  feed('toyama_fuchu', 'community_bus', 'toyama-city-fuchu'),
  feed('toyama_yatsuo', 'community_bus', 'toyama-city-yatsuo'),
  feed('toyama_oyama', 'community_bus', 'toyama-city-oyama'),
  feed('toyama_horikawa', 'community_bus', 'toyama-city-horikawaminami'),
  feed('toyama_yamada', 'community_bus', 'toyama-city-yamada'),
];

export const GTFS_RT_FEED_LINE: Readonly<Record<string, string>> = Object.fromEntries(
  GTFS_RT_FEEDS.map((f) => [f.key, f.line]),
);

/** Select active feeds for TripUpdates fetch while keeping total Worker subrequests <= 48 (< 50 free-tier cap). */
export function selectTripUpdateFeeds<T extends { key: string; vehicleCount: number }>(
  vpResults: readonly T[],
  maxTuFetches = 22,
): T[] {
  return vpResults.filter((r) => r.vehicleCount > 0).slice(0, maxTuFetches);
}
