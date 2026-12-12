import { useState } from 'react';
import type { Incident, IncidentInvites, InviteRoleTarget, RotateInviteTarget } from '@cockpit/protocol';
import { QrCodeSvg } from './QrCodeSvg';
import { TESTIDS } from '../testids';

function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const el = document.createElement('textarea');
  el.value = text;
  document.body.appendChild(el);
  el.select();
  document.execCommand('copy');
  el.remove();
  return Promise.resolve();
}

export interface InviteLinksSectionProps {
  incident: Incident;
  invites: IncidentInvites;
  isOwner: boolean;
  allowResponderInvite?: boolean;
  busy?: boolean;
  onRotate: (target: RotateInviteTarget) => void;
  onDelete: (target: InviteRoleTarget) => void;
  onCreate: (target: InviteRoleTarget) => void;
  onToggleLock?: () => void;
}

export function InviteLinksSection({
  incident,
  invites,
  isOwner,
  allowResponderInvite = true,
  busy = false,
  onRotate,
  onDelete,
  onCreate,
  onToggleLock,
}: InviteLinksSectionProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [openQr, setOpenQr] = useState<InviteRoleTarget | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const allItems: Array<{
    role: InviteRoleTarget;
    label: string;
    hint: string;
    token: string | null;
    testId: string;
  }> = [
    {
      role: 'responder',
      label: 'Responder Link',
      hint: 'For on-site & command responders (can also invite others)',
      token: invites.responderToken,
      testId: TESTIDS.responderInviteUrl,
    },
    {
      role: 'observer',
      label: 'Observer Link (Read-Only)',
      hint: 'For management, regulators, or remote stakeholders',
      token: invites.observerToken,
      testId: TESTIDS.observerInviteUrl,
    },
  ];
  const items = allowResponderInvite ? allItems : allItems.filter((i) => i.role === 'observer');

  const handleCopy = async (key: string, text: string) => {
    await copyText(text).catch(() => undefined);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
  };

  return (
    <div className="invite-section">
      <div className="invite-section-head">
        <h3>Bring People In</h3>
        {isOwner && onToggleLock && (
          <button type="button" className="btn btn-small" onClick={onToggleLock} disabled={busy}>
            {incident.inviteLocked ? 'Unlock Joins' : 'Lock Joins'}
          </button>
        )}
      </div>

      {incident.inviteLocked && (
        <div className="field-hint" style={{ color: 'var(--caution-30)' }}>
          New joins are paused by the owner. Existing participants stay connected.
        </div>
      )}

      {items.map((item) => {
        const url = item.token ? `${origin}/incident/${incident.id}?token=${item.token}` : '';
        return (
          <div key={item.role} className="invite-card">
            <div className="invite-card-title">{item.label}</div>
            <div className="field-hint">{item.hint}</div>

            {item.token ? (
              <>
                <input
                  type="text"
                  readOnly
                  value={url}
                  onFocus={(e) => e.target.select()}
                  data-testid={item.testId}
                />
                <div className="draw-controls">
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => handleCopy(`${item.role}-link`, url)}
                  >
                    {copiedKey === `${item.role}-link` ? 'Copied!' : 'Copy Link'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() =>
                      handleCopy(
                        `${item.role}-msg`,
                        `Live Incident (${item.role.toUpperCase()}): ${incident.title}\nJoin here (no account needed): ${url}`,
                      )
                    }
                  >
                    {copiedKey === `${item.role}-msg` ? 'Copied!' : 'Copy Msg'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => setOpenQr((prev) => (prev === item.role ? null : item.role))}
                  >
                    {openQr === item.role ? 'Hide QR' : 'QR'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-small"
                    onClick={() => onRotate(item.role)}
                    disabled={busy}
                  >
                    Rotate
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-small"
                    onClick={() => {
                      if (openQr === item.role) setOpenQr(null);
                      onDelete(item.role);
                    }}
                    disabled={busy}
                    data-testid={`delete-${item.role}-invite-btn`}
                  >
                    Delete
                  </button>
                </div>
                {openQr === item.role && (
                  <div className="qr-wrap">
                    <QrCodeSvg value={url} />
                  </div>
                )}
              </>
            ) : (
              <div className="invite-deleted-row">
                <span className="field-hint">Link deleted — everyone invited through it was removed.</span>
                <button
                  type="button"
                  className="btn btn-small btn-primary"
                  onClick={() => onCreate(item.role)}
                  disabled={busy}
                  data-testid={`create-${item.role}-invite-btn`}
                >
                  Generate Link
                </button>
              </div>
            )}
          </div>
        );
      })}

      {allowResponderInvite && (invites.responderToken || invites.observerToken) && (
        <button
          type="button"
          className="btn btn-danger btn-small"
          onClick={() => onRotate('all')}
          disabled={busy}
          data-testid={TESTIDS.rotateAllInvitesBtn}
        >
          {isOwner ? 'Rotate Both Links & Kick Everyone Out' : 'Rotate Both My Links & Kick My Invitees'}
        </button>
      )}
    </div>
  );
}
