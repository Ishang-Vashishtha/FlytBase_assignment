import { Suspense, lazy, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { DEVICES_TOPIC, INCIDENT_TOPIC } from "@cockpit/protocol";
import type { DeviceInfo, Incident, IncidentParticipant } from "@cockpit/protocol";
import { apiFetch } from "../api/client";
import { fetchActiveIncident, fetchDeviceTracks, fetchParticipants } from "../api/incidents";
import { config } from "../config";
import { useDeviceSubscriptions } from "../hooks/useDeviceSubscriptions";
import { socketClient } from "../socket/socket-client";
import { useIncidentStore } from "../store/incident.store";
import { useTelemetryStore } from "../store/telemetry.store";
import { AlertToasts } from "../components/AlertToasts";
import { DeviceList } from "../components/DeviceList";
import { IncidentHistoryModal } from "../components/IncidentHistoryModal";
import { IncidentPanel } from "../components/IncidentPanel";
import { LowBatteryRthPrompt } from "../components/LowBatteryRthPrompt";
import { SocketBadge } from "../components/SocketBadge";
import { TelemetryPanel } from "../components/TelemetryPanel";
import { VideoTile } from "../components/VideoTile";
import { TESTIDS } from "../testids";
import { formatElapsed, syncServerTime, syncedNow } from "../utils/time";

const CesiumMap = lazy(() =>
  import("../components/CesiumMap").then((m) => ({ default: m.CesiumMap })),
);

export function CockpitPage() {
  const devices = useTelemetryStore((s) => s.devices);
  const setDevices = useTelemetryStore((s) => s.setDevices);
  const activeIncident = useIncidentStore((s) => s.activeIncident);
  const ownerToken = useIncidentStore((s) => s.ownerToken);
  const setActiveIncident = useIncidentStore((s) => s.setActiveIncident);
  const drawerOpen = useIncidentStore((s) => s.drawerOpen);
  const setDrawerOpen = useIncidentStore((s) => s.setDrawerOpen);
  const drawingMode = useIncidentStore((s) => s.drawingMode);
  const draftPoints = useIncidentStore((s) => s.draftPoints);
  const undoDraftPoint = useIncidentStore((s) => s.undoDraftPoint);
  const clearDraftPoints = useIncidentStore((s) => s.clearDraftPoints);
  const stopDrawing = useIncidentStore((s) => s.stopDrawing);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activeParticipants, setActiveParticipants] = useState<IncidentParticipant[]>([]);
  const [now, setNow] = useState(() => syncedNow());

  useEffect(() => {
    if (!activeIncident) return;
    setNow(syncedNow());
    const t = setInterval(() => setNow(syncedNow()), 1000);
    return () => clearInterval(t);
  }, [activeIncident?.id]);

  useEffect(() => {
    if (!activeIncident || !ownerToken) {
      setActiveParticipants([]);
      return;
    }
    let cancelled = false;
    const load = () => {
      fetchParticipants(activeIncident.id, { ownerToken })
        .then((res) => {
          if (!cancelled) setActiveParticipants(res.participants);
        })
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeIncident?.id, ownerToken]);

  useEffect(() => {
    socketClient.connect(config.apiUrl, config.orgId);
    const unsubscribe = socketClient.subscribe(DEVICES_TOPIC, (payload) => {
      if (Array.isArray(payload)) setDevices(payload as DeviceInfo[]);
    });
    const unsubscribeIncident = socketClient.subscribe(INCIDENT_TOPIC, (payload) => {
      const inc = (payload as Incident | null) ?? null;
      setActiveIncident(inc && inc.status === "active" ? inc : null);
    });
    apiFetch<{ devices: DeviceInfo[]; serverTime?: number }>("/api/devices")
      .then((res) => {
        if (typeof res.serverTime === 'number') syncServerTime(res.serverTime);
        if (useTelemetryStore.getState().devices.length === 0)
          setDevices(res.devices);
      })
      .catch(() => undefined);
    fetchActiveIncident(useIncidentStore.getState().ownerToken)
      .then((res) => setActiveIncident(res.active, res.invites ?? null))
      .catch(() => undefined);
    fetchDeviceTracks()
      .then((res) => useTelemetryStore.getState().hydrateTracks(res))
      .catch(() => undefined);
    return () => {
      unsubscribe();
      unsubscribeIncident();
      socketClient.disconnect();
    };
  }, [setDevices, setActiveIncident]);

  useDeviceSubscriptions(devices, config.orgId);

  return (
    <div className={`cockpit ${mobilePanelOpen ? "mobile-panel-open" : ""}`}>
      <header className="cockpit-top">
        <div className="brand">FlytBase Cockpit controlled by ishang</div>
        <div className="top-right">
          {activeIncident ? (
            <>
              <button
                type="button"
                className="btn btn-small btn-incident-live"
                onClick={() => setDrawerOpen(!drawerOpen)}
                data-testid={TESTIDS.startIncidentBtn}
              >
                <span className="pill pill-incident-live">ACTIVE</span>
                <span>
                  {activeIncident.title} ({activeIncident.droneIds.length} drones)
                </span>
                <span className="incident-timer" data-testid={TESTIDS.cockpitIncidentTimer}>
                  {formatElapsed(activeIncident.startedAt, now)}
                </span>
              </button>
              <Link
                to={`/incident/${activeIncident.id}`}
                className="btn btn-primary btn-small"
                data-testid={TESTIDS.openIncidentRoomBtn}
              >
                Open Incident Room →
              </Link>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-small"
              onClick={() => setDrawerOpen(!drawerOpen)}
              data-testid={TESTIDS.startIncidentBtn}
            >
              + Start Incident
            </button>
          )}
          <button
            type="button"
            className="btn btn-small"
            onClick={() => setHistoryOpen(true)}
            data-testid={TESTIDS.incidentHistoryBtn}
          >
            Incident History
          </button>
          <SocketBadge />
          <a
            className="dashboard-link"
            href={`${config.apiUrl}/dashboard`}
            target="_blank"
            rel="noreferrer"
          >
            Control panel →
          </a>
        </div>
      </header>
      <aside className="cockpit-left">
        <button
          type="button"
          className="mobile-panel-toggle"
          onClick={() => setMobilePanelOpen((v) => !v)}
          aria-expanded={mobilePanelOpen}
        >
          <span>Devices &amp; Telemetry ({devices.filter((d) => d.type === "drone").length})</span>
          <span aria-hidden="true">{mobilePanelOpen ? "▴ Hide" : "▾ Open"}</span>
        </button>
        <div className="cockpit-left-body">
          <DeviceList collapsible />
          <TelemetryPanel collapsible />
        </div>
      </aside>
      <main className="cockpit-map">
        <Suspense fallback={<div className="map-loading">Loading map…</div>}>
          <CesiumMap participantsOverride={activeParticipants} />
        </Suspense>
        {drawingMode && (
          <div className="map-draw-banner">
            <span>
              Drawing incident location ({draftPoints.length} pt{draftPoints.length === 1 ? "" : "s"} — 1 = pin, 3+ = area)
            </span>
            <button type="button" className="btn btn-small" onClick={undoDraftPoint} disabled={draftPoints.length === 0}>
              Undo
            </button>
            <button type="button" className="btn btn-small" onClick={clearDraftPoints} disabled={draftPoints.length === 0}>
              Clear
            </button>
            <button type="button" className="btn btn-primary btn-small" onClick={stopDrawing}>
              Done
            </button>
          </div>
        )}
        <IncidentPanel />
        <VideoTile />
      </main>
      <AlertToasts />
      <LowBatteryRthPrompt />
      {historyOpen && <IncidentHistoryModal onClose={() => setHistoryOpen(false)} />}
    </div>
  );
}
