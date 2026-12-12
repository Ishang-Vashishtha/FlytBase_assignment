export type WhepState = 'connecting' | 'playing' | 'reconnecting';

export interface VideoHealthInfo {
  state: WhepState | 'stopped';
  fps?: number;
  width?: number;
  height?: number;
  frozen?: boolean;
  stutter?: boolean;
  degraded?: boolean;
  flicker?: boolean;
}

const RETRY_MS = 1200;
const FREEZE_MS = 1800;
const STALL_MS = 5000;
const CONNECT_TIMEOUT_MS = 8500;
const FLICKER_WINDOW_MS = 25_000;
const STUTTER_MAX_FPS = 6.5;
const MIN_REAL_DIM_PX = 16;
const DEGRADE_MAX_WIDTH = 360;
const DEGRADE_MAX_HEIGHT = 240;

function isRealFrameSize(video: HTMLVideoElement): boolean {
  return video.videoWidth > MIN_REAL_DIM_PX && video.videoHeight > MIN_REAL_DIM_PX;
}

function waitForIceGathering(pc: RTCPeerConnection, maxMs = 450): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let postCandidateTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      pc.removeEventListener('icecandidate', onCandidate);
      clearTimeout(hardTimer);
      if (postCandidateTimer) clearTimeout(postCandidateTimer);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const onCandidate = (ev: RTCPeerConnectionIceEvent) => {
      if (!ev.candidate) {
        finish();
      } else if (!postCandidateTimer) {
        // Resolve shortly after the first local candidate instead of stalling 2s on virtual NICs.
        postCandidateTimer = setTimeout(finish, 120);
      }
    };
    const hardTimer = setTimeout(finish, maxMs);
    pc.addEventListener('icegatheringstatechange', onState);
    pc.addEventListener('icecandidate', onCandidate);
  });
}

async function readFramesDecoded(pc: RTCPeerConnection, video: HTMLVideoElement): Promise<number | null> {
  try {
    const stats = await pc.getStats();
    for (const report of stats.values()) {
      if (report.type === 'inbound-rtp' && (report.kind === 'video' || report.mediaType === 'video')) {
        if (typeof report.framesDecoded === 'number') return report.framesDecoded;
      }
    }
  } catch {
    // ignore stats errors
  }
  const q = typeof video.getVideoPlaybackQuality === 'function' ? video.getVideoPlaybackQuality() : null;
  return q && typeof q.totalVideoFrames === 'number' ? q.totalVideoFrames : null;
}

async function openSession(
  url: string,
  video: HTMLVideoElement,
  onFirstFrame: () => void,
  onResize: () => void,
  signal?: AbortSignal,
): Promise<{ pc: RTCPeerConnection; cleanupListeners: () => void }> {
  const pc = new RTCPeerConnection({ iceServers: [] });
  pc.addTransceiver('video', { direction: 'recvonly' });

  let notified = false;
  const checkFirstFrame = () => {
    // Guard against Chromium's 2x2 dummy placeholder before the first real H.264 keyframe renders.
    if (isRealFrameSize(video)) {
      if (!notified) {
        notified = true;
        onFirstFrame();
      } else {
        onResize();
      }
    }
  };

  video.addEventListener('playing', checkFirstFrame);
  video.addEventListener('loadeddata', checkFirstFrame);
  video.addEventListener('resize', checkFirstFrame);

  pc.ontrack = (e) => {
    video.srcObject = e.streams[0] ?? new MediaStream([e.track]);
    void video.play().catch(() => undefined);
    e.track.onunmute = () => {
      void video.play().catch(() => undefined);
      checkFirstFrame();
    };
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await waitForIceGathering(pc);
  if (signal?.aborted) {
    video.removeEventListener('playing', checkFirstFrame);
    video.removeEventListener('loadeddata', checkFirstFrame);
    video.removeEventListener('resize', checkFirstFrame);
    pc.close();
    throw new Error('aborted');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/sdp' },
    body: pc.localDescription?.sdp ?? offer.sdp,
    signal,
  });
  if (!res.ok) {
    video.removeEventListener('playing', checkFirstFrame);
    video.removeEventListener('loadeddata', checkFirstFrame);
    video.removeEventListener('resize', checkFirstFrame);
    pc.close();
    throw new Error(`WHEP ${res.status}`);
  }
  const answer = await res.text();
  if (signal?.aborted || pc.signalingState === 'closed') {
    video.removeEventListener('playing', checkFirstFrame);
    video.removeEventListener('loadeddata', checkFirstFrame);
    video.removeEventListener('resize', checkFirstFrame);
    pc.close();
    throw new Error('aborted');
  }
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  return {
    pc,
    cleanupListeners: () => {
      video.removeEventListener('playing', checkFirstFrame);
      video.removeEventListener('loadeddata', checkFirstFrame);
      video.removeEventListener('resize', checkFirstFrame);
    },
  };
}

/**
 * Plays a WHEP stream, recovers from stalls/drops, and reports live quality health
 * (freeze, 3fps stutter, 320x180 degrade, flicker).
 */
export function playWhep(
  url: string,
  video: HTMLVideoElement,
  onState: (s: WhepState) => void,
  initialDelayMs = 0,
  onHealth?: (info: VideoHealthInfo) => void,
): () => void {
  let pc: RTCPeerConnection | null = null;
  let cleanupListeners: (() => void) | null = null;
  let abortCtrl: AbortController | null = null;
  let cancelled = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let startTimer: ReturnType<typeof setTimeout> | null = null;
  let stallTimer: ReturnType<typeof setInterval> | null = null;
  let currentState: WhepState = 'connecting';
  let lastTime = -1;
  let lastProgress = Date.now();
  let lastFrames: number | null = null;
  let lastFramesTs = Date.now();
  let lastFrameAdvanceTs = Date.now();
  let fpsSamples: number[] = [];
  let interruptionTimes: number[] = [];
  let canRecordInterrupt = false;
  let frozen = false;
  let stutter = false;
  let degraded = false;
  let first = true;
  let lastHealthSig = '';

  const emitHealth = (fps?: number) => {
    if (cancelled) return;
    const now = Date.now();
    interruptionTimes = interruptionTimes.filter((t) => now - t <= FLICKER_WINDOW_MS);
    const realSize = isRealFrameSize(video);
    const width = realSize ? video.videoWidth : undefined;
    const height = realSize ? video.videoHeight : undefined;
    degraded = Boolean(
      currentState === 'playing' &&
        width &&
        height &&
        (width <= DEGRADE_MAX_WIDTH || height <= DEGRADE_MAX_HEIGHT),
    );
    const flicker = interruptionTimes.length >= 2;
    const next: VideoHealthInfo = {
      state: currentState,
      ...(fps !== undefined ? { fps } : {}),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      frozen,
      stutter,
      degraded,
      flicker,
    };
    const sig = JSON.stringify(next);
    if (sig !== lastHealthSig) {
      lastHealthSig = sig;
      onHealth?.(next);
    }
  };

  const emitState = (next: WhepState) => {
    currentState = next;
    onState(next);
    emitHealth();
  };

  const closePc = () => {
    if (stallTimer) clearInterval(stallTimer);
    if (connectTimer) clearTimeout(connectTimer);
    stallTimer = null;
    connectTimer = null;
    abortCtrl?.abort();
    abortCtrl = null;
    cleanupListeners?.();
    cleanupListeners = null;
    if (video.srcObject && 'getTracks' in video.srcObject) {
      for (const track of video.srcObject.getTracks()) track.stop();
    }
    video.srcObject = null;
    pc?.close();
    pc = null;
  };

  const recordInterruption = () => {
    if (!canRecordInterrupt) return;
    canRecordInterrupt = false;
    const now = Date.now();
    const last = interruptionTimes[interruptionTimes.length - 1] ?? 0;
    if (now - last > 3000) interruptionTimes.push(now);
  };

  const scheduleRetry = () => {
    if (cancelled || retryTimer) return;
    recordInterruption();
    closePc();
    frozen = true;
    emitState('reconnecting');
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, RETRY_MS);
  };

  const watchStall = () => {
    lastTime = -1;
    lastProgress = Date.now();
    lastFrames = null;
    lastFramesTs = Date.now();
    lastFrameAdvanceTs = Date.now();
    fpsSamples = [];
    frozen = false;

    stallTimer = setInterval(async () => {
      if (cancelled || !pc) return;
      const now = Date.now();
      const framesNow = await readFramesDecoded(pc, video);
      if (cancelled) return;

      let avgFps: number | undefined;
      if (framesNow !== null) {
        if (lastFrames !== null) {
          const dtSec = Math.max(0.2, (now - lastFramesTs) / 1000);
          const delta = framesNow - lastFrames;
          if (delta > 0) {
            lastFrameAdvanceTs = now;
            frozen = false;
            const instFps = delta / dtSec;
            fpsSamples = [...fpsSamples.slice(-2), instFps];
            if (fpsSamples.length >= 2) {
              avgFps = Math.round((fpsSamples.reduce((s, x) => s + x, 0) / fpsSamples.length) * 10) / 10;
              stutter = avgFps > 0 && avgFps <= STUTTER_MAX_FPS;
            }
          } else if (now - lastFrameAdvanceTs >= FREEZE_MS) {
            if (!frozen) recordInterruption();
            frozen = true;
          }
        } else {
          lastFrameAdvanceTs = now;
        }
        lastFrames = framesNow;
        lastFramesTs = now;
      }

      if (video.currentTime !== lastTime && isRealFrameSize(video)) {
        lastTime = video.currentTime;
        lastProgress = now;
        if (framesNow === null) frozen = false;
      } else if (now - lastProgress >= FREEZE_MS && framesNow === null) {
        if (!frozen) recordInterruption();
        frozen = true;
      }

      emitHealth(avgFps);

      if (now - lastProgress > STALL_MS) {
        scheduleRetry();
      }
    }, 1000);
  };

  const connect = async () => {
    if (cancelled) return;
    emitState(first ? 'connecting' : 'reconnecting');
    first = false;
    let settled = false;
    abortCtrl = new AbortController();
    try {
      const opened = await openSession(
        url,
        video,
        () => {
          if (cancelled) return;
          settled = true;
          frozen = false;
          canRecordInterrupt = true;
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
          emitState('playing');
          watchStall();
        },
        () => emitHealth(),
        abortCtrl.signal,
      );
      if (cancelled) {
        opened.cleanupListeners();
        opened.pc.close();
        return;
      }
      pc = opened.pc;
      cleanupListeners = opened.cleanupListeners;
      connectTimer = setTimeout(() => {
        if (!settled && !cancelled) scheduleRetry();
      }, CONNECT_TIMEOUT_MS);
      pc.onconnectionstatechange = () => {
        if (pc && ['failed', 'disconnected', 'closed'].includes(pc.connectionState)) {
          scheduleRetry();
        }
      };
      pc.oniceconnectionstatechange = () => {
        if (pc && (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed')) {
          scheduleRetry();
        }
      };
    } catch {
      if (!cancelled) scheduleRetry();
    }
  };

  if (initialDelayMs > 0) {
    startTimer = setTimeout(() => {
      startTimer = null;
      void connect();
    }, initialDelayMs);
  } else {
    void connect();
  }

  return () => {
    cancelled = true;
    if (startTimer) clearTimeout(startTimer);
    if (retryTimer) clearTimeout(retryTimer);
    closePc();
  };
}
