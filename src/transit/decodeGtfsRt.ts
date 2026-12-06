import Pbf from 'pbf';

export type RtFeedKey = 'tram' | 'manyosen' | 'bus';

export interface RtVehicle {
  id: string;
  feed?: RtFeedKey;
  tripId: string;
  routeId: string;
  vehicleId: string;
  label: string;
  lat: number;
  lng: number;
  bearing?: number;
  speed?: number;
  stopId?: string;
  stopSequence?: number;
  status?: number;
  timestamp: number;
}

export interface RtTripUpdate {
  feed?: RtFeedKey;
  tripId: string;
  routeId: string;
  delay: number;
  stopDelays: Array<{ stopId: string; stopSequence: number; delay: number }>;
}

export interface RtSnapshot {
  fetchedAt: number;
  feedTimestamp: number;
  vehicles: RtVehicle[];
  tripUpdates: RtTripUpdate[];
  feedCounts?: Partial<Record<RtFeedKey, number>>;
}

interface TripDesc {
  tripId: string;
  routeId: string;
}

function readTrip(pbf: Pbf): TripDesc {
  const trip: TripDesc = { tripId: '', routeId: '' };
  pbf.readMessage((tag, obj, p) => {
    if (tag === 1) obj.tripId = p.readString();
    else if (tag === 5) obj.routeId = p.readString();
  }, trip);
  return trip;
}

function readVehicleDesc(pbf: Pbf): { id: string; label: string } {
  const v = { id: '', label: '' };
  pbf.readMessage((tag, obj, p) => {
    if (tag === 1) obj.id = p.readString();
    else if (tag === 2) obj.label = p.readString();
  }, v);
  return v;
}

function readPosition(pbf: Pbf): { lat: number; lng: number; bearing?: number; speed?: number } {
  const pos: { lat: number; lng: number; bearing?: number; speed?: number } = { lat: 0, lng: 0 };
  pbf.readMessage((tag, obj, p) => {
    if (tag === 1) obj.lat = p.readFloat();
    else if (tag === 2) obj.lng = p.readFloat();
    else if (tag === 3) obj.bearing = p.readFloat();
    else if (tag === 5) obj.speed = p.readFloat();
  }, pos);
  return pos;
}

function readStopTimeEventDelay(pbf: Pbf): number | undefined {
  const ev: { delay?: number } = {};
  pbf.readMessage((tag, obj, p) => {
    if (tag === 1) obj.delay = p.readVarint(true);
  }, ev);
  return ev.delay;
}

export function decodeGtfsRtFeed(buffer: Uint8Array): {
  timestamp: number;
  vehicles: RtVehicle[];
  tripUpdates: RtTripUpdate[];
} {
  const pbf = new Pbf(buffer);
  const out = {
    timestamp: 0,
    vehicles: [] as RtVehicle[],
    tripUpdates: [] as RtTripUpdate[],
  };

  pbf.readFields((tag, res, p) => {
    if (tag === 1) {
      p.readMessage((htag, target, hp) => {
        if (htag === 3) target.timestamp = hp.readVarint();
      }, res);
    } else if (tag === 2) {
      const entity = { id: '', vehicle: null as RtVehicle | null, tripUpdate: null as RtTripUpdate | null };
      p.readMessage((etag, ent, ep) => {
        if (etag === 1) {
          ent.id = ep.readString();
        } else if (etag === 4) {
          const vp: Partial<RtVehicle> = {};
          ep.readMessage((vtag, target, vpPbf) => {
            if (vtag === 1) {
              const t = readTrip(vpPbf);
              target.tripId = t.tripId;
              target.routeId = t.routeId;
            } else if (vtag === 2) {
              const pos = readPosition(vpPbf);
              target.lat = pos.lat;
              target.lng = pos.lng;
              target.bearing = pos.bearing;
              target.speed = pos.speed;
            } else if (vtag === 3) {
              target.stopSequence = vpPbf.readVarint();
            } else if (vtag === 4) {
              target.status = vpPbf.readVarint();
            } else if (vtag === 5) {
              target.timestamp = vpPbf.readVarint();
            } else if (vtag === 7) {
              target.stopId = vpPbf.readString();
            } else if (vtag === 8) {
              const vd = readVehicleDesc(vpPbf);
              target.vehicleId = vd.id;
              target.label = vd.label;
            }
          }, vp);
          if (typeof vp.lat === 'number' && typeof vp.lng === 'number' && (vp.lat !== 0 || vp.lng !== 0)) {
            ent.vehicle = {
              id: ent.id || vp.vehicleId || vp.tripId || '',
              tripId: vp.tripId || '',
              routeId: vp.routeId || '',
              vehicleId: vp.vehicleId || ent.id || '',
              label: vp.label || vp.vehicleId || '',
              lat: vp.lat,
              lng: vp.lng,
              bearing: vp.bearing,
              speed: vp.speed,
              stopId: vp.stopId,
              stopSequence: vp.stopSequence,
              status: vp.status,
              timestamp: vp.timestamp || res.timestamp,
            };
          }
        } else if (etag === 3) {
          const tu: RtTripUpdate = { tripId: '', routeId: '', delay: 0, stopDelays: [] };
          ep.readMessage((ttag, target, tpPbf) => {
            if (ttag === 1) {
              const t = readTrip(tpPbf);
              target.tripId = t.tripId;
              target.routeId = t.routeId;
            } else if (ttag === 2) {
              const stu = { stopId: '', stopSequence: 0, delay: 0, hasDelay: false };
              tpPbf.readMessage((stag, st, spPbf) => {
                if (stag === 1) st.stopSequence = spPbf.readVarint();
                else if (stag === 4) st.stopId = spPbf.readString();
                else if (stag === 2 || stag === 3) {
                  const d = readStopTimeEventDelay(spPbf);
                  if (d !== undefined && !st.hasDelay) {
                    st.delay = d;
                    st.hasDelay = true;
                  }
                }
              }, stu);
              if (stu.hasDelay) {
                target.stopDelays.push({
                  stopId: stu.stopId,
                  stopSequence: stu.stopSequence,
                  delay: stu.delay,
                });
              }
            } else if (ttag === 5) {
              target.delay = tpPbf.readVarint(true);
            }
          }, tu);
          if (tu.tripId) {
            if (tu.delay === 0 && tu.stopDelays.length > 0) {
              tu.delay = tu.stopDelays[0].delay;
            }
            ent.tripUpdate = tu;
          }
        }
      }, entity);

      if (entity.vehicle) res.vehicles.push(entity.vehicle);
      if (entity.tripUpdate) res.tripUpdates.push(entity.tripUpdate);
    }
  }, out);

  return out;
}
