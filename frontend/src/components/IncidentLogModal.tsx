import { useMemo, useState } from 'react';
import {
  RESPONDER_TYPE_LABELS,
  type IncidentLogCategory,
  type IncidentLogReport,
} from '@cockpit/protocol';
import { observationMediaUrl } from '../api/incidents';
import { TESTIDS } from '../testids';

interface IncidentLogModalProps {
  report: IncidentLogReport;
  onClose: () => void;
}

type LogTab = 'timeline' | 'participants' | 'feed' | 'chat' | 'pins';
type LogFilter = 'all' | 'drone' | 'participant' | 'simulator';

function formatDuration(startMs: number, endMs: number): string {
  const totalSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function formatLocation(report: IncidentLogReport): string {
  const loc = report.incident.location;
  if (loc.kind === 'point') {
    const p = loc.points[0];
    return `Pin (${p.latitude.toFixed(5)}, ${p.longitude.toFixed(5)})`;
  }
  return `Polygon Area (${loc.points.length} vertices)`;
}

function categoryLabel(cat: IncidentLogCategory): string {
  if (cat === 'drone') return 'Drone';
  if (cat === 'participant') return 'Participant';
  if (cat === 'simulator') return 'Simulator';
  return 'Change';
}

export function IncidentLogModal({ report, onClose }: IncidentLogModalProps) {
  const [activeTab, setActiveTab] = useState<LogTab>('timeline');
  const [filter, setFilter] = useState<LogFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const {
    incident,
    participants,
    entries,
    observations = [],
    messages = [],
    annotations = [],
  } = report;

  const timelineEntries = useMemo(
    () =>
      entries.filter(
        (e) =>
          e.category !== 'incident' ||
          (e.event !== 'Incident started' && e.event !== 'Incident ended'),
      ),
    [entries],
  );

  const counts = useMemo(() => {
    let drone = 0;
    let participant = 0;
    let simulator = 0;
    for (const e of timelineEntries) {
      if (e.category === 'drone') drone += 1;
      else if (e.category === 'participant') participant += 1;
      else if (e.category === 'simulator') simulator += 1;
    }
    return { all: timelineEntries.length, drone, participant, simulator };
  }, [timelineEntries]);

  const filteredEntries = useMemo(() => {
    const byCat =
      filter === 'all' ? timelineEntries : timelineEntries.filter((e) => e.category === filter);
    const q = searchQuery.trim().toLowerCase();
    if (!q) return byCat;
    return byCat.filter(
      (e) =>
        e.source.toLowerCase().includes(q) ||
        e.event.toLowerCase().includes(q) ||
        (e.details?.toLowerCase().includes(q) ?? false),
    );
  }, [timelineEntries, filter, searchQuery]);

  const endedAt = incident.endedAt ?? incident.updatedAt;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Incident Log File"
      data-testid={TESTIDS.incidentLogModal}
    >
      <div className="modal-card log-modal-card">
        <div className="log-modal-header">
          <div>
            <h2>Incident Log File — {incident.title}</h2>
            <div className="muted" style={{ fontSize: 11 }}>
              Closed Read-Only Report · Incident ID: {incident.id}
            </div>
          </div>
          <button type="button" className="btn btn-small" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="log-report-summary">
          <div className="log-summary-grid">
            <div>
              <span className="muted">Owner:</span> <strong>{incident.ownerName}</strong>
            </div>
            <div>
              <span className="muted">Category:</span>{' '}
              {incident.category ? incident.category.toUpperCase() : 'Unset'}
            </div>
            <div>
              <span className="muted">Severity:</span>{' '}
              {incident.severity ? incident.severity.toUpperCase() : 'Unset'}
            </div>
            <div>
              <span className="muted">Started:</span>{' '}
              {new Date(incident.startedAt).toLocaleString()}
            </div>
            <div>
              <span className="muted">Ended:</span>{' '}
              {incident.endedAt ? new Date(incident.endedAt).toLocaleString() : '—'}
            </div>
            <div>
              <span className="muted">Duration:</span> {formatDuration(incident.startedAt, endedAt)}
            </div>
            <div>
              <span className="muted">Location:</span> {formatLocation(report)}
            </div>
            <div>
              <span className="muted">Assigned Drones:</span>{' '}
              {incident.droneIds.length > 0 ? incident.droneIds.join(', ') : 'None'}
            </div>
            <div>
              <span className="muted">Participants:</span> {participants.length}
            </div>
            <div>
              <span className="muted">Log Entries:</span> {timelineEntries.length}
            </div>
            <div>
              <span className="muted">Field Feed Items:</span> {report.observations?.length ?? 0}
            </div>
            <div>
              <span className="muted">Chat Messages:</span> {report.messages?.length ?? 0}
            </div>
            <div>
              <span className="muted">Map Annotations:</span> {report.annotations?.length ?? 0}
            </div>
          </div>
          {incident.description && (
            <div className="log-summary-desc">
              <span className="muted">Description:</span> {incident.description}
            </div>
          )}
          {participants.length > 0 && (
            <div className="log-participants-summary">
              <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>
                Participants Summary ({participants.length})
              </div>
              <div className="log-participants-chips">
                {participants.map((p) => {
                  const typeLabel = p.responderType
                    ? ` (${RESPONDER_TYPE_LABELS[p.responderType]})`
                    : '';
                  const inviter = p.invitedBy ? `invited by ${p.invitedBy.name}` : 'root';
                  return (
                    <span key={p.id} className="log-participant-chip">
                      <strong>{p.name}</strong> · {p.role}
                      {typeLabel} · {inviter} · {p.presence}
                    </span>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="log-filter-bar" role="tablist" aria-label="Reviewer report sections">
          {(
            [
              ['timeline', `Timeline (${timelineEntries.length})`],
              ['participants', `Who & When (${participants.length})`],
              ['feed', `Shared Feed (${observations.length})`],
              ['chat', `Chat & Acks (${messages.length})`],
              ['pins', `Map Pins (${annotations.length})`],
            ] as const
          ).map(([t, label]) => (
            <button
              key={t}
              type="button"
              className={`btn btn-small ${activeTab === t ? 'btn-primary' : ''}`}
              onClick={() => setActiveTab(t)}
              data-testid={`log-tab-${t}`}
            >
              {label}
            </button>
          ))}
        </div>

        {activeTab === 'timeline' && (
          <>
            <div className="log-filter-bar" role="tablist" aria-label="Filter log categories">
              <button
                type="button"
                className={`btn btn-small ${filter === 'all' ? 'btn-primary' : ''}`}
                onClick={() => setFilter('all')}
              >
                All ({counts.all})
              </button>
              <button
                type="button"
                className={`btn btn-small ${filter === 'drone' ? 'btn-primary' : ''}`}
                onClick={() => setFilter('drone')}
              >
                Drone ({counts.drone})
              </button>
              <button
                type="button"
                className={`btn btn-small ${filter === 'participant' ? 'btn-primary' : ''}`}
                onClick={() => setFilter('participant')}
              >
                Participant ({counts.participant})
              </button>
              <button
                type="button"
                className={`btn btn-small ${filter === 'simulator' ? 'btn-primary' : ''}`}
                onClick={() => setFilter('simulator')}
              >
                Simulator ({counts.simulator})
              </button>
              <input
                type="search"
                className="log-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search timeline events…"
                aria-label="Search timeline"
                data-testid="log-search-input"
              />
            </div>

            <div className="log-entries-list">
              {filteredEntries.length === 0 ? (
                <div className="empty-state">No log entries match this filter.</div>
              ) : (
                filteredEntries.map((entry) => (
                  <div key={entry.id} className="log-entry-row">
                    <div className="log-entry-top">
                      <span className="activity-time">
                        {new Date(entry.timestamp).toLocaleTimeString()}
                      </span>
                      <span className={`pill log-cat-pill log-cat-${entry.category}`}>
                        {categoryLabel(entry.category)}
                      </span>
                      <span className="log-entry-source">{entry.source}</span>
                      <span className="log-entry-event">{entry.event}</span>
                    </div>
                    {entry.details && <div className="log-entry-details">{entry.details}</div>}
                    {entry.drone && (
                      <div className="log-drone-metrics">
                        {entry.drone.flightStatus && (
                          <span>State: {entry.drone.flightStatus}</span>
                        )}
                        {entry.drone.headingDeg !== undefined && (
                          <span>Heading: {Math.round(entry.drone.headingDeg)}°</span>
                        )}
                        {entry.drone.batteryPct !== undefined && (
                          <span>Battery: {Math.round(entry.drone.batteryPct)}%</span>
                        )}
                        {entry.drone.distanceM !== undefined && (
                          <span>Distance: {Math.round(entry.drone.distanceM)} m</span>
                        )}
                        {entry.drone.altitudeM !== undefined && (
                          <span>Alt: {Math.round(entry.drone.altitudeM)} m</span>
                        )}
                        {entry.drone.latitude !== undefined &&
                          entry.drone.longitude !== undefined && (
                            <span>
                              Pos: {entry.drone.latitude.toFixed(5)}, {entry.drone.longitude.toFixed(5)}
                            </span>
                          )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {activeTab === 'participants' && (
          <div className="log-entries-list" data-testid="log-participants-panel">
            {participants.map((p) => {
              const typeLabel = p.responderType ? RESPONDER_TYPE_LABELS[p.responderType] : null;
              const endTs = p.leftAt ?? p.disconnectedAt ?? incident.endedAt ?? incident.updatedAt;
              return (
                <div key={p.id} className="log-entry-row">
                  <div className="log-entry-top">
                    <strong>{p.name}</strong>
                    <span className={`pill pill-role-${p.role}`}>{p.role.toUpperCase()}</span>
                    {typeLabel && <span className="pill">{typeLabel}</span>}
                    {p.readOnly && <span className="pill pill-readonly">READ-ONLY</span>}
                    <span className="pill">{p.presence}</span>
                  </div>
                  <div className="log-entry-details">
                    {p.invitedBy ? `Invited by ${p.invitedBy.name}` : 'Incident Root (Owner)'} · Joined{' '}
                    {new Date(p.joinedAt).toLocaleTimeString()} · Active span{' '}
                    {formatDuration(p.joinedAt, endTs)}
                    {p.leftAt ? ` · Left ${new Date(p.leftAt).toLocaleTimeString()}` : ''}
                    {!p.leftAt && p.disconnectedAt
                      ? ` · Disconnected ${new Date(p.disconnectedAt).toLocaleTimeString()}`
                      : ''}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {activeTab === 'feed' && (
          <div className="log-entries-list" data-testid="log-feed-panel">
            {observations.length === 0 ? (
              <div className="empty-state">No field observations were shared.</div>
            ) : (
              observations.map((obs) => {
                const src = obs.media ? observationMediaUrl(obs.media.url, null) : null;
                return (
                  <div key={obs.id} className="log-entry-row">
                    <div className="log-entry-top">
                      <span className="activity-time">{new Date(obs.createdAt).toLocaleTimeString()}</span>
                      <strong>{obs.authorName}</strong>
                      <span className={`pill pill-role-${obs.authorRole}`}>{obs.authorRole.toUpperCase()}</span>
                      {obs.sourceLabel && <span className="pill">{obs.sourceLabel}</span>}
                      {obs.context?.annotationLabel && <span className="pill">📍 {obs.context.annotationLabel}</span>}
                      {obs.context?.droneName && <span className="pill">🛸 {obs.context.droneName}</span>}
                    </div>
                    {obs.note && <div className="log-entry-details">{obs.note}</div>}
                    {src && obs.media && (
                      <div className="field-feed-media">
                        {obs.media.kind === 'image' ? (
                          <img src={src} alt={obs.media.fileName} onClick={() => setLightboxUrl(src)} />
                        ) : (
                          <video src={src} controls playsInline preload="metadata" />
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'chat' && (
          <div className="log-entries-list" data-testid="log-chat-panel">
            {messages.length === 0 ? (
              <div className="empty-state">No chat messages were recorded.</div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="log-entry-row">
                  <div className="log-entry-top">
                    <span className="activity-time">{new Date(m.createdAt).toLocaleTimeString()}</span>
                    <strong>{m.senderName}</strong>
                    <span className={`pill pill-role-${m.senderRole}`}>{m.senderRole.toUpperCase()}</span>
                    {m.priority && <span className="pill pill-priority">PRIORITY</span>}
                    {m.tags.map((t, idx) => (
                      <span key={`${t.raw}-${idx}`} className="pill pill-tag">{t.raw}</span>
                    ))}
                  </div>
                  <div className="log-entry-details" style={{ color: 'var(--text-1)' }}>{m.text}</div>
                  {m.targetParticipantIds.length > 0 && (
                    <div className="log-entry-details">
                      Acknowledged {m.acks.length}/{m.targetParticipantIds.length}
                      {m.acks.length > 0
                        ? `: ${m.acks
                            .map((a) => `${a.participantName} @ ${new Date(a.ackedAt).toLocaleTimeString()}`)
                            .join(', ')}`
                        : ' (none)'}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {activeTab === 'pins' && (
          <div className="log-entries-list" data-testid="log-pins-panel">
            {annotations.length === 0 ? (
              <div className="empty-state">No map annotations were placed.</div>
            ) : (
              annotations.map((ann) => (
                <div key={ann.id} className="log-entry-row">
                  <div className="log-entry-top">
                    <span className="activity-time">{new Date(ann.createdAt).toLocaleTimeString()}</span>
                    <strong>{ann.label}</strong>
                    <span className="pill">{ann.kind.toUpperCase()}</span>
                    <span className="pill">{ann.category.toUpperCase()}</span>
                    <span className="pill">{ann.status.toUpperCase()}</span>
                  </div>
                  <div className="log-entry-details">
                    Created by {ann.authorName} ({ann.authorRole})
                    {ann.updatedBy ? ` · Updated by ${ann.updatedBy} @ ${new Date(ann.updatedAt).toLocaleTimeString()}` : ''}
                    {ann.note ? ` · "${ann.note}"` : ''}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
      {lightboxUrl && (
        <div className="modal-backdrop" onClick={() => setLightboxUrl(null)} role="dialog" aria-modal="true">
          <div className="lightbox-card" onClick={(e) => e.stopPropagation()}>
            <img src={lightboxUrl} alt="Closed observation media" />
            <button type="button" className="btn btn-small" onClick={() => setLightboxUrl(null)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
