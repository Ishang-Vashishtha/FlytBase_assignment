import { useEffect, useState } from 'react';
import { socketClient, type SocketFaultKind, type SocketStatus } from '../socket/socket-client';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';

export function SocketBadge() {
  const [status, setStatus] = useState<SocketStatus>(socketClient.status);
  const [fault, setFault] = useState<SocketFaultKind>(socketClient.fault);

  useEffect(() => {
    const unsubStatus = socketClient.onStatus(setStatus);
    const unsubFault = socketClient.onFault((next) => {
      setFault(next);
      if (next === 'kicked') {
        useTelemetryStore.getState().pushAlert('Socket', {
          level: 'warning',
          code: 'SOCKET_KICKED',
          message: 'Disconnected by server — reconnecting...',
          timestamp: Date.now(),
        });
      } else if (next === 'refused') {
        useTelemetryStore.getState().pushAlert('Socket', {
          level: 'error',
          code: 'SOCKET_REFUSED',
          message: 'Server refusing connections — retrying...',
          timestamp: Date.now(),
        });
      }
    });
    return () => {
      unsubStatus();
      unsubFault();
    };
  }, []);

  const label =
    fault === 'refused'
      ? 'socket refused'
      : fault === 'kicked'
        ? `socket ${status} (kicked)`
        : `socket ${status}`;

  return (
    <span
      className={`badge badge-${fault ? 'disconnected' : status}`}
      data-testid={TESTIDS.socketStatus}
      title="Socket connection"
    >
      {label}
    </span>
  );
}
