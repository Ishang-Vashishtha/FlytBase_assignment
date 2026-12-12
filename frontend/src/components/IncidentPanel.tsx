import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type {
  IncidentCategory,
  IncidentSeverity,
  InviteRoleTarget,
  RotateInviteTarget,
} from '@cockpit/protocol';
import {
  createIncident,
  createInvite,
  deleteInvite,
  endIncident,
  rotateInvites,
  updateIncident,
} from '../api/incidents';
import { useIncidentStore } from '../store/incident.store';
import { useTelemetryStore } from '../store/telemetry.store';
import { IncidentSettingsFields, pointsToLocation } from './IncidentSettingsFields';
import { InviteLinksSection } from './InviteLinksSection';
import { TESTIDS } from '../testids';
import { formatClockTime, formatElapsed, syncedNow } from '../utils/time';

export function IncidentPanel() {
  const devices = useTelemetryStore((s) => s.devices);
  const drones = devices.filter((d) => d.type === 'drone');

  const active = useIncidentStore((s) => s.activeIncident);
  const ownerIncidentId = useIncidentStore((s) => s.ownerIncidentId);
  const ownerToken = useIncidentStore((s) => s.ownerToken);
  const ownerTokensByIncident = useIncidentStore((s) => s.ownerTokensByIncident);
  const lastClosedIncidentId = useIncidentStore((s) => s.lastClosedIncidentId);
  const invites = useIncidentStore((s) => s.invites);
  const drawerOpen = useIncidentStore((s) => s.drawerOpen);
  const drawingMode = useIncidentStore((s) => s.drawingMode);
  const draftPoints = useIncidentStore((s) => s.draftPoints);

  const setDrawerOpen = useIncidentStore((s) => s.setDrawerOpen);
  const setOwnerSession = useIncidentStore((s) => s.setOwnerSession);
  const setActiveIncident = useIncidentStore((s) => s.setActiveIncident);
  const setLastClosedIncidentId = useIncidentStore((s) => s.setLastClosedIncidentId);
  const setInvites = useIncidentStore((s) => s.setInvites);
  const startDrawing = useIncidentStore((s) => s.startDrawing);
  const undoDraftPoint = useIncidentStore((s) => s.undoDraftPoint);
  const clearDraftPoints = useIncidentStore((s) => s.clearDraftPoints);
  const stopDrawing = useIncidentStore((s) => s.stopDrawing);

  const isOwner = Boolean(active && ownerToken && ownerIncidentId === active.id);

  // Form fields (essentials + editable extras when active)
  const [title, setTitle] = useState('');
  const [selectedDrones, setSelectedDrones] = useState<string[]>([]);
  const [ownerName, setOwnerName] = useState('');
  const [category, setCategory] = useState<'' | IncidentCategory>('');
  const [severity, setSeverity] = useState<'' | IncidentSeverity>('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [now, setNow] = useState(() => syncedNow());

  useEffect(() => {
    if (!active || !drawerOpen) return;
    setNow(syncedNow());
    const t = setInterval(() => setNow(syncedNow()), 1000);
    return () => clearInterval(t);
  }, [active?.id, drawerOpen]);

  useEffect(() => {
    setError(null);
    setSavedNotice(null);
    setConfirmEnd(false);
    if (active) {
      setTitle(active.title);
      setSelectedDrones(active.droneIds);
      setOwnerName(active.ownerName);
      setCategory(active.category ?? '');
      setSeverity(active.severity ?? '');
      setDescription(active.description ?? '');
    } else {
      setTitle('');
      setSelectedDrones([]);
      setOwnerName('');
      setCategory('');
      setSeverity('');
      setDescription('');
    }
  }, [active, drawerOpen]);

  if (!drawerOpen) return null;

  const toggleDrone = (id: string) => {
    setSelectedDrones((prev) => (prev.includes(id) ? prev.filter((d) => d !== id) : [...prev, id]));
  };

  const draftLocation = pointsToLocation(draftPoints);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Incident title is required.');
      return;
    }
    if (!draftLocation) {
      setError('Draw a point (1 click) or area (3+ clicks) on the map.');
      return;
    }
    setSaving(true);
    try {
      const res = await createIncident({
        title: cleanTitle,
        location: draftLocation,
        droneIds: selectedDrones,
      });
      setOwnerSession(res.incident, res.ownerToken, res.invites);
      stopDrawing();
      clearDraftPoints();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active || !ownerToken) return;
    setError(null);
    setSavedNotice(null);
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Incident title cannot be empty.');
      return;
    }
    if (draftPoints.length > 0 && !draftLocation) {
      setError('Finish drawing (1 point or 3+ points), or clear the draft.');
      return;
    }
    setSaving(true);
    try {
      const res = await updateIncident(active.id, ownerToken, {
        title: cleanTitle,
        ownerName: ownerName.trim() || active.ownerName,
        droneIds: selectedDrones,
        location: draftLocation ?? undefined,
        category: category || null,
        severity: severity || null,
        description: description.trim() || null,
      });
      setActiveIncident(res.incident);
      stopDrawing();
      clearDraftPoints();
      setSavedNotice('Incident updated.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleRotate = async (target: RotateInviteTarget) => {
    if (!active || !ownerToken) return;
    setError(null);
    setSavedNotice(null);
    setSaving(true);
    try {
      const res = await rotateInvites(active.id, ownerToken, target);
      setInvites(res.invites);
      setSavedNotice(
        target === 'all'
          ? 'All invite links rotated — responders & observers disconnected.'
          : `${target === 'responder' ? 'Responder' : 'Observer'} link rotated & active ${target}s disconnected.`,
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteInvite = async (target: InviteRoleTarget) => {
    if (!active || !ownerToken) return;
    setError(null);
    setSavedNotice(null);
    setSaving(true);
    try {
      const res = await deleteInvite(active.id, { ownerToken }, target);
      setInvites(res.invites);
      setSavedNotice(`${target === 'responder' ? 'Responder' : 'Observer'} link deleted & invitees kicked.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateInvite = async (target: InviteRoleTarget) => {
    if (!active || !ownerToken) return;
    setError(null);
    setSavedNotice(null);
    setSaving(true);
    try {
      const res = await createInvite(active.id, { ownerToken }, target);
      setInvites(res.invites);
      setSavedNotice(`${target === 'responder' ? 'Responder' : 'Observer'} link generated.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleLock = async () => {
    if (!active || !ownerToken) return;
    setError(null);
    setSaving(true);
    try {
      const nextLocked = !active.inviteLocked;
      const res = await updateIncident(active.id, ownerToken, { inviteLocked: nextLocked });
      setActiveIncident(res.incident);
      if (invites) setInvites({ ...invites, inviteLocked: nextLocked });
      setSavedNotice(nextLocked ? 'New joins locked.' : 'New joins unlocked.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleEndIncident = async () => {
    if (!active || !ownerToken) return;
    setError(null);
    setSaving(true);
    const endedId = active.id;
    try {
      await endIncident(endedId, ownerToken);
      setConfirmEnd(false);
      setActiveIncident(null);
      setLastClosedIncidentId(endedId);
      setDrawerOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <aside className="incident-drawer" data-testid={TESTIDS.incidentDrawer}>
      <div className="incident-drawer-header">
        <div>
          <h2>{active ? 'Active Incident' : 'Start Incident'}</h2>
          <div className="incident-drawer-sub">
            {active ? `ID: ${active.id}` : 'Essentials only — edit extra details anytime once live'}
          </div>
        </div>
        <button type="button" className="btn-ghost btn-small" onClick={() => setDrawerOpen(false)}>
          Close
        </button>
      </div>

      {active && !isOwner ? (
        <div className="incident-drawer-body">
          <div className="incident-live-banner">
            <span className="pill pill-incident-live">ACTIVE</span>
            <span>Started {formatClockTime(active.startedAt)}</span>
            <span className="incident-timer" data-testid={TESTIDS.drawerIncidentTimer}>
              Running {formatElapsed(active.startedAt, now)}
            </span>
          </div>
          <div className="incident-readonly-note">
            Active incident <strong>{active.title}</strong> was initialized by{' '}
            <strong>{active.ownerName}</strong>. Only the owner can view invite links, edit it, or initialize another event.
          </div>
        </div>
      ) : (
        <form className="incident-drawer-body" onSubmit={active ? handleUpdate : handleCreate}>
          {active && (
            <div className="incident-live-banner">
              <span className="pill pill-incident-live">ACTIVE</span>
              <span>Started {formatClockTime(active.startedAt)}</span>
              <span className="incident-timer" data-testid={TESTIDS.drawerIncidentTimer}>
                Running {formatElapsed(active.startedAt, now)}
              </span>
            </div>
          )}
          {!active && lastClosedIncidentId && ownerTokensByIncident[lastClosedIncidentId] && (
            <Link
              to={`/incident/${lastClosedIncidentId}`}
              className="btn incident-room-link"
              onClick={() => setDrawerOpen(false)}
              data-testid={TESTIDS.openIncidentRoomBtn}
            >
              View Last Closed Incident &amp; Log →
            </Link>
          )}
          {active && (
            <Link
              to={`/incident/${active.id}`}
              className="btn btn-primary incident-room-link"
              data-testid={TESTIDS.openIncidentRoomBtn}
            >
              Open Incident Room (Owner) →
            </Link>
          )}

          {active && invites && (
            <InviteLinksSection
              incident={active}
              invites={invites}
              isOwner
              busy={saving}
              onRotate={handleRotate}
              onDelete={handleDeleteInvite}
              onCreate={handleCreateInvite}
              onToggleLock={handleToggleLock}
            />
          )}

          <IncidentSettingsFields
            active={active}
            title={title}
            onTitleChange={setTitle}
            drones={drones}
            selectedDrones={selectedDrones}
            onToggleDrone={toggleDrone}
            ownerName={ownerName}
            onOwnerNameChange={setOwnerName}
            category={category}
            onCategoryChange={setCategory}
            severity={severity}
            onSeverityChange={setSeverity}
            description={description}
            onDescriptionChange={setDescription}
            drawingMode={drawingMode}
            draftPointsCount={draftPoints.length}
            onStartDrawing={() => startDrawing(draftPoints.length > 0 ? draftPoints : [])}
            onStopDrawing={stopDrawing}
            onUndoDraftPoint={undoDraftPoint}
            onClearDraftPoints={clearDraftPoints}
          />

          {error && <div className="form-error">{error}</div>}
          {savedNotice && <div className="form-success">{savedNotice}</div>}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={saving}
            data-testid={TESTIDS.incidentSubmitBtn}
          >
            {saving ? 'Saving…' : active ? 'Save Incident Details' : 'Start Incident'}
          </button>

          {active && (
            <div className="incident-end-box">
              {!confirmEnd ? (
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={saving}
                  onClick={() => setConfirmEnd(true)}
                  data-testid={TESTIDS.endIncidentDrawerBtn}
                >
                  End Incident
                </button>
              ) : (
                <div className="incident-end-confirm" data-testid={TESTIDS.endIncidentModal}>
                  <div className="field-hint" style={{ color: 'var(--error-50)' }}>
                    End <strong>{active.title}</strong>? All responders &amp; observers will immediately lose live access.
                  </div>
                  <div className="draw-controls">
                    <button
                      type="button"
                      className="btn btn-danger btn-small"
                      disabled={saving}
                      onClick={() => void handleEndIncident()}
                      data-testid={TESTIDS.endIncidentConfirmBtn}
                    >
                      {saving ? 'Ending…' : 'Confirm End Incident'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-small"
                      disabled={saving}
                      onClick={() => setConfirmEnd(false)}
                      data-testid={TESTIDS.endIncidentCancelBtn}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </form>
      )}
    </aside>
  );
}
