import { useEffect } from 'react';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';

const AUTO_DISMISS_MS = 6000;
const ACTION_AUTO_DISMISS_MS = 12000;

export function AlertToasts() {
  const alerts = useTelemetryStore((s) => s.alerts);
  const dismiss = useTelemetryStore((s) => s.dismissAlert);
  const panToCoord = useTelemetryStore((s) => s.panToCoord);

  useEffect(() => {
    if (alerts.length === 0) return;
    const timers = alerts.map((a) =>
      setTimeout(() => dismiss(a.id), a.actionLabel ? ACTION_AUTO_DISMISS_MS : AUTO_DISMISS_MS),
    );
    return () => timers.forEach(clearTimeout);
  }, [alerts, dismiss]);

  if (alerts.length === 0) return null;
  return (
    <div className="toasts">
      {alerts.map((a) => (
        <div key={a.id} className={`toast toast-${a.level}`} data-testid={TESTIDS.alertToast} role="status">
          <div className="toast-body">
            <span>
              <strong>{a.deviceId}</strong> {a.message}
            </span>
            {a.actionLabel && (a.actionCoord || a.onAction) && (
              <button
                type="button"
                className="btn btn-primary btn-small toast-action-btn"
                onClick={() => {
                  a.onAction?.();
                  if (a.actionCoord) {
                    panToCoord(a.actionCoord.latitude, a.actionCoord.longitude);
                  }
                  dismiss(a.id);
                }}
                data-testid={TESTIDS.toastJumpIncidentBtn}
              >
                {a.actionLabel}
              </button>
            )}
          </div>
          <button className="toast-close" aria-label="Dismiss" onClick={() => dismiss(a.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
