import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { chromium } from 'playwright';

const WEB_URL = (process.env.E2E_WEB_URL || 'http://localhost:4010').replace(/\/$/, '');
const API_URL = (process.env.E2E_API_URL || 'http://localhost:4000').replace(/\/$/, '');
const BRIDGE_HOST = process.env.E2E_BRIDGE_HOST || '';
const WEB_TARGET = process.env.E2E_WEB_TARGET || (BRIDGE_HOST ? `${BRIDGE_HOST}:4010` : '');
const API_TARGET = process.env.E2E_API_TARGET || (BRIDGE_HOST ? `${BRIDGE_HOST}:4000` : '');
const VIDEO_TARGET = process.env.E2E_VIDEO_TARGET || (BRIDGE_HOST ? `${BRIDGE_HOST}:8889` : '');
const UDP_MEDIA_HOST = process.env.E2E_UDP_HOST || BRIDGE_HOST || '';
const EVIDENCE_DIR = process.env.E2E_EVIDENCE_DIR || path.resolve('evidence');

function parseHostPort(spec, defaultPort) {
  const [h, p] = spec.split(':');
  return { host: h, port: Number(p || defaultPort) };
}

function startLoopbackBridge() {
  const closers = [];
  const tcpMap = [
    [4000, parseHostPort(API_TARGET, 4000)],
    [4010, parseHostPort(WEB_TARGET, 5173)],
    [8889, parseHostPort(VIDEO_TARGET, 8889)],
    [8189, { host: UDP_MEDIA_HOST, port: 8189 }],
  ];
  for (const [listenPort, target] of tcpMap) {
    const srv = net.createServer((clientSock) => {
      const upstream = net.connect(target.port, target.host);
      clientSock.pipe(upstream);
      upstream.pipe(clientSock);
      clientSock.on('error', () => upstream.destroy());
      upstream.on('error', () => clientSock.destroy());
    });
    srv.listen(listenPort, '127.0.0.1');
    closers.push(() => srv.close());
  }

  // Forward WebRTC UDP ICE-mux traffic (127.0.0.1:8189 <-> UDP_MEDIA_HOST:8189)
  const udpSrv = dgram.createSocket('udp4');
  const peers = new Map();
  udpSrv.on('message', (msg, rinfo) => {
    const key = `${rinfo.address}:${rinfo.port}`;
    let peer = peers.get(key);
    if (!peer) {
      const up = dgram.createSocket('udp4');
      up.on('message', (reply) => udpSrv.send(reply, rinfo.port, rinfo.address));
      up.on('error', () => undefined);
      peer = { up };
      peers.set(key, peer);
    }
    peer.up.send(msg, 8189, UDP_MEDIA_HOST);
  });
  udpSrv.bind(8189, '127.0.0.1');
  closers.push(() => {
    udpSrv.close();
    for (const { up } of peers.values()) up.close();
  });
  return () => closers.forEach((c) => { try { c(); } catch {} });
}

const results = [];
let activeCreatedIncidentId = null;
let activeCreatedOwnerToken = null;

async function apiJson(pathname, init = {}) {
  const res = await fetch(`${API_URL}${pathname}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, ok: res.ok, body };
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function runCheck(level, id, title, pagesForShot, fn) {
  const start = Date.now();
  try {
    const details = await fn();
    const durationMs = Date.now() - start;
    results.push({ level, id, title, status: 'PASS', durationMs, details: details || 'ok' });
    console.log(`[PASS] ${level} | ${id} | ${title} (${durationMs}ms)${details ? ` -> ${details}` : ''}`);
  } catch (err) {
    const durationMs = Date.now() - start;
    const message = err instanceof Error ? err.message : String(err);
    const shots = [];
    for (const [label, page] of Object.entries(pagesForShot || {})) {
      if (!page || page.isClosed()) continue;
      try {
        const p = path.join(EVIDENCE_DIR, `${id.replace(/[^a-zA-Z0-9_-]/g, '_')}-${label}.png`);
        await page.screenshot({ path: p, fullPage: true });
        shots.push(p);
      } catch {
        // ignore screenshot failure
      }
    }
    results.push({ level, id, title, status: 'FAIL', durationMs, error: message, screenshots: shots });
    console.error(`[FAIL] ${level} | ${id} | ${title} (${durationMs}ms): ${message}`);
    if (shots.length > 0) console.error(`       Evidence: ${shots.join(', ')}`);
  }
}

async function sampleVideoFrameDiff(page, selector, gapMs = 700) {
  const snap = async () =>
    page.evaluate((sel) => {
      const vid = document.querySelector(sel);
      if (!vid || vid.readyState < 2 || vid.videoWidth <= 16) return null;
      const canvas = document.createElement('canvas');
      canvas.width = 48;
      canvas.height = 28;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(vid, 0, 0, 48, 28);
      return Array.from(ctx.getImageData(0, 0, 48, 28).data);
    }, selector);

  const a = await snap();
  await page.waitForTimeout(gapMs);
  const b = await snap();
  if (!a || !b) return -1;
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    diff += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  }
  return diff / (a.length / 4);
}

async function waitForHealth() {
  for (let i = 0; i < 20; i += 1) {
    try {
      const h = await apiJson('/api/health');
      if (h.ok && h.body?.simulator === 'connected') return h.body;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Backend /api/health did not report simulator connected in time');
}

async function cleanupPreexisting() {
  await apiJson('/api/control/fault', { method: 'DELETE' }).catch(() => undefined);
  await apiJson('/api/control/sim', { method: 'POST', body: JSON.stringify({ action: 'reset' }) }).catch(() => undefined);
  await apiJson('/api/control/sim', { method: 'POST', body: JSON.stringify({ action: 'start' }) }).catch(() => undefined);
}

async function main() {
  await fs.mkdir(EVIDENCE_DIR, { recursive: true });
  const stopBridge = WEB_TARGET && API_TARGET && UDP_MEDIA_HOST ? startLoopbackBridge() : null;
  let videoIp = '';
  if (stopBridge) {
    console.log(`Loopback bridge active: 4000->${API_TARGET}, 4010->${WEB_TARGET}, 8889->${VIDEO_TARGET}, udp:8189->${UDP_MEDIA_HOST}`);
    if (UDP_MEDIA_HOST && UDP_MEDIA_HOST !== '127.0.0.1') {
      try {
        videoIp = (await dns.lookup(UDP_MEDIA_HOST)).address;
        console.log(`Resolved WebRTC ICE bridge IP: ${UDP_MEDIA_HOST} -> ${videoIp}`);
      } catch {
        // ignore dns resolution failures
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const health = await waitForHealth();
  console.log(`Health check OK: simulator=${health.simulator}, video=${health.video}`);
  await cleanupPreexisting();

  const browser = await chromium.launch({
    headless: true,
    channel: 'chrome',
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
  });

  const ownerCtx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    geolocation: { latitude: 18.5204, longitude: 73.8567 },
    permissions: ['geolocation'],
  });
  const responderCtx = await browser.newContext({
    viewport: { width: 1366, height: 850 },
    geolocation: { latitude: 18.521, longitude: 73.8572 },
    permissions: ['geolocation'],
  });
  const observerCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    geolocation: { latitude: 18.5214, longitude: 73.8576 },
    permissions: ['geolocation'],
  });

  if (videoIp) {
    const installWhepIceRoute = async (ctx) => {
      await ctx.route('http://localhost:8889/**', async (route) => {
        const req = route.request();
        if (req.method() !== 'POST') return route.continue();
        const response = await route.fetch();
        const body = await response.text();
        const headers = { ...response.headers() };
        delete headers['content-length'];
        await route.fulfill({
          status: response.status(),
          headers,
          body: body.replaceAll('127.0.0.1', videoIp),
        });
      });
    };
    await Promise.all([
      installWhepIceRoute(ownerCtx),
      installWhepIceRoute(responderCtx),
      installWhepIceRoute(observerCtx),
      installWhepIceRoute(mobileCtx),
    ]);
  }

  const ownerPage = await ownerCtx.newPage();
  const responderPage = await responderCtx.newPage();
  const observerPage = await observerCtx.newPage();
  const mobilePage = await mobileCtx.newPage();
  const pages = { owner: ownerPage, responder: responderPage, observer: observerPage, mobile: mobilePage };

  let responderInviteUrl = '';
  let observerInviteUrl = '';
  let responderTokenOnly = '';
  let observerTokenOnly = '';
  let incidentId = '';
  let ownerToken = '';
  let observerParticipantToken = '';

  try {
    // =========================================================================
    // LEVEL 1: Client UI, Layout, Join Dedup, Single-Incident & Role Controls
    // =========================================================================
    await runCheck('Level 1', 'L1.1', 'Cockpit start incident, 3-pt map draw, active timer & single-incident lock', { owner: ownerPage }, async () => {
      await ownerPage.goto(WEB_URL, { waitUntil: 'domcontentloaded' });
      await ownerPage.getByTestId('start-incident-btn').waitFor({ state: 'visible', timeout: 15000 });
      await ownerPage.getByTestId('start-incident-btn').click();
      await ownerPage.getByTestId('incident-title-input').fill('E2E Blind Hazmat Drill');

      // Select drone-1 & drone-2 cleanly via labels inside drawer
      const drawer = ownerPage.getByTestId('incident-drawer');
      const checkboxes = drawer.locator('input[type="checkbox"]');
      const count = await checkboxes.count();
      let picked = 0;
      for (let i = 0; i < count && picked < 2; i += 1) {
        if (!(await checkboxes.nth(i).isChecked())) await checkboxes.nth(i).check();
        picked += 1;
      }

      await ownerPage.getByTestId('incident-draw-btn').click();
      const mapBox = await ownerPage.getByTestId('map-canvas').boundingBox();
      assert(mapBox && mapBox.width > 200, 'Map canvas missing or too small');

      await ownerPage.mouse.click(mapBox.x + mapBox.width * 0.48, mapBox.y + mapBox.height * 0.45);
      await ownerPage.waitForTimeout(180);
      await ownerPage.mouse.click(mapBox.x + mapBox.width * 0.54, mapBox.y + mapBox.height * 0.45);
      await ownerPage.waitForTimeout(180);
      await ownerPage.mouse.click(mapBox.x + mapBox.width * 0.51, mapBox.y + mapBox.height * 0.53);
      await ownerPage.waitForTimeout(180);

      await ownerPage.getByTestId('incident-submit-btn').click();
      await ownerPage.getByTestId('open-incident-room-btn').first().waitFor({ state: 'visible', timeout: 10000 });

      const activeRes = await apiJson('/api/incidents');
      assert(activeRes.ok && activeRes.body?.active?.id, 'Expected active incident from /api/incidents');
      incidentId = activeRes.body.active.id;
      activeCreatedIncidentId = incidentId;

      ownerToken = await ownerPage.evaluate(() => {
        const raw = localStorage.getItem('flytbase_incident_owner');
        return raw ? JSON.parse(raw).ownerToken : '';
      });
      assert(Boolean(ownerToken), 'Owner token missing in owner localStorage');
      activeCreatedOwnerToken = ownerToken;

      const t1 = await ownerPage.getByTestId('drawer-incident-timer').innerText();
      await ownerPage.waitForTimeout(2200);
      const t2 = await ownerPage.getByTestId('drawer-incident-timer').innerText();
      assert(t1 !== t2 && t2.includes('Running'), `Cockpit timer did not advance (${t1} -> ${t2})`);

      // Single-active-incident enforcement
      const dupAttempt = await apiJson('/api/incidents', {
        method: 'POST',
        body: JSON.stringify({
          title: 'Illegal Second Incident',
          location: { kind: 'point', points: [{ latitude: 18.52, longitude: 73.85 }] },
          droneIds: ['drone-1'],
        }),
      });
      assert(dupAttempt.status === 409, `Expected 409 for second active incident, got ${dupAttempt.status}`);

      responderInviteUrl = await ownerPage.getByTestId('responder-invite-url').inputValue();
      observerInviteUrl = await ownerPage.getByTestId('observer-invite-url').inputValue();
      responderTokenOnly = new URL(responderInviteUrl).searchParams.get('token') || '';
      observerTokenOnly = new URL(observerInviteUrl).searchParams.get('token') || '';
      assert(responderInviteUrl.includes('/incident/') && observerInviteUrl.includes('token='), 'Invite URLs malformed');

      await ownerPage.getByTestId('open-incident-room-btn').first().click();
      await ownerPage.getByTestId('incident-room-title').waitFor({ state: 'visible', timeout: 10000 });
      await ownerPage.getByTestId('incident-status-badge').waitFor({ state: 'visible' });
      const badgeText = await ownerPage.getByTestId('incident-status-badge').innerText();
      assert(badgeText.toUpperCase().includes('ACTIVE'), `Expected ACTIVE room badge, got "${badgeText}"`);
      return `incidentId=${incidentId}`;
    });

    await runCheck('Level 1', 'L1.2', 'Responder join screen metadata + double-submit / clientId deduplication', { owner: ownerPage, responder: responderPage }, async () => {
      await responderPage.goto(responderInviteUrl, { waitUntil: 'domcontentloaded' });
      await responderPage.getByTestId('join-submit-btn').waitFor({ state: 'visible', timeout: 10000 });
      await responderPage.getByTestId('join-incident-timer').waitFor({ state: 'visible' });
      await responderPage.getByTestId('join-incident-severity').waitFor({ state: 'visible' });
      await responderPage.getByTestId('join-name-input').fill('Maya-E2E');
      await responderPage.getByTestId('join-responder-type-select').selectOption('fire');

      // Rapid double-submit in browser + duplicate same-clientId join probe
      await responderPage.evaluate(() => {
        const form = document.querySelector('form.incident-join-card');
        if (form instanceof HTMLFormElement) {
          form.requestSubmit();
          form.requestSubmit();
        }
      });
      await responderPage.getByTestId('incident-room-title').waitFor({ state: 'visible', timeout: 10000 });

      // Probe duplicate same-clientId join via independent probe clientId (without overwriting responderPage's token)
      const probeBody = {
        token: responderTokenOnly,
        name: 'Dedup-Probe',
        responderType: 'medical',
        clientId: 'e2e-dedup-probe-cid',
      };
      await apiJson(`/api/incidents/${incidentId}/join`, { method: 'POST', body: JSON.stringify(probeBody) });
      await apiJson(`/api/incidents/${incidentId}/join`, { method: 'POST', body: JSON.stringify(probeBody) });

      const partsRes = await apiJson(`/api/incidents/${incidentId}/participants`, {
        headers: { 'x-owner-token': ownerToken },
      });
      assert(partsRes.ok, 'Failed to fetch participants as owner');
      const activeMayas = (partsRes.body.participants || []).filter(
        (p) => p.presence !== 'left' && p.name === 'Maya-E2E',
      );
      const activeProbes = (partsRes.body.participants || []).filter(
        (p) => p.presence !== 'left' && p.name === 'Dedup-Probe',
      );
      assert(
        activeMayas.length === 1 && activeProbes.length === 1,
        `Duplicate responder created on double-join/retry! Maya=${activeMayas.length}, Probe=${activeProbes.length}`,
      );
      return `activeMaya=${activeMayas.length}, activeProbe=${activeProbes.length}`;
    });

    await runCheck('Level 1', 'L1.3', 'Desktop popover bounds, active-tab toggle close, and mobile viewport integrity', { owner: ownerPage, mobile: mobilePage }, async () => {
      // Desktop popover overflow + double-click toggle close
      for (const tabBtn of ['participants-toggle', 'field-feed-toggle-btn', 'chat-toggle-btn', 'annotations-toggle-btn']) {
        await ownerPage.getByTestId(tabBtn).click();
        await ownerPage.getByTestId('participants-panel').waitFor({ state: 'visible' });
        const check = await ownerPage.evaluate(() => {
          const panel = document.querySelector('[data-testid="participants-panel"]');
          const rect = panel ? panel.getBoundingClientRect() : null;
          return {
            docW: document.documentElement.scrollWidth,
            winW: window.innerWidth,
            winH: window.innerHeight,
            rect: rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null,
          };
        });
        assert(check.docW <= check.winW + 2, `Horizontal overflow on desktop (${check.docW} > ${check.winW})`);
        assert(
          check.rect && check.rect.right <= check.winW + 2 && check.rect.bottom <= check.winH + 2 && check.rect.top >= 0,
          `Desktop popover clipped out of viewport: ${JSON.stringify(check.rect)} vs ${check.winW}x${check.winH}`,
        );
      }
      // Second click on active Pins tab closes popover
      await ownerPage.getByTestId('annotations-toggle-btn').click();
      const stillVisible = await ownerPage.getByTestId('participants-panel').isVisible().catch(() => false);
      assert(!stillVisible, 'Clicking active popover button twice did not close panel');

      // Mobile view (390x844) using Observer invite
      await mobilePage.goto(observerInviteUrl, { waitUntil: 'domcontentloaded' });
      await mobilePage.getByTestId('join-submit-btn').waitFor({ state: 'visible', timeout: 10000 });
      await mobilePage.getByTestId('join-name-input').fill('Field-Obs-Mobile');
      await mobilePage.getByTestId('join-submit-btn').click();
      await mobilePage.getByTestId('incident-room-title').waitFor({ state: 'visible', timeout: 10000 });
      const mobBrief = mobilePage.getByTestId('brief-modal');
      await mobBrief.waitFor({ state: 'visible', timeout: 1500 }).catch(() => undefined);
      if (await mobBrief.isVisible().catch(() => false)) {
        await mobBrief.getByRole('button', { name: /Caught Up|Close/i }).first().click();
        await mobBrief.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => undefined);
      }

      const mobToggle = mobilePage.getByTestId('mobile-panel-toggle');
      await mobToggle.waitFor({ state: 'visible' });
      const mobLayout = await mobilePage.evaluate(() => ({
        docW: document.documentElement.scrollWidth,
        winW: window.innerWidth,
      }));
      assert(mobLayout.docW <= mobLayout.winW + 2, `Mobile layout overflows width (${mobLayout.docW} > ${mobLayout.winW})`);

      await mobilePage.getByTestId('participants-toggle').click();
      await mobilePage.getByTestId('participants-panel').waitFor({ state: 'visible' });
      const mobRect = await mobilePage.evaluate(() => {
        const panel = document.querySelector('[data-testid="participants-panel"]');
        const r = panel ? panel.getBoundingClientRect() : null;
        return r ? { left: r.left, right: r.right, winW: window.innerWidth } : null;
      });
      assert(mobRect && mobRect.left >= -2 && mobRect.right <= mobRect.winW + 2, `Mobile popover overflows: ${JSON.stringify(mobRect)}`);
      await mobilePage.getByTestId('participants-toggle').click();
      await mobilePage.getByTestId('leave-incident-btn').click();
      return 'desktop & mobile bounds verified';
    });

    // =========================================================================
    // LEVEL 2: System Truth vs. Control API Oracle & Real Video Pixels
    // =========================================================================
    await runCheck('Level 2', 'L2.1', 'Control API telemetry oracle parity & strict unassigned drone isolation', { owner: ownerPage, responder: responderPage }, async () => {
      // Responder participant token MUST be rejected by fleet-wide /api/devices (403)
      const respToken = await responderPage.evaluate(
        (iid) => sessionStorage.getItem(`flytbase_incident_participant_${iid}`) || '',
        incidentId,
      );
      assert(Boolean(respToken), 'Responder participant token missing from sessionStorage');
      const fleetForbidden = await apiJson('/api/devices', {
        headers: { 'x-participant-token': respToken },
      });
      assert(fleetForbidden.status === 403, `Expected 403 from /api/devices for participant, got ${fleetForbidden.status}`);

      // Assigned drone-1 MUST be in Responder room DOM; unassigned drone-3 MUST NOT exist
      await responderPage.getByTestId('device-row-drone-1').waitFor({ state: 'visible', timeout: 8000 });
      const leakedDom = await responderPage.getByTestId('device-row-drone-3').count();
      assert(leakedDom === 0, 'Unassigned drone-3 leaked into Incident Room DOM device list');

      // Verify known telemetry oracle injection matches displayed UI value
      const stopSim = await apiJson('/api/control/sim', { method: 'POST', body: JSON.stringify({ action: 'stop' }) });
      assert(stopSim.ok, `Failed to stop simulator before telemetry oracle: ${stopSim.status}`);
      const inj = await apiJson('/api/control/telemetry', {
        method: 'POST',
        body: JSON.stringify({
          deviceId: 'drone-1',
          attribute: 'battery',
          payload: { percent: 67, voltage: 23.1, temperature: 32, remaining_flight_time: 900 },
        }),
      });
      assert(inj.ok, 'Failed to inject custom battery telemetry');
      await responderPage.waitForTimeout(600);
      const battText = await responderPage.getByTestId('telemetry-battery').innerText();
      assert(battText.includes('67'), `Telemetry parity mismatch: oracle sent 67%, UI shows "${battText}"`);
      await apiJson('/api/control/sim', { method: 'POST', body: JSON.stringify({ action: 'start' }) });
      const cmdRes = await apiJson('/api/control/command', {
        method: 'POST',
        body: JSON.stringify({ deviceId: 'drone-1', type: 'takeoff' }),
      });
      assert(cmdRes.ok, `Takeoff command failed: ${cmdRes.status}`);
      return `battery=${battText}, isolated=drone-1,drone-2`;
    });

    await runCheck('Level 2', 'L2.2', 'WebRTC video canvas pixel progress vs video-freeze fault truth', { owner: ownerPage }, async () => {
      await ownerPage.getByTestId('video-player').waitFor({ state: 'visible', timeout: 15000 });
      // Wait up to 10s for video stream to actually decode moving frames
      let playingDiff = -1;
      for (let i = 0; i < 12; i += 1) {
        const badge = (await ownerPage.getByTestId('video-state').innerText()).toLowerCase();
        playingDiff = await sampleVideoFrameDiff(ownerPage, '[data-testid="video-player"]', 600);
        if (badge === 'live' && playingDiff > 0.25) break;
        await ownerPage.waitForTimeout(400);
      }
      assert(playingDiff > 0.1, `Live video frames did not advance before fault (diff=${playingDiff})`);

      // Inject video-freeze on drone-1 and verify UI stops claiming "live"
      const freezeRes = await apiJson('/api/control/fault', {
        method: 'POST',
        body: JSON.stringify({ kind: 'video-freeze', deviceId: 'drone-1', seconds: 12 }),
      });
      assert(freezeRes.ok, `Failed to trigger video-freeze fault: ${freezeRes.status}`);

      let detectedFreeze = false;
      let observedBadge = '';
      for (let i = 0; i < 16; i += 1) {
        await ownerPage.waitForTimeout(500);
        observedBadge = (await ownerPage.getByTestId('video-state').innerText()).toLowerCase();
        const freshText = (await ownerPage.getByTestId('drone-freshness-row').innerText()).toLowerCase();
        if (observedBadge.includes('frozen') && freshText.includes('stale')) {
          detectedFreeze = true;
          break;
        }
      }
      await apiJson('/api/control/fault', { method: 'DELETE' });
      assert(detectedFreeze, `UI lied about frozen video stream! video-state stayed "${observedBadge}" during active video-freeze fault`);
      // Wait briefly for video to recover cleanly before telemetry freshness check L2.3
      for (let i = 0; i < 12; i += 1) {
        const s = (await ownerPage.getByTestId('video-state').innerText()).toLowerCase();
        if (s === 'live') break;
        await ownerPage.waitForTimeout(500);
      }
      return `cleanDiff=${playingDiff.toFixed(2)}, freezeBadge="${observedBadge}"`;
    });

    await runCheck('Level 2', 'L2.3', 'Freshness honesty under socket-delay fault (no false Live badge)', { owner: ownerPage }, async () => {
      const delayRes = await apiJson('/api/control/fault', {
        method: 'POST',
        body: JSON.stringify({ kind: 'socket-delay', value: 2400, seconds: 10 }),
      });
      assert(delayRes.ok, `Failed to trigger socket-delay fault: ${delayRes.status}`);

      let caughtDelay = false;
      let rowText = '';
      for (let i = 0; i < 14; i += 1) {
        await ownerPage.waitForTimeout(500);
        rowText = await ownerPage.getByTestId('drone-freshness-row').innerText();
        const faultsVisible = await ownerPage.getByTestId('drone-faults-detected').isVisible().catch(() => false);
        const faultsText = faultsVisible ? await ownerPage.getByTestId('drone-faults-detected').innerText() : '';
        if (/(Link|Position|Telemetry):\s*(Delayed|Stale|Disconnected)/i.test(rowText) || /TELEM_DELAYED|delayed|loss|offline/i.test(faultsText)) {
          caughtDelay = true;
          break;
        }
      }
      await apiJson('/api/control/fault', { method: 'DELETE' });
      assert(caughtDelay, `Freshness pills stayed falsely Live under 2.4s socket delay! Row: "${rowText}"`);
      return `freshnessRow="${rowText.replace(/\s+/g, ' ')}"`;
    });

    // =========================================================================
    // LEVEL 3: 3 Concurrent Roles, Tags/Acks, Read-Only RBAC, Revoke & Logs
    // =========================================================================
    await runCheck('Level 3', 'L3.1', '3-role sync: Observer telemetry privacy, @fire Ack loop, Read-Only enforcement', pages, async () => {
      await observerPage.goto(observerInviteUrl, { waitUntil: 'domcontentloaded' });
      await observerPage.getByTestId('join-submit-btn').waitFor({ state: 'visible', timeout: 10000 });
      await observerPage.getByTestId('join-name-input').fill('Regulator-Obs');
      await observerPage.getByTestId('join-submit-btn').click();
      await observerPage.getByTestId('incident-room-title').waitFor({ state: 'visible', timeout: 10000 });

      // Dismiss auto-opened Late-Joiner Situation Brief modal (fetches asynchronously >30s after start)
      const briefModal = observerPage.getByTestId('brief-modal');
      await briefModal.waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined);
      if (await briefModal.isVisible().catch(() => false)) {
        await briefModal.getByRole('button', { name: /Caught Up|Close/i }).first().click();
        await briefModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => undefined);
      }

      // Observer defaults GPS OFF ("Share GPS", not "GPS Live") & numeric telemetry hidden
      const gpsText = (await observerPage.getByTestId('share-location-btn').innerText()).trim();
      assert(
        gpsText.includes('Share GPS') && !gpsText.includes('GPS Live'),
        `Expected Observer GPS OFF by default ("Share GPS"), got "${gpsText}"`,
      );
      assert((await observerPage.getByTestId('telemetry-battery').count()) === 0, 'Observer saw numeric telemetry before opt-in');
      await observerPage.getByTestId('observer-telemetry-toggle').click();
      await observerPage.getByTestId('telemetry-battery').waitFor({ state: 'visible' });

      // Owner tags @fire -> Responder receives toast, acknowledges, Ack count updates 1/1
      await ownerPage.getByTestId('chat-toggle-btn').click();
      await ownerPage.getByTestId('chat-input').fill('@fire Check north manifold pressure');
      await ownerPage.getByTestId('chat-send-btn').click();

      const respToast = responderPage.getByTestId('alert-toast').filter({ hasText: 'tagged you' }).first();
      await respToast.waitFor({ state: 'visible', timeout: 8000 });
      await respToast.getByRole('button', { name: 'Acknowledge' }).click();

      await ownerPage.getByTestId('chat-panel').getByText(/Ack 1\/1/).waitFor({ state: 'visible', timeout: 8000 });

      // Field Feed Snap Drone Frame (FR-4.1)
      await responderPage.getByTestId('field-feed-toggle-btn').click();
      await responderPage.getByTestId('field-feed-snap-btn').click();
      await responderPage.getByTestId('field-feed-note-input').fill('Drone snap edge check');
      await responderPage.getByTestId('field-feed-submit-btn').click();
      await ownerPage.getByTestId('field-feed-toggle-btn').click();
      await ownerPage.getByTestId('field-feed-panel').getByText('Drone snap edge check').waitFor({ state: 'visible', timeout: 8000 });

      // Responder places Pin + @droneteam Look Here (FR-4.3 / XC-2)
      await responderPage.getByTestId('annotations-toggle-btn').click();
      await responderPage.getByTestId('draw-ann-point-btn').click();
      const respMap = await responderPage.getByTestId('map-canvas').boundingBox();
      assert(respMap && respMap.width > 100, 'Responder map canvas missing for pin draw');
      await responderPage.mouse.click(respMap.x + respMap.width * 0.45, respMap.y + respMap.height * 0.5);
      await responderPage.getByTestId('ann-label-input').fill('West Relief Valve');
      await responderPage.getByTestId('ann-save-btn').click();
      const lookBtn = responderPage.locator('[data-testid^="ann-look-here-"]').first();
      await lookBtn.waitFor({ state: 'visible', timeout: 8000 });
      await lookBtn.click();

      await ownerPage.getByTestId('chat-toggle-btn').click();
      await ownerPage.getByTestId('chat-panel').getByText(/West Relief Valve/).first().waitFor({ state: 'visible', timeout: 8000 });

      // Offline Network Auto-Queue + Auto-Resync (NFR-3.1)
      await responderCtx.setOffline(true);
      await responderPage.getByTestId('chat-toggle-btn').click();
      await responderPage.getByTestId('chat-input').fill('Offline buffered report');
      await responderPage.getByTestId('chat-send-btn').click();
      await responderPage.getByTestId('alert-toast').filter({ hasText: /queued/i }).first().waitFor({ state: 'visible', timeout: 8000 });
      await responderCtx.setOffline(false);
      await ownerPage.getByTestId('chat-panel').getByText('Offline buffered report').first().waitFor({ state: 'visible', timeout: 12000 });

      // Grab observer participant id + token to test Read-Only RBAC enforcement
      observerParticipantToken = await observerPage.evaluate(
        (iid) => sessionStorage.getItem(`flytbase_incident_participant_${iid}`) || '',
        incidentId,
      );
      assert(Boolean(observerParticipantToken), 'Observer participant token missing from sessionStorage');
      const pList = (await apiJson(`/api/incidents/${incidentId}/participants`, { headers: { 'x-owner-token': ownerToken } })).body.participants;
      const obsPart = pList.find((p) => p.name === 'Regulator-Obs' && p.presence !== 'left');
      assert(Boolean(obsPart), 'Observer missing from Owner participant list');

      // Right-click Observer in Owner Roster -> Enable Read-Only Mode
      await ownerPage.getByTestId('participants-toggle').click();
      await ownerPage.locator(`[data-testid="participant-row-${obsPart.id}"] .tree-row`).first().click({ button: 'right' });
      const ctxToggle = ownerPage.getByTestId(`context-toggle-readonly-${obsPart.id}`);
      await ctxToggle.waitFor({ state: 'visible', timeout: 5000 });
      await ctxToggle.click();

      await observerPage.getByTestId('incident-role-badge').filter({ hasText: 'READ-ONLY' }).waitFor({ state: 'visible', timeout: 5000 });
      const roBadge = await observerPage.getByTestId('incident-role-badge').innerText();
      assert(roBadge.includes('READ-ONLY'), `Expected Observer badge READ-ONLY, got "${roBadge}"`);

      // Direct API write from Read-Only Observer must be rejected 403
      const blockedWrite = await apiJson(`/api/incidents/${incidentId}/messages`, {
        method: 'POST',
        headers: { 'x-participant-token': observerParticipantToken },
        body: JSON.stringify({ text: 'Unauthorized write attempt' }),
      });
      assert(blockedWrite.status === 403, `Expected 403 from read-only Observer, got ${blockedWrite.status}`);
      return '3-role sync, ack & read-only verified';
    });

    await runCheck('Level 3', 'L3.2', 'Invite rotation eviction, incident end 409 lock & audit log integrity', pages, async () => {
      // Rotate all invites -> Responder & Observer kicked immediately
      await ownerPage.getByTestId('room-invites-toggle').click();
      await ownerPage.getByTestId('rotate-all-invites-btn').click();

      await responderPage.getByText(/Incident Access Unavailable|Removed from Incident|access was revoked/i).waitFor({ state: 'visible', timeout: 8000 });
      await observerPage.getByText(/Incident Access Unavailable|Removed from Incident|access was revoked/i).waitFor({ state: 'visible', timeout: 8000 });
      const oldCheck = await apiJson(`/api/incidents/${incidentId}?token=${responderTokenOnly}`);
      assert(oldCheck.status === 403, `Old invite token still accepted (${oldCheck.status})`);

      // End incident -> Read-only summary + Log modal + strict 409 post-close mutation block
      await ownerPage.getByTestId('end-incident-room-btn').click();
      await ownerPage.getByTestId('end-incident-confirm-btn').click();
      await ownerPage.getByTestId('closed-summary-panel').waitFor({ state: 'visible', timeout: 8000 });
      activeCreatedIncidentId = null;
      activeCreatedOwnerToken = null;

      await ownerPage.getByTestId('view-log-file-btn').click();
      await ownerPage.getByTestId('incident-log-modal').waitFor({ state: 'visible', timeout: 8000 });
      const logModalText = await ownerPage.getByTestId('incident-log-modal').innerText();
      assert(logModalText.includes('Acknowledged message'), 'Audit log is missing "Acknowledged message" receipt entry');
      assert(logModalText.includes('Taking off'), 'Audit log is missing drone "Taking off" event');
      assert(logModalText.includes('Ended:') && logModalText.includes('Simulator'), 'Audit log is missing Ended timestamp or Simulator fault entries');

      // Ensure no download log button exists per FR-1.5 spec
      const dlCount = await ownerPage.getByTestId('incident-log-modal').getByRole('button', { name: /download/i }).count();
      assert(dlCount === 0, 'Unexpected log download button found in IncidentLogModal');

      // Direct post-close message mutation MUST return 409
      const postClose = await apiJson(`/api/incidents/${incidentId}/messages`, {
        method: 'POST',
        headers: { 'x-owner-token': ownerToken },
        body: JSON.stringify({ text: 'Illegal post-close mutation' }),
      });
      assert(postClose.status === 409, `Expected 409 on closed incident message mutation, got ${postClose.status}`);
      return 'eviction, audit trail & 409 close lock verified';
    });

    await runCheck('Level 3', 'L3.3', 'Cockpit cross-owner Incident History & closed media/pin debrief parity', { owner: ownerPage }, async () => {
      await ownerPage.goto(WEB_URL, { waitUntil: 'domcontentloaded' });
      await ownerPage.getByTestId('incident-history-btn').waitFor({ state: 'visible', timeout: 10000 });
      await ownerPage.getByTestId('incident-history-btn').click();
      const histModal = ownerPage.getByTestId('incident-history-modal');
      await histModal.waitFor({ state: 'visible', timeout: 8000 });
      await histModal.getByText('E2E Blind Hazmat Drill').first().waitFor({ state: 'visible', timeout: 8000 });
      await histModal.locator('button.history-item-btn').filter({ hasText: 'E2E Blind Hazmat Drill' }).first().click();
      const logModal = ownerPage.getByTestId('incident-log-modal');
      await logModal.waitFor({ state: 'visible', timeout: 8000 });
      const text = await logModal.innerText();
      assert(text.includes('Shared Feed (1)') && text.includes('Map Pins (1)'), `Expected Shared Feed (1) & Map Pins (1) in closed report, got:\n${text.slice(0, 400)}`);
      return 'cockpit history + feed/pin debrief verified';
    });
  } finally {
    if (activeCreatedIncidentId && activeCreatedOwnerToken) {
      await apiJson(`/api/incidents/${activeCreatedIncidentId}/end`, {
        method: 'POST',
        headers: { 'x-owner-token': activeCreatedOwnerToken },
      }).catch(() => undefined);
    }
    await apiJson('/api/control/fault', { method: 'DELETE' }).catch(() => undefined);
    await browser.close();
    stopBridge?.();
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const summary = {
    webUrl: WEB_URL,
    apiUrl: API_URL,
    ranAt: new Date().toISOString(),
    total: results.length,
    passed,
    failed,
    results,
  };
  await fs.writeFile(path.join(EVIDENCE_DIR, 'report.json'), JSON.stringify(summary, null, 2));

  console.log('\n=== BLIND E2E SUMMARY ===');
  for (const r of results) {
    console.log(`${r.status.padEnd(4)} | ${r.level.padEnd(7)} | ${r.id} | ${r.title} (${r.durationMs}ms)`);
  }
  console.log(`Total: ${results.length}, Passed: ${passed}, Failed: ${failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal E2E runner error:', err);
  process.exit(1);
});
