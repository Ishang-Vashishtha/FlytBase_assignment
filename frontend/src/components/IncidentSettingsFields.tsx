import type {
  DeviceInfo,
  GeoPoint,
  Incident,
  IncidentCategory,
  IncidentLocation,
  IncidentSeverity,
} from '@cockpit/protocol';
import { TESTIDS } from '../testids';

export const INCIDENT_CATEGORIES: Array<{ value: '' | IncidentCategory; label: string }> = [
  { value: '', label: 'Unset' },
  { value: 'fire', label: 'Fire' },
  { value: 'search', label: 'Missing Person / Search' },
  { value: 'security', label: 'Security / Intrusion' },
  { value: 'structural', label: 'Structural / Collapse' },
  { value: 'flood', label: 'Flooding' },
  { value: 'other', label: 'Other' },
];

export const INCIDENT_SEVERITIES: Array<{ value: '' | IncidentSeverity; label: string }> = [
  { value: '', label: 'Unset' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'critical', label: 'Critical' },
];

export function incidentLocationCenter(loc: IncidentLocation | null | undefined): GeoPoint | null {
  if (!loc || loc.points.length === 0) return null;
  const lat = loc.points.reduce((s, p) => s + p.latitude, 0) / loc.points.length;
  const lon = loc.points.reduce((s, p) => s + p.longitude, 0) / loc.points.length;
  return { latitude: lat, longitude: lon };
}

export function pointsToLocation(points: GeoPoint[]): IncidentLocation | null {
  if (points.length === 1) return { kind: 'point', points };
  if (points.length >= 3) return { kind: 'polygon', points };
  return null;
}

export function formatLocationSummary(loc: IncidentLocation | null, draftCount?: number): string {
  if (draftCount !== undefined) {
    if (draftCount === 0) return 'Click on the map to place a point or draw an area';
    if (draftCount === 1) return '1 point placed (Pin) — click more to draw an area';
    if (draftCount === 2) return '2 points placed — click 1+ more for an area, or Undo for a pin';
    return `Area polygon (${draftCount} vertices)`;
  }
  if (!loc) return 'Not set — draw location on the map';
  if (loc.kind === 'point') {
    const p = loc.points[0];
    return `Point (${p.latitude.toFixed(4)}, ${p.longitude.toFixed(4)})`;
  }
  return `Area polygon (${loc.points.length} vertices)`;
}

interface IncidentSettingsFieldsProps {
  active: Incident | null;
  title: string;
  onTitleChange: (val: string) => void;
  drones: DeviceInfo[];
  selectedDrones: string[];
  onToggleDrone: (id: string) => void;
  ownerName: string;
  onOwnerNameChange: (val: string) => void;
  category: '' | IncidentCategory;
  onCategoryChange: (val: '' | IncidentCategory) => void;
  severity: '' | IncidentSeverity;
  onSeverityChange: (val: '' | IncidentSeverity) => void;
  description: string;
  onDescriptionChange: (val: string) => void;
  drawingMode: boolean;
  draftPointsCount: number;
  onStartDrawing: () => void;
  onStopDrawing: () => void;
  onUndoDraftPoint: () => void;
  onClearDraftPoints: () => void;
  titleTestId?: string;
  drawBtnTestId?: string;
}

export function IncidentSettingsFields({
  active,
  title,
  onTitleChange,
  drones,
  selectedDrones,
  onToggleDrone,
  ownerName,
  onOwnerNameChange,
  category,
  onCategoryChange,
  severity,
  onSeverityChange,
  description,
  onDescriptionChange,
  drawingMode,
  draftPointsCount,
  onStartDrawing,
  onStopDrawing,
  onUndoDraftPoint,
  onClearDraftPoints,
  titleTestId = TESTIDS.incidentTitleInput,
  drawBtnTestId = TESTIDS.incidentDrawBtn,
}: IncidentSettingsFieldsProps) {
  return (
    <>
      <label className="field">
        <span className="field-label">Incident Title *</span>
        <input
          type="text"
          value={title}
          onChange={(e) => onTitleChange(e.target.value)}
          placeholder="e.g. Warehouse 3 Chemical Fire"
          data-testid={titleTestId}
          autoFocus={!active}
        />
      </label>

      <div className="field">
        <span className="field-label">Location on Map *</span>
        <div className="draw-controls">
          <button
            type="button"
            className={`btn btn-small ${drawingMode ? 'btn-primary' : ''}`}
            onClick={() => (drawingMode ? onStopDrawing() : onStartDrawing())}
            data-testid={drawBtnTestId}
          >
            {drawingMode ? 'Done Drawing' : active ? 'Redraw on Map' : 'Draw on Map'}
          </button>
          {draftPointsCount > 0 && (
            <>
              <button type="button" className="btn btn-small" onClick={onUndoDraftPoint}>
                Undo
              </button>
              <button type="button" className="btn btn-small" onClick={onClearDraftPoints}>
                Clear
              </button>
            </>
          )}
        </div>
        <div className="field-hint">
          {drawingMode || draftPointsCount > 0
            ? formatLocationSummary(null, draftPointsCount)
            : formatLocationSummary(active?.location ?? null)}
        </div>
      </div>

      <div className="field">
        <span className="field-label">Assigned Drones ({selectedDrones.length})</span>
        <div className="drone-checklist">
          {drones.map((drone) => {
            const checked = selectedDrones.includes(drone.id);
            return (
              <label key={drone.id} className={`drone-check ${checked ? 'checked' : ''}`}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggleDrone(drone.id)}
                />
                <span>{drone.name}</span>
              </label>
            );
          })}
          {drones.length === 0 && <div className="muted">No drones connected</div>}
        </div>
      </div>

      {active && (
        <div className="incident-extras">
          <h3>Extra Information (Editable While Active)</h3>
          <label className="field">
            <span className="field-label">Owner Name</span>
            <input
              type="text"
              value={ownerName}
              onChange={(e) => onOwnerNameChange(e.target.value)}
              placeholder="Incident Owner"
            />
          </label>
          <div className="field-row">
            <label className="field">
              <span className="field-label">Category</span>
              <select
                value={category}
                onChange={(e) => onCategoryChange(e.target.value as '' | IncidentCategory)}
              >
                {INCIDENT_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Severity</span>
              <select
                value={severity}
                onChange={(e) => onSeverityChange(e.target.value as '' | IncidentSeverity)}
              >
                {INCIDENT_SEVERITIES.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="field">
            <span className="field-label">Notes / Situation</span>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
              placeholder="Hazards, access routes, shutoff points..."
            />
          </label>
        </div>
      )}
    </>
  );
}
