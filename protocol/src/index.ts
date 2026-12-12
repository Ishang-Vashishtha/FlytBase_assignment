export const ORG_ID = 'flytbase';

export type FlightStatus = 'standby' | 'taking_off' | 'in_flight' | 'landing';

export type DroneAttribute =
  | 'heartbeat'
  | 'global_position'
  | 'attitude'
  | 'battery'
  | 'flight_status'
  | 'alerts'
  | 'video';

export type DockAttribute = 'heartbeat' | 'dock';

export type TelemetryAttribute = DroneAttribute | DockAttribute | (string & {});

export const DRONE_ATTRIBUTES: DroneAttribute[] = [
  'heartbeat',
  'global_position',
  'attitude',
  'battery',
  'flight_status',
  'alerts',
  'video',
];

export const DOCK_ATTRIBUTES: DockAttribute[] = ['heartbeat', 'dock'];

export function topic(orgId: string, deviceId: string, attribute: TelemetryAttribute): string {
  return `${orgId}/${deviceId}/telemetry/${attribute}`;
}

export interface ParsedTopic {
  orgId: string;
  deviceId: string;
  attribute: TelemetryAttribute;
}

export function parseTopic(t: string): ParsedTopic | null {
  const parts = t.split('/');
  if (parts.length !== 4 || parts[2] !== 'telemetry') return null;
  return { orgId: parts[0], deviceId: parts[1], attribute: parts[3] as TelemetryAttribute };
}

export interface HeartbeatPayload {
  connected: boolean;
  system_time: number;
  device_heartbeat_timestamp: number;
  link_quality?: number;
}

export interface GlobalPositionPayload {
  position: {
    latitude: number;
    longitude: number;
    height: number;
    elevation: number;
    gps_satellites: number;
  };
  speed: { horizontal: number; vertical: number };
  home_position: { latitude: number; longitude: number; distance: number };
  timestamp: number;
}

export interface AttitudePayload {
  roll: number;
  pitch: number;
  yaw: number;
}

export interface BatteryPayload {
  percent: number;
  voltage: number;
  temperature: number;
  remaining_flight_time: number;
}

export type FlightReturnReason = 'manual' | 'low_battery' | 'critical_battery';

export interface FlightRthPrompt {
  requestedAt: number;
  expiresAt: number;
  batteryPct: number;
  requiredPct: number;
}

export interface FlightStatusPayload {
  flight_status: FlightStatus;
  mode: 'auto' | 'manual';
  in_air: boolean;
  armed: boolean;
  return_reason?: FlightReturnReason;
  rth_prompt?: FlightRthPrompt;
}

export interface AlertPayload {
  level: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  timestamp: number;
}

export interface VideoPayload {
  enabled: boolean;
  url: string | null;
}

export type DockStatus = 'closed' | 'opening' | 'open' | 'closing';

export interface DockPayload {
  status: DockStatus;
  dock_location: { latitude: number; longitude: number; altitude: number };
  weather: {
    temperature: number;
    humidity: number;
    rainfall: number;
    wind: { speed: number; direction: number };
  };
}

export type CommandType = 'takeoff' | 'land' | 'rth_confirm' | 'rth_continue';

export interface Command {
  deviceId: string;
  type: CommandType;
}

export interface CommandAck {
  ok: boolean;
  error?: string;
}

export interface SimControl {
  action: 'start' | 'stop' | 'reset';
  speed?: number;
}

export interface VideoControl {
  action: 'start' | 'stop';
  deviceId?: string;
}

export interface DeviceInfo {
  id: string;
  type: 'drone' | 'dock';
  name: string;
  dockId?: string;
  droneId?: string;
  telemetryAttributes?: string[];
}

export interface InjectTelemetryRequest {
  deviceId: string;
  attribute: string;
  payload: unknown;
}

export type FreshnessState = 'live' | 'delayed' | 'stale' | 'disconnected' | 'unavailable';

export const FRESHNESS_LIVE_MS = 3_000;
export const FRESHNESS_DELAYED_MS = 10_000;
export const FRESHNESS_STALE_MS = 30_000;

export function computeFreshness(
  updatedAt: number | undefined,
  now: number = Date.now(),
  connected = true,
): FreshnessState {
  if (!connected) return 'disconnected';
  if (updatedAt === undefined || !Number.isFinite(updatedAt)) return 'unavailable';
  const age = Math.max(0, now - updatedAt);
  if (age <= FRESHNESS_LIVE_MS) return 'live';
  if (age <= FRESHNESS_DELAYED_MS) return 'delayed';
  if (age <= FRESHNESS_STALE_MS) return 'stale';
  return 'disconnected';
}

export interface DroneSnapshot {
  id: string;
  status: FlightStatus;
  latitude: number;
  longitude: number;
  height: number;
  heading: number;
  battery: number;
}

export interface SimSnapshot {
  running: boolean;
  speed: number;
  tick: number;
  drones: Record<string, DroneSnapshot>;
}

export const DEVICES_TOPIC = 'devices';

export interface AddDroneRequest {
  name?: string;
  latitude?: number;
  longitude?: number;
}

export interface PublishMessage {
  topic: string;
  payload: unknown;
}

export const CLIENT_EVENTS = {
  SUBSCRIBE: 'Subscribe',
  UNSUBSCRIBE: 'Unsubscribe',
  COMMAND: 'command',
} as const;

export const SIM_EVENTS = {
  PUBLISH: 'publish',
} as const;

export type FaultKind =
  | 'socket-kick'
  | 'socket-refuse'
  | 'socket-delay'
  | 'socket-drop'
  | 'sim-offline'
  | 'video-freeze'
  | 'video-stutter'
  | 'video-degrade'
  | 'video-flicker';

export const FAULT_KINDS: FaultKind[] = [
  'socket-kick',
  'socket-refuse',
  'socket-delay',
  'socket-drop',
  'sim-offline',
  'video-freeze',
  'video-stutter',
  'video-degrade',
  'video-flicker',
];

export interface FaultRequest {
  kind: FaultKind;
  /** Video faults only: one drone, or every drone when omitted. */
  deviceId?: string;
  /** How long the fault stays active. Omitted = until cleared (kick is instantaneous). */
  seconds?: number;
  /** socket-delay: milliseconds; socket-drop: percent 0..100; video-flicker: restart period in seconds. */
  value?: number;
}

export interface ActiveFault {
  kind: FaultKind;
  deviceId?: string;
  /** Epoch ms when it clears itself, or null when it stays until cleared. */
  until: number | null;
  value?: number;
}

export const INCIDENT_TOPIC = 'incident:active';
export const INCIDENT_PARTICIPANTS_TOPIC = 'incident:participants';
export const INCIDENT_ACTIVITY_TOPIC = 'incident:activity';
export const INCIDENT_OBSERVATIONS_TOPIC = 'incident:observations';
export const INCIDENT_ANNOTATIONS_TOPIC = 'incident:annotations';
export const INCIDENT_MESSAGES_TOPIC = 'incident:messages';
export const INCIDENT_REVOKED_EVENT = 'incident:revoked';
export const PARTICIPANT_RTC_EVENT = 'participant:rtc';

export interface ParticipantLiveStreamInfo {
  active: boolean;
  kind: 'camera' | 'screen';
  startedAt: number;
}

export interface UpdateLiveStreamRequest {
  active: boolean;
  kind?: 'camera' | 'screen';
}

export interface ParticipantRtcSignal {
  incidentId: string;
  fromParticipantId?: string;
  toParticipantId: string;
  kind: 'watch' | 'offer' | 'answer' | 'ice' | 'stop';
  sdp?: { type: string; sdp?: string };
  candidate?: Record<string, unknown>;
}

export type IncidentStatus = 'active' | 'closed';
export type IncidentAccessRole = 'owner' | 'responder' | 'observer';
export type InviteRoleTarget = 'responder' | 'observer';
export type RotateInviteTarget = 'all' | InviteRoleTarget;

export type ResponderType =
  | 'fire'
  | 'police'
  | 'medical'
  | 'hazmat'
  | 'security'
  | 'search'
  | 'command'
  | 'other';

export const RESPONDER_TYPE_LABELS: Record<ResponderType, string> = {
  fire: 'Fire Crew',
  police: 'Police / Perimeter',
  medical: 'Paramedic / Medical',
  hazmat: 'Hazmat / Utility',
  security: 'Site Security / Plant Staff',
  search: 'Search & Rescue',
  command: 'Command / Ops',
  other: 'Other',
};

export type IncidentCategory = 'fire' | 'search' | 'security' | 'structural' | 'flood' | 'other';

export type IncidentSeverity = 'low' | 'medium' | 'high' | 'critical';

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface IncidentLocation {
  kind: 'point' | 'polygon';
  /** 1 point for 'point', >= 3 points for 'polygon'. */
  points: GeoPoint[];
  label?: string;
}

export interface IncidentLocationChange {
  location: IncidentLocation;
  changedAt: number;
  changedBy: string;
  summary?: string;
}

export interface Incident {
  id: string;
  title: string;
  status: IncidentStatus;
  location: IncidentLocation;
  locationHistory?: IncidentLocationChange[];
  droneIds: string[];
  ownerName: string;
  category?: IncidentCategory;
  severity?: IncidentSeverity;
  description?: string;
  inviteLocked?: boolean;
  startedAt: number;
  endedAt: number | null;
  updatedAt: number;
}

export interface InviteIssuer {
  participantId: string;
  name: string;
  role: IncidentAccessRole;
}

export type ParticipantPresence = 'online' | 'disconnected' | 'left';
export type ParticipantLocationSource = 'gps' | 'sim';

export const PARTICIPANT_OFFLINE_AFTER_MS = 60_000;

export interface ParticipantLocation {
  latitude: number;
  longitude: number;
  accuracyM?: number;
  headingDeg?: number;
  speedMps?: number;
  source: ParticipantLocationSource;
  updatedAt: number;
  lastMovedAt: number;
}

export interface UpdateParticipantLocationRequest {
  latitude: number;
  longitude: number;
  accuracyM?: number;
  headingDeg?: number;
  speedMps?: number;
  source?: ParticipantLocationSource;
}

export type IncidentActivityKind =
  | 'joined'
  | 'rejoined'
  | 'left'
  | 'connected'
  | 'disconnected'
  | 'kicked'
  | 'location_changed'
  | 'observation_shared'
  | 'stream_started'
  | 'stream_stopped'
  | 'message_sent'
  | 'message_acked'
  | 'annotation_changed'
  | 'participant_readonly_changed'
  | 'stationary_warning'
  | 'ended';

export interface IncidentActivityEvent {
  id: string;
  kind: IncidentActivityKind;
  participantId: string;
  participantName: string;
  role: IncidentAccessRole;
  actorName?: string;
  timestamp: number;
}

export interface IncidentParticipant {
  id: string;
  name: string;
  label: string;
  hasCustomName: boolean;
  role: IncidentAccessRole;
  responderType?: ResponderType;
  invitedBy: InviteIssuer | null;
  inviteTokenId: string | null;
  joinedAt: number;
  connected: boolean;
  presence: ParticipantPresence;
  disconnectedAt?: number;
  leftAt?: number;
  location?: ParticipantLocation;
  locationStoppedAt?: number;
  liveStream?: ParticipantLiveStreamInfo;
  readOnly?: boolean;
}

export interface SetParticipantReadOnlyRequest {
  readOnly: boolean;
}

export interface LeaveIncidentRequest {
  cascade?: boolean;
}

export interface KickParticipantRequest {
  cascade?: boolean;
}

export type IncidentLogCategory = 'incident' | 'participant' | 'drone' | 'simulator';

export interface IncidentLogDroneMetrics {
  deviceId: string;
  deviceName: string;
  flightStatus?: FlightStatus;
  headingDeg?: number;
  batteryPct?: number;
  distanceM?: number;
  altitudeM?: number;
  latitude?: number;
  longitude?: number;
}

export interface IncidentLogEntry {
  id: string;
  timestamp: number;
  category: IncidentLogCategory;
  source: string;
  event: string;
  details?: string;
  drone?: IncidentLogDroneMetrics;
}

export interface IncidentContextRef {
  annotationId?: string;
  annotationLabel?: string;
  droneId?: string;
  droneName?: string;
  droneSnapshot?: {
    latitude?: number;
    longitude?: number;
    altitudeM?: number;
    batteryPct?: number;
    capturedAt: number;
  };
  replyToMessageId?: string;
  replyToObservationId?: string;
  replyPreview?: string;
}

export type AnnotationShapeKind = 'point' | 'line' | 'polygon';
export type AnnotationCategory =
  | 'hazard'
  | 'person'
  | 'staging'
  | 'structure'
  | 'drone_request'
  | 'perimeter'
  | 'search_sector'
  | 'general';

export interface IncidentAnnotation {
  id: string;
  incidentId: string;
  authorId: string;
  authorName: string;
  authorRole: IncidentAccessRole;
  kind: AnnotationShapeKind;
  category: AnnotationCategory;
  label: string;
  note?: string;
  points: GeoPoint[];
  status: 'active' | 'resolved';
  createdAt: number;
  updatedAt: number;
  updatedBy?: string;
}

export interface CreateAnnotationRequest {
  kind: AnnotationShapeKind;
  category?: AnnotationCategory;
  label: string;
  note?: string;
  points: GeoPoint[];
}

export interface UpdateAnnotationRequest {
  category?: AnnotationCategory;
  label?: string;
  note?: string;
  points?: GeoPoint[];
  status?: 'active' | 'resolved';
}

export type ChatTagKind = 'all' | 'responders' | 'observers' | 'droneteam' | 'group' | 'participant';

export interface ChatTagTarget {
  raw: string;
  kind: ChatTagKind;
  responderType?: ResponderType;
  participantId?: string;
  label: string;
}

export interface MessageAck {
  participantId: string;
  participantName: string;
  ackedAt: number;
}

export interface IncidentChatMessage {
  id: string;
  incidentId: string;
  senderId: string;
  senderName: string;
  senderRole: IncidentAccessRole;
  text: string;
  priority: boolean;
  tags: ChatTagTarget[];
  targetParticipantIds: string[];
  acks: MessageAck[];
  context?: IncidentContextRef;
  location?: GeoPoint;
  createdAt: number;
}

export interface CreateChatMessageRequest {
  text: string;
  priority?: boolean;
  mentionParticipantIds?: string[];
  context?: IncidentContextRef;
  location?: GeoPoint;
}

export interface IncidentLogReport {
  incident: Incident;
  participants: IncidentParticipant[];
  entries: IncidentLogEntry[];
  observations?: FieldObservation[];
  annotations?: IncidentAnnotation[];
  messages?: IncidentChatMessage[];
}

export interface IncidentBriefReport {
  incident: Incident;
  serverTime: number;
  activeParticipantsCount: number;
  entries: IncidentLogEntry[];
  observations: FieldObservation[];
  annotations: IncidentAnnotation[];
  messages: IncidentChatMessage[];
}

export interface FieldObservationMedia {
  id: string;
  kind: 'image' | 'video';
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  url: string;
}

export interface FieldObservation {
  id: string;
  incidentId: string;
  authorId: string;
  authorName: string;
  authorRole: IncidentAccessRole;
  note: string;
  sourceLabel?: string;
  media?: FieldObservationMedia;
  location?: GeoPoint;
  context?: IncidentContextRef;
  createdAt: number;
}

export interface CreateObservationRequest {
  note?: string;
  sourceLabel?: string;
  location?: GeoPoint;
  context?: IncidentContextRef;
  media?: {
    kind: 'image' | 'video';
    mimeType: string;
    fileName: string;
    dataBase64: string;
  };
}

export interface IncidentHistoryItem {
  incident: Incident;
  participantCount: number;
  entryCount: number;
}

export type TrackPoint = [lon: number, lat: number, asl: number];

export interface DeviceTracksResponse {
  track: Record<string, TrackPoint[]>;
  returnTrack: Record<string, TrackPoint[]>;
}

export interface IncidentInvites {
  responderToken: string | null;
  observerToken: string | null;
  inviteLocked: boolean;
}

export interface IncidentRevokedPayload {
  incidentId: string;
  reason: string;
  target: RotateInviteTarget;
  kicked?: boolean;
  closed?: boolean;
}

export interface CreateIncidentRequest {
  title: string;
  location: IncidentLocation;
  droneIds: string[];
  ownerName?: string;
}

export interface JoinIncidentRequest {
  token: string;
  name?: string;
  responderType?: ResponderType;
  clientId?: string;
}

export interface JoinIncidentResponse {
  incident: Incident;
  role: IncidentAccessRole;
  participant: IncidentParticipant;
  participantToken: string;
  invites?: IncidentInvites;
  serverTime?: number;
}

export interface UpdateIncidentRequest {
  title?: string;
  location?: IncidentLocation;
  droneIds?: string[];
  ownerName?: string;
  category?: IncidentCategory | null;
  severity?: IncidentSeverity | null;
  description?: string | null;
  inviteLocked?: boolean;
}

export interface CreateIncidentResponse {
  incident: Incident;
  ownerToken: string;
  invites: IncidentInvites;
}

export interface IncidentAccessResponse {
  incident: Incident;
  role: IncidentAccessRole;
  invitedBy?: InviteIssuer | null;
  participant?: IncidentParticipant;
  invites?: IncidentInvites;
  serverTime?: number;
}
