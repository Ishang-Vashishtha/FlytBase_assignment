import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useTelemetryStore } from '../store/telemetry.store';
import { DeviceList } from './DeviceList';

describe('DeviceList low-battery RTH badge', () => {
  beforeEach(() => {
    useTelemetryStore.getState().reset();
    useTelemetryStore.getState().setDevices([
      { id: 'dock-1', type: 'dock', name: 'Dock 1', droneId: 'drone-1' },
      { id: 'drone-1', type: 'drone', name: 'Drone 1', dockId: 'dock-1' },
      { id: 'dock-2', type: 'dock', name: 'Dock 2', droneId: 'drone-2' },
      { id: 'drone-2', type: 'drone', name: 'Drone 2', dockId: 'dock-2' },
    ]);
  });

  it('shows Low Batt · RTH badge only for drones returning due to low battery', () => {
    const s = useTelemetryStore.getState();
    s.applyPayload('drone-1', 'battery', { percent: 14, voltage: 22.6, temperature: 30, remaining_flight_time: 140 });
    s.applyPayload('drone-1', 'flight_status', {
      flight_status: 'landing',
      mode: 'auto',
      in_air: true,
      armed: true,
      return_reason: 'low_battery',
    });

    s.applyPayload('drone-2', 'battery', { percent: 85, voltage: 24.5, temperature: 30, remaining_flight_time: 850 });
    s.applyPayload('drone-2', 'flight_status', {
      flight_status: 'landing',
      mode: 'auto',
      in_air: true,
      armed: true,
      return_reason: 'manual',
    });

    render(<DeviceList />);

    expect(screen.getByTestId('low-battery-rth-drone-1')).toHaveTextContent('Low Batt · RTH');
    expect(screen.queryByTestId('low-battery-rth-drone-2')).not.toBeInTheDocument();
  });
});
