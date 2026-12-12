import { useEffect, useMemo, useRef, useState } from 'react';
import { socketClient, type SocketStatus } from '../socket/socket-client';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';
import { useInjectedBugs } from '../utils/bugFlags';
import { playWhep, type VideoHealthInfo, type WhepState } from './whep';

const VIDEO_MODE_STORAGE_KEY = 'flytbase_video_mode';

function readStoredShowAll(): boolean {
  try {
    return typeof window !== 'undefined' && localStorage.getItem(VIDEO_MODE_STORAGE_KEY) === 'all';
  } catch {
    return false;
  }
}

function writeStoredShowAll(all: boolean): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.setItem(VIDEO_MODE_STORAGE_KEY, all ? 'all' : 'single');
  } catch {
    // ignore storage errors
  }
}

export interface VideoTileProps {
  visibleDroneIds?: string[];
  onVideoHealthTransition?: (droneId: string, droneName: string, state: string, detail?: string) => void;
}

interface FeedProps {
  droneId: string;
  droneName: string;
  selected: boolean;
  compact?: boolean;
  staggerMs?: number;
  pausedForBandwidth?: boolean;
  bugLabelMismatch?: boolean;
  onSelectDrone: (id: string) => void;
  onHealthTransition?: (droneId: string, droneName: string, state: string, detail?: string) => void;
}

function formatVideoBadge(
  enabled: boolean,
  state: string | undefined,
  health?: VideoHealthInfo,
  bugLabelMismatch = false,
  pausedForBandwidth = false,
): { label: string; cls: string } {
  if (!enabled) return { label: 'off', cls: 'off' };
  if (pausedForBandwidth) return { label: 'paused (low-bw)', cls: 'reconnecting' };
  if (bugLabelMismatch && state !== 'failed' && state !== 'stopped') {
    return { label: 'live', cls: 'live' };
  }
  if (health?.frozen) return { label: 'frozen', cls: 'fault' };
  if (health?.flicker) return { label: 'flicker', cls: 'fault' };
  if (health?.degraded) {
    const res = health.width && health.height ? ` ${health.width}x${health.height}` : '';
    return { label: `low-res${res}`, cls: 'reconnecting' };
  }
  if (health?.stutter) {
    const fps = health.fps ? ` ${health.fps.toFixed(0)}fps` : '';
    return { label: `stutter${fps}`, cls: 'reconnecting' };
  }
  if (state === 'playing') return { label: 'live', cls: 'live' };
  return { label: state || 'connecting', cls: state === 'reconnecting' ? 'reconnecting' : 'connecting' };
}

function SingleVideoFeed({
  droneId,
  droneName,
  selected,
  compact = false,
  staggerMs = 0,
  pausedForBandwidth = false,
  bugLabelMismatch = false,
  onSelectDrone,
  onHealthTransition,
}: FeedProps) {
  const video = useTelemetryStore((s) => s.data[droneId]?.video);
  const videoHealth = useTelemetryStore((s) => s.videoHealth[droneId]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const setVideoHealth = useTelemetryStore((s) => s.setVideoHealth);
  const [state, setState] = useState<WhepState>('connecting');
  const prevReportedFaultRef = useRef<string | null>(null);
  const onHealthTransitionRef = useRef(onHealthTransition);
  onHealthTransitionRef.current = onHealthTransition;

  const enabled = video?.enabled === true && !!video.url;
  const activeStream = enabled && !pausedForBandwidth;

  useEffect(() => {
    const el = videoRef.current;
    if (!activeStream || !el || !video?.url) {
      setVideoHealth(droneId, { state: pausedForBandwidth ? 'stopped' : 'stopped' });
      return;
    }
    const cleanup = playWhep(
      video.url,
      el,
      setState,
      staggerMs,
      (info) => setVideoHealth(droneId, info),
    );
    return () => {
      cleanup();
      setVideoHealth(droneId, null);
    };
  }, [droneId, activeStream, pausedForBandwidth, video?.url, staggerMs, setVideoHealth]);

  useEffect(() => {
    if (!enabled || pausedForBandwidth) return;
    let faultCode: string | null = null;
    let detail: string | undefined;
    if (videoHealth?.frozen) {
      faultCode = 'frozen';
      detail = 'Frozen / stalled frames';
    } else if (videoHealth?.flicker) {
      faultCode = 'flicker';
      detail = 'Stream flickering';
    } else if (videoHealth?.degraded) {
      faultCode = 'degraded';
      detail = videoHealth.width && videoHealth.height ? `${videoHealth.width}x${videoHealth.height}` : 'Low resolution';
    } else if (videoHealth?.stutter) {
      faultCode = 'stutter';
      detail = videoHealth.fps ? `${Math.round(videoHealth.fps)} fps` : 'Low frame rate';
    } else if (state === 'reconnecting') {
      faultCode = 'reconnecting';
      detail = 'Stream reconnecting';
    }

    const prev = prevReportedFaultRef.current;
    if (faultCode && faultCode !== prev) {
      prevReportedFaultRef.current = faultCode;
      onHealthTransitionRef.current?.(droneId, droneName, faultCode, detail);
    } else if (!faultCode && prev && state === 'playing') {
      prevReportedFaultRef.current = null;
      onHealthTransitionRef.current?.(droneId, droneName, 'live', 'Stream restored');
    }
  }, [
    droneId,
    droneName,
    enabled,
    pausedForBandwidth,
    state,
    videoHealth?.frozen,
    videoHealth?.flicker,
    videoHealth?.degraded,
    videoHealth?.stutter,
    videoHealth?.width,
    videoHealth?.height,
    videoHealth?.fps,
  ]);

  const badge = formatVideoBadge(enabled, state, videoHealth, bugLabelMismatch, pausedForBandwidth);

  return (
    <div
      className={`video-feed-card ${selected && compact ? 'selected' : ''}`}
      data-testid={`video-feed-${droneId}`}
      onClick={compact ? () => onSelectDrone(droneId) : undefined}
      role={compact ? 'button' : undefined}
      tabIndex={compact ? 0 : undefined}
      onKeyDown={compact ? (e) => { if (e.key === 'Enter' || e.key === ' ') onSelectDrone(droneId); } : undefined}
    >
      {compact && (
        <div className="video-feed-subhead">
          <span>{droneName}</span>
          <span className={`muted video-state video-state-${badge.cls}`}>{badge.label}</span>
        </div>
      )}
      {enabled ? (
        <video
          data-testid={compact ? undefined : TESTIDS.videoPlayer}
          data-drone-id={droneId}
          data-state={state}
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="video-player"
        />
      ) : (
        <div
          className="video-placeholder"
          data-testid={compact ? undefined : TESTIDS.videoPlayer}
          data-state="off"
        >
          Video off
        </div>
      )}
    </div>
  );
}

export function VideoTile({ visibleDroneIds, onVideoHealthTransition }: VideoTileProps = {}) {
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const devices = useTelemetryStore((s) => s.devices);
  const data = useTelemetryStore((s) => s.data);
  const signalHealth = useTelemetryStore((s) => s.signalHealth);
  const allVideoHealth = useTelemetryStore((s) => s.videoHealth);
  const select = useTelemetryStore((s) => s.select);
  const panTo = useTelemetryStore((s) => s.panTo);
  const bugs = useInjectedBugs();
  const bugLabelMismatch = bugs.has('video_label_mismatch');
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(() => readStoredShowAll());
  const [allowAllOnDegraded, setAllowAllOnDegraded] = useState(false);
  const [socketStatus, setSocketStatus] = useState<SocketStatus>(socketClient.status);

  useEffect(() => socketClient.onStatus(setSocketStatus), []);

  const visibleDrones = useMemo(() => {
    const set = visibleDroneIds ? new Set(visibleDroneIds) : null;
    return devices.filter((d) => d.type === 'drone' && (!set || set.has(d.id)));
  }, [devices, visibleDroneIds]);

  const device = devices.find((d) => d.id === selected);
  const activeDroneId =
    (device?.type === 'drone' ? device.id : device?.droneId) ?? visibleDrones[0]?.id;
  const activeDrone =
    visibleDrones.find((d) => d.id === activeDroneId) ?? visibleDrones[0] ?? device;

  const activeVideo = activeDrone ? data[activeDrone.id]?.video : undefined;
  const activeStreamState = useTelemetryStore((s) =>
    activeDrone ? s.videoStates[activeDrone.id] : undefined,
  );
  const activeVideoHealth = useTelemetryStore((s) =>
    activeDrone ? s.videoHealth[activeDrone.id] : undefined,
  );
  const activeEnabled = activeVideo?.enabled === true && !!activeVideo.url;
  const activeBadge = formatVideoBadge(activeEnabled, activeStreamState, activeVideoHealth, bugLabelMismatch);

  const lowBandwidthDetected = useMemo(() => {
    if (socketStatus === 'reconnecting') return true;
    return visibleDrones.some((d) => {
      const sh = signalHealth[d.id];
      const vh = allVideoHealth[d.id];
      return Boolean(
        (sh && (sh.delayMs >= 1000 || sh.dropPct >= 18)) ||
        (vh && (vh.degraded || vh.stutter)),
      );
    });
  }, [socketStatus, visibleDrones, signalHealth, allVideoHealth]);

  const handleFocusDrone = (id: string) => {
    select(id);
    panTo(id);
  };

  if (visibleDrones.length <= 1 && !activeDrone) return null;

  const canShowAll = visibleDrones.length > 1;
  const gridMode = canShowAll && showAll;
  const pauseSecondaryFeeds = gridMode && lowBandwidthDetected && !allowAllOnDegraded;

  return (
    <div className={`video-tile ${expanded ? 'expanded' : ''} ${gridMode ? 'all-feeds' : ''}`}>
      <div className="video-header">
        <span>
          {gridMode
            ? `FPV · All Drones (${visibleDrones.length})`
            : `FPV ${activeDrone?.name ? `· ${activeDrone.name}` : ''}`}
        </span>
        <div className="video-header-controls">
          {!gridMode && (
            <span
              className={`muted video-state video-state-${activeBadge.cls}`}
              data-testid={TESTIDS.videoState}
            >
              {activeBadge.label}
            </span>
          )}
          {canShowAll && (
            <button
              type="button"
              className={`btn btn-small ${gridMode ? 'btn-primary' : ''}`}
              onClick={() => {
                const next = !showAll;
                writeStoredShowAll(next);
                setShowAll(next);
              }}
              data-testid={TESTIDS.videoModeToggle}
            >
              {gridMode ? 'Single' : `All (${visibleDrones.length})`}
            </button>
          )}
          <button
            type="button"
            className="btn btn-small"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? 'Shrink video' : 'Expand video'}
            data-testid={TESTIDS.videoExpandBtn}
          >
            {expanded ? 'Shrink' : 'Expand'}
          </button>
        </div>
      </div>

      {canShowAll && !gridMode && (
        <div className="video-switcher" role="tablist" aria-label="Switch drone feed">
          {visibleDrones.map((d) => {
            const isSel = activeDrone?.id === d.id;
            return (
              <button
                key={d.id}
                type="button"
                className={`video-chip ${isSel ? 'active' : ''}`}
                onClick={() => handleFocusDrone(d.id)}
              >
                {d.name}
              </button>
            );
          })}
        </div>
      )}

      {pauseSecondaryFeeds && (
        <div
          className="video-bandwidth-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '4px 8px',
            marginBottom: 4,
            fontSize: 11,
            borderRadius: 6,
            background: 'rgba(245, 158, 11, 0.16)',
            border: '1px solid rgba(245, 158, 11, 0.4)',
            color: '#fde68a',
          }}
          data-testid="low-bandwidth-banner"
        >
          <span>Low-bandwidth mode: telemetry &amp; active FPV prioritized; secondary feeds paused.</span>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => setAllowAllOnDegraded(true)}
          >
            Override
          </button>
        </div>
      )}
      {gridMode ? (
        <div className="video-grid" data-testid={TESTIDS.videoGrid}>
          {visibleDrones.map((d, idx) => {
            const isPrimary = activeDrone?.id === d.id;
            return (
              <SingleVideoFeed
                key={d.id}
                droneId={d.id}
                droneName={d.name}
                selected={isPrimary}
                compact
                staggerMs={idx * 250}
                pausedForBandwidth={pauseSecondaryFeeds && !isPrimary}
                bugLabelMismatch={bugLabelMismatch}
                onSelectDrone={handleFocusDrone}
                onHealthTransition={onVideoHealthTransition}
              />
            );
          })}
        </div>
      ) : activeDrone ? (
        <SingleVideoFeed
          key={activeDrone.id}
          droneId={activeDrone.id}
          droneName={activeDrone.name}
          selected
          staggerMs={60}
          bugLabelMismatch={bugLabelMismatch}
          onSelectDrone={handleFocusDrone}
          onHealthTransition={onVideoHealthTransition}
        />
      ) : null}
    </div>
  );
}
