import { useEffect, useMemo, useState } from 'react';
import {
  RESPONDER_TYPE_LABELS,
  type CreateChatMessageRequest,
  type GeoPoint,
  type IncidentAnnotation,
  type IncidentChatMessage,
  type IncidentContextRef,
  type IncidentParticipant,
  type ResponderType,
} from '@cockpit/protocol';
import { TESTIDS } from '../testids';

export interface ChatDraftSeed {
  seq: number;
  text?: string;
  mentionParticipantIds?: string[];
  context?: IncidentContextRef;
  priority?: boolean;
}

export interface ChatPanelViewProps {
  messages: IncidentChatMessage[];
  participants: IncidentParticipant[];
  annotations: IncidentAnnotation[];
  viewerParticipantId?: string;
  readOnly?: boolean;
  defaultLocation?: GeoPoint | null;
  selectedDroneId?: string | null;
  selectedDroneName?: string | null;
  selectedDroneCoord?: GeoPoint | null;
  selectedDroneSnapshot?: { altitudeM?: number; batteryPct?: number } | null;
  draftSeed?: ChatDraftSeed | null;
  onSendMessage: (body: CreateChatMessageRequest) => Promise<void>;
  onAckMessage: (msgId: string) => Promise<void>;
  onLocateCoord?: (coord: GeoPoint) => void;
  onLocateAnnotation?: (annId: string) => void;
  onSelectDrone?: (droneId: string) => void;
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function ChatPanelView({
  messages,
  participants,
  annotations,
  viewerParticipantId,
  readOnly = false,
  defaultLocation,
  selectedDroneId,
  selectedDroneName,
  selectedDroneCoord,
  selectedDroneSnapshot,
  draftSeed,
  onSendMessage,
  onAckMessage,
  onLocateCoord,
  onLocateAnnotation,
  onSelectDrone,
}: ChatPanelViewProps) {
  const [text, setText] = useState('');
  const [mentionIds, setMentionIds] = useState<string[]>([]);
  const [priority, setPriority] = useState(false);
  const [annotationId, setAnnotationId] = useState('');
  const [attachDrone, setAttachDrone] = useState(false);
  const [replyContext, setReplyContext] = useState<Pick<
    IncidentContextRef,
    'replyToMessageId' | 'replyToObservationId' | 'replyPreview'
  > | null>(null);
  const [sending, setSending] = useState(false);
  const [ackingId, setAckingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!draftSeed) return;
    if (draftSeed.text) {
      setText((prev) => {
        const prefix = draftSeed.text!;
        return prev.includes(prefix.trim()) ? prev : prev ? `${prev.trimEnd()} ${prefix}` : prefix;
      });
    }
    if (draftSeed.mentionParticipantIds?.length) {
      setMentionIds((prev) => Array.from(new Set([...prev, ...draftSeed.mentionParticipantIds!])));
    }
    if (draftSeed.context?.annotationId) setAnnotationId(draftSeed.context.annotationId);
    if (draftSeed.context?.droneId) setAttachDrone(true);
    if (draftSeed.context?.replyToMessageId || draftSeed.context?.replyToObservationId) {
      setReplyContext({
        ...(draftSeed.context.replyToMessageId ? { replyToMessageId: draftSeed.context.replyToMessageId } : {}),
        ...(draftSeed.context.replyToObservationId
          ? { replyToObservationId: draftSeed.context.replyToObservationId }
          : {}),
        ...(draftSeed.context.replyPreview ? { replyPreview: draftSeed.context.replyPreview } : {}),
      });
    }
    if (draftSeed.priority) setPriority(true);
  }, [draftSeed]);

  const activeParticipants = useMemo(
    () => participants.filter((p) => p.presence !== 'left' && p.id !== viewerParticipantId),
    [participants, viewerParticipantId],
  );

  const activeGroupTags = useMemo(() => {
    const types = new Set<ResponderType>();
    for (const p of participants) {
      if (p.presence !== 'left' && p.role === 'responder' && p.responderType) {
        types.add(p.responderType);
      }
    }
    return Array.from(types);
  }, [participants]);

  const mentionAutocomplete = useMemo(() => {
    const match = /(?:^|\s)@([a-zA-Z0-9_#-]*)$/.exec(text);
    if (!match) return [];
    const q = match[1].toLowerCase();
    const candidates: Array<{ label: string; insert: string; pid?: string }> = [
      { label: '@all (Everyone)', insert: '@all ' },
      { label: '@droneteam (Drone Team)', insert: '@droneteam ' },
      { label: '@responders', insert: '@responders ' },
      ...activeGroupTags.map((t) => ({
        label: `@${t} (${RESPONDER_TYPE_LABELS[t]})`,
        insert: `@${t} `,
      })),
      ...activeParticipants.map((p) => ({
        label: `@${p.name}`,
        insert: `@${p.name} `,
        pid: p.id,
      })),
    ];
    return candidates
      .filter((c) => c.label.toLowerCase().includes(`@${q}`) || c.label.toLowerCase().includes(q))
      .slice(0, 6);
  }, [text, activeGroupTags, activeParticipants]);

  const appendTag = (tagText: string, pid?: string) => {
    setText((prev) => (prev && !prev.endsWith(' ') ? `${prev} ${tagText} ` : `${prev}${tagText} `));
    if (pid) setMentionIds((prev) => Array.from(new Set([...prev, pid])));
  };

  const applyMentionSuggestion = (insert: string, pid?: string) => {
    setText((prev) => prev.replace(/@([a-zA-Z0-9_#-]*)$/, insert));
    if (pid) setMentionIds((prev) => Array.from(new Set([...prev, pid])));
  };

  const pendingMyAcks = useMemo(
    () =>
      viewerParticipantId
        ? messages.filter(
            (m) =>
              m.targetParticipantIds.includes(viewerParticipantId) &&
              !m.acks.some((a) => a.participantId === viewerParticipantId),
          )
        : [],
    [messages, viewerParticipantId],
  );

  const ordered = useMemo(() => [...messages].reverse(), [messages]);

  const submitText = async (overrideText?: string, overridePriority?: boolean) => {
    const bodyText = (overrideText ?? text).trim();
    if (!bodyText || sending) return;
    setError(null);
    setSending(true);
    try {
      const ann = annotationId ? annotations.find((a) => a.id === annotationId) : undefined;
      const context: IncidentContextRef | undefined =
        ann || (attachDrone && selectedDroneId) || replyContext
          ? {
              ...(ann ? { annotationId: ann.id, annotationLabel: ann.label } : {}),
              ...(attachDrone && selectedDroneId
                ? {
                    droneId: selectedDroneId,
                    droneName: selectedDroneName ?? selectedDroneId,
                    droneSnapshot: {
                      ...(selectedDroneCoord ?? {}),
                      ...(selectedDroneSnapshot?.altitudeM !== undefined
                        ? { altitudeM: selectedDroneSnapshot.altitudeM }
                        : {}),
                      ...(selectedDroneSnapshot?.batteryPct !== undefined
                        ? { batteryPct: selectedDroneSnapshot.batteryPct }
                        : {}),
                      capturedAt: Date.now(),
                    },
                  }
                : {}),
              ...(replyContext ?? {}),
            }
          : undefined;
      const location = ann?.points[0] ?? defaultLocation ?? undefined;
      await onSendMessage({
        text: bodyText,
        priority: overridePriority ?? priority,
        ...(mentionIds.length > 0 ? { mentionParticipantIds: mentionIds } : {}),
        ...(context ? { context } : {}),
        ...(location ? { location } : {}),
      });
      if (!overrideText) {
        setText('');
        setMentionIds([]);
        setPriority(false);
        setAnnotationId('');
        setAttachDrone(false);
        setReplyContext(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send message');
    } finally {
      setSending(false);
    }
  };

  const handleAck = async (msgId: string) => {
    setAckingId(msgId);
    try {
      await onAckMessage(msgId);
    } finally {
      setAckingId(null);
    }
  };

  return (
    <div className="chat-panel" data-testid={TESTIDS.chatPanel}>
      {pendingMyAcks.length > 0 && !readOnly && (
        <div className="chat-msg-card is-priority needs-my-ack" data-testid="pending-ack-banner">
          <div className="chat-ack-row">
            <strong>
              Action Required ({pendingMyAcks.length} tagged message{pendingMyAcks.length === 1 ? '' : 's'})
            </strong>
            <button
              type="button"
              className="btn btn-primary btn-small"
              disabled={ackingId === pendingMyAcks[pendingMyAcks.length - 1].id}
              onClick={() => void handleAck(pendingMyAcks[pendingMyAcks.length - 1].id)}
              data-testid="banner-ack-btn"
            >
              Acknowledge Latest
            </button>
          </div>
          <span className="muted" style={{ fontSize: 11 }}>
            {pendingMyAcks[pendingMyAcks.length - 1].senderName}: “
            {pendingMyAcks[pendingMyAcks.length - 1].text.slice(0, 80)}”
          </span>
        </div>
      )}

      {!readOnly && (
        <form
          className="chat-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void submitText();
          }}
        >
          {replyContext && (
            <div className="field-feed-preview-meta">
              <span className="muted" style={{ fontSize: 11 }}>
                ↩ {replyContext.replyPreview ?? 'Linked item'}
              </span>
              <button type="button" className="btn-ghost btn-small" onClick={() => setReplyContext(null)}>
                Clear
              </button>
            </div>
          )}

          <div className="tag-chips-row" aria-label="Quick mention tags">
            <button type="button" className="tag-chip" onClick={() => appendTag('@all')}>
              @all
            </button>
            <button type="button" className="tag-chip" onClick={() => appendTag('@droneteam')}>
              @droneteam
            </button>
            <button type="button" className="tag-chip" onClick={() => appendTag('@responders')}>
              @responders
            </button>
            {activeGroupTags.map((t) => (
              <button key={t} type="button" className="tag-chip" onClick={() => appendTag(`@${t}`)}>
                @{t}
              </button>
            ))}
          </div>

          <textarea
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Message incident room — tag @all, @fire, @droneteam, or @name (tagged recipients must acknowledge)…"
            data-testid={TESTIDS.chatInput}
          />

          {mentionAutocomplete.length > 0 && (
            <div className="tag-chips-row" role="listbox" aria-label="Mention suggestions">
              {mentionAutocomplete.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  className="tag-chip"
                  onClick={() => applyMentionSuggestion(s.insert, s.pid)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          )}

          <div className="tag-chips-row" aria-label="One-tap quick replies">
            {['Copy / On it', 'Pulling back now', 'Sector clear', '@droneteam Eyes here'].map((preset) => (
              <button
                key={preset}
                type="button"
                className="tag-chip"
                disabled={sending}
                onClick={() => void submitText(preset, false)}
              >
                ⚡ {preset}
              </button>
            ))}
          </div>

          {annotations.length > 0 && (
            <select
              className="context-select"
              value={annotationId}
              onChange={(e) => setAnnotationId(e.target.value)}
              aria-label="Attach map annotation context"
            >
              <option value="">Attach Map Pin / Area Context (optional)</option>
              {annotations.map((ann) => (
                <option key={ann.id} value={ann.id}>
                  📍 {ann.label} ({ann.kind})
                </option>
              ))}
            </select>
          )}

          <div className="field-feed-controls">
            <button
              type="button"
              className={`tag-chip${priority ? ' priority-on' : ''}`}
              onClick={() => setPriority((v) => !v)}
              aria-pressed={priority}
            >
              {priority ? '🚨 Priority ON' : '🚨 Priority'}
            </button>
            {selectedDroneId && (
              <label className="field-feed-gps-check">
                <input
                  type="checkbox"
                  checked={attachDrone}
                  onChange={(e) => setAttachDrone(e.target.checked)}
                />
                <span>Ref {selectedDroneName ?? selectedDroneId}</span>
              </label>
            )}
            <button
              type="submit"
              className="btn btn-primary btn-small"
              disabled={sending || !text.trim()}
              data-testid={TESTIDS.chatSendBtn}
              style={{ marginLeft: 'auto' }}
            >
              {sending ? 'Sending…' : 'Send'}
            </button>
          </div>
          {error && <div className="form-error">{error}</div>}
        </form>
      )}

      <div className="chat-messages-list">
        {ordered.length === 0 ? (
          <div className="muted" style={{ fontSize: 12 }}>
            No messages yet. Tag <code>@all</code>, <code>@droneteam</code>, <code>@fire</code>, or a teammate to send an alert requiring acknowledgment.
          </div>
        ) : (
          ordered.map((msg) => {
            const isTarget = viewerParticipantId ? msg.targetParticipantIds.includes(viewerParticipantId) : false;
            const myAck = viewerParticipantId ? msg.acks.find((a) => a.participantId === viewerParticipantId) : undefined;
            const needsMyAck = !readOnly && isTarget && !myAck;
            const targetTotal = msg.targetParticipantIds.length;
            return (
              <article
                key={msg.id}
                className={`chat-msg-card${msg.priority ? ' is-priority' : ''}${needsMyAck ? ' needs-my-ack' : ''}`}
                data-testid={`chat-msg-${msg.id}`}
              >
                <div className="field-feed-card-head">
                  <div className="field-feed-author">
                    <strong>{msg.senderName}</strong>
                    {msg.senderId === viewerParticipantId && <span className="pill pill-self">YOU</span>}
                    <span className={`pill pill-role-${msg.senderRole}`}>{msg.senderRole.toUpperCase()}</span>
                    {msg.priority && <span className="pill pill-priority">PRIORITY</span>}
                  </div>
                  <span className="activity-time">{formatClock(msg.createdAt)}</span>
                </div>

                {msg.tags.length > 0 && (
                  <div className="chat-msg-tags">
                    {msg.tags.map((t, idx) => (
                      <span key={`${t.raw}-${idx}`} className="pill pill-tag">
                        {t.raw}
                      </span>
                    ))}
                  </div>
                )}

                {msg.context?.replyPreview && (
                  <div className="muted" style={{ fontSize: 11, borderLeft: '2px solid var(--outline-secondary)', paddingLeft: 6 }}>
                    ↩ {msg.context.replyPreview}
                  </div>
                )}

                <p className="field-feed-note">{msg.text}</p>

                {(msg.context?.annotationId || msg.context?.droneId || msg.location) && (
                  <div className="context-chips-row">
                    {msg.context?.annotationId && (
                      <button
                        type="button"
                        className="context-pill"
                        onClick={() => onLocateAnnotation?.(msg.context!.annotationId!)}
                      >
                        📍 {msg.context.annotationLabel ?? 'Linked Marker'}
                      </button>
                    )}
                    {msg.context?.droneId && (
                      <button
                        type="button"
                        className="context-pill"
                        onClick={() => onSelectDrone?.(msg.context!.droneId!)}
                      >
                        🛸 {msg.context.droneName ?? msg.context.droneId}
                        {msg.context.droneSnapshot?.batteryPct !== undefined
                          ? ` · ${Math.round(msg.context.droneSnapshot.batteryPct)}%`
                          : ''}
                      </button>
                    )}
                    {!msg.context?.annotationId && msg.location && onLocateCoord && (
                      <button
                        type="button"
                        className="context-pill"
                        onClick={() => onLocateCoord(msg.location!)}
                      >
                        🧭 {msg.location.latitude.toFixed(4)}, {msg.location.longitude.toFixed(4)}
                      </button>
                    )}
                  </div>
                )}

                {(targetTotal > 0 || msg.acks.length > 0 || !readOnly) && (
                  <div className="chat-ack-row">
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                      {targetTotal > 0 && (
                        <span
                          className={`ack-pill${msg.acks.length >= targetTotal ? '' : ' pending'}`}
                          title={
                            msg.acks.length > 0
                              ? msg.acks.map((a) => `${a.participantName} @ ${formatClock(a.ackedAt)}`).join('\n')
                              : 'Waiting for acknowledgments'
                          }
                          data-testid={`chat-ack-count-${msg.id}`}
                        >
                          Ack {msg.acks.length}/{targetTotal}
                        </span>
                      )}
                      {msg.acks.map((a) => (
                        <span key={a.participantId} className="muted" style={{ fontSize: 10 }}>
                          ✓ {a.participantName} ({formatClock(a.ackedAt)})
                        </span>
                      ))}
                    </div>
                    <div style={{ display: 'flex', gap: 5 }}>
                      {needsMyAck && (
                        <button
                          type="button"
                          className="btn btn-primary btn-small"
                          disabled={ackingId === msg.id}
                          onClick={() => void handleAck(msg.id)}
                          data-testid={`chat-ack-btn-${msg.id}`}
                        >
                          {ackingId === msg.id ? 'Acking…' : 'Acknowledge'}
                        </button>
                      )}
                      {!readOnly && (
                        <button
                          type="button"
                          className="btn-ghost btn-small"
                          onClick={() =>
                            setReplyContext({
                              replyToMessageId: msg.id,
                              replyPreview: `${msg.senderName}: ${msg.text.slice(0, 60)}`,
                            })
                          }
                        >
                          Reply
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
