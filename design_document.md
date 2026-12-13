# Live Incident Response — Design & Testing Document

> **Final Submission** *(All Functional Requirements `FR-1.1`–`FR-5.3`, Non-Functional Requirements `NFR-1.1`–`NFR-5.2`, Cross-Cutting Extensions `XC-1`–`XC-3`, and Part 2 Blind E2E + Bug-Switch Verification Complete.)*

## 1. Agent Orchestration & Build Structure

Rather than prompting coding agents to generate everything in one pass, I ran a strict **contract-first, section-by-section ADLC workflow** tracked in `requirements_checklist.md`:

1. **Contract Before Code**: Shared types, Socket.IO topics, freshness thresholds (`3s / 10s / 30s`), REST DTOs, and WebRTC signaling live exclusively in `protocol/src/index.ts`. Services never cross-import.
2. **Plan -> Align -> Implement -> Live Verify**: For each section (`§7.1`–`§8`), architecture trade-offs were aligned interactively first, implemented across protocol/backend/frontend, verified via offline `tsc` + Vitest suites, rebuilt with Docker Compose, and tested on desktop & mobile Chrome viewports before checking off items in `requirements_checklist.md`.
3. **Scoped Delegation & Verification**: Multi-tab live fault audits and broad lookups used scoped subagents (`browser` / `research`), while core implementation and the blind `tests-e2e/` runner validated behavior against real running containers (`93` unit tests + `8` multi-browser E2E flows).

## 2. Product Architecture & Simplifications

Built atop the FlytBase Cockpit starter kit (`protocol`, `backend`, `simulator`, `frontend`, plus MediaMTX WHEP video):

- **Isolated Incident Room & Perimeter (`FR-1.1`, `FR-1.6`)**: Main Cockpit (`/`) remains the fleet operator console. Incidents open in `/incident/:id`, where backend Socket.IO middleware and HTTP guards scope `devices`, telemetry, tracks, and media exclusively to assigned drones, paired docks, and same-incident members. Incident tokens cannot send flight commands (`403` / socket ack rejection).
- **Zero-Account Hierarchical Onboarding (`FR-1.2`–`FR-1.5`)**: Owner generates high-entropy `responderToken` & `observerToken` links + local SVG QR codes (`qrcode`). Responders/Observers can generate downstream sub-invites (Observers restricted to Observer invites), forming a collapsible folder-tree Roster with scoped subtree Kick and Leave cascade prompts. Rejoins deduplicate by `clientId`; rotation/kicks emit `incident:revoked` and cut sockets immediately.
- **Synchronized Live Picture & Multi-Drone Resilience (`FR-2.1`–`FR-3.3`)**: Responses carry `serverTime` for skew-free timers. Participants stream browser GPS (plus Control Panel `Auto-Move Simulation`) with Green/Yellow/Gray pins. Map renders original (amber dashed) vs. updated (coral solid) zones together. Dynamic attribute discovery renders arbitrary telemetry fields alongside per-stream freshness (`Live`/`Delayed`/`Stale`/`Disconnected`/`Unavailable`), 9-fault anomaly diagnostics, persisted Single/All WHEP switching, and a 15-second Owner Low-Battery RTH prompt.
- **Resilience, Extensions & Audit Integrity (`NFR-1`–`NFR-5`, `XC-1`–`XC-3`)**: Server 2s watchdog logs telemetry freshness transitions, simulator disconnects, and stationary responders (>120s warning toast + `Locate`). `VideoTile.tsx` logs WHEP faults to `/client-event` and auto-pauses secondary grid feeds under low bandwidth (`Override` allowed). Failed network writes auto-queue on offline and flush on reconnect. `SituationBriefModal` catches late joiners (>30s), while closed incidents enforce HTTP `409` immutability and open a 5-tab **Incident Log File** and cross-owner **Incident History**.

| Intentional Simplification | Rationale & Production Path |
|---|---|
| **In-memory store (`IncidentManager`)** + media buffers (`<= 8 MB`) | Zero external DB friction; swap backing `Map`s for Postgres/Redis + S3 presigned URLs cleanly behind `IncidentManager`. |
| **Capability tokens + `clientId`** instead of user login | Meets zero-account rapid onboarding (`FR-1.3`); easy to layer OIDC behind `resolveCaller()`. |
| **Client-mesh WebRTC (`participant:rtc`)** via Socket.IO | Zero extra media infrastructure; scales to LiveKit/Mediasoup SFU if >10 concurrent field streams are needed. |

## 3. Blind Testing System & Ground-Truth Verification

Unit checks alone cannot guarantee a live geospatial/video UI is healthy. Verification combines Vitest suites (`93/93` passing across `protocol`, `backend`, `simulator`, `frontend`) with a **100% blind containerized Playwright Chrome E2E harness (`tests-e2e/`)** that has zero imports or knowledge of any injected bug flags:

- **Ground-Truth Oracle & Real Pixel Checks**: `tests-e2e/run.mjs` launches 4 concurrent Chrome contexts (`Owner 1440×900`, `Responder 1366×850`, `Observer 1280×800`, `Mobile 390×844`) and checks live DOM/REST/Socket behavior against Control API telemetry (`battery: 67%`), Control fault injections (`video-freeze`, `socket-delay`), and `<video>` 2D canvas frame diffs (`cleanDiff > 49` -> `frozen` detection).
- **3-Level Blind Results (`8/8 PASS` Clean)**:
  - **Level 1 (`L1.1`–`L1.3`)**: Essential incident draw + `ACTIVE` ticking timer + `409` single-incident guard; join double-submit & `clientId` dedup (`Maya=1, Probe=1`); desktop/mobile bounding-box overflow checks & popover toggle-close.
  - **Level 2 (`L2.1`–`L2.3`)**: Oracle battery `67 %` parity & strict `403`/UI drone isolation; H.264 WebRTC canvas frame motion vs `video-freeze` badge parity; `socket-delay` (`2.4s`) triggering `Delayed` freshness labels cleanly.
  - **Level 3 (`L3.1`–`L3.2`)**: Observer GPS OFF & hidden numeric telemetry by default -> `@fire` priority toast + Ack (`1/1`) + right-click `READ-ONLY` (`403` blocked write) -> Invite rotation eviction -> closed `409` lock & audit log parity (`Taking off`, `Acknowledged message`, `Simulator` faults, no download button).
  - **Real Bugs Found Live**: During blind E2E authoring, the runner caught a genuine React 18 deferred-updater race in `IncidentRoomPage.tsx` (`seenMessageIdsRef`) that suppressed live `@mention` toasts and an early-joiner 30s modal trigger—both fixed and verified.

## 4. Toggleable Bug Injection Suite *(Part 2 Verified Blind)*

Operators toggle defects dynamically via `node scripts/bug.mjs on <bug...>` (`POST /api/__bug_switch`) while running the exact untouched `flytbase-e2e` container:
1. `double_join` -> Caught by `L1.2` (`Duplicate responder created: Maya=2, Probe=2`).
2. `scope_leak` -> Caught by `L2.1` (`Expected 403 from /api/devices for participant, got 200`).
3. `video_label_mismatch` -> Caught by `L2.2` (`UI lied about frozen video stream! video-state stayed "live"`).
4. `stale_looks_live` -> Caught by `L2.3` (`Freshness pills stayed falsely Live: "Telemetry: Live (+3.3s)"`).
5. `missed_ack_log` -> Caught by `L3.2` (`Audit log is missing "Acknowledged message" receipt entry`).
6. `closed_mutation_leak` -> Caught by `L3.2` (`Expected 409 on closed incident message mutation, got 201`).

## 5. Cost, Flakiness, Tools & Two-Week Roadmap

- **Cost & Flakiness Control**: Deterministic simulator RNG (`simulator/src/rng.ts`), `serverTime` sync, fast ~15s offline Vitest suites (`93` tests), and deterministic `tests-e2e` waits (~2 min for full 4-browser WebRTC run, zero LLM-in-the-loop cost).
- **Tools & Models**: Docker Compose (`node:20-alpine`, MediaMTX, Vite, CesiumJS, Zustand, Vitest, Supertest, Express, Socket.IO, Google Chrome Playwright container, Gemini/Antigravity).
- **With Two More Weeks**: Add Postgres + S3 persistence, SFU/TURN relay for WAN participant video streams, multi-hour soak & packet-loss cellular throttling benchmarks, and signed PDF/CSV debrief exports.
