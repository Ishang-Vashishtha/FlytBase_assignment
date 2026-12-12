import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Incident, IncidentHistoryItem } from '@cockpit/protocol';
import { useIncidentStore } from '../store/incident.store';
import { IncidentHistoryModal } from './IncidentHistoryModal';

const mockFetchIncidentHistory = vi.fn();
const mockFetchIncidentLog = vi.fn();

vi.mock('../api/incidents', () => ({
  fetchIncidentHistory: (...args: unknown[]) => mockFetchIncidentHistory(...args),
  fetchIncidentLog: (...args: unknown[]) => mockFetchIncidentLog(...args),
}));

function makeClosedIncident(id: string, title: string, ownerName: string): Incident {
  return {
    id,
    title,
    status: 'closed',
    location: { kind: 'point', points: [{ latitude: 18.52, longitude: 73.85 }] },
    droneIds: ['drone-1'],
    ownerName,
    startedAt: 1000,
    endedAt: 5000,
    updatedAt: 5000,
  };
}

describe('IncidentHistoryModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useIncidentStore.getState().reset();
  });

  it('shows combined closed history across all owners, filters mine vs other, and opens any log report', async () => {
    const incMine1 = makeClosedIncident('inc-a1', 'Mine Fire 1', 'Owner A');
    const incMine2 = makeClosedIncident('inc-a2', 'Mine Fire 2', 'Owner A');
    const incOther = makeClosedIncident('inc-b1', 'Other Spill 1', 'Owner B');

    useIncidentStore.getState().setOwnerSession(incMine1, 'tok-a1', {
      responderToken: null,
      observerToken: null,
      inviteLocked: false,
    });
    useIncidentStore.getState().setOwnerSession(incMine2, 'tok-a2', {
      responderToken: null,
      observerToken: null,
      inviteLocked: false,
    });
    useIncidentStore.getState().setActiveIncident(null);

    const history: IncidentHistoryItem[] = [
      { incident: incMine1, participantCount: 2, entryCount: 4 },
      { incident: incMine2, participantCount: 1, entryCount: 2 },
      { incident: incOther, participantCount: 3, entryCount: 6 },
    ];
    mockFetchIncidentHistory.mockResolvedValueOnce({ history });
    mockFetchIncidentLog.mockResolvedValueOnce({
      incident: incOther,
      participants: [],
      entries: [
        {
          id: 'l-1',
          timestamp: 2000,
          category: 'drone',
          source: 'Drone 1',
          event: 'Taking off',
          drone: { deviceId: 'drone-1', deviceName: 'Drone 1', headingDeg: 90, batteryPct: 98, distanceM: 0 },
        },
      ],
    });

    render(<IncidentHistoryModal onClose={vi.fn()} />);

    expect(await screen.findByText('Mine Fire 1')).toBeInTheDocument();
    expect(screen.getByText('Mine Fire 2')).toBeInTheDocument();
    expect(screen.getByText('Other Spill 1')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'All (3)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Created by Me (2)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Other Owners (1)' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Created by Me (2)' }));
    expect(screen.getByText('Mine Fire 1')).toBeInTheDocument();
    expect(screen.queryByText('Other Spill 1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Other Owners (1)' }));
    expect(screen.queryByText('Mine Fire 1')).not.toBeInTheDocument();
    const otherBtn = screen.getByText('Other Spill 1');
    fireEvent.click(otherBtn);

    await waitFor(() => {
      expect(mockFetchIncidentLog).toHaveBeenCalledWith('inc-b1', undefined);
    });
    expect(await screen.findByTestId('incident-log-modal')).toBeInTheDocument();
    expect(screen.getByText('Incident Log File — Other Spill 1')).toBeInTheDocument();
  });
});
