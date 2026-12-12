import { useMemo, useState } from 'react';
import type {
  FieldObservation,
  GeoPoint,
  IncidentAnnotation,
  IncidentBriefReport,
  IncidentChatMessage,
} from '@cockpit/protocol';
import { TESTIDS } from '../testids';
import { formatElapsed } from '../utils/time';

export interface SituationBriefModalProps {
  brief: IncidentBriefReport;
  viewerParticipantId?: string;
  isLateJoinAuto?: boolean;
  onAckMessage?: (msgId: string) => Promise<void>;
  onLocateCoord?: (pt: GeoPoint) => void;
  onLocateAnnotation?: (ann: IncidentAnnotation) => void;
  onClose: () => void;
}

type BriefFilter = 'all' | 'orders' | 'drones' | 'feed';

export function SituationBriefModal({
  brief,
  viewerParticipantId,
  isLateJoinAuto = false,
  onAckMessage,
  onLocateCoord,
  onLocateAnnotation,
  onClose,
}: SituationBriefModalProps) {
  const [filter, setFilter] = useState<BriefFilter>('all');
  const [ackingId, setAckingId] = useState<string | null>(null);
  const { incident, entries, observations, annotations, messages, serverTime, activeParticipantsCount } = brief;

  const pendingAcks: IncidentChatMessage[] = useMemo(() => {
    if (!viewerParticipantId) return [];
    return messages.filter(
      (m) =>
        m.targetParticipantIds.includes(viewerParticipantId) &&
        !m.acks.some((a) => a.participantId === viewerParticipantId),
    );
  }, [messages, viewerParticipantId]);

  const filteredTimeline = useMemo(() => {
    if (filter === 'all') return entries;
    if (filter === 'drones') return entries.filter((e) => e.category === 'drone' || e.category === 'simulator');
    if (filter === 'orders') {
      return entries.filter(
        (e) =>
          e.event.includes('message') ||
          e.event.includes('Acknowledged') ||
          e.event.includes('annotation') ||
          e.category === 'incident',
      );
    }
    return entries.filter((e) => e.event.includes('observation') || e.event.includes('stream'));
  }, [entries, filter]);

  const locChangesCount = Math.max(0, (incident.locationHistory?.length ?? 1) - 1);
  const activePins = annotations.filter((a) => a.status === 'active');

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Incident Situation Brief"
      data-testid={TESTIDS.briefModal}
    >
      <div className="modal-card log-modal-card">
        <div className="log-modal-header">
          <div>
            <h2>
              {isLateJoinAuto ? 'Late-Joiner Situation Brief' : 'Situation Brief'} — {incident.title}
            </h2>
            <div className="muted" style={{ fontSize: 11 }}>
              Chronological catch-up · Running {formatElapsed(incident.startedAt, serverTime)} ·{' '}
              {activeParticipantsCount} active participant{activeParticipantsCount === 1 ? '' : 's'} ·{' '}
              {locChangesCount} zone change{locChangesCount === 1 ? '' : 's'}
            </div>
          </div>
          <button type="button" className="btn btn-primary btn-small" onClick={onClose}>
            {isLateJoinAuto ? 'Caught Up · Enter Map' : 'Close'}
          </button>
        </div>

        <div className="log-report-summary">
          <div className="log-summary-grid">
            <div>
              <span className="muted">Severity:</span>{' '}
              <strong>{(incident.severity ?? 'unset').toUpperCase()}</strong>
            </div>
            <div>
              <span className="muted">Category:</span> {(incident.category ?? 'unset').toUpperCase()}
            </div>
            <div>
              <span className="muted">Drones:</span> {incident.droneIds.join(', ') || 'None'}
            </div>
            <div>
              <span className="muted">Active Pins:</span> {activePins.length}
            </div>
            <div>
              <span className="muted">Feed Posts:</span> {observations.length}
            </div>
            <div>
              <span className="muted">Chat Messages:</span> {messages.length}
            </div>
          </div>
          {incident.description && (
            <div className="log-summary-desc">
              <span className="muted">Owner Notes:</span> {incident.description}
            </div>
          )}
        </div>

        {pendingAcks.length > 0 && (
          <div className="chat-msg-card is-priority needs-my-ack">
            <strong style={{ fontSize: 12 }}>
              Pending Acknowledgments ({pendingAcks.length})
            </strong>
            {pendingAcks.map((m) => (
              <div key={m.id} className="chat-ack-row">
                <span style={{ fontSize: 12 }}>
                  <strong>{m.senderName}</strong>: “{m.text.slice(0, 90)}”
                </span>
                {onAckMessage && (
                  <button
                    type="button"
                    className="btn btn-primary btn-small"
                    disabled={ackingId === m.id}
                    onClick={() => {
                      setAckingId(m.id);
                      void onAckMessage(m.id).finally(() => setAckingId(null));
                    }}
                  >
                    {ackingId === m.id ? 'Acking…' : 'Acknowledge'}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {(activePins.length > 0 || observations.length > 0) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {activePins.slice(-4).map((ann) => (
              <button
                key={ann.id}
                type="button"
                className="context-pill"
                onClick={() => {
                  onLocateAnnotation?.(ann);
                  onClose();
                }}
              >
                📍 {ann.label}
              </button>
            ))}
            {observations.slice(-2).map((obs: FieldObservation) =>
              obs.location ? (
                <button
                  key={obs.id}
                  type="button"
                  className="context-pill"
                  onClick={() => {
                    onLocateCoord?.(obs.location!);
                    onClose();
                  }}
                >
                  📷 {obs.authorName}: {(obs.note || obs.sourceLabel || 'Observation').slice(0, 24)}
                </button>
              ) : null,
            )}
          </div>
        )}

        <div className="log-filter-bar" role="tablist">
          {(
            [
              ['all', `Chronological Events (${entries.length})`],
              ['orders', 'Orders, Chat & Pins'],
              ['feed', 'Field Feed & Video'],
              ['drones', 'Drones & Simulator'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={`btn btn-small ${filter === k ? 'btn-primary' : ''}`}
              onClick={() => setFilter(k)}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="log-entries-list">
          {filteredTimeline.length === 0 ? (
            <div className="empty-state">No events recorded under this filter yet.</div>
          ) : (
            filteredTimeline.map((entry) => (
              <div key={entry.id} className="log-entry-row">
                <div className="log-entry-top">
                  <span className="activity-time">{new Date(entry.timestamp).toLocaleTimeString()}</span>
                  <span className={`pill log-cat-pill log-cat-${entry.category}`}>{entry.category}</span>
                  <span className="log-entry-source">{entry.source}</span>
                  <span className="log-entry-event">{entry.event}</span>
                </div>
                {entry.details && <div className="log-entry-details">{entry.details}</div>}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
