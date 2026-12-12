import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import {
  CLIENT_EVENTS,
  DEVICES_TOPIC,
  INCIDENT_ACTIVITY_TOPIC,
  INCIDENT_ANNOTATIONS_TOPIC,
  INCIDENT_MESSAGES_TOPIC,
  INCIDENT_OBSERVATIONS_TOPIC,
  INCIDENT_PARTICIPANTS_TOPIC,
  INCIDENT_REVOKED_EVENT,
  INCIDENT_TOPIC,
  PARTICIPANT_RTC_EVENT,
  SIM_EVENTS,
  parseTopic,
} from '@cockpit/protocol';
import type {
  Command,
  CommandAck,
  FieldObservation,
  IncidentAccessRole,
  IncidentActivityEvent,
  IncidentAnnotation,
  IncidentChatMessage,
  IncidentParticipant,
  IncidentRevokedPayload,
  ParticipantRtcSignal,
  PublishMessage,
} from '@cockpit/protocol';
import type { RetainedStore } from './retained.js';
import type { FaultController } from '../control/faults.js';
import type { RevocationEvent } from '../incidents/manager.js';

export interface IncidentSocketAuth {
  incidentId: string;
  role: IncidentAccessRole;
  participantId?: string;
  inviteId?: string;
}

export interface SocketDeps {
  simSharedSecret: string;
  corsOrigin: string[];
  retained: RetainedStore;
  onCommand: (cmd: Command) => Promise<CommandAck>;
  onSimStatus: (connected: boolean) => void;
  /** Set after construction so the controller can kick sockets through the hub. */
  faults?: () => FaultController | undefined;
  /** Validates incident room socket connections when handshake auth specifies incidentId. */
  authorizeIncident?: (auth: Record<string, unknown>) => IncidentSocketAuth | null;
  /** Restricts topic subscriptions for incident-scoped sockets. */
  canSubscribe?: (ctx: IncidentSocketAuth, topic: string) => boolean;
  /** Filters fleet-wide/global topics per incident socket so nothing outside the incident leaks. */
  scopeTopicForIncident?: (
    ctx: IncidentSocketAuth,
    topic: string,
    payload: unknown,
  ) => { deliver: boolean; payload?: unknown };
  /** Presence & initial incident-scoped participants/activity snapshot hooks. */
  onIncidentConnect?: (ctx: IncidentSocketAuth, socketId: string) => void;
  onIncidentDisconnect?: (ctx: IncidentSocketAuth, socketId: string) => void;
  onSimPublish?: (msg: PublishMessage) => void;
  transformPublish?: (msg: PublishMessage) => PublishMessage;
  getParticipantsForIncident?: (incidentId: string) => IncidentParticipant[] | undefined;
  getActivityForIncident?: (incidentId: string) => IncidentActivityEvent[] | undefined;
  getObservationsForIncident?: (incidentId: string) => FieldObservation[] | undefined;
  getAnnotationsForIncident?: (incidentId: string) => IncidentAnnotation[] | undefined;
  getMessagesForIncident?: (incidentId: string) => IncidentChatMessage[] | undefined;
}

export interface SocketHub {
  io: Server;
  publish: (msg: PublishMessage) => void;
  kickClients: () => void;
  kickSimulator: () => void;
  revokeIncidentAccess: (ev: RevocationEvent) => void;
  publishToIncident: (incidentId: string, topic: string, payload: unknown) => void;
  syncIncidentDevices: (incidentId: string) => void;
}

export function attachSocket(httpServer: HttpServer, deps: SocketDeps): SocketHub {
  const origin = deps.corsOrigin.includes('*') ? '*' : deps.corsOrigin;
  const io = new Server(httpServer, { cors: { origin } });

  const faults = () => deps.faults?.();

  const publish = (rawMsg: PublishMessage) => {
    const f = faults();
    const msg = deps.transformPublish ? deps.transformPublish(rawMsg) : rawMsg;
    if (f?.shouldDrop(msg.topic)) return;
    if (!msg.topic.endsWith('/alerts')) deps.retained.set(msg.topic, msg.payload);
    const emit = () => {
      if ((msg.topic === DEVICES_TOPIC || msg.topic === INCIDENT_TOPIC) && deps.scopeTopicForIncident) {
        const room = io.of('/').adapter.rooms.get(msg.topic);
        if (!room) return;
        for (const sid of room) {
          const s = io.of('/').sockets.get(sid);
          if (!s) continue;
          const ctx = s.data.incident as IncidentSocketAuth | undefined;
          if (!ctx) {
            s.emit(msg.topic, msg.payload);
            continue;
          }
          const scoped = deps.scopeTopicForIncident(ctx, msg.topic, msg.payload);
          if (scoped.deliver) s.emit(msg.topic, scoped.payload);
        }
        return;
      }
      io.of('/').to(msg.topic).emit(msg.topic, msg.payload);
    };
    const delay = f?.delayFor() ?? 0;
    if (delay > 0) setTimeout(emit, delay);
    else emit();
  };

  io.of('/').use((socket, next) => {
    if (faults()?.socketRefused()) return next(new Error('unavailable'));
    const auth = (socket.handshake.auth ?? {}) as Record<string, unknown>;
    if (typeof auth.incidentId === 'string' && deps.authorizeIncident) {
      const resolved = deps.authorizeIncident(auth);
      if (!resolved) return next(new Error('unauthorized_incident'));
      socket.data.incident = resolved;
    }
    next();
  });

  io.of('/').on('connection', (socket) => {
    const incidentCtx = socket.data.incident as IncidentSocketAuth | undefined;
    if (incidentCtx) {
      deps.onIncidentConnect?.(incidentCtx, socket.id);
      socket.on('disconnect', () => {
        deps.onIncidentDisconnect?.(incidentCtx, socket.id);
      });
    }

    socket.on(CLIENT_EVENTS.SUBSCRIBE, ({ topic }: { topic: string }) => {
      if (typeof topic !== 'string') return;
      if (
        (topic === INCIDENT_PARTICIPANTS_TOPIC ||
          topic === INCIDENT_ACTIVITY_TOPIC ||
          topic === INCIDENT_OBSERVATIONS_TOPIC ||
          topic === INCIDENT_ANNOTATIONS_TOPIC ||
          topic === INCIDENT_MESSAGES_TOPIC) &&
        !incidentCtx
      ) {
        return;
      }
      if (incidentCtx && deps.canSubscribe && !deps.canSubscribe(incidentCtx, topic)) return;
      socket.join(topic);
      if (topic === INCIDENT_PARTICIPANTS_TOPIC && incidentCtx) {
        const list = deps.getParticipantsForIncident?.(incidentCtx.incidentId);
        if (list) socket.emit(INCIDENT_PARTICIPANTS_TOPIC, list);
        return;
      }
      if (topic === INCIDENT_ACTIVITY_TOPIC && incidentCtx) {
        const list = deps.getActivityForIncident?.(incidentCtx.incidentId);
        if (list) socket.emit(INCIDENT_ACTIVITY_TOPIC, list);
        return;
      }
      if (topic === INCIDENT_OBSERVATIONS_TOPIC && incidentCtx) {
        const list = deps.getObservationsForIncident?.(incidentCtx.incidentId);
        if (list) socket.emit(INCIDENT_OBSERVATIONS_TOPIC, list);
        return;
      }
      if (topic === INCIDENT_ANNOTATIONS_TOPIC && incidentCtx) {
        const list = deps.getAnnotationsForIncident?.(incidentCtx.incidentId);
        if (list) socket.emit(INCIDENT_ANNOTATIONS_TOPIC, list);
        return;
      }
      if (topic === INCIDENT_MESSAGES_TOPIC && incidentCtx) {
        const list = deps.getMessagesForIncident?.(incidentCtx.incidentId);
        if (list) socket.emit(INCIDENT_MESSAGES_TOPIC, list);
        return;
      }
      const last = deps.retained.get(topic);
      if (last !== undefined) {
        if (incidentCtx && (topic === DEVICES_TOPIC || topic === INCIDENT_TOPIC) && deps.scopeTopicForIncident) {
          const scoped = deps.scopeTopicForIncident(incidentCtx, topic, last);
          if (scoped.deliver) socket.emit(topic, scoped.payload);
          return;
        }
        socket.emit(topic, last);
      }
    });

    socket.on(CLIENT_EVENTS.UNSUBSCRIBE, ({ topic }: { topic: string }) => {
      if (typeof topic === 'string') socket.leave(topic);
    });

    socket.on(CLIENT_EVENTS.COMMAND, async (cmd: Command, ack?: (a: CommandAck) => void) => {
      const reply = (a: CommandAck) => ack?.(a);
      if (incidentCtx) {
        return reply({ ok: false, error: 'Incident access does not allow flight commands' });
      }
      if (!cmd || typeof cmd.deviceId !== 'string' || typeof cmd.type !== 'string') {
        return reply({ ok: false, error: 'invalid command' });
      }
      reply(await deps.onCommand(cmd));
    });

    socket.on(PARTICIPANT_RTC_EVENT, (sig: Partial<ParticipantRtcSignal>) => {
      if (!incidentCtx || !sig || sig.incidentId !== incidentCtx.incidentId) return;
      if (typeof sig.toParticipantId !== 'string' || !sig.toParticipantId) return;
      const fromId = incidentCtx.participantId ?? 'owner';
      const out: ParticipantRtcSignal = {
        incidentId: incidentCtx.incidentId,
        fromParticipantId: fromId,
        toParticipantId: sig.toParticipantId,
        kind: sig.kind as ParticipantRtcSignal['kind'],
        ...(sig.sdp ? { sdp: sig.sdp } : {}),
        ...(sig.candidate ? { candidate: sig.candidate } : {}),
      };
      for (const peer of io.of('/').sockets.values()) {
        const peerCtx = peer.data.incident as IncidentSocketAuth | undefined;
        if (!peerCtx || peerCtx.incidentId !== incidentCtx.incidentId) continue;
        const peerPid = peerCtx.participantId ?? 'owner';
        if (peerPid === sig.toParticipantId) {
          peer.emit(PARTICIPANT_RTC_EVENT, out);
        }
      }
    });
  });

  const sim = io.of('/sim');
  sim.use((socket, next) => {
    if (socket.handshake.auth?.secret !== deps.simSharedSecret) return next(new Error('unauthorized'));
    if (faults()?.simRefused()) return next(new Error('unavailable'));
    next();
  });
  sim.on('connection', (socket) => {
    deps.onSimStatus(true);
    socket.on(SIM_EVENTS.PUBLISH, (msg: PublishMessage) => {
      if (msg && typeof msg.topic === 'string') {
        publish(msg);
        deps.onSimPublish?.(msg);
      }
    });
    socket.on('disconnect', () => deps.onSimStatus(sim.sockets.size > 0));
  });

  return {
    io,
    publish,
    kickClients: () => io.of('/').disconnectSockets(true),
    kickSimulator: () => sim.disconnectSockets(true),
    revokeIncidentAccess: (ev: RevocationEvent) => {
      const payload: IncidentRevokedPayload = {
        incidentId: ev.incidentId,
        target: ev.target,
        reason: ev.reason,
        ...(ev.kicked ? { kicked: true } : {}),
        ...(ev.closed ? { closed: true } : {}),
      };
      const revokeParticipants = new Set(ev.participantIds);
      const revokeInvites = new Set(ev.inviteIds);
      for (const socket of io.of('/').sockets.values()) {
        const ctx = socket.data.incident as IncidentSocketAuth | undefined;
        if (!ctx || ctx.incidentId !== ev.incidentId || ctx.role === 'owner') continue;
        const matchParticipant = ctx.participantId ? revokeParticipants.has(ctx.participantId) : false;
        const matchInvite = ctx.inviteId ? revokeInvites.has(ctx.inviteId) : false;
        if (matchParticipant || matchInvite) {
          socket.emit(INCIDENT_REVOKED_EVENT, payload);
          socket.disconnect(true);
        }
      }
    },
    publishToIncident: (incidentId: string, topic: string, payload: unknown) => {
      for (const socket of io.of('/').sockets.values()) {
        const ctx = socket.data.incident as IncidentSocketAuth | undefined;
        if (ctx && ctx.incidentId === incidentId && socket.rooms.has(topic)) {
          socket.emit(topic, payload);
        }
      }
    },
    syncIncidentDevices: (incidentId: string) => {
      const fleet = deps.retained.get(DEVICES_TOPIC);
      for (const socket of io.of('/').sockets.values()) {
        const ctx = socket.data.incident as IncidentSocketAuth | undefined;
        if (!ctx || ctx.incidentId !== incidentId) continue;
        if (deps.canSubscribe) {
          for (const room of [...socket.rooms]) {
            if (parseTopic(room) && !deps.canSubscribe(ctx, room)) {
              socket.leave(room);
            }
          }
        }
        if (fleet !== undefined && socket.rooms.has(DEVICES_TOPIC) && deps.scopeTopicForIncident) {
          const scoped = deps.scopeTopicForIncident(ctx, DEVICES_TOPIC, fleet);
          if (scoped.deliver) socket.emit(DEVICES_TOPIC, scoped.payload);
        }
      }
    },
  };
}
