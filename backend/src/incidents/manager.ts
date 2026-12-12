import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  DEVICES_TOPIC,
  RESPONDER_TYPE_LABELS,
  computeFreshness,
  parseTopic,
  type AlertPayload,
  type AnnotationCategory,
  type AnnotationShapeKind,
  type AttitudePayload,
  type BatteryPayload,
  type ChatTagTarget,
  type CreateAnnotationRequest,
  type CreateChatMessageRequest,
  type CreateIncidentRequest,
  type CreateIncidentResponse,
  type CreateObservationRequest,
  type DeviceInfo,
  type FieldObservation,
  type FlightStatus,
  type FlightStatusPayload,
  type FreshnessState,
  type GeoPoint,
  type GlobalPositionPayload,
  type Incident,
  type IncidentAccessResponse,
  type IncidentAccessRole,
  type IncidentActivityEvent,
  type IncidentActivityKind,
  type IncidentAnnotation,
  type IncidentBriefReport,
  type IncidentCategory,
  type IncidentChatMessage,
  type IncidentContextRef,
  type IncidentHistoryItem,
  type IncidentInvites,
  type IncidentLocation,
  type IncidentLogCategory,
  type IncidentLogDroneMetrics,
  type IncidentLogEntry,
  type IncidentLogReport,
  type IncidentParticipant,
  type IncidentSeverity,
  type InviteIssuer,
  type InviteRoleTarget,
  type JoinIncidentRequest,
  type JoinIncidentResponse,
  type ParticipantLocation,
  type ResponderType,
  type RotateInviteTarget,
  type UpdateAnnotationRequest,
  type UpdateIncidentRequest,
  type UpdateLiveStreamRequest,
  type UpdateParticipantLocationRequest,
  type VideoPayload,
} from '@cockpit/protocol';
import { bugRegistry } from '../bugs.js';

const MOVEMENT_MIN_INTERVAL_MS = 8000;
const MOVEMENT_FORCE_INTERVAL_MS = 15000;
const MOVEMENT_MIN_METERS = 50;
const MOVEMENT_MIN_HEADING_DEG = 25;

const VALID_CATEGORIES = new Set<IncidentCategory>(['fire', 'search', 'security', 'structural', 'flood', 'other']);
const VALID_SEVERITIES = new Set<IncidentSeverity>(['low', 'medium', 'high', 'critical']);
const VALID_ROTATE_TARGETS = new Set<RotateInviteTarget>(['all', 'responder', 'observer']);
const VALID_INVITE_ROLES = new Set<InviteRoleTarget>(['responder', 'observer']);
const VALID_RESPONDER_TYPES = new Set<ResponderType>(Object.keys(RESPONDER_TYPE_LABELS) as ResponderType[]);
const VALID_ANNOTATION_CATEGORIES = new Set<AnnotationCategory>([
  'hazard',
  'person',
  'staging',
  'structure',
  'drone_request',
  'perimeter',
  'search_sector',
  'general',
]);
const OWNER_PARTICIPANT_ID = 'owner';

export class IncidentError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: 'kicked' | 'locked' | 'closed',
  ) {
    super(message);
  }
}

export interface RevocationEvent {
  incidentId: string;
  target: RotateInviteTarget;
  reason: string;
  participantIds: string[];
  inviteIds: string[];
  kicked?: boolean;
  closed?: boolean;
}

export interface IncidentSocketResolution {
  incidentId: string;
  role: IncidentAccessRole;
  participantId?: string;
  inviteId?: string;
}

interface StoredInvite {
  id: string;
  token: string;
  targetRole: InviteRoleTarget;
  issuerId: string;
  createdAt: number;
}

interface StoredParticipant {
  participant: IncidentParticipant;
  participantToken: string;
  clientId?: string;
  socketIds: Set<string>;
  hadConnectedOnce: boolean;
  lastLocLogTs?: number;
  lastLocLogLat?: number;
  lastLocLogLon?: number;
  simBearingDeg?: number;
  stationaryAlertedAtMovedTs?: number;
}

interface DroneTelemetryCache {
  deviceId: string;
  flightStatus?: FlightStatus;
  headingDeg?: number;
  batteryPct?: number;
  distanceM?: number;
  altitudeM?: number;
  latitude?: number;
  longitude?: number;
  lastLoggedLat?: number;
  lastLoggedLon?: number;
  lastLoggedHeading?: number;
  lastLoggedTs: number;
  lastTelemetryTs?: number;
  lastFreshnessState?: FreshnessState;
  lastVideoKey?: string;
  lastCustomLogTs?: Map<string, number>;
}

const MAX_OBSERVATION_MEDIA_BYTES = 8 * 1024 * 1024;
const ALLOWED_MEDIA_MIME = /^(image|video)\/[a-zA-Z0-9.+-]+$/;

interface StoredMediaBlob {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}

interface StoredIncident {
  incident: Incident;
  ownerToken: string;
  invites: Map<string, StoredInvite>;
  issuerInviteIndex: Map<string, string>;
  participants: Map<string, StoredParticipant>;
  kickedClientIds: Set<string>;
  activity: IncidentActivityEvent[];
  observations: FieldObservation[];
  annotations: IncidentAnnotation[];
  messages: IncidentChatMessage[];
  mediaBlobs: Map<string, StoredMediaBlob>;
  logs: IncidentLogEntry[];
  droneTelemetry: Map<string, DroneTelemetryCache>;
  unnamedSeqByIssuer: Map<string, number>;
  responderSeq: number;
  observerSeq: number;
}

function validatePoint(pt: unknown): GeoPoint {
  if (!pt || typeof pt !== 'object') throw new IncidentError(400, 'invalid location point');
  const { latitude, longitude } = pt as Partial<GeoPoint>;
  if (
    typeof latitude !== 'number' ||
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    typeof longitude !== 'number' ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    throw new IncidentError(400, 'location coordinates must be valid latitude/longitude');
  }
  return { latitude, longitude };
}

function validateLocation(loc: unknown): IncidentLocation {
  if (!loc || typeof loc !== 'object') throw new IncidentError(400, 'location is required');
  const raw = loc as Partial<IncidentLocation>;
  if (raw.kind !== 'point' && raw.kind !== 'polygon') {
    throw new IncidentError(400, 'location.kind must be point or polygon');
  }
  if (!Array.isArray(raw.points)) throw new IncidentError(400, 'location.points must be an array');
  const points = raw.points.map(validatePoint);
  if (raw.kind === 'point' && points.length !== 1) {
    throw new IncidentError(400, 'point location requires exactly 1 coordinate');
  }
  if (raw.kind === 'polygon' && points.length < 3) {
    throw new IncidentError(400, 'polygon location requires at least 3 coordinates');
  }
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : undefined;
  return { kind: raw.kind, points, ...(label ? { label } : {}) };
}

function normalizeDroneIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) throw new IncidentError(400, 'droneIds must be an array');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || !id.trim()) throw new IncidentError(400, 'droneIds must contain valid ids');
    const clean = id.trim();
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function tokensEqual(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function mintToken(): string {
  return randomBytes(24).toString('base64url');
}

function inviteKey(issuerId: string, role: InviteRoleTarget): string {
  return `${issuerId}:${role}`;
}

function normalizeDeg(deg: number): number {
  return ((Math.round(deg) % 360) + 360) % 360;
}

function angleDeltaDeg(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

function haversineDistanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDroneMetricsLine(m: IncidentLogDroneMetrics): string {
  const parts: string[] = [];
  if (m.flightStatus) parts.push(`Status: ${m.flightStatus}`);
  if (m.headingDeg !== undefined) parts.push(`Heading: ${m.headingDeg}°`);
  if (m.batteryPct !== undefined) parts.push(`Battery: ${m.batteryPct.toFixed(1)}%`);
  if (m.distanceM !== undefined) parts.push(`Distance: ${m.distanceM.toFixed(1)} m`);
  if (m.altitudeM !== undefined) parts.push(`Alt: ${m.altitudeM.toFixed(1)} m`);
  if (m.latitude !== undefined && m.longitude !== undefined) {
    parts.push(`Pos: ${m.latitude.toFixed(5)}, ${m.longitude.toFixed(5)}`);
  }
  return parts.join(' · ');
}

function formatIncidentLocation(loc: IncidentLocation): string {
  if (loc.kind === 'point' && loc.points[0]) {
    return `Pin (${loc.points[0].latitude.toFixed(4)}, ${loc.points[0].longitude.toFixed(4)})`;
  }
  const pts = loc.points
    .slice(0, 3)
    .map((p) => `${p.latitude.toFixed(4)},${p.longitude.toFixed(4)}`)
    .join('; ');
  return `Area (${loc.points.length} pts${pts ? `: ${pts}${loc.points.length > 3 ? '…' : ''}` : ''})`;
}

/** In-memory store for incidents, invite attribution, rejoin dedupe, banlist, subtree kicks, and activity/drone logs. */
export class IncidentManager {
  private incidents = new Map<string, StoredIncident>();
  private activeId: string | null = null;
  private deviceNames = new Map<string, string>();
  private lastSimConnected: boolean | null = null;

  constructor(
    private readonly onChange?: (incident: Incident) => void,
    private readonly onRevoke?: (ev: RevocationEvent) => void,
    private readonly onParticipantsChange?: (incidentId: string, participants: IncidentParticipant[]) => void,
    private readonly onActivity?: (incidentId: string, event: IncidentActivityEvent) => void,
    private readonly onObservation?: (incidentId: string, observation: FieldObservation) => void,
    private readonly onAnnotationsChange?: (incidentId: string, annotations: IncidentAnnotation[]) => void,
    private readonly onMessage?: (incidentId: string, message: IncidentChatMessage) => void,
  ) {}

  getActive(): Incident | null {
    return this.activeId ? (this.incidents.get(this.activeId)?.incident ?? null) : null;
  }

  getById(id: string): Incident | null {
    return this.incidents.get(id)?.incident ?? null;
  }

  private getStored(id: string): StoredIncident {
    const stored = this.incidents.get(id);
    if (!stored) throw new IncidentError(404, 'incident not found');
    return stored;
  }

  private pushLog(
    stored: StoredIncident,
    category: IncidentLogCategory,
    source: string,
    event: string,
    details?: string,
    drone?: IncidentLogDroneMetrics,
    timestamp = Date.now(),
  ): void {
    stored.logs.push({
      id: `log-${randomBytes(4).toString('hex')}`,
      timestamp,
      category,
      source,
      event,
      ...(details ? { details } : {}),
      ...(drone ? { drone } : {}),
    });
  }

  private recordActivity(
    stored: StoredIncident,
    kind: IncidentActivityKind,
    participant: IncidentParticipant,
    actorName?: string,
    skipLog = false,
  ): void {
    const ts = Date.now();
    const ev: IncidentActivityEvent = {
      id: `act-${randomBytes(4).toString('hex')}`,
      kind,
      participantId: participant.id,
      participantName: participant.name,
      role: participant.role,
      ...(actorName ? { actorName } : {}),
      timestamp: ts,
    };
    stored.activity.push(ev);

    const eventLabel: Record<IncidentActivityKind, string> = {
      joined: `Joined as ${participant.role.toUpperCase()}`,
      rejoined: `Rejoined as ${participant.role.toUpperCase()}`,
      left: 'Left the incident',
      connected: 'Connected',
      disconnected: 'Disconnected',
      kicked: 'Removed from incident',
      location_changed: 'Incident location updated',
      observation_shared: 'Shared field observation',
      stream_started: 'Started live video stream',
      stream_stopped: 'Stopped live video stream',
      message_sent: 'Sent chat message',
      message_acked: 'Acknowledged tagged message',
      annotation_changed: 'Updated map annotation',
      participant_readonly_changed: 'Observer read-only updated',
      stationary_warning: 'Responder stationary alert',
      ended: 'Incident ended',
    };
    const detailText =
      kind === 'joined' || kind === 'rejoined'
        ? actorName
          ? `Invited by ${actorName}`
          : undefined
        : kind === 'kicked' && actorName
          ? `By ${actorName}`
          : kind === 'location_changed' ||
              kind === 'observation_shared' ||
              kind === 'stream_started' ||
              kind === 'message_sent' ||
              kind === 'message_acked' ||
              kind === 'annotation_changed' ||
              kind === 'participant_readonly_changed' ||
              kind === 'stationary_warning'
            ? actorName
            : undefined;
    if (kind !== 'location_changed' && !skipLog) {
      this.pushLog(
        stored,
        kind === 'ended' ? 'incident' : 'participant',
        participant.name,
        eventLabel[kind],
        detailText,
        undefined,
        ts,
      );
    }

    this.onActivity?.(stored.incident.id, ev);
  }

  private getIssuerInfo(stored: StoredIncident, issuerId: string): InviteIssuer {
    if (issuerId === OWNER_PARTICIPANT_ID) {
      return { participantId: OWNER_PARTICIPANT_ID, name: stored.incident.ownerName, role: 'owner' };
    }
    const sp = stored.participants.get(issuerId);
    if (!sp) {
      return { participantId: issuerId, name: 'Participant', role: 'responder' };
    }
    return {
      participantId: sp.participant.id,
      name: sp.participant.hasCustomName ? sp.participant.name : sp.participant.label,
      role: sp.participant.role,
    };
  }

  private mintInvite(stored: StoredIncident, issuerId: string, targetRole: InviteRoleTarget): StoredInvite {
    const inv: StoredInvite = {
      id: `inv-${randomBytes(4).toString('hex')}`,
      token: mintToken(),
      targetRole,
      issuerId,
      createdAt: Date.now(),
    };
    stored.invites.set(inv.id, inv);
    stored.issuerInviteIndex.set(inviteKey(issuerId, targetRole), inv.id);
    return inv;
  }

  private deleteInvitesForIssuer(stored: StoredIncident, issuerId: string): string[] {
    const removedIds: string[] = [];
    for (const inv of Array.from(stored.invites.values())) {
      if (inv.issuerId === issuerId) {
        const k = inviteKey(inv.issuerId, inv.targetRole);
        if (stored.issuerInviteIndex.get(k) === inv.id) stored.issuerInviteIndex.delete(k);
        stored.invites.delete(inv.id);
        removedIds.push(inv.id);
      }
    }
    return removedIds;
  }

  private toInvitesForIssuer(stored: StoredIncident, issuerId: string): IncidentInvites {
    const respId = stored.issuerInviteIndex.get(inviteKey(issuerId, 'responder'));
    const obsId = stored.issuerInviteIndex.get(inviteKey(issuerId, 'observer'));
    const respInv = respId ? stored.invites.get(respId) : undefined;
    const obsInv = obsId ? stored.invites.get(obsId) : undefined;
    return {
      responderToken: respInv?.token ?? null,
      observerToken: obsInv?.token ?? null,
      inviteLocked: Boolean(stored.incident.inviteLocked),
    };
  }

  private findInviteByToken(stored: StoredIncident, token: string | undefined): StoredInvite | undefined {
    if (!token) return undefined;
    for (const inv of stored.invites.values()) {
      if (tokensEqual(token, inv.token)) return inv;
    }
    return undefined;
  }

  private findParticipantByToken(stored: StoredIncident, token: string | undefined): StoredParticipant | undefined {
    if (!token) return undefined;
    for (const sp of stored.participants.values()) {
      if (sp.participantToken && tokensEqual(token, sp.participantToken)) return sp;
    }
    return undefined;
  }

  private listParticipantsFromStored(stored: StoredIncident): IncidentParticipant[] {
    return Array.from(stored.participants.values()).map((sp) => ({ ...sp.participant }));
  }

  private isInSubtree(stored: StoredIncident, ancestorId: string, targetId: string): boolean {
    if (ancestorId === targetId) return false;
    const visited = new Set<string>();
    let currId: string | undefined = targetId;
    while (currId && !visited.has(currId)) {
      visited.add(currId);
      const sp = stored.participants.get(currId);
      const parentId = sp?.participant.invitedBy?.participantId;
      if (!parentId) return false;
      if (parentId === ancestorId) return true;
      currId = parentId;
    }
    return false;
  }

  private collectActiveSubtreeIds(stored: StoredIncident, rootParticipantId: string): string[] {
    const result: string[] = [];
    for (const sp of stored.participants.values()) {
      if (sp.participant.id === rootParticipantId || sp.participant.presence === 'left') continue;
      if (this.isInSubtree(stored, rootParticipantId, sp.participant.id)) {
        result.push(sp.participant.id);
      }
    }
    return result;
  }

  private resolveCaller(
    stored: StoredIncident,
    creds: { ownerToken?: string; participantToken?: string },
  ): { participantId: string; role: IncidentAccessRole; name: string } {
    if (tokensEqual(creds.ownerToken, stored.ownerToken)) {
      return { participantId: OWNER_PARTICIPANT_ID, role: 'owner', name: stored.incident.ownerName };
    }
    const sp = this.findParticipantByToken(stored, creds.participantToken);
    if (sp && sp.participant.presence !== 'left') {
      return { participantId: sp.participant.id, role: sp.participant.role, name: sp.participant.name };
    }
    throw new IncidentError(403, 'Valid incident access is required');
  }

  private revokeCascade(
    stored: StoredIncident,
    seedParticipantIds: string[],
    seedInviteIds: string[],
    target: RotateInviteTarget,
    reason: string,
    actorName?: string,
    markKickedBan = true,
  ): void {
    const kickedIds = new Set<string>(seedParticipantIds.filter((pid) => pid !== OWNER_PARTICIPANT_ID));
    const revokedInviteIds = new Set<string>(seedInviteIds);

    let changed = true;
    while (changed) {
      changed = false;
      for (const sp of stored.participants.values()) {
        const pid = sp.participant.id;
        if (pid === OWNER_PARTICIPANT_ID || kickedIds.has(pid)) continue;
        const viaRevokedInvite = Boolean(
          sp.participant.inviteTokenId && revokedInviteIds.has(sp.participant.inviteTokenId),
        );
        const viaKickedInviter = Boolean(
          sp.participant.invitedBy && kickedIds.has(sp.participant.invitedBy.participantId),
        );
        if (viaRevokedInvite || viaKickedInviter) {
          kickedIds.add(pid);
          changed = true;
        }
      }
      for (const inv of stored.invites.values()) {
        if (!revokedInviteIds.has(inv.id) && kickedIds.has(inv.issuerId)) {
          revokedInviteIds.add(inv.id);
          changed = true;
        }
      }
    }

    for (const invId of revokedInviteIds) {
      const inv = stored.invites.get(invId);
      if (inv) {
        const k = inviteKey(inv.issuerId, inv.targetRole);
        if (stored.issuerInviteIndex.get(k) === invId) stored.issuerInviteIndex.delete(k);
        stored.invites.delete(invId);
      }
    }
    for (const pid of kickedIds) {
      const sp = stored.participants.get(pid);
      if (sp) {
        if (markKickedBan && sp.clientId) {
          stored.kickedClientIds.add(sp.clientId);
        }
        if (sp.participant.presence !== 'left') {
          this.recordActivity(stored, 'kicked', sp.participant, actorName);
        }
        stored.participants.delete(pid);
      }
    }

    if (kickedIds.size > 0 || revokedInviteIds.size > 0) {
      this.onRevoke?.({
        incidentId: stored.incident.id,
        target,
        reason,
        participantIds: Array.from(kickedIds),
        inviteIds: Array.from(revokedInviteIds),
        kicked: markKickedBan,
      });
      this.onParticipantsChange?.(stored.incident.id, this.listParticipantsFromStored(stored));
    }
  }

  private computeBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const toRad = (d: number) => (d * Math.PI) / 180;
    const toDeg = (r: number) => (r * 180) / Math.PI;
    const φ1 = toRad(lat1);
    const φ2 = toRad(lat2);
    const Δλ = toRad(lon2 - lon1);
    const y = Math.sin(Δλ) * Math.cos(φ2);
    const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
    return normalizeDeg(toDeg(Math.atan2(y, x)));
  }

  private destinationPoint(lat: number, lon: number, bearingDeg: number, distM: number): { latitude: number; longitude: number } {
    const R = 6371000;
    const δ = distM / R;
    const θ = (bearingDeg * Math.PI) / 180;
    const φ1 = (lat * Math.PI) / 180;
    const λ1 = (lon * Math.PI) / 180;
    const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
    const λ2 =
      λ1 +
      Math.atan2(
        Math.sin(θ) * Math.sin(δ) * Math.cos(φ1),
        Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2),
      );
    return {
      latitude: Number(((φ2 * 180) / Math.PI).toFixed(6)),
      longitude: Number(((λ2 * 180) / Math.PI).toFixed(6)),
    };
  }

  private applyParticipantLocation(
    stored: StoredIncident,
    sp: StoredParticipant,
    lat: number,
    lon: number,
    opts: { accuracyM?: number; headingDeg?: number; speedMps?: number; source: 'gps' | 'sim' },
    now: number,
  ): void {
    const prevLoc = sp.participant.location;
    const movedM = prevLoc ? haversineDistanceM(prevLoc.latitude, prevLoc.longitude, lat, lon) : Infinity;
    const heading =
      typeof opts.headingDeg === 'number' && Number.isFinite(opts.headingDeg)
        ? normalizeDeg(opts.headingDeg)
        : prevLoc && movedM >= 2
          ? this.computeBearingDeg(prevLoc.latitude, prevLoc.longitude, lat, lon)
          : prevLoc?.headingDeg;

    const nextLoc: ParticipantLocation = {
      latitude: lat,
      longitude: lon,
      ...(typeof opts.accuracyM === 'number' && Number.isFinite(opts.accuracyM)
        ? { accuracyM: Math.round(opts.accuracyM) }
        : {}),
      ...(heading !== undefined ? { headingDeg: heading } : {}),
      ...(typeof opts.speedMps === 'number' && Number.isFinite(opts.speedMps)
        ? { speedMps: Number(opts.speedMps.toFixed(1)) }
        : {}),
      source: opts.source,
      updatedAt: now,
      lastMovedAt: !prevLoc || movedM >= 3 ? now : prevLoc.lastMovedAt,
    };

    sp.participant.location = nextLoc;
    delete sp.participant.locationStoppedAt;

    const logElapsed = now - (sp.lastLocLogTs ?? 0);
    const logMoved =
      sp.lastLocLogLat !== undefined && sp.lastLocLogLon !== undefined
        ? haversineDistanceM(sp.lastLocLogLat, sp.lastLocLogLon, lat, lon)
        : Infinity;
    if (sp.lastLocLogTs === undefined || (logElapsed >= 15_000 && logMoved >= 20)) {
      this.pushLog(
        stored,
        'participant',
        sp.participant.name,
        sp.lastLocLogTs === undefined ? 'Location shared' : 'Participant moved',
        `Pos: ${lat.toFixed(5)}, ${lon.toFixed(5)}${heading !== undefined ? ` · Heading: ${heading}°` : ''} (${opts.source.toUpperCase()})`,
        undefined,
        now,
      );
      sp.lastLocLogTs = now;
      sp.lastLocLogLat = lat;
      sp.lastLocLogLon = lon;
    }
  }

  updateParticipantLocation(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    body: UpdateParticipantLocationRequest,
  ): IncidentParticipant[] {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot accept location updates');
    }
    const caller = this.resolveCaller(stored, creds);
    const sp = stored.participants.get(caller.participantId);
    if (!sp || sp.participant.presence === 'left') {
      throw new IncidentError(403, 'Participant is not active in this incident');
    }
    const pt = validatePoint(body);
    const now = Date.now();
    this.applyParticipantLocation(
      stored,
      sp,
      pt.latitude,
      pt.longitude,
      {
        accuracyM: body.accuracyM,
        headingDeg: body.headingDeg,
        speedMps: body.speedMps,
        source: body.source === 'sim' ? 'sim' : 'gps',
      },
      now,
    );
    const list = this.listParticipantsFromStored(stored);
    this.onParticipantsChange?.(id, list);
    return list;
  }

  stopParticipantLocation(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
  ): IncidentParticipant[] {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot be modified');
    }
    const caller = this.resolveCaller(stored, creds);
    const sp = stored.participants.get(caller.participantId);
    if (!sp || sp.participant.presence === 'left') {
      throw new IncidentError(403, 'Participant is not active in this incident');
    }
    sp.participant.locationStoppedAt = Date.now();
    this.pushLog(stored, 'participant', sp.participant.name, 'Stopped sharing GPS location');
    const list = this.listParticipantsFromStored(stored);
    this.onParticipantsChange?.(id, list);
    return list;
  }

  setParticipantLiveStream(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    req: UpdateLiveStreamRequest,
  ): IncidentParticipant[] {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot be modified', 'closed');
    }
    const caller = this.resolveCaller(stored, creds);
    const sp = stored.participants.get(caller.participantId);
    if (!sp || sp.participant.presence === 'left') {
      throw new IncidentError(403, 'Participant is not active in this incident');
    }
    if (req?.active) {
      this.assertCanContribute(sp);
    }
    const now = Date.now();
    const kind = req?.kind === 'screen' ? 'screen' : 'camera';
    const wasActive = Boolean(sp.participant.liveStream?.active);
    if (req?.active) {
      sp.participant.liveStream = { active: true, kind, startedAt: now };
      if (!wasActive) {
        this.recordActivity(stored, 'stream_started', sp.participant, kind === 'screen' ? 'Screen' : 'Camera');
      }
    } else {
      delete sp.participant.liveStream;
      if (wasActive) {
        this.recordActivity(stored, 'stream_stopped', sp.participant);
      }
    }
    const list = this.listParticipantsFromStored(stored);
    this.onParticipantsChange?.(id, list);
    return list;
  }

  stepParticipantSimulation(): { hasActiveIncident: boolean; movedCount: number } {
    if (!this.activeId) return { hasActiveIncident: false, movedCount: 0 };
    const stored = this.incidents.get(this.activeId);
    if (!stored || stored.incident.status !== 'active') {
      return { hasActiveIncident: false, movedCount: 0 };
    }

    const pts = stored.incident.location.points;
    const centerLat = pts.reduce((s, p) => s + p.latitude, 0) / pts.length;
    const centerLon = pts.reduce((s, p) => s + p.longitude, 0) / pts.length;
    const now = Date.now();
    let idx = 0;
    let movedCount = 0;

    for (const sp of stored.participants.values()) {
      if (sp.participant.presence !== 'online') {
        idx += 1;
        continue;
      }
      if (!sp.participant.location) {
        const seedBearing = (idx * 75 + 25) % 360;
        const seedDist = 45 + (idx % 4) * 20;
        const seeded = this.destinationPoint(centerLat, centerLon, seedBearing, seedDist);
        sp.simBearingDeg = (seedBearing + 90) % 360;
        this.applyParticipantLocation(
          stored,
          sp,
          seeded.latitude,
          seeded.longitude,
          { headingDeg: sp.simBearingDeg, speedMps: 1.8, source: 'sim' },
          now,
        );
      } else {
        const cur = sp.participant.location;
        const distFromCenter = haversineDistanceM(centerLat, centerLon, cur.latitude, cur.longitude);
        let bearing = sp.simBearingDeg ?? (cur.headingDeg ?? (idx * 75 + 115) % 360);
        if (distFromCenter > 220) {
          bearing = this.computeBearingDeg(cur.latitude, cur.longitude, centerLat, centerLon);
        } else {
          bearing = (bearing + 8) % 360;
        }
        sp.simBearingDeg = bearing;
        const nextPt = this.destinationPoint(cur.latitude, cur.longitude, bearing, 4);
        this.applyParticipantLocation(
          stored,
          sp,
          nextPt.latitude,
          nextPt.longitude,
          { headingDeg: bearing, speedMps: 2.0, source: 'sim' },
          now,
        );
      }
      movedCount += 1;
      idx += 1;
    }

    if (movedCount > 0) {
      this.onParticipantsChange?.(stored.incident.id, this.listParticipantsFromStored(stored));
    }
    return { hasActiveIncident: true, movedCount };
  }

  getActiveParticipantsSummary(): {
    incidentId: string | null;
    incidentTitle: string | null;
    participants: IncidentParticipant[];
  } {
    if (!this.activeId) {
      return { incidentId: null, incidentTitle: null, participants: [] };
    }
    const stored = this.incidents.get(this.activeId);
    if (!stored || stored.incident.status !== 'active') {
      return { incidentId: null, incidentTitle: null, participants: [] };
    }
    return {
      incidentId: stored.incident.id,
      incidentTitle: stored.incident.title,
      participants: this.listParticipantsFromStored(stored),
    };
  }

  getInvites(id: string, creds: { ownerToken?: string; participantToken?: string }): IncidentInvites {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents do not have active invites', 'closed');
    }
    const caller = this.resolveCaller(stored, creds);
    return this.toInvitesForIssuer(stored, caller.participantId);
  }

  tryGetActiveInvites(ownerToken: string | undefined): IncidentInvites | undefined {
    if (!this.activeId || !ownerToken) return undefined;
    const stored = this.incidents.get(this.activeId);
    if (!stored || !tokensEqual(ownerToken, stored.ownerToken)) return undefined;
    return this.toInvitesForIssuer(stored, OWNER_PARTICIPANT_ID);
  }

  getParticipants(
    id: string,
    creds: string | { ownerToken?: string; participantToken?: string } | undefined,
  ): IncidentParticipant[] {
    const stored = this.getStored(id);
    const normalized = typeof creds === 'string' || creds === undefined ? { ownerToken: creds } : creds;
    const caller = this.resolveCaller(stored, normalized);
    if (stored.incident.status !== 'active' && caller.role !== 'owner') {
      throw new IncidentError(403, 'This incident has ended. Live access is closed.', 'closed');
    }
    return this.listParticipantsFromStored(stored);
  }

  getActivity(id: string, creds: { ownerToken?: string; participantToken?: string }): IncidentActivityEvent[] {
    const stored = this.getStored(id);
    const caller = this.resolveCaller(stored, creds);
    if (stored.incident.status !== 'active' && caller.role !== 'owner') {
      throw new IncidentError(403, 'This incident has ended. Live access is closed.', 'closed');
    }
    return [...stored.activity];
  }

  getParticipantsInternal(id: string): IncidentParticipant[] | undefined {
    const stored = this.incidents.get(id);
    return stored ? this.listParticipantsFromStored(stored) : undefined;
  }

  getActivityInternal(id: string): IncidentActivityEvent[] | undefined {
    const stored = this.incidents.get(id);
    return stored ? [...stored.activity] : undefined;
  }

  resolveAccess(
    id: string,
    creds: { token?: string; ownerToken?: string; participantToken?: string; clientId?: string },
  ): IncidentAccessResponse {
    const stored = this.getStored(id);

    if (tokensEqual(creds.ownerToken, stored.ownerToken)) {
      const ownerPart = stored.participants.get(OWNER_PARTICIPANT_ID)?.participant;
      return {
        incident: stored.incident,
        role: 'owner',
        participant: ownerPart,
        ...(stored.incident.status === 'active'
          ? { invites: this.toInvitesForIssuer(stored, OWNER_PARTICIPANT_ID) }
          : {}),
      };
    }

    if (stored.incident.status !== 'active') {
      throw new IncidentError(403, 'This incident has ended. Live access is closed.', 'closed');
    }

    const existing = this.findParticipantByToken(stored, creds.participantToken);
    if (existing && existing.participant.presence !== 'left') {
      return {
        incident: stored.incident,
        role: existing.participant.role,
        participant: { ...existing.participant },
        invites: this.toInvitesForIssuer(stored, existing.participant.id),
      };
    }

    if (creds.clientId && stored.kickedClientIds.has(creds.clientId)) {
      throw new IncidentError(
        403,
        'You were removed from this incident and cannot rejoin with the same device.',
        'kicked',
      );
    }

    const inv = this.findInviteByToken(stored, creds.token);
    if (!inv) {
      throw new IncidentError(403, 'Valid invite link or owner access is required');
    }
    if (stored.incident.inviteLocked) {
      throw new IncidentError(403, 'New joins are currently locked by the incident owner', 'locked');
    }
    return {
      incident: stored.incident,
      role: inv.targetRole,
      invitedBy: this.getIssuerInfo(stored, inv.issuerId),
    };
  }

  resolveSocketAuth(auth: Record<string, unknown>): IncidentSocketResolution | null {
    if (typeof auth.incidentId !== 'string') return null;
    const stored = this.incidents.get(auth.incidentId);
    if (!stored) return null;

    const ownerToken = typeof auth.ownerToken === 'string' ? auth.ownerToken : undefined;
    if (tokensEqual(ownerToken, stored.ownerToken)) {
      return { incidentId: stored.incident.id, role: 'owner', participantId: OWNER_PARTICIPANT_ID };
    }

    if (stored.incident.status !== 'active') return null;

    const participantToken = typeof auth.participantToken === 'string' ? auth.participantToken : undefined;
    const sp = this.findParticipantByToken(stored, participantToken);
    if (sp && sp.participant.presence !== 'left') {
      return {
        incidentId: stored.incident.id,
        role: sp.participant.role,
        participantId: sp.participant.id,
        ...(sp.participant.inviteTokenId ? { inviteId: sp.participant.inviteTokenId } : {}),
      };
    }

    const inviteToken = typeof auth.inviteToken === 'string' ? auth.inviteToken : undefined;
    const inv = this.findInviteByToken(stored, inviteToken);
    if (inv && !stored.incident.inviteLocked) {
      return { incidentId: stored.incident.id, role: inv.targetRole, inviteId: inv.id };
    }

    return null;
  }

  setParticipantConnected(incidentId: string, participantId: string, socketId: string, connected: boolean): void {
    const stored = this.incidents.get(incidentId);
    if (!stored || stored.incident.status !== 'active') return;
    const sp = stored.participants.get(participantId);
    if (!sp || sp.participant.presence === 'left') return;
    const wasConnected = sp.participant.connected;
    if (connected) sp.socketIds.add(socketId);
    else sp.socketIds.delete(socketId);
    const nowConnected = sp.socketIds.size > 0;
    if (wasConnected !== nowConnected) {
      sp.participant.connected = nowConnected;
      if (nowConnected) {
        sp.participant.presence = 'online';
        delete sp.participant.disconnectedAt;
        if (sp.hadConnectedOnce || participantId === OWNER_PARTICIPANT_ID) {
          this.recordActivity(stored, 'connected', sp.participant);
        }
        sp.hadConnectedOnce = true;
      } else {
        sp.participant.presence = 'disconnected';
        sp.participant.disconnectedAt = Date.now();
        if (sp.participant.liveStream?.active) {
          delete sp.participant.liveStream;
          this.recordActivity(stored, 'stream_stopped', sp.participant);
        }
        this.recordActivity(stored, 'disconnected', sp.participant);
      }
      this.onParticipantsChange?.(incidentId, this.listParticipantsFromStored(stored));
    }
  }

  create(req: CreateIncidentRequest): CreateIncidentResponse {
    if (this.activeId !== null) {
      throw new IncidentError(409, 'An active incident is already in progress');
    }
    const title = typeof req?.title === 'string' ? req.title.trim() : '';
    if (!title) throw new IncidentError(400, 'title is required');

    const location = validateLocation(req.location);
    const droneIds = normalizeDroneIds(req.droneIds);
    const ownerName =
      typeof req.ownerName === 'string' && req.ownerName.trim() ? req.ownerName.trim() : 'Incident Owner';

    const now = Date.now();
    const id = `inc-${randomBytes(4).toString('hex')}`;
    const ownerToken = mintToken();
    const incident: Incident = {
      id,
      title,
      status: 'active',
      location,
      locationHistory: [
        {
          location,
          changedAt: now,
          changedBy: ownerName,
          summary: `Initial ${formatIncidentLocation(location)}`,
        },
      ],
      droneIds,
      ownerName,
      inviteLocked: false,
      startedAt: now,
      endedAt: null,
      updatedAt: now,
    };

    const ownerParticipant: StoredParticipant = {
      participant: {
        id: OWNER_PARTICIPANT_ID,
        name: ownerName,
        label: 'Owner',
        hasCustomName: true,
        role: 'owner',
        invitedBy: null,
        inviteTokenId: null,
        joinedAt: now,
        connected: false,
        presence: 'disconnected',
      },
      participantToken: '',
      socketIds: new Set(),
      hadConnectedOnce: false,
    };

    const stored: StoredIncident = {
      incident,
      ownerToken,
      invites: new Map(),
      issuerInviteIndex: new Map(),
      participants: new Map([[OWNER_PARTICIPANT_ID, ownerParticipant]]),
      kickedClientIds: new Set(),
      activity: [],
      observations: [],
      annotations: [],
      messages: [],
      mediaBlobs: new Map(),
      logs: [],
      droneTelemetry: new Map(),
      unnamedSeqByIssuer: new Map(),
      responderSeq: 0,
      observerSeq: 0,
    };

    this.pushLog(
      stored,
      'incident',
      ownerName,
      'Incident started',
      `Title: ${title} · Location: ${location.kind} (${location.points.length} pt${location.points.length === 1 ? '' : 's'}) · Drones: ${droneIds.length > 0 ? droneIds.join(', ') : 'None'}`,
      undefined,
      now,
    );

    this.mintInvite(stored, OWNER_PARTICIPANT_ID, 'responder');
    this.mintInvite(stored, OWNER_PARTICIPANT_ID, 'observer');

    this.incidents.set(id, stored);
    this.activeId = id;
    this.onChange?.(incident);
    return { incident, ownerToken, invites: this.toInvitesForIssuer(stored, OWNER_PARTICIPANT_ID) };
  }

  join(id: string, req: JoinIncidentRequest): JoinIncidentResponse {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(403, 'This incident has ended. Live access is closed.', 'closed');
    }
    const cleanClientId = typeof req?.clientId === 'string' && req.clientId.trim() ? req.clientId.trim() : undefined;
    if (cleanClientId && stored.kickedClientIds.has(cleanClientId)) {
      throw new IncidentError(
        403,
        'You were removed from this incident and cannot rejoin with the same device.',
        'kicked',
      );
    }

    const token = typeof req?.token === 'string' ? req.token.trim() : '';
    const inv = this.findInviteByToken(stored, token);
    if (!inv) {
      throw new IncidentError(403, 'Valid invite link is required');
    }
    if (stored.incident.inviteLocked) {
      throw new IncidentError(403, 'New joins are currently locked by the incident owner', 'locked');
    }

    let responderType: ResponderType | undefined;
    if (inv.targetRole === 'responder') {
      if (!req?.responderType || !VALID_RESPONDER_TYPES.has(req.responderType)) {
        throw new IncidentError(400, 'responderType is required for responders');
      }
      responderType = req.responderType;
    }

    const issuer = this.getIssuerInfo(stored, inv.issuerId);
    const trimmed = typeof req?.name === 'string' ? req.name.trim() : '';

    // Reuse existing participant record for the same clientId & role to prevent duplicates / Roster bloat.
    if (cleanClientId && !bugRegistry.has('double_join')) {
      const existing = Array.from(stored.participants.values()).find(
        (sp) =>
          sp.clientId === cleanClientId &&
          sp.participant.role === inv.targetRole,
      );
      if (existing) {
        const wasLeft = existing.participant.presence === 'left';
        if (trimmed) {
          existing.participant.name = trimmed;
          existing.participant.hasCustomName = true;
        }
        if (responderType) existing.participant.responderType = responderType;
        existing.participant.invitedBy = issuer;
        existing.participant.inviteTokenId = inv.id;
        existing.participant.presence = 'online';
        existing.participant.connected = false;
        delete existing.participant.leftAt;
        delete existing.participant.disconnectedAt;
        existing.hadConnectedOnce = false;
        existing.participantToken = mintToken();

        if (inv.targetRole === 'responder') {
          if (!stored.issuerInviteIndex.has(inviteKey(existing.participant.id, 'responder'))) {
            this.mintInvite(stored, existing.participant.id, 'responder');
          }
          if (!stored.issuerInviteIndex.has(inviteKey(existing.participant.id, 'observer'))) {
            this.mintInvite(stored, existing.participant.id, 'observer');
          }
        } else if (!stored.issuerInviteIndex.has(inviteKey(existing.participant.id, 'observer'))) {
          this.mintInvite(stored, existing.participant.id, 'observer');
        }

        if (wasLeft) {
          this.recordActivity(stored, 'rejoined', existing.participant, issuer.name);
        }
        this.onParticipantsChange?.(id, this.listParticipantsFromStored(stored));

        return {
          incident: stored.incident,
          role: inv.targetRole,
          participant: { ...existing.participant },
          participantToken: existing.participantToken,
          invites: this.toInvitesForIssuer(stored, existing.participant.id),
        };
      }
    }

    let label: string;
    if (inv.targetRole === 'responder') {
      stored.responderSeq += 1;
      label = `Responder ${stored.responderSeq}`;
    } else {
      stored.observerSeq += 1;
      label = `Observer ${stored.observerSeq}`;
    }

    const hasCustomName = Boolean(trimmed);
    let name: string;
    if (hasCustomName) {
      name = trimmed;
    } else {
      const nextNum = (stored.unnamedSeqByIssuer.get(inv.issuerId) ?? 0) + 1;
      stored.unnamedSeqByIssuer.set(inv.issuerId, nextNum);
      name =
        issuer.role === 'owner'
          ? `Invited by Owner #${nextNum}`
          : `Invited by ${issuer.name} #${nextNum}`;
    }

    const participantId = `part-${randomBytes(4).toString('hex')}`;
    const participantToken = mintToken();
    const participant: IncidentParticipant = {
      id: participantId,
      name,
      label,
      hasCustomName,
      role: inv.targetRole,
      ...(responderType ? { responderType } : {}),
      invitedBy: issuer,
      inviteTokenId: inv.id,
      joinedAt: Date.now(),
      connected: false,
      presence: 'online',
    };

    stored.participants.set(participantId, {
      participant,
      participantToken,
      ...(cleanClientId ? { clientId: cleanClientId } : {}),
      socketIds: new Set(),
      hadConnectedOnce: false,
    });

    if (inv.targetRole === 'responder') {
      this.mintInvite(stored, participantId, 'responder');
      this.mintInvite(stored, participantId, 'observer');
    } else {
      this.mintInvite(stored, participantId, 'observer');
    }
    const invites = this.toInvitesForIssuer(stored, participantId);

    this.recordActivity(stored, 'joined', participant, issuer.name);
    this.onParticipantsChange?.(id, this.listParticipantsFromStored(stored));

    return {
      incident: stored.incident,
      role: inv.targetRole,
      participant: { ...participant },
      participantToken,
      invites,
    };
  }

  leave(id: string, participantToken: string | undefined, cascade = false): IncidentParticipant[] {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot be modified', 'closed');
    }
    const sp = this.findParticipantByToken(stored, participantToken);
    if (!sp || sp.participant.presence === 'left') {
      throw new IncidentError(403, 'Valid active participant session is required');
    }

    sp.participant.connected = false;
    sp.participant.presence = 'left';
    sp.participant.leftAt = Date.now();
    delete sp.participant.disconnectedAt;
    if (sp.participant.liveStream?.active) {
      delete sp.participant.liveStream;
      this.recordActivity(stored, 'stream_stopped', sp.participant);
    }
    sp.participantToken = '';
    sp.socketIds.clear();

    const ownInviteIds = this.deleteInvitesForIssuer(stored, sp.participant.id);
    this.recordActivity(stored, 'left', sp.participant);

    if (cascade) {
      const descendantIds = this.collectActiveSubtreeIds(stored, sp.participant.id);
      if (descendantIds.length > 0 || ownInviteIds.length > 0) {
        this.revokeCascade(
          stored,
          descendantIds,
          ownInviteIds,
          'all',
          `${sp.participant.name} left the incident and removed their invite group.`,
          sp.participant.name,
        );
      }
    }

    // Disconnect only the leaving participant's own sockets (do not mark banned on intentional leave).
    this.onRevoke?.({
      incidentId: stored.incident.id,
      target: 'all',
      reason: 'You have left this incident.',
      participantIds: [sp.participant.id],
      inviteIds: [],
      kicked: false,
    });
    this.onParticipantsChange?.(id, this.listParticipantsFromStored(stored));
    return this.listParticipantsFromStored(stored);
  }

  createInvite(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    target: InviteRoleTarget,
  ): IncidentInvites {
    const stored = this.getStored(id);
    const caller = this.resolveCaller(stored, creds);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot create invites');
    }
    if (!VALID_INVITE_ROLES.has(target)) {
      throw new IncidentError(400, 'target must be responder or observer');
    }
    if (caller.role === 'observer' && target !== 'observer') {
      throw new IncidentError(403, 'Observers can only invite other observers');
    }
    const callerSp = stored.participants.get(caller.participantId);
    if (callerSp) this.assertCanContribute(callerSp);
    const key = inviteKey(caller.participantId, target);
    if (!stored.issuerInviteIndex.has(key)) {
      this.mintInvite(stored, caller.participantId, target);
    }
    return this.toInvitesForIssuer(stored, caller.participantId);
  }

  deleteInvite(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    target: RotateInviteTarget,
  ): IncidentInvites {
    const stored = this.getStored(id);
    const caller = this.resolveCaller(stored, creds);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot delete invites');
    }
    if (!VALID_ROTATE_TARGETS.has(target)) {
      throw new IncidentError(400, 'target must be all, responder, or observer');
    }
    if (caller.role === 'observer' && target !== 'observer') {
      throw new IncidentError(403, 'Observers can only delete observer invite links');
    }

    const targets: InviteRoleTarget[] = target === 'all' ? ['responder', 'observer'] : [target];
    const seedInviteIds: string[] = [];
    for (const r of targets) {
      const existingId = stored.issuerInviteIndex.get(inviteKey(caller.participantId, r));
      if (existingId) seedInviteIds.push(existingId);
    }
    const seedParticipants =
      caller.role === 'owner' && target === 'all'
        ? Array.from(stored.participants.keys()).filter((pid) => pid !== OWNER_PARTICIPANT_ID)
        : [];

    this.pushLog(stored, 'incident', caller.name, 'Invite link deleted', `Target: ${target}`);
    this.revokeCascade(
      stored,
      seedParticipants,
      seedInviteIds,
      target,
      caller.role === 'owner'
        ? 'Invite link was deleted by the incident owner.'
        : 'Invite link was deleted by the participant who invited you.',
      caller.name,
    );

    return this.toInvitesForIssuer(stored, caller.participantId);
  }

  rotateInvites(
    id: string,
    creds: { ownerToken?: string; participantToken?: string } | string | undefined,
    target: RotateInviteTarget = 'all',
  ): IncidentInvites {
    const normalizedCreds = typeof creds === 'string' || creds === undefined ? { ownerToken: creds } : creds;
    const stored = this.getStored(id);
    const caller = this.resolveCaller(stored, normalizedCreds);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot rotate invites');
    }
    if (!VALID_ROTATE_TARGETS.has(target)) {
      throw new IncidentError(400, 'target must be all, responder, or observer');
    }
    if (caller.role === 'observer' && target === 'responder') {
      throw new IncidentError(403, 'Observers can only rotate observer invite links');
    }

    const targets: InviteRoleTarget[] =
      caller.role === 'observer' ? ['observer'] : target === 'all' ? ['responder', 'observer'] : [target];
    const seedInviteIds: string[] = [];
    for (const r of targets) {
      const existingId = stored.issuerInviteIndex.get(inviteKey(caller.participantId, r));
      if (existingId) seedInviteIds.push(existingId);
    }
    const seedParticipants =
      caller.role === 'owner' && target === 'all'
        ? Array.from(stored.participants.keys()).filter((pid) => pid !== OWNER_PARTICIPANT_ID)
        : [];

    for (const r of targets) {
      this.mintInvite(stored, caller.participantId, r);
    }

    stored.incident = { ...stored.incident, updatedAt: Date.now() };
    this.pushLog(stored, 'incident', caller.name, 'Invite links rotated', `Target: ${target}`);
    this.revokeCascade(
      stored,
      seedParticipants,
      seedInviteIds,
      target,
      caller.role === 'owner'
        ? 'Invite access was rotated by the incident owner.'
        : 'Invite access was rotated by the participant who invited you.',
      caller.name,
    );
    this.onChange?.(stored.incident);
    return this.toInvitesForIssuer(stored, caller.participantId);
  }

  kickParticipant(
    id: string,
    creds: string | { ownerToken?: string; participantToken?: string } | undefined,
    participantId: string,
    cascade = true,
  ): IncidentParticipant[] {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot be modified', 'closed');
    }
    const normalized = typeof creds === 'string' || creds === undefined ? { ownerToken: creds } : creds;
    const caller = this.resolveCaller(stored, normalized);
    if (caller.role === 'observer') {
      throw new IncidentError(403, 'Observers cannot kick participants');
    }
    if (participantId === OWNER_PARTICIPANT_ID) {
      throw new IncidentError(400, 'Cannot kick the incident owner');
    }
    const targetSp = stored.participants.get(participantId);
    if (!targetSp) {
      throw new IncidentError(404, 'participant not found');
    }
    if (caller.role === 'responder' && !this.isInSubtree(stored, caller.participantId, participantId)) {
      throw new IncidentError(403, 'Responders can only kick participants in their invite subtree');
    }

    const reason =
      caller.role === 'owner'
        ? 'Your access was removed by the incident owner.'
        : `Your access was removed by ${caller.name}.`;

    if (cascade) {
      this.revokeCascade(stored, [participantId], [], 'all', reason, caller.name, true);
    } else {
      if (targetSp.clientId) stored.kickedClientIds.add(targetSp.clientId);
      this.deleteInvitesForIssuer(stored, participantId);
      if (targetSp.participant.presence !== 'left') {
        this.recordActivity(stored, 'kicked', targetSp.participant, caller.name);
      }
      stored.participants.delete(participantId);
      this.onRevoke?.({
        incidentId: stored.incident.id,
        target: 'all',
        reason,
        participantIds: [participantId],
        inviteIds: [],
        kicked: true,
      });
      this.onParticipantsChange?.(stored.incident.id, this.listParticipantsFromStored(stored));
    }

    return this.listParticipantsFromStored(stored);
  }

  update(id: string, ownerToken: string | undefined, patch: UpdateIncidentRequest): Incident {
    const stored = this.getStored(id);
    if (!tokensEqual(ownerToken, stored.ownerToken)) {
      throw new IncidentError(403, 'Only the incident owner can edit this incident');
    }
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot be edited');
    }

    const next: Incident = { ...stored.incident };
    if (patch.title !== undefined) {
      const title = typeof patch.title === 'string' ? patch.title.trim() : '';
      if (!title) throw new IncidentError(400, 'title cannot be empty');
      next.title = title;
    }
    if (patch.ownerName !== undefined) {
      const ownerName = typeof patch.ownerName === 'string' ? patch.ownerName.trim() : '';
      if (!ownerName) throw new IncidentError(400, 'ownerName cannot be empty');
      next.ownerName = ownerName;
      const ownerPart = stored.participants.get(OWNER_PARTICIPANT_ID);
      if (ownerPart) ownerPart.participant.name = ownerName;
    }
    if (patch.location !== undefined) {
      next.location = validateLocation(patch.location);
    }
    if (patch.droneIds !== undefined) {
      next.droneIds = normalizeDroneIds(patch.droneIds);
    }
    if (patch.category !== undefined) {
      if (patch.category === null) {
        delete next.category;
      } else if (!VALID_CATEGORIES.has(patch.category)) {
        throw new IncidentError(400, 'invalid category');
      } else {
        next.category = patch.category;
      }
    }
    if (patch.severity !== undefined) {
      if (patch.severity === null) {
        delete next.severity;
      } else if (!VALID_SEVERITIES.has(patch.severity)) {
        throw new IncidentError(400, 'invalid severity');
      } else {
        next.severity = patch.severity;
      }
    }
    if (patch.description !== undefined) {
      if (patch.description === null || (typeof patch.description === 'string' && !patch.description.trim())) {
        delete next.description;
      } else if (typeof patch.description === 'string') {
        next.description = patch.description.trim();
      } else {
        throw new IncidentError(400, 'description must be a string');
      }
    }
    if (patch.inviteLocked !== undefined) {
      if (typeof patch.inviteLocked !== 'boolean') {
        throw new IncidentError(400, 'inviteLocked must be boolean');
      }
      next.inviteLocked = patch.inviteLocked;
    }

    const prev = stored.incident;
    next.updatedAt = Date.now();
    const locationChanged = JSON.stringify(next.location) !== JSON.stringify(prev.location);
    if (locationChanged) {
      const prevHist = prev.locationHistory?.length
        ? prev.locationHistory
        : [{ location: prev.location, changedAt: prev.startedAt, changedBy: prev.ownerName }];
      next.locationHistory = [
        ...prevHist,
        {
          location: next.location,
          changedAt: next.updatedAt,
          changedBy: next.ownerName,
          summary: `${formatIncidentLocation(prev.location)} -> ${formatIncidentLocation(next.location)}`,
        },
      ];
    }
    stored.incident = next;

    const changes: string[] = [];
    if (next.title !== prev.title) changes.push(`Title: "${prev.title}" -> "${next.title}"`);
    if (next.ownerName !== prev.ownerName) changes.push(`Owner: "${prev.ownerName}" -> "${next.ownerName}"`);
    if (locationChanged) {
      changes.push(`Location: ${formatIncidentLocation(prev.location)} -> ${formatIncidentLocation(next.location)}`);
      const ownerPart = stored.participants.get(OWNER_PARTICIPANT_ID)?.participant;
      if (ownerPart) {
        this.recordActivity(
          stored,
          'location_changed',
          ownerPart,
          `${formatIncidentLocation(prev.location)} -> ${formatIncidentLocation(next.location)}`,
        );
      }
    }
    if (JSON.stringify(next.droneIds) !== JSON.stringify(prev.droneIds)) {
      changes.push(`Drones: [${prev.droneIds.join(', ') || 'none'}] -> [${next.droneIds.join(', ') || 'none'}]`);
    }
    if (next.category !== prev.category) {
      changes.push(`Category: ${prev.category ?? 'unset'} -> ${next.category ?? 'unset'}`);
    }
    if (next.severity !== prev.severity) {
      changes.push(`Severity: ${(prev.severity ?? 'unset').toUpperCase()} -> ${(next.severity ?? 'unset').toUpperCase()}`);
    }
    if ((next.description ?? '') !== (prev.description ?? '')) {
      changes.push(`Notes: "${prev.description ?? 'none'}" -> "${next.description ?? 'none'}"`);
    }
    if (Boolean(next.inviteLocked) !== Boolean(prev.inviteLocked)) {
      changes.push(`Joins: ${prev.inviteLocked ? 'locked' : 'unlocked'} -> ${next.inviteLocked ? 'locked' : 'unlocked'}`);
    }

    if (changes.length > 0) {
      this.pushLog(
        stored,
        'incident',
        next.ownerName,
        'Incident settings updated',
        changes.join(' · '),
        undefined,
        next.updatedAt,
      );
    }
    this.onChange?.(next);
    if (patch.ownerName !== undefined) {
      this.onParticipantsChange?.(id, this.listParticipantsFromStored(stored));
    }
    return next;
  }

  private buildDroneSnapshot(cache: DroneTelemetryCache): IncidentLogDroneMetrics {
    return {
      deviceId: cache.deviceId,
      deviceName: this.deviceNames.get(cache.deviceId) ?? cache.deviceId,
      ...(cache.flightStatus !== undefined ? { flightStatus: cache.flightStatus } : {}),
      ...(cache.headingDeg !== undefined ? { headingDeg: cache.headingDeg } : {}),
      ...(cache.batteryPct !== undefined ? { batteryPct: Number(cache.batteryPct.toFixed(1)) } : {}),
      ...(cache.distanceM !== undefined ? { distanceM: Number(cache.distanceM.toFixed(1)) } : {}),
      ...(cache.altitudeM !== undefined ? { altitudeM: Number(cache.altitudeM.toFixed(1)) } : {}),
      ...(cache.latitude !== undefined ? { latitude: cache.latitude } : {}),
      ...(cache.longitude !== undefined ? { longitude: cache.longitude } : {}),
    };
  }

  recordTelemetry(topicName: string, payload: unknown): void {
    if (topicName === DEVICES_TOPIC && Array.isArray(payload)) {
      for (const dev of payload as DeviceInfo[]) {
        if (dev?.id && dev?.name) this.deviceNames.set(dev.id, dev.name);
      }
      return;
    }

    if (!this.activeId) return;
    const stored = this.incidents.get(this.activeId);
    if (!stored || stored.incident.status !== 'active') return;

    const parsed = parseTopic(topicName);
    if (!parsed || !stored.incident.droneIds.includes(parsed.deviceId)) return;

    let cache = stored.droneTelemetry.get(parsed.deviceId);
    if (!cache) {
      cache = { deviceId: parsed.deviceId, lastLoggedTs: 0 };
      stored.droneTelemetry.set(parsed.deviceId, cache);
    }

    const now = Date.now();
    const droneName = this.deviceNames.get(parsed.deviceId) ?? parsed.deviceId;
    cache.lastTelemetryTs = now;
    if (
      cache.lastFreshnessState &&
      cache.lastFreshnessState !== 'live' &&
      cache.lastFreshnessState !== 'unavailable'
    ) {
      const prevF = cache.lastFreshnessState;
      cache.lastFreshnessState = 'live';
      this.pushLog(
        stored,
        'drone',
        droneName,
        'Drone telemetry recovered',
        `Recovered from ${prevF}`,
        this.buildDroneSnapshot(cache),
        now,
      );
    } else {
      cache.lastFreshnessState = 'live';
    }

    if (parsed.attribute === 'battery' && payload && typeof payload === 'object') {
      const pct = (payload as Partial<BatteryPayload>).percent;
      if (typeof pct === 'number' && Number.isFinite(pct)) cache.batteryPct = pct;
      return;
    }

    if (parsed.attribute === 'attitude' && payload && typeof payload === 'object') {
      const yaw = (payload as Partial<AttitudePayload>).yaw;
      if (typeof yaw === 'number' && Number.isFinite(yaw)) cache.headingDeg = normalizeDeg(yaw);
      return;
    }

    if (parsed.attribute === 'global_position' && payload && typeof payload === 'object') {
      const gp = payload as Partial<GlobalPositionPayload>;
      if (gp.position && typeof gp.position.latitude === 'number' && typeof gp.position.longitude === 'number') {
        cache.latitude = gp.position.latitude;
        cache.longitude = gp.position.longitude;
        if (typeof gp.position.height === 'number') cache.altitudeM = gp.position.height;
      }
      if (gp.home_position && typeof gp.home_position.distance === 'number') {
        cache.distanceM = gp.home_position.distance;
      }

      if (cache.flightStatus && cache.flightStatus !== 'standby' && cache.latitude !== undefined && cache.longitude !== undefined) {
        const elapsed = now - cache.lastLoggedTs;
        const movedM =
          cache.lastLoggedLat !== undefined && cache.lastLoggedLon !== undefined
            ? haversineDistanceM(cache.lastLoggedLat, cache.lastLoggedLon, cache.latitude, cache.longitude)
            : Infinity;
        const headingDelta =
          cache.lastLoggedHeading !== undefined && cache.headingDeg !== undefined
            ? angleDeltaDeg(cache.lastLoggedHeading, cache.headingDeg)
            : 0;
        const significantMove = movedM >= MOVEMENT_MIN_METERS || headingDelta >= MOVEMENT_MIN_HEADING_DEG;
        if (elapsed >= MOVEMENT_MIN_INTERVAL_MS && (significantMove || elapsed >= MOVEMENT_FORCE_INTERVAL_MS)) {
          const snap = this.buildDroneSnapshot(cache);
          this.pushLog(stored, 'drone', droneName, 'Movement update', formatDroneMetricsLine(snap), snap, now);
          cache.lastLoggedLat = cache.latitude;
          cache.lastLoggedLon = cache.longitude;
          cache.lastLoggedHeading = cache.headingDeg;
          cache.lastLoggedTs = now;
        }
      }
      return;
    }

    if (parsed.attribute === 'flight_status' && payload && typeof payload === 'object') {
      const nextStatus = (payload as Partial<FlightStatusPayload>).flight_status;
      if (!nextStatus || nextStatus === cache.flightStatus) return;
      const prevStatus = cache.flightStatus;
      cache.flightStatus = nextStatus;
      const eventLabel =
        nextStatus === 'taking_off'
          ? 'Taking off'
          : nextStatus === 'in_flight'
            ? 'In flight'
            : nextStatus === 'landing'
              ? 'Landing (returning)'
              : prevStatus
                ? 'Landed (standby)'
                : 'Standby';
      const snap = this.buildDroneSnapshot(cache);
      this.pushLog(stored, 'drone', droneName, eventLabel, formatDroneMetricsLine(snap), snap, now);
      cache.lastLoggedLat = cache.latitude;
      cache.lastLoggedLon = cache.longitude;
      cache.lastLoggedHeading = cache.headingDeg;
      cache.lastLoggedTs = now;
      return;
    }

    if (parsed.attribute === 'video' && payload && typeof payload === 'object') {
      const vp = payload as Partial<VideoPayload>;
      const videoKey = `${vp.enabled ? 'on' : 'off'}:${vp.url ?? ''}`;
      if (cache.lastVideoKey !== videoKey) {
        const hadPrev = cache.lastVideoKey !== undefined;
        cache.lastVideoKey = videoKey;
        if (hadPrev || vp.enabled) {
          this.pushLog(
            stored,
            'drone',
            droneName,
            vp.enabled ? 'Drone video stream active' : 'Drone video stream stopped',
            vp.url ? `Stream URL: ${vp.url}` : undefined,
            this.buildDroneSnapshot(cache),
            now,
          );
        }
      }
      return;
    }

    if (parsed.attribute === 'alerts' && payload && typeof payload === 'object') {
      const alert = payload as Partial<AlertPayload>;
      if (typeof alert.message === 'string') {
        const snap = this.buildDroneSnapshot(cache);
        this.pushLog(
          stored,
          'drone',
          droneName,
          `Alert (${(alert.level ?? 'info').toUpperCase()}: ${alert.code ?? 'NOTICE'})`,
          `${alert.message}${snap.batteryPct !== undefined ? ` · Battery: ${snap.batteryPct.toFixed(1)}%` : ''}`,
          snap,
          now,
        );
      }
      return;
    }

    if (
      !['battery', 'attitude', 'global_position', 'flight_status', 'heartbeat', 'dock'].includes(parsed.attribute) &&
      payload !== undefined
    ) {
      cache.lastCustomLogTs ??= new Map();
      const prevTs = cache.lastCustomLogTs.get(parsed.attribute) ?? 0;
      if (now - prevTs >= 5_000) {
        cache.lastCustomLogTs.set(parsed.attribute, now);
        const detail = typeof payload === 'object' ? JSON.stringify(payload).slice(0, 160) : String(payload);
        this.pushLog(
          stored,
          'drone',
          droneName,
          `Custom telemetry (${parsed.attribute})`,
          detail,
          this.buildDroneSnapshot(cache),
          now,
        );
      }
    }
  }

  listClosedHistory(): IncidentHistoryItem[] {
    const out: IncidentHistoryItem[] = [];
    for (const stored of this.incidents.values()) {
      if (stored.incident.status !== 'closed') continue;
      out.push({
        incident: stored.incident,
        participantCount: stored.participants.size,
        entryCount: stored.logs.filter((e) => e.category !== 'incident').length,
      });
    }
    return out.sort(
      (a, b) =>
        (b.incident.endedAt ?? b.incident.updatedAt) -
        (a.incident.endedAt ?? a.incident.updatedAt),
    );
  }

  getLogReport(
    id: string,
    auth: { ownerToken?: string; participantToken?: string; inviteToken?: string } = {},
  ): IncidentLogReport {
    const stored = this.getStored(id);
    if ((auth.participantToken || auth.inviteToken) && !tokensEqual(auth.ownerToken, stored.ownerToken)) {
      throw new IncidentError(403, 'Responders and observers cannot view incident log files');
    }
    if (stored.incident.status !== 'closed') {
      throw new IncidentError(409, 'Incident log file is only available after the incident closes');
    }
    return {
      incident: stored.incident,
      participants: this.listParticipantsFromStored(stored),
      entries: [...stored.logs].sort((a, b) => a.timestamp - b.timestamp),
      observations: [...stored.observations],
      annotations: [...stored.annotations],
      messages: [...stored.messages],
    };
  }

  getBrief(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
  ): IncidentBriefReport {
    const stored = this.getStored(id);
    this.resolveCaller(stored, creds);
    return {
      incident: stored.incident,
      serverTime: Date.now(),
      activeParticipantsCount: this.listParticipantsFromStored(stored).filter((p) => p.presence !== 'left').length,
      entries: [...stored.logs].sort((a, b) => a.timestamp - b.timestamp),
      observations: [...stored.observations],
      annotations: [...stored.annotations],
      messages: [...stored.messages],
    };
  }

  recordSimulatorEvent(source: string, event: string, details?: string): void {
    if (!this.activeId) return;
    const stored = this.incidents.get(this.activeId);
    if (!stored || stored.incident.status !== 'active') return;
    this.pushLog(stored, 'simulator', source, event, details);
  }

  recordSimConnectionChange(connected: boolean): void {
    const prev = this.lastSimConnected;
    this.lastSimConnected = connected;
    if (prev === null || prev === connected) return;
    if (!this.activeId) return;
    const stored = this.incidents.get(this.activeId);
    if (!stored || stored.incident.status !== 'active') return;
    this.pushLog(
      stored,
      'simulator',
      'Simulator Link',
      connected ? 'Simulator reconnected' : 'Simulator offline / disconnected',
    );
  }

  reportClientEvent(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    body: { category?: IncidentLogCategory; source?: string; event?: string; details?: string },
  ): void {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') return;
    const caller = this.resolveCaller(stored, creds);
    const event = typeof body.event === 'string' ? body.event.trim().slice(0, 120) : '';
    if (!event) throw new IncidentError(400, 'event is required');
    const source =
      typeof body.source === 'string' && body.source.trim()
        ? body.source.trim().slice(0, 80)
        : caller.name;
    const category: IncidentLogCategory =
      body.category === 'drone' || body.category === 'simulator' || body.category === 'incident'
        ? body.category
        : 'participant';
    const details = typeof body.details === 'string' && body.details.trim() ? body.details.trim().slice(0, 200) : undefined;
    this.pushLog(stored, category, source, event, details);
  }

  checkActiveHealthAndStationary(now = Date.now(), stationaryThresholdMs = 120_000): void {
    if (!this.activeId) return;
    const stored = this.incidents.get(this.activeId);
    if (!stored || stored.incident.status !== 'active') return;

    for (const droneId of stored.incident.droneIds) {
      const cache = stored.droneTelemetry.get(droneId);
      if (!cache || cache.lastTelemetryTs === undefined) continue;
      const state = computeFreshness(cache.lastTelemetryTs, now);
      if (state !== cache.lastFreshnessState) {
        cache.lastFreshnessState = state;
        const droneName = this.deviceNames.get(droneId) ?? droneId;
        const snap = this.buildDroneSnapshot(cache);
        if (state === 'delayed') {
          this.pushLog(stored, 'drone', droneName, 'Drone telemetry delayed', '>3s without update', snap, now);
        } else if (state === 'stale') {
          this.pushLog(stored, 'drone', droneName, 'Drone telemetry stale', '>10s without update', snap, now);
        } else if (state === 'disconnected') {
          this.pushLog(stored, 'drone', droneName, 'Drone telemetry offline / disconnected', '>30s without update', snap, now);
        }
      }
    }

    for (const sp of stored.participants.values()) {
      const p = sp.participant;
      if (p.role !== 'responder' || p.presence !== 'online' || !p.location) continue;
      const lastMoved = p.location.lastMovedAt;
      if (now - lastMoved >= stationaryThresholdMs && sp.stationaryAlertedAtMovedTs !== lastMoved) {
        sp.stationaryAlertedAtMovedTs = lastMoved;
        this.recordActivity(
          stored,
          'stationary_warning',
          p,
          `stationary near ${p.location.latitude.toFixed(4)}, ${p.location.longitude.toFixed(4)}`,
        );
      }
    }
  }

  setParticipantReadOnly(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    targetParticipantId: string,
    readOnly: boolean,
  ): IncidentParticipant[] {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot be modified', 'closed');
    }
    const caller = this.resolveCaller(stored, creds);
    if (caller.role !== 'owner' && caller.role !== 'responder') {
      throw new IncidentError(403, 'Only the incident owner or a responder can toggle read-only mode');
    }
    const targetSp = stored.participants.get(targetParticipantId);
    if (!targetSp || targetSp.participant.presence === 'left') {
      throw new IncidentError(404, 'participant not found');
    }
    if (targetSp.participant.role !== 'observer') {
      throw new IncidentError(400, 'Read-only mode can only be toggled for observers');
    }
    const nextReadOnly = Boolean(readOnly);
    targetSp.participant.readOnly = nextReadOnly;
    if (nextReadOnly && targetSp.participant.liveStream?.active) {
      delete targetSp.participant.liveStream;
      this.recordActivity(stored, 'stream_stopped', targetSp.participant);
    }
    this.recordActivity(
      stored,
      'participant_readonly_changed',
      targetSp.participant,
      `${nextReadOnly ? 'read-only enabled' : 'read-only disabled'} by ${caller.name}`,
    );
    const list = this.listParticipantsFromStored(stored);
    this.onParticipantsChange?.(id, list);
    return list;
  }

  private assertCanContribute(sp: StoredParticipant): void {
    if (sp.participant.role === 'observer' && sp.participant.readOnly) {
      throw new IncidentError(403, 'Observer is in read-only mode');
    }
  }

  private normalizeContextRef(stored: StoredIncident, raw?: IncidentContextRef): IncidentContextRef | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const out: IncidentContextRef = {};
    if (typeof raw.annotationId === 'string' && raw.annotationId.trim()) {
      const ann = stored.annotations.find((a) => a.id === raw.annotationId);
      out.annotationId = raw.annotationId.trim();
      out.annotationLabel = ann?.label ?? (typeof raw.annotationLabel === 'string' ? raw.annotationLabel.trim() : undefined);
    }
    if (typeof raw.droneId === 'string' && raw.droneId.trim()) {
      out.droneId = raw.droneId.trim();
      out.droneName =
        (typeof raw.droneName === 'string' && raw.droneName.trim()) ||
        this.deviceNames.get(out.droneId) ||
        out.droneId;
      if (raw.droneSnapshot && typeof raw.droneSnapshot === 'object') {
        out.droneSnapshot = {
          ...(typeof raw.droneSnapshot.latitude === 'number' ? { latitude: raw.droneSnapshot.latitude } : {}),
          ...(typeof raw.droneSnapshot.longitude === 'number' ? { longitude: raw.droneSnapshot.longitude } : {}),
          ...(typeof raw.droneSnapshot.altitudeM === 'number' ? { altitudeM: raw.droneSnapshot.altitudeM } : {}),
          ...(typeof raw.droneSnapshot.batteryPct === 'number' ? { batteryPct: raw.droneSnapshot.batteryPct } : {}),
          capturedAt: typeof raw.droneSnapshot.capturedAt === 'number' ? raw.droneSnapshot.capturedAt : Date.now(),
        };
      }
    }
    if (typeof raw.replyToMessageId === 'string' && raw.replyToMessageId.trim()) {
      out.replyToMessageId = raw.replyToMessageId.trim();
    }
    if (typeof raw.replyToObservationId === 'string' && raw.replyToObservationId.trim()) {
      out.replyToObservationId = raw.replyToObservationId.trim();
    }
    if (typeof raw.replyPreview === 'string' && raw.replyPreview.trim()) {
      out.replyPreview = raw.replyPreview.trim().slice(0, 120);
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  getAnnotationsInternal(incidentId: string): IncidentAnnotation[] | undefined {
    const stored = this.incidents.get(incidentId);
    return stored ? [...stored.annotations] : undefined;
  }

  getAnnotations(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
  ): IncidentAnnotation[] {
    const stored = this.getStored(id);
    this.resolveCaller(stored, creds);
    return [...stored.annotations];
  }

  private validateAnnotationPoints(kind: AnnotationShapeKind, rawPoints: unknown): GeoPoint[] {
    if (!Array.isArray(rawPoints)) throw new IncidentError(400, 'annotation points array is required');
    const pts = rawPoints.map(validatePoint);
    if (kind === 'point' && pts.length !== 1) throw new IncidentError(400, 'point annotation requires 1 coordinate');
    if (kind === 'line' && pts.length < 2) throw new IncidentError(400, 'line annotation requires at least 2 coordinates');
    if (kind === 'polygon' && pts.length < 3) throw new IncidentError(400, 'polygon annotation requires at least 3 coordinates');
    return pts;
  }

  createAnnotation(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    req: CreateAnnotationRequest,
  ): IncidentAnnotation {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot add annotations', 'closed');
    }
    const caller = this.resolveCaller(stored, creds);
    const sp = stored.participants.get(caller.participantId);
    if (!sp || sp.participant.presence === 'left') {
      throw new IncidentError(403, 'Participant is not active in this incident');
    }
    this.assertCanContribute(sp);
    const kind = req?.kind;
    if (kind !== 'point' && kind !== 'line' && kind !== 'polygon') {
      throw new IncidentError(400, 'kind must be point, line, or polygon');
    }
    const label = typeof req?.label === 'string' ? req.label.trim().slice(0, 80) : '';
    if (!label) throw new IncidentError(400, 'annotation label is required');
    const category =
      req?.category && VALID_ANNOTATION_CATEGORIES.has(req.category)
        ? req.category
        : kind === 'line'
          ? 'perimeter'
          : kind === 'polygon'
            ? 'search_sector'
            : 'general';
    const points = this.validateAnnotationPoints(kind, req?.points);
    const note = typeof req?.note === 'string' && req.note.trim() ? req.note.trim().slice(0, 300) : undefined;
    const now = Date.now();
    const ann: IncidentAnnotation = {
      id: `ann-${randomBytes(4).toString('hex')}`,
      incidentId: id,
      authorId: sp.participant.id,
      authorName: sp.participant.name,
      authorRole: sp.participant.role,
      kind,
      category,
      label,
      ...(note ? { note } : {}),
      points,
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    stored.annotations.push(ann);
    const details = `${kind.toUpperCase()} (${category}): "${label}"${note ? ` · ${note}` : ''}`;
    this.pushLog(stored, 'participant', sp.participant.name, 'Added map annotation', details, undefined, now);
    this.recordActivity(stored, 'annotation_changed', sp.participant, `added ${ann.kind} "${ann.label}"`, true);
    this.onAnnotationsChange?.(id, [...stored.annotations]);
    return ann;
  }

  private assertCanEditAnnotation(
    caller: { participantId: string; role: IncidentAccessRole },
    ann: IncidentAnnotation,
  ): void {
    if (caller.role === 'owner' || caller.role === 'responder') return;
    if (ann.authorId === caller.participantId) return;
    throw new IncidentError(403, 'Observers can only edit or delete annotations they created');
  }

  updateAnnotation(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    annId: string,
    req: UpdateAnnotationRequest,
  ): IncidentAnnotation {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot edit annotations', 'closed');
    }
    const caller = this.resolveCaller(stored, creds);
    const sp = stored.participants.get(caller.participantId);
    if (!sp || sp.participant.presence === 'left') {
      throw new IncidentError(403, 'Participant is not active in this incident');
    }
    this.assertCanContribute(sp);
    const idx = stored.annotations.findIndex((a) => a.id === annId);
    if (idx < 0) throw new IncidentError(404, 'Annotation not found');
    const existing = stored.annotations[idx];
    this.assertCanEditAnnotation(caller, existing);

    const next: IncidentAnnotation = {
      ...existing,
      updatedAt: Date.now(),
      updatedBy: sp.participant.name,
    };
    if (req.label !== undefined) {
      const label = typeof req.label === 'string' ? req.label.trim().slice(0, 80) : '';
      if (!label) throw new IncidentError(400, 'annotation label cannot be empty');
      next.label = label;
    }
    if (req.category !== undefined && VALID_ANNOTATION_CATEGORIES.has(req.category)) {
      next.category = req.category;
    }
    if (req.note !== undefined) {
      next.note = typeof req.note === 'string' && req.note.trim() ? req.note.trim().slice(0, 300) : undefined;
    }
    if (req.points !== undefined) {
      next.points = this.validateAnnotationPoints(existing.kind, req.points);
    }
    if (req.status === 'active' || req.status === 'resolved') {
      next.status = req.status;
    }
    stored.annotations[idx] = next;
    const evName = next.status === 'resolved' && existing.status !== 'resolved'
      ? 'Resolved map annotation'
      : 'Updated map annotation';
    this.pushLog(stored, 'participant', sp.participant.name, evName, `${next.kind.toUpperCase()}: "${next.label}"`, undefined, next.updatedAt);
    this.recordActivity(stored, 'annotation_changed', sp.participant, `${evName.toLowerCase()} "${next.label}"`, true);
    this.onAnnotationsChange?.(id, [...stored.annotations]);
    return next;
  }

  deleteAnnotation(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    annId: string,
  ): IncidentAnnotation[] {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot delete annotations', 'closed');
    }
    const caller = this.resolveCaller(stored, creds);
    const sp = stored.participants.get(caller.participantId);
    if (!sp || sp.participant.presence === 'left') {
      throw new IncidentError(403, 'Participant is not active in this incident');
    }
    this.assertCanContribute(sp);
    const idx = stored.annotations.findIndex((a) => a.id === annId);
    if (idx < 0) throw new IncidentError(404, 'Annotation not found');
    const existing = stored.annotations[idx];
    this.assertCanEditAnnotation(caller, existing);

    stored.annotations.splice(idx, 1);
    const now = Date.now();
    this.pushLog(stored, 'participant', sp.participant.name, 'Deleted map annotation', `"${existing.label}"`, undefined, now);
    this.recordActivity(stored, 'annotation_changed', sp.participant, `removed "${existing.label}"`, true);
    this.onAnnotationsChange?.(id, [...stored.annotations]);
    return [...stored.annotations];
  }

  getMessagesInternal(incidentId: string): IncidentChatMessage[] | undefined {
    const stored = this.incidents.get(incidentId);
    return stored ? [...stored.messages] : undefined;
  }

  getMessages(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
  ): IncidentChatMessage[] {
    const stored = this.getStored(id);
    this.resolveCaller(stored, creds);
    return [...stored.messages];
  }

  private resolveMessageTags(
    stored: StoredIncident,
    senderId: string,
    text: string,
    mentionParticipantIds?: string[],
  ): { tags: ChatTagTarget[]; targetParticipantIds: string[] } {
    const activeMembers = Array.from(stored.participants.values())
      .map((sp) => sp.participant)
      .filter((p) => p.presence !== 'left');
    const tags: ChatTagTarget[] = [];
    const seenTagKey = new Set<string>();
    const targets = new Set<string>();

    const addTag = (t: ChatTagTarget, recipients: IncidentParticipant[]) => {
      const k = `${t.kind}:${t.responderType ?? ''}:${t.participantId ?? ''}`;
      if (!seenTagKey.has(k)) {
        seenTagKey.add(k);
        tags.push(t);
      }
      for (const r of recipients) {
        if (r.id !== senderId) targets.add(r.id);
      }
    };

    const lowerText = text.toLowerCase();
    for (const p of activeMembers) {
      if (p.id === senderId) continue;
      if (lowerText.includes(`@${p.name.toLowerCase()}`)) {
        addTag(
          { raw: `@${p.name}`, kind: 'participant', participantId: p.id, label: p.name },
          [p],
        );
      }
    }

    const tokenRe = /@([a-zA-Z0-9_#-]+)/g;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(text)) !== null) {
      const token = m[1].toLowerCase();
      if (token === 'all') {
        addTag({ raw: '@all', kind: 'all', label: 'Everyone' }, activeMembers);
      } else if (token === 'responders') {
        addTag(
          { raw: '@responders', kind: 'responders', label: 'All Responders' },
          activeMembers.filter((p) => p.role === 'responder'),
        );
      } else if (token === 'observers') {
        addTag(
          { raw: '@observers', kind: 'observers', label: 'All Observers' },
          activeMembers.filter((p) => p.role === 'observer'),
        );
      } else if (token === 'droneteam' || token === 'drone' || token === 'owner') {
        addTag(
          { raw: `@${m[1]}`, kind: 'droneteam', label: token === 'owner' ? 'Owner' : 'Drone Team' },
          activeMembers.filter((p) => p.role === 'owner'),
        );
      } else if (VALID_RESPONDER_TYPES.has(token as ResponderType)) {
        const rType = token as ResponderType;
        addTag(
          {
            raw: `@${token}`,
            kind: 'group',
            responderType: rType,
            label: RESPONDER_TYPE_LABELS[rType],
          },
          activeMembers.filter((p) => p.role === 'responder' && p.responderType === rType),
        );
      } else {
        const norm = token.replace(/[_-]+/g, ' ');
        const exact = activeMembers.find(
          (p) =>
            p.id !== senderId &&
            (p.name.toLowerCase() === token ||
              p.name.toLowerCase() === norm ||
              p.name.toLowerCase().replace(/\s+/g, '_') === token),
        );
        const prefixMatches =
          !exact && norm.length >= 2
            ? activeMembers.filter((p) => p.id !== senderId && p.name.toLowerCase().startsWith(norm))
            : [];
        const matched = exact ?? (prefixMatches.length === 1 ? prefixMatches[0] : undefined);
        if (matched && matched.id !== senderId) {
          addTag(
            { raw: `@${m[1]}`, kind: 'participant', participantId: matched.id, label: matched.name },
            [matched],
          );
        }
      }
    }

    if (Array.isArray(mentionParticipantIds)) {
      for (const pid of mentionParticipantIds) {
        if (typeof pid !== 'string' || pid === senderId) continue;
        const matched = activeMembers.find((p) => p.id === pid);
        if (matched) {
          addTag(
            { raw: `@${matched.name}`, kind: 'participant', participantId: matched.id, label: matched.name },
            [matched],
          );
        }
      }
    }

    return { tags, targetParticipantIds: Array.from(targets) };
  }

  createMessage(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    req: CreateChatMessageRequest,
  ): IncidentChatMessage {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active' && !bugRegistry.has('closed_mutation_leak')) {
      throw new IncidentError(409, 'Closed incidents cannot accept messages', 'closed');
    }
    const caller = this.resolveCaller(stored, creds);
    const sp = stored.participants.get(caller.participantId);
    if (!sp || sp.participant.presence === 'left') {
      throw new IncidentError(403, 'Participant is not active in this incident');
    }
    this.assertCanContribute(sp);
    const text = typeof req?.text === 'string' ? req.text.trim().slice(0, 1000) : '';
    if (!text) throw new IncidentError(400, 'message text is required');

    const { tags, targetParticipantIds } = this.resolveMessageTags(
      stored,
      sp.participant.id,
      text,
      req.mentionParticipantIds,
    );
    const context = this.normalizeContextRef(stored, req.context);
    let location = req.location !== undefined ? validatePoint(req.location) : undefined;
    if (!location && context?.annotationId) {
      const ann = stored.annotations.find((a) => a.id === context.annotationId);
      if (ann?.points[0]) location = ann.points[0];
    }
    const now = Date.now();
    const priority = Boolean(req.priority);
    const msg: IncidentChatMessage = {
      id: `msg-${randomBytes(5).toString('hex')}`,
      incidentId: id,
      senderId: sp.participant.id,
      senderName: sp.participant.name,
      senderRole: sp.participant.role,
      text,
      priority,
      tags,
      targetParticipantIds,
      acks: [],
      ...(context ? { context } : {}),
      ...(location ? { location } : {}),
      createdAt: now,
    };
    stored.messages.push(msg);

    const targetNames = targetParticipantIds
      .map((pid) => stored.participants.get(pid)?.participant.name)
      .filter((n): n is string => Boolean(n));
    const logParts = [`"${text.slice(0, 140)}"`];
    if (tags.length > 0) logParts.push(`Tags: ${tags.map((t) => t.raw).join(', ')}`);
    if (targetNames.length > 0) logParts.push(`Ack required from: ${targetNames.join(', ')}`);
    if (context?.annotationLabel) logParts.push(`Ref Pin: ${context.annotationLabel}`);
    if (context?.droneName) logParts.push(`Ref Drone: ${context.droneName}`);
    this.pushLog(
      stored,
      'participant',
      sp.participant.name,
      priority ? 'Sent priority message' : tags.length > 0 ? 'Sent tagged message' : 'Sent chat message',
      logParts.join(' · '),
      undefined,
      now,
    );
    this.recordActivity(
      stored,
      'message_sent',
      sp.participant,
      tags.length > 0 ? `tagged ${tags.map((t) => t.label).join(', ')}` : `"${text.slice(0, 60)}"`,
      true,
    );
    this.onMessage?.(id, msg);
    return msg;
  }

  acknowledgeMessage(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    messageId: string,
  ): IncidentChatMessage {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents cannot acknowledge messages', 'closed');
    }
    const caller = this.resolveCaller(stored, creds);
    const sp = stored.participants.get(caller.participantId);
    if (!sp || sp.participant.presence === 'left') {
      throw new IncidentError(403, 'Participant is not active in this incident');
    }
    this.assertCanContribute(sp);
    const msg = stored.messages.find((m) => m.id === messageId);
    if (!msg) throw new IncidentError(404, 'Message not found');
    const already = msg.acks.find((a) => a.participantId === sp.participant.id);
    if (!already) {
      const now = Date.now();
      msg.acks.push({
        participantId: sp.participant.id,
        participantName: sp.participant.name,
        ackedAt: now,
      });
      if (!bugRegistry.has('missed_ack_log')) {
        this.pushLog(
          stored,
          'participant',
          sp.participant.name,
          'Acknowledged message',
          `"${msg.text.slice(0, 100)}" from ${msg.senderName} (tagged ${new Date(msg.createdAt).toISOString()})`,
          undefined,
          now,
        );
      }
      this.recordActivity(stored, 'message_acked', sp.participant, `from ${msg.senderName}`, true);
      this.onMessage?.(id, { ...msg, acks: [...msg.acks] });
    }
    return { ...msg, acks: [...msg.acks] };
  }

  getObservationsInternal(incidentId: string): FieldObservation[] | undefined {
    const stored = this.incidents.get(incidentId);
    return stored ? [...stored.observations] : undefined;
  }

  getObservations(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
  ): FieldObservation[] {
    const stored = this.getStored(id);
    this.resolveCaller(stored, creds);
    return [...stored.observations];
  }

  addObservation(
    id: string,
    creds: { ownerToken?: string; participantToken?: string },
    req: CreateObservationRequest,
  ): FieldObservation {
    const stored = this.getStored(id);
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Closed incidents are read-only and cannot accept observations', 'closed');
    }
    const caller = this.resolveCaller(stored, creds);
    const sp = stored.participants.get(caller.participantId);
    if (!sp || sp.participant.presence === 'left') {
      throw new IncidentError(403, 'Participant is not active in this incident');
    }
    this.assertCanContribute(sp);

    const note = typeof req?.note === 'string' ? req.note.trim() : '';
    const sourceLabel = typeof req?.sourceLabel === 'string' && req.sourceLabel.trim() ? req.sourceLabel.trim() : undefined;
    const context = this.normalizeContextRef(stored, req?.context);
    let location = req?.location !== undefined ? validatePoint(req.location) : undefined;
    if (!location && context?.annotationId) {
      const ann = stored.annotations.find((a) => a.id === context.annotationId);
      if (ann?.points[0]) location = ann.points[0];
    }

    let mediaMeta: FieldObservation['media'] | undefined;
    if (req?.media) {
      const { kind, mimeType, fileName, dataBase64 } = req.media;
      if (kind !== 'image' && kind !== 'video') {
        throw new IncidentError(400, 'media.kind must be image or video');
      }
      if (typeof mimeType !== 'string' || !ALLOWED_MEDIA_MIME.test(mimeType.trim())) {
        throw new IncidentError(400, 'Unsupported media MIME type');
      }
      if (typeof dataBase64 !== 'string' || !dataBase64.trim()) {
        throw new IncidentError(400, 'media.dataBase64 is required');
      }
      const cleanBase64 = dataBase64.replace(/^data:[^;]+;base64,/, '').trim();
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length === 0) {
        throw new IncidentError(400, 'Empty media upload');
      }
      if (buffer.length > MAX_OBSERVATION_MEDIA_BYTES) {
        throw new IncidentError(413, 'Media upload exceeds 8 MB limit');
      }
      const mediaId = `med-${randomBytes(5).toString('hex')}`;
      const cleanName = (typeof fileName === 'string' && fileName.trim() ? fileName.trim() : `${kind}-${mediaId}`).slice(0, 120);
      stored.mediaBlobs.set(mediaId, {
        buffer,
        mimeType: mimeType.trim(),
        fileName: cleanName,
      });
      mediaMeta = {
        id: mediaId,
        kind,
        mimeType: mimeType.trim(),
        fileName: cleanName,
        sizeBytes: buffer.length,
        url: `/api/incidents/${id}/observations/media/${mediaId}`,
      };
    }

    if (!note && !mediaMeta) {
      throw new IncidentError(400, 'Please enter a note or attach a photo/video clip');
    }

    const now = Date.now();
    const obs: FieldObservation = {
      id: `obs-${randomBytes(5).toString('hex')}`,
      incidentId: id,
      authorId: sp.participant.id,
      authorName: sp.participant.name,
      authorRole: sp.participant.role,
      note,
      ...(sourceLabel ? { sourceLabel } : {}),
      ...(mediaMeta ? { media: mediaMeta } : {}),
      ...(location ? { location } : {}),
      ...(context ? { context } : {}),
      createdAt: now,
    };

    stored.observations.push(obs);
    const summaryParts: string[] = [];
    if (mediaMeta) summaryParts.push(`${mediaMeta.kind === 'image' ? 'Photo' : 'Video clip'} (${mediaMeta.fileName})`);
    if (note) summaryParts.push(`"${note.slice(0, 120)}"`);
    if (sourceLabel) summaryParts.push(sourceLabel);
    if (context?.annotationLabel) summaryParts.push(`Ref Pin: ${context.annotationLabel}`);
    if (location) summaryParts.push(`@ ${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)}`);
    this.pushLog(
      stored,
      'participant',
      sp.participant.name,
      'Shared field observation',
      summaryParts.join(' · '),
      undefined,
      now,
    );
    this.recordActivity(
      stored,
      'observation_shared',
      sp.participant,
      summaryParts.join(' · '),
      true,
    );

    this.onObservation?.(id, obs);
    return obs;
  }

  getObservationMedia(
    id: string,
    mediaId: string,
    creds: { ownerToken?: string; participantToken?: string; inviteToken?: string },
  ): StoredMediaBlob {
    const stored = this.getStored(id);
    if (stored.incident.status === 'closed') {
      if ((creds.participantToken || creds.inviteToken) && !tokensEqual(creds.ownerToken, stored.ownerToken)) {
        throw new IncidentError(403, 'Responders and observers cannot access closed incident media');
      }
    } else {
      this.resolveCaller(stored, creds);
    }
    const blob = stored.mediaBlobs.get(mediaId);
    if (!blob) throw new IncidentError(404, 'Observation media not found');
    return blob;
  }

  end(id: string, ownerToken: string | undefined): Incident {
    const stored = this.getStored(id);
    if (!tokensEqual(ownerToken, stored.ownerToken)) {
      throw new IncidentError(403, 'Only the incident owner can end this incident');
    }
    if (stored.incident.status !== 'active') {
      throw new IncidentError(409, 'Incident is already closed', 'closed');
    }

    const now = Date.now();
    const closedIncident: Incident = {
      ...stored.incident,
      status: 'closed',
      endedAt: now,
      updatedAt: now,
    };
    stored.incident = closedIncident;
    if (this.activeId === id) {
      this.activeId = null;
    }

    const nonOwnerIds: string[] = [];
    for (const sp of stored.participants.values()) {
      if (sp.participant.id === OWNER_PARTICIPANT_ID) continue;
      nonOwnerIds.push(sp.participant.id);
      sp.participantToken = '';
      sp.socketIds.clear();
      sp.participant.connected = false;
      if (sp.participant.presence === 'online') {
        sp.participant.presence = 'disconnected';
        sp.participant.disconnectedAt = now;
      }
    }

    const allInviteIds = Array.from(stored.invites.keys());
    stored.invites.clear();
    stored.issuerInviteIndex.clear();

    const ownerPart = stored.participants.get(OWNER_PARTICIPANT_ID)?.participant;
    if (ownerPart) {
      this.recordActivity(stored, 'ended', ownerPart);
    }

    this.onRevoke?.({
      incidentId: id,
      target: 'all',
      reason: 'This incident has been ended by the owner. Live access has stopped.',
      participantIds: nonOwnerIds,
      inviteIds: allInviteIds,
      closed: true,
    });
    this.onChange?.(closedIncident);
    this.onParticipantsChange?.(id, this.listParticipantsFromStored(stored));
    return closedIncident;
  }
}
