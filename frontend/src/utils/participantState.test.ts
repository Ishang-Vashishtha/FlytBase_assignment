import { describe, expect, it } from 'vitest';
import { PARTICIPANT_OFFLINE_AFTER_MS, type IncidentParticipant } from '@cockpit/protocol';
import { getParticipantVisualStatus } from './participantState';

function baseParticipant(overrides: Partial<IncidentParticipant> = {}): IncidentParticipant {
  return {
    id: 'p1',
    name: 'Responder 1',
    label: 'Responder 1',
    hasCustomName: false,
    role: 'responder',
    invitedBy: null,
    inviteTokenId: 'inv-1',
    joinedAt: 1000,
    connected: true,
    presence: 'online',
    ...overrides,
  };
}

describe('participantState (FR-2.2)', () => {
  it('distinguishes online (green), disconnected (yellow), and offline (gray)', () => {
    const now = 100_000;
    expect(getParticipantVisualStatus(baseParticipant({ presence: 'online' }), now)).toBe('online');

    // Recently disconnected (< 60s) -> yellow 'disconnected'
    expect(
      getParticipantVisualStatus(
        baseParticipant({
          presence: 'disconnected',
          connected: false,
          disconnectedAt: now - 10_000,
          location: {
            latitude: 18.5,
            longitude: 73.8,
            source: 'gps',
            updatedAt: now - 10_000,
            lastMovedAt: now - 10_000,
          },
        }),
        now,
      ),
    ).toBe('disconnected');

    // Disconnected >= 60s -> gray 'offline'
    expect(
      getParticipantVisualStatus(
        baseParticipant({
          presence: 'disconnected',
          connected: false,
          disconnectedAt: now - PARTICIPANT_OFFLINE_AFTER_MS - 1000,
          location: {
            latitude: 18.5,
            longitude: 73.8,
            source: 'gps',
            updatedAt: now - 70_000,
            lastMovedAt: now - 70_000,
          },
        }),
        now,
      ),
    ).toBe('offline');

    // Explicitly stopped GPS -> gray 'offline' even if socket still open
    expect(
      getParticipantVisualStatus(
        baseParticipant({
          presence: 'online',
          locationStoppedAt: now - 2000,
          location: {
            latitude: 18.5,
            longitude: 73.8,
            source: 'gps',
            updatedAt: now - 5000,
            lastMovedAt: now - 5000,
          },
        }),
        now,
      ),
    ).toBe('offline');
  });
});
