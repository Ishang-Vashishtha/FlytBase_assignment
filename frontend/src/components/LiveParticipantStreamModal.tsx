import { useEffect, useRef, useState } from 'react';
import {
  PARTICIPANT_RTC_EVENT,
  type IncidentParticipant,
  type ParticipantRtcSignal,
} from '@cockpit/protocol';
import { socketClient } from '../socket/socket-client';
import { TESTIDS } from '../testids';

export interface LiveParticipantStreamModalProps {
  incidentId: string;
  streamer: IncidentParticipant;
  onLocate?: () => void;
  onClose: () => void;
}

export function LiveParticipantStreamModal({
  incidentId,
  streamer,
  onLocate,
  onClose,
}: LiveParticipantStreamModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState<'connecting' | 'live' | 'ended'>('connecting');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!streamer.liveStream?.active || streamer.presence !== 'online') {
      setStatus('ended');
      return;
    }

    let closed = false;
    const pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });
    const pendingCandidates: RTCIceCandidateInit[] = [];

    pc.ontrack = (ev) => {
      const el = videoRef.current;
      if (!el) return;
      el.srcObject = ev.streams[0] ?? new MediaStream([ev.track]);
      void el.play().catch(() => undefined);
      setStatus('live');
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate && !closed) {
        socketClient.emit(PARTICIPANT_RTC_EVENT, {
          incidentId,
          toParticipantId: streamer.id,
          kind: 'ice',
          candidate: ev.candidate.toJSON() as Record<string, unknown>,
        } satisfies ParticipantRtcSignal);
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        setError('Live connection interrupted. Close and click video icon to retry.');
      }
    };

    const unsub = socketClient.onEvent(PARTICIPANT_RTC_EVENT, async (raw) => {
      const sig = raw as ParticipantRtcSignal;
      if (!sig || sig.incidentId !== incidentId || sig.fromParticipantId !== streamer.id) return;
      try {
        if (sig.kind === 'offer' && sig.sdp) {
          await pc.setRemoteDescription(sig.sdp as RTCSessionDescriptionInit);
          while (pendingCandidates.length > 0) {
            const c = pendingCandidates.shift()!;
            await pc.addIceCandidate(c).catch(() => undefined);
          }
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socketClient.emit(PARTICIPANT_RTC_EVENT, {
            incidentId,
            toParticipantId: streamer.id,
            kind: 'answer',
            sdp: { type: answer.type, sdp: answer.sdp },
          } satisfies ParticipantRtcSignal);
        } else if (sig.kind === 'ice' && sig.candidate) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(sig.candidate as RTCIceCandidateInit).catch(() => undefined);
          } else {
            pendingCandidates.push(sig.candidate as RTCIceCandidateInit);
          }
        } else if (sig.kind === 'stop') {
          setStatus('ended');
        }
      } catch (err) {
        setError((err as Error).message);
      }
    });

    socketClient.emit(PARTICIPANT_RTC_EVENT, {
      incidentId,
      toParticipantId: streamer.id,
      kind: 'watch',
    } satisfies ParticipantRtcSignal);

    return () => {
      closed = true;
      unsub();
      socketClient.emit(PARTICIPANT_RTC_EVENT, {
        incidentId,
        toParticipantId: streamer.id,
        kind: 'stop',
      } satisfies ParticipantRtcSignal);
      pc.close();
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [incidentId, streamer.id, streamer.liveStream?.active, streamer.presence]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      data-testid={TESTIDS.liveStreamModal}
    >
      <div className="modal-card live-viewer-card" onClick={(e) => e.stopPropagation()}>
        <div className="log-modal-header">
          <div>
            <h2>
              <span className="pill pill-incident-live" style={{ marginRight: 8 }}>
                {status === 'ended' ? 'ENDED' : 'LIVE'}
              </span>
              {streamer.name}
            </h2>
            <div className="muted" style={{ fontSize: 11 }}>
              {streamer.role.toUpperCase()} · Live {streamer.liveStream?.kind === 'screen' ? 'Screen' : 'Camera'} Feed
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {streamer.location && onLocate && (
              <button type="button" className="btn btn-small btn-locate" onClick={onLocate}>
                Locate
              </button>
            )}
            <button type="button" className="btn btn-small" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        <div className="live-viewer-stage">
          <video ref={videoRef} autoPlay playsInline controls muted className="live-viewer-video" />
          {status === 'connecting' && !error && (
            <div className="live-viewer-overlay">Connecting to {streamer.name}…</div>
          )}
          {status === 'ended' && (
            <div className="live-viewer-overlay">{streamer.name} stopped streaming.</div>
          )}
        </div>
        {error && <div className="form-error">{error}</div>}
      </div>
    </div>
  );
}
