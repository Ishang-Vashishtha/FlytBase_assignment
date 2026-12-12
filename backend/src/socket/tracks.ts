import {
  parseTopic,
  type DeviceTracksResponse,
  type FlightStatus,
  type FlightStatusPayload,
  type GlobalPositionPayload,
  type TrackPoint,
} from '@cockpit/protocol';

const MAX_TRACK_POINTS = 2000;
const MIN_COORD_DELTA = 0.000015; // ~1.5 m
const MIN_ALT_DELTA = 0.5;

function pointsFarEnough(a: TrackPoint, b: TrackPoint): boolean {
  return (
    Math.abs(a[0] - b[0]) >= MIN_COORD_DELTA ||
    Math.abs(a[1] - b[1]) >= MIN_COORD_DELTA ||
    Math.abs(a[2] - b[2]) >= MIN_ALT_DELTA
  );
}

/** Keeps index 0 (dock origin) and the recent half while thinning older interior points. */
function compactKeepingOrigin(pts: TrackPoint[]): TrackPoint[] {
  if (pts.length <= MAX_TRACK_POINTS) return pts;
  const keepRecent = Math.floor(MAX_TRACK_POINTS / 2);
  const splitIdx = pts.length - keepRecent;
  const thinnedHead: TrackPoint[] = [pts[0]];
  for (let i = 1; i < splitIdx; i += 2) {
    thinnedHead.push(pts[i]);
  }
  return [...thinnedHead, ...pts.slice(splitIdx)].slice(0, MAX_TRACK_POINTS);
}

export class TrackHistoryStore {
  private readonly tracks = new Map<string, TrackPoint[]>();
  private readonly returnTracks = new Map<string, TrackPoint[]>();
  private readonly statuses = new Map<string, FlightStatus>();
  private readonly homes = new Map<string, TrackPoint>();

  record(topicName: string, payload: unknown): void {
    const parsed = parseTopic(topicName);
    if (!parsed) return;
    const { deviceId, attribute } = parsed;

    if (attribute === 'flight_status' && payload && typeof payload === 'object') {
      const nextStatus = (payload as Partial<FlightStatusPayload>).flight_status;
      if (!nextStatus) return;
      const prevStatus = this.statuses.get(deviceId);
      this.statuses.set(deviceId, nextStatus);

      if (prevStatus === 'standby' && nextStatus === 'taking_off') {
        const home = this.homes.get(deviceId);
        this.tracks.set(deviceId, home ? [home] : []);
        this.returnTracks.set(deviceId, []);
      } else if (prevStatus !== 'landing' && nextStatus === 'landing') {
        const existing = this.tracks.get(deviceId) ?? [];
        const seed = existing.length > 0 ? [existing[existing.length - 1]] : [];
        this.returnTracks.set(deviceId, seed);
      }
      return;
    }

    if (attribute === 'global_position' && payload && typeof payload === 'object') {
      const gp = payload as Partial<GlobalPositionPayload>;
      const pos = gp.position;
      const home = gp.home_position;
      if (
        !pos ||
        typeof pos.latitude !== 'number' ||
        typeof pos.longitude !== 'number' ||
        typeof pos.elevation !== 'number' ||
        typeof pos.height !== 'number'
      ) {
        return;
      }

      const dockAsl = pos.elevation - pos.height;
      const dockPt: TrackPoint | undefined =
        home && typeof home.latitude === 'number' && typeof home.longitude === 'number'
          ? [home.longitude, home.latitude, dockAsl]
          : undefined;
      if (dockPt) this.homes.set(deviceId, dockPt);

      const pt: TrackPoint = [pos.longitude, pos.latitude, pos.elevation];
      const status = this.statuses.get(deviceId);
      const isAirborne = status !== undefined && status !== 'standby';
      const awayFromDock = (home?.distance ?? 0) > 0.5 || pos.height > 0.25;

      let arr = this.tracks.get(deviceId);
      if (!arr || arr.length === 0) {
        if (!isAirborne && !awayFromDock) return;
        arr = dockPt ? [dockPt] : [];
        if (arr.length === 0 || pointsFarEnough(arr[arr.length - 1], pt)) {
          arr.push(pt);
        }
        this.tracks.set(deviceId, arr);
      } else if (isAirborne || awayFromDock) {
        if (pointsFarEnough(arr[arr.length - 1], pt)) {
          arr.push(pt);
          if (arr.length > MAX_TRACK_POINTS) {
            arr = compactKeepingOrigin(arr);
            this.tracks.set(deviceId, arr);
          }
        }
      }

      if (status === 'landing') {
        let ret = this.returnTracks.get(deviceId) ?? [];
        if (ret.length === 0) {
          ret = [pt];
          this.returnTracks.set(deviceId, ret);
        } else if (pointsFarEnough(ret[ret.length - 1], pt)) {
          ret.push(pt);
          if (ret.length > MAX_TRACK_POINTS) {
            ret = compactKeepingOrigin(ret);
            this.returnTracks.set(deviceId, ret);
          }
        }
      }
    }
  }

  getTracks(filterDeviceIds?: Set<string>): DeviceTracksResponse {
    const track: Record<string, TrackPoint[]> = {};
    const returnTrack: Record<string, TrackPoint[]> = {};
    for (const [id, pts] of this.tracks) {
      if (filterDeviceIds && !filterDeviceIds.has(id)) continue;
      if (pts.length > 0) track[id] = pts.map((p) => [...p] as TrackPoint);
    }
    for (const [id, pts] of this.returnTracks) {
      if (filterDeviceIds && !filterDeviceIds.has(id)) continue;
      if (pts.length > 0) returnTrack[id] = pts.map((p) => [...p] as TrackPoint);
    }
    return { track, returnTrack };
  }

  clear(): void {
    this.tracks.clear();
    this.returnTracks.clear();
    this.statuses.clear();
  }
}
