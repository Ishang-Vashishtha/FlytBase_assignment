import { useEffect, useMemo, useState } from 'react';
import type { CommandType } from '@cockpit/protocol';
import { apiFetch } from '../api/client';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';
import { syncedNow } from '../utils/time';

export function LowBatteryRthPrompt() {
  const devices = useTelemetryStore((s) => s.devices);
  const data = useTelemetryStore((s) => s.data);
  const [nowMs, setNowMs] = useState(() => syncedNow());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activePrompt = useMemo(() => {
    for (const dev of devices) {
      if (dev.type !== 'drone') continue;
      const fs = data[dev.id]?.flight_status;
      if (fs?.rth_prompt && fs.flight_status !== 'landing') {
        return { device: dev, prompt: fs.rth_prompt };
      }
    }
    return null;
  }, [devices, data]);

  const promptKey = activePrompt
    ? `${activePrompt.device.id}:${activePrompt.prompt.requestedAt}`
    : null;

  useEffect(() => {
    setError(null);
    setSubmitting(false);
    if (!activePrompt) return;
    setNowMs(syncedNow());
    const id = window.setInterval(() => setNowMs(syncedNow()), 250);
    return () => window.clearInterval(id);
  }, [promptKey]);

  if (!activePrompt) return null;

  const { device, prompt } = activePrompt;
  const remainingSec = Math.max(0, Math.ceil((prompt.expiresAt - nowMs) / 1000));

  async function sendDecision(type: Extract<CommandType, 'rth_confirm' | 'rth_continue'>) {
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/control/command', {
        method: 'POST',
        body: { deviceId: device.id, type },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send decision');
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-backdrop" role="alertdialog" aria-modal="true" data-testid={TESTIDS.rthPromptModal}>
      <div className="modal-panel" style={{ borderColor: '#f59e0b' }}>
        <h3 style={{ color: '#fbbf24' }}>Low Battery — Return to Dock?</h3>
        <p>
          <strong>{device.name}</strong> has reached the minimum battery threshold required to return safely to its
          paired dock (<strong>{prompt.batteryPct}%</strong> remaining; ~<strong>{prompt.requiredPct}%</strong>{' '}
          required).
        </p>
        <p className="field-hint" style={{ marginTop: 8 }}>
          Default action is <strong>Return to Dock</strong>. Returning automatically in{' '}
          <strong style={{ color: '#fbbf24' }}>{remainingSec}s</strong> unless you choose to keep flying.
        </p>
        {error && <p className="form-error">{error}</p>}
        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={submitting}
            onClick={() => void sendDecision('rth_confirm')}
            data-testid={TESTIDS.rthConfirmBtn}
          >
            Return to Dock (Default)
          </button>
          <button
            type="button"
            className="btn"
            disabled={submitting}
            onClick={() => void sendDecision('rth_continue')}
            data-testid={TESTIDS.rthContinueBtn}
          >
            Keep Flying (Go On)
          </button>
        </div>
      </div>
    </div>
  );
}
