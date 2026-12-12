# Live Incident Response — Design & Testing Document

> **Living Submission Draft** *(Current build through Section 7.5 `FR-5.1`–`FR-5.3` + Observer Read-Only; Part 2 toggleable bug-injection harness scheduled next.)*

## 1. Agent Orchestration & Build Structure

Rather than prompting coding agents to generate everything in one pass, I ran a strict **contract-first, section-by-section ADLC workflow** tracked in `requirements_checklist.md`:

1. **Contract Before Code**: Shared types, Socket.IO topics, freshness thresholds (`3s / 10s / 30s`), REST DTOs, and WebRTC signaling live exclusively in `protocol/src/index.ts`. Services never cross-import.
2. **Plan -> Align -> Implement -> Live Verify**: For each section (`§7.1`–`§7.4`), architecture trade-offs were aligned interactively first, implemented across protocol/backend/frontend, verified via offline container `tsc` + Vitest suites, rebuilt with Docker Compose, and visually inspected on desktop and mobile viewports before finalizing.
3. **Scoped Delegation**: Multi-tab live fault audits and broad file lookups used dedicated subagents (`browser` / `research`), while implementation stayed localized and verified against container health and `90` automated tests.

## 2. Product Architecture & Simplifications

Built atop the FlytBase Cockpit starter kit (`protocol`, `backend`, `simulator`, `frontend`, plus MediaMTX WHEP video):

- **Isolated Incident Room & Perimeter (`FR-1.1`, `FR-1.6`)**: Main Cockpit (`/`) remains the fleet operator console. Incidents open in `/incident/:id`, where backend Socket.IO middleware and HTTP guards scope `devices`, telemetry, tracks, and media exclusively to assigned drones, paired docks, and same-incident members. Incident tokens cannot send flight commands (`403` / socket ack rejection).
- **Zero-Account Hierarchical Onboarding (`FR-1.2`–`FR-1.5`)**: Owner generates high-entropy `responderToken` & `observerToken` links + local SVG QR codes (`qrcode`). Responders/Observers can generate downstream sub-invites (Observers restricted to Observer invites), forming a collapsible folder-tree Roster with scoped subtree Kick and Leave cascade prompts. Rejoins deduplicate by `clientId`; rotation/kicks emit `incident:revoked` and cut sockets immediately.
- **Synchronized Live Picture & Multi-Drone Resilience (`FR-2.1`–`FR-3.3`)**: Responses carry `serverTime` for skew-free timers. Participants stream browser GPS (plus Control Panel `Auto-Move Simulation`) with Green/Yellow/Gray pins. Map renders original (amber dashed) vs. updated (coral solid) zones together. Dynamic attribute discovery renders arbitrary telemetry fields alongside per-stream freshness (`Live`/`Delayed`/`Stale`/`Disconnected`/`Unavailable`), 9-fault anomaly diagnostics, persisted Single/All WHEP switching, and a 15-second Owner Low-Battery RTH prompt.
- **Context-Linked Collaboration, Review & Read-Only Controls (`FR-4.1`–`FR-5.3`)**: Upper-right vertical rail (`Roster`, `Feed`, `Chat`, `Pins`) keeps both desktop and mobile unobstructed (`video-tile` stays clean bottom-left, active tab toggles closed, `Locate` auto-closes). Members share compact Feed photos/clips, **Snap Drone Frame**, P2P WebRTC video (`LIVE` roster badge), `@mention` Chat (`@all`, `@fire`, `@droneteam`, `@name`) with toast **Acknowledgments**, and Pins/Lines/Sectors (`AnnotationDetailModal` context inspection). Owner or Responders can right-click any Observer to toggle **Read-Only Mode** (`403` mutation guard). Late joiners (>30s) automatically receive a chronological **Situation Brief** (`Brief` button available anytime), while closed incidents lock mutations (`409`), log simulator/fault events, and open a searchable 5-tab **Incident Log File** and cross-owner **Incident History** with full media review.

| Intentional Simplification | Rationale & Production Path |
|---|---|
| **In-memory store (`IncidentManager`)** + media buffers (`<= 8 MB`) | Zero external DB friction; swap backing `Map`s for Postgres/Redis + S3 presigned URLs cleanly behind `IncidentManager`. |
| **Capability tokens + `clientId`** instead of user login | Meets zero-account rapid onboarding (`FR-1.3`); easy to layer OIDC behind `resolveCaller()`. |
| **Client-mesh WebRTC (`participant:rtc`)** via Socket.IO | Zero extra media infrastructure; scales to LiveKit/Mediasoup SFU if >10 concurrent field streams are needed. |

## 3. Testing System & Ground-Truth Verification *(Vitest Live + Part 2 In Progress)*

Unit checks alone cannot guarantee a live geospatial/video UI is healthy. Verification combines three layers (with the standalone **Part 2 autonomous E2E harness** scheduled next alongside `§7.5`–`§8`):

- **Ground-Truth Oracle**: Telemetry values, drone coordinates, and active faults are pulled directly from the simulator/backend control API (`/api/health`, `/api/control/*`, `/api/incidents/:id`) and compared semantically against DOM freshness badges, track origins, and WebRTC/Canvas progression—avoiding brittle pixel diffs.
- **3-Level Coverage Matrix**:
  - **Level 1 (Single-User UI)**: Essential incident creation, double-join prevention, upper-right vertical rail toggle-close & Locate auto-close, compact Feed/Chat viewport scrolling, `AnnotationDetailModal` open/edit permissions.
  - **Level 2 (Live Map, Telemetry, Video Sync)**: Dock-anchored flight tracks, original vs. updated incident polygons, `TelemetryPanel` custom fields, `computeFreshness()` state transitions (`3s/10s/30s`), and WHEP freeze/degrade detection.
  - **Level 3 (Multi-User, Fault Tolerance, Security & Audit)**: Multi-context browser sessions verifying scoped `403` isolation, `@fire`/`@all`/`@droneteam` tag routing + required acknowledgment counts, `incident:revoked` cutoff, Control Panel fault sweeps (`freeze`, `stutter`, `degrade`, `flicker`, `delay`, `drop`, `offline`, `kick`), and chronological closed `IncidentLogReport` parity.

## 4. Planned Toggleable Bug Injection Suite *(Part 2)*

Alongside `§7.5`, we will add runtime `--bug=<id>` flags representing real operational failures:
1. `double-join`: Disables Join lock + `clientId` dedup -> caught by duplicate Roster check.
2. `stale-looks-live`: Masks delayed/dropped timestamps -> caught by Control Panel `socket-drop`/`delay` oracle assertion.
3. `video-label-mismatch`: Switches header label without changing active WHEP track -> caught by verifying stream source vs. selected drone tab.
4. `scope-leak`: Exposes unassigned fleet drone or allows observer edit on others' annotations -> caught by multi-role `403`/scoping check.
5. `missing-ack-log`: Drops `@tag` acknowledgment timestamp from closed log -> caught by `IncidentLogReport` audit parity check.

## 5. Cost, Flakiness, Tools & Two-Week Roadmap

- **Cost & Flakiness Control**: Deterministic simulator PRNG (`simulator/src/rng.ts`), `serverTime` offset sync (`utils/time.ts`), offline Vitest suites (`92` passing tests in ~4s) for fast inner loops, and semantic Playwright checks targeted at real state synchronization rather than per-frame LLM polling.
- **Tools & Models**: Docker Compose (`node:20-alpine`, MediaMTX, Vite, CesiumJS, Zustand, Vitest, Supertest, Express, Socket.IO, Playwright subagents, Gemini/Antigravity coding agents).
- **With Two More Weeks**: Add Postgres + S3 persistence, SFU/TURN relay for WAN participant streams, complete Part 2 poor-network mobile regression sweeps, and signed PDF/CSV debrief exports.
