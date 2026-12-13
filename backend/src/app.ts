import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import {
  DEVICES_TOPIC,
  DOCK_ATTRIBUTES,
  DRONE_ATTRIBUTES,
  INCIDENT_ACTIVITY_TOPIC,
  INCIDENT_ANNOTATIONS_TOPIC,
  INCIDENT_MESSAGES_TOPIC,
  INCIDENT_OBSERVATIONS_TOPIC,
  INCIDENT_PARTICIPANTS_TOPIC,
  INCIDENT_REVOKED_EVENT,
  INCIDENT_TOPIC,
  parseTopic,
  topic,
} from '@cockpit/protocol';
import type { Command, CommandAck, DeviceInfo, Incident, InjectTelemetryRequest, PublishMessage } from '@cockpit/protocol';
import { controlRouter } from './control/router.js';
import { FaultController } from './control/faults.js';
import { SimClient } from './control/sim-client.js';
import { VideoController } from './control/video.js';
import { IncidentManager } from './incidents/manager.js';
import { incidentsRouter } from './incidents/router.js';
import { RetainedStore } from './socket/retained.js';
import { attachSocket } from './socket/server.js';
import { TrackHistoryStore } from './socket/tracks.js';
import { bugRegistry } from './bugs.js';

export interface AppOptions {
  simSharedSecret: string;
  simUrl: string;
  corsOrigin: string[];
  orgId: string;
  videoApiUrl: string;
  videoRtspInternal: string;
  videoWhepPublicUrl: string;
  videoSampleFiles: string[];
}

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp(opts: AppOptions) {
  const app = express();
  const httpServer = createServer(app);
  const retained = new RetainedStore();
  const tracks = new TrackHistoryStore();
  const sim = new SimClient(opts.simUrl);
  const startedAt = Date.now();
  let simConnected = false;
  let faults: FaultController | undefined;
  let incidents: IncidentManager | undefined;
  let participantSimTimer: ReturnType<typeof setInterval> | null = null;
  const discoveredAttrs = new Map<string, Set<string>>();

  const enrichDevices = (list: DeviceInfo[]): DeviceInfo[] =>
    list.map((d) => {
      const base = d.type === 'drone' ? DRONE_ATTRIBUTES : DOCK_ATTRIBUTES;
      const merged = Array.from(
        new Set([...base, ...(d.telemetryAttributes ?? []), ...(discoveredAttrs.get(d.id) ?? [])]),
      );
      return { ...d, telemetryAttributes: merged };
    });

  let hubRef: ReturnType<typeof attachSocket> | null = null;

  const recordDiscoveredAttribute = (t: string): void => {
    const parsed = parseTopic(t);
    if (!parsed || !parsed.attribute || parsed.attribute === 'alerts') return;
    const baseAttrs: readonly string[] = [...DRONE_ATTRIBUTES, ...DOCK_ATTRIBUTES];
    if (baseAttrs.includes(parsed.attribute)) return;
    let set = discoveredAttrs.get(parsed.deviceId);
    if (!set) {
      set = new Set<string>();
      discoveredAttrs.set(parsed.deviceId, set);
    }
    if (set.has(parsed.attribute)) return;
    set.add(parsed.attribute);
    const fleet = retained.get(DEVICES_TOPIC);
    if (Array.isArray(fleet) && hubRef) {
      hubRef.publish({ topic: DEVICES_TOPIC, payload: enrichDevices(fleet as DeviceInfo[]) });
    }
  };

  const stopParticipantSim = () => {
    if (participantSimTimer) {
      clearInterval(participantSimTimer);
      participantSimTimer = null;
    }
  };

  const allowedDeviceIdsForIncident = (inc: Incident): Set<string> => {
    const allowed = new Set(inc.droneIds);
    const fleet = retained.get(DEVICES_TOPIC);
    if (Array.isArray(fleet)) {
      for (const d of fleet as DeviceInfo[]) {
        if (d.type === 'dock' && d.droneId && allowed.has(d.droneId)) allowed.add(d.id);
        if (d.type === 'drone' && d.dockId && allowed.has(d.dockId)) allowed.add(d.dockId);
      }
    }
    return allowed;
  };

  const hub = attachSocket(httpServer, {
    simSharedSecret: opts.simSharedSecret,
    corsOrigin: opts.corsOrigin,
    retained,
    onCommand: async (cmd: Command): Promise<CommandAck> => {
      try {
        return await sim.command(cmd);
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
    onSimStatus: (connected) => {
      simConnected = connected;
      incidents?.recordSimConnectionChange(connected);
    },
    faults: () => faults,
    authorizeIncident: (auth) => {
      if (!incidents) return null;
      return incidents.resolveSocketAuth(auth);
    },
    canSubscribe: (ctx, t) => {
      if (
        t === DEVICES_TOPIC ||
        t === INCIDENT_TOPIC ||
        t === INCIDENT_PARTICIPANTS_TOPIC ||
        t === INCIDENT_ACTIVITY_TOPIC ||
        t === INCIDENT_OBSERVATIONS_TOPIC ||
        t === INCIDENT_ANNOTATIONS_TOPIC ||
        t === INCIDENT_MESSAGES_TOPIC
      ) {
        return true;
      }
      const parsed = parseTopic(t);
      if (!parsed) return false;
      const inc = incidents?.getById(ctx.incidentId);
      if (!inc) return false;
      return allowedDeviceIdsForIncident(inc).has(parsed.deviceId);
    },
    scopeTopicForIncident: (ctx, t, payload) => {
      if (t === DEVICES_TOPIC && Array.isArray(payload)) {
        if (bugRegistry.has('scope_leak')) {
          return { deliver: true, payload };
        }
        const inc = incidents?.getById(ctx.incidentId);
        if (!inc) return { deliver: true, payload: [] };
        const allowed = allowedDeviceIdsForIncident(inc);
        return {
          deliver: true,
          payload: (payload as DeviceInfo[]).filter((d) => allowed.has(d.id)),
        };
      }
      if (t === INCIDENT_TOPIC) {
        if (!payload || typeof payload !== 'object') return { deliver: false };
        return (payload as Incident).id === ctx.incidentId
          ? { deliver: true, payload }
          : { deliver: false };
      }
      return { deliver: true, payload };
    },
    onIncidentConnect: (ctx, socketId) => {
      if (ctx.participantId) incidents?.setParticipantConnected(ctx.incidentId, ctx.participantId, socketId, true);
    },
    onIncidentDisconnect: (ctx, socketId) => {
      if (ctx.participantId) incidents?.setParticipantConnected(ctx.incidentId, ctx.participantId, socketId, false);
    },
    transformPublish: (msg: PublishMessage): PublishMessage => {
      if (msg.topic === DEVICES_TOPIC && Array.isArray(msg.payload)) {
        return { ...msg, payload: enrichDevices(msg.payload as DeviceInfo[]) };
      }
      return msg;
    },
    onSimPublish: (msg) => {
      recordDiscoveredAttribute(msg.topic);
      tracks.record(msg.topic, msg.payload);
      incidents?.recordTelemetry(msg.topic, msg.payload);
    },
    getParticipantsForIncident: (incidentId) => incidents?.getParticipantsInternal(incidentId),
    getActivityForIncident: (incidentId) => incidents?.getActivityInternal(incidentId),
    getObservationsForIncident: (incidentId) => incidents?.getObservationsInternal(incidentId),
    getAnnotationsForIncident: (incidentId) => incidents?.getAnnotationsInternal(incidentId),
    getMessagesForIncident: (incidentId) => incidents?.getMessagesInternal(incidentId),
  });
  hubRef = hub;

  const video = new VideoController({
    apiUrl: opts.videoApiUrl,
    rtspInternal: opts.videoRtspInternal,
    whepPublicUrl: opts.videoWhepPublicUrl,
    sampleFiles: opts.videoSampleFiles,
    orgId: opts.orgId,
    publish: hub.publish,
  });

  faults = new FaultController({
    kickClients: hub.kickClients,
    kickSimulator: hub.kickSimulator,
    video,
    droneIds: async () => (await sim.devices()).filter((d) => d.type === 'drone').map((d) => d.id),
  });

  incidents = new IncidentManager(
    (incident) => {
      if (incident.status === 'closed') stopParticipantSim();
      hub.publish({ topic: INCIDENT_TOPIC, payload: incident });
      hub.syncIncidentDevices(incident.id);
    },
    (ev) => {
      hub.revokeIncidentAccess(ev);
    },
    (incidentId, participants) => {
      hub.publishToIncident(incidentId, INCIDENT_PARTICIPANTS_TOPIC, participants);
    },
    (incidentId, activityEvent) => {
      hub.publishToIncident(incidentId, INCIDENT_ACTIVITY_TOPIC, activityEvent);
    },
    (incidentId, observation) => {
      hub.publishToIncident(incidentId, INCIDENT_OBSERVATIONS_TOPIC, observation);
    },
    (incidentId, annotations) => {
      hub.publishToIncident(incidentId, INCIDENT_ANNOTATIONS_TOPIC, annotations);
    },
    (incidentId, message) => {
      hub.publishToIncident(incidentId, INCIDENT_MESSAGES_TOPIC, message);
    },
  );

  const watchdogTimer = setInterval(() => {
    incidents?.checkActiveHealthAndStationary();
  }, 2000);
  watchdogTimer.unref();

  app.use(cors({ origin: opts.corsOrigin.includes('*') ? '*' : opts.corsOrigin }));
  app.use('/api/incidents/:id/observations', express.json({ limit: '12mb' }));
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.method !== 'GET') console.log(`[backend] ${req.method} ${req.path} from ${req.ip} ua=${(req.get('user-agent') ?? '').slice(0, 40)} ref=${req.get('referer') ?? '-'}`);
    next();
  });

  app.get('/api/health', async (_req, res) => {
    res.json({
      status: 'ok',
      simulator: simConnected ? 'connected' : 'disconnected',
      video: (await video.isUp()) ? 'up' : 'down',
      uptime: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  app.get('/api/devices', async (req, res) => {
    if (
      !bugRegistry.has('scope_leak') &&
      (req.header('x-participant-token') ||
        req.header('x-invite-token') ||
        (typeof req.query.token === 'string' && req.query.token.length > 0))
    ) {
      return res.status(403).json({ error: 'Incident access cannot list operator fleet devices' });
    }
    try {
      const devices = enrichDevices(await sim.devices());
      res.json({ devices, orgId: opts.orgId, serverTime: Date.now() });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  app.get('/api/tracks', (req, res) => {
    const incidentId = typeof req.query.incidentId === 'string' ? req.query.incidentId : undefined;
    const participantToken = req.header('x-participant-token') ?? undefined;
    const inviteToken =
      typeof req.query.token === 'string'
        ? req.query.token
        : (req.header('x-invite-token') ?? undefined);
    const ownerToken = req.header('x-owner-token') ?? undefined;

    if (participantToken || inviteToken) {
      if (!incidentId) {
        return res.status(403).json({ error: 'Incident access is limited to its assigned incident only' });
      }
      const resolved = incidents?.resolveSocketAuth({ incidentId, participantToken, inviteToken, ownerToken });
      if (!resolved) {
        return res.status(403).json({ error: 'Invalid or expired access for this incident' });
      }
    }

    if (incidentId) {
      const inc = incidents?.getById(incidentId);
      if (!inc) return res.status(404).json({ error: 'Incident not found' });
      return res.json(tracks.getTracks(new Set(inc.droneIds)));
    }
    const deviceIdsRaw = typeof req.query.deviceIds === 'string' ? req.query.deviceIds : undefined;
    if (deviceIdsRaw) {
      const ids = new Set(
        deviceIdsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
      return res.json(tracks.getTracks(ids));
    }
    return res.json(tracks.getTracks());
  });

  const participantSim = {
    status: () => ({
      running: participantSimTimer !== null,
      ...(incidents?.getActiveParticipantsSummary() ?? {
        incidentId: null,
        incidentTitle: null,
        participants: [],
      }),
    }),
    setRunning: (running: boolean) => {
      stopParticipantSim();
      if (running) {
        incidents?.stepParticipantSimulation();
        participantSimTimer = setInterval(() => {
          const res = incidents?.stepParticipantSimulation();
          if (!res?.hasActiveIncident) stopParticipantSim();
        }, 2000);
      }
      return {
        running: participantSimTimer !== null,
        ...(incidents?.getActiveParticipantsSummary() ?? {
          incidentId: null,
          incidentTitle: null,
          participants: [],
        }),
      };
    },
  };

  app.use(
    '/api/control',
    controlRouter(
      sim,
      video,
      faults,
      () => {
        discoveredAttrs.clear();
        tracks.clear();
        stopParticipantSim();
      },
      participantSim,
      (req: InjectTelemetryRequest) => {
        const t = topic(opts.orgId, req.deviceId, req.attribute);
        recordDiscoveredAttribute(t);
        hub.publish({ topic: t, payload: req.payload });
        tracks.record(t, req.payload);
        incidents?.recordTelemetry(t, req.payload);
        return t;
      },
      (source, event, details) => {
        incidents?.recordSimulatorEvent(source, event, details);
      },
    ),
  );
  app.use('/api/incidents', incidentsRouter(incidents));

  app.get('/api/__bug_switch', (_req, res) => {
    res.json({ bugs: bugRegistry.list() });
  });

  app.post('/api/__bug_switch', (req, res) => {
    const body = (req.body ?? {}) as {
      bugs?: string[];
      enable?: string;
      disable?: string;
      reset?: boolean;
    };
    if (body.reset) bugRegistry.clear();
    if (Array.isArray(body.bugs)) bugRegistry.setAll(body.bugs);
    if (typeof body.enable === 'string') bugRegistry.enable(body.enable);
    if (typeof body.disable === 'string') bugRegistry.disable(body.disable);
    const active = bugRegistry.list();
    hub.io.of('/').emit('debug:bugs', { bugs: active });
    res.json({ bugs: active });
  });

  app.get('/dashboard', (_req, res) => res.sendFile(join(publicDir, 'dashboard.html')));
  app.use('/dashboard', express.static(publicDir));
  app.get('/', (_req, res) => res.redirect('/dashboard'));

  return { app, httpServer, io: hub.io, publish: hub.publish, sim, video, retained, tracks, faults, incidents };
}
