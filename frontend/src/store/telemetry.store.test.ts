import { beforeEach, describe, expect, it } from 'vitest';
import { useTelemetryStore } from './telemetry.store';

const gp = (lat: number, lon: number) => ({
  position: { latitude: lat, longitude: lon, height: 10, elevation: 600, gps_satellites: 12 },
  speed: { horizontal: 5, vertical: 0 },
  home_position: { latitude: lat, longitude: lon, distance: 0 },
  timestamp: 1,
});

describe('telemetry store', () => {
  beforeEach(() => useTelemetryStore.getState().reset());

  it('selects the first drone when devices arrive', () => {
    useTelemetryStore.getState().setDevices([
      { id: 'dock-1', type: 'dock', name: 'Dock 1' },
      { id: 'drone-1', type: 'drone', name: 'Drone 1', dockId: 'dock-1' },
    ]);
    expect(useTelemetryStore.getState().selectedDeviceId).toBe('drone-1');
  });

  it('re-selects the first remaining drone and prunes data when a device is removed', () => {
    const s = useTelemetryStore.getState();
    s.setDevices([
      { id: 'drone-1', type: 'drone', name: 'Drone 1' },
      { id: 'drone-2', type: 'drone', name: 'Drone 2' },
    ]);
    s.select('drone-2');
    s.applyPayload('drone-2', 'battery', { percent: 40 });
    s.setDevices([{ id: 'drone-1', type: 'drone', name: 'Drone 1' }]);
    const after = useTelemetryStore.getState();
    expect(after.selectedDeviceId).toBe('drone-1');
    expect(after.data['drone-2']).toBeUndefined();
  });

  it('applies payloads per device and attribute', () => {
    useTelemetryStore.getState().applyPayload('drone-1', 'battery', { percent: 88 });
    expect(useTelemetryStore.getState().data['drone-1']?.battery).toEqual({ percent: 88 });
  });

  it('appends global_position to the track and caps it at 2000 points', () => {
    const s = useTelemetryStore.getState();
    for (let i = 0; i < 2010; i++) s.applyPayload('drone-1', 'global_position', gp(18 + i * 0.0001, 73));
    const track = useTelemetryStore.getState().track['drone-1'];
    expect(track).toHaveLength(2000);
    expect(track[track.length - 1][1]).toBeCloseTo(18 + 2009 * 0.0001);
  });

  it('routes the alerts attribute into the alert list, capped at 20', () => {
    const s = useTelemetryStore.getState();
    for (let i = 0; i < 25; i++) {
      s.applyPayload('drone-1', 'alerts', { level: 'warning', code: `c${i}`, message: `m${i}`, timestamp: i });
    }
    const alerts = useTelemetryStore.getState().alerts;
    expect(alerts).toHaveLength(20);
    expect(alerts[0].code).toBe('c5');
    expect(alerts[0].deviceId).toBe('drone-1');
    useTelemetryStore.getState().dismissAlert(alerts[0].id);
    expect(useTelemetryStore.getState().alerts).toHaveLength(19);
  });

  it('tracks return leg on landing and clears flight tracks on new takeoff', () => {
    const s = useTelemetryStore.getState();
    s.applyPayload('drone-1', 'flight_status', { flight_status: 'in_flight', mode: 'auto', in_air: true, armed: true });
    s.applyPayload('drone-1', 'global_position', gp(18.51, 73.81));
    s.applyPayload('drone-1', 'flight_status', { flight_status: 'landing', mode: 'auto', in_air: true, armed: true });
    s.applyPayload('drone-1', 'global_position', gp(18.5, 73.8));

    expect(useTelemetryStore.getState().returnTrack['drone-1']).toHaveLength(2);

    s.applyPayload('drone-1', 'flight_status', { flight_status: 'standby', mode: 'auto', in_air: false, armed: false });
    s.applyPayload('drone-1', 'flight_status', { flight_status: 'taking_off', mode: 'auto', in_air: true, armed: true });
    expect(useTelemetryStore.getState().track['drone-1']).toHaveLength(0);
    expect(useTelemetryStore.getState().returnTrack['drone-1']).toHaveLength(0);
  });

  it('starts track from dock via hydrateTracks and airborne home_position fallback, and keeps dock origin at 2000+ pts', () => {
    const s = useTelemetryStore.getState();
    // Simulate late-joining observer receiving 1 live airborne position first, then hydrating historical dock track
    s.applyPayload('drone-1', 'flight_status', { flight_status: 'in_flight', mode: 'auto', in_air: true, armed: true });
    s.applyPayload('drone-1', 'global_position', {
      position: { latitude: 18.55, longitude: 73.85, height: 30, elevation: 630, gps_satellites: 14 },
      speed: { horizontal: 10, vertical: 0 },
      home_position: { latitude: 18.50, longitude: 73.80, distance: 7000 },
      timestamp: 10,
    });
    expect(useTelemetryStore.getState().track['drone-1']?.[0]).toEqual([73.80, 18.50, 600]);

    // Hydrate with full dock history prepends dock & intermediate points before live point
    useTelemetryStore.getState().hydrateTracks({
      track: {
        'drone-1': [
          [73.80, 18.50, 600],
          [73.825, 18.525, 630],
        ],
      },
      returnTrack: {},
    });
    expect(useTelemetryStore.getState().track['drone-1']).toEqual([
      [73.80, 18.50, 600],
      [73.825, 18.525, 630],
      [73.85, 18.55, 630],
    ]);

    // Exceeding 2000 points keeps dock [0] anchored
    for (let i = 0; i < 2005; i++) {
      useTelemetryStore.getState().applyPayload('drone-1', 'global_position', {
        position: { latitude: 18.55 + (i + 1) * 0.0001, longitude: 73.85, height: 30, elevation: 630, gps_satellites: 14 },
        speed: { horizontal: 10, vertical: 0 },
        home_position: { latitude: 18.50, longitude: 73.80, distance: 7000 + i },
        timestamp: 20 + i,
      });
    }
    const longTrack = useTelemetryStore.getState().track['drone-1'];
    expect(longTrack).toHaveLength(2000);
    expect(longTrack[0]).toEqual([73.80, 18.50, 600]);
  });
});
