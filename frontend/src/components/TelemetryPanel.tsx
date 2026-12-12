import { useEffect, useMemo, useState } from 'react';
import { computeFreshness, type FreshnessState } from '@cockpit/protocol';
import { socketClient, type SocketFaultKind, type SocketStatus } from '../socket/socket-client';
import { useTelemetryStore } from '../store/telemetry.store';
import { extractDynamicTelemetryFields } from '../utils/dynamicTelemetry';
import { useInjectedBugs } from '../utils/bugFlags';
import { syncedNow } from '../utils/time';
import { TESTIDS } from '../testids';

const WIND_DIRS = ['N/A', 'calm', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

const FRESHNESS_LABELS: Record<FreshnessState, string> = {
  live: 'Live',
  delayed: 'Delayed',
  stale: 'Stale',
  disconnected: 'Disconnected',
  unavailable: 'Unavailable',
};

function fmt(v: number | undefined, unit: string, digits = 1): string {
  return v === undefined || Number.isNaN(v) ? '—' : `${v.toFixed(digits)} ${unit}`;
}

function windLabel(dir: number | undefined): string {
  if (dir === undefined) return '';
  return WIND_DIRS[dir + 1] ?? '';
}

function formatAgeLabel(updatedAt: number | undefined, now: number): string {
  if (updatedAt === undefined || !Number.isFinite(updatedAt)) return 'never';
  const sec = Math.max(0, Math.round((now - updatedAt) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${sec % 60}s`;
}

export interface TelemetryPanelProps {
  hideNumericTelemetry?: boolean;
  canToggleNumericTelemetry?: boolean;
  onToggleNumericTelemetry?: () => void;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
}

export function TelemetryPanel({
  hideNumericTelemetry = false,
  canToggleNumericTelemetry = false,
  onToggleNumericTelemetry,
  collapsible = false,
  defaultCollapsed = false,
}: TelemetryPanelProps = {}) {
  const [open, setOpen] = useState(!defaultCollapsed);
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const devices = useTelemetryStore((s) => s.devices);
  const data = useTelemetryStore((s) => s.data);
  const deviceAlerts = useTelemetryStore((s) => s.deviceAlerts);
  const videoStates = useTelemetryStore((s) => s.videoStates);
  const videoHealthMap = useTelemetryStore((s) => s.videoHealth);
  const signalHealthMap = useTelemetryStore((s) => s.signalHealth);
  const panTo = useTelemetryStore((s) => s.panTo);
  const [now, setNow] = useState(() => syncedNow());
  const [socketStatus, setSocketStatus] = useState<SocketStatus>(socketClient.status);
  const [socketFault, setSocketFault] = useState<SocketFaultKind>(socketClient.fault);
  const bugs = useInjectedBugs();
  const staleLooksLiveBug = bugs.has('stale_looks_live');

  useEffect(() => {
    const t = setInterval(() => setNow(syncedNow()), 1000);
    const unsubSt = socketClient.onStatus(setSocketStatus);
    const unsubFt = socketClient.onFault(setSocketFault);
    return () => {
      clearInterval(t);
      unsubSt();
      unsubFt();
    };
  }, []);

  const device = devices.find((d) => d.id === selected);
  const droneId = device?.type === 'drone' ? device.id : device?.droneId;
  const dockId = device?.type === 'dock' ? device.id : device?.dockId;
  const drone = droneId ? data[droneId] : undefined;
  const dockData = dockId ? data[dockId] : undefined;
  const dock = dockData?.dock;
  const pos = drone?.global_position;
  const wind = dock?.weather.wind;
  const status = drone?.flight_status?.flight_status ?? 'unknown';
  const returnReason = drone?.flight_status?.return_reason;
  const isLowBattRth =
    status === 'landing' &&
    (returnReason === 'low_battery' || (drone?.battery?.percent !== undefined && drone.battery.percent <= 20));

  const updatedAt = drone?.updatedAt ?? {};
  const sigHealth = droneId ? signalHealthMap[droneId] : undefined;
  const vHealth = droneId ? videoHealthMap[droneId] : undefined;
  const socketUp = socketStatus === 'connected' || (socketStatus === 'disconnected' && Object.keys(updatedAt).length > 0 && !socketFault);
  // Treat explicit disconnected/reconnecting socket fault states cleanly:
  const socketFaultActive = socketFault !== null || socketStatus === 'reconnecting';
  const hbConnected = !socketFaultActive && (drone?.heartbeat?.connected ?? true);

  const linkTs = updatedAt.heartbeat ?? drone?.heartbeat?.device_heartbeat_timestamp;
  const posTs = updatedAt.global_position ?? pos?.timestamp;
  const telemTimestamps = Object.entries(updatedAt)
    .filter(([k]) => k !== 'heartbeat' && k !== 'video')
    .map(([, ts]) => ts);
  const telemTs = telemTimestamps.length > 0 ? Math.max(...telemTimestamps) : undefined;
  const latestAnyTs = [linkTs, posTs, telemTs].filter((x): x is number => typeof x === 'number').sort((a, b) => b - a)[0];

  const isDelayedFault = (sigHealth?.delayMs ?? 0) >= 1000 && latestAnyTs !== undefined && now - latestAnyTs <= 4000;
  const isDropFault =
    (sigHealth?.dropPct ?? 0) >= (isDelayedFault ? 45 : 18) &&
    posTs !== undefined &&
    now - posTs <= 3500;
  const isSimOffline = !socketFaultActive && latestAnyTs !== undefined && now - latestAnyTs >= 4000;

  const streamState = droneId ? (vHealth?.state ?? videoStates[droneId]) : undefined;
  const videoEnabled = drone?.video?.enabled === true;

  const resolveStreamFreshness = (ts: number | undefined): FreshnessState => {
    if (staleLooksLiveBug) return 'live';
    const base = computeFreshness(ts, now, hbConnected);
    if (base === 'live' && (isDelayedFault || isDropFault)) return 'delayed';
    return base;
  };

  let videoDetail = '';
  let videoFreshnessState: FreshnessState;
  if (!videoEnabled) {
    videoFreshnessState = 'unavailable';
  } else if (vHealth?.frozen || streamState === 'failed' || streamState === 'stopped') {
    videoFreshnessState = vHealth?.frozen ? 'stale' : 'disconnected';
    videoDetail = vHealth?.frozen ? 'Frozen' : 'Stopped';
  } else if (streamState === 'reconnecting') {
    videoFreshnessState = 'delayed';
    videoDetail = 'Reconnecting';
  } else if (streamState === 'connecting') {
    videoFreshnessState = 'unavailable';
    videoDetail = 'Connecting';
  } else if (vHealth?.flicker || vHealth?.stutter || vHealth?.degraded) {
    videoFreshnessState = 'delayed';
    const reasons: string[] = [];
    if (vHealth.flicker) reasons.push('Flicker');
    if (vHealth.stutter) reasons.push(vHealth.fps ? `${Math.round(vHealth.fps)} fps` : 'Stutter');
    if (vHealth.degraded) reasons.push(vHealth.width && vHealth.height ? `${vHealth.width}x${vHealth.height}` : 'Low-Res');
    videoDetail = reasons.join(', ');
  } else if (streamState === 'playing') {
    videoFreshnessState = 'live';
  } else {
    videoFreshnessState = resolveStreamFreshness(linkTs);
  }
  void socketUp;

  const detectedFaults: Array<{ code: string; label: string; severity: 'warn' | 'error' }> = [];
  if (!staleLooksLiveBug) {
    if (socketFault === 'refused') detectedFaults.push({ code: 'SOCKET_REFUSED', label: 'Socket Refused (retrying)', severity: 'error' });
    else if (socketFault === 'kicked' || socketStatus === 'reconnecting') detectedFaults.push({ code: 'SOCKET_DISCONNECTED', label: 'Socket Disconnected (reconnecting)', severity: 'error' });
    if (isSimOffline) detectedFaults.push({ code: 'SIM_OFFLINE', label: `Simulator Offline (${formatAgeLabel(latestAnyTs, now)})`, severity: 'error' });
    if (isDelayedFault && sigHealth) detectedFaults.push({ code: 'TELEM_DELAYED', label: `Telemetry Delayed (+${(sigHealth.delayMs / 1000).toFixed(1)}s lag)`, severity: 'warn' });
    if (isDropFault && sigHealth) detectedFaults.push({ code: 'TELEM_DROPS', label: `Packet Drops (~${sigHealth.dropPct}%)`, severity: 'warn' });
  }
  if (videoEnabled && vHealth?.frozen) detectedFaults.push({ code: 'VIDEO_FROZEN', label: 'Video Frozen / Stalled', severity: 'error' });
  if (videoEnabled && vHealth?.flicker) detectedFaults.push({ code: 'VIDEO_FLICKER', label: 'Video Flickering', severity: 'warn' });
  if (videoEnabled && vHealth?.stutter) detectedFaults.push({ code: 'VIDEO_STUTTER', label: `Video Stutter (~${vHealth.fps ? Math.round(vHealth.fps) : 3} fps)`, severity: 'warn' });
  if (videoEnabled && vHealth?.degraded) detectedFaults.push({ code: 'VIDEO_DEGRADED', label: `Video Degraded (${vHealth.width ?? 320}×${vHealth.height ?? 180})`, severity: 'warn' });

  const freshnessItems: Array<{ key: string; label: string; state: FreshnessState; suffix?: string }> = [
    {
      key: 'link',
      label: 'Link',
      state: resolveStreamFreshness(linkTs),
      suffix: linkTs ? formatAgeLabel(linkTs, now) : undefined,
    },
    {
      key: 'pos',
      label: 'Position',
      state: resolveStreamFreshness(posTs),
      suffix: posTs ? formatAgeLabel(posTs, now) : undefined,
    },
    {
      key: 'telem',
      label: 'Telemetry',
      state: resolveStreamFreshness(telemTs),
      suffix: isDelayedFault && sigHealth
        ? `+${(sigHealth.delayMs / 1000).toFixed(1)}s`
        : isDropFault && sigHealth
          ? `${sigHealth.dropPct}% loss`
          : telemTs
            ? formatAgeLabel(telemTs, now)
            : undefined,
    },
    {
      key: 'video',
      label: 'Video',
      state: videoFreshnessState,
      suffix: videoDetail || undefined,
    },
  ];

  const warnings = useMemo(
    () =>
      droneId
        ? (deviceAlerts[droneId] ?? []).filter((w) => w.level === 'warning' || w.level === 'error')
        : [],
    [droneId, deviceAlerts],
  );
  const dynamicFields = useMemo(() => extractDynamicTelemetryFields(drone), [drone]);

  const rows: Array<{ label: string; value: string; testid: string }> = [
    {
      label: 'Battery',
      value: fmt(drone?.battery?.percent, '%', 0),
      testid: TESTIDS.telemetryBattery,
    },
    {
      label: 'Altitude RLT',
      value: fmt(pos?.position.height, 'm'),
      testid: TESTIDS.telemetryAltRlt,
    },
    {
      label: 'Altitude AGL',
      value: fmt(pos?.position.height, 'm'),
      testid: TESTIDS.telemetryAltAgl,
    },
    {
      label: 'Altitude ASL',
      value: fmt(pos?.position.elevation, 'm'),
      testid: TESTIDS.telemetryAltAsl,
    },
    {
      label: 'H-Speed',
      value: fmt(pos?.speed.horizontal, 'm/s'),
      testid: TESTIDS.telemetryHSpeed,
    },
    {
      label: 'V-Speed',
      value: fmt(pos?.speed.vertical, 'm/s'),
      testid: TESTIDS.telemetryVSpeed,
    },
    {
      label: 'Heading',
      value: fmt(drone?.attitude?.yaw, '°', 0),
      testid: TESTIDS.telemetryHeading,
    },
    {
      label: 'Wind',
      value: wind ? `${windLabel(wind.direction)} ${wind.speed.toFixed(1)} m/s` : '—',
      testid: TESTIDS.telemetryWind,
    },
    {
      label: 'Dist. from home',
      value: fmt(pos?.home_position.distance, 'm', 0),
      testid: TESTIDS.telemetryHomeDistance,
    },
    {
      label: 'Battery temp',
      value: fmt(drone?.battery?.temperature, '°C', 0),
      testid: 'telemetry-battery-temp',
    },
    {
      label: 'Link',
      value: fmt(drone?.heartbeat?.link_quality, '%', 0),
      testid: 'telemetry-link',
    },
    {
      label: 'Coords',
      value: pos
        ? `${pos.position.latitude.toFixed(5)}, ${pos.position.longitude.toFixed(5)}`
        : '—',
      testid: 'telemetry-coords',
    },
  ];

  return (
    <section className="panel" data-testid="drone-detail-panel">
      <h2 className="panel-title">
        {collapsible ? (
          <button
            type="button"
            className="panel-collapse-trigger"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            data-testid="telemetry-panel-toggle"
          >
            <span>
              {open ? '▾' : '▸'} {hideNumericTelemetry ? 'Drone Status' : 'Drone Telemetry'}
              {device ? ` · ${device.name}` : ''}
            </span>
          </button>
        ) : (
          <span>
            {hideNumericTelemetry ? 'Drone Status' : 'Drone Telemetry'}
            {device ? ` · ${device.name}` : ''}
          </span>
        )}
        <span style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {isLowBattRth && (
            <span
              className="pill pill-low-battery-rth"
              title="Battery low — returning to dock station"
              data-testid="telemetry-low-battery-rth"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="2" y="7" width="18" height="10" rx="2" />
                <line x1="22" y1="11" x2="22" y2="13" />
                <line x1="6" y1="10" x2="6" y2="14" />
              </svg>
              <span>Low Batt · Dock</span>
            </span>
          )}
          <span data-testid={TESTIDS.statusFlight} className={`pill pill-${status}`}>
            {status}
          </span>
        </span>
      </h2>

      {open && (
        <>

      {/* Unified freshness + quick map locate + observer toggle */}
      <div className="freshness-strip" data-testid={TESTIDS.droneFreshnessRow}>
        {freshnessItems.map((item) => (
          <span
            key={item.key}
            className={`freshness-pill freshness-${item.state}`}
            title={`${item.label}: ${FRESHNESS_LABELS[item.state]}${item.suffix ? ` (${item.suffix})` : ''}`}
          >
            <span className="freshness-dot" aria-hidden="true" />
            <span>
              {item.label}:{' '}
              {item.suffix === 'Connecting'
                ? 'Connecting'
                : `${FRESHNESS_LABELS[item.state]}${item.suffix && item.state !== 'unavailable' ? ` (${item.suffix})` : ''}`}
            </span>
          </span>
        ))}
      </div>

      <div className="drone-quick-actions">
        {droneId && (
          <button
            type="button"
            className="btn btn-small"
            onClick={() => panTo(droneId)}
            title="Pan map to this drone's current position"
          >
            Locate Drone
          </button>
        )}
        {dock && <span className={`pill pill-${dock.status}`}>Dock: {dock.status}</span>}
        {canToggleNumericTelemetry && onToggleNumericTelemetry && (
          <button
            type="button"
            className={`btn btn-small ${!hideNumericTelemetry ? 'btn-primary' : ''}`}
            onClick={onToggleNumericTelemetry}
            data-testid={TESTIDS.observerTelemetryToggle}
          >
            {hideNumericTelemetry ? 'Show Telemetry' : 'Hide Telemetry'}
          </button>
        )}
      </div>

      {detectedFaults.length > 0 && (
        <div className="drone-anomalies" data-testid="drone-faults-detected">
          {detectedFaults.map((f) => (
            <span key={f.code} className={`anomaly-pill anomaly-${f.severity}`}>
              ⚠ {f.label}
            </span>
          ))}
        </div>
      )}

      {warnings.length > 0 && (
        <div className="drone-warnings" data-testid={TESTIDS.droneWarningsList}>
          <div className="drone-subhead">Warnings ({warnings.length})</div>
          {warnings.slice(0, 4).map((w) => (
            <div key={w.id} className={`drone-warning-row level-${w.level}`}>
              <span className="drone-warning-code">{w.code}</span>
              <span className="drone-warning-msg">{w.message}</span>
              <span className="drone-warning-age">{formatAgeLabel(w.timestamp, now)} ago</span>
            </div>
          ))}
        </div>
      )}

      {hideNumericTelemetry ? (
        <div className="muted" style={{ fontSize: 12, marginTop: 8 }} data-testid="telemetry-hidden-notice">
          Numeric telemetry values are hidden for Observers by default. Click <strong>Show Telemetry</strong> above to inspect metrics.
        </div>
      ) : (
        <>
          <dl className="telemetry">
            {rows.map((r) => (
              <div key={r.testid} className="telemetry-row">
                <dt>{r.label}</dt>
                <dd data-testid={r.testid}>{r.value}</dd>
              </div>
            ))}
          </dl>

          {dynamicFields.length > 0 && (
            <div className="dynamic-telemetry" data-testid={TESTIDS.droneDynamicTelemetry}>
              <div className="drone-subhead">Additional / Custom Telemetry ({dynamicFields.length})</div>
              <dl className="telemetry">
                {dynamicFields.map((f) => {
                  const age = f.updatedAt ? formatAgeLabel(f.updatedAt, now) : null;
                  const fState = computeFreshness(f.updatedAt, now, hbConnected);
                  return (
                    <div key={f.id} className="telemetry-row">
                      <dt title={`Attribute: ${f.attribute} (${FRESHNESS_LABELS[fState]})`}>
                        {f.label}
                        {age && <span className={`dynamic-age freshness-text-${fState}`}> · {age}</span>}
                      </dt>
                      <dd>{f.value}</dd>
                    </div>
                  );
                })}
              </dl>
            </div>
          )}
        </>
      )}
        </>
      )}
    </section>
  );
}
