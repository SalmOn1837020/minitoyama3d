import { decodeGtfsRtFeed, type RtFeedKey, type RtSnapshot, type RtTripUpdate, type RtVehicle } from '../src/transit/decodeGtfsRt';
import { GTFS_RT_FEEDS, selectTripUpdateFeeds } from '../src/transit/rtFeeds';

// Production Cloudflare Worker proxy: merges all 25 active Toyama GTFS-RT feeds with 2s edge cache.
// Fetches VehiclePositions for all 25 feeds first, then TripUpdates only for active feeds (capped at 23)
// so total subrequests never exceed 48 (staying safely below Cloudflare Workers' 50-subrequest limit).
export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/api/gtfs-rt') {
      return new Response('Not Found', { status: 404 });
    }

    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=2',
    };

    const fetchOpts = { cf: { cacheTtl: 2, cacheEverything: true } } as RequestInit;

    const vpSettled = await Promise.allSettled(
      GTFS_RT_FEEDS.map(async (feed) => {
        const vpRes = await fetch(feed.vpUrl, fetchOpts);
        if (!vpRes.ok) throw new Error(`HTTP ${vpRes.status}`);
        const vpBuf = new Uint8Array(await vpRes.arrayBuffer());
        const vp = decodeGtfsRtFeed(vpBuf);
        return { feed, key: feed.key, vp, vehicleCount: vp.vehicles.length };
      }),
    );

    const vpLoaded = vpSettled
      .filter((r): r is PromiseFulfilledResult<{ feed: (typeof GTFS_RT_FEEDS)[number]; key: string; vp: ReturnType<typeof decodeGtfsRtFeed>; vehicleCount: number }> => r.status === 'fulfilled')
      .map((r) => r.value);

    if (vpLoaded.length === 0) {
      return new Response(JSON.stringify({ error: 'All GTFS-RT upstreams failed' }), { status: 502, headers });
    }

    const tuTargets = selectTripUpdateFeeds(vpLoaded, Math.max(0, 48 - GTFS_RT_FEEDS.length));
    const tuSettled = await Promise.allSettled(
      tuTargets.map(async (item) => {
        const tuRes = await fetch(item.feed.tuUrl, fetchOpts);
        if (!tuRes.ok) return { key: item.key, timestamp: 0, tripUpdates: [] as RtTripUpdate[] };
        const tuBuf = new Uint8Array(await tuRes.arrayBuffer());
        const tu = decodeGtfsRtFeed(tuBuf);
        return { key: item.key, timestamp: tu.timestamp, tripUpdates: tu.tripUpdates };
      }),
    );

    const vehicles: RtVehicle[] = [];
    const tripUpdates: RtTripUpdate[] = [];
    const feedCounts: Partial<Record<RtFeedKey, number>> = {};
    let feedTimestamp = 0;

    for (const { key, vp } of vpLoaded) {
      feedTimestamp = Math.max(feedTimestamp, vp.timestamp);
      if (vp.vehicles.length > 0) feedCounts[key] = vp.vehicles.length;
      for (const v of vp.vehicles) {
        vehicles.push({
          ...v,
          feed: key,
          id: `${key}:${v.vehicleId || v.id}`,
          tripId: v.tripId ? `${key}:${v.tripId}` : '',
        });
      }
    }

    for (const item of tuSettled) {
      if (item.status !== 'fulfilled') continue;
      const { key, timestamp, tripUpdates: tus } = item.value;
      feedTimestamp = Math.max(feedTimestamp, timestamp);
      for (const u of tus) {
        tripUpdates.push({
          ...u,
          feed: key,
          tripId: u.tripId ? `${key}:${u.tripId}` : '',
        });
      }
    }

    const snapshot: RtSnapshot = {
      fetchedAt: Date.now(),
      feedTimestamp,
      vehicles,
      tripUpdates,
      feedCounts,
    };
    return new Response(JSON.stringify(snapshot), { headers });
  },
};
