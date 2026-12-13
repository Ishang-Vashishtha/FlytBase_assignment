# Live Incident Response — Requirements Checklist

Tracking progress across all functional, non-functional, and cross-cutting requirements from the Product Requirements Document.

---

## Functional Requirements (§7)

### 7.1 Bringing People In (G1; P2)
- [x] **FR-1.1** — An incident owner can start an incident. *(Essentials-only creation, map-drawn point/polygon location, explicit drone assignment, single active incident per owner, editable extra details while active, separated `/incident/:id` room.)*
- [x] **FR-1.2** — Starting an incident gives the owner a secure way to bring others in that can be passed on through any channel. *(Per-issuer Responder & Observer invite links, copyable message, local SVG QR code, Lock Joins, Link Delete/Rotate with cascading disconnect/kick, Responder Type selection persisted in localStorage, sequential `#N` auto-naming, and owner-only collapsible folder-tree Participants view.)*
- [x] **FR-1.3** — Anyone given access can get in without complicated onboarding: no account creation, no install. *(Zero-account URL/QR join, remembered name & responder type in localStorage, double-submit guard, locked-join Retry & token recovery UI, and mobile-first responsive layout with collapsible side panel.)*
- [x] **FR-1.4** — Everyone can see who is part of the incident, and who has joined, left, connected or disconnected. *(Shared collapsible folder-tree Roster for all roles with self `YOU` highlight, active-only count excluding departed users, live `Activity` log & toast alerts for joined/rejoined/left/connected/disconnected/kicked, responder subtree kicks, Owner kick cascade prompt, Observer-to-Observer invites, Leave Incident cascade prompt, rejoin deduplication, and kicked-device banlist.)*
- [x] **FR-1.5** — The incident owner can end the incident. Once it ends, live access stops. *(End Incident available in Cockpit drawer & Owner room with confirmation modal, immediate non-owner socket revocation & `Incident Ended` cutoff, Owner read-only closed summary & `View Log File` report without download, throttled drone telemetry + participant timeline, combined multi-owner Cockpit `Incident History` with `Created by Me`/`Other Owners` filter, and dock-anchored flight tracks for late joiners.)*
- [x] **FR-1.6** — Access covers one incident only. It gives nothing else of the operator's. *(Server-side scoping on `devices` & `incident:active`, telemetry limited to assigned drones + paired docks, live `syncIncidentDevices` unsubscription on drone reassignment, WebSocket `command` rejected for incident sockets, and `403` guards blocking fleet/history/cross-incident HTTP endpoints.)*

### 7.2 A Shared Live Picture (G2; P1, P3)
- [x] **FR-2.1** — Everyone can see the status of the incident and how long it has been running. *(Server `serverTime` clock-skew sync across `/api/incidents`, `/api/incidents/:id`, `/join`; live coral `ACTIVE` button + timer on Cockpit Home & drawer; `ACTIVE`, `Severity`, and `Running` timer on Join screen; `ACTIVE`/`CLOSED` badge + `Started ... · Running ...` / `Ended ... · Duration ...` in Incident Room header & sidebar; Owner `Incident Settings` drawer inside `/incident/:id` with all changes logged to the Incident Log File.)*
- [x] **FR-2.2** — Everyone can see where each participant is, as it changes. *(Live GPS `watchPosition` for Desktop & Mobile across Owner, Responders, and Observers; Control Panel-only **Auto-Move Simulation**; Green/Yellow/Gray pins with name-only map labels; Roster showing Last Seen & Click-to-Locate panning; throttled participant movement logs in Incident Log File.)*
- [x] **FR-2.3** — Everyone can see where each drone is and what it is seeing. *(Multi-drone live WHEP camera tiles with staggered startup + All/Single mode & selected-drone persistence; paired docks shown alongside assigned drones on Incident Room Cesium map; smart minimum-battery Return-to-Dock threshold with `Low Batt · RTH` / `Low Batt · Dock` status badges and Owner-only 15s-timeout Low-Battery RTH prompt.)*
- [x] **FR-2.4** — Everyone can see where the incident itself is, and how that changes. *(Original incident zone rendered in amber dotted lines (`ORIGINAL ZONE`) alongside the current solid coral zone with Hide/Show toggle; per-change `location_changed` live Activity entries; Responder/Observer toast alerts with one-click `Jump to Incident` panning on every location update.)*

### 7.3 Drones (G2; P1, P5)
- [x] **FR-3.1** — One or more drones can be connected from the simulation environment through a common simulator interface. *(Socket.IO `/sim` + HTTP control plane supporting N runtime drones/docks with dynamic telemetry attribute discovery.)*
- [x] **FR-3.2** — For any drone, a participant can see everything about it together: its state, telemetry, position, live view and warnings, and how current each of these is. *(Unified collapsible Drone card combining flight/dock state, per-stream freshness (`Live`/`Delayed`/`Stale`/`Disconnected`/`Unavailable`), real-time fault diagnostics for all 9 socket & video faults, filtered warnings/errors, map Locate & WHEP FPV feed, and default-hidden Observer numeric toggle.)*
- [x] **FR-3.3** — Telemetry fields are not fixed in advance. The product handles whatever fields a drone reports. *(Backend attribute discovery on `DeviceInfo.telemetryAttributes`, dynamic `useDeviceSubscriptions`, recursive dynamic field renderer, plus Control Panel Custom Telemetry injector.)*

### 7.4 Contributing and Communicating (G3; P1, P3, P4)
- [x] **FR-4.1** — Any participant can share what they are seeing on site with everyone in the incident. *(Compact Field Feed popover inside upper-right vertical rail with notes, <=8 MB photo/video clip uploads & lightbox, Snap Drone Frame with telemetry snapshot, GPS tagging, map `Site:` pins, and P2P WebRTC Go Live camera/screen video + clickable Roster `LIVE` icon.)*
- [x] **FR-4.2** — Participants can communicate with each other during the incident, with everyone or with particular people. *(Unified incident Chat + `@mention` tagging for `@all`, `@responders`, `@observers`, `@droneteam`/`@owner`, responder-type groups like `@fire`, and `@Name` + Roster `@Tag` button; one-tap quick replies, Priority flag, interactive `Acknowledge` toast alerts, `Ack X/Y` tracking, and bounded recent-message viewport.)*
- [x] **FR-4.3** — Any participant can point out a specific place, area or thing so that everyone else understands exactly what they mean. *(Interactive Cesium map drawing & rendering for Point Pins, Cutoff Lines, and Sector Polygons with categories, Creator/Owner/Responder edit permissions (`403` for other observers), and `AnnotationDetailModal` history inspection on map click.)*
- [x] **FR-4.4** — What is shared and said stays connected to the context it refers to, so it can be understood later without the person who shared it. *(Structured `IncidentContextRef` linking observations & chat messages to Map Annotations, Drone telemetry snapshots, and Reply quotes with one-click map locate and full persistence in closed logs.)*

### 7.5 History and Review (G6; P6)
- [x] **FR-5.1** — A participant who joins late can understand what has happened so far. *(Automatic late-joiner (>30s) + persistent `Brief` button opening chronological `SituationBriefModal` via `GET /api/incidents/:id/brief`, dock-anchored tracks, zone change history, and pending ack list.)*
- [x] **FR-5.2** — After the incident ends, a reviewer can see its start and end times, who took part and when, participant and drone activity, location and connection changes, everything that was shared, and simulator events. *(5-tab searchable `IncidentLogModal` covering `Timeline` with Simulator/Fault events, `Who & When` participation spans, `Shared Feed` photos/videos, `Chat & Acks`, and `Map Pins`, accessible via Cockpit `Incident History` across all owners + closed media review.)*
- [x] **FR-5.3** — The closed history is read-only. *(All mutation routes enforce `409 Conflict` after end, closed room UI strips writers/draw tools, and right-click Observer Read-Only mode enforces active view-only restrictions for Owner/Responders.)*

---

## Non-Functional Requirements (§8)

### 8.1 Freshness (G4; P5)
- [x] **NFR-1.1** — Every piece of live information is always in exactly one visible state: `Live`, `Delayed`, `Stale`, `Disconnected`, or `Unavailable`.
- [x] **NFR-1.2** — Old or disconnected information never looks live (last known value shown and marked as old when stale).
- [x] **NFR-1.3** — Thresholds between freshness states are defined and consistent across the product.

### 8.2 Devices (G5)
- [x] **NFR-2.1** — Works in modern browsers on phones, tablets, laptops, and desktops with nothing to install.
- [x] **NFR-2.2** — Genuinely usable on a phone (field-responder layout, not just a scaled-down desktop).

### 8.3 Networks (G5; P5)
- [x] **NFR-3.1** — Stays useful on slow or unstable networks and recovers automatically when connection returns.
- [x] **NFR-3.2** — Priority degradation when bandwidth runs short (most important information is the last thing to go).

### 8.4 Access and Security (P2)
- [x] **NFR-4.1** — Access to an incident is hard to guess and limited strictly to that incident.
- [x] **NFR-4.2** — Ending an incident cuts off live access; participants can only see what belongs to that incident.

### 8.5 Integrity of the Record (G6; P6)
- [x] **NFR-5.1** — Events are recorded in chronological order with server timestamps.
- [x] **NFR-5.2** — The closed record cannot be edited.

---

## Cross-Cutting Moments & Extensions (§6 & §7.6)
- [x] **XC-1** — 2-minute late-joiner brief / situation summary.
- [x] **XC-2** — Proactive/unmissable alerts (pull-back orders with receipts, stationary-participant warning, low-battery/RTH drone notice, drone look/follow requests).
- [x] **XC-3** — Reviewer timeline playback/filtering/search and incident debrief report.
