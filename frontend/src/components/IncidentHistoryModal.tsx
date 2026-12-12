import { useEffect, useMemo, useState } from 'react';
import type { IncidentHistoryItem, IncidentLogReport } from '@cockpit/protocol';
import { fetchIncidentHistory, fetchIncidentLog } from '../api/incidents';
import { useIncidentStore } from '../store/incident.store';
import { TESTIDS } from '../testids';
import { IncidentLogModal } from './IncidentLogModal';

interface IncidentHistoryModalProps {
  onClose: () => void;
}

type OwnerFilter = 'all' | 'mine' | 'other';

function formatDuration(startMs: number, endMs: number): string {
  const totalSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function IncidentHistoryModal({ onClose }: IncidentHistoryModalProps) {
  const ownerTokensByIncident = useIncidentStore((s) => s.ownerTokensByIncident);
  const [history, setHistory] = useState<IncidentHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilter>('all');
  const [selectedReport, setSelectedReport] = useState<IncidentLogReport | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchIncidentHistory()
      .then((res) => {
        if (!cancelled) setHistory(res.history);
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message || 'Failed to load incident history.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const counts = useMemo(() => {
    let mine = 0;
    let other = 0;
    for (const item of history) {
      if (ownerTokensByIncident[item.incident.id]) mine += 1;
      else other += 1;
    }
    return { all: history.length, mine, other };
  }, [history, ownerTokensByIncident]);

  const filtered = useMemo(() => {
    if (ownerFilter === 'all') return history;
    return history.filter((item) => {
      const isMine = Boolean(ownerTokensByIncident[item.incident.id]);
      return ownerFilter === 'mine' ? isMine : !isMine;
    });
  }, [history, ownerFilter, ownerTokensByIncident]);

  const handleOpenReport = async (incidentId: string) => {
    if (openingId) return;
    setOpeningId(incidentId);
    setError(null);
    try {
      const report = await fetchIncidentLog(incidentId, ownerTokensByIncident[incidentId]);
      setSelectedReport(report);
    } catch (err) {
      setError((err as Error).message || 'Failed to load incident report.');
    } finally {
      setOpeningId(null);
    }
  };

  if (selectedReport) {
    return (
      <IncidentLogModal
        report={selectedReport}
        onClose={() => setSelectedReport(null)}
      />
    );
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Incident History"
      data-testid={TESTIDS.incidentHistoryModal}
    >
      <div className="modal-card log-modal-card">
        <div className="log-modal-header">
          <div>
            <h2>All Closed Incidents History</h2>
            <div className="muted" style={{ fontSize: 11 }}>
              Combined reports across all owners ({counts.all} total) · Click any incident to open its log report
            </div>
          </div>
          <button type="button" className="btn btn-small" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="log-filter-bar" role="tablist" aria-label="Filter incidents by owner">
          <button
            type="button"
            className={`btn btn-small ${ownerFilter === 'all' ? 'btn-primary' : ''}`}
            onClick={() => setOwnerFilter('all')}
          >
            All ({counts.all})
          </button>
          <button
            type="button"
            className={`btn btn-small ${ownerFilter === 'mine' ? 'btn-primary' : ''}`}
            onClick={() => setOwnerFilter('mine')}
          >
            Created by Me ({counts.mine})
          </button>
          <button
            type="button"
            className={`btn btn-small ${ownerFilter === 'other' ? 'btn-primary' : ''}`}
            onClick={() => setOwnerFilter('other')}
          >
            Other Owners ({counts.other})
          </button>
        </div>

        {error && <div className="form-error">{error}</div>}

        <div className="log-entries-list">
          {loading ? (
            <div className="empty-state">Loading closed incidents…</div>
          ) : filtered.length === 0 ? (
            <div className="empty-state">No closed incidents match this filter.</div>
          ) : (
            filtered.map((item) => {
              const { incident, participantCount, entryCount } = item;
              const isMine = Boolean(ownerTokensByIncident[incident.id]);
              const endedAt = incident.endedAt ?? incident.updatedAt;
              return (
                <button
                  key={incident.id}
                  type="button"
                  className="history-item-btn"
                  disabled={openingId === incident.id}
                  onClick={() => void handleOpenReport(incident.id)}
                >
                  <div className="history-item-top">
                    <span className="history-item-title">{incident.title}</span>
                    <span className={`pill ${isMine ? 'history-tag-mine' : 'history-tag-other'}`}>
                      {isMine ? 'Created by Me' : `Other Owner · ${incident.ownerName}`}
                    </span>
                  </div>
                  <div className="history-item-meta">
                    <span>Ended: {new Date(endedAt).toLocaleString()}</span>
                    <span>Duration: {formatDuration(incident.startedAt, endedAt)}</span>
                    <span>Drones: {incident.droneIds.length}</span>
                    <span>Participants: {participantCount}</span>
                    <span>Logs: {entryCount}</span>
                    {incident.category && <span>Category: {incident.category.toUpperCase()}</span>}
                    {incident.severity && <span>Severity: {incident.severity.toUpperCase()}</span>}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
