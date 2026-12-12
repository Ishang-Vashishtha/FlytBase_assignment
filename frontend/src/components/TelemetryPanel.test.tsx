import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { TelemetryPanel } from './TelemetryPanel';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';
import { setInjectedBugsForTest } from '../utils/bugFlags';

describe('TelemetryPanel (FR-3.2 unified detail & FR-3.3 dynamic fields)', () => {
  beforeEach(() => {
    useTelemetryStore.getState().reset();
    useTelemetryStore.getState().setDevices([
      { id: 'dock-1', type: 'dock', name: 'Dock 1', droneId: 'drone-1' },
      { id: 'drone-1', type: 'drone', name: 'Drone 1', dockId: 'dock-1' },
    ]);
  });

  afterEach(() => {
    setInjectedBugsForTest([]);
  });

  it('shows freshness badges, persistent drone warnings, core metrics, and dynamic custom telemetry fields', () => {
    const s = useTelemetryStore.getState();
    s.applyPayload('drone-1', 'heartbeat', {
      connected: true,
      system_time: Date.now(),
      device_heartbeat_timestamp: Date.now(),
      link_quality: 94,
    });
    s.applyPayload('drone-1', 'battery', {
      percent: 78,
      voltage: 23.4,
      temperature: 31,
      remaining_flight_time: 1200,
      cell_cycles: 42,
    });
    s.applyPayload('drone-1', 'flight_status', {
      flight_status: 'in_flight',
      mode: 'auto',
      in_air: true,
      armed: true,
    });
    s.applyPayload('drone-1', 'alerts', {
      level: 'info',
      code: 'TAKEOFF',
      message: 'Drone 1 taking off',
      timestamp: Date.now(),
    });
    s.applyPayload('drone-1', 'alerts', {
      level: 'warning',
      code: 'WIND_GUST',
      message: 'Crosswind 12 m/s near sector north',
      timestamp: Date.now(),
    });
    s.applyPayload('drone-1', 'video', { enabled: true, url: 'http://localhost:8889/drone-1/whep', mode: 'live' });
    s.setVideoStreamState('drone-1', 'playing');
    s.applyPayload('drone-1', 'thermal' as any, {
      hotspot_c: 86.4,
      flame_detected: true,
      zone: 'North Roof',
    });

    render(<TelemetryPanel />);

    expect(screen.getByTestId(TESTIDS.droneFreshnessRow)).toHaveTextContent('Link: Live');
    expect(screen.getByTestId(TESTIDS.droneFreshnessRow)).toHaveTextContent('Telemetry: Live');
    expect(screen.getByTestId(TESTIDS.droneFreshnessRow)).toHaveTextContent('Video: Live');
    expect(screen.getByTestId(TESTIDS.droneWarningsList)).toHaveTextContent('Warnings (1)');
    expect(screen.getByTestId(TESTIDS.droneWarningsList)).toHaveTextContent('WIND_GUST');
    expect(screen.getByTestId(TESTIDS.droneWarningsList)).not.toHaveTextContent('TAKEOFF');
    expect(screen.getByTestId(TESTIDS.telemetryBattery)).toHaveTextContent('78 %');

    const dyn = screen.getByTestId(TESTIDS.droneDynamicTelemetry);
    expect(dyn).toHaveTextContent('Battery · Cell Cycles');
    expect(dyn).toHaveTextContent('42');
    expect(dyn).toHaveTextContent('Thermal · Hotspot C');
    expect(dyn).toHaveTextContent('86.4');
    expect(dyn).toHaveTextContent('Thermal · Flame Detected');
    expect(dyn).toHaveTextContent('Yes');
    expect(dyn).toHaveTextContent('North Roof');
  });

  it('detects delay, packet drops, simulator offline, and video freeze/stutter/degrade/flicker faults', () => {
    const s = useTelemetryStore.getState();
    const now = Date.now();
    s.applyPayload('drone-1', 'heartbeat', {
      connected: true,
      system_time: now,
      device_heartbeat_timestamp: now,
      link_quality: 90,
    });
    s.applyPayload('drone-1', 'video', { enabled: true, url: 'http://localhost:8889/drone-1/whep', mode: 'live' });

    useTelemetryStore.setState((prev) => ({
      signalHealth: {
        ...prev.signalHealth,
        'drone-1': { delayMs: 1850, dropPct: 22, posArrivals: [now - 5000, now] },
      },
      data: {
        ...prev.data,
        'drone-1': {
          ...prev.data['drone-1'],
          updatedAt: { ...(prev.data['drone-1']?.updatedAt ?? {}), global_position: now },
        },
      },
      videoHealth: {
        'drone-1': {
          state: 'playing',
          fps: 3,
          width: 320,
          height: 180,
          frozen: true,
          stutter: true,
          degraded: true,
          flicker: true,
        },
      },
    }));

    render(<TelemetryPanel />);

    const faults = screen.getByTestId('drone-faults-detected');
    expect(faults).toHaveTextContent('Telemetry Delayed (+1.9s lag)');
    expect(faults).not.toHaveTextContent('Packet Drops');
    expect(faults).toHaveTextContent('Video Frozen / Stalled');
    expect(faults).toHaveTextContent('Video Flickering');
    expect(faults).toHaveTextContent('Video Stutter (~3 fps)');
    expect(faults).toHaveTextContent('Video Degraded (320×180)');

    // Pure packet drops (normal latency, 32% loss) triggers Packet Drops cleanly
    act(() => {
      useTelemetryStore.setState((prev) => ({
        signalHealth: {
          ...prev.signalHealth,
          'drone-1': { delayMs: 120, dropPct: 32, posArrivals: [now - 5000, now] },
        },
      }));
    });
    expect(screen.getByTestId('drone-faults-detected')).toHaveTextContent('Packet Drops (~32%)');
  });

  it('shows Video: Connecting without triggering Video Degraded on 2x2 un-decoded frame', () => {
    const s = useTelemetryStore.getState();
    const now = Date.now();
    s.applyPayload('drone-1', 'heartbeat', {
      connected: true,
      system_time: now,
      device_heartbeat_timestamp: now,
      link_quality: 95,
    });
    s.applyPayload('drone-1', 'video', { enabled: true, url: 'http://localhost:8889/drone-1/whep', mode: 'live' });
    s.setVideoHealth('drone-1', {
      state: 'connecting',
      frozen: false,
      stutter: false,
      degraded: false,
      flicker: false,
    });

    render(<TelemetryPanel />);
    expect(screen.getByTestId(TESTIDS.droneFreshnessRow)).toHaveTextContent('Video: Connecting');
    expect(screen.queryByTestId('drone-faults-detected')).not.toBeInTheDocument();
  });

  it('fails freshness honesty when stale_looks_live bug is injected and passes when disabled', () => {
    const s = useTelemetryStore.getState();
    const oldTs = Date.now() - 25_000;
    s.applyPayload('drone-1', 'heartbeat', {
      connected: true,
      system_time: oldTs,
      device_heartbeat_timestamp: oldTs,
      link_quality: 90,
    });
    useTelemetryStore.setState((prev) => ({
      data: {
        ...prev.data,
        'drone-1': {
          ...prev.data['drone-1'],
          updatedAt: { heartbeat: oldTs, global_position: oldTs },
        },
      },
    }));

    const { rerender } = render(<TelemetryPanel />);
    expect(screen.getByTestId(TESTIDS.droneFreshnessRow)).toHaveTextContent('Link: Stale');
    expect(screen.getByTestId('drone-faults-detected')).toHaveTextContent('Simulator Offline');

    act(() => {
      setInjectedBugsForTest(['stale_looks_live']);
    });
    rerender(<TelemetryPanel />);
    expect(screen.getByTestId(TESTIDS.droneFreshnessRow)).toHaveTextContent('Link: Live');
    expect(screen.queryByTestId('drone-faults-detected')).not.toBeInTheDocument();
  });
});
