import { Router, type Request, type Response } from 'express';
import type {
  CreateAnnotationRequest,
  CreateChatMessageRequest,
  CreateIncidentRequest,
  CreateObservationRequest,
  InviteRoleTarget,
  JoinIncidentRequest,
  KickParticipantRequest,
  LeaveIncidentRequest,
  RotateInviteTarget,
  SetParticipantReadOnlyRequest,
  UpdateAnnotationRequest,
  UpdateIncidentRequest,
  UpdateLiveStreamRequest,
} from '@cockpit/protocol';
import { IncidentError, type IncidentManager } from './manager.js';

function handleError(res: Response, err: unknown): void {
  if (err instanceof IncidentError) {
    res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    return;
  }
  res.status(500).json({ error: (err as Error).message });
}

function readAuthCreds(req: Request): { ownerToken?: string; participantToken?: string } {
  return {
    ownerToken: req.header('x-owner-token') ?? undefined,
    participantToken: req.header('x-participant-token') ?? undefined,
  };
}

function hasIncidentParticipantCredential(req: Request): boolean {
  return Boolean(
    req.header('x-participant-token') ||
      req.header('x-invite-token') ||
      (typeof req.query.token === 'string' && req.query.token.length > 0),
  );
}

export function incidentsRouter(manager: IncidentManager): Router {
  const r = Router();

  r.get('/', (req, res) => {
    if (hasIncidentParticipantCredential(req)) {
      return res.status(403).json({ error: 'Incident access cannot view operator active incident status' });
    }
    const active = manager.getActive();
    const ownerToken = req.header('x-owner-token') ?? undefined;
    const invites = manager.tryGetActiveInvites(ownerToken);
    res.json({ active, serverTime: Date.now(), ...(invites ? { invites } : {}) });
  });

  r.get('/history', (req, res) => {
    if (hasIncidentParticipantCredential(req)) {
      return res.status(403).json({ error: 'Incident access cannot view operator incident history' });
    }
    res.json({ history: manager.listClosedHistory() });
  });

  r.get('/:id', (req, res) => {
    try {
      const token =
        typeof req.query.token === 'string'
          ? req.query.token
          : (req.header('x-invite-token') ?? undefined);
      const clientId =
        typeof req.query.clientId === 'string'
          ? req.query.clientId
          : (req.header('x-client-id') ?? undefined);
      const { ownerToken, participantToken } = readAuthCreds(req);
      const access = manager.resolveAccess(req.params.id, { token, ownerToken, participantToken, clientId });
      res.json({ ...access, serverTime: Date.now() });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/', (req, res) => {
    try {
      const result = manager.create((req.body ?? {}) as CreateIncidentRequest);
      res.status(201).json(result);
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/join', (req, res) => {
    try {
      const result = manager.join(req.params.id, (req.body ?? {}) as JoinIncidentRequest);
      res.status(201).json({ ...result, serverTime: Date.now() });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/leave', (req, res) => {
    try {
      const participantToken = req.header('x-participant-token') ?? undefined;
      const cascade = Boolean((req.body as LeaveIncidentRequest | undefined)?.cascade);
      const participants = manager.leave(req.params.id, participantToken, cascade);
      res.json({ participants });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.patch('/:id', (req, res) => {
    try {
      const ownerToken = req.header('x-owner-token') ?? undefined;
      const incident = manager.update(req.params.id, ownerToken, (req.body ?? {}) as UpdateIncidentRequest);
      res.json({ incident });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/end', (req, res) => {
    try {
      const ownerToken = req.header('x-owner-token') ?? undefined;
      const incident = manager.end(req.params.id, ownerToken);
      res.json({ incident });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.get('/:id/invites', (req, res) => {
    try {
      const invites = manager.getInvites(req.params.id, readAuthCreds(req));
      res.json({ invites });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/invites/rotate', (req, res) => {
    try {
      const target = ((req.body as { target?: RotateInviteTarget } | undefined)?.target ?? 'all') as RotateInviteTarget;
      const invites = manager.rotateInvites(req.params.id, readAuthCreds(req), target);
      res.json({ invites });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/invites/:target', (req, res) => {
    try {
      const invites = manager.createInvite(
        req.params.id,
        readAuthCreds(req),
        req.params.target as InviteRoleTarget,
      );
      res.json({ invites });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.delete('/:id/invites/:target', (req, res) => {
    try {
      const invites = manager.deleteInvite(
        req.params.id,
        readAuthCreds(req),
        req.params.target as RotateInviteTarget,
      );
      res.json({ invites });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.get('/:id/participants', (req, res) => {
    try {
      const participants = manager.getParticipants(req.params.id, readAuthCreds(req));
      res.json({ participants });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.get('/:id/activity', (req, res) => {
    try {
      const activity = manager.getActivity(req.params.id, readAuthCreds(req));
      res.json({ activity });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/location', (req, res) => {
    try {
      const participants = manager.updateParticipantLocation(
        req.params.id,
        readAuthCreds(req),
        req.body ?? {},
      );
      res.json({ participants });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.delete('/:id/location', (req, res) => {
    try {
      const participants = manager.stopParticipantLocation(req.params.id, readAuthCreds(req));
      res.json({ participants });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/live-stream', (req, res) => {
    try {
      const participants = manager.setParticipantLiveStream(
        req.params.id,
        readAuthCreds(req),
        (req.body ?? {}) as UpdateLiveStreamRequest,
      );
      res.json({ participants });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.get('/:id/log', (req, res) => {
    try {
      const { ownerToken, participantToken } = readAuthCreds(req);
      const inviteToken =
        typeof req.query.token === 'string'
          ? req.query.token
          : (req.header('x-invite-token') ?? undefined);
      const report = manager.getLogReport(req.params.id, { ownerToken, participantToken, inviteToken });
      res.json(report);
    } catch (err) {
      handleError(res, err);
    }
  });

  r.get('/:id/brief', (req, res) => {
    try {
      const brief = manager.getBrief(req.params.id, readAuthCreds(req));
      res.json(brief);
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/participants/:participantId/read-only', (req, res) => {
    try {
      const body = (req.body ?? {}) as Partial<SetParticipantReadOnlyRequest>;
      const participants = manager.setParticipantReadOnly(
        req.params.id,
        readAuthCreds(req),
        req.params.participantId,
        Boolean(body.readOnly),
      );
      res.json({ participants });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/participants/:participantId/kick', (req, res) => {
    try {
      const body = req.body as KickParticipantRequest | undefined;
      const cascade = body?.cascade !== undefined ? Boolean(body.cascade) : true;
      const participants = manager.kickParticipant(
        req.params.id,
        readAuthCreds(req),
        req.params.participantId,
        cascade,
      );
      res.json({ participants });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.get('/:id/observations', (req, res) => {
    try {
      const observations = manager.getObservations(req.params.id, readAuthCreds(req));
      res.json({ observations });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/observations', (req, res) => {
    try {
      const observation = manager.addObservation(
        req.params.id,
        readAuthCreds(req),
        (req.body ?? {}) as CreateObservationRequest,
      );
      res.status(201).json({ observation });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.get('/:id/observations/media/:mediaId', (req, res) => {
    try {
      const headerCreds = readAuthCreds(req);
      const ownerToken =
        headerCreds.ownerToken ??
        (typeof req.query.ownerToken === 'string' ? req.query.ownerToken : undefined);
      const participantToken =
        headerCreds.participantToken ??
        (typeof req.query.participantToken === 'string' ? req.query.participantToken : undefined);
      const inviteToken =
        typeof req.query.token === 'string'
          ? req.query.token
          : (req.header('x-invite-token') ?? undefined);
      const blob = manager.getObservationMedia(req.params.id, req.params.mediaId, {
        ownerToken,
        participantToken,
        inviteToken,
      });
      res.setHeader('Content-Type', blob.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(blob.buffer);
    } catch (err) {
      handleError(res, err);
    }
  });

  r.get('/:id/annotations', (req, res) => {
    try {
      const annotations = manager.getAnnotations(req.params.id, readAuthCreds(req));
      res.json({ annotations });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/annotations', (req, res) => {
    try {
      const annotation = manager.createAnnotation(
        req.params.id,
        readAuthCreds(req),
        (req.body ?? {}) as CreateAnnotationRequest,
      );
      res.status(201).json({ annotation });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.patch('/:id/annotations/:annId', (req, res) => {
    try {
      const annotation = manager.updateAnnotation(
        req.params.id,
        readAuthCreds(req),
        req.params.annId,
        (req.body ?? {}) as UpdateAnnotationRequest,
      );
      res.json({ annotation });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.delete('/:id/annotations/:annId', (req, res) => {
    try {
      const annotations = manager.deleteAnnotation(req.params.id, readAuthCreds(req), req.params.annId);
      res.json({ annotations });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.get('/:id/messages', (req, res) => {
    try {
      const messages = manager.getMessages(req.params.id, readAuthCreds(req));
      res.json({ messages });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/messages', (req, res) => {
    try {
      const message = manager.createMessage(
        req.params.id,
        readAuthCreds(req),
        (req.body ?? {}) as CreateChatMessageRequest,
      );
      res.status(201).json({ message });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/messages/:msgId/ack', (req, res) => {
    try {
      const message = manager.acknowledgeMessage(req.params.id, readAuthCreds(req), req.params.msgId);
      res.json({ message });
    } catch (err) {
      handleError(res, err);
    }
  });

  r.post('/:id/client-event', (req, res) => {
    try {
      manager.reportClientEvent(req.params.id, readAuthCreds(req), (req.body ?? {}) as Record<string, unknown>);
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  });

  return r;
}
