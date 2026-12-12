import { Router } from 'express';
import { FAULT_KINDS } from '@cockpit/protocol';
import type {
  AddDroneRequest,
  Command,
  FaultKind,
  FaultRequest,
  InjectTelemetryRequest,
  SimControl,
  VideoControl,
} from '@cockpit/protocol';
import type { FaultController } from './faults.js';
import type { SimClient } from './sim-client.js';
import type { VideoController } from './video.js';

export interface ParticipantSimControl {
  status: () => {
    running: boolean;
    incidentId: string | null;
    incidentTitle: string | null;
    participants: unknown[];
  };
  setRunning: (running: boolean) => {
    running: boolean;
    incidentId: string | null;
    incidentTitle: string | null;
    participants: unknown[];
  };
}

export function controlRouter(
  sim: SimClient,
  video: VideoController,
  faults: FaultController,
  onSimReset?: () => void,
  participantSim?: ParticipantSimControl,
  onInjectTelemetry?: (req: InjectTelemetryRequest) => string,
  onControlEvent?: (source: string, event: string, details?: string) => void,
): Router {
  const r = Router();

  const proxy = async (res: import('express').Response, fn: () => Promise<unknown>) => {
    try {
      res.json(await fn());
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  };

  r.get('/state', (_req, res) => proxy(res, () => sim.state()));

  r.get('/participant-sim', (_req, res) => {
    if (!participantSim) {
      return res.json({ running: false, incidentId: null, incidentTitle: null, participants: [] });
    }
    return res.json(participantSim.status());
  });

  r.post('/participant-sim', (req, res) => {
    const action = (req.body as { action?: string } | undefined)?.action;
    if (action !== 'start' && action !== 'stop') {
      return res.status(400).json({ error: 'action must be start or stop' });
    }
    if (!participantSim) {
      return res.status(503).json({ error: 'participant simulation unavailable' });
    }
    const out = participantSim.setRunning(action === 'start');
    onControlEvent?.('Control Panel', action === 'start' ? 'Started participant auto-move sim' : 'Stopped participant auto-move sim');
    return res.json(out);
  });

  r.post('/sim', (req, res) => {
    const body = req.body as SimControl;
    if (!['start', 'stop', 'reset'].includes(body?.action)) {
      return res.status(400).json({ error: 'action must be start, stop or reset' });
    }
    return proxy(res, async () => {
      const result = await sim.control(body);
      if (body.action === 'reset') onSimReset?.();
      onControlEvent?.(
        'Simulator',
        `Simulator ${body.action}`,
        body.speed !== undefined ? `Speed: ${body.speed}x` : undefined,
      );
      return result;
    });
  });

  r.post('/command', (req, res) => {
    const body = req.body as Command;
    if (
      typeof body?.deviceId !== 'string' ||
      !['takeoff', 'land', 'rth_confirm', 'rth_continue'].includes(body?.type)
    ) {
      return res.status(400).json({ error: 'deviceId and valid command type are required' });
    }
    return proxy(res, async () => {
      const result = await sim.command(body);
      onControlEvent?.('Control Command', `${body.deviceId}: ${body.type}`, result.ok ? 'Accepted' : result.error);
      return result;
    });
  });

  r.post('/drones', (req, res) => {
    const body = (req.body ?? {}) as AddDroneRequest;
    return proxy(res, async () => {
      const result = await sim.addDrone(body);
      onControlEvent?.('Simulator', 'Added simulated drone', body.name ? `Name: ${body.name}` : undefined);
      return result;
    });
  });

  r.delete('/drones/:id', (req, res) =>
    proxy(res, async () => {
      await video.stop(req.params.id).catch(() => undefined);
      const result = await sim.removeDrone(req.params.id);
      onControlEvent?.('Simulator', `Removed drone ${req.params.id}`);
      return result;
    })
  );

  r.post('/video', async (req, res) => {
    const body = req.body as VideoControl;
    if (!['start', 'stop'].includes(body?.action)) {
      return res.status(400).json({ error: 'action must be start or stop' });
    }
    try {
      const devices = await sim.devices();
      const targets = devices
        .filter((d) => d.type === 'drone')
        .filter((d) => !body.deviceId || d.id === body.deviceId);
      if (targets.length === 0) return res.status(404).json({ error: 'no such drone' });
      for (const d of targets) {
        if (body.action === 'start') await video.start(d.id);
        else await video.stop(d.id);
      }
      onControlEvent?.(
        'Control Panel',
        `Video ${body.action}`,
        `Devices: ${targets.map((d) => d.id).join(', ')}`,
      );
      res.json({ ok: true, devices: targets.map((d) => ({ id: d.id, enabled: video.isEnabled(d.id) })) });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  r.get('/fault', (_req, res) => res.json({ faults: faults.list() }));

  r.post('/fault', async (req, res) => {
    const body = req.body as FaultRequest;
    if (!FAULT_KINDS.includes(body?.kind)) {
      return res.status(400).json({ error: `kind must be one of ${FAULT_KINDS.join(', ')}` });
    }
    try {
      const active = await faults.apply(body);
      onControlEvent?.(
        'Fault Injector',
        `Injected fault: ${body.kind}`,
        [body.deviceId ? `Device: ${body.deviceId}` : 'All', body.seconds ? `${body.seconds}s` : '', body.value !== undefined ? `Val: ${body.value}` : '']
          .filter(Boolean)
          .join(' · '),
      );
      res.json({ faults: active });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  r.delete('/fault', async (_req, res) => {
    const active = await faults.clear();
    onControlEvent?.('Fault Injector', 'Cleared all active faults');
    res.json({ faults: active });
  });
  r.delete('/fault/:kind', async (req, res) => {
    const kind = req.params.kind as FaultKind;
    if (!FAULT_KINDS.includes(kind)) return res.status(400).json({ error: 'unknown fault kind' });
    const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId : undefined;
    const active = await faults.clear(kind, deviceId);
    onControlEvent?.('Fault Injector', `Cleared fault: ${kind}`, deviceId ? `Device: ${deviceId}` : undefined);
    res.json({ faults: active });
  });

  r.post('/telemetry', (req, res) => {
    const body = req.body as Partial<InjectTelemetryRequest> | undefined;
    const deviceId = typeof body?.deviceId === 'string' ? body.deviceId.trim() : '';
    const attribute = typeof body?.attribute === 'string' ? body.attribute.trim() : '';
    if (!deviceId || !/^[a-zA-Z0-9_-]{1,48}$/.test(attribute) || body?.payload === undefined) {
      return res.status(400).json({ error: 'deviceId, valid attribute, and payload are required' });
    }
    if (!onInjectTelemetry) {
      return res.status(503).json({ error: 'telemetry injection unavailable' });
    }
    const publishedTopic = onInjectTelemetry({ deviceId, attribute, payload: body.payload });
    onControlEvent?.('Control Panel', `Injected telemetry: ${deviceId} / ${attribute}`);
    return res.json({ ok: true, topic: publishedTopic });
  });

  return r;
}
