import { beforeEach, describe, expect, it } from 'vitest';
import type { Incident } from '@cockpit/protocol';
import { useIncidentStore } from './incident.store';

const sampleIncident = (id = 'inc-1'): Incident => ({
  id,
  title: 'Park Search',
  status: 'active',
  location: { kind: 'point', points: [{ latitude: 18.5, longitude: 73.8 }] },
  droneIds: ['drone-1'],
  ownerName: 'Incident Owner',
  startedAt: 1000,
  endedAt: null,
  updatedAt: 1000,
});

describe('useIncidentStore', () => {
  beforeEach(() => {
    useIncidentStore.getState().reset();
  });

  it('tracks owner session and clears it if active incident changes or ends', () => {
    const inc1 = sampleIncident('inc-1');
    const invites = { responderToken: 'r-1', observerToken: 'o-1', inviteLocked: false };
    useIncidentStore.getState().setOwnerSession(inc1, 'secret-1', invites);
    expect(useIncidentStore.getState().ownerToken).toBe('secret-1');
    expect(useIncidentStore.getState().ownerIncidentId).toBe('inc-1');
    expect(useIncidentStore.getState().invites?.responderToken).toBe('r-1');

    useIncidentStore.getState().setActiveIncident(sampleIncident('inc-2'));
    expect(useIncidentStore.getState().ownerToken).toBeNull();
    expect(useIncidentStore.getState().ownerIncidentId).toBeNull();
    expect(useIncidentStore.getState().invites).toBeNull();
    // Closed/historical owner token map retains inc-1 token for read-only closed summary review
    expect(useIncidentStore.getState().ownerTokensByIncident['inc-1']).toBe('secret-1');

    // Setting a closed incident clears activeIncident without losing inc-1 review token
    useIncidentStore.getState().setActiveIncident({ ...inc1, status: 'closed', endedAt: 5000 });
    expect(useIncidentStore.getState().activeIncident).toBeNull();
    expect(useIncidentStore.getState().ownerTokensByIncident['inc-1']).toBe('secret-1');
  });

  it('manages map drawing draft points', () => {
    const s = useIncidentStore.getState();
    s.startDrawing();
    expect(useIncidentStore.getState().drawingMode).toBe(true);

    s.addDraftPoint({ latitude: 18.51, longitude: 73.81 });
    s.addDraftPoint({ latitude: 18.52, longitude: 73.82 });
    expect(useIncidentStore.getState().draftPoints).toHaveLength(2);

    s.undoDraftPoint();
    expect(useIncidentStore.getState().draftPoints).toHaveLength(1);

    s.clearDraftPoints();
    expect(useIncidentStore.getState().draftPoints).toHaveLength(0);

    s.stopDrawing();
    expect(useIncidentStore.getState().drawingMode).toBe(false);
  });
});
