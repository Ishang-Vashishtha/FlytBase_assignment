import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LowBatteryRthPrompt } from './LowBatteryRthPrompt';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';
import * as client from '../api/client';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useTelemetryStore.setState({ devices: [], data: {} });
});

function seedPrompt(now = Date.now()) {
  useTelemetryStore.setState({
    devices: [
      { id: 'drone-1', name: 'Drone 1', type: 'drone', dockId: 'dock-1' },
    ],
    data: {
      'drone-1': {
        flight_status: {
          flight_status: 'in_flight',
          mode: 'auto',
          in_air: true,
          armed: true,
          rth_prompt: {
            requestedAt: now,
            expiresAt: now + 15_000,
            batteryPct: 18,
            requiredPct: 14,
          },
        },
      },
    },
  });
}

describe('LowBatteryRthPrompt', () => {
  it('renders nothing when no drone has an active rth_prompt', () => {
    useTelemetryStore.setState({
      devices: [{ id: 'drone-1', name: 'Drone 1', type: 'drone', dockId: 'dock-1' }],
      data: {
        'drone-1': {
          flight_status: { flight_status: 'in_flight', mode: 'auto', in_air: true, armed: true },
        },
      },
    });
    render(<LowBatteryRthPrompt />);
    expect(screen.queryByTestId(TESTIDS.rthPromptModal)).toBeNull();
  });

  it('sends rth_confirm when Return to Dock (Default) is clicked', async () => {
    const spy = vi.spyOn(client, 'apiFetch').mockResolvedValue({});
    seedPrompt();
    render(<LowBatteryRthPrompt />);
    expect(screen.getByTestId(TESTIDS.rthPromptModal).textContent).toContain('Drone 1');
    expect(screen.getByTestId(TESTIDS.rthPromptModal).textContent).toContain('18%');
    fireEvent.click(screen.getByTestId(TESTIDS.rthConfirmBtn));
    expect(spy).toHaveBeenCalledWith('/api/control/command', {
      method: 'POST',
      body: { deviceId: 'drone-1', type: 'rth_confirm' },
    });
  });

  it('sends rth_continue when Keep Flying (Go On) is clicked', async () => {
    const spy = vi.spyOn(client, 'apiFetch').mockResolvedValue({});
    seedPrompt();
    render(<LowBatteryRthPrompt />);
    fireEvent.click(screen.getByTestId(TESTIDS.rthContinueBtn));
    expect(spy).toHaveBeenCalledWith('/api/control/command', {
      method: 'POST',
      body: { deviceId: 'drone-1', type: 'rth_continue' },
    });
  });
});
