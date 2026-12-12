# Walkthrough Video Script (<= 5 Minutes)

> **Recording Rules from Assignment Brief**:
> - **Max Length**: **5 minutes** (aim for **4:30 – 4:45**).
> - **Voice**: Your **own spoken voice** (no generated/TTS voice-over).
> - **Split**: ~1 min showing injected fault/bug detection live; ~3.5–4 min explaining architecture, agent direction, testing methodology, and judgment in your own words.
> - **Milestone Note**: Updated through **Section 7.5 (`FR-5.1`–`FR-5.3`) + Observer Read-Only Mode**. Update Segments 3 & 4 once NFRs and Part 2 `--bug=` toggle flags are complete.

---

## Pre-Recording Checklist

1. Start Docker stack: `docker compose up -d` in `e:\flytbase`.
2. Confirm `curl http://localhost:4000/api/health` -> `{"status":"ok","simulator":"connected","video":"up"}`.
3. Arrange **3 browser windows/tabs**:
   - **Tab 1 (`http://localhost:4010`)**: Cockpit -> Owner Room.
   - **Tab 2 (Incognito / Mobile viewport)**: Responder (`Fire Crew`) joined via invite link.
   - **Tab 3 (`http://localhost:4000/dashboard`)**: Control Panel (Simulator start/takeoff, Auto-Move Simulation, Custom Telemetry, Fault Injection).

---

## Minute-by-Minute Breakdown

### Segment 1 (0:00 – 0:55) — Agent Orchestration & System Architecture
- **Show**: `requirements_checklist.md` + `protocol/src/index.ts`.
- **Say**:
  - *"Hi, I'm [Name]. I built Live Incident Response on the FlytBase starter kit using a contract-first, single-section ADLC process."*
  - *"Every feature starts by locking schemas and topics in `protocol/src/index.ts`—services never cross-import. We aligned each requirement's UX before coding, verified `tsc` and Vitest (`90` tests), rebuilt Docker, and verified live multi-tab behavior."*
  - *"Architecturally, fleet command stays isolated in Cockpit (`/`), while incidents run in `/incident/:id` with server-enforced socket/HTTP scoping, denial of flight commands, and `serverTime` sync."*

### Segment 2 (0:55 – 2:35) — Live Multi-User Tour (`FR-1.1` through `FR-4.4`)
- **Show & Do**:
  1. **Tab 1 (`:4010`)**: Draw a 4-point zone on Cockpit map, enter title `East Tank Leak`, select `Drone 1` & `Drone 2`, click **Start Incident**. Open room, click **Invite People**, show QR code & copy **Responder Link**.
  2. **Tab 2 (Mobile / Responder)**: Join via link as `Fire Crew` (note remembered name/type & running `ACTIVE` timer). Toggle **Auto-Move Simulation** ON in **Tab 3 (`/dashboard`)** & take off `Drone 1` + inject `thermal_hotspot: 91.4`.
  3. **In Tab 1 / Tab 2**:
     - Point out **Original Zone** vs updated zone toast + dock-anchored track + Single/All WHEP video + dynamic telemetry card.
     - Point out clean **upper-right vertical rail** (`Roster`, `Feed`, `Chat`, `Pins`) keeping the bottom-left VideoTile uncluttered on both desktop & mobile.
     - Open **Pins** -> place a `Hazard` pin (`East Solvent Tank`) -> click it on the Cesium map -> show **`AnnotationDetailModal`** (creator, timestamps, linked Feed & Chat history).
     - Open **Feed** -> click **Snap Drone Frame** linked to `East Solvent Tank`, post compact thumbnail -> start **Go Live (Camera/Screen)** in Tab 2 -> show red **`LIVE`** icon beside Responder in Tab 1 Roster -> click **`LIVE`** to watch live WebRTC feed.
     - Click **`@Tag`** or type `@fire Pull back 50m!` with **Priority** ON -> show Tab 2 immediately getting the unmissable **Acknowledge** Toast + `Ack 1/1` updating live! Show **Brief** button opening chronological `SituationBriefModal` (which also auto-opens for >30s late joiners), and right-click an **Observer** in Roster -> toggle **Enable Read-Only Mode** (`READ-ONLY` badge disables their Feed/Chat/Pins).
- **Say**:
  - Highlight design judgment: *"Why `@mention` tagging with required Acknowledgments instead of separate chat rooms? In an emergency, a firefighter needs an impossible-to-miss alert directly tied to a map pin—plus a timestamped receipt proving they saw it."*

### Segment 3 (2:35 – 3:50) — ~1 Min Demo: Fault & Bug Detection
- **Show & Do**:
  1. Open **Tab 3 (`/dashboard`)** next to **Tab 1 (`/incident/:id`)**.
  2. Inject **Video `Freeze`** & **`Degrade`** -> show Tab 1's drone panel catching `Video: Stale` / `Video Degraded` warnings immediately instead of displaying frozen video as `Live`.
  3. Inject **`Delay telemetry` (1500ms)** then **`Simulator offline`** -> show deterministic freshness transition `Live -> Delayed -> Stale -> Disconnected` keeping old values explicitly marked stale.
  4. *(Part 2 step once wired)*: Flip `--bug=double-join` / `--bug=stale-looks-live` -> run the E2E verifier showing failing trace/evidence -> flip bug off -> green pass!
  5. Click **End Incident** in Tab 1 -> show Tab 2 evicted (`Incident Ended`) -> open **View Log File** showing searchable 5-tab reviewer report (`Timeline` including injected `Simulator` faults, `Who & When`, `Shared Feed` photos, `Chat & Acks` timestamps, `Map Pins`), plus cross-owner access via Cockpit **Incident History**.
- **Say**:
  - *"Live telemetry dashboards fail silently when HTTP stays 200. Every stream tracks server-synced freshness (`3s/10s/30s`) and real WebRTC/media frame progress so stale data never looks current."*

### Segment 4 (3:50 – 4:45) — Testing Strategy, Cost/Flakiness & Roadmap
- **Show**: Terminal showing `92/92` Vitest tests (`protocol`, `backend`, `simulator`, `frontend`) + `design_document.md`.
- **Say**:
  - *"Seeded RNG in `simulator/src/rng.ts`, `serverTime` synchronization, and fast ~4-second offline Vitest gates keep flakiness and cost near zero before any browser sweep runs."*
  - *"Next we complete late-joiner briefs (`FR-5.x`), cross-cutting alerts (`XC-1`–`XC-3`), and our full Part 2 toggleable bug-injection suite. Thanks for watching."*
