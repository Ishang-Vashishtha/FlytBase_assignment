import { useEffect, useRef, useState } from 'react';
import type {
  CreateObservationRequest,
  FieldObservation,
  GeoPoint,
  IncidentAnnotation,
  IncidentContextRef,
} from '@cockpit/protocol';
import { observationMediaUrl, type IncidentAuthHeaders } from '../api/incidents';
import { captureActiveDroneFrame } from '../utils/snapVideoFrame';
import { TESTIDS } from '../testids';

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export interface FieldFeedViewProps {
  observations: FieldObservation[];
  annotations?: IncidentAnnotation[];
  preselectedAnnotationId?: string | null;
  authCreds: IncidentAuthHeaders | null;
  viewerParticipantId?: string;
  readOnly?: boolean;
  defaultLocation?: GeoPoint | null;
  selectedDroneId?: string | null;
  selectedDroneName?: string | null;
  selectedDroneCoord?: GeoPoint | null;
  selectedDroneSnapshot?: { altitudeM?: number; batteryPct?: number } | null;
  localStream?: MediaStream | null;
  liveStreamKind?: 'camera' | 'screen';
  liveStreamBusy?: boolean;
  liveStreamError?: string | null;
  onStartLiveStream?: (kind: 'camera' | 'screen') => void;
  onStopLiveStream?: () => void;
  onPostObservation: (body: CreateObservationRequest) => Promise<void>;
  onLocateObservation?: (obs: FieldObservation) => void;
  onLocateAnnotation?: (annId: string) => void;
  onSelectDrone?: (droneId: string) => void;
  onDiscussObservation?: (obs: FieldObservation) => void;
}

interface PendingAttachment {
  kind: 'image' | 'video';
  mimeType: string;
  fileName: string;
  dataBase64: string;
  previewUrl: string;
  sourceLabel?: string;
  overrideLocation?: GeoPoint;
  droneId?: string;
  droneName?: string;
  droneSnapshot?: IncidentContextRef['droneSnapshot'];
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function readFileAsBase64(file: File): Promise<{ dataBase64: string; previewUrl: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.split(',')[1] ?? '';
      if (!base64) return reject(new Error('Could not read selected file'));
      resolve({ dataBase64: base64, previewUrl: result });
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function FieldFeedView({
  observations,
  annotations = [],
  preselectedAnnotationId = null,
  authCreds,
  viewerParticipantId,
  readOnly = false,
  defaultLocation,
  selectedDroneId,
  selectedDroneName,
  selectedDroneCoord,
  selectedDroneSnapshot = null,
  localStream = null,
  liveStreamKind = 'camera',
  liveStreamBusy = false,
  liveStreamError = null,
  onStartLiveStream,
  onStopLiveStream,
  onPostObservation,
  onLocateObservation,
  onLocateAnnotation,
  onSelectDrone,
  onDiscussObservation,
}: FieldFeedViewProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const selfVideoRef = useRef<HTMLVideoElement>(null);
  const [note, setNote] = useState('');
  const [attachment, setAttachment] = useState<PendingAttachment | null>(null);
  const [linkedAnnotationId, setLinkedAnnotationId] = useState('');
  const [attachGps, setAttachGps] = useState(true);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  useEffect(() => {
    if (preselectedAnnotationId) setLinkedAnnotationId(preselectedAnnotationId);
  }, [preselectedAnnotationId]);

  useEffect(() => {
    const el = selfVideoRef.current;
    if (!el) return;
    if (localStream) {
      el.srcObject = localStream;
      void el.play().catch(() => undefined);
    } else {
      el.srcObject = null;
    }
  }, [localStream]);

  const ordered = [...observations].reverse();

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);

    if (file.size > MAX_UPLOAD_BYTES) {
      setError('File exceeds 8 MB limit. Please select a smaller photo or short clip.');
      return;
    }

    const isImage = file.type.startsWith('image/');
    const isVideo = file.type.startsWith('video/');
    if (!isImage && !isVideo) {
      setError('Only image photos or video clips are supported.');
      return;
    }

    try {
      const { dataBase64, previewUrl } = await readFileAsBase64(file);
      setAttachment({
        kind: isImage ? 'image' : 'video',
        mimeType: file.type,
        fileName: file.name,
        dataBase64,
        previewUrl,
        sourceLabel: 'On-Site Upload',
      });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSnapDroneFrame = () => {
    setError(null);
    const captured = captureActiveDroneFrame(selectedDroneId);
    if (!captured) {
      setError('No playing drone video frame available right now.');
      return;
    }
    setAttachment({
      kind: 'image',
      mimeType: captured.mimeType,
      fileName: captured.fileName,
      dataBase64: captured.dataBase64,
      previewUrl: captured.previewUrl,
      sourceLabel: selectedDroneName ? `${selectedDroneName} Snapshot` : 'Drone Snapshot',
      overrideLocation: selectedDroneCoord ?? undefined,
      ...(selectedDroneId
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
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = note.trim();
    if (!trimmed && !attachment) {
      setError('Enter a note, attach a photo/clip, or snap a drone frame.');
      return;
    }
    setError(null);
    setPosting(true);
    try {
      const linkedAnn = linkedAnnotationId ? annotations.find((a) => a.id === linkedAnnotationId) : undefined;
      const chosenLocation = attachGps
        ? (attachment?.overrideLocation ?? linkedAnn?.points[0] ?? defaultLocation ?? undefined)
        : undefined;
      const context: IncidentContextRef | undefined =
        linkedAnn || attachment?.droneId
          ? {
              ...(linkedAnn ? { annotationId: linkedAnn.id, annotationLabel: linkedAnn.label } : {}),
              ...(attachment?.droneId
                ? {
                    droneId: attachment.droneId,
                    droneName: attachment.droneName,
                    droneSnapshot: attachment.droneSnapshot,
                  }
                : {}),
            }
          : undefined;
      await onPostObservation({
        ...(trimmed ? { note: trimmed } : {}),
        ...(attachment?.sourceLabel ? { sourceLabel: attachment.sourceLabel } : {}),
        ...(chosenLocation ? { location: chosenLocation } : {}),
        ...(context ? { context } : {}),
        ...(attachment
          ? {
              media: {
                kind: attachment.kind,
                mimeType: attachment.mimeType,
                fileName: attachment.fileName,
                dataBase64: attachment.dataBase64,
              },
            }
          : {}),
      });
      setNote('');
      setAttachment(null);
      setLinkedAnnotationId('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to share observation');
    } finally {
      setPosting(false);
    }
  };

  return (
    <div className="field-feed" data-testid={TESTIDS.fieldFeedPanel}>
      {!readOnly && (
        <div className="live-stream-box">
          {localStream ? (
            <div className="live-stream-active">
              <div className="live-stream-active-head">
                <span className="pill pill-incident-live">LIVE · {liveStreamKind === 'screen' ? 'SCREEN' : 'CAMERA'}</span>
                <button
                  type="button"
                  className="btn btn-danger btn-small"
                  onClick={onStopLiveStream}
                  disabled={liveStreamBusy}
                  data-testid={TESTIDS.fieldFeedLiveBtn}
                >
                  Stop Live Video
                </button>
              </div>
              <video ref={selfVideoRef} muted autoPlay playsInline className="live-stream-self-video" />
            </div>
          ) : (
            <div className="live-stream-controls">
              <button
                type="button"
                className="btn btn-small btn-primary"
                onClick={() => onStartLiveStream?.('camera')}
                disabled={liveStreamBusy || !onStartLiveStream}
                data-testid={TESTIDS.fieldFeedLiveBtn}
              >
                Go Live (Camera)
              </button>
              <button
                type="button"
                className="btn btn-small"
                onClick={() => onStartLiveStream?.('screen')}
                disabled={liveStreamBusy || !onStartLiveStream}
              >
                Go Live (Screen)
              </button>
            </div>
          )}
          {liveStreamError && <div className="form-error">{liveStreamError}</div>}
        </div>
      )}

      {!readOnly && (
        <form className="field-feed-composer" onSubmit={handleSubmit}>
          <textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Share what you see on site (note, photo, clip, or drone snap)…"
            data-testid={TESTIDS.fieldFeedNoteInput}
          />
          {attachment && (
            <div className="field-feed-preview">
              {attachment.kind === 'image' ? (
                <img src={attachment.previewUrl} alt={attachment.fileName} />
              ) : (
                <video src={attachment.previewUrl} controls muted playsInline />
              )}
              <div className="field-feed-preview-meta">
                <span>{attachment.sourceLabel ?? attachment.fileName}</span>
                <button
                  type="button"
                  className="btn-ghost btn-small"
                  onClick={() => setAttachment(null)}
                >
                  Remove
                </button>
              </div>
            </div>
          )}
          <div className="field-feed-controls">
            <input
              ref={fileRef}
              type="file"
              accept="image/*,video/*"
              capture="environment"
              style={{ display: 'none' }}
              onChange={handleFileChange}
              data-testid={TESTIDS.fieldFeedFileInput}
            />
            <button
              type="button"
              className="btn btn-small"
              onClick={() => fileRef.current?.click()}
              disabled={posting}
            >
              Photo / Clip
            </button>
            <button
              type="button"
              className="btn btn-small"
              onClick={handleSnapDroneFrame}
              disabled={posting}
              title="Capture current frame from active drone video stream"
              data-testid={TESTIDS.fieldFeedSnapBtn}
            >
              Snap Drone Frame
            </button>
            <label className="field-feed-gps-check">
              <input
                type="checkbox"
                checked={attachGps}
                onChange={(e) => setAttachGps(e.target.checked)}
              />
              <span>Tag Location</span>
            </label>
            <button
              type="submit"
              className="btn btn-primary btn-small"
              disabled={posting || (!note.trim() && !attachment)}
              data-testid={TESTIDS.fieldFeedSubmitBtn}
              style={{ marginLeft: 'auto' }}
            >
              {posting ? 'Sharing…' : 'Share'}
            </button>
          </div>
          {annotations.length > 0 && (
            <select
              className="context-select"
              value={linkedAnnotationId}
              onChange={(e) => setLinkedAnnotationId(e.target.value)}
              aria-label="Attach to map marker or area"
            >
              <option value="">Attach to Map Marker / Area (optional)</option>
              {annotations.map((ann) => (
                <option key={ann.id} value={ann.id}>
                  📍 {ann.label} ({ann.kind})
                </option>
              ))}
            </select>
          )}
          {error && <div className="form-error">{error}</div>}
        </form>
      )}

      <div className="field-feed-list">
        {ordered.length === 0 ? (
          <div className="muted" style={{ fontSize: 12 }}>
            No field observations shared yet.
          </div>
        ) : (
          ordered.map((obs) => {
            const isSelf = viewerParticipantId && obs.authorId === viewerParticipantId;
            const mediaSrc = obs.media ? observationMediaUrl(obs.media.url, authCreds) : null;
            return (
              <article key={obs.id} className="field-feed-card" data-testid={`observation-card-${obs.id}`}>
                <div className="field-feed-card-head">
                  <div className="field-feed-author">
                    <strong>{obs.authorName}</strong>
                    {isSelf && <span className="pill pill-self">YOU</span>}
                    <span className={`pill pill-role-${obs.authorRole}`}>{obs.authorRole.toUpperCase()}</span>
                    {obs.sourceLabel && <span className="pill">{obs.sourceLabel}</span>}
                  </div>
                  <span className="activity-time">{formatClock(obs.createdAt)}</span>
                </div>
                {obs.note && <p className="field-feed-note">{obs.note}</p>}
                {mediaSrc && obs.media && (
                  <div className="field-feed-media">
                    {obs.media.kind === 'image' ? (
                      <img
                        src={mediaSrc}
                        alt={obs.media.fileName}
                        onClick={() => setLightboxUrl(mediaSrc)}
                        title="Click to enlarge"
                      />
                    ) : (
                      <video src={mediaSrc} controls playsInline preload="metadata" />
                    )}
                  </div>
                )}
                {obs.context && (obs.context.annotationId || obs.context.droneId) && (
                  <div className="context-chips-row">
                    {obs.context.annotationId && (
                      <button
                        type="button"
                        className="context-pill"
                        onClick={() => onLocateAnnotation?.(obs.context!.annotationId!)}
                        title="Jump to linked map marker"
                      >
                        📍 {obs.context.annotationLabel ?? 'Linked Marker'}
                      </button>
                    )}
                    {obs.context.droneId && (
                      <button
                        type="button"
                        className="context-pill"
                        onClick={() => onSelectDrone?.(obs.context!.droneId!)}
                        title="Select linked drone"
                      >
                        🛸 {obs.context.droneName ?? obs.context.droneId}
                        {obs.context.droneSnapshot?.altitudeM !== undefined
                          ? ` · ${Math.round(obs.context.droneSnapshot.altitudeM)}m`
                          : ''}
                        {obs.context.droneSnapshot?.batteryPct !== undefined
                          ? ` · ${Math.round(obs.context.droneSnapshot.batteryPct)}%`
                          : ''}
                      </button>
                    )}
                  </div>
                )}
                {(obs.location || onDiscussObservation) && (
                  <div className="field-feed-card-foot">
                    <span className="muted" style={{ fontSize: 11 }}>
                      {obs.location
                        ? `${obs.location.latitude.toFixed(4)}, ${obs.location.longitude.toFixed(4)}`
                        : 'Context link'}
                    </span>
                    <div style={{ display: 'flex', gap: 5 }}>
                      {onDiscussObservation && !readOnly && (
                        <button
                          type="button"
                          className="btn btn-small"
                          onClick={() => onDiscussObservation(obs)}
                        >
                          Discuss
                        </button>
                      )}
                      {obs.location && onLocateObservation && (
                        <button
                          type="button"
                          className="btn btn-small btn-locate"
                          onClick={() => onLocateObservation(obs)}
                        >
                          Locate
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

      {lightboxUrl && (
        <div className="modal-backdrop" onClick={() => setLightboxUrl(null)} role="dialog" aria-modal="true">
          <div className="lightbox-card" onClick={(e) => e.stopPropagation()}>
            <img src={lightboxUrl} alt="Observation enlargement" />
            <button type="button" className="btn btn-small" onClick={() => setLightboxUrl(null)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
