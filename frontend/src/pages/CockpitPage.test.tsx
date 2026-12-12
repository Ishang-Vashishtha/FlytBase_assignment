import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Incident } from '@cockpit/protocol';

const mockFetchActiveIncident = vi.fn();

vi.mock('../api/client', () => ({
  apiFetch: vi.fn().mockResolvedValue({ devices: [] }),
}));

vi.mock('../api/incidents', () => ({
  fetchActiveIncident: (...args: unknown[]) => mockFetchActiveIncident(...args),
  fetchParticipants: vi.fn().mockResolvedValue({ participants: [] }),
  fetchDeviceTracks: vi.fn().mockResolvedValue({ track: {}, returnTrack: {} }),
  createIncident: vi.fn(),
  updateIncident: vi.fn(),
  endIncident: vi.fn(),
  rotateInvites: vi.fn(),
  createInvite: vi.fn(),
  deleteInvite: vi.fn(),
}));

vi.mock('../socket/socket-client', () => ({
  socketClient: {
    status: 'connected',
    fault: null,
    connect: vi.fn(),
    disconnect: vi.fn(),
    subscribe: vi.fn(() => () => undefined),
    onEvent: vi.fn(() => () => undefined),
    onError: vi.fn(() => () => undefined),
    onStatus: vi.fn(() => () => undefined),
    onFault: vi.fn(() => () => undefined),
  },
}));

vi.mock('../components/CesiumMap', () => ({
  CesiumMap: () => <div data-testid="mock-map" />,
}));

vi.mock('../components/VideoTile', () => ({
  VideoTile: () => <div data-testid="mock-video" />,
}));

import { CockpitPage } from './CockpitPage';
import { useIncidentStore } from '../store/incident.store';
import { useTelemetryStore } from '../store/telemetry.store';

describe('CockpitPage active incident status & timer (FR-2.1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useIncidentStore.getState().reset();
    useTelemetryStore.getState().reset();
  });

  it('shows distinctive live styling and running timers on top bar and drawer when incident is active', async () => {
    const startedAt = Date.now() - 95_000;
    const active: Incident = {
      id: 'inc-active',
      title: 'Refinery Leak',
      status: 'active',
      location: { kind: 'point', points: [{ latitude: 18.5, longitude: 73.8 }] },
      droneIds: ['drone-1'],
      ownerName: 'Owner',
      startedAt,
      endedAt: null,
      updatedAt: startedAt,
    };
    mockFetchActiveIncident.mockResolvedValueOnce({ active });

    render(
      <MemoryRouter>
        <CockpitPage />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('start-incident-btn')).toHaveClass('btn-incident-live');
    });
    const activeBtn = screen.getByTestId('start-incident-btn');
    expect(activeBtn).toHaveTextContent('ACTIVE');
    expect(screen.getByTestId('cockpit-incident-timer')).toHaveTextContent(/01:3[56]/);

    fireEvent.click(activeBtn);
    const drawerTimer = await screen.findByTestId('drawer-incident-timer');
    expect(drawerTimer).toHaveTextContent(/Running 01:3[56]/);
  });
});
