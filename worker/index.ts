import { decodeGtfsRtFeed, type RtSnapshot } from '../src/transit/decodeGtfsRt';

const VP_URL = 'https://gtfs-rt-files.buscatch.jp/toyama/chitetsu_tram/VehiclePositions.pb';
const TU_URL = 'https://gtfs-rt-files.buscatch.jp/toyama/chitetsu_tram/TripUpdates.pb';

// Production Cloudflare Worker proxy: caches upstream GTFS-RT for 15s and returns JSON with CORS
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

    try {
      const fetchOpts = { cf: { cacheTtl: 15, cacheEverything: true } } as RequestInit;
      const [vpRes, tuRes] = await Promise.all([fetch(VP_URL, fetchOpts), fetch(TU_URL, fetchOpts)]);
      if (!vpRes.ok || !tuRes.ok) {
        return new Response(
          JSON.stringify({ error: `Upstream status VP=${vpRes.status} TU=${tuRes.status}` }),
          { status: 502, headers },
        );
      }
      const [vpBuf, tuBuf] = await Promise.all([vpRes.arrayBuffer(), tuRes.arrayBuffer()]);
      const vp = decodeGtfsRtFeed(new Uint8Array(vpBuf));
      const tu = decodeGtfsRtFeed(new Uint8Array(tuBuf));
      const snapshot: RtSnapshot = {
        fetchedAt: Date.now(),
        feedTimestamp: Math.max(vp.timestamp, tu.timestamp),
        vehicles: vp.vehicles,
        tripUpdates: tu.tripUpdates,
      };
      return new Response(JSON.stringify(snapshot), { headers });
    } catch (err) {
      return new Response(
        JSON.stringify({ error: err instanceof Error ? err.message : 'GTFS-RT fetch failed' }),
        { status: 502, headers },
      );
    }
  },
};
