import { useState } from 'react';
import type {
  AnnotationCategory,
  AnnotationShapeKind,
  CreateAnnotationRequest,
  FieldObservation,
  GeoPoint,
  IncidentAccessRole,
  IncidentAnnotation,
  IncidentChatMessage,
  UpdateAnnotationRequest,
} from '@cockpit/protocol';
import { TESTIDS } from '../testids';

const CATEGORY_OPTIONS: Array<{ value: AnnotationCategory; label: string }> = [
  { value: 'hazard', label: 'Hazard / Vent' },
  { value: 'person', label: 'Person / Rescue' },
  { value: 'staging', label: 'Staging / Upwind' },
  { value: 'structure', label: 'Structure / Tank' },
  { value: 'drone_request', label: 'Drone Eyes Request' },
  { value: 'perimeter', label: 'Cutoff / Perimeter Line' },
  { value: 'search_sector', label: 'Search Sector' },
  { value: 'general', label: 'General Pin' },
];

export interface AnnotationsPanelViewProps {
  annotations: IncidentAnnotation[];
  observations: FieldObservation[];
  messages: IncidentChatMessage[];
  viewerRole: IncidentAccessRole;
  viewerParticipantId?: string;
  readOnly?: boolean;
  drawMode: AnnotationShapeKind | null;
  draftPoints: GeoPoint[];
  onStartDraw: (kind: AnnotationShapeKind) => void;
  onUndoPoint: () => void;
  onClearPoints: () => void;
  onCancelDraw: () => void;
  onSaveAnnotation: (req: CreateAnnotationRequest) => Promise<void>;
  onUpdateAnnotation: (annId: string, req: UpdateAnnotationRequest) => Promise<void>;
  onDeleteAnnotation: (annId: string) => Promise<void>;
  onLocateAnnotation: (ann: IncidentAnnotation) => void;
  onAttachToFeed?: (ann: IncidentAnnotation) => void;
  onDiscussInChat?: (ann: IncidentAnnotation) => void;
  onAskDroneLook?: (ann: IncidentAnnotation) => void;
}

export function AnnotationsPanelView({
  annotations,
  observations,
  messages,
  viewerRole,
  viewerParticipantId,
  readOnly = false,
  drawMode,
  draftPoints,
  onStartDraw,
  onUndoPoint,
  onClearPoints,
  onCancelDraw,
  onSaveAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onLocateAnnotation,
  onAttachToFeed,
  onDiscussInChat,
  onAskDroneLook,
}: AnnotationsPanelViewProps) {
  const [label, setLabel] = useState('');
  const [category, setCategory] = useState<AnnotationCategory>('hazard');
  const [note, setNote] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editCategory, setEditCategory] = useState<AnnotationCategory>('general');
  const [editNote, setEditNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canModify = (ann: IncidentAnnotation): boolean => {
    if (readOnly) return false;
    if (viewerRole === 'owner' || viewerRole === 'responder') return true;
    return ann.authorId === viewerParticipantId;
  };

  const minPoints = drawMode === 'point' ? 1 : drawMode === 'line' ? 2 : 3;
  const readyToSave = Boolean(drawMode && label.trim() && draftPoints.length >= minPoints);

  const startShape = (kind: AnnotationShapeKind) => {
    setError(null);
    if (kind === 'line') setCategory('perimeter');
    else if (kind === 'polygon') setCategory('search_sector');
    else if (category === 'perimeter' || category === 'search_sector') setCategory('hazard');
    onStartDraw(kind);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawMode || !readyToSave || busy) return;
    setError(null);
    setBusy(true);
    try {
      await onSaveAnnotation({
        kind: drawMode,
        category,
        label: label.trim(),
        ...(note.trim() ? { note: note.trim() } : {}),
        points: draftPoints,
      });
      setLabel('');
      setNote('');
      onCancelDraw();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save annotation');
    } finally {
      setBusy(false);
    }
  };

  const beginEdit = (ann: IncidentAnnotation) => {
    setEditingId(ann.id);
    setEditLabel(ann.label);
    setEditCategory(ann.category);
    setEditNote(ann.note ?? '');
    setError(null);
  };

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId || !editLabel.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onUpdateAnnotation(editingId, {
        label: editLabel.trim(),
        category: editCategory,
        note: editNote.trim(),
      });
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update annotation');
    } finally {
      setBusy(false);
    }
  };

  const ordered = [...annotations].reverse();

  return (
    <div className="annotations-panel" data-testid={TESTIDS.annotationsPanel}>
      {!readOnly && (
        <div className="ann-form-card">
          {!drawMode ? (
            <>
              <div className="muted" style={{ fontSize: 11 }}>
                Drop a marker, cutoff line, or search area directly on the map so everyone points at the exact same spot:
              </div>
              <div className="ann-actions-row">
                <button
                  type="button"
                  className="btn btn-small btn-primary"
                  onClick={() => startShape('point')}
                  data-testid="draw-ann-point-btn"
                >
                  + Pin / Object
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => startShape('line')}
                  data-testid="draw-ann-line-btn"
                >
                  + Cutoff Line
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => startShape('polygon')}
                  data-testid="draw-ann-poly-btn"
                >
                  + Sector / Area
                </button>
              </div>
            </>
          ) : (
            <form onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="field-feed-card-head">
                <strong style={{ fontSize: 12 }}>
                  Drawing {drawMode === 'point' ? 'Pin' : drawMode === 'line' ? 'Cutoff Line' : 'Sector Polygon'} (
                  {draftPoints.length}/{minPoints}+ pts)
                </strong>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    type="button"
                    className="btn-ghost btn-small"
                    disabled={draftPoints.length === 0}
                    onClick={onUndoPoint}
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-small"
                    disabled={draftPoints.length === 0}
                    onClick={onClearPoints}
                  >
                    Clear
                  </button>
                  <button type="button" className="btn-ghost btn-small" onClick={onCancelDraw}>
                    Cancel
                  </button>
                </div>
              </div>
              <span className="muted" style={{ fontSize: 11 }}>
                Click on the map to place {drawMode === 'point' ? '1 point' : `at least ${minPoints} points`}.
              </span>
              <select
                className="context-select"
                value={category}
                onChange={(e) => setCategory(e.target.value as AnnotationCategory)}
              >
                {CATEGORY_OPTIONS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="context-select"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Short label (e.g. East Solvent Tank, Cutoff Road)…"
                data-testid="ann-label-input"
              />
              <input
                type="text"
                className="context-select"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Context note (optional)…"
              />
              <button
                type="submit"
                className="btn btn-primary btn-small"
                disabled={!readyToSave || busy}
                data-testid="ann-save-btn"
              >
                {busy ? 'Saving…' : 'Save Marker on Map'}
              </button>
            </form>
          )}
          {error && <div className="form-error">{error}</div>}
        </div>
      )}

      <div className="ann-list">
        {ordered.length === 0 ? (
          <div className="muted" style={{ fontSize: 12 }}>
            No map markers, lines, or sectors placed yet.
          </div>
        ) : (
          ordered.map((ann) => {
            const linkedObsCount = observations.filter((o) => o.context?.annotationId === ann.id).length;
            const linkedMsgCount = messages.filter((m) => m.context?.annotationId === ann.id).length;
            const totalLinks = linkedObsCount + linkedMsgCount;
            const editable = canModify(ann);

            if (editingId === ann.id) {
              return (
                <form key={ann.id} className="ann-form-card" onSubmit={saveEdit}>
                  <strong style={{ fontSize: 12 }}>Edit Annotation</strong>
                  <select
                    className="context-select"
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value as AnnotationCategory)}
                  >
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    className="context-select"
                    value={editLabel}
                    onChange={(e) => setEditLabel(e.target.value)}
                    data-testid={`ann-edit-label-${ann.id}`}
                  />
                  <input
                    type="text"
                    className="context-select"
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value)}
                    placeholder="Note (optional)"
                  />
                  <div className="ann-actions-row">
                    <button type="submit" className="btn btn-primary btn-small" disabled={busy || !editLabel.trim()}>
                      Save
                    </button>
                    <button type="button" className="btn-ghost btn-small" onClick={() => setEditingId(null)}>
                      Cancel
                    </button>
                  </div>
                </form>
              );
            }

            return (
              <article
                key={ann.id}
                className={`ann-card${ann.status === 'resolved' ? ' is-resolved' : ''}`}
                data-testid={`ann-card-${ann.id}`}
              >
                <div className="field-feed-card-head">
                  <div className="field-feed-author">
                    <strong>{ann.label}</strong>
                    <span className="pill">{ann.category.replace('_', ' ').toUpperCase()}</span>
                    {ann.status === 'resolved' && <span className="pill">RESOLVED</span>}
                  </div>
                  <span className="muted" style={{ fontSize: 10 }}>
                    {ann.kind.toUpperCase()}
                  </span>
                </div>
                {ann.note && <p className="field-feed-note">{ann.note}</p>}
                <div className="muted" style={{ fontSize: 11 }}>
                  By {ann.authorName} ({ann.authorRole})
                  {ann.updatedBy ? ` · Edited by ${ann.updatedBy}` : ''}
                  {totalLinks > 0 ? ` · 🔗 ${totalLinks} linked` : ''}
                </div>
                <div className="ann-actions-row">
                  <button
                    type="button"
                    className="btn btn-small btn-locate"
                    onClick={() => onLocateAnnotation(ann)}
                  >
                    Locate
                  </button>
                  {onDiscussInChat && !readOnly && (
                    <button type="button" className="btn btn-small" onClick={() => onDiscussInChat(ann)}>
                      Discuss
                    </button>
                  )}
                  {onAskDroneLook && !readOnly && (
                    <button
                      type="button"
                      className="btn btn-small"
                      title="Tag @droneteam to look here"
                      onClick={() => onAskDroneLook(ann)}
                      data-testid={`ann-look-here-${ann.id}`}
                    >
                      🛸 Look Here
                    </button>
                  )}
                  {onAttachToFeed && !readOnly && (
                    <button type="button" className="btn btn-small" onClick={() => onAttachToFeed(ann)}>
                      + Feed
                    </button>
                  )}
                  {editable && (
                    <>
                      <button
                        type="button"
                        className="btn btn-small"
                        onClick={() => beginEdit(ann)}
                        data-testid={`ann-edit-btn-${ann.id}`}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={busy}
                        onClick={() =>
                          void onUpdateAnnotation(ann.id, {
                            status: ann.status === 'resolved' ? 'active' : 'resolved',
                          })
                        }
                      >
                        {ann.status === 'resolved' ? 'Reopen' : 'Resolve'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-small"
                        disabled={busy}
                        onClick={() => void onDeleteAnnotation(ann.id)}
                        data-testid={`ann-delete-btn-${ann.id}`}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
