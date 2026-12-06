import { decodeGtfsRtFeed, type RtFeedKey, type RtSnapshot, type RtTripUpdate, type RtVehicle } from '../src/transit/decodeGtfsRt';

const FEEDS: Array<{ key: RtFeedKey; vpUrl: string; tuUrl: string }> = [
  {
    key: 'tram',
    vpUrl: 'https://gtfs-rt-files.buscatch.jp/toyama/chitetsu_tram/VehiclePositions.pb',
    tuUrl: 'https://gtfs-rt-files.buscatch.jp/toyama/chitetsu_tram/TripUpdates.pb',
  },
  {
    key: 'manyosen',
    vpUrl: 'https://gtfs-rt-files.buscatch.jp/toyama/manyo_line/VehiclePositions.pb',
    tuUrl: 'https://gtfs-rt-files.buscatch.jp/toyama/manyo_line/TripUpdates.pb',
  },
  {
    key: 'bus',
    vpUrl: 'https://gtfs-rt-files.buscatch.jp/toyama/chitetsu/VehiclePositions.pb',
    tuUrl: 'https://gtfs-rt-files.buscatch.jp/toyama/chitetsu/TripUpdates.pb',
  },
];

// Production Cloudflare Worker proxy: merges Toyama Tram, Manyosen, and Chitetsu Bus GTFS-RT with 15s edge cache
export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/api/gtfs-rt') {
      return new Response('Not Found', { status: 404 });
    }

    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=15',
    };

    const fetchOpts = { cf: { cacheTtl: 15, cacheEverything: true } } as RequestInit;

    const settled = await Promise.allSettled(
      FEEDS.map(async (feed) => {
        const [vpRes, tuRes] = await Promise.all([fetch(feed.vpUrl, fetchOpts), fetch(feed.tuUrl, fetchOpts)]);
        const vpBuf = vpRes.ok ? new Uint8Array(await vpRes.arrayBuffer()) : null;
        const tuBuf = tuRes.ok ? new Uint8Array(await tuRes.arrayBuffer()) : null;
        const vp = vpBuf ? decodeGtfsRtFeed(vpBuf) : { timestamp: 0, vehicles: [], tripUpdates: [] };
        const tu = tuBuf ? decodeGtfsRtFeed(tuBuf) : { timestamp: 0, vehicles: [], tripUpdates: [] };
        return { key: feed.key, vp, tu };
      }),
    );

    const vehicles: RtVehicle[] = [];
    const tripUpdates: RtTripUpdate[] = [];
    const feedCounts: Partial<Record<RtFeedKey, number>> = {};
    let feedTimestamp = 0;
    let succeeded = 0;

    for (const item of settled) {
      if (item.status !== 'fulfilled') continue;
      succeeded++;
      const { key, vp, tu } = item.value;
      feedTimestamp = Math.max(feedTimestamp, vp.timestamp, tu.timestamp);
      feedCounts[key] = vp.vehicles.length;

      for (const v of vp.vehicles) {
        vehicles.push({
          ...v,
          feed: key,
          id: `${key}:${v.vehicleId || v.id}`,
          tripId: v.tripId ? `${key}:${v.tripId}` : '',
        });
      }
      for (const u of tu.tripUpdates) {
        tripUpdates.push({
          ...u,
          feed: key,
          tripId: u.tripId ? `${key}:${u.tripId}` : '',
        });
      }
    }

    if (succeeded === 0) {
      return new Response(JSON.stringify({ error: 'All GTFS-RT upstreams failed' }), { status: 502, headers });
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
