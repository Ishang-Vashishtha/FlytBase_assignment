import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  DEVICES_TOPIC,
  INCIDENT_ACTIVITY_TOPIC,
  INCIDENT_ANNOTATIONS_TOPIC,
  INCIDENT_MESSAGES_TOPIC,
  INCIDENT_OBSERVATIONS_TOPIC,
  INCIDENT_PARTICIPANTS_TOPIC,
  INCIDENT_REVOKED_EVENT,
  INCIDENT_TOPIC,
  PARTICIPANT_RTC_EVENT,
  RESPONDER_TYPE_LABELS,
} from '@cockpit/protocol';
import type {
  AnnotationShapeKind,
  CreateAnnotationRequest,
  CreateChatMessageRequest,
  CreateObservationRequest,
  DeviceInfo,
  FieldObservation,
  GeoPoint,
  Incident,
  IncidentAccessRole,
  IncidentActivityEvent,
  IncidentAnnotation,
  IncidentBriefReport,
  IncidentCategory,
  IncidentChatMessage,
  IncidentInvites,
  IncidentLogReport,
  IncidentParticipant,
  IncidentRevokedPayload,
  IncidentSeverity,
  InviteIssuer,
  InviteRoleTarget,
  ParticipantRtcSignal,
  ResponderType,
  RotateInviteTarget,
  UpdateAnnotationRequest,
} from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import {
  acknowledgeMessage,
  createAnnotation,
  createInvite,
  createMessage,
  createObservation,
  deleteAnnotation,
  deleteInvite,
  endIncident,
  fetchActivity,
  fetchAnnotations,
  fetchDeviceTracks,
  fetchIncident,
  fetchIncidentBrief,
  fetchIncidentLog,
  fetchMessages,
  fetchObservations,
  fetchParticipants,
  joinIncident,
  kickParticipant,
  leaveIncident,
  reportClientEvent,
  rotateInvites,
  setParticipantReadOnly,
  stopParticipantLocation,
  updateAnnotation,
  updateIncident,
  updateLiveStream,
  updateParticipantLocation,
} from '../api/incidents';
import { config } from '../config';
import { useDeviceSubscriptions } from '../hooks/useDeviceSubscriptions';
import { socketClient } from '../socket/socket-client';
import { useIncidentStore } from '../store/incident.store';
import { useTelemetryStore } from '../store/telemetry.store';
import { AlertToasts } from '../components/AlertToasts';
import { DeviceList } from '../components/DeviceList';
import { InviteLinksSection } from '../components/InviteLinksSection';
import { IncidentLogModal } from '../components/IncidentLogModal';
import {
  IncidentSettingsFields,
  formatLocationSummary,
  incidentLocationCenter,
  pointsToLocation,
} from '../components/IncidentSettingsFields';
import { LowBatteryRthPrompt } from '../components/LowBatteryRthPrompt';
import { LiveParticipantStreamModal } from '../components/LiveParticipantStreamModal';
import { AnnotationDetailModal } from '../components/AnnotationDetailModal';
import { SituationBriefModal } from '../components/SituationBriefModal';
import type { ChatDraftSeed } from '../components/ChatPanelView';
import { ParticipantsTree, type ParticipantsPopoverTab } from '../components/ParticipantsTree';
import { SocketBadge } from '../components/SocketBadge';
import { TelemetryPanel } from '../components/TelemetryPanel';
import { VideoTile } from '../components/VideoTile';
import { TESTIDS } from '../testids';
import { hasInjectedBug, initBugFlagsSync } from '../utils/bugFlags';
import { formatClockTime, formatElapsed, syncedNow } from '../utils/time';

const CesiumMap = lazy(() =>
  import('../components/CesiumMap').then((m) => ({ default: m.CesiumMap })),
);

const RESPONDER_TYPE_STORAGE_KEY = 'flytbase_responder_type';
const PARTICIPANT_NAME_STORAGE_KEY = 'flytbase_participant_name';
const CLIENT_ID_STORAGE_KEY = 'flytbase_client_id';

function getOrCreateClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing) return existing;
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `cli-${Math.random().toString(36).slice(2)}-${Date.now()}`;
    localStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return 'cli-ephemeral';
  }
}

function readStoredName(): string {
  try {
    return localStorage.getItem(PARTICIPANT_NAME_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredName(name: string): void {
  try {
    const clean = name.trim();
    if (!clean) localStorage.removeItem(PARTICIPANT_NAME_STORAGE_KEY);
    else localStorage.setItem(PARTICIPANT_NAME_STORAGE_KEY, clean);
  } catch {
    // ignore storage errors
  }
}

export function extractInviteToken(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    const t = url.searchParams.get('token');
    if (t) return t.trim();
  } catch {
    // Not a full URL; check query-fragment or treat as raw token
  }
  const match = /[?&]token=([^&#\s]+)/i.exec(trimmed);
  if (match?.[1]) return decodeURIComponent(match[1]).trim();
  return trimmed;
}

function readStoredResponderType(): '' | ResponderType {
  try {
    const val = localStorage.getItem(RESPONDER_TYPE_STORAGE_KEY);
    if (val && val in RESPONDER_TYPE_LABELS) return val as ResponderType;
  } catch {
    // ignore storage errors
  }
  return '';
}

function writeStoredResponderType(value: ResponderType): void {
  try {
    localStorage.setItem(RESPONDER_TYPE_STORAGE_KEY, value);
  } catch {
    // ignore storage errors
  }
}

function participantStorageKey(incidentId: string): string {
  return `flytbase_incident_participant_${incidentId}`;
}

function readParticipantToken(incidentId: string): string | null {
  try {
    return sessionStorage.getItem(participantStorageKey(incidentId));
  } catch {
    return null;
  }
}

function writeParticipantToken(incidentId: string, token: string | null): void {
  try {
    const key = participantStorageKey(incidentId);
    if (!token) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, token);
  } catch {
    // ignore storage errors
  }
}

interface PendingJoin {
  incident: Incident;
  role: IncidentAccessRole;
  invitedBy: InviteIssuer | null;
}

export function IncidentRoomPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const inviteToken = searchParams.get('token');

  const [incident, setIncident] = useState<Incident | null>(null);
  const [role, setRole] = useState<IncidentAccessRole | null>(null);
  const [participant, setParticipant] = useState<IncidentParticipant | null>(null);
  const [participantToken, setParticipantToken] = useState<string | null>(() =>
    id ? readParticipantToken(id) : null,
  );
  const [invites, setInvites] = useState<IncidentInvites | null>(null);
  const [participants, setParticipants] = useState<IncidentParticipant[]>([]);
  const [activity, setActivity] = useState<IncidentActivityEvent[]>([]);
  const [observations, setObservations] = useState<FieldObservation[]>([]);
  const [annotations, setAnnotations] = useState<IncidentAnnotation[]>([]);
  const [messages, setMessages] = useState<IncidentChatMessage[]>([]);
  const [annDrawMode, setAnnDrawMode] = useState<AnnotationShapeKind | null>(null);
  const [annDraftPoints, setAnnDraftPoints] = useState<GeoPoint[]>([]);
  const [preselectedFeedAnnotationId, setPreselectedFeedAnnotationId] = useState<string | null>(null);
  const [chatDraftSeed, setChatDraftSeed] = useState<ChatDraftSeed | null>(null);
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);
  const viewerPidRef = useRef<string | undefined>(undefined);
  viewerPidRef.current = role === 'owner' ? 'owner' : participant?.id;
  const [pendingJoin, setPendingJoin] = useState<PendingJoin | null>(null);
  const [joinName, setJoinName] = useState(() => readStoredName());
  const [responderType, setResponderType] = useState<'' | ResponderType>(() => readStoredResponderType());
  const [joining, setJoining] = useState(false);
  const joinInFlightRef = useRef(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [accessKicked, setAccessKicked] = useState(false);
  const [accessClosed, setAccessClosed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [recoveryInput, setRecoveryInput] = useState('');
  const [invitesOpen, setInvitesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [fleetDrones, setFleetDrones] = useState<DeviceInfo[]>([]);
  const [settingsTitle, setSettingsTitle] = useState('');
  const [settingsOwnerName, setSettingsOwnerName] = useState('');
  const [settingsCategory, setSettingsCategory] = useState<'' | IncidentCategory>('');
  const [settingsSeverity, setSettingsSeverity] = useState<'' | IncidentSeverity>('');
  const [settingsDescription, setSettingsDescription] = useState('');
  const [settingsDrones, setSettingsDrones] = useState<string[]>([]);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsSavedNotice, setSettingsSavedNotice] = useState<string | null>(null);
  const [participantsOpen, setParticipantsOpen] = useState(false);
  const [popoverTab, setPopoverTab] = useState<ParticipantsPopoverTab>('roster');
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteNotice, setInviteNotice] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [kickingId, setKickingId] = useState<string | null>(null);
  const [kickPromptTarget, setKickPromptTarget] = useState<{
    participant: IncidentParticipant;
    subtreeCount: number;
  } | null>(null);
  const [leavePromptOpen, setLeavePromptOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [endPromptOpen, setEndPromptOpen] = useState(false);
  const [ending, setEnding] = useState(false);
  const [logReport, setLogReport] = useState<IncidentLogReport | null>(null);
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [briefReport, setBriefReport] = useState<IncidentBriefReport | null>(null);
  const [briefModalOpen, setBriefModalOpen] = useState(false);
  const [briefAutoOpen, setBriefAutoOpen] = useState(false);
  const [briefLoading, setBriefLoading] = useState(false);
  const briefAutoShownRef = useRef<string | null>(null);
  const [gpsSharing, setGpsSharing] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const lastGpsPostRef = useRef(0);
  const gpsAutoInitKeyRef = useRef<string | null>(null);
  const lastLocationJsonRef = useRef<string | null>(null);
  const [showPreviousZone, setShowPreviousZone] = useState(true);
  const [observerShowTelemetry, setObserverShowTelemetry] = useState(false);
  const [incidentInfoOpen, setIncidentInfoOpen] = useState(false);
  const [now, setNow] = useState(() => syncedNow());
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [liveStreamKind, setLiveStreamKind] = useState<'camera' | 'screen'>('camera');
  const [liveStreamBusy, setLiveStreamBusy] = useState(false);
  const [liveStreamError, setLiveStreamError] = useState<string | null>(null);
  const [watchingParticipantId, setWatchingParticipantId] = useState<string | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const participantsRef = useRef<IncidentParticipant[]>([]);
  participantsRef.current = participants;
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const offlineQueueRef = useRef<Array<{ label: string; run: () => Promise<void> }>>([]);
  const flushingQueueRef = useRef(false);

  const devices = useTelemetryStore((s) => s.devices);
  const selectedDeviceId = useTelemetryStore((s) => s.selectedDeviceId);
  const select = useTelemetryStore((s) => s.select);
  const panToCoord = useTelemetryStore((s) => s.panToCoord);
  const setDevices = useTelemetryStore((s) => s.setDevices);
  const telemetryData = useTelemetryStore((s) => s.data);
  const ownerIncidentId = useIncidentStore((s) => s.ownerIncidentId);
  const ownerToken = useIncidentStore((s) => s.ownerToken);
  const ownerTokensByIncident = useIncidentStore((s) => s.ownerTokensByIncident);
  const setActiveIncident = useIncidentStore((s) => s.setActiveIncident);
  const setLastClosedIncidentId = useIncidentStore((s) => s.setLastClosedIncidentId);
  const drawingMode = useIncidentStore((s) => s.drawingMode);
  const draftPoints = useIncidentStore((s) => s.draftPoints);
  const startDrawing = useIncidentStore((s) => s.startDrawing);
  const undoDraftPoint = useIncidentStore((s) => s.undoDraftPoint);
  const clearDraftPoints = useIncidentStore((s) => s.clearDraftPoints);
  const stopDrawing = useIncidentStore((s) => s.stopDrawing);

  // If a ?token= invite URL is opened in the same browser, do not hijack it with ownerToken from localStorage.
  const effectiveOwnerToken = !inviteToken
    ? ((id ? ownerTokensByIncident[id] : undefined) ?? (ownerIncidentId === id ? ownerToken : null))
    : null;

  useEffect(() => {
    setNow(syncedNow());
    const timer = setInterval(() => setNow(syncedNow()), 1000);
    initBugFlagsSync();
    return () => {
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const flushOfflineQueue = async () => {
      if (flushingQueueRef.current || offlineQueueRef.current.length === 0) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      flushingQueueRef.current = true;
      let syncedCount = 0;
      try {
        while (offlineQueueRef.current.length > 0) {
          const item = offlineQueueRef.current[0];
          try {
            await item.run();
            offlineQueueRef.current.shift();
            syncedCount += 1;
          } catch {
            break;
          }
        }
        if (syncedCount > 0) {
          useTelemetryStore.getState().pushAlert('Sync', {
            level: 'info',
            code: 'offline-sync-complete',
            message: `Synced ${syncedCount} queued action${syncedCount === 1 ? '' : 's'} after reconnect.`,
            timestamp: syncedNow(),
          });
        }
      } finally {
        flushingQueueRef.current = false;
      }
    };

    const unsubStatus = socketClient.onStatus((status) => {
      if (status === 'connected') void flushOfflineQueue();
    });
    const onOnline = () => void flushOfflineQueue();
    if (typeof window !== 'undefined') window.addEventListener('online', onOnline);
    return () => {
      unsubStatus();
      if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
    };
  }, []);

  useEffect(() => {
    if (!id || !incident || !role || incident.status !== 'active') return;
    const key = `${id}:${role}`;
    if (gpsAutoInitKeyRef.current === key) return;
    gpsAutoInitKeyRef.current = key;
    if (role === 'owner' || role === 'responder') {
      setGpsSharing(true);
    } else {
      setGpsSharing(false);
    }
  }, [id, incident?.id, incident?.status, role]);

  useEffect(() => {
    const isClosedNow = incident?.status === 'closed';
    if (!gpsSharing || !id || !incident || isClosedNow) return;
    const creds = effectiveOwnerToken
      ? { ownerToken: effectiveOwnerToken }
      : participantToken
        ? { participantToken }
        : null;
    if (!creds) return;

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsError('Browser geolocation unavailable. Use Auto-Move Simulation in Control Panel.');
      setGpsSharing(false);
      return;
    }

    setGpsError(null);
    lastGpsPostRef.current = 0;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const nowMs = Date.now();
        if (lastGpsPostRef.current > 0 && nowMs - lastGpsPostRef.current < 1500) return;
        lastGpsPostRef.current = nowMs;
        const { latitude, longitude, accuracy, heading, speed } = pos.coords;
        void updateParticipantLocation(id, creds, {
          latitude,
          longitude,
          ...(typeof accuracy === 'number' && Number.isFinite(accuracy) ? { accuracyM: accuracy } : {}),
          ...(typeof heading === 'number' && Number.isFinite(heading) ? { headingDeg: heading } : {}),
          ...(typeof speed === 'number' && Number.isFinite(speed) ? { speedMps: speed } : {}),
          source: 'gps',
        }).catch(() => undefined);
      },
      (err) => {
        setGpsError(
          err.message || 'Location permission denied/unavailable. Try HTTPS/localhost or Auto-Move Simulation.',
        );
        setGpsSharing(false);
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 },
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [gpsSharing, id, incident?.id, incident?.status, effectiveOwnerToken, participantToken]);

  const handleToggleGps = () => {
    if (gpsSharing) {
      setGpsSharing(false);
      if (id && incident?.status === 'active') {
        const creds = effectiveOwnerToken
          ? { ownerToken: effectiveOwnerToken }
          : participantToken
            ? { participantToken }
            : null;
        if (creds) {
          void stopParticipantLocation(id, creds).catch(() => undefined);
        }
      }
      return;
    }
    setGpsError(null);
    setGpsSharing(true);
  };

  useEffect(() => {
    if (!incident || !settingsOpen) return;
    setSettingsError(null);
    setSettingsSavedNotice(null);
    setSettingsTitle(incident.title);
    setSettingsOwnerName(incident.ownerName);
    setSettingsCategory(incident.category ?? '');
    setSettingsSeverity(incident.severity ?? '');
    setSettingsDescription(incident.description ?? '');
    setSettingsDrones(incident.droneIds);
    if (role === 'owner' && effectiveOwnerToken) {
      apiFetch<{ devices: DeviceInfo[] }>('/api/devices', {
        headers: { 'x-owner-token': effectiveOwnerToken },
      })
        .then((res) => setFleetDrones(res.devices.filter((d) => d.type === 'drone')))
        .catch(() => undefined);
    }
  }, [incident?.id, settingsOpen, role, effectiveOwnerToken]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setAccessError(null);
    setAccessKicked(false);
    setAccessClosed(false);
    setPendingJoin(null);
    setIncident(null);
    setRole(null);
    setParticipant(null);
    setInvites(null);
    setParticipants([]);
    setObservations([]);
    setAnnotations([]);
    setMessages([]);
    setAnnDrawMode(null);
    setAnnDraftPoints([]);
    setLogReport(null);
    setLogModalOpen(false);
    setLogError(null);
    lastLocationJsonRef.current = null;

    const savedPT = readParticipantToken(id);
    const clientId = getOrCreateClientId();

    const resolveInitial = async () => {
      if (effectiveOwnerToken) {
        return {
          res: await fetchIncident(id, { ownerToken: effectiveOwnerToken }),
          pt: null as string | null,
        };
      }
      if (savedPT) {
        try {
          return {
            res: await fetchIncident(id, { participantToken: savedPT }),
            pt: savedPT,
          };
        } catch {
          writeParticipantToken(id, null);
          if (!cancelled) setParticipantToken(null);
        }
      }
      if (inviteToken) {
        return {
          res: await fetchIncident(id, { token: inviteToken, clientId }),
          pt: null as string | null,
        };
      }
      throw new Error('Valid invite link or owner access is required');
    };

    resolveInitial()
      .then(({ res, pt }) => {
        if (cancelled) return;
        if (!effectiveOwnerToken && !pt && inviteToken) {
          setPendingJoin({
            incident: res.incident,
            role: res.role,
            invitedBy: res.invitedBy ?? null,
          });
          return;
        }
        setIncident(res.incident);
        lastLocationJsonRef.current = JSON.stringify(res.incident.location);
        setRole(res.role);
        setParticipant(res.participant ?? null);
        setParticipantToken(pt);
        setInvites(res.invites ?? null);
        const auth = effectiveOwnerToken ? { ownerToken: effectiveOwnerToken } : pt ? { participantToken: pt } : null;
        if (auth) {
          fetchParticipants(id, auth)
            .then((pRes) => {
              if (!cancelled) setParticipants(pRes.participants);
            })
            .catch(() => undefined);
          fetchActivity(id, auth)
            .then((aRes) => {
              if (!cancelled) setActivity(aRes.activity);
            })
            .catch(() => undefined);
          fetchObservations(id, auth)
            .then((oRes) => {
              if (!cancelled) setObservations(oRes.observations);
            })
            .catch(() => undefined);
          fetchAnnotations(id, auth)
            .then((aRes) => {
              if (!cancelled) setAnnotations(aRes.annotations);
            })
            .catch(() => undefined);
          fetchMessages(id, auth)
            .then((mRes) => {
              if (!cancelled) {
                for (const m of mRes.messages) seenMessageIdsRef.current.add(m.id);
                setMessages(mRes.messages);
              }
            })
            .catch(() => undefined);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          const e = err as Error & { code?: string };
          setAccessError(e.message);
          setAccessKicked(e.code === 'kicked');
          setAccessClosed(e.code === 'closed');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [id, inviteToken, effectiveOwnerToken, retryNonce]);

  // Connect socket once the user has active room credentials (ownerToken or joined participantToken).
  useEffect(() => {
    if (!id || !incident || !role) return;
    const creds = effectiveOwnerToken
      ? { ownerToken: effectiveOwnerToken }
      : participantToken
        ? { participantToken }
        : null;
    if (!creds) return;

    socketClient.connect(config.apiUrl, config.orgId, {
      incidentId: id,
      ...creds,
    });

    if (incident.status !== 'closed') {
      fetchDeviceTracks({ incidentId: id, ...creds })
        .then((res) => useTelemetryStore.getState().hydrateTracks(res))
        .catch(() => undefined);
    }

    const unsubDevices = socketClient.subscribe(DEVICES_TOPIC, (payload) => {
      if (Array.isArray(payload)) setDevices(payload as DeviceInfo[]);
    });
    const unsubIncident = socketClient.subscribe(INCIDENT_TOPIC, (payload) => {
      const updated = payload as Incident;
      if (updated && updated.id === id) {
        const nextLocJson = JSON.stringify(updated.location);
        const prevLocJson = lastLocationJsonRef.current;
        if (prevLocJson !== null && prevLocJson !== nextLocJson && role !== 'owner') {
          const center = incidentLocationCenter(updated.location);
          useTelemetryStore.getState().pushAlert(
            updated.ownerName || 'Incident Owner',
            {
              level: 'info',
              code: 'incident-location-updated',
              message: `updated incident location (${formatLocationSummary(updated.location)})`,
              timestamp: syncedNow(),
            },
            center ? { actionLabel: 'Jump to Incident', actionCoord: center } : undefined,
          );
        }
        lastLocationJsonRef.current = nextLocJson;
        setIncident(updated);
        setInvites((curr) => (curr ? { ...curr, inviteLocked: Boolean(updated.inviteLocked) } : curr));
      }
    });
    const unsubParticipants = socketClient.subscribe(INCIDENT_PARTICIPANTS_TOPIC, (payload) => {
      if (Array.isArray(payload)) setParticipants(payload as IncidentParticipant[]);
    });
    const unsubActivity = socketClient.subscribe(INCIDENT_ACTIVITY_TOPIC, (payload) => {
      if (Array.isArray(payload)) {
        setActivity(payload as IncidentActivityEvent[]);
        return;
      }
      const ev = payload as IncidentActivityEvent;
      if (!ev?.id) return;
      setActivity((prev) => (prev.some((x) => x.id === ev.id) ? prev : [...prev, ev]));
      const msgMap: Record<IncidentActivityEvent['kind'], string> = {
        joined: 'joined the incident',
        rejoined: 'rejoined the incident',
        left: 'left the incident',
        connected: 'reconnected',
        disconnected: 'disconnected',
        kicked: ev.actorName ? `removed by ${ev.actorName}` : 'removed from incident',
        location_changed: ev.actorName ? `updated incident location (${ev.actorName})` : 'updated incident location',
        observation_shared: 'shared a field feed update',
        stream_started: ev.actorName ? `started live ${ev.actorName} stream` : 'started live video stream',
        stream_stopped: 'stopped live video stream',
        message_sent: ev.actorName ? `messaged: ${ev.actorName}` : 'sent a message',
        message_acked: ev.actorName ? `acknowledged (${ev.actorName})` : 'acknowledged message',
        annotation_changed: ev.actorName ?? 'updated map marker',
        participant_readonly_changed: ev.actorName ?? 'updated observer permissions',
        stationary_warning: ev.actorName ?? 'stationary alert — no movement detected',
        ended: 'ended the incident',
      };
      const myPid = viewerPidRef.current;
      if (ev.kind === 'stationary_warning') {
        const targetP = participantsRef.current.find((p) => p.id === ev.participantId);
        useTelemetryStore.getState().pushAlert(
          ev.participantName,
          {
            level: 'warning',
            code: `stationary-${ev.participantId}`,
            message: msgMap.stationary_warning,
            timestamp: ev.timestamp,
          },
          targetP?.location ? { actionLabel: 'Locate', actionCoord: targetP.location } : undefined,
        );
      } else if (
        ev.kind !== 'location_changed' &&
        ev.kind !== 'observation_shared' &&
        ev.kind !== 'message_sent' &&
        ev.kind !== 'message_acked' &&
        !(ev.kind === 'participant_readonly_changed' && ev.participantId !== myPid) &&
        !(ev.kind === 'stream_started' && ev.participantId === myPid) &&
        !(ev.kind === 'annotation_changed' && ev.participantId === myPid)
      ) {
        useTelemetryStore.getState().pushAlert(ev.participantName, {
          level: ev.kind === 'disconnected' || ev.kind === 'kicked' ? 'warning' : 'info',
          code: `participant-${ev.kind}`,
          message: msgMap[ev.kind],
          timestamp: ev.timestamp,
        });
      }
    });
    const unsubObservations = socketClient.subscribe(INCIDENT_OBSERVATIONS_TOPIC, (payload) => {
      if (Array.isArray(payload)) {
        setObservations(payload as FieldObservation[]);
        return;
      }
      const obs = payload as FieldObservation;
      if (!obs?.id) return;
      setObservations((prev) => (prev.some((x) => x.id === obs.id) ? prev : [...prev, obs]));
      const myPid = role === 'owner' ? 'owner' : participant?.id;
      if (obs.authorId !== myPid) {
        const previewText = obs.note
          ? `shared: "${obs.note.slice(0, 60)}"`
          : obs.media?.kind === 'video'
            ? 'shared a field video clip'
            : 'shared a field photo';
        useTelemetryStore.getState().pushAlert(
          obs.authorName,
          {
            level: 'info',
            code: 'observation-shared',
            message: previewText,
            timestamp: obs.createdAt,
          },
          obs.location ? { actionLabel: 'Locate', actionCoord: obs.location } : undefined,
        );
      }
    });
    const unsubAnnotations = socketClient.subscribe(INCIDENT_ANNOTATIONS_TOPIC, (payload) => {
      if (Array.isArray(payload)) {
        setAnnotations(payload as IncidentAnnotation[]);
      }
    });
    const unsubMessages = socketClient.subscribe(INCIDENT_MESSAGES_TOPIC, (payload) => {
      const myPid = viewerPidRef.current;
      const pushTagToast = (msg: IncidentChatMessage) => {
        const currentAuth = effectiveOwnerToken
          ? { ownerToken: effectiveOwnerToken }
          : participantToken
            ? { participantToken }
            : null;
        useTelemetryStore.getState().pushAlert(
          msg.senderName,
          {
            level: msg.priority ? 'error' : 'warning',
            code: 'chat-tag-ack',
            message: `tagged you: "${msg.text.slice(0, 70)}"`,
            timestamp: msg.createdAt,
          },
          {
            actionLabel: 'Acknowledge',
            ...(msg.location ? { actionCoord: msg.location } : {}),
            onAction: () => {
              if (!currentAuth) return;
              void acknowledgeMessage(id, currentAuth, msg.id)
                .then((res) => {
                  setMessages((prev) => prev.map((x) => (x.id === res.message.id ? res.message : x)));
                })
                .catch(() => undefined);
            },
          },
        );
      };

      if (Array.isArray(payload)) {
        const list = payload as IncidentChatMessage[];
        for (const m of list) seenMessageIdsRef.current.add(m.id);
        setMessages(list);
        if (myPid) {
          const pending = list.filter(
            (m) => m.targetParticipantIds.includes(myPid) && !m.acks.some((a) => a.participantId === myPid),
          );
          if (pending.length > 0) pushTagToast(pending[pending.length - 1]);
        }
        return;
      }
      const msg = payload as IncidentChatMessage;
      if (!msg?.id) return;
      const wasNew = !seenMessageIdsRef.current.has(msg.id);
      seenMessageIdsRef.current.add(msg.id);
      setMessages((prev) => {
        const idx = prev.findIndex((x) => x.id === msg.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = msg;
          return copy;
        }
        return [...prev, msg];
      });
      if (wasNew && myPid && msg.targetParticipantIds.includes(myPid)) {
        pushTagToast(msg);
      }
    });
    const unsubRevoked = socketClient.onEvent(INCIDENT_REVOKED_EVENT, (payload) => {
      const p = payload as IncidentRevokedPayload;
      if (p?.incidentId === id) {
        writeParticipantToken(id, null);
        socketClient.disconnect();
        setIncident(null);
        setParticipantToken(null);
        setAccessKicked(Boolean(p.kicked));
        setAccessClosed(Boolean(p.closed));
        setAccessError(p.reason || 'Access was revoked.');
      }
    });
    const unsubErr = socketClient.onError((msg) => {
      if (msg === 'unauthorized_incident') {
        writeParticipantToken(id, null);
        setIncident(null);
        setParticipantToken(null);
        setAccessError('Access revoked or invite link is no longer valid.');
      }
    });
    const unsubRtc = socketClient.onEvent(PARTICIPANT_RTC_EVENT, (payload) => {
      const sig = payload as ParticipantRtcSignal;
      if (!sig || sig.incidentId !== id || !sig.fromParticipantId) return;
      const stream = localStreamRef.current;
      if (!stream) return;

      const peerId = sig.fromParticipantId;
      if (sig.kind === 'watch') {
        peerConnsRef.current.get(peerId)?.close();
        const pc = new RTCPeerConnection({
          iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
        });
        peerConnsRef.current.set(peerId, pc);
        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }
        pc.onicecandidate = (e) => {
          if (!e.candidate) return;
          socketClient.emit(PARTICIPANT_RTC_EVENT, {
            incidentId: id,
            toParticipantId: peerId,
            kind: 'ice',
            candidate: e.candidate.toJSON() as Record<string, unknown>,
          } satisfies ParticipantRtcSignal);
        };
        void pc
          .createOffer()
          .then((offer) => pc.setLocalDescription(offer).then(() => offer))
          .then((offer) => {
            socketClient.emit(PARTICIPANT_RTC_EVENT, {
              incidentId: id,
              toParticipantId: peerId,
              kind: 'offer',
              sdp: { type: offer.type, sdp: offer.sdp },
            } satisfies ParticipantRtcSignal);
          })
          .catch(() => {
            // ignore closed peer race
          });
      } else if (sig.kind === 'answer' && sig.sdp) {
        const pc = peerConnsRef.current.get(peerId);
        if (pc) {
          void pc.setRemoteDescription(new RTCSessionDescription(sig.sdp as RTCSessionDescriptionInit)).catch(() => {});
        }
      } else if (sig.kind === 'ice' && sig.candidate) {
        const pc = peerConnsRef.current.get(peerId);
        if (pc) {
          void pc.addIceCandidate(new RTCIceCandidate(sig.candidate as RTCIceCandidateInit)).catch(() => {});
        }
      } else if (sig.kind === 'stop') {
        peerConnsRef.current.get(peerId)?.close();
        peerConnsRef.current.delete(peerId);
      }
    });

    return () => {
      unsubDevices();
      unsubIncident();
      unsubParticipants();
      unsubActivity();
      unsubObservations();
      unsubAnnotations();
      unsubMessages();
      unsubRevoked();
      unsubErr();
      unsubRtc();
      socketClient.disconnect();
    };
  }, [id, incident?.id, role, effectiveOwnerToken, participantToken, setDevices]);

  const assignedDrones = useMemo(() => {
    if (!incident) return [];
    const allowed = new Set(incident.droneIds);
    return devices.filter((d) => d.type === 'drone' && allowed.has(d.id));
  }, [devices, incident]);

  const assignedDevices = useMemo(() => {
    if (!incident) return [];
    const allowed = new Set(incident.droneIds);
    const dockIds = new Set(assignedDrones.map((d) => d.dockId).filter(Boolean));
    return devices.filter(
      (d) => (d.type === 'drone' && allowed.has(d.id)) || (d.type === 'dock' && (dockIds.has(d.id) || (d.droneId ? allowed.has(d.droneId) : false))),
    );
  }, [devices, incident, assignedDrones]);

  const assignedIds = useMemo(() => assignedDrones.map((d) => d.id), [assignedDrones]);
  const assignedDeviceIds = useMemo(() => assignedDevices.map((d) => d.id), [assignedDevices]);

  const isIncidentClosed = incident?.status === 'closed';
  useDeviceSubscriptions(isIncidentClosed ? [] : assignedDevices, config.orgId);

  useEffect(() => {
    if (!incident || assignedIds.length === 0) return;
    if (!selectedDeviceId || !assignedIds.includes(selectedDeviceId)) {
      select(assignedIds[0]);
    }
  }, [incident, assignedIds, selectedDeviceId, select]);

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const allowDoubleJoin = hasInjectedBug('double_join');
    if (!id || !inviteToken || !pendingJoin || (!allowDoubleJoin && joinInFlightRef.current)) return;
    setJoinError(null);
    if (pendingJoin.role === 'responder' && !responderType) {
      setJoinError('Please select your responder type.');
      return;
    }
    if (!allowDoubleJoin) joinInFlightRef.current = true;
    setJoining(true);
    try {
      const selectedType = pendingJoin.role === 'responder' ? (responderType as ResponderType) : undefined;
      if (selectedType) writeStoredResponderType(selectedType);
      writeStoredName(joinName);
      const res = await joinIncident(id, {
        token: inviteToken,
        name: joinName,
        clientId: getOrCreateClientId(),
        ...(selectedType ? { responderType: selectedType } : {}),
      });
      writeParticipantToken(id, res.participantToken);
      setPendingJoin(null);
      setIncident(res.incident);
      lastLocationJsonRef.current = JSON.stringify(res.incident.location);
      setRole(res.role);
      setParticipant(res.participant);
      setParticipantToken(res.participantToken);
      setInvites(res.invites ?? null);
      fetchParticipants(id, { participantToken: res.participantToken })
        .then((pRes) => setParticipants(pRes.participants))
        .catch(() => undefined);
      fetchActivity(id, { participantToken: res.participantToken })
        .then((aRes) => setActivity(aRes.activity))
        .catch(() => undefined);
      fetchObservations(id, { participantToken: res.participantToken })
        .then((oRes) => setObservations(oRes.observations))
        .catch(() => undefined);
    } catch (err) {
      setJoinError((err as Error).message);
    } finally {
      joinInFlightRef.current = false;
      setJoining(false);
    }
  };

  const handleRecoverySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const extracted = extractInviteToken(recoveryInput);
    if (!extracted) return;
    setRecoveryInput('');
    setSearchParams({ token: extracted });
    setRetryNonce((n) => n + 1);
  };

  const authCreds = effectiveOwnerToken
    ? { ownerToken: effectiveOwnerToken }
    : participantToken
      ? { participantToken }
      : null;

  const handleRotate = async (target: RotateInviteTarget) => {
    if (!id || !authCreds) return;
    setInviteError(null);
    setInviteNotice(null);
    setInviteBusy(true);
    try {
      const res = await rotateInvites(id, authCreds, target);
      setInvites(res.invites);
      setInviteNotice(
        target === 'all'
          ? 'Both links rotated — prior invitees disconnected.'
          : `${target === 'responder' ? 'Responder' : 'Observer'} link rotated & prior invitees disconnected.`,
      );
    } catch (err) {
      setInviteError((err as Error).message);
    } finally {
      setInviteBusy(false);
    }
  };

  const handleDeleteInvite = async (target: InviteRoleTarget) => {
    if (!id || !authCreds) return;
    setInviteError(null);
    setInviteNotice(null);
    setInviteBusy(true);
    try {
      const res = await deleteInvite(id, authCreds, target);
      setInvites(res.invites);
      setInviteNotice(`${target === 'responder' ? 'Responder' : 'Observer'} link deleted & its invitees kicked.`);
    } catch (err) {
      setInviteError((err as Error).message);
    } finally {
      setInviteBusy(false);
    }
  };

  const handleCreateInvite = async (target: InviteRoleTarget) => {
    if (!id || !authCreds) return;
    setInviteError(null);
    setInviteNotice(null);
    setInviteBusy(true);
    try {
      const res = await createInvite(id, authCreds, target);
      setInvites(res.invites);
      setInviteNotice(`${target === 'responder' ? 'Responder' : 'Observer'} link generated.`);
    } catch (err) {
      setInviteError((err as Error).message);
    } finally {
      setInviteBusy(false);
    }
  };

  const handleToggleLock = async () => {
    if (!id || !incident || !effectiveOwnerToken) return;
    setInviteError(null);
    setInviteNotice(null);
    setInviteBusy(true);
    try {
      const nextLocked = !incident.inviteLocked;
      const res = await updateIncident(id, effectiveOwnerToken, { inviteLocked: nextLocked });
      setIncident(res.incident);
      setInvites((curr) => (curr ? { ...curr, inviteLocked: nextLocked } : curr));
      setInviteNotice(nextLocked ? 'New joins locked.' : 'New joins unlocked.');
    } catch (err) {
      setInviteError((err as Error).message);
    } finally {
      setInviteBusy(false);
    }
  };

  const countActiveSubtreeFor = (rootId: string): number => {
    const byId = new Map(participants.map((p) => [p.id, p]));
    let count = 0;
    for (const p of participants) {
      if (p.id === rootId || p.presence === 'left') continue;
      let curr: IncidentParticipant | undefined = p;
      const seen = new Set<string>();
      while (curr?.invitedBy?.participantId && !seen.has(curr.id)) {
        seen.add(curr.id);
        if (curr.invitedBy.participantId === rootId) {
          count += 1;
          break;
        }
        curr = byId.get(curr.invitedBy.participantId);
      }
    }
    return count;
  };

  const executeKick = async (targetId: string, cascade: boolean) => {
    if (!id || !authCreds) return;
    setKickingId(targetId);
    try {
      const res = await kickParticipant(id, authCreds, targetId, cascade);
      setParticipants(res.participants);
    } catch {
      // handled on next state sync
    } finally {
      setKickingId(null);
      setKickPromptTarget(null);
    }
  };

  const handleKickClick = (targetId: string) => {
    const target = participants.find((p) => p.id === targetId);
    if (!target) return;
    if (role === 'owner') {
      setKickPromptTarget({
        participant: target,
        subtreeCount: countActiveSubtreeFor(targetId),
      });
      return;
    }
    void executeKick(targetId, true);
  };

  const hasActiveInvitees = useMemo(() => {
    if (role === 'owner' || !participant?.id) return false;
    return countActiveSubtreeFor(participant.id) > 0;
  }, [role, participant?.id, participants]);

  const cleanupLocalStream = () => {
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        track.onended = null;
        track.stop();
      }
      localStreamRef.current = null;
    }
    for (const pc of peerConnsRef.current.values()) {
      pc.close();
    }
    peerConnsRef.current.clear();
    setLocalStream(null);
  };

  useEffect(() => () => cleanupLocalStream(), []);

  const executeLeave = async (cascade: boolean) => {
    if (!id || !participantToken || leaving) return;
    setLeaving(true);
    cleanupLocalStream();
    try {
      await leaveIncident(id, participantToken, cascade);
    } catch {
      // treat as left if already invalidated
    } finally {
      writeParticipantToken(id, null);
      socketClient.disconnect();
      setLeavePromptOpen(false);
      setIncident(null);
      setParticipantToken(null);
      setLeaving(false);
      setAccessKicked(false);
      setAccessError('You have left this incident.');
    }
  };

  const handleLeaveClick = () => {
    if (role !== 'owner' && hasActiveInvitees) {
      setLeavePromptOpen(true);
    } else {
      void executeLeave(false);
    }
  };

  const handleEndIncidentConfirm = async () => {
    if (!id || !effectiveOwnerToken || ending) return;
    setEnding(true);
    cleanupLocalStream();
    try {
      const res = await endIncident(id, effectiveOwnerToken);
      setIncident(res.incident);
      setInvites(null);
      setInvitesOpen(false);
      setSettingsOpen(false);
      stopDrawing();
      clearDraftPoints();
      setKickPromptTarget(null);
      setActiveIncident(null);
      setLastClosedIncidentId(res.incident.id);
      setEndPromptOpen(false);
    } catch {
      // handled if already closed
    } finally {
      setEnding(false);
    }
  };

  const handleSaveRoomSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || !incident || !effectiveOwnerToken || settingsSaving) return;
    setSettingsError(null);
    setSettingsSavedNotice(null);
    const cleanTitle = settingsTitle.trim();
    if (!cleanTitle) {
      setSettingsError('Incident title cannot be empty.');
      return;
    }
    const draftLocation = pointsToLocation(draftPoints);
    if (draftPoints.length > 0 && !draftLocation) {
      setSettingsError('Finish drawing (1 point or 3+ points), or clear the draft.');
      return;
    }
    setSettingsSaving(true);
    try {
      const res = await updateIncident(id, effectiveOwnerToken, {
        title: cleanTitle,
        ownerName: settingsOwnerName.trim() || incident.ownerName,
        droneIds: settingsDrones,
        location: draftLocation ?? undefined,
        category: settingsCategory || null,
        severity: settingsSeverity || null,
        description: settingsDescription.trim() || null,
      });
      setIncident(res.incident);
      setActiveIncident(res.incident);
      stopDrawing();
      clearDraftPoints();
      setSettingsSavedNotice('Incident settings updated.');
    } catch (err) {
      setSettingsError((err as Error).message);
    } finally {
      setSettingsSaving(false);
    }
  };

  const shouldQueueOffline = (err: unknown): boolean => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    const msg = err instanceof Error ? err.message : '';
    const status = (err as { status?: number })?.status;
    if (status && status >= 400 && status < 500) return false;
    return (
      socketClient.status !== 'connected' ||
      err instanceof TypeError ||
      /failed to fetch|network|timeout|offline|ECONN/i.test(msg)
    );
  };

  const handlePostObservation = async (body: CreateObservationRequest) => {
    if (!id || !authCreds) throw new Error('Missing incident access credentials');
    const run = async () => {
      const res = await createObservation(id, authCreds, body);
      setObservations((prev) => (prev.some((x) => x.id === res.observation.id) ? prev : [...prev, res.observation]));
    };
    try {
      await run();
    } catch (err) {
      if (shouldQueueOffline(err)) {
        offlineQueueRef.current.push({ label: 'Field feed observation', run });
        useTelemetryStore.getState().pushAlert('Offline Queue', {
          level: 'warning',
          code: 'offline-queued',
          message: 'Connection lost — queued observation to send on reconnect.',
          timestamp: syncedNow(),
        });
        return;
      }
      throw err;
    }
  };

  const handleSendMessage = async (body: CreateChatMessageRequest) => {
    if (!id || !authCreds) throw new Error('Missing incident access credentials');
    const run = async () => {
      const res = await createMessage(id, authCreds, body);
      setMessages((prev) => (prev.some((x) => x.id === res.message.id) ? prev : [...prev, res.message]));
    };
    try {
      await run();
    } catch (err) {
      if (shouldQueueOffline(err)) {
        offlineQueueRef.current.push({ label: 'Chat message', run });
        useTelemetryStore.getState().pushAlert('Offline Queue', {
          level: 'warning',
          code: 'offline-queued',
          message: 'Connection lost — queued chat message to send on reconnect.',
          timestamp: syncedNow(),
        });
        return;
      }
      throw err;
    }
  };

  const handleAckMessage = async (msgId: string) => {
    if (!id || !authCreds) return;
    const run = async () => {
      const res = await acknowledgeMessage(id, authCreds, msgId);
      setMessages((prev) => prev.map((x) => (x.id === res.message.id ? res.message : x)));
    };
    try {
      await run();
    } catch (err) {
      if (shouldQueueOffline(err)) {
        offlineQueueRef.current.push({ label: 'Message ack', run });
        useTelemetryStore.getState().pushAlert('Offline Queue', {
          level: 'info',
          code: 'offline-queued-ack',
          message: 'Connection lost — acknowledgment queued for reconnect.',
          timestamp: syncedNow(),
        });
      }
    }
  };

  const askDroneLook = async (ann: IncidentAnnotation) => {
    const pt =
      incidentLocationCenter({ kind: ann.kind === 'polygon' ? 'polygon' : 'point', points: ann.points }) ??
      ann.points[0];
    await handleSendMessage({
      text: `@droneteam Look Here: "${ann.label}" — please position a drone to inspect this sector.`,
      priority: true,
      context: { annotationId: ann.id, annotationLabel: ann.label },
      ...(pt ? { location: pt } : {}),
    });
    useTelemetryStore.getState().pushAlert('Drone Request', {
      level: 'info',
      code: 'droneteam-look-here',
      message: `Sent priority @droneteam Look Here request for "${ann.label}".`,
      timestamp: syncedNow(),
    });
  };

  const handleSaveAnnotation = async (body: CreateAnnotationRequest) => {
    if (!id || !authCreds) throw new Error('Missing incident access credentials');
    const res = await createAnnotation(id, authCreds, body);
    setAnnotations((prev) => (prev.some((x) => x.id === res.annotation.id) ? prev : [...prev, res.annotation]));
  };

  const handleUpdateAnnotation = async (annId: string, body: UpdateAnnotationRequest) => {
    if (!id || !authCreds) throw new Error('Missing incident access credentials');
    const res = await updateAnnotation(id, authCreds, annId, body);
    setAnnotations((prev) => prev.map((x) => (x.id === res.annotation.id ? res.annotation : x)));
  };

  const handleDeleteAnnotation = async (annId: string) => {
    if (!id || !authCreds) throw new Error('Missing incident access credentials');
    const res = await deleteAnnotation(id, authCreds, annId);
    setAnnotations(res.annotations);
  };

  const locateAnnotation = (ann: IncidentAnnotation) => {
    const center = incidentLocationCenter({ kind: ann.kind === 'polygon' ? 'polygon' : 'point', points: ann.points });
    const pt = center ?? ann.points[0];
    if (pt) panToCoord(pt.latitude, pt.longitude);
  };

  const seedChatDraft = (seed: Omit<ChatDraftSeed, 'seq'>) => {
    setChatDraftSeed({ ...seed, seq: Date.now() });
    setPopoverTab('chat');
    setParticipantsOpen(true);
  };

  const handleStopLiveStream = async () => {
    if (id && localStreamRef.current) {
      for (const peerId of peerConnsRef.current.keys()) {
        socketClient.emit(PARTICIPANT_RTC_EVENT, {
          incidentId: id,
          toParticipantId: peerId,
          kind: 'stop',
        } satisfies ParticipantRtcSignal);
      }
    }
    cleanupLocalStream();
    if (!id || !authCreds || isClosed) return;
    setLiveStreamBusy(true);
    try {
      const res = await updateLiveStream(id, authCreds, { active: false });
      setParticipants(res.participants);
    } catch {
      // ignore if already left/ended
    } finally {
      setLiveStreamBusy(false);
    }
  };

  const handleStartLiveStream = async (kind: 'camera' | 'screen') => {
    if (!id || !authCreds || liveStreamBusy || isClosed) return;
    setLiveStreamError(null);
    if (!navigator.mediaDevices) {
      setLiveStreamError('Live media capture is not supported in this browser.');
      return;
    }
    setLiveStreamBusy(true);
    try {
      cleanupLocalStream();
      const stream =
        kind === 'screen'
          ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
          : await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      for (const track of stream.getTracks()) {
        track.onended = () => {
          void handleStopLiveStream();
        };
      }
      localStreamRef.current = stream;
      setLocalStream(stream);
      setLiveStreamKind(kind);
      const res = await updateLiveStream(id, authCreds, { active: true, kind });
      setParticipants(res.participants);
    } catch (err) {
      cleanupLocalStream();
      setLiveStreamError((err as Error).message || 'Could not start live stream.');
    } finally {
      setLiveStreamBusy(false);
    }
  };

  const handleViewLogFile = async () => {
    if (!id || !effectiveOwnerToken || !isClosed || logLoading) return;
    setLogError(null);
    setLogLoading(true);
    try {
      const report = await fetchIncidentLog(id, effectiveOwnerToken);
      setLogReport(report);
      setLogModalOpen(true);
    } catch (err) {
      setLogError((err as Error).message || 'Failed to load incident log file.');
    } finally {
      setLogLoading(false);
    }
  };

  const handleOpenBrief = async (isAuto = false) => {
    if (!id || !authCreds || briefLoading) return;
    setBriefLoading(true);
    setBriefAutoOpen(isAuto);
    try {
      const brief = await fetchIncidentBrief(id, authCreds);
      setBriefReport(brief);
      setBriefModalOpen(true);
    } catch {
      if (incident) {
        setBriefReport({
          incident,
          serverTime: syncedNow(),
          activeParticipantsCount: participants.filter((p) => p.presence !== 'left').length,
          entries: [],
          observations,
          annotations,
          messages,
        });
        setBriefModalOpen(true);
      }
    } finally {
      setBriefLoading(false);
    }
  };

  const handleToggleObserverReadOnly = async (
    targetParticipant: IncidentParticipant,
    readOnly: boolean,
  ) => {
    if (!id || !authCreds || isClosed) return;
    try {
      const res = await setParticipantReadOnly(id, authCreds, targetParticipant.id, { readOnly });
      setParticipants(res.participants);
    } catch {
      // handled on next sync
    }
  };

  useEffect(() => {
    if (!incident || incident.status !== 'active' || !role || role === 'owner' || !authCreds) return;
    const checkKey = `${incident.id}:${role}`;
    if (briefAutoShownRef.current === checkKey) return;
    briefAutoShownRef.current = checkKey;
    const elapsedMs = syncedNow() - incident.startedAt;
    if (elapsedMs >= 30_000) {
      void handleOpenBrief(true);
    }
  }, [incident?.id, incident?.status, incident?.startedAt, role, Boolean(authCreds)]);

  const selfParticipant =
    role === 'owner'
      ? undefined
      : (participants.find((p) => p.id === participant?.id) ?? participant ?? undefined);
  const isSelfObserverReadOnly = role === 'observer' && Boolean(selfParticipant?.readOnly);

  useEffect(() => {
    if (isSelfObserverReadOnly) {
      setAnnDrawMode(null);
      setAnnDraftPoints([]);
      setInvitesOpen(false);
      if (localStreamRef.current) void handleStopLiveStream();
    }
  }, [isSelfObserverReadOnly]);

  if (accessError) {
    const noRetry = accessKicked || accessClosed;
    const isLocked = !noRetry && /locked/i.test(accessError);
    return (
      <div className="incident-room-error">
        <div className="incident-error-card">
          <h1>
            {accessClosed
              ? 'Incident Ended'
              : accessKicked
                ? 'Removed from Incident'
                : isLocked
                  ? 'Joins Currently Locked'
                  : 'Incident Access Unavailable'}
          </h1>
          <p className="muted">{accessError}</p>
          {!noRetry && inviteToken && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setRetryNonce((n) => n + 1)}
              data-testid={TESTIDS.retryAccessBtn}
            >
              {isLocked ? 'Retry Access' : 'Try Again'}
            </button>
          )}
          {!noRetry && (
            <form className="incident-recovery-form" onSubmit={handleRecoverySubmit}>
              <label className="field">
                <span className="field-label">Have an invite link or token?</span>
                <div className="incident-recovery-row">
                  <input
                    type="text"
                    value={recoveryInput}
                    onChange={(e) => setRecoveryInput(e.target.value)}
                    placeholder="Paste full invite URL or token"
                    data-testid={TESTIDS.recoveryTokenInput}
                  />
                  <button
                    type="submit"
                    className="btn btn-small"
                    disabled={!recoveryInput.trim()}
                    data-testid={TESTIDS.recoveryTokenSubmit}
                  >
                    Open
                  </button>
                </div>
              </label>
            </form>
          )}
          <p className="muted" style={{ fontSize: 12, margin: 0 }}>
            {accessClosed
              ? 'Live access to this incident has stopped.'
              : accessKicked
                ? 'Your access to this incident was revoked.'
                : isLocked
                  ? 'Ask the incident owner to unlock joins, then tap Retry Access.'
                  : 'Or request a new invite link from the incident owner or responder.'}
          </p>
        </div>
      </div>
    );
  }

  if (pendingJoin) {
    const fallbackName =
      pendingJoin.invitedBy && pendingJoin.invitedBy.role !== 'owner'
        ? `Invited by ${pendingJoin.invitedBy.name} #1`
        : 'Invited by Owner #1';
    const inviterLabel =
      pendingJoin.invitedBy?.role === 'responder'
        ? `Responder (${pendingJoin.invitedBy.name})`
        : pendingJoin.invitedBy?.role === 'observer'
          ? `Observer (${pendingJoin.invitedBy.name})`
          : `Owner (${pendingJoin.invitedBy?.name ?? pendingJoin.incident.ownerName})`;

    return (
      <div className="incident-join-screen">
        <form className="incident-join-card" onSubmit={handleJoinSubmit}>
          <div className="incident-join-head">
            <span className="pill pill-incident-live">{pendingJoin.incident.status.toUpperCase()}</span>
            <span className="incident-timer" data-testid={TESTIDS.joinIncidentTimer}>
              Running {formatElapsed(pendingJoin.incident.startedAt, now)}
            </span>
            <span
              className={
                pendingJoin.incident.severity
                  ? `pill pill-sev-${pendingJoin.incident.severity}`
                  : 'pill'
              }
              data-testid={TESTIDS.joinIncidentSeverity}
            >
              Severity: {pendingJoin.incident.severity ? pendingJoin.incident.severity.toUpperCase() : 'UNSET'}
            </span>
            {pendingJoin.incident.category && (
              <span className="pill">{pendingJoin.incident.category.toUpperCase()}</span>
            )}
            <span className={`pill pill-role-${pendingJoin.role}`}>{pendingJoin.role.toUpperCase()}</span>
          </div>
          <h1>{pendingJoin.incident.title}</h1>
          <div className="field-hint">
            Started {formatClockTime(pendingJoin.incident.startedAt)} · Invited by {inviterLabel} · No account or install needed
          </div>
          <label className="field">
            <span className="field-label">1. Your Name / Callsign (Optional)</span>
            <input
              type="text"
              value={joinName}
              onChange={(e) => setJoinName(e.target.value)}
              placeholder={`Leave blank for auto-name (e.g. "${fallbackName}")`}
              data-testid={TESTIDS.joinNameInput}
              autoFocus
            />
          </label>
          {pendingJoin.role === 'responder' && (
            <label className="field">
              <span className="field-label">2. Responder Type *</span>
              <select
                value={responderType}
                onChange={(e) => setResponderType(e.target.value as '' | ResponderType)}
                data-testid={TESTIDS.joinResponderTypeSelect}
                required
              >
                <option value="">Select your responder type…</option>
                {(Object.entries(RESPONDER_TYPE_LABELS) as Array<[ResponderType, string]>).map(
                  ([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ),
                )}
              </select>
            </label>
          )}
          {joinError && <div className="form-error">{joinError}</div>}
          <button
            type="submit"
            className="btn btn-primary"
            disabled={joining}
            data-testid={TESTIDS.joinSubmitBtn}
          >
            {joining ? 'Joining…' : 'Join Incident Room'}
          </button>
        </form>
      </div>
    );
  }

  if (!incident) {
    return (
      <div className="incident-room-error">
        <p className="muted">Verifying incident access…</p>
      </div>
    );
  }

  const isClosed = incident.status === 'closed';
  const hasSelectedAssignedDrone = Boolean(selectedDeviceId && assignedIds.includes(selectedDeviceId));
  const effectiveReadOnly = isClosed || isSelfObserverReadOnly;
  const roleLabel = isClosed
    ? 'OWNER · READ-ONLY SUMMARY'
    : role === 'owner'
      ? 'OWNER'
      : isSelfObserverReadOnly
        ? 'OBSERVER · READ-ONLY'
        : role === 'observer'
          ? 'OBSERVER'
          : 'RESPONDER';
  const canInvite = !effectiveReadOnly && Boolean(invites);
  const activeParticipantsCount = participants.filter((p) => p.presence !== 'left').length;

  return (
    <div className={`cockpit ${mobilePanelOpen ? 'mobile-panel-open' : ''}`}>
      <header className="cockpit-top">
        <div className="incident-room-brand">
          <span
            className={`pill ${isClosed ? 'pill-incident-closed' : 'pill-incident-live'}`}
            data-testid={TESTIDS.incidentStatusBadge}
          >
            {incident.status.toUpperCase()}
          </span>
          <strong data-testid={TESTIDS.incidentRoomTitle}>{incident.title}</strong>
          <span className="incident-timer" data-testid={TESTIDS.incidentRoomTimer}>
            Started {formatClockTime(incident.startedAt)} ·{' '}
            {isClosed
              ? `Ended ${formatClockTime(incident.endedAt ?? incident.updatedAt)} · Duration `
              : 'Running '}
            {formatElapsed(incident.startedAt, isClosed && incident.endedAt ? incident.endedAt : now)}
          </span>
          <span className={`pill pill-role-${role ?? 'responder'}`} data-testid={TESTIDS.incidentRoleBadge}>
            {roleLabel}
          </span>
          {participant && role !== 'owner' && (
            <span className="muted" style={{ fontSize: 12 }}>
              {participant.name}
            </span>
          )}
          {participant?.responderType && (
            <span className="pill">{RESPONDER_TYPE_LABELS[participant.responderType]}</span>
          )}
          {incident.category && <span className="pill">{incident.category}</span>}
          {incident.severity && <span className={`pill pill-sev-${incident.severity}`}>{incident.severity}</span>}
        </div>
        <div className="top-right">
          <button
            type="button"
            className={`btn btn-small ${briefModalOpen ? 'btn-primary' : ''}`}
            onClick={() => void handleOpenBrief(false)}
            disabled={briefLoading}
            title="View chronological incident situation briefing"
            data-testid={TESTIDS.briefBtn}
          >
            {briefLoading ? 'Loading…' : 'Brief'}
          </button>
          {!isClosed && (
            <button
              type="button"
              className={`btn btn-small ${gpsSharing ? 'btn-gps-active' : ''}`}
              onClick={handleToggleGps}
              title={gpsError ?? 'Share your live browser GPS position with everyone in this incident'}
              data-testid={TESTIDS.shareLocationBtn}
            >
              {gpsSharing ? 'GPS Live' : 'Share GPS'}
            </button>
          )}
          {canInvite && (
            <button
              type="button"
              className={`btn btn-small ${invitesOpen ? 'btn-primary' : ''}`}
              onClick={() => {
                setInvitesOpen((v) => !v);
                setSettingsOpen(false);
              }}
              data-testid={TESTIDS.roomInvitesToggle}
            >
              Invite People
            </button>
          )}
          {role === 'owner' && !isClosed && (
            <button
              type="button"
              className={`btn btn-small ${settingsOpen ? 'btn-primary' : ''}`}
              onClick={() => {
                setSettingsOpen((v) => !v);
                setInvitesOpen(false);
              }}
              data-testid={TESTIDS.roomSettingsBtn}
            >
              Incident Settings
            </button>
          )}
          {role === 'owner' && !isClosed && (
            <button
              type="button"
              className="btn btn-danger btn-small"
              onClick={() => setEndPromptOpen(true)}
              disabled={ending}
              data-testid={TESTIDS.endIncidentRoomBtn}
            >
              End Incident
            </button>
          )}
          {role !== 'owner' && !isClosed && (
            <button
              type="button"
              className="btn btn-danger btn-small"
              onClick={handleLeaveClick}
              disabled={leaving}
              data-testid={TESTIDS.leaveIncidentBtn}
            >
              {leaving ? 'Leaving…' : 'Leave Incident'}
            </button>
          )}
          <span className="muted" style={{ fontSize: 12 }}>
            Owner: {incident.ownerName}
          </span>
          <SocketBadge />
          {role === 'owner' && (
            <Link to="/" className="dashboard-link">
              ← Cockpit (Owner)
            </Link>
          )}
        </div>
      </header>
      <aside className="cockpit-left">
        <button
          type="button"
          className="mobile-panel-toggle"
          onClick={() => setMobilePanelOpen((v) => !v)}
          aria-expanded={mobilePanelOpen}
          data-testid={TESTIDS.mobilePanelToggle}
        >
          <span>
            {isClosed ? 'Closed Incident Summary' : `Incident & Drones (${assignedIds.length})`}
          </span>
          <span aria-hidden="true">{mobilePanelOpen ? '▴ Hide' : '▾ Open'}</span>
        </button>
        <div className="cockpit-left-body">
          {isClosed ? (
            <section className="panel" data-testid={TESTIDS.closedSummaryPanel}>
              <h2>Closed Incident Summary</h2>
              <div className="incident-meta-list">
                <div>
                  <span className="muted">Status:</span> Closed (Read-Only)
                </div>
                <div>
                  <span className="muted">Started:</span>{' '}
                  {new Date(incident.startedAt).toLocaleTimeString()}
                </div>
                <div>
                  <span className="muted">Ended:</span>{' '}
                  {incident.endedAt ? new Date(incident.endedAt).toLocaleTimeString() : '—'}
                </div>
                <div>
                  <span className="muted">Duration:</span>{' '}
                  {formatElapsed(incident.startedAt, incident.endedAt ?? incident.updatedAt)}
                </div>
                <div>
                  <span className="muted">Location:</span>{' '}
                  {incident.location.kind === 'point'
                    ? `${incident.location.points[0].latitude.toFixed(4)}, ${incident.location.points[0].longitude.toFixed(4)}`
                    : `Area (${incident.location.points.length} vertices)`}
                </div>
                <div>
                  <span className="muted">Assigned drones:</span>{' '}
                  {incident.droneIds.length > 0 ? incident.droneIds.join(', ') : 'None'}
                </div>
                <div>
                  <span className="muted">Participants recorded:</span> {participants.length}
                </div>
                <div>
                  <span className="muted">Activity events:</span> {activity.length}
                </div>
                {incident.description && (
                  <div className="incident-description">{incident.description}</div>
                )}
              </div>
              {role === 'owner' && effectiveOwnerToken && (
                <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={logLoading}
                    onClick={() => void handleViewLogFile()}
                    data-testid={TESTIDS.viewLogFileBtn}
                  >
                    {logLoading ? 'Loading Log File…' : 'View Log File'}
                  </button>
                  {logError && <div className="form-error">{logError}</div>}
                </div>
              )}
            </section>
          ) : (
            <>
              <section className="panel" data-testid="incident-summary-panel">
                <h2 className="panel-title">
                  <button
                    type="button"
                    className="panel-collapse-trigger"
                    onClick={() => setIncidentInfoOpen((v) => !v)}
                    aria-expanded={incidentInfoOpen}
                    data-testid="incident-panel-toggle"
                  >
                    <span>{incidentInfoOpen ? '▾' : '▸'} Incident Room</span>
                    <span className="pill pill-incident-live">{incident.status.toUpperCase()}</span>
                  </button>
                </h2>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => {
                      const c = incidentLocationCenter(incident.location);
                      if (c) useTelemetryStore.getState().panToCoord(c.latitude, c.longitude);
                    }}
                    data-testid={TESTIDS.jumpIncidentBtn}
                  >
                    Jump to Incident
                  </button>
                  {(incident.locationHistory?.length ?? 0) >= 2 && (
                    <button
                      type="button"
                      className={`btn btn-small ${showPreviousZone ? 'btn-primary' : ''}`}
                      onClick={() => setShowPreviousZone((v) => !v)}
                      data-testid={TESTIDS.togglePrevZoneBtn}
                    >
                      {showPreviousZone ? 'Hide Original Zone' : 'Show Original Zone'}
                    </button>
                  )}
                </div>
                {gpsError && <div className="form-error" style={{ marginTop: 6 }}>{gpsError}</div>}
                {incidentInfoOpen && (
                  <div className="incident-meta-list" style={{ marginTop: 8 }}>
                    <div>
                      <span className="muted">Started:</span> {formatClockTime(incident.startedAt)}
                    </div>
                    <div>
                      <span className="muted">Running:</span> {formatElapsed(incident.startedAt, now)}
                    </div>
                    <div>
                      <span className="muted">Access:</span> {roleLabel}
                    </div>
                    <div>
                      <span className="muted">Location:</span>{' '}
                      {incident.location.kind === 'point'
                        ? `${incident.location.points[0].latitude.toFixed(4)}, ${incident.location.points[0].longitude.toFixed(4)}`
                        : `Area (${incident.location.points.length} vertices)`}
                    </div>
                    <div>
                      <span className="muted">Assigned drones:</span> {incident.droneIds.length}
                    </div>
                    {incident.description && (
                      <div className="incident-description">{incident.description}</div>
                    )}
                  </div>
                )}
              </section>

              <DeviceList visibleDeviceIds={assignedIds} title="Incident Drones" collapsible />
              {hasSelectedAssignedDrone && (
                <TelemetryPanel
                  hideNumericTelemetry={role === 'observer' && !observerShowTelemetry}
                  canToggleNumericTelemetry={role === 'observer'}
                  onToggleNumericTelemetry={() => setObserverShowTelemetry((v) => !v)}
                  collapsible
                />
              )}
            </>
          )}
        </div>
      </aside>
      <main className="cockpit-map">
        <Suspense fallback={<div className="map-loading">Loading map…</div>}>
          <CesiumMap
            visibleDeviceIds={isClosed ? [] : assignedDeviceIds}
            incidentOverride={incident}
            participantsOverride={participants}
            observationsOverride={observations}
            annotationsOverride={annotations}
            annotationDrawMode={isClosed ? null : annDrawMode}
            annotationDraftPoints={annDraftPoints}
            onAnnotationMapClick={(pt) => setAnnDraftPoints((prev) => [...prev, pt])}
            onAnnotationEntityClick={(ann) => {
              locateAnnotation(ann);
              setParticipantsOpen(false);
              setSelectedAnnotationId(ann.id);
            }}
            enableDrawing={role === 'owner' && !isClosed && !annDrawMode}
            showPreviousZone={showPreviousZone}
          />
        </Suspense>
        {!isClosed && annDrawMode && (
          <div className="map-draw-banner">
            <span>
              Placing {annDrawMode === 'point' ? 'Pin' : annDrawMode === 'line' ? 'Cutoff Line' : 'Sector'} (
              {annDraftPoints.length} pt{annDraftPoints.length === 1 ? '' : 's'})
            </span>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => setAnnDraftPoints((prev) => prev.slice(0, -1))}
              disabled={annDraftPoints.length === 0}
            >
              Undo
            </button>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => {
                setAnnDrawMode(null);
                setAnnDraftPoints([]);
              }}
            >
              Cancel
            </button>
          </div>
        )}
        {role === 'owner' && !isClosed && drawingMode && (
          <div className="map-draw-banner">
            <span>
              Drawing incident location ({draftPoints.length} pt{draftPoints.length === 1 ? '' : 's'} — 1 = pin, 3+ = area)
            </span>
            <button type="button" className="btn btn-small" onClick={undoDraftPoint} disabled={draftPoints.length === 0}>
              Undo
            </button>
            <button type="button" className="btn btn-small" onClick={clearDraftPoints} disabled={draftPoints.length === 0}>
              Clear
            </button>
            <button type="button" className="btn btn-primary btn-small" onClick={stopDrawing}>
              Done
            </button>
          </div>
        )}
        {role === 'owner' && !isClosed && settingsOpen && (
          <aside className="incident-drawer" data-testid={TESTIDS.roomSettingsDrawer}>
            <div className="incident-drawer-header">
              <div>
                <h2>Incident Settings</h2>
                <div className="incident-drawer-sub">Owner controls · changes sync live to all participants</div>
              </div>
              <button
                type="button"
                className="btn-ghost btn-small"
                onClick={() => {
                  setSettingsOpen(false);
                  stopDrawing();
                }}
              >
                Close
              </button>
            </div>
            <form className="incident-drawer-body" onSubmit={handleSaveRoomSettings}>
              <IncidentSettingsFields
                active={incident}
                title={settingsTitle}
                onTitleChange={setSettingsTitle}
                drones={fleetDrones.length > 0 ? fleetDrones : assignedDrones}
                selectedDrones={settingsDrones}
                onToggleDrone={(droneId) =>
                  setSettingsDrones((prev) =>
                    prev.includes(droneId) ? prev.filter((x) => x !== droneId) : [...prev, droneId],
                  )
                }
                ownerName={settingsOwnerName}
                onOwnerNameChange={setSettingsOwnerName}
                category={settingsCategory}
                onCategoryChange={setSettingsCategory}
                severity={settingsSeverity}
                onSeverityChange={setSettingsSeverity}
                description={settingsDescription}
                onDescriptionChange={setSettingsDescription}
                drawingMode={drawingMode}
                draftPointsCount={draftPoints.length}
                onStartDrawing={() => startDrawing(draftPoints.length > 0 ? draftPoints : [])}
                onStopDrawing={stopDrawing}
                onUndoDraftPoint={undoDraftPoint}
                onClearDraftPoints={clearDraftPoints}
              />
              {settingsError && <div className="form-error">{settingsError}</div>}
              {settingsSavedNotice && <div className="form-success">{settingsSavedNotice}</div>}
              <button
                type="submit"
                className="btn btn-primary"
                disabled={settingsSaving}
                data-testid={TESTIDS.incidentSubmitBtn}
              >
                {settingsSaving ? 'Saving…' : 'Save Incident Settings'}
              </button>
            </form>
          </aside>
        )}
        {canInvite && invitesOpen && invites && (
          <aside className="incident-drawer">
            <div className="incident-drawer-header">
              <div>
                <h2>Invite People</h2>
                <div className="incident-drawer-sub">
                  {role === 'owner'
                    ? 'Owner links — deletes/rotations kick invitees'
                    : `${role === 'observer' ? 'Observer' : 'Responder'} links issued as ${participant?.hasCustomName ? participant.name : participant?.label ?? 'Participant'}`}
                </div>
              </div>
              <button type="button" className="btn-ghost btn-small" onClick={() => setInvitesOpen(false)}>
                Close
              </button>
            </div>
            <div className="incident-drawer-body">
              <InviteLinksSection
                incident={incident}
                invites={invites}
                isOwner={role === 'owner'}
                allowResponderInvite={role !== 'observer'}
                busy={inviteBusy}
                onRotate={handleRotate}
                onDelete={handleDeleteInvite}
                onCreate={handleCreateInvite}
                onToggleLock={role === 'owner' ? handleToggleLock : undefined}
              />
              {inviteError && <div className="form-error">{inviteError}</div>}
              {inviteNotice && <div className="form-success">{inviteNotice}</div>}
            </div>
          </aside>
        )}
        <div className="map-bottom-left">
          {!isClosed && (hasSelectedAssignedDrone || assignedIds.length > 0) && (
            <VideoTile
              visibleDroneIds={assignedIds}
              onVideoHealthTransition={(_droneId, droneName, state, detail) => {
                if (!id || !authCreds) return;
                void reportClientEvent(id, authCreds, {
                  category: 'drone',
                  source: droneName,
                  event: state === 'live' ? 'FPV video restored (Live)' : `FPV video ${state}`,
                  ...(detail ? { details: detail } : {}),
                }).catch(() => undefined);
              }}
            />
          )}
        </div>
        <div className="participants-widget">
          <div className="participants-fab-col">
            <button
              type="button"
              className={`participants-fab ${participantsOpen && popoverTab === 'roster' ? 'active' : ''}`}
              onClick={() => {
                if (participantsOpen && popoverTab === 'roster') {
                  setParticipantsOpen(false);
                } else {
                  setPopoverTab('roster');
                  setParticipantsOpen(true);
                }
              }}
              aria-label="Toggle participants list"
              title="Participants & Activity"
              data-testid={TESTIDS.participantsToggle}
            >
              <span>Roster</span>
              <span className="participants-fab-count">
                {isClosed ? participants.length : activeParticipantsCount}
              </span>
            </button>
            <button
              type="button"
              className={`participants-fab field-feed-fab ${participantsOpen && popoverTab === 'feed' ? 'active' : ''}`}
              onClick={() => {
                if (participantsOpen && popoverTab === 'feed') {
                  setParticipantsOpen(false);
                } else {
                  setPopoverTab('feed');
                  setParticipantsOpen(true);
                }
              }}
              aria-label="Toggle field feed"
              title="Field Feed — Share photos, clips, live stream & drone snaps"
              data-testid={TESTIDS.fieldFeedToggleBtn}
            >
              <span>Feed</span>
              <span className="participants-fab-count">{observations.length}</span>
            </button>
            <button
              type="button"
              className={`participants-fab field-feed-fab ${participantsOpen && popoverTab === 'chat' ? 'active' : ''} ${
                !isClosed &&
                viewerPidRef.current &&
                messages.some(
                  (m) =>
                    m.targetParticipantIds.includes(viewerPidRef.current!) &&
                    !m.acks.some((a) => a.participantId === viewerPidRef.current),
                )
                  ? 'has-pending-ack'
                  : ''
              }`}
              onClick={() => {
                if (participantsOpen && popoverTab === 'chat') {
                  setParticipantsOpen(false);
                } else {
                  setPopoverTab('chat');
                  setParticipantsOpen(true);
                }
              }}
              aria-label="Toggle incident chat"
              title="Chat & @Tag Alerts"
              data-testid={TESTIDS.chatToggleBtn}
            >
              <span>Chat</span>
              <span className="participants-fab-count">{messages.length}</span>
            </button>
            <button
              type="button"
              className={`participants-fab field-feed-fab ${participantsOpen && popoverTab === 'annotations' ? 'active' : ''}`}
              onClick={() => {
                if (participantsOpen && popoverTab === 'annotations') {
                  setParticipantsOpen(false);
                } else {
                  setPopoverTab('annotations');
                  setParticipantsOpen(true);
                }
              }}
              aria-label="Toggle map pins and annotations"
              title="Map Pins, Cutoff Lines & Sectors"
              data-testid={TESTIDS.annotationsToggleBtn}
            >
              <span>Pins</span>
              <span className="participants-fab-count">{annotations.length}</span>
            </button>
          </div>
          {participantsOpen && (
            <ParticipantsTree
              participants={participants}
              activity={activity}
              observations={observations}
              messages={messages}
              annotations={annotations}
              preselectedFeedAnnotationId={preselectedFeedAnnotationId}
              chatDraftSeed={chatDraftSeed}
              annDrawMode={annDrawMode}
              annDraftPoints={annDraftPoints}
              activeTab={popoverTab}
              onTabChange={setPopoverTab}
              authCreds={authCreds}
              defaultLocation={(() => {
                const me = participants.find((p) => p.id === (role === 'owner' ? 'owner' : participant?.id));
                return me?.location ? { latitude: me.location.latitude, longitude: me.location.longitude } : null;
              })()}
              selectedDroneId={selectedDeviceId}
              selectedDroneName={devices.find((d) => d.id === selectedDeviceId)?.name ?? null}
              selectedDroneCoord={
                selectedDeviceId && telemetryData[selectedDeviceId]?.global_position?.position
                  ? {
                      latitude: telemetryData[selectedDeviceId]!.global_position!.position.latitude,
                      longitude: telemetryData[selectedDeviceId]!.global_position!.position.longitude,
                    }
                  : null
              }
              selectedDroneSnapshot={
                selectedDeviceId && telemetryData[selectedDeviceId]
                  ? {
                      altitudeM: telemetryData[selectedDeviceId]!.global_position?.position?.height,
                      batteryPct: telemetryData[selectedDeviceId]!.battery?.percent,
                    }
                  : null
              }
              onPostObservation={handlePostObservation}
              onLocateObservation={(obs) => {
                if (obs.location) {
                  panToCoord(obs.location.latitude, obs.location.longitude);
                  setParticipantsOpen(false);
                }
              }}
              onSendMessage={handleSendMessage}
              onAckMessage={handleAckMessage}
              onStartAnnDraw={(kind) => {
                stopDrawing();
                setAnnDrawMode(kind);
                setAnnDraftPoints([]);
              }}
              onUndoAnnPoint={() => setAnnDraftPoints((prev) => prev.slice(0, -1))}
              onClearAnnPoints={() => setAnnDraftPoints([])}
              onCancelAnnDraw={() => {
                setAnnDrawMode(null);
                setAnnDraftPoints([]);
              }}
              onSaveAnnotation={handleSaveAnnotation}
              onUpdateAnnotation={handleUpdateAnnotation}
              onDeleteAnnotation={handleDeleteAnnotation}
              onLocateAnnotation={(ann) => {
                locateAnnotation(ann);
                setParticipantsOpen(false);
              }}
              onLocateCoord={(coord) => {
                panToCoord(coord.latitude, coord.longitude);
                setParticipantsOpen(false);
              }}
              onSelectDrone={(droneId) => {
                select(droneId);
                useTelemetryStore.getState().panTo(droneId);
                setParticipantsOpen(false);
              }}
              onTagParticipant={(p) =>
                seedChatDraft({
                  text: `@${p.name} `,
                  mentionParticipantIds: [p.id],
                })
              }
              onToggleReadOnly={(p, nextRo) => void handleToggleObserverReadOnly(p, nextRo)}
              canToggleReadOnly={!effectiveReadOnly && (role === 'owner' || role === 'responder')}
              onDiscussObservation={(obs) =>
                seedChatDraft({
                  context: {
                    ...(obs.context?.annotationId
                      ? {
                          annotationId: obs.context.annotationId,
                          annotationLabel: obs.context.annotationLabel,
                        }
                      : {}),
                    ...(obs.context?.droneId
                      ? { droneId: obs.context.droneId, droneName: obs.context.droneName }
                      : {}),
                    replyToObservationId: obs.id,
                    replyPreview: `${obs.authorName}: ${obs.note || obs.sourceLabel || 'Observation'}`,
                  },
                })
              }
              onAttachAnnotationToFeed={(ann) => {
                setPreselectedFeedAnnotationId(ann.id);
                setPopoverTab('feed');
                setParticipantsOpen(true);
              }}
              onDiscussAnnotation={(ann) =>
                seedChatDraft({
                  context: {
                    annotationId: ann.id,
                    annotationLabel: ann.label,
                  },
                })
              }
              onAskDroneLook={
                effectiveReadOnly || isClosed ? undefined : (ann) => void askDroneLook(ann)
              }
              localStream={localStream}
              liveStreamKind={liveStreamKind}
              liveStreamBusy={liveStreamBusy}
              liveStreamError={liveStreamError}
              onStartLiveStream={(kind) => void handleStartLiveStream(kind)}
              onStopLiveStream={() => void handleStopLiveStream()}
              onWatchStream={(p) => setWatchingParticipantId(p.id)}
              viewerRole={role ?? 'observer'}
              viewerParticipantId={role === 'owner' ? 'owner' : participant?.id}
              readOnly={effectiveReadOnly}
              kickingId={kickingId}
              onKick={handleKickClick}
              onLocate={(p) => {
                if (p.location) {
                  panToCoord(p.location.latitude, p.location.longitude);
                  setParticipantsOpen(false);
                }
              }}
              onClose={() => setParticipantsOpen(false)}
            />
          )}
        </div>
        {endPromptOpen && (
          <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid={TESTIDS.endIncidentModal}>
            <div className="modal-card">
              <h2>End {incident.title}?</h2>
              <p className="muted" style={{ margin: 0 }}>
                Ending this incident immediately cuts off live access for all responders and observers. You will stay on a read-only summary view.
              </p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={ending}
                  onClick={() => void handleEndIncidentConfirm()}
                  data-testid={TESTIDS.endIncidentConfirmBtn}
                >
                  {ending ? 'Ending…' : 'End Incident'}
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={ending}
                  onClick={() => setEndPromptOpen(false)}
                  data-testid={TESTIDS.endIncidentCancelBtn}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}
        {kickPromptTarget && (
          <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid={TESTIDS.kickCascadeModal}>
            <div className="modal-card">
              <h2>Kick {kickPromptTarget.participant.name}?</h2>
              <p className="muted" style={{ margin: 0 }}>
                {kickPromptTarget.subtreeCount > 0
                  ? `Do you also want to kick out the ${kickPromptTarget.subtreeCount} participant${kickPromptTarget.subtreeCount === 1 ? '' : 's'} invited under ${kickPromptTarget.participant.name}?`
                  : `${kickPromptTarget.participant.name} has no participants invited under them. Confirm removing them from the incident?`}
              </p>
              <div className="modal-actions">
                {kickPromptTarget.subtreeCount > 0 ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={kickingId === kickPromptTarget.participant.id}
                      onClick={() => void executeKick(kickPromptTarget.participant.id, true)}
                      data-testid={TESTIDS.kickCascadeYes}
                    >
                      Yes, Kick {kickPromptTarget.participant.name} &amp; Under Them
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={kickingId === kickPromptTarget.participant.id}
                      onClick={() => void executeKick(kickPromptTarget.participant.id, false)}
                      data-testid={TESTIDS.kickCascadeNo}
                    >
                      No, Kick Only {kickPromptTarget.participant.name}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={kickingId === kickPromptTarget.participant.id}
                    onClick={() => void executeKick(kickPromptTarget.participant.id, false)}
                    data-testid={TESTIDS.kickCascadeNo}
                  >
                    Kick {kickPromptTarget.participant.name}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={kickingId === kickPromptTarget.participant.id}
                  onClick={() => setKickPromptTarget(null)}
                  data-testid={TESTIDS.kickCancel}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}
        {leavePromptOpen && (
          <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid={TESTIDS.leaveCascadeModal}>
            <div className="modal-card">
              <h2>Leave Incident</h2>
              <p className="muted" style={{ margin: 0 }}>
                Do you also want to remove everyone you invited (and their invitees) from the incident?
              </p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={leaving}
                  onClick={() => void executeLeave(true)}
                  data-testid={TESTIDS.leaveCascadeYes}
                >
                  Yes, Remove Invitees &amp; Leave
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={leaving}
                  onClick={() => void executeLeave(false)}
                  data-testid={TESTIDS.leaveCascadeNo}
                >
                  No, Keep Invitees &amp; Leave
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={leaving}
                  onClick={() => setLeavePromptOpen(false)}
                  data-testid={TESTIDS.leaveCancel}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}
        {isClosed && role === 'owner' && logModalOpen && logReport && (
          <IncidentLogModal report={logReport} onClose={() => setLogModalOpen(false)} />
        )}
        {briefModalOpen && briefReport && (
          <SituationBriefModal
            brief={briefReport}
            viewerParticipantId={role === 'owner' ? 'owner' : participant?.id}
            isLateJoinAuto={briefAutoOpen}
            onAckMessage={effectiveReadOnly ? undefined : handleAckMessage}
            onLocateCoord={(pt) => panToCoord(pt.latitude, pt.longitude)}
            onLocateAnnotation={locateAnnotation}
            onClose={() => setBriefModalOpen(false)}
          />
        )}
        {(() => {
          const streamer = watchingParticipantId
            ? participants.find((p) => p.id === watchingParticipantId)
            : undefined;
          if (!streamer || !id) return null;
          return (
            <LiveParticipantStreamModal
              incidentId={id}
              streamer={streamer}
              onLocate={
                streamer.location
                  ? () => panToCoord(streamer.location!.latitude, streamer.location!.longitude)
                  : undefined
              }
              onClose={() => setWatchingParticipantId(null)}
            />
          );
        })()}
        {(() => {
          const selectedAnn = selectedAnnotationId
            ? annotations.find((a) => a.id === selectedAnnotationId)
            : undefined;
          if (!selectedAnn) return null;
          return (
            <AnnotationDetailModal
              annotation={selectedAnn}
              observations={observations}
              messages={messages}
              activity={activity}
              authCreds={authCreds}
              viewerRole={role ?? 'observer'}
              viewerParticipantId={role === 'owner' ? 'owner' : participant?.id}
              readOnly={effectiveReadOnly}
              onLocate={() => locateAnnotation(selectedAnn)}
              onAttachToFeed={() => {
                setPreselectedFeedAnnotationId(selectedAnn.id);
                setPopoverTab('feed');
                setParticipantsOpen(true);
              }}
              onDiscussInChat={() =>
                seedChatDraft({
                  context: {
                    annotationId: selectedAnn.id,
                    annotationLabel: selectedAnn.label,
                  },
                })
              }
              onAskDroneLook={
                effectiveReadOnly || isClosed ? undefined : () => void askDroneLook(selectedAnn)
              }
              onUpdateAnnotation={handleUpdateAnnotation}
              onDeleteAnnotation={handleDeleteAnnotation}
              onClose={() => setSelectedAnnotationId(null)}
            />
          );
        })()}
      </main>
      <AlertToasts />
      {role === 'owner' && !isClosed && <LowBatteryRthPrompt />}
    </div>
  );
}
