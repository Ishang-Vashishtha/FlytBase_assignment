import { PARTICIPANT_OFFLINE_AFTER_MS, type IncidentParticipant } from '@cockpit/protocol';

export type ParticipantVisualStatus = 'online' | 'disconnected' | 'offline';

export function getParticipantVisualStatus(
  participant: IncidentParticipant,
  now = Date.now(),
): ParticipantVisualStatus {
  if (participant.presence === 'left') return 'offline';
  if (participant.locationStoppedAt) return 'offline';
  if (participant.presence === 'online') return 'online';
  if (participant.disconnectedAt && now - participant.disconnectedAt >= PARTICIPANT_OFFLINE_AFTER_MS) {
    return 'offline';
  }
  if (!participant.disconnectedAt && !participant.location) {
    return 'offline';
  }
  return 'disconnected';
}

export function formatRelativeAge(ts: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
}

export function getParticipantLastSeenTs(participant: IncidentParticipant): number {
  return (
    participant.location?.updatedAt ??
    participant.locationStoppedAt ??
    participant.disconnectedAt ??
    participant.joinedAt
  );
}
