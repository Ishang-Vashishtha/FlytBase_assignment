import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as ioc } from 'socket.io-client';
import {
  CLIENT_EVENTS,
  INCIDENT_ACTIVITY_TOPIC,
  INCIDENT_OBSERVATIONS_TOPIC,
  INCIDENT_PARTICIPANTS_TOPIC,
  INCIDENT_REVOKED_EVENT,
  INCIDENT_TOPIC,
  topic,
} from '@cockpit/protocol';
import { createApp } from '../src/app';
import { bugRegistry } from '../src/bugs';

let app: ReturnType<typeof createApp>;
let baseUrl = '';

beforeEach(async () => {
  bugRegistry.clear();
  app = createApp({
    simSharedSecret: 'sim-secret',
    simUrl: 'http://127.0.0.1:1',
    corsOrigin: ['*'],
    orgId: 'flytbase',
    videoApiUrl: 'http://127.0.0.1:1',
    videoRtspInternal: 'rtsp://localhost:8554',
    videoWhepPublicUrl: 'http://localhost:8889',
    videoSampleFiles: ['/samples/sample-1.mp4'],
  });
  await new Promise<void>((r) => app.httpServer.listen(0, r));
  const addr = app.httpServer.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterEach(() => {
  bugRegistry.clear();
  app.io.close();
  app.httpServer.close();
});

const POINT_LOC = { kind: 'point', points: [{ latitude: 18.5204, longitude: 73.8567 }] };
const POLY_LOC = {
  kind: 'polygon',
  points: [
    { latitude: 18.52, longitude: 73.85 },
    { latitude: 18.521, longitude: 73.852 },
    { latitude: 18.519, longitude: 73.853 },
  ],
};

describe('incidents API (FR-1.1 & FR-1.2)', () => {
  it('creates an incident with dual invite tokens and publishes over socket', async () => {
    const client = ioc(baseUrl, { transports: ['websocket'], reconnection: false });
    await new Promise<void>((r) => client.on('connect', () => r()));
    client.emit('Subscribe', { topic: INCIDENT_TOPIC });
    const received = new Promise<Record<string, unknown>>((r) => client.once(INCIDENT_TOPIC, r));

    const res = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Warehouse Fire', location: POLY_LOC, droneIds: ['drone-1', 'drone-2'] });

    expect(res.status).toBe(201);
    expect(res.body.ownerToken).toBeTruthy();
    expect(res.body.invites.responderToken).toBeTruthy();
    expect(res.body.invites.observerToken).toBeTruthy();
    expect(res.body.invites.responderToken).not.toBe(res.body.invites.observerToken);
    expect(res.body.incident).toMatchObject({
      title: 'Warehouse Fire',
      status: 'active',
      droneIds: ['drone-1', 'drone-2'],
      ownerName: 'Incident Owner',
      location: POLY_LOC,
    });
    expect(await received).toMatchObject({ id: res.body.incident.id, title: 'Warehouse Fire' });

    const publicActive = await request(app.app).get('/api/incidents');
    expect(publicActive.status).toBe(200);
    expect(publicActive.body.active.id).toBe(res.body.incident.id);
    expect(publicActive.body.invites).toBeUndefined();

    const ownerActive = await request(app.app)
      .get('/api/incidents')
      .set('x-owner-token', res.body.ownerToken);
    expect(ownerActive.status).toBe(200);
    expect(ownerActive.body.invites.responderToken).toBe(res.body.invites.responderToken);

    client.close();
  });

  it('validates essential fields at creation and enforces single active incident', async () => {
    expect((await request(app.app).post('/api/incidents').send({ title: ' ', location: POINT_LOC, droneIds: [] })).status).toBe(400);
    expect(
      (
        await request(app.app)
          .post('/api/incidents')
          .send({
            title: 'Test',
            location: { kind: 'polygon', points: [{ latitude: 18.5, longitude: 73.8 }] },
            droneIds: [],
          })
      ).status,
    ).toBe(400);

    const first = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Incident 1', location: POINT_LOC, droneIds: ['drone-1'] });
    expect(first.status).toBe(201);

    const second = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Incident 2', location: POINT_LOC, droneIds: ['drone-2'] });
    expect(second.status).toBe(409);
  });

  it('allows only the owner to edit extra info and drone assignment while active', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Chemical Leak', location: POINT_LOC, droneIds: ['drone-1'] });
    const { id } = created.body.incident;
    const { ownerToken } = created.body;

    const unauthorized = await request(app.app)
      .patch(`/api/incidents/${id}`)
      .set('x-owner-token', 'wrong-token')
      .send({ severity: 'critical' });
    expect(unauthorized.status).toBe(403);

    const updated = await request(app.app)
      .patch(`/api/incidents/${id}`)
      .set('x-owner-token', ownerToken)
      .send({
        category: 'fire',
        severity: 'high',
        description: 'Solvent drum near north gate',
        ownerName: 'Ops Lead',
        droneIds: ['drone-1', 'drone-3'],
        location: POLY_LOC,
      });

    expect(updated.status).toBe(200);
    expect(updated.body.incident).toMatchObject({
      category: 'fire',
      severity: 'high',
      description: 'Solvent drum near north gate',
      ownerName: 'Ops Lead',
      droneIds: ['drone-1', 'drone-3'],
      location: POLY_LOC,
    });
  });

  it('gates incident room by responder/observer tokens and kicks everyone on rotation', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Substation Flood', location: POINT_LOC, droneIds: ['drone-1'] });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    // Without token or with wrong token -> 403
    expect((await request(app.app).get(`/api/incidents/${id}`)).status).toBe(403);
    expect((await request(app.app).get(`/api/incidents/${id}?token=bad`)).status).toBe(403);

    // Responder & observer tokens resolve distinct roles
    const respGet = await request(app.app).get(`/api/incidents/${id}?token=${invites.responderToken}`);
    expect(respGet.status).toBe(200);
    expect(respGet.body.role).toBe('responder');

    const obsGet = await request(app.app).get(`/api/incidents/${id}?token=${invites.observerToken}`);
    expect(obsGet.status).toBe(200);
    expect(obsGet.body.role).toBe('observer');

    // Connect responder, observer, and owner sockets
    const respSock = ioc(baseUrl, {
      auth: { 'org-id': 'flytbase', incidentId: id, inviteToken: invites.responderToken },
      transports: ['websocket'],
      reconnection: false,
    });
    const obsSock = ioc(baseUrl, {
      auth: { 'org-id': 'flytbase', incidentId: id, inviteToken: invites.observerToken },
      transports: ['websocket'],
      reconnection: false,
    });
    const ownerSock = ioc(baseUrl, {
      auth: { 'org-id': 'flytbase', incidentId: id, ownerToken },
      transports: ['websocket'],
      reconnection: false,
    });

    await Promise.all([
      new Promise<void>((r) => respSock.on('connect', () => r())),
      new Promise<void>((r) => obsSock.on('connect', () => r())),
      new Promise<void>((r) => ownerSock.on('connect', () => r())),
    ]);

    // Verify socket subscription isolation: assigned drone-1 allowed, unassigned drone-2 blocked
    const sim = ioc(`${baseUrl}/sim`, {
      auth: { secret: 'sim-secret' },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise<void>((r) => sim.on('connect', () => r()));

    const t1 = topic('flytbase', 'drone-1', 'battery');
    const t2 = topic('flytbase', 'drone-2', 'battery');
    let gotUnassigned = false;
    const gotAssigned = new Promise<unknown>((r) => respSock.once(t1, r));
    respSock.on(t2, () => {
      gotUnassigned = true;
    });
    respSock.emit('Subscribe', { topic: t1 });
    respSock.emit('Subscribe', { topic: t2 });
    await new Promise((r) => setTimeout(r, 30));
    sim.emit('publish', { topic: t1, payload: { percent: 91 } });
    sim.emit('publish', { topic: t2, payload: { percent: 50 } });
    expect(await gotAssigned).toEqual({ percent: 91 });
    await new Promise((r) => setTimeout(r, 30));
    expect(gotUnassigned).toBe(false);

    // Rotate all invites -> responder and observer get revoked & disconnected; owner stays connected
    const respRevoked = new Promise<unknown>((r) => respSock.once(INCIDENT_REVOKED_EVENT, r));
    const obsRevoked = new Promise<unknown>((r) => obsSock.once(INCIDENT_REVOKED_EVENT, r));
    const respDisc = new Promise<void>((r) => respSock.on('disconnect', () => r()));
    const obsDisc = new Promise<void>((r) => obsSock.on('disconnect', () => r()));

    const rotRes = await request(app.app)
      .post(`/api/incidents/${id}/invites/rotate`)
      .set('x-owner-token', ownerToken)
      .send({ target: 'all' });

    expect(rotRes.status).toBe(200);
    expect(rotRes.body.invites.responderToken).not.toBe(invites.responderToken);
    expect(rotRes.body.invites.observerToken).not.toBe(invites.observerToken);

    await Promise.all([respRevoked, obsRevoked, respDisc, obsDisc]);
    expect(ownerSock.connected).toBe(true);

    // Old token can no longer fetch HTTP or reconnect socket
    expect((await request(app.app).get(`/api/incidents/${id}?token=${invites.responderToken}`)).status).toBe(403);
    const rejectedSock = ioc(baseUrl, {
      auth: { 'org-id': 'flytbase', incidentId: id, inviteToken: invites.responderToken },
      transports: ['websocket'],
      reconnection: false,
    });
    await expect(
      new Promise<void>((resolve, reject) => {
        rejectedSock.on('connect', () => resolve());
        rejectedSock.on('connect_error', (err) => reject(err));
      }),
    ).rejects.toThrow('unauthorized_incident');

    sim.close();
    ownerSock.close();
    rejectedSock.close();
  });

  it('gives responders dual invite links, enforces fallback naming, and restricts participants to owner', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Port Spill', location: POINT_LOC, droneIds: ['drone-1'], ownerName: 'Cmdr Patel' });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    // Responder must select responderType
    const missingType = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'NoType' });
    expect(missingType.status).toBe(400);

    // 1. Unnamed responder invited by Owner -> "Invited by Owner #1" (label "Responder 1")
    const joinAnonResp = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: '   ', responderType: 'fire' });
    expect(joinAnonResp.status).toBe(201);
    expect(joinAnonResp.body.participant.name).toBe('Invited by Owner #1');
    expect(joinAnonResp.body.participant.label).toBe('Responder 1');
    expect(joinAnonResp.body.participant.responderType).toBe('fire');
    expect(joinAnonResp.body.participant.invitedBy).toMatchObject({ role: 'owner', name: 'Cmdr Patel' });
    expect(joinAnonResp.body.invites.responderToken).toBeTruthy();
    expect(joinAnonResp.body.invites.observerToken).toBeTruthy();

    // 1b. Second unnamed person invited by Owner -> "Invited by Owner #2"
    const joinAnonOwner2 = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.observerToken });
    expect(joinAnonOwner2.status).toBe(201);
    expect(joinAnonOwner2.body.participant.name).toBe('Invited by Owner #2');

    // 2. Named responder invited by Owner -> "Maya" (label "Responder 2")
    const joinMaya = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Maya', responderType: 'hazmat' });
    expect(joinMaya.status).toBe(201);
    expect(joinMaya.body.participant.name).toBe('Maya');
    expect(joinMaya.body.participant.label).toBe('Responder 2');
    expect(joinMaya.body.participant.responderType).toBe('hazmat');

    // 3. Unnamed person invited by unnamed Responder 1 -> "Invited by Responder 1 #1"
    const joinUnderAnon = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: joinAnonResp.body.invites.observerToken });
    expect(joinUnderAnon.status).toBe(201);
    expect(joinUnderAnon.body.participant.name).toBe('Invited by Responder 1 #1');
    expect(joinUnderAnon.body.participant.invitedBy).toMatchObject({
      participantId: joinAnonResp.body.participant.id,
      name: 'Responder 1',
      role: 'responder',
    });

    // 4. Unnamed person invited by Maya -> "Invited by Maya #1"
    const joinUnderMaya = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: joinMaya.body.invites.responderToken, responderType: 'medical' });
    expect(joinUnderMaya.status).toBe(201);
    expect(joinUnderMaya.body.participant.name).toBe('Invited by Maya #1');
    expect(joinUnderMaya.body.participant.invitedBy).toMatchObject({
      participantId: joinMaya.body.participant.id,
      name: 'Maya',
      role: 'responder',
    });

    // 5. Observers can view/manage ONLY observer invites; unauthenticated cannot view participants; everyone in incident can view participants
    const obsInvites = await request(app.app)
      .get(`/api/incidents/${id}/invites`)
      .set('x-participant-token', joinUnderAnon.body.participantToken);
    expect(obsInvites.status).toBe(200);
    expect(obsInvites.body.invites.responderToken).toBeNull();
    expect(obsInvites.body.invites.observerToken).toBeTruthy();

    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/invites/responder`)
          .set('x-participant-token', joinUnderAnon.body.participantToken)
      ).status,
    ).toBe(403);

    // Observer invites another Observer (unnamed -> "Invited by Observer 2 #1")
    const joinObsUnderObs = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: obsInvites.body.invites.observerToken });
    expect(joinObsUnderObs.status).toBe(201);
    expect(joinObsUnderObs.body.role).toBe('observer');
    expect(joinObsUnderObs.body.participant.name).toBe('Invited by Observer 2 #1');

    expect((await request(app.app).get(`/api/incidents/${id}/participants`)).status).toBe(403);

    const respParts = await request(app.app)
      .get(`/api/incidents/${id}/participants`)
      .set('x-participant-token', joinMaya.body.participantToken);
    expect(respParts.status).toBe(200);
    expect(respParts.body.participants).toHaveLength(7);

    const obsParts = await request(app.app)
      .get(`/api/incidents/${id}/participants`)
      .set('x-participant-token', joinUnderAnon.body.participantToken);
    expect(obsParts.status).toBe(200);
    expect(obsParts.body.participants).toHaveLength(7);

    // 6. Socket subscription to INCIDENT_PARTICIPANTS_TOPIC works for owner & responder, blocked for plain cockpit socket
    const ownerSock = ioc(baseUrl, {
      auth: { 'org-id': 'flytbase', incidentId: id, ownerToken },
      transports: ['websocket'],
      reconnection: false,
    });
    const respSock = ioc(baseUrl, {
      auth: { 'org-id': 'flytbase', incidentId: id, participantToken: joinMaya.body.participantToken },
      transports: ['websocket'],
      reconnection: false,
    });
    const cockpitSock = ioc(baseUrl, {
      auth: { 'org-id': 'flytbase' },
      transports: ['websocket'],
      reconnection: false,
    });
    await Promise.all([
      new Promise<void>((r) => ownerSock.on('connect', () => r())),
      new Promise<void>((r) => respSock.on('connect', () => r())),
      new Promise<void>((r) => cockpitSock.on('connect', () => r())),
    ]);

    const gotOwnerParts = new Promise<unknown[]>((r) => ownerSock.once(INCIDENT_PARTICIPANTS_TOPIC, r));
    const gotRespParts = new Promise<unknown[]>((r) => respSock.once(INCIDENT_PARTICIPANTS_TOPIC, r));
    let cockpitGotParts = false;
    cockpitSock.on(INCIDENT_PARTICIPANTS_TOPIC, () => {
      cockpitGotParts = true;
    });
    ownerSock.emit('Subscribe', { topic: INCIDENT_PARTICIPANTS_TOPIC });
    respSock.emit('Subscribe', { topic: INCIDENT_PARTICIPANTS_TOPIC });
    cockpitSock.emit('Subscribe', { topic: INCIDENT_PARTICIPANTS_TOPIC });
    expect((await gotOwnerParts).length).toBe(7);
    expect((await gotRespParts).length).toBe(7);
    await new Promise((r) => setTimeout(r, 30));
    expect(cockpitGotParts).toBe(false);

    ownerSock.close();
    respSock.close();
    cockpitSock.close();
  });

  it('kicks invitees when a responder link is deleted, and cascades when owner kicks a responder', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Bridge Collapse', location: POINT_LOC, droneIds: ['drone-1'] });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    // Two responders join via Owner
    const rA = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Alpha', responderType: 'fire' });
    const rB = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Bravo', responderType: 'police' });

    // Alpha invites an Observer (oA) via Alpha's observer link and a Responder (rA2) via Alpha's responder link
    const oA = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: rA.body.invites.observerToken, name: 'ObsA' });
    const rA2 = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: rA.body.invites.responderToken, name: 'Alpha2', responderType: 'search' });
    // rA2 invites oA2 under Alpha's branch
    const oA2 = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: rA2.body.invites.observerToken, name: 'ObsA2' });

    const connectP = (pt: string) =>
      new Promise<ReturnType<typeof ioc>>((resolve) => {
        const s = ioc(baseUrl, {
          auth: { 'org-id': 'flytbase', incidentId: id, participantToken: pt },
          transports: ['websocket'],
          reconnection: false,
        });
        s.on('connect', () => resolve(s));
      });

    const [sAlpha, sBravo, sOA, sRA2, sOA2] = await Promise.all([
      connectP(rA.body.participantToken),
      connectP(rB.body.participantToken),
      connectP(oA.body.participantToken),
      connectP(rA2.body.participantToken),
      connectP(oA2.body.participantToken),
    ]);

    // 1. Alpha deletes their OBSERVER link -> oA is kicked, Alpha/Bravo/rA2/oA2 stay connected
    const oARevoked = new Promise<unknown>((r) => sOA.once(INCIDENT_REVOKED_EVENT, r));
    const oADisc = new Promise<void>((r) => sOA.on('disconnect', () => r()));
    const delObs = await request(app.app)
      .delete(`/api/incidents/${id}/invites/observer`)
      .set('x-participant-token', rA.body.participantToken);
    expect(delObs.status).toBe(200);
    expect(delObs.body.invites.observerToken).toBeNull();
    expect(delObs.body.invites.responderToken).toBe(rA.body.invites.responderToken);
    await Promise.all([oARevoked, oADisc]);
    expect(sAlpha.connected).toBe(true);
    expect(sRA2.connected).toBe(true);
    expect(sOA2.connected).toBe(true);
    expect(sBravo.connected).toBe(true);
    expect(
      (await request(app.app).get(`/api/incidents/${id}`).set('x-participant-token', oA.body.participantToken)).status,
    ).toBe(403);

    // Alpha can re-generate their observer link
    const regen = await request(app.app)
      .post(`/api/incidents/${id}/invites/observer`)
      .set('x-participant-token', rA.body.participantToken);
    expect(regen.status).toBe(200);
    expect(regen.body.invites.observerToken).toBeTruthy();

    // 2. Owner kicks Alpha -> Alpha, rA2, and oA2 are all cascade-kicked; Bravo stays connected
    const alphaDisc = new Promise<void>((r) => sAlpha.on('disconnect', () => r()));
    const rA2Disc = new Promise<void>((r) => sRA2.on('disconnect', () => r()));
    const oA2Disc = new Promise<void>((r) => sOA2.on('disconnect', () => r()));

    const kickRes = await request(app.app)
      .post(`/api/incidents/${id}/participants/${rA.body.participant.id}/kick`)
      .set('x-owner-token', ownerToken);
    expect(kickRes.status).toBe(200);
    await Promise.all([alphaDisc, rA2Disc, oA2Disc]);

    expect(sBravo.connected).toBe(true);
    expect(kickRes.body.participants.map((p: { name: string }) => p.name)).toEqual(['Incident Owner', 'Bravo']);
    expect(
      (await request(app.app).get(`/api/incidents/${id}`).set('x-participant-token', rA2.body.participantToken)).status,
    ).toBe(403);

    sBravo.close();
  });

  it('enforces responder subtree kick permissions, leave cascade options, and presence activity (FR-1.4)', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Subtree Test', location: POINT_LOC, droneIds: ['drone-1'] });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    // Owner -> A -> B -> C, and Owner -> D
    const rA = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'RespA', responderType: 'fire' });
    const rB = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: rA.body.invites.responderToken, name: 'RespB', responderType: 'hazmat' });
    const oC = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: rB.body.invites.observerToken, name: 'ObsC' });
    const rD = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'RespD', responderType: 'police' });

    const connectP = (pt: string) =>
      new Promise<ReturnType<typeof ioc>>((resolve) => {
        const s = ioc(baseUrl, {
          auth: { 'org-id': 'flytbase', incidentId: id, participantToken: pt },
          transports: ['websocket'],
          reconnection: false,
        });
        s.on('connect', () => resolve(s));
      });

    const [sA, sB, sC, sD] = await Promise.all([
      connectP(rA.body.participantToken),
      connectP(rB.body.participantToken),
      connectP(oC.body.participantToken),
      connectP(rD.body.participantToken),
    ]);

    // Subtree kick checks: B cannot kick A, D, or owner; C (observer) cannot kick anyone; A CAN kick C (transitive)
    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/participants/${rA.body.participant.id}/kick`)
          .set('x-participant-token', rB.body.participantToken)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/participants/${rD.body.participant.id}/kick`)
          .set('x-participant-token', rB.body.participantToken)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/participants/${rB.body.participant.id}/kick`)
          .set('x-participant-token', oC.body.participantToken)
      ).status,
    ).toBe(403);

    // RespA can kick a descendant invited by RespB (transitive subtree check)
    const oTemp = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: rB.body.invites.observerToken, name: 'SubLeaf' });
    const aKickLeaf = await request(app.app)
      .post(`/api/incidents/${id}/participants/${oTemp.body.participant.id}/kick`)
      .set('x-participant-token', rA.body.participantToken);
    expect(aKickLeaf.status).toBe(200);
    expect(
      aKickLeaf.body.participants.find((p: { id: string }) => p.id === oTemp.body.participant.id),
    ).toBeUndefined();

    // RespA leaves with cascade=false -> RespA becomes 'left' and disconnects, while RespB & ObsC stay connected!
    const sADisc = new Promise<void>((r) => sA.on('disconnect', () => r()));
    const leaveNoCascade = await request(app.app)
      .post(`/api/incidents/${id}/leave`)
      .set('x-participant-token', rA.body.participantToken)
      .send({ cascade: false });
    expect(leaveNoCascade.status).toBe(200);
    await sADisc;
    expect(sB.connected).toBe(true);
    expect(sC.connected).toBe(true);
    expect(sD.connected).toBe(true);

    const respAAfterLeave = leaveNoCascade.body.participants.find(
      (p: { id: string }) => p.id === rA.body.participant.id,
    );
    expect(respAAfterLeave.presence).toBe('left');
    expect(respAAfterLeave.leftAt).toBeTruthy();

    // RespA's old invite link and participantToken are invalidated
    expect(
      (await request(app.app).post(`/api/incidents/${id}/join`).send({ token: rA.body.invites.observerToken })).status,
    ).toBe(403);
    expect(
      (await request(app.app).get(`/api/incidents/${id}`).set('x-participant-token', rA.body.participantToken)).status,
    ).toBe(403);

    // RespB leaves with cascade=true -> RespB marked 'left', ObsC is cascade-kicked & disconnected!
    const sBDisc = new Promise<void>((r) => sB.on('disconnect', () => r()));
    const sCDisc = new Promise<void>((r) => sC.on('disconnect', () => r()));
    const leaveCascade = await request(app.app)
      .post(`/api/incidents/${id}/leave`)
      .set('x-participant-token', rB.body.participantToken)
      .send({ cascade: true });
    expect(leaveCascade.status).toBe(200);
    await Promise.all([sBDisc, sCDisc]);
    expect(sD.connected).toBe(true);
    expect(
      leaveCascade.body.participants.find((p: { id: string }) => p.id === oC.body.participant.id),
    ).toBeUndefined();

    // Activity feed includes joined & left & kicked events
    const actRes = await request(app.app)
      .get(`/api/incidents/${id}/activity`)
      .set('x-owner-token', ownerToken);
    expect(actRes.status).toBe(200);
    const kinds = actRes.body.activity.map((e: { kind: string }) => e.kind);
    expect(kinds).toContain('joined');
    expect(kinds).toContain('left');
    expect(kinds).toContain('kicked');

    // Socket disconnect & reconnect records disconnected/connected
    sD.emit('Subscribe', { topic: INCIDENT_ACTIVITY_TOPIC });
    await new Promise((r) => setTimeout(r, 30));
    const gotAct = new Promise<void>((resolve) => {
      sD.on(INCIDENT_ACTIVITY_TOPIC, (ev: { kind?: string }) => {
        if (ev && !Array.isArray(ev) && ev.kind === 'disconnected') resolve();
      });
    });
    const sTemp = await connectP(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/join`)
          .send({ token: invites.observerToken, name: 'TempObs' })
      ).body.participantToken,
    );
    await new Promise((r) => setTimeout(r, 30));
    sTemp.close();
    await gotAct;

    sD.close();
  });

  it('reuses participant on leave+rejoin, blocks kicked clientId from same URL, and supports non-cascading owner kick', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Rejoin & Kick Policy', location: POINT_LOC, droneIds: ['drone-1'] });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    // 1. Join, leave, and rejoin with the same clientId -> reuses exact participant id (no roster bloat)
    const j1 = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Maya', responderType: 'fire', clientId: 'dev-maya' });
    expect(j1.status).toBe(201);
    const leaveRes = await request(app.app)
      .post(`/api/incidents/${id}/leave`)
      .set('x-participant-token', j1.body.participantToken)
      .send({ cascade: false });
    expect(leaveRes.status).toBe(200);

    const j2 = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Maya', responderType: 'fire', clientId: 'dev-maya' });
    expect(j2.status).toBe(201);
    expect(j2.body.participant.id).toBe(j1.body.participant.id);

    const partsAfterRejoin = await request(app.app)
      .get(`/api/incidents/${id}/participants`)
      .set('x-owner-token', ownerToken);
    expect(partsAfterRejoin.body.participants.filter((p: { name: string }) => p.name === 'Maya')).toHaveLength(1);

    // 2. Maya invites SubObs; Owner kicks Maya with cascade=false -> SubObs stays active, Maya's clientId is banned!
    const subObs = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: j2.body.invites.observerToken, name: 'SubObs', clientId: 'dev-sub' });
    expect(subObs.status).toBe(201);

    const kickOnlyMaya = await request(app.app)
      .post(`/api/incidents/${id}/participants/${j2.body.participant.id}/kick`)
      .set('x-owner-token', ownerToken)
      .send({ cascade: false });
    expect(kickOnlyMaya.status).toBe(200);
    expect(kickOnlyMaya.body.participants.map((p: { name: string }) => p.name)).toContain('SubObs');
    expect(kickOnlyMaya.body.participants.map((p: { name: string }) => p.name)).not.toContain('Maya');

    // Kicked clientId cannot rejoin or resolve access via the same invite URL
    const blockedGet = await request(app.app).get(
      `/api/incidents/${id}?token=${invites.responderToken}&clientId=dev-maya`,
    );
    expect(blockedGet.status).toBe(403);
    expect(blockedGet.body.code).toBe('kicked');

    const blockedJoin = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Maya2', responderType: 'fire', clientId: 'dev-maya' });
    expect(blockedJoin.status).toBe(403);
    expect(blockedJoin.body.code).toBe('kicked');

    // A different clientId can still join via that same URL
    const otherJoin = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'FreshResponder', responderType: 'police', clientId: 'dev-fresh' });
    expect(otherJoin.status).toBe(201);
  });

  it('ends an incident (owner-only), cuts off all live access, and allows starting a new incident where kicked users can join (FR-1.5)', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Tank Leak', location: POINT_LOC, droneIds: ['drone-1'], ownerName: 'Cmdr Rao' });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    // Join a responder and observer, and kick one clientId ('dev-kicked') in incident 1
    const resp = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Resp1', responderType: 'hazmat', clientId: 'dev-resp1' });
    const obs = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.observerToken, name: 'Obs1', clientId: 'dev-obs1' });
    const kickedIn1 = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Kicked1', responderType: 'fire', clientId: 'dev-kicked' });
    await request(app.app)
      .post(`/api/incidents/${id}/participants/${kickedIn1.body.participant.id}/kick`)
      .set('x-owner-token', ownerToken)
      .send({ cascade: true });

    const connectP = (auth: Record<string, string>) =>
      new Promise<ReturnType<typeof ioc>>((resolve) => {
        const s = ioc(baseUrl, {
          auth: { 'org-id': 'flytbase', incidentId: id, ...auth },
          transports: ['websocket'],
          reconnection: false,
        });
        s.on('connect', () => resolve(s));
      });

    const [sOwner, sResp, sObs] = await Promise.all([
      connectP({ ownerToken }),
      connectP({ participantToken: resp.body.participantToken }),
      connectP({ participantToken: obs.body.participantToken }),
    ]);

    // Non-owner cannot end incident
    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/end`)
          .set('x-participant-token', resp.body.participantToken)
      ).status,
    ).toBe(403);
    expect((await request(app.app).post(`/api/incidents/${id}/end`)).status).toBe(403);

    // Owner ends incident -> non-owners receive incident:revoked (closed: true) & disconnect immediately
    const respRev = new Promise<Record<string, unknown>>((r) => sResp.once(INCIDENT_REVOKED_EVENT, r));
    const obsRev = new Promise<Record<string, unknown>>((r) => sObs.once(INCIDENT_REVOKED_EVENT, r));
    const respDisc = new Promise<void>((r) => sResp.on('disconnect', () => r()));
    const obsDisc = new Promise<void>((r) => sObs.on('disconnect', () => r()));

    const endRes = await request(app.app)
      .post(`/api/incidents/${id}/end`)
      .set('x-owner-token', ownerToken);
    expect(endRes.status).toBe(200);
    expect(endRes.body.incident.status).toBe('closed');
    expect(endRes.body.incident.endedAt).toBeTruthy();

    expect(await respRev).toMatchObject({ incidentId: id, closed: true });
    expect(await obsRev).toMatchObject({ incidentId: id, closed: true });
    await Promise.all([respDisc, obsDisc]);

    // Active incident slot is now free
    const activeAfter = await request(app.app).get('/api/incidents');
    expect(activeAfter.body.active).toBeNull();

    // Non-owner HTTP & socket access is cut off
    const oldObsGet = await request(app.app).get(`/api/incidents/${id}?token=${invites.observerToken}`);
    expect(oldObsGet.status).toBe(403);
    expect(oldObsGet.body.code).toBe('closed');
    expect(
      (await request(app.app).get(`/api/incidents/${id}`).set('x-participant-token', resp.body.participantToken))
        .status,
    ).toBe(403);
    expect(
      (await request(app.app).get(`/api/incidents/${id}/participants`).set('x-participant-token', resp.body.participantToken))
        .status,
    ).toBe(403);

    // Closed record remains readable by Owner only, and cannot be mutated
    const ownerRead = await request(app.app).get(`/api/incidents/${id}`).set('x-owner-token', ownerToken);
    expect(ownerRead.status).toBe(200);
    expect(ownerRead.body.incident.status).toBe('closed');
    const ownerParts = await request(app.app)
      .get(`/api/incidents/${id}/participants`)
      .set('x-owner-token', ownerToken);
    expect(ownerParts.status).toBe(200);
    const ownerAct = await request(app.app).get(`/api/incidents/${id}/activity`).set('x-owner-token', ownerToken);
    expect(ownerAct.body.activity.map((e: { kind: string }) => e.kind)).toContain('ended');
    expect(
      (await request(app.app).patch(`/api/incidents/${id}`).set('x-owner-token', ownerToken).send({ title: 'X' })).status,
    ).toBe(409);
    expect((await request(app.app).post(`/api/incidents/${id}/end`).set('x-owner-token', ownerToken)).status).toBe(409);

    // Owner can start a new incident, and 'dev-kicked' from Incident 1 CAN join Incident 2
    const created2 = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Incident Two', location: POINT_LOC, droneIds: ['drone-2'] });
    expect(created2.status).toBe(201);
    const rejoinInNew = await request(app.app)
      .post(`/api/incidents/${created2.body.incident.id}/join`)
      .send({
        token: created2.body.invites.responderToken,
        name: 'BackAgain',
        responderType: 'fire',
        clientId: 'dev-kicked',
      });
    expect(rejoinInNew.status).toBe(201);

    sOwner.close();
  });

  it('captures throttled drone telemetry/movement & full incident log accessible only to owner after closing', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Refinery Fire', location: POLY_LOC, droneIds: ['drone-1'], ownerName: 'Cmdr Singh' });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    // Log endpoint blocked (409) while incident is active
    expect((await request(app.app).get(`/api/incidents/${id}/log`).set('x-owner-token', ownerToken)).status).toBe(409);

    // Connect simulator and emit device list + telemetry for assigned drone-1 & unassigned drone-2
    const sim = ioc(`${baseUrl}/sim`, {
      auth: { secret: 'sim-secret' },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise<void>((r) => sim.on('connect', () => r()));

    sim.emit('publish', {
      topic: 'devices',
      payload: [
        { id: 'drone-1', type: 'drone', name: 'Drone Alpha' },
        { id: 'drone-2', type: 'drone', name: 'Drone Beta' },
      ],
    });
    sim.emit('publish', { topic: topic('flytbase', 'drone-1', 'battery'), payload: { percent: 94.5, voltage: 24.1, temperature: 30, remaining_flight_time: 1200 } });
    sim.emit('publish', { topic: topic('flytbase', 'drone-1', 'attitude'), payload: { roll: 0, pitch: 0, yaw: 135 } });
    sim.emit('publish', {
      topic: topic('flytbase', 'drone-1', 'global_position'),
      payload: {
        position: { latitude: 18.521, longitude: 73.851, height: 15, elevation: 15, gps_satellites: 18 },
        speed: { horizontal: 0, vertical: 3 },
        home_position: { latitude: 18.52, longitude: 73.85, distance: 142.3 },
        timestamp: Date.now(),
      },
    });
    sim.emit('publish', { topic: topic('flytbase', 'drone-1', 'flight_status'), payload: { flight_status: 'taking_off', mode: 'auto', in_air: true, armed: true } });
    // Flood rapid position updates within 50ms -> should NOT flood log
    for (let i = 0; i < 10; i++) {
      sim.emit('publish', {
        topic: topic('flytbase', 'drone-1', 'global_position'),
        payload: {
          position: { latitude: 18.521 + i * 0.0001, longitude: 73.851, height: 30, elevation: 30, gps_satellites: 18 },
          speed: { horizontal: 10, vertical: 0 },
          home_position: { latitude: 18.52, longitude: 73.85, distance: 150 + i * 10 },
          timestamp: Date.now(),
        },
      });
    }
    // Unassigned drone-2 should not appear in drone-1 incident log
    sim.emit('publish', { topic: topic('flytbase', 'drone-2', 'flight_status'), payload: { flight_status: 'taking_off', mode: 'auto', in_air: true, armed: true } });

    const resp = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Maya', responderType: 'fire' });
    await request(app.app)
      .post(`/api/incidents/${id}/end`)
      .set('x-owner-token', ownerToken);

    // Non-owner cannot fetch log (403)
    expect(
      (await request(app.app).get(`/api/incidents/${id}/log`).set('x-participant-token', resp.body.participantToken))
        .status,
    ).toBe(403);

    // Cockpit / any owner can fetch full report of ANY closed incident (even without creator ownerToken)
    const anyOwnerLogRes = await request(app.app).get(`/api/incidents/${id}/log`);
    expect(anyOwnerLogRes.status).toBe(200);

    // Owner gets full report after closing
    const logRes = await request(app.app).get(`/api/incidents/${id}/log`).set('x-owner-token', ownerToken);
    expect(logRes.status).toBe(200);
    expect(logRes.body.incident.title).toBe('Refinery Fire');
    expect(logRes.body.participants).toHaveLength(2);
    const entries = logRes.body.entries as Array<{ category: string; source: string; event: string; drone?: { headingDeg?: number; batteryPct?: number; distanceM?: number } }>;
    const droneEntries = entries.filter((e) => e.category === 'drone');
    // Throttled: only 1 takeoff entry (rapid 10 ticks were not flooded), no unassigned Drone Beta
    expect(droneEntries).toHaveLength(1);
    expect(droneEntries[0]).toMatchObject({
      source: 'Drone Alpha',
      event: 'Taking off',
      drone: { headingDeg: 135, batteryPct: 94.5, distanceM: 142.3 },
    });
    expect(entries.some((e) => e.event === 'Incident started')).toBe(true);
    expect(entries.some((e) => e.source === 'Maya' && e.event.includes('Joined'))).toBe(true);
    expect(entries.some((e) => e.event === 'Incident ended')).toBe(true);

    // Track history starts from dock [73.85, 18.52, 0] and filters by incidentId
    const tracksRes = await request(app.app).get(`/api/tracks?incidentId=${id}`);
    expect(tracksRes.status).toBe(200);
    expect(tracksRes.body.track['drone-1']?.[0]).toEqual([73.85, 18.52, 0]);
    expect(tracksRes.body.track['drone-1'].length).toBeGreaterThanOrEqual(2);
    expect(tracksRes.body.track['drone-2']).toBeUndefined();

    sim.close();
  });

  it('lists combined closed incident history across all owners on Cockpit', async () => {
    const a1 = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Owner A Fire 1', location: POINT_LOC, droneIds: ['drone-1'], ownerName: 'Owner A' });
    await request(app.app)
      .post(`/api/incidents/${a1.body.incident.id}/end`)
      .set('x-owner-token', a1.body.ownerToken);

    const a2 = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Owner A Fire 2', location: POINT_LOC, droneIds: ['drone-1'], ownerName: 'Owner A' });
    await request(app.app)
      .post(`/api/incidents/${a2.body.incident.id}/end`)
      .set('x-owner-token', a2.body.ownerToken);

    const b1 = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Owner B Search 1', location: POINT_LOC, droneIds: ['drone-2'], ownerName: 'Owner B' });
    await request(app.app)
      .post(`/api/incidents/${b1.body.incident.id}/end`)
      .set('x-owner-token', b1.body.ownerToken);

    const hist = await request(app.app).get('/api/incidents/history');
    expect(hist.status).toBe(200);
    expect(hist.body.history).toHaveLength(3);
    const titles = hist.body.history.map((h: { incident: { title: string } }) => h.incident.title);
    expect(titles).toContain('Owner A Fire 1');
    expect(titles).toContain('Owner A Fire 2');
    expect(titles).toContain('Owner B Search 1');
  });

  it('strictly scopes incident access to assigned drones/docks, rejects commands, and blocks cross-incident/fleet endpoints (FR-1.6)', async () => {
    const sim = ioc(`${baseUrl}/sim`, {
      auth: { secret: 'sim-secret' },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise<void>((r) => sim.on('connect', () => r()));

    sim.emit('publish', {
      topic: 'devices',
      payload: [
        { id: 'dock-1', type: 'dock', name: 'Dock 1', droneId: 'drone-1' },
        { id: 'drone-1', type: 'drone', name: 'Drone 1', dockId: 'dock-1' },
        { id: 'dock-2', type: 'dock', name: 'Dock 2', droneId: 'drone-2' },
        { id: 'drone-2', type: 'drone', name: 'Drone 2', dockId: 'dock-2' },
      ],
    });
    await new Promise((r) => setTimeout(r, 30));

    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Isolated Incident', location: POINT_LOC, droneIds: ['drone-1'] });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    const joined = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'ScopedResponder', responderType: 'fire' });
    const pToken = joined.body.participantToken as string;

    // Connect responder socket and inspect what crosses the wire
    const sResp = ioc(baseUrl, {
      auth: { incidentId: id, participantToken: pToken },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise<void>((r) => sResp.on('connect', () => r()));

    const deviceBatches: Array<Array<{ id: string }>> = [];
    const seenTelemetry: string[] = [];
    sResp.on('devices', (list: Array<{ id: string }>) => deviceBatches.push(list));
    sResp.on(topic('flytbase', 'drone-1', 'battery'), () => seenTelemetry.push('drone-1'));
    sResp.on(topic('flytbase', 'dock-1', 'dock'), () => seenTelemetry.push('dock-1'));
    sResp.on(topic('flytbase', 'drone-2', 'battery'), () => seenTelemetry.push('drone-2'));
    sResp.on(topic('flytbase', 'dock-2', 'dock'), () => seenTelemetry.push('dock-2'));

    sResp.emit('Subscribe', { topic: 'devices' });
    sResp.emit('Subscribe', { topic: topic('flytbase', 'drone-1', 'battery') });
    sResp.emit('Subscribe', { topic: topic('flytbase', 'dock-1', 'dock') });
    sResp.emit('Subscribe', { topic: topic('flytbase', 'drone-2', 'battery') });
    sResp.emit('Subscribe', { topic: topic('flytbase', 'dock-2', 'dock') });
    await new Promise((r) => setTimeout(r, 40));

    // Only drone-1 and its paired dock-1 arrived over 'devices'
    expect(deviceBatches.at(-1)?.map((d) => d.id).sort()).toEqual(['dock-1', 'drone-1']);

    sim.emit('publish', { topic: topic('flytbase', 'drone-1', 'battery'), payload: { percent: 90 } });
    sim.emit('publish', { topic: topic('flytbase', 'dock-1', 'dock'), payload: { dock_location: { latitude: 18.5, longitude: 73.8, altitude: 500 } } });
    sim.emit('publish', { topic: topic('flytbase', 'drone-2', 'battery'), payload: { percent: 80 } });
    sim.emit('publish', { topic: topic('flytbase', 'dock-2', 'dock'), payload: { dock_location: { latitude: 18.6, longitude: 73.9, altitude: 500 } } });
    await new Promise((r) => setTimeout(r, 40));

    expect(seenTelemetry).toContain('drone-1');
    expect(seenTelemetry).toContain('dock-1');
    expect(seenTelemetry).not.toContain('drone-2');
    expect(seenTelemetry).not.toContain('dock-2');

    // Responder cannot send drone flight commands over socket
    const cmdAck = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      sResp.emit(CLIENT_EVENTS.COMMAND, { deviceId: 'drone-1', type: 'takeoff' }, (ack: { ok: boolean; error?: string }) => resolve(ack));
    });
    expect(cmdAck.ok).toBe(false);
    expect(cmdAck.error).toMatch(/command/i);

    // Owner switches incident assignment from drone-1 -> drone-2: scoped devices updates and drone-1 stops streaming
    await request(app.app)
      .patch(`/api/incidents/${id}`)
      .set('x-owner-token', ownerToken)
      .send({ droneIds: ['drone-2'] });
    await new Promise((r) => setTimeout(r, 40));
    expect(deviceBatches.at(-1)?.map((d) => d.id).sort()).toEqual(['dock-2', 'drone-2']);

    seenTelemetry.length = 0;
    sim.emit('publish', { topic: topic('flytbase', 'drone-1', 'battery'), payload: { percent: 88 } });
    await new Promise((r) => setTimeout(r, 40));
    expect(seenTelemetry).not.toContain('drone-1');

    // Incident participant/invite credentials are rejected on operator-level and track-fleet endpoints
    expect((await request(app.app).get('/api/devices').set('x-participant-token', pToken)).status).toBe(403);
    expect((await request(app.app).get('/api/incidents').set('x-participant-token', pToken)).status).toBe(403);
    expect((await request(app.app).get('/api/incidents/history').set('x-participant-token', pToken)).status).toBe(403);
    expect((await request(app.app).get('/api/tracks').set('x-participant-token', pToken)).status).toBe(403);
    expect((await request(app.app).get('/api/tracks?incidentId=inc-other').set('x-participant-token', pToken)).status).toBe(403);
    expect((await request(app.app).get(`/api/tracks?incidentId=${id}`).set('x-participant-token', pToken)).status).toBe(200);

    // End incident 1 and start incident 2 -> incident 1 token fails completely on incident 2
    await request(app.app).post(`/api/incidents/${id}/end`).set('x-owner-token', ownerToken);
    const inc2 = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Second Incident', location: POINT_LOC, droneIds: ['drone-2'] });
    expect(
      (await request(app.app).get(`/api/incidents/${inc2.body.incident.id}`).set('x-participant-token', pToken)).status,
    ).toBe(403);
    expect(
      (await request(app.app).get(`/api/incidents/${inc2.body.incident.id}?token=${invites.responderToken}`)).status,
    ).toBe(403);

    sResp.close();
    sim.close();
  });

  it('tracks live GPS locations, Control Panel auto-move simulation, and stop/offline state (FR-2.2)', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Park Search', location: POINT_LOC, droneIds: ['drone-1'] });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    const resp = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Scout 1', responderType: 'search' });
    const obs = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.observerToken, name: 'HQ Observer' });

    const connectP = (pt: string) =>
      new Promise<ReturnType<typeof ioc>>((resolve) => {
        const s = ioc(baseUrl, {
          auth: { incidentId: id, participantToken: pt },
          transports: ['websocket'],
          reconnection: false,
        });
        s.on('connect', () => resolve(s));
      });
    const sResp = await connectP(resp.body.participantToken);
    const sObs = await connectP(obs.body.participantToken);
    sObs.emit('Subscribe', { topic: INCIDENT_PARTICIPANTS_TOPIC });

    // Observer posts live GPS location and Scout 1 also receives it
    const locRes = await request(app.app)
      .post(`/api/incidents/${id}/location`)
      .set('x-participant-token', obs.body.participantToken)
      .send({ latitude: 18.525, longitude: 73.855, accuracyM: 6, source: 'gps' });
    expect(locRes.status).toBe(200);
    const obsPart = locRes.body.participants.find((p: { name: string }) => p.name === 'HQ Observer');
    expect(obsPart.location).toMatchObject({ latitude: 18.525, longitude: 73.855, source: 'gps' });

    // Stopping GPS keeps last seen location with locationStoppedAt (gray/offline state)
    const stopGps = await request(app.app)
      .delete(`/api/incidents/${id}/location`)
      .set('x-participant-token', obs.body.participantToken);
    expect(stopGps.status).toBe(200);
    const obsAfterStop = stopGps.body.participants.find((p: { name: string }) => p.name === 'HQ Observer');
    expect(obsAfterStop.location.latitude).toBe(18.525);
    expect(typeof obsAfterStop.locationStoppedAt).toBe('number');

    // Control Panel Auto-Move Simulation starts & moves online participants immediately
    const simStart = await request(app.app)
      .post('/api/control/participant-sim')
      .send({ action: 'start' });
    expect(simStart.status).toBe(200);
    expect(simStart.body.running).toBe(true);
    const scoutAfterSim = simStart.body.participants.find((p: { name: string }) => p.name === 'Scout 1');
    expect(scoutAfterSim.location.source).toBe('sim');

    // Stop simulation via Control Panel
    const simStop = await request(app.app)
      .post('/api/control/participant-sim')
      .send({ action: 'stop' });
    expect(simStop.status).toBe(200);
    expect(simStop.body.running).toBe(false);

    // Log file includes location shared milestone after closing
    await request(app.app).post(`/api/incidents/${id}/end`).set('x-owner-token', ownerToken);
    const logRes = await request(app.app).get(`/api/incidents/${id}/log`).set('x-owner-token', ownerToken);
    expect(logRes.status).toBe(200);
    expect(
      logRes.body.entries.some(
        (e: { category: string; event: string }) => e.category === 'participant' && e.event.includes('Location shared'),
      ),
    ).toBe(true);

    sResp.close();
    sObs.close();
  });

  it('tracks locationHistory and broadcasts location_changed activity when owner updates incident location (FR-2.4)', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Flood Watch', location: POINT_LOC, droneIds: ['drone-1'] });
    expect(created.status).toBe(201);
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;
    expect(created.body.incident.locationHistory).toHaveLength(1);
    expect(created.body.incident.locationHistory[0].location).toEqual(POINT_LOC);

    const obs = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.observerToken, name: 'Flood Observer' });

    const sObs = ioc(baseUrl, {
      auth: { incidentId: id, participantToken: obs.body.participantToken },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise<void>((r) => sObs.on('connect', () => r()));
    sObs.emit('Subscribe', { topic: INCIDENT_ACTIVITY_TOPIC });

    const activityP = new Promise<{ kind: string; actorName?: string }>((resolve) => {
      const handler = (ev: { kind?: string; actorName?: string }) => {
        if (ev?.kind === 'location_changed') {
          sObs.off(INCIDENT_ACTIVITY_TOPIC, handler);
          resolve({ kind: ev.kind, actorName: ev.actorName });
        }
      };
      sObs.on(INCIDENT_ACTIVITY_TOPIC, handler);
    });

    const patched = await request(app.app)
      .patch(`/api/incidents/${id}`)
      .set('x-owner-token', ownerToken)
      .send({ location: POLY_LOC });
    expect(patched.status).toBe(200);
    expect(patched.body.incident.locationHistory).toHaveLength(2);
    expect(patched.body.incident.locationHistory[0].location).toEqual(POINT_LOC);
    expect(patched.body.incident.locationHistory[1].location).toEqual(POLY_LOC);

    const actEv = await activityP;
    expect(actEv.kind).toBe('location_changed');
    expect(actEv.actorName).toContain('Pin');
    expect(actEv.actorName).toContain('Area');

    sObs.close();
  });

  it('lets owner, responder, and observer share site observations/media, broadcasts live, enforces media scoping, and locks after end (FR-4.1)', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Roof Rescue', location: POINT_LOC, droneIds: ['drone-1'] });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    const obs = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.observerToken, name: 'Field Observer' });
    const resp = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Ground Crew', responderType: 'fire' });

    const sResp = ioc(baseUrl, {
      auth: { incidentId: id, participantToken: resp.body.participantToken },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise<void>((r) => sResp.on('connect', () => r()));
    sResp.emit('Subscribe', { topic: INCIDENT_OBSERVATIONS_TOPIC });

    const broadcastP = new Promise<{ id: string; note: string; authorName: string; media?: { url: string } }>((resolve) => {
      const handler = (ev: { id?: string; note?: string; authorName?: string; media?: { url: string } }) => {
        if (ev?.id && ev.authorName === 'Field Observer') {
          sResp.off(INCIDENT_OBSERVATIONS_TOPIC, handler);
          resolve(ev as { id: string; note: string; authorName: string; media?: { url: string } });
        }
      };
      sResp.on(INCIDENT_OBSERVATIONS_TOPIC, handler);
    });

    const tinyPngB64 = Buffer.from('fake-png-bytes').toString('base64');
    const postObs = await request(app.app)
      .post(`/api/incidents/${id}/observations`)
      .set('x-participant-token', obs.body.participantToken)
      .send({
        note: 'Smoke visible on north parapet',
        sourceLabel: 'Drone 1 Snapshot',
        location: { latitude: 18.521, longitude: 73.858 },
        media: { kind: 'image', mimeType: 'image/png', fileName: 'snap.png', dataBase64: tinyPngB64 },
      });
    expect(postObs.status).toBe(201);
    expect(postObs.body.observation.media.url).toContain(`/api/incidents/${id}/observations/media/`);

    const liveEv = await broadcastP;
    expect(liveEv.note).toBe('Smoke visible on north parapet');

    // Authorized member can download media bytes; unauthorized token gets 403
    const mediaPath = postObs.body.observation.media.url;
    const okMedia = await request(app.app)
      .get(`${mediaPath}?participantToken=${resp.body.participantToken}`);
    expect(okMedia.status).toBe(200);
    expect(okMedia.headers['content-type']).toContain('image/png');
    expect(Buffer.from(okMedia.body).toString()).toBe('fake-png-bytes');

    const badMedia = await request(app.app).get(`${mediaPath}?participantToken=bad-token`);
    expect(badMedia.status).toBe(403);

    // End incident -> posting new observation returns 409 closed
    await request(app.app).post(`/api/incidents/${id}/end`).set('x-owner-token', ownerToken);
    const closedPost = await request(app.app)
      .post(`/api/incidents/${id}/observations`)
      .set('x-owner-token', ownerToken)
      .send({ note: 'After close' });
    expect(closedPost.status).toBe(409);

    const logRes = await request(app.app).get(`/api/incidents/${id}/log`).set('x-owner-token', ownerToken);
    expect(logRes.status).toBe(200);
    expect(logRes.body.observations).toHaveLength(1);
    expect(logRes.body.entries.some((e: { event: string }) => e.event === 'Shared field observation')).toBe(true);

    sResp.close();
  });

  it('logs live streams, GPS stops, video transitions, custom telemetry, and relays RTC signals within incident', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Live Feed Test', location: POINT_LOC, droneIds: ['drone-1'], ownerName: 'Cmdr Live' });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    const resp = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Scout 1', responderType: 'fire' });
    expect(resp.status).toBe(201);
    const respId = resp.body.participant.id;

    const sim = ioc(`${baseUrl}/sim`, {
      auth: { secret: 'sim-secret' },
      transports: ['websocket'],
      reconnection: false,
    });
    const sOwner = ioc(baseUrl, {
      auth: { incidentId: id, ownerToken },
      transports: ['websocket'],
      reconnection: false,
    });
    const sResp = ioc(baseUrl, {
      auth: { incidentId: id, participantToken: resp.body.participantToken },
      transports: ['websocket'],
      reconnection: false,
    });
    await Promise.all([
      new Promise<void>((r) => sim.on('connect', () => r())),
      new Promise<void>((r) => sOwner.on('connect', () => r())),
      new Promise<void>((r) => sResp.on('connect', () => r())),
    ]);

    sim.emit('publish', {
      topic: 'devices',
      payload: [{ id: 'drone-1', type: 'drone', name: 'Drone 1' }],
    });
    sim.emit('publish', {
      topic: topic('flytbase', 'drone-1', 'video'),
      payload: { enabled: true, url: 'http://localhost:8889/drone-1/whep' },
    });
    sim.emit('publish', {
      topic: topic('flytbase', 'drone-1', 'thermal_hotspot'),
      payload: { value: 91.2, zone: 'Roof' },
    });
    await new Promise((r) => setTimeout(r, 80));

    const startRes = await request(app.app)
      .post(`/api/incidents/${id}/live-stream`)
      .set('x-participant-token', resp.body.participantToken)
      .send({ active: true, kind: 'camera' });
    expect(startRes.status).toBe(200);
    const liveResp = startRes.body.participants.find((p: { id: string }) => p.id === respId);
    expect(liveResp.liveStream).toMatchObject({ active: true, kind: 'camera' });

    const watchP = new Promise<{ incidentId: string; fromParticipantId?: string; kind: string }>((resolve) => {
      sResp.once('participant:rtc', resolve);
    });
    sOwner.emit('participant:rtc', {
      incidentId: id,
      toParticipantId: respId,
      kind: 'watch',
    });
    const relayed = await watchP;
    expect(relayed).toMatchObject({ incidentId: id, fromParticipantId: 'owner', kind: 'watch' });

    const stopRes = await request(app.app)
      .post(`/api/incidents/${id}/live-stream`)
      .set('x-participant-token', resp.body.participantToken)
      .send({ active: false });
    expect(stopRes.status).toBe(200);
    const stoppedResp = stopRes.body.participants.find((p: { id: string }) => p.id === respId);
    expect(stoppedResp.liveStream).toBeUndefined();

    await request(app.app)
      .post(`/api/incidents/${id}/location`)
      .set('x-participant-token', resp.body.participantToken)
      .send({ latitude: 18.51, longitude: 73.81 });
    const stopLocRes = await request(app.app)
      .delete(`/api/incidents/${id}/location`)
      .set('x-participant-token', resp.body.participantToken);
    expect(stopLocRes.status).toBe(200);

    await request(app.app).post(`/api/incidents/${id}/end`).set('x-owner-token', ownerToken);
    const logRes = await request(app.app).get(`/api/incidents/${id}/log`).set('x-owner-token', ownerToken);
    expect(logRes.status).toBe(200);
    const events = (logRes.body.entries as Array<{ event: string }>).map((e) => e.event);
    expect(events).toContain('Started live video stream');
    expect(events).toContain('Stopped live video stream');
    expect(events).toContain('Stopped sharing GPS location');
    expect(events).toContain('Drone video stream active');
    expect(events).toContain('Custom telemetry (thermal_hotspot)');

    sim.close();
    sOwner.close();
    sResp.close();
  });

  it('supports shared map annotations permissions (FR-4.3), @tag chat + acks (FR-4.2), context linking (FR-4.4), and log parity', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Solvent Storage Incident', location: POINT_LOC, droneIds: ['drone-1'], ownerName: 'Cmdr Rao' });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    const fireJoin = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Fire Lead', responderType: 'fire' });
    const policeJoin = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Police Unit', responderType: 'police' });
    const obsJoin = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.observerToken, name: 'Site Observer' });

    const fireId = fireJoin.body.participant.id;
    const policeId = policeJoin.body.participant.id;

    // FR-4.3: Owner, Responder, and Observer can create annotations
    const ownerAnn = await request(app.app)
      .post(`/api/incidents/${id}/annotations`)
      .set('x-owner-token', ownerToken)
      .send({
        kind: 'point',
        category: 'hazard',
        label: 'East Tank',
        points: [{ latitude: 18.522, longitude: 73.854 }],
      });
    expect(ownerAnn.status).toBe(201);

    const obsAnn = await request(app.app)
      .post(`/api/incidents/${id}/annotations`)
      .set('x-participant-token', obsJoin.body.participantToken)
      .send({
        kind: 'line',
        category: 'perimeter',
        label: 'North Road Cutoff',
        points: [
          { latitude: 18.523, longitude: 73.851 },
          { latitude: 18.523, longitude: 73.859 },
        ],
      });
    expect(obsAnn.status).toBe(201);

    // Observer CANNOT edit Owner's annotation (403), CAN edit own (200)
    const obsEditOwner = await request(app.app)
      .patch(`/api/incidents/${id}/annotations/${ownerAnn.body.annotation.id}`)
      .set('x-participant-token', obsJoin.body.participantToken)
      .send({ label: 'Tampered' });
    expect(obsEditOwner.status).toBe(403);

    const obsEditOwn = await request(app.app)
      .patch(`/api/incidents/${id}/annotations/${obsAnn.body.annotation.id}`)
      .set('x-participant-token', obsJoin.body.participantToken)
      .send({ label: 'North Road Cutoff (Updated)' });
    expect(obsEditOwn.status).toBe(200);
    expect(obsEditOwn.body.annotation.label).toBe('North Road Cutoff (Updated)');

    // Responder CAN edit anyone's annotation (200)
    const respEditOwner = await request(app.app)
      .patch(`/api/incidents/${id}/annotations/${ownerAnn.body.annotation.id}`)
      .set('x-participant-token', fireJoin.body.participantToken)
      .send({ label: 'East Solvent Tank' });
    expect(respEditOwner.status).toBe(200);

    // FR-4.2 & FR-4.4: @fire group tag targets ONLY Fire Lead, preserves linked annotation context
    const msgFire = await request(app.app)
      .post(`/api/incidents/${id}/messages`)
      .set('x-owner-token', ownerToken)
      .send({
        text: '@fire Venting near tank, pull back 50m!',
        priority: true,
        context: { annotationId: ownerAnn.body.annotation.id, droneId: 'drone-1' },
      });
    expect(msgFire.status).toBe(201);
    expect(msgFire.body.message.targetParticipantIds).toEqual([fireId]);
    expect(msgFire.body.message.context).toMatchObject({
      annotationId: ownerAnn.body.annotation.id,
      annotationLabel: 'East Solvent Tank',
      droneId: 'drone-1',
    });

    // @droneteam tag from responder targets owner
    const msgDroneTeam = await request(app.app)
      .post(`/api/incidents/${id}/messages`)
      .set('x-participant-token', policeJoin.body.participantToken)
      .send({ text: '@droneteam Can you inspect east gate?' });
    expect(msgDroneTeam.status).toBe(201);
    expect(msgDroneTeam.body.message.targetParticipantIds).toContain('owner');

    // @all tag targets everyone except sender
    const msgAll = await request(app.app)
      .post(`/api/incidents/${id}/messages`)
      .set('x-owner-token', ownerToken)
      .send({ text: '@all Hold perimeter positions' });
    expect(msgAll.status).toBe(201);
    expect(msgAll.body.message.targetParticipantIds).toContain(fireId);
    expect(msgAll.body.message.targetParticipantIds).toContain(policeId);

    // Fire Lead acknowledges tagged priority message
    const ackRes = await request(app.app)
      .post(`/api/incidents/${id}/messages/${msgFire.body.message.id}/ack`)
      .set('x-participant-token', fireJoin.body.participantToken)
      .send({});
    expect(ackRes.status).toBe(200);
    expect(ackRes.body.message.acks).toHaveLength(1);
    expect(ackRes.body.message.acks[0].participantId).toBe(fireId);

    // End incident and verify annotations, tagged messages, and ack timestamps in closed log
    await request(app.app).post(`/api/incidents/${id}/end`).set('x-owner-token', ownerToken);
    const logRes = await request(app.app).get(`/api/incidents/${id}/log`).set('x-owner-token', ownerToken);
    expect(logRes.status).toBe(200);
    expect(logRes.body.annotations).toHaveLength(2);
    expect(logRes.body.messages).toHaveLength(3);
    const events = (logRes.body.entries as Array<{ event: string }>).map((e) => e.event);
    expect(events).toContain('Added map annotation');
    expect(events).toContain('Updated map annotation');
    expect(events).toContain('Sent priority message');
    expect(events).toContain('Acknowledged message');
  });

  it('supports late-joiner Brief (FR-5.1), simulator fault logging + media review (FR-5.2), strict 409 closed locks (FR-5.3), and Owner/Responder Observer Read-Only mode', async () => {
    const created = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'Depot Leak', location: POINT_LOC, droneIds: ['drone-1'], ownerName: 'Cmdr Chief' });
    const { id } = created.body.incident;
    const { ownerToken, invites } = created.body;

    const respJoin = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.responderToken, name: 'Unit Alpha', responderType: 'hazmat' });
    const obsJoin = await request(app.app)
      .post(`/api/incidents/${id}/join`)
      .send({ token: invites.observerToken, name: 'Quiet Observer' });
    const obsId = obsJoin.body.participant.id;

    // Trigger simulator control/fault event while incident is active -> logged into simulator entries
    await request(app.app)
      .post('/api/control/fault')
      .send({ kind: 'socket-delay', value: 250, seconds: 5 });
    await request(app.app).delete('/api/control/fault');

    // Share observation with tiny PNG
    const tinyPngB64 = Buffer.from('review-png-bytes').toString('base64');
    const obsPost = await request(app.app)
      .post(`/api/incidents/${id}/observations`)
      .set('x-participant-token', respJoin.body.participantToken)
      .send({
        note: 'Initial plume check',
        media: { kind: 'image', mimeType: 'image/png', fileName: 'plume.png', dataBase64: tinyPngB64 },
      });
    expect(obsPost.status).toBe(201);
    const mediaUrl = obsPost.body.observation.media.url as string;

    // Owner toggles Observer to Read-Only mode
    const roOn = await request(app.app)
      .post(`/api/incidents/${id}/participants/${obsId}/read-only`)
      .set('x-owner-token', ownerToken)
      .send({ readOnly: true });
    expect(roOn.status).toBe(200);
    expect(roOn.body.participants.find((p: { id: string }) => p.id === obsId).readOnly).toBe(true);

    // Read-only Observer is blocked (403) from chatting, pinning, posting feed, streaming, or inviting
    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/messages`)
          .set('x-participant-token', obsJoin.body.participantToken)
          .send({ text: 'Blocked msg' })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/annotations`)
          .set('x-participant-token', obsJoin.body.participantToken)
          .send({ kind: 'point', label: 'Blocked', points: [{ latitude: 18.5, longitude: 73.8 }] })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/observations`)
          .set('x-participant-token', obsJoin.body.participantToken)
          .send({ note: 'Blocked obs' })
      ).status,
    ).toBe(403);

    // Observer CANNOT toggle read-only on anyone (403)
    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/participants/${obsId}/read-only`)
          .set('x-participant-token', obsJoin.body.participantToken)
          .send({ readOnly: false })
      ).status,
    ).toBe(403);

    // Responder CAN disable read-only mode on Observer (200) -> Observer can chat again (201)
    const roOff = await request(app.app)
      .post(`/api/incidents/${id}/participants/${obsId}/read-only`)
      .set('x-participant-token', respJoin.body.participantToken)
      .send({ readOnly: false });
    expect(roOff.status).toBe(200);
    expect(roOff.body.participants.find((p: { id: string }) => p.id === obsId).readOnly).toBe(false);

    const allowedMsg = await request(app.app)
      .post(`/api/incidents/${id}/messages`)
      .set('x-participant-token', obsJoin.body.participantToken)
      .send({ text: 'Permission restored' });
    expect(allowedMsg.status).toBe(201);

    // Late joiner fetches /brief -> sees chronological timeline + observations + simulator events
    const briefRes = await request(app.app)
      .get(`/api/incidents/${id}/brief`)
      .set('x-participant-token', obsJoin.body.participantToken);
    expect(briefRes.status).toBe(200);
    expect(briefRes.body.observations).toHaveLength(1);
    expect(briefRes.body.messages).toHaveLength(1);
    expect(briefRes.body.entries.some((e: { category: string }) => e.category === 'simulator')).toBe(true);

    // End incident -> closed report + media readable on Cockpit/Owner, blocked for participants, 409 on mutations
    await request(app.app).post(`/api/incidents/${id}/end`).set('x-owner-token', ownerToken);

    const anyOwnerLog = await request(app.app).get(`/api/incidents/${id}/log`);
    expect(anyOwnerLog.status).toBe(200);
    expect(anyOwnerLog.body.entries.some((e: { category: string }) => e.category === 'simulator')).toBe(true);

    const closedMediaOk = await request(app.app).get(mediaUrl);
    expect(closedMediaOk.status).toBe(200);
    const closedMediaForbidden = await request(app.app).get(`${mediaUrl}?participantToken=${obsJoin.body.participantToken}`);
    expect(closedMediaForbidden.status).toBe(403);

    // Strict FR-5.3 read-only checks (409)
    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/participants/${obsId}/read-only`)
          .set('x-owner-token', ownerToken)
          .send({ readOnly: true })
      ).status,
    ).toBe(409);
    expect(
      (
        await request(app.app)
          .post(`/api/incidents/${id}/messages`)
          .set('x-owner-token', ownerToken)
          .send({ text: 'After end' })
      ).status,
    ).toBe(409);
  });

  it('enforces NFR health/stationary watchdog, client-event video logs, and runtime bug switches', async () => {
    const createRes = await request(app.app)
      .post('/api/incidents')
      .send({ title: 'NFR Watchdog Drill', location: POINT_LOC, droneIds: ['drone-1'] });
    expect(createRes.status).toBe(201);
    const { incident, ownerToken, invites } = createRes.body;
    const id = incident.id as string;

    // 1. Clean clientId dedup vs double_join bug switch
    const j1 = await request(app.app).post(`/api/incidents/${id}/join`).send({
      token: invites.responderToken,
      name: 'Responder Alpha',
      responderType: 'fire',
      clientId: 'dev-client-1',
    });
    const j2 = await request(app.app).post(`/api/incidents/${id}/join`).send({
      token: invites.responderToken,
      name: 'Responder Alpha',
      responderType: 'fire',
      clientId: 'dev-client-1',
    });
    expect(j1.body.participant.id).toBe(j2.body.participant.id);

    const bugOnRes = await request(app.app)
      .post('/api/__bug_switch')
      .send({ bugs: ['double_join'] });
    expect(bugOnRes.status).toBe(200);
    expect(bugOnRes.body.bugs).toContain('double_join');

    const j3 = await request(app.app).post(`/api/incidents/${id}/join`).send({
      token: invites.responderToken,
      name: 'Responder Alpha',
      responderType: 'fire',
      clientId: 'dev-client-1',
    });
    expect(j3.body.participant.id).not.toBe(j1.body.participant.id);

    await request(app.app).post('/api/__bug_switch').send({ bugs: [] });

    // 2. Client video_health report event logs cleanly
    const evRes = await request(app.app)
      .post(`/api/incidents/${id}/client-event`)
      .set('x-owner-token', ownerToken)
      .send({
        category: 'drone',
        source: 'Drone 1',
        event: 'FPV video frozen',
        details: 'Frozen / stalled frames',
      });
    expect(evRes.status).toBe(200);

    // 3. Telemetry freshness + stationary participant watchdog
    const activeToken = j2.body.participantToken as string;
    const respSock = ioc(baseUrl, {
      auth: { 'org-id': 'flytbase', incidentId: id, participantToken: activeToken },
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise<void>((r) => respSock.on('connect', () => r()));

    const baseTs = Date.now();
    app.incidents!.recordTelemetry(topic('flytbase', 'drone-1', 'global_position'), { position: { latitude: 18.52, longitude: 73.85, height: 10 } });
    await request(app.app)
      .post(`/api/incidents/${id}/location`)
      .set('x-participant-token', activeToken)
      .send({ latitude: 18.5205, longitude: 73.8569, source: 'gps' });

    const actBefore = (await request(app.app).get(`/api/incidents/${id}/activity`).set('x-owner-token', ownerToken)).body.activity as Array<{ kind: string; participantId: string }>;
    expect(actBefore.some((a) => a.kind === 'stationary_warning')).toBe(false);

    // Advance clock +150s -> detects stationary participant once + drone freshness transitions
    app.incidents!.checkActiveHealthAndStationary(baseTs + 150_000, 120_000);
    app.incidents!.checkActiveHealthAndStationary(baseTs + 155_000, 120_000);
    const actAfter = (await request(app.app).get(`/api/incidents/${id}/activity`).set('x-owner-token', ownerToken)).body.activity as Array<{ kind: string; participantId: string }>;
    expect(actAfter.filter((a) => a.kind === 'stationary_warning' && a.participantId === j1.body.participant.id)).toHaveLength(1);
    respSock.close();

    // 4. missed_ack_log vs normal acknowledgment logging
    const msgRes = await request(app.app)
      .post(`/api/incidents/${id}/messages`)
      .set('x-owner-token', ownerToken)
      .send({ text: '@fire Check valve', priority: true });
    expect(msgRes.status).toBe(201);
    const ackRes = await request(app.app)
      .post(`/api/incidents/${id}/messages/${msgRes.body.message.id}/ack`)
      .set('x-participant-token', activeToken)
      .send({});
    expect(ackRes.status).toBe(200);

    await request(app.app).post(`/api/__bug_switch`).send({ bugs: ['closed_mutation_leak'] });
    await request(app.app).post(`/api/incidents/${id}/end`).set('x-owner-token', ownerToken);

    const leakPost = await request(app.app)
      .post(`/api/incidents/${id}/messages`)
      .set('x-owner-token', ownerToken)
      .send({ text: 'Leaked post-close msg' });
    expect(leakPost.status).toBe(201);

    await request(app.app).post('/api/__bug_switch').send({ bugs: [] });
    const blockedPost = await request(app.app)
      .post(`/api/incidents/${id}/messages`)
      .set('x-owner-token', ownerToken)
      .send({ text: 'Blocked post-close msg' });
    expect(blockedPost.status).toBe(409);

    const logRes = await request(app.app).get(`/api/incidents/${id}/log`);
    expect(logRes.status).toBe(200);
    const entries = logRes.body.entries as Array<{ category: string; event: string }>;
    expect(entries.some((e) => e.category === 'drone' && e.event.includes('FPV video'))).toBe(true);
    expect(entries.some((e) => e.event.includes('Responder stationary alert'))).toBe(true);
    expect(entries.some((e) => e.event.includes('Acknowledged message'))).toBe(true);
  });
});
