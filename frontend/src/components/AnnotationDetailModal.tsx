import { useState } from 'react';
import type {
  FieldObservation,
  IncidentAccessRole,
  IncidentActivityEvent,
  IncidentAnnotation,
  IncidentChatMessage,
  UpdateAnnotationRequest,
} from '@cockpit/protocol';
import { observationMediaUrl, type IncidentAuthHeaders } from '../api/incidents';

export interface AnnotationDetailModalProps {
  annotation: IncidentAnnotation;
  observations: FieldObservation[];
  messages: IncidentChatMessage[];
  activity: IncidentActivityEvent[];
  authCreds: IncidentAuthHeaders | null;
  viewerRole: IncidentAccessRole;
  viewerParticipantId?: string;
  readOnly?: boolean;
  onLocate: () => void;
  onAttachToFeed: () => void;
  onDiscussInChat: () => void;
  onAskDroneLook?: () => void;
  onUpdateAnnotation: (annId: string, body: UpdateAnnotationRequest) => Promise<void>;
  onDeleteAnnotation: (annId: string) => Promise<void>;
  onClose: () => void;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString();
}

export function AnnotationDetailModal({
  annotation,
  observations,
  messages,
  activity,
  authCreds,
  viewerRole,
  viewerParticipantId,
  readOnly = false,
  onLocate,
  onAttachToFeed,
  onDiscussInChat,
  onAskDroneLook,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onClose,
}: AnnotationDetailModalProps) {
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(annotation.label);
  const [note, setNote] = useState(annotation.note ?? '');
  const [busy, setBusy] = useState(false);

  const canModify =
    !readOnly &&
    (viewerRole === 'owner' ||
      viewerRole === 'responder' ||
      annotation.authorId === viewerParticipantId);

  const linkedObservations = observations.filter((o) => o.context?.annotationId === annotation.id);
  const linkedMessages = messages.filter((m) => m.context?.annotationId === annotation.id);
  const relatedActivity = activity.filter(
    (a) =>
      a.kind === 'annotation_changed' &&
      (a.actorName?.toLowerCase().includes(annotation.label.toLowerCase()) ?? false),
  );

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim() || busy) return;
    setBusy(true);
    try {
      await onUpdateAnnotation(annotation.id, { label: label.trim(), note: note.trim() });
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="annotation-detail-modal">
      <div className="modal-card log-modal-card">
        <div className="log-modal-header">
          <div>
            <h2>
              📍 {annotation.label}{' '}
              <span className="pill">{annotation.category.replace('_', ' ').toUpperCase()}</span>
              {annotation.status === 'resolved' && <span className="pill">RESOLVED</span>}
            </h2>
            <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
              {annotation.kind.toUpperCase()} · Created by {annotation.authorName} ({annotation.authorRole}) ·{' '}
              {formatTime(annotation.createdAt)}
              {annotation.updatedBy ? ` · Updated by ${annotation.updatedBy} (${formatTime(annotation.updatedAt)})` : ''}
            </div>
          </div>
          <button type="button" className="btn-ghost btn-small" onClick={onClose}>
            Close
          </button>
        </div>

        {annotation.note && !editing && (
          <div className="log-summary-desc" style={{ padding: '6px 10px', background: 'var(--bg-level-2)', borderRadius: 6 }}>
            <span className="muted">Note:</span> {annotation.note}
          </div>
        )}

        <div className="muted" style={{ fontSize: 11 }}>
          Coordinates:{' '}
          {annotation.points.map((p) => `${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)}`).join(' · ')}
        </div>

        {editing && (
          <form onSubmit={handleSaveEdit} className="ann-form-card">
            <input
              type="text"
              className="context-select"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Annotation label"
            />
            <input
              type="text"
              className="context-select"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Note (optional)"
            />
            <div className="ann-actions-row">
              <button type="submit" className="btn btn-primary btn-small" disabled={busy || !label.trim()}>
                Save Changes
              </button>
              <button type="button" className="btn-ghost btn-small" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </div>
          </form>
        )}

        <div className="ann-actions-row">
          <button
            type="button"
            className="btn btn-small btn-locate"
            onClick={() => {
              onLocate();
              onClose();
            }}
          >
            Locate on Map
          </button>
          {!readOnly && (
            <>
              <button
                type="button"
                className="btn btn-small"
                onClick={() => {
                  onAttachToFeed();
                  onClose();
                }}
              >
                + Attach Feed
              </button>
              <button
                type="button"
                className="btn btn-small"
                onClick={() => {
                  onDiscussInChat();
                  onClose();
                }}
              >
                Discuss in Chat
              </button>
              {onAskDroneLook && (
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    onAskDroneLook();
                    onClose();
                  }}
                >
                  🛸 Request Drone Look
                </button>
              )}
            </>
          )}
          {canModify && (
            <>
              <button type="button" className="btn btn-small" onClick={() => setEditing((v) => !v)}>
                Edit
              </button>
              <button
                type="button"
                className="btn btn-small"
                disabled={busy}
                onClick={() =>
                  void onUpdateAnnotation(annotation.id, {
                    status: annotation.status === 'resolved' ? 'active' : 'resolved',
                  })
                }
              >
                {annotation.status === 'resolved' ? 'Reopen' : 'Resolve'}
              </button>
              <button
                type="button"
                className="btn btn-danger btn-small"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void onDeleteAnnotation(annotation.id).finally(() => {
                    setBusy(false);
                    onClose();
                  });
                }}
              >
                Delete
              </button>
            </>
          )}
        </div>

        <div className="log-entries-list">
          <strong style={{ fontSize: 12 }}>
            Attached Field Feed ({linkedObservations.length})
          </strong>
          {linkedObservations.length === 0 ? (
            <div className="muted" style={{ fontSize: 12 }}>No photos, clips, or notes linked to this pin yet.</div>
          ) : (
            linkedObservations.map((obs) => {
              const src = obs.media ? observationMediaUrl(obs.media.url, authCreds) : null;
              return (
                <div key={obs.id} className="field-feed-card">
                  <div className="field-feed-card-head">
                    <strong>{obs.authorName}</strong>
                    <span className="muted" style={{ fontSize: 11 }}>{formatTime(obs.createdAt)}</span>
                  </div>
                  {obs.note && <p className="field-feed-note">{obs.note}</p>}
                  {src && obs.media?.kind === 'image' && (
                    <div className="field-feed-media">
                      <img src={src} alt={obs.media.fileName} />
                    </div>
                  )}
                </div>
              );
            })
          )}

          <strong style={{ fontSize: 12, marginTop: 6 }}>
            Linked Chat &amp; Tags ({linkedMessages.length})
          </strong>
          {linkedMessages.length === 0 ? (
            <div className="muted" style={{ fontSize: 12 }}>No chat messages reference this pin yet.</div>
          ) : (
            linkedMessages.map((m) => (
              <div key={m.id} className="chat-msg-card">
                <div className="field-feed-card-head">
                  <strong>{m.senderName}</strong>
                  <span className="muted" style={{ fontSize: 11 }}>{formatTime(m.createdAt)}</span>
                </div>
                <p className="field-feed-note">{m.text}</p>
                {m.targetParticipantIds.length > 0 && (
                  <span className="muted" style={{ fontSize: 11 }}>
                    Ack {m.acks.length}/{m.targetParticipantIds.length}
                  </span>
                )}
              </div>
            ))
          )}

          {relatedActivity.length > 0 && (
            <>
              <strong style={{ fontSize: 12, marginTop: 6 }}>
                Pin Activity History ({relatedActivity.length})
              </strong>
              {relatedActivity.map((ev) => (
                <div key={ev.id} className="activity-row">
                  <span className="activity-time">{new Date(ev.timestamp).toLocaleTimeString()}</span>
                  <span className="activity-text">
                    <strong>{ev.participantName}</strong> {ev.actorName}
                  </span>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
