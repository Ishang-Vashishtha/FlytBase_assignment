# Implementation Status & Architecture Inventory — Live Incident Response

Full start-to-now technical ledger detailing **approach, internal logic, exact file locations, exported functions/methods/components, API/Socket contracts, and automated test suites** across `protocol`, `backend`, `simulator`, and `frontend`.

---

## Current Verification Baseline

- **TypeScript (`tsc --noEmit`)**: Passing across `protocol`, `backend`, `simulator`, `frontend`.
- **Vitest (`92` passing tests across `19` test files)**:
  - `protocol`: `2` tests (`protocol/tests/topic.test.ts`)
  - `backend`: `27` tests (`backend/tests/api.test.ts`, `backend/tests/faults.test.ts`, `backend/tests/incidents.test.ts`)
  - `simulator`: `13` tests (`simulator/tests/drone.test.ts`, `simulator/tests/world.test.ts`)
  - `frontend`: `50` tests across 13 files (`src/utils/time.test.ts`, `src/utils/participantState.test.ts`, `src/socket/socket-client.test.ts`, `src/store/incident.store.test.ts`, `src/store/telemetry.store.test.ts`, `src/components/DeviceList.test.tsx`, `src/components/LowBatteryRthPrompt.test.tsx`, `src/components/TelemetryPanel.test.tsx`, `src/components/VideoTile.test.tsx`, `src/components/ParticipantsTree.test.tsx`, `src/components/IncidentHistoryModal.test.tsx`, `src/pages/CockpitPage.test.tsx`, `src/pages/IncidentRoomPage.test.tsx`)
- **Live Docker Stack (`docker compose ps`)**: `backend` (healthy on `:4000`), `frontend` (Vite dev on `:4010`), `simulator` (`4100`), `video` (MediaMTX `:8889/:8554/:8189`).

---

## 1. Shared Protocol Contract (`protocol/src/index.ts`)

- **Approach & Logic**: Single contract shared by `backend`, `simulator`, and `frontend`; zero cross-service imports. Defines MQTT-like topic helpers (`topic()`, `parseTopic()`), freshness thresholds (`FRESHNESS_LIVE_MS = 3000`, `FRESHNESS_DELAYED_MS = 10000`, `FRESHNESS_STALE_MS = 30000`, `computeFreshness()`), simulator commands (`CommandType`), fault kinds (`FAULT_KINDS`), and all Incident domain schemas.
- **Incident Topics & Events**:
  - `INCIDENT_TOPIC` (`'incident:active'`), `INCIDENT_PARTICIPANTS_TOPIC` (`'incident:participants'`), `INCIDENT_ACTIVITY_TOPIC` (`'incident:activity'`), `INCIDENT_OBSERVATIONS_TOPIC` (`'incident:observations'`), `INCIDENT_ANNOTATIONS_TOPIC` (`'incident:annotations'`), `INCIDENT_MESSAGES_TOPIC` (`'incident:messages'`)
  - Non-topic events: `INCIDENT_REVOKED_EVENT` (`'incident:revoked'`), `PARTICIPANT_RTC_EVENT` (`'participant:rtc'`)
- **Core Interfaces**: `Incident`, `IncidentLocation`, `IncidentLocationChange`, `IncidentInvites`, `InviteIssuer`, `IncidentParticipant`, `ParticipantLocation`, `ParticipantLiveStreamInfo`, `ParticipantRtcSignal`, `IncidentActivityEvent`, `FieldObservation`, `FieldObservationMedia`, `IncidentContextRef`, `IncidentAnnotation`, `IncidentChatMessage`, `ChatTagTarget`, `MessageAck`, `IncidentLogEntry`, `IncidentLogReport`, `IncidentHistoryItem`.

---

## 2. Simulator & Control Plane (`simulator/src/*`, `backend/src/control/*`)

### Simulator State Machine & Dynamic Attributes
- **`simulator/src/rng.ts`**: Deterministic seeded PRNG (`Mulberry32`) ensuring reproducible flight & weather curves.
- **`simulator/src/drone.ts` (`Drone` class)**:
  - Flight state machine (`tick()`) driving `standby -> taking_off -> in_flight -> landing -> standby`, telemetry attributes (`battery`, `attitude`, `global_position`, `flight_status`, `heartbeat`, `video`, `alerts`).
  - **Low-Battery RTH Logic (FR-2.3)**: Computes reserve battery needed to reach home dock; when threshold hits, enters low-battery RTH decision flow and executes `rth_confirm` or `rth_continue` commands (`command()`).
- **`simulator/src/world.ts` (`World` class)** & **`simulator/src/dock.ts`**: Multi-drone + paired dock registry supporting runtime `addDrone()`.
- **`simulator/src/control-server.ts` (`createControlServer(world)`)**: HTTP control endpoints used by backend (`POST /sim`, `POST /command`, `POST /drones`, `GET /devices`).

### Backend Control & Fault Injection
- **`backend/src/control/faults.ts` (`FaultController`)**: Implements timing/probability windows for `socket-kick`, `socket-refuse`, `socket-delay`, `socket-drop`, `sim-offline`, `video-freeze`, `video-stutter`, `video-degrade`, `video-flicker`.
- **`backend/src/control/video.ts` (`VideoController`)**: Manages MediaMTX RTSP/WHEP paths (`video/samples/*.mp4` rotated per drone) and active/faulty stream modes.
- **`backend/src/control/router.ts` (`controlRouter`)** & **`backend/public/dashboard.html`**:
  - Exposes `/api/control/sim`, `/api/control/command`, `/api/control/drones`, `/api/control/faults`, `/api/control/telemetry` (FR-3.3 Custom Telemetry Injector), and `/api/control/participant-sim` (FR-2.2 Auto-Move Simulation toggle).
  - Dashboard disables Takeoff/Land buttons once triggered in context and provides fault & participant simulation triggers.

---

## 3. Backend Incident Core, Scoping, Streaming & Audit (`backend/src/*`)

### Socket Hub & Track History
- **`backend/src/socket/server.ts` (`attachSocket`)**:
  - Socket.IO handshake middleware reading `auth.incidentId`, calling `authorizeIncident()` -> attaches `socket.data.incident`. Rejects invalid/kicked/closed sessions (`unauthorized_incident`).
  - Topic isolation via `canSubscribe` & `scopeTopicForIncident`: strips fleet `devices` to incident drones + paired docks; replays snapshots on Subscribe for `INCIDENT_PARTICIPANTS_TOPIC`, `INCIDENT_ACTIVITY_TOPIC`, `INCIDENT_OBSERVATIONS_TOPIC`, `INCIDENT_ANNOTATIONS_TOPIC`, `INCIDENT_MESSAGES_TOPIC`.
  - Rejects `CLIENT_EVENTS.COMMAND` (`ack({ ok: false, error: 'Incident access does not allow flight commands' })`) for incident sockets.
  - `PARTICIPANT_RTC_EVENT` relay: stamps server-verified `fromParticipantId` and routes WebRTC `watch`/`offer`/`answer`/`ice`/`stop` strictly to matching `toParticipantId` within the same `incidentId`.
  - `revokeIncidentAccess()` & `syncIncidentDevices()`: forces immediate disconnect on kick/rotate/end or drone reassignment.
- **`backend/src/socket/tracks.ts` (`TrackHistoryStore`)**: Records dock-anchored outbound `track` & separate `returnTrack` histories (`getTracks`) so late joiners see trajectories starting from the dock.
- **`backend/src/app.ts` (`createApp`)**:
  - Dynamic attribute discovery (`recordDiscoveredAttribute()`, `enrichDevices()`), custom telemetry injection publishing (`onTelemetryInject`), `12mb` JSON parser on `/api/incidents/:id/observations`, `participantSim` 2s movement stepper, HTTP `403` scoping guards on `/api/devices` & `/api/tracks`.

### Incident Manager & HTTP Routes
- **Files**: `backend/src/incidents/manager.ts` (`IncidentManager`, `IncidentError`), `backend/src/incidents/router.ts` (`incidentsRouter`), `backend/src/incidents/manager` methods:
  - **Lifecycle (FR-1.1, FR-1.5, FR-2.1)**: `create()`, `update()`, `end()`, `getActive()`, `getById()`, `listClosedHistory()`, `getLogReport()`. Enforces single active incident per session, logs every settings edit (`Title`, `Location`, `Severity`, `Drones`, etc.) and tracks `locationHistory` (FR-2.4) for original vs. current zone comparison.
  - **Invites & Hierarchical Roster (FR-1.2, FR-1.3, FR-1.4)**:
    - `mintInvite()`, `createInvite()`, `deleteInvite()`, `rotateInvites()`, `join()`, `leave()`, `kickParticipant()`, `revokeCascade()`, `isInSubtree()`, `collectActiveSubtreeIds()`.
    - Supports per-issuer `responder`/`observer` invites (Observers limited to `observer` invites), sequential fallback naming (`Invited by Owner #N`, `Invited by Responder #N`), `clientId` rejoin deduplication, `kickedClientIds` per-incident banlist, subtree cascade kick/leave options, and online/disconnected/left presence tracking (`setParticipantConnected()`).
  - **GPS & Simulated Movement (FR-2.2)**: `updateParticipantLocation()`, `stopParticipantLocation()`, `applyParticipantLocation()`, `stepParticipantSimulation()` (with deterministic bearing + throttling + movement logging).
  - **Telemetry & Stream Auditing**: `recordTelemetry()` logs drone takeoff/in_flight/landing/landed, throttled movement updates (`8s–15s` / `50m` / `25°`), alerts, drone `video` stream transitions, and throttled custom telemetry attributes.
  - **Field Feed & Live Video (FR-4.1)**: `addObservation()`, `getObservations()`, `getObservationMedia()`, `setParticipantLiveStream()` (`active`, `'camera' | 'screen'`, clears on disconnect/leave). Media blobs scoped by incident auth (`GET /api/incidents/:id/observations/media/:mediaId`).
  - **Map Annotations (FR-4.3)**: `createAnnotation()`, `updateAnnotation()`, `deleteAnnotation()`, `getAnnotations()`, `assertCanEditAnnotation()`. Enforces Owner/Responder edit-all vs. Observer edit-own (`403`).
  - **Observer Read-Only Control (Owner & Responder Roster Right-Click)**: `setParticipantReadOnly()`, `assertCanContribute()`. Lets Owner or any Responder toggle `readOnly` on any Observer via `POST /api/incidents/:id/participants/:participantId/read-only` (clears live video stream if enabled, emits `participant_readonly_changed`, and returns `403` on `/observations`, `/live-stream`, `/annotations`, `/messages`, `/ack`, and `/invites` while `readOnly` is active).
  - **Late-Joiner Brief, Simulator Event Auditing & Closed Media Review (FR-5.1 – FR-5.3)**:
    - `getBrief()` (`GET /api/incidents/:id/brief`) serves chronological logs, active pins, shared feed, and messages to any authorized room member (`Owner`, `Responder`, `Observer`).
    - `recordSimulatorEvent()` attached to `controlRouter` (`POST /sim`, `POST /command`, `POST /drones`, `DELETE /drones/:id`, `POST /video`, `POST/DELETE /fault`, `POST /participant-sim`, `POST /telemetry`) logs all control & fault events (`category: 'simulator'`) into the active incident record.
    - `getObservationMedia()` allows Cockpit/Owner review of closed incident media while blocking `participantToken`/`inviteToken` with `403`. Every closed mutation endpoint strictly enforces `409 Conflict`.
  - **Chat, `@mention` Tagging & Required Acks (FR-4.2, FR-4.4)**:
    - `resolveMessageTags()` parses `@all`, `@responders`, `@observers`, `@droneteam`/`@drone`/`@owner`, responder group tags (`@fire`, `@police`, `@medical`, `@hazmat`, `@security`, `@search`, `@command`, `@other`), exact/unambiguous `@Name`, plus `mentionParticipantIds`.
    - `createMessage()` & `acknowledgeMessage()` stamp server `createdAt`/`ackedAt`, populate `normalizeContextRef()` (`annotationId`, `droneId`, `droneSnapshot`, `replyTo...`), and log full tag & acknowledgment records to `IncidentLogReport`.
- **REST Endpoints (`backend/src/incidents/router.ts`)**:
  - `GET/POST /api/incidents`, `GET /api/incidents/history`, `GET/PATCH /api/incidents/:id`, `POST /api/incidents/:id/end`, `GET /api/incidents/:id/log`, `GET /api/incidents/:id/brief`, `POST /api/incidents/:id/join`, `POST /api/incidents/:id/leave`
  - `GET /api/incidents/:id/invites`, `POST /api/incidents/:id/invites`, `DELETE /api/incidents/:id/invites/:target`, `POST /api/incidents/:id/invites/rotate`
  - `GET /api/incidents/:id/participants`, `POST /api/incidents/:id/participants/:participantId/kick`, `POST /api/incidents/:id/participants/:participantId/read-only`, `GET /api/incidents/:id/activity`
  - `POST/DELETE /api/incidents/:id/location`, `POST /api/incidents/:id/live-stream`
  - `GET/POST /api/incidents/:id/observations`, `GET /api/incidents/:id/observations/media/:mediaId`
  - `GET/POST /api/incidents/:id/annotations`, `PATCH/DELETE /api/incidents/:id/annotations/:annId`
  - `GET/POST /api/incidents/:id/messages`, `POST /api/incidents/:id/messages/:msgId/ack`

---

## 4. Frontend Application (`frontend/src/*`)

### State, Transport, Hooks & Utilities
- **`frontend/src/api/incidents.ts`**: Typed REST wrappers (`createIncident`, `fetchIncident`, `fetchIncidentHistory`, `fetchIncidentLog`, `joinIncident`, `leaveIncident`, `kickParticipant`, `createInvite`, `deleteInvite`, `rotateInvites`, `updateIncident`, `updateParticipantLocation`, `stopParticipantLocation`, `updateLiveStream`, `fetchObservations`, `createObservation`, `observationMediaUrl`, `fetchAnnotations`, `createAnnotation`, `updateAnnotation`, `deleteAnnotation`, `fetchMessages`, `createMessage`, `acknowledgeMessage`). Also calls `syncServerTime()` from `serverTime` fields.
- **`frontend/src/socket/socket-client.ts` (`SocketClient`)**: Auto-reconnects on server-initiated kick/handshake refusal, maintains ref-counted subscriptions, passes `incidentId` + `ownerToken`/`participantToken` in handshake auth, exposes `emit()` for `PARTICIPANT_RTC_EVENT`.
- **`frontend/src/store/telemetry.store.ts` (`useTelemetryStore`)**: Holds device data, custom attributes, dock-anchored tracks + dashed green `returnTrack`, freshness timestamps, signal drop/delay health metrics (`signalHealth`), video health (`videoHealth`), pan requests (`panTo`, `panToCoord`), persisted `selectedDeviceId`, and `alerts` queue (`pushAlert` supporting `actionLabel`, `actionCoord`, `onAction`).
- **`frontend/src/store/incident.store.ts` (`useIncidentStore`)**: Manages active owner incident, `ownerTokensByIncident` history tokens, drawer visibility, and Cesium incident boundary drawing state (`drawingMode`, `draftPoints`).
- **`frontend/src/hooks/useDeviceSubscriptions.ts`**: Dynamically subscribes to all base + discovered telemetry attributes (`telemetryAttributes`) for visible devices.
- **Utilities**:
  - `frontend/src/utils/time.ts`: `syncServerTime()`, `syncedNow()`, `formatElapsed()`, `formatClockTime()`.
  - `frontend/src/utils/participantState.ts`: `getParticipantVisualStatus()` (`online` / `disconnected` / `offline` >60s), `formatRelativeAge()`, `getParticipantLastSeenTs()`.
  - `frontend/src/utils/dynamicTelemetry.ts`: `extractDynamicTelemetryFields()` flattening arbitrary custom telemetry JSON payloads.
  - `frontend/src/utils/snapVideoFrame.ts`: `captureActiveDroneFrame()` reading `data-drone-id` `<video>` elements into PNG base64 snapshots.

### UI Components & Pages
- **`frontend/src/pages/CockpitPage.tsx`**: Main fleet cockpit (`/`), `IncidentPanel` launchpad (minimal creation: title + map pin/polygon + drone selection), live `ACTIVE` incident timer, and combined multi-owner `IncidentHistoryModal`.
- **`frontend/src/pages/IncidentRoomPage.tsx`**: Separated room (`/incident/:id`):
  - Onboarding / recovery gate (`Join` double-submit guard, persisted `flytbase_participant_name` & `flytbase_responder_type`, `#N` fallback preview, Locked Retry & URL/token recovery, Revoked/Closed screens).
  - Live GPS `watchPosition` streamer (default ON for Owner/Responders, opt-in for Observers).
  - Left collapsible device/telemetry drawer (`DeviceList`, `TelemetryPanel` with unified freshness + 9-fault anomaly diagnostics + Observer telemetry toggle + dynamic custom fields).
  - Upper-right vertical Collaboration Rail (`Roster`, `Feed`, `Chat`, `Pins` buttons stacked vertically on both desktop & mobile, highlight badge when tag ack pending, click active section twice to close, any `Locate` click auto-closes popover and pans map).
  - Low-battery 15s timeout Owner RTH modal (`LowBatteryRthPrompt`).
  - Live WebRTC broadcaster handler (`PARTICIPANT_RTC_EVENT`) + `LiveParticipantStreamModal` + `AnnotationDetailModal`.
- **`frontend/src/components/CesiumMap.tsx` (`CesiumMap`)**:
  - Renders drones (`GLB` models with `/assets/...`), docks, height drop-lines, outbound `track` + dashed green `returnTrack`, incident current coral zone + toggleable amber dashed `ORIGINAL ZONE` (`showPreviousZone`), status-colored participant pins (`online` green, `disconnected` yellow, `offline` gray), `Site:` observation pins, and category-colored `IncidentAnnotation` points/polylines/polygons (plus live annotation drawing & click-to-inspect entity picking).
- **Collaboration & Video Components**:
  - `VideoTile.tsx` & `whep.ts`: Multi-drone WHEP streaming (`All` / `Single` + selected drone persisted in `localStorage`, black-screen/frozen/degraded detection, `Expand`).
  - `ParticipantsTree.tsx`: Collapsible hierarchical invite folder-tree with `LIVE` camera icon in front of active streamers, `@Tag` shortcut button, scoped Kick/Leave cascades, plus hosted tabs (`Feed`, `Chat`, `Pins`, `Activity`). Clicking active tab twice closes the popover.
  - `FieldFeedView.tsx`: Camera/Screen `Go Live` controls, compact `112x74` photo/video thumbnails + lightbox, `Snap Drone Frame` (attaching drone coords/battery/altitude snapshot), GPS tag, annotation selector, `Discuss` & auto-closing `Locate`.
  - `ChatPanelView.tsx`: Quick tag chips (`@all`, `@droneteam`, `@responders`, active `@<type>`), live `@` autocomplete, one-tap quick replies, Priority toggle, context selector (`Pin`, `Drone`, `Reply`), `Action Required` pending-ack banner, `Acknowledge` button + `Ack X/Y` breakdown, bounded recent-message scrolling viewport (`max-height: 122px`).
  - `AnnotationsPanelView.tsx` & `AnnotationDetailModal.tsx`: Shape/category drawing & editing (`Owner`/`Responder` all vs `Observer` own), clicking a map annotation opens `AnnotationDetailModal` showing full creation/update history, attached Feed items, linked Chat messages/acks, and one-tap **`🛸 Look Here`** (`onAskDroneLook`) sending a priority `@droneteam` request linked to the marker coordinate (`XC-2`).
  - `InviteLinksSection.tsx`, `QrCodeSvg.tsx`, `IncidentSettingsFields.tsx`, `SituationBriefModal.tsx` (auto-opens once on entry for >30s late joiners + persistent `Brief` button), `IncidentLogModal.tsx` (5 reviewer tabs: `Timeline` + search + `Simulator` filter, `Who & When`, `Shared Feed` thumbnails/lightbox, `Chat & Acks`, `Map Pins`), `IncidentHistoryModal.tsx`, `AlertToasts.tsx` (supports `Acknowledge`, `Locate`, & `Jump to Incident` callbacks).

---

## 5. Non-Functional Hardening, Extensions (`NFR-1`–`NFR-5`, `XC-1`–`XC-3`) & Blind Testing Suite

### NFR & Cross-Cutting Additions
- **Backend Health, Stationary & Simulator Watchdog (`backend/src/incidents/manager.ts`, `backend/src/app.ts`)**:
  - `IncidentManager.checkActiveHealthAndStationary(now, stationaryThresholdMs = 120_000)` runs on a 2s interval in `app.ts` to log telemetry freshness transitions (`live -> delayed -> stale -> disconnected -> recovered`) using `computeFreshness()`, and emits deduped `'stationary_warning'` activity + warning toast (with `Locate` action) when an active responder stays stationary >=120s.
  - `IncidentManager.recordSimConnectionChange(connected)` logs simulator connect/disconnect events directly into the active incident timeline (`simulator` category).
  - `POST /api/incidents/:id/client-event` (`reportClientEvent()` in `backend/src/incidents/manager.ts`, `frontend/src/api/incidents.ts`) logs client-side WebRTC `video_health` transitions (`frozen`, `flicker`, `degraded`, `stutter`, `reconnecting`, restored `live`) from `VideoTile.tsx`.
- **Network Resilience & Priority Degradation (`frontend/src/pages/IncidentRoomPage.tsx`, `frontend/src/components/VideoTile.tsx`)**:
  - **Offline Auto-Queue (`NFR-3.1`)**: `IncidentRoomPage.tsx` queues failed network/offline Chat sends, Acknowledgments, and Field Feed posts (`shouldQueueOffline()`, never swallowing 4xx auth/read-only/closed errors) and replays them sequentially when `socketClient` or `window.online` recovers.
  - **Low-Bandwidth Priority Degradation (`NFR-3.2`)**: In `All` multi-drone grid mode (`VideoTile.tsx`), when `signalHealth` lag/drops or `videoHealth` stutter/degrade or socket reconnect are detected, secondary background video feeds auto-pause (`paused (low-bw)`) to preserve telemetry + active focused FPV, with an explicit operator `Override` button.
- **Blind Bug Catch Fixes Discovered Live (`frontend/src/pages/IncidentRoomPage.tsx`, `frontend/src/styles.css`)**:
  - Fixed React 18 deferred updater race in `INCIDENT_MESSAGES_TOPIC` subscription using `seenMessageIdsRef` so `@mention` tag toast alerts pop reliably in Chrome.
  - Fixed `briefAutoShownRef` check key (`${incident.id}:${role}`) so `SituationBriefModal` checks late-joiner >30s status once per entry and does not interrupt early joiners at 30s.
  - Fixed Incident Room `.toasts` overlap over the upper-right `Roster / Feed / Chat / Pins` vertical rail (`.cockpit:has(.participants-widget) .toasts` centered top-map on desktop, `right: 84px` on mobile, `pointer-events: none` wrapper).

### Runtime-Toggleable Bug Switch Registry (`FR-1`–`FR-5` / Levels 1–3)
- **Backend Registry & Control Endpoints (`backend/src/bugs.ts`, `backend/src/app.ts`)**:
  - `bugRegistry` + `GET/POST /api/__bug_switch` (emitting `'debug:bugs'` over Socket.IO) + CLI helper `scripts/bug.mjs` (`status | on <id...> | disable <id> | off`).
  - Frontend live mirror (`frontend/src/utils/bugFlags.ts`: `initBugFlagsSync`, `hasInjectedBug`, `useInjectedBugs`, `setInjectedBugsForTest`).
  - 6 toggleable defects: `double_join`, `stale_looks_live`, `video_label_mismatch`, `scope_leak`, `missed_ack_log`, `closed_mutation_leak`.

### Blind Multi-Browser E2E Harness (`tests-e2e/`)
- **Blind Containerized Runner (`tests-e2e/Dockerfile`, `tests-e2e/package.json`, `tests-e2e/run.mjs`)**:
  - Built atop `mcr.microsoft.com/playwright:v1.50.1-noble` + Google Chrome (`channel: 'chrome'` for H.264 WebRTC decoding) with a local TCP/UDP bridge + SDP ICE translation inside `flytbase_default` (`0` knowledge of `/api/__bug_switch` or `bugs.ts`).
  - **9 Blind Assertions Across Levels 1–3** (`L1.1`–`L1.3`, `L2.1`–`L2.3`, `L3.1`–`L3.3`): drives 4 real browser contexts (`Owner 1440×900`, `Responder 1366×850`, `Observer 1280×800`, `Mobile 390×844`) against Control API telemetry/fault oracles, canvas frame pixel diffs, Drone Snap Feed, Pin Draw + `@droneteam Look Here`, Offline Action Auto-Queue (`NFR-3.1`), and Cockpit `Incident History` debrief.
  - **Verified Results**:
    - Clean build (`0` bugs): **`9/9` PASS** (`Total: 9, Passed: 9, Failed: 0`).
    - Injected bugs: Blindly caught all 6 bugs with failure screenshots under `tests-e2e/evidence/bugs*`.
- **Unit & Typecheck Verification Gate**:
  - `tsc --noEmit` across `protocol`, `backend`, `simulator`, and `frontend`: 0 errors.
  - Vitest: `frontend` (**13 files, 52 tests**), `backend` (**3 files, 28 tests**), `simulator` (**2 files, 13 tests**) — **93/93 passing** (`requirements_checklist.md` 100% checked off `[x]`).
