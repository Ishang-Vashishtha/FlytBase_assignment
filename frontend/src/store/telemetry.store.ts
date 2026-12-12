import { create } from 'zustand';
import type {
  AlertPayload,
  AttitudePayload,
  BatteryPayload,
  DeviceInfo,
  DockPayload,
  FlightStatusPayload,
  GlobalPositionPayload,
  HeartbeatPayload,
  TelemetryAttribute,
  TrackPoint,
  VideoPayload,
} from '@cockpit/protocol';
import type { VideoHealthInfo } from '../components/whep';
import { syncedNow } from '../utils/time';

export type { TrackPoint, VideoHealthInfo };

export interface DeviceSignalHealth {
  delayMs: number;
  dropPct: number;
  posArrivals: number[];
}

export interface DeviceData {
  heartbeat?: HeartbeatPayload;
  global_position?: GlobalPositionPayload;
  attitude?: AttitudePayload;
  battery?: BatteryPayload;
  flight_status?: FlightStatusPayload;
  video?: VideoPayload;
  dock?: DockPayload;
  custom?: Record<string, unknown>;
  updatedAt?: Record<string, number>;
}

const CORE_ATTRIBUTES = new Set<string>([
  'heartbeat',
  'global_position',
  'attitude',
  'battery',
  'flight_status',
  'video',
  'dock',
]);
const MAX_DEVICE_ALERTS = 15;

export interface RigAlert extends AlertPayload {
  id: string;
  deviceId: string;
  actionLabel?: string;
  actionCoord?: { latitude: number; longitude: number };
  onAction?: () => void;
}

const MAX_ALERTS = 20;
const MAX_TRACK = 2000;
const SELECTED_DRONE_STORAGE_KEY = 'flytbase_selected_drone';

function readStoredSelectedDrone(): string | null {
  try {
    return typeof window !== 'undefined' ? localStorage.getItem(SELECTED_DRONE_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

function writeStoredSelectedDrone(deviceId: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (!deviceId) localStorage.removeItem(SELECTED_DRONE_STORAGE_KEY);
    else localStorage.setItem(SELECTED_DRONE_STORAGE_KEY, deviceId);
  } catch {
    // ignore storage errors
  }
}

function sameTrackPoint(a: TrackPoint, b: TrackPoint): boolean {
  return Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7 && Math.abs(a[2] - b[2]) < 0.05;
}

/** Caps to MAX_TRACK while keeping index 0 (dock origin) anchored. */
function capTrackKeepingOrigin(pts: TrackPoint[]): TrackPoint[] {
  if (pts.length <= MAX_TRACK) return pts;
  const excess = pts.length - MAX_TRACK;
  return [pts[0], ...pts.slice(1 + excess)];
}

function mergeTrackLists(history: TrackPoint[] | undefined, live: TrackPoint[] | undefined): TrackPoint[] {
  const hist = history ?? [];
  let tail = live ?? [];
  if (hist.length > 0 && tail.length > 0 && sameTrackPoint(hist[0], tail[0])) {
    tail = tail.slice(1);
  }
  const combined: TrackPoint[] = [];
  for (const pt of [...hist, ...tail]) {
    if (combined.length === 0 || !sameTrackPoint(combined[combined.length - 1], pt)) {
      combined.push(pt);
    }
  }
  return capTrackKeepingOrigin(combined);
}

let alertSeq = 0;

export interface TelemetryState {
  devices: DeviceInfo[];
  selectedDeviceId: string | null;
  data: Record<string, DeviceData>;
  track: Record<string, TrackPoint[]>;
  returnTrack: Record<string, TrackPoint[]>;
  alerts: RigAlert[];
  deviceAlerts: Record<string, RigAlert[]>;
  videoStates: Record<string, string>;
  videoHealth: Record<string, VideoHealthInfo>;
  signalHealth: Record<string, DeviceSignalHealth>;
  /** Bumped by panTo(); the map flies to the device when it sees a new seq. */
  panRequest: { deviceId: string; seq: number } | null;
  /** Bumped by panToCoord(); the map flies to a specific lat/lon (e.g. participant location). */
  panCoordRequest: { latitude: number; longitude: number; seq: number } | null;
  setDevices: (devices: DeviceInfo[]) => void;
  select: (deviceId: string) => void;
  panTo: (deviceId: string) => void;
  panToCoord: (latitude: number, longitude: number) => void;
  applyPayload: (deviceId: string, attribute: TelemetryAttribute, payload: unknown) => void;
  hydrateTracks: (tracks: { track: Record<string, TrackPoint[]>; returnTrack: Record<string, TrackPoint[]> }) => void;
  pushAlert: (
    deviceId: string,
    alert: AlertPayload,
    action?: {
      actionLabel?: string;
      actionCoord?: { latitude: number; longitude: number };
      onAction?: () => void;
      recordDeviceHistory?: boolean;
    },
  ) => void;
  setVideoStreamState: (deviceId: string, state: string | null) => void;
  setVideoHealth: (deviceId: string, health: VideoHealthInfo | null) => void;
  dismissAlert: (id: string) => void;
  reset: () => void;
}

export const useTelemetryStore = create<TelemetryState>((set, get) => ({
  devices: [],
  selectedDeviceId: readStoredSelectedDrone(),
  panRequest: null,
  panCoordRequest: null,
  data: {},
  track: {},
  returnTrack: {},
  alerts: [],
  deviceAlerts: {},
  videoStates: {},
  videoHealth: {},
  signalHealth: {},

  setDevices(devices) {
    const {
      selectedDeviceId: current,
      data,
      track,
      returnTrack,
      deviceAlerts,
      videoStates,
      videoHealth,
      signalHealth,
    } = get();
    const ids = new Set(devices.map((d) => d.id));
    const stillThere = current !== null && ids.has(current);
    const firstDrone = devices.find((d) => d.type === 'drone')?.id ?? devices[0]?.id ?? null;
    const prune = <T,>(rec: Record<string, T>): Record<string, T> =>
      Object.fromEntries(Object.entries(rec).filter(([id]) => ids.has(id)));
    set({
      devices,
      selectedDeviceId: stillThere ? current : firstDrone,
      data: prune(data),
      track: prune(track),
      returnTrack: prune(returnTrack),
      deviceAlerts: prune(deviceAlerts),
      videoStates: prune(videoStates),
      videoHealth: prune(videoHealth),
      signalHealth: prune(signalHealth),
    });
  },

  select(deviceId) {
    writeStoredSelectedDrone(deviceId);
    set({ selectedDeviceId: deviceId });
  },

  panTo(deviceId) {
    set({ panRequest: { deviceId, seq: (get().panRequest?.seq ?? 0) + 1 } });
  },

  panToCoord(latitude, longitude) {
    set({ panCoordRequest: { latitude, longitude, seq: (get().panCoordRequest?.seq ?? 0) + 1 } });
  },

  applyPayload(deviceId, attribute, payload) {
    if (attribute === 'alerts') {
      get().pushAlert(deviceId, payload as AlertPayload, { recordDeviceHistory: true });
      return;
    }
    const receivedAt = Date.now();
    set((s) => {
      const prevData = s.data[deviceId];
      const nextUpdatedAt = { ...(prevData?.updatedAt ?? {}), [attribute]: receivedAt };
      const next: DeviceData = CORE_ATTRIBUTES.has(attribute)
        ? { ...(prevData ?? {}), [attribute]: payload, updatedAt: nextUpdatedAt }
        : {
            ...(prevData ?? {}),
            custom: { ...(prevData?.custom ?? {}), [attribute]: payload },
            updatedAt: nextUpdatedAt,
          };
      const patch: Partial<TelemetryState> = { data: { ...s.data, [deviceId]: next } };

      const prevHealth = s.signalHealth[deviceId] ?? { delayMs: 0, dropPct: 0, posArrivals: [] };
      const nowSynced = syncedNow();
      let nextDelay = prevHealth.delayMs;
      let nextArrivals = prevHealth.posArrivals;
      let nextDrop = prevHealth.dropPct;
      let healthChanged = false;

      const sourceTs =
        attribute === 'heartbeat'
          ? (payload as HeartbeatPayload)?.system_time
          : attribute === 'global_position'
            ? (payload as GlobalPositionPayload)?.timestamp
            : undefined;
      if (
        typeof sourceTs === 'number' &&
        sourceTs > 1_600_000_000_000 &&
        Math.abs(nowSynced - sourceTs) < 120_000
      ) {
        const lag = Math.max(0, nowSynced - sourceTs);
        nextDelay = prevHealth.delayMs === 0 ? Math.round(lag) : Math.round(prevHealth.delayMs * 0.4 + lag * 0.6);
        healthChanged = true;
      }

      if (attribute === 'global_position') {
        const lastArr = prevHealth.posArrivals[prevHealth.posArrivals.length - 1];
        const base = lastArr && receivedAt - lastArr >= 6000 ? [] : prevHealth.posArrivals;
        nextArrivals = [...base, receivedAt].filter((t) => receivedAt - t <= 8000);
        const span = nextArrivals.length >= 2 ? receivedAt - nextArrivals[0] : 0;
        if (nextArrivals.length >= 4 && span >= 4000) {
          const expected = Math.floor(span / 500) + 1;
          nextDrop = Math.max(0, Math.min(100, Math.round((1 - nextArrivals.length / expected) * 100)));
        } else {
          nextDrop = 0;
        }
        healthChanged = true;
      }

      if (healthChanged) {
        patch.signalHealth = {
          ...s.signalHealth,
          [deviceId]: { delayMs: nextDelay, dropPct: nextDrop, posArrivals: nextArrivals },
        };
      }

      if (attribute === 'flight_status') {
        const prevStatus = prevData?.flight_status?.flight_status;
        const nextStatus = (payload as FlightStatusPayload).flight_status;
        if (prevStatus === 'standby' && nextStatus === 'taking_off') {
          patch.track = { ...s.track, [deviceId]: [] };
          patch.returnTrack = { ...s.returnTrack, [deviceId]: [] };
        } else if (prevStatus !== 'landing' && nextStatus === 'landing') {
          const existing = s.track[deviceId] ?? [];
          const seed = existing.length > 0 ? [existing[existing.length - 1]] : [];
          patch.returnTrack = { ...s.returnTrack, [deviceId]: seed };
        }
      }

      if (attribute === 'global_position') {
        const gp = payload as GlobalPositionPayload;
        const p = gp.position;
        const pt: TrackPoint = [p.longitude, p.latitude, p.elevation];
        const prev = s.track[deviceId] ?? [];
        const isAirborne = next.flight_status?.flight_status !== undefined && next.flight_status.flight_status !== 'standby';
        const awayFromDock = (gp.home_position?.distance ?? 0) > 0.5 || p.height > 0.25;
        let base = prev;
        if (base.length === 0 && (isAirborne || awayFromDock) && gp.home_position) {
          const dockPt: TrackPoint = [
            gp.home_position.longitude,
            gp.home_position.latitude,
            p.elevation - p.height,
          ];
          base = sameTrackPoint(dockPt, pt) ? [] : [dockPt];
        }
        const appended = base.length > 0 && sameTrackPoint(base[base.length - 1], pt) ? base : [...base, pt];
        patch.track = { ...s.track, [deviceId]: capTrackKeepingOrigin(appended) };

        if (next.flight_status?.flight_status === 'landing') {
          const prevRet = s.returnTrack[deviceId] ?? [];
          const retAppended = [...prevRet, pt];
          patch.returnTrack = {
            ...s.returnTrack,
            [deviceId]: retAppended.length > MAX_TRACK ? retAppended.slice(-MAX_TRACK) : retAppended,
          };
        }
      }
      return patch;
    });
  },

  hydrateTracks(tracks) {
    set((s) => {
      const nextTrack = { ...s.track };
      for (const [id, hist] of Object.entries(tracks.track)) {
        if (hist.length > 0) nextTrack[id] = mergeTrackLists(hist, nextTrack[id]);
      }
      const nextReturn = { ...s.returnTrack };
      for (const [id, hist] of Object.entries(tracks.returnTrack)) {
        if (hist.length > 0) nextReturn[id] = mergeTrackLists(hist, nextReturn[id]);
      }
      return { track: nextTrack, returnTrack: nextReturn };
    });
  },

  pushAlert(deviceId, alert, action) {
    set((s) => {
      const entry: RigAlert = {
        ...alert,
        deviceId,
        id: `a-${++alertSeq}`,
        ...(action?.actionLabel ? { actionLabel: action.actionLabel } : {}),
        ...(action?.actionCoord ? { actionCoord: action.actionCoord } : {}),
        ...(action?.onAction ? { onAction: action.onAction } : {}),
      };
      const alerts = [...s.alerts, entry];
      const out: Partial<TelemetryState> = {
        alerts: alerts.length > MAX_ALERTS ? alerts.slice(-MAX_ALERTS) : alerts,
      };
      if (action?.recordDeviceHistory) {
        const prevDev = s.deviceAlerts[deviceId] ?? [];
        const nextDev = [entry, ...prevDev].slice(0, MAX_DEVICE_ALERTS);
        out.deviceAlerts = { ...s.deviceAlerts, [deviceId]: nextDev };
      }
      return out;
    });
  },

  setVideoStreamState(deviceId, state) {
    set((s) => {
      if (state === null) {
        const nextStates = { ...s.videoStates };
        const nextHealth = { ...s.videoHealth };
        delete nextStates[deviceId];
        delete nextHealth[deviceId];
        return { videoStates: nextStates, videoHealth: nextHealth };
      }
      const prevH = s.videoHealth[deviceId];
      return {
        videoStates: { ...s.videoStates, [deviceId]: state },
        videoHealth: {
          ...s.videoHealth,
          [deviceId]: { ...(prevH ?? {}), state: state as VideoHealthInfo['state'] },
        },
      };
    });
  },

  setVideoHealth(deviceId, health) {
    set((s) => {
      if (health === null) {
        const nextStates = { ...s.videoStates };
        const nextHealth = { ...s.videoHealth };
        delete nextStates[deviceId];
        delete nextHealth[deviceId];
        return { videoStates: nextStates, videoHealth: nextHealth };
      }
      return {
        videoStates: { ...s.videoStates, [deviceId]: health.state },
        videoHealth: { ...s.videoHealth, [deviceId]: health },
      };
    });
  },

  dismissAlert(id) {
    set((s) => ({ alerts: s.alerts.filter((a) => a.id !== id) }));
  },

  reset() {
    writeStoredSelectedDrone(null);
    set({
      devices: [],
      selectedDeviceId: null,
      data: {},
      track: {},
      returnTrack: {},
      alerts: [],
      deviceAlerts: {},
      videoStates: {},
      videoHealth: {},
      signalHealth: {},
      panRequest: null,
      panCoordRequest: null,
    });
  },
}));
