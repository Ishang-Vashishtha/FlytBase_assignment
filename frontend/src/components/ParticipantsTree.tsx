import { useMemo, useState } from 'react';
import {
  RESPONDER_TYPE_LABELS,
  type AnnotationShapeKind,
  type CreateAnnotationRequest,
  type CreateChatMessageRequest,
  type CreateObservationRequest,
  type FieldObservation,
  type GeoPoint,
  type IncidentAccessRole,
  type IncidentActivityEvent,
  type IncidentAnnotation,
  type IncidentChatMessage,
  type IncidentParticipant,
  type UpdateAnnotationRequest,
} from '@cockpit/protocol';
import type { IncidentAuthHeaders } from '../api/incidents';
import { AnnotationsPanelView } from './AnnotationsPanelView';
import { ChatPanelView, type ChatDraftSeed } from './ChatPanelView';
import { FieldFeedView } from './FieldFeedView';
import {
  formatRelativeAge,
  getParticipantLastSeenTs,
  getParticipantVisualStatus,
} from '../utils/participantState';
import { syncedNow } from '../utils/time';
import { TESTIDS } from '../testids';

export type ParticipantsPopoverTab = 'roster' | 'feed' | 'chat' | 'annotations' | 'activity';

export interface ParticipantsTreeProps {
  participants: IncidentParticipant[];
  activity?: IncidentActivityEvent[];
  observations?: FieldObservation[];
  messages?: IncidentChatMessage[];
  annotations?: IncidentAnnotation[];
  preselectedFeedAnnotationId?: string | null;
  chatDraftSeed?: ChatDraftSeed | null;
  annDrawMode?: AnnotationShapeKind | null;
  annDraftPoints?: GeoPoint[];
  activeTab?: ParticipantsPopoverTab;
  onTabChange?: (tab: ParticipantsPopoverTab) => void;
  authCreds?: IncidentAuthHeaders | null;
  defaultLocation?: GeoPoint | null;
  selectedDroneId?: string | null;
  selectedDroneName?: string | null;
  selectedDroneCoord?: GeoPoint | null;
  selectedDroneSnapshot?: { altitudeM?: number; batteryPct?: number } | null;
  onPostObservation?: (body: CreateObservationRequest) => Promise<void>;
  onLocateObservation?: (obs: FieldObservation) => void;
  onSendMessage?: (body: CreateChatMessageRequest) => Promise<void>;
  onAckMessage?: (msgId: string) => Promise<void>;
  onStartAnnDraw?: (kind: AnnotationShapeKind) => void;
  onUndoAnnPoint?: () => void;
  onClearAnnPoints?: () => void;
  onCancelAnnDraw?: () => void;
  onSaveAnnotation?: (req: CreateAnnotationRequest) => Promise<void>;
  onUpdateAnnotation?: (annId: string, req: UpdateAnnotationRequest) => Promise<void>;
  onDeleteAnnotation?: (annId: string) => Promise<void>;
  onLocateAnnotation?: (ann: IncidentAnnotation) => void;
  onLocateCoord?: (coord: GeoPoint) => void;
  onSelectDrone?: (droneId: string) => void;
  onTagParticipant?: (participant: IncidentParticipant) => void;
  onToggleReadOnly?: (participant: IncidentParticipant, readOnly: boolean) => void;
  canToggleReadOnly?: boolean;
  onDiscussObservation?: (obs: FieldObservation) => void;
  onAttachAnnotationToFeed?: (ann: IncidentAnnotation) => void;
  onDiscussAnnotation?: (ann: IncidentAnnotation) => void;
  onAskDroneLook?: (ann: IncidentAnnotation) => void;
  localStream?: MediaStream | null;
  liveStreamKind?: 'camera' | 'screen';
  liveStreamBusy?: boolean;
  liveStreamError?: string | null;
  onStartLiveStream?: (kind: 'camera' | 'screen') => void;
  onStopLiveStream?: () => void;
  onWatchStream?: (participant: IncidentParticipant) => void;
  viewerRole: IncidentAccessRole;
  viewerParticipantId?: string;
  readOnly?: boolean;
  kickingId: string | null;
  onKick: (participantId: string) => void;
  onLocate?: (participant: IncidentParticipant) => void;
  onClose: () => void;
}

interface TreeData {
  root: IncidentParticipant | null;
  childrenByParent: Map<string, IncidentParticipant[]>;
  parentNodeIds: string[];
  activeIds: Set<string>;
}

function buildTree(participants: IncidentParticipant[]): TreeData {
  const active = participants.filter((p) => p.presence !== 'left');
  const byId = new Map(active.map((p) => [p.id, p]));
  const root = active.find((p) => p.role === 'owner') ?? null;
  const childrenByParent = new Map<string, IncidentParticipant[]>();

  for (const p of active) {
    if (p.role === 'owner') continue;
    const rawParent = p.invitedBy?.participantId;
    const parentId = rawParent && byId.has(rawParent) ? rawParent : (root?.id ?? 'owner');
    const list = childrenByParent.get(parentId) ?? [];
    list.push(p);
    childrenByParent.set(parentId, list);
  }

  const parentNodeIds = Array.from(childrenByParent.keys()).filter((id) => id !== root?.id);
  return { root, childrenByParent, parentNodeIds, activeIds: new Set(byId.keys()) };
}

function collectSubtreeIds(rootId: string, childrenByParent: Map<string, IncidentParticipant[]>): Set<string> {
  const out = new Set<string>();
  const queue = [...(childrenByParent.get(rootId) ?? [])];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (out.has(curr.id)) continue;
    out.add(curr.id);
    for (const child of childrenByParent.get(curr.id) ?? []) {
      queue.push(child);
    }
  }
  return out;
}

function countDescendants(id: string, childrenByParent: Map<string, IncidentParticipant[]>): number {
  const direct = childrenByParent.get(id) ?? [];
  let total = direct.length;
  for (const child of direct) {
    total += countDescendants(child.id, childrenByParent);
  }
  return total;
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatActivityText(ev: IncidentActivityEvent): string {
  switch (ev.kind) {
    case 'joined':
      return ev.actorName ? `joined (invited by ${ev.actorName})` : 'joined the incident';
    case 'rejoined':
      return ev.actorName ? `rejoined (invited by ${ev.actorName})` : 'rejoined the incident';
    case 'left':
      return 'left the incident';
    case 'connected':
      return 'connected';
    case 'disconnected':
      return 'disconnected';
    case 'kicked':
      return ev.actorName ? `removed by ${ev.actorName}` : 'removed from incident';
    case 'location_changed':
      return ev.actorName ? `updated incident location (${ev.actorName})` : 'updated incident location';
    case 'observation_shared':
      return 'shared a field feed update';
    case 'stream_started':
      return ev.actorName ? `started live ${ev.actorName} stream` : 'started live video stream';
    case 'stream_stopped':
      return 'stopped live video stream';
    case 'message_sent':
      return ev.actorName ? `sent message (${ev.actorName})` : 'sent a message';
    case 'message_acked':
      return ev.actorName ? `acknowledged message (${ev.actorName})` : 'acknowledged a message';
    case 'annotation_changed':
      return ev.actorName ?? 'updated map annotation';
    case 'participant_readonly_changed':
      return ev.actorName ?? 'changed observer permissions';
    case 'stationary_warning':
      return ev.actorName ?? 'stationary alert — no movement detected';
    case 'ended':
      return 'ended the incident';
  }
}

function FolderGlyph({ hasChildren, expanded }: { hasChildren: boolean; expanded: boolean }) {
  if (!hasChildren) {
    return (
      <span className="tree-leaf-glyph" aria-hidden="true">
        •
      </span>
    );
  }
  return (
    <span className="tree-chevron" aria-hidden="true">
      {expanded ? '▾' : '▸'}
    </span>
  );
}

export function ParticipantsTree({
  participants,
  activity = [],
  observations = [],
  messages = [],
  annotations = [],
  preselectedFeedAnnotationId = null,
  chatDraftSeed = null,
  annDrawMode = null,
  annDraftPoints = [],
  activeTab,
  onTabChange,
  authCreds = null,
  defaultLocation = null,
  selectedDroneId = null,
  selectedDroneName = null,
  selectedDroneCoord = null,
  selectedDroneSnapshot = null,
  onPostObservation,
  onLocateObservation,
  onSendMessage,
  onAckMessage,
  onStartAnnDraw,
  onUndoAnnPoint,
  onClearAnnPoints,
  onCancelAnnDraw,
  onSaveAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onLocateAnnotation,
  onLocateCoord,
  onSelectDrone,
  onTagParticipant,
  onToggleReadOnly,
  canToggleReadOnly = false,
  onDiscussObservation,
  onAttachAnnotationToFeed,
  onDiscussAnnotation,
  onAskDroneLook,
  localStream = null,
  liveStreamKind = 'camera',
  liveStreamBusy = false,
  liveStreamError = null,
  onStartLiveStream,
  onStopLiveStream,
  onWatchStream,
  viewerRole,
  viewerParticipantId,
  readOnly = false,
  kickingId,
  onKick,
  onLocate,
  onClose,
}: ParticipantsTreeProps) {
  const [internalTab, setInternalTab] = useState<ParticipantsPopoverTab>('roster');
  const tab = activeTab ?? internalTab;
  const setTab = (next: ParticipantsPopoverTab) => {
    if (tab === next) {
      onClose();
      return;
    }
    setInternalTab(next);
    onTabChange?.(next);
  };
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [contextMenu, setContextMenu] = useState<{
    participant: IncidentParticipant;
    x: number;
    y: number;
  } | null>(null);
  const { root, childrenByParent, parentNodeIds, activeIds } = useMemo(
    () => buildTree(participants),
    [participants],
  );

  const kickableIds = useMemo(() => {
    if (readOnly) return new Set<string>();
    if (viewerRole === 'owner') {
      return new Set(
        participants.filter((p) => p.role !== 'owner' && p.presence !== 'left').map((p) => p.id),
      );
    }
    if (viewerRole === 'responder' && viewerParticipantId) {
      const sub = collectSubtreeIds(viewerParticipantId, childrenByParent);
      for (const p of participants) {
        if (p.presence === 'left') sub.delete(p.id);
      }
      return sub;
    }
    return new Set<string>();
  }, [participants, childrenByParent, viewerRole, viewerParticipantId, readOnly]);

  const toggleNode = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const anySubCollapsed = parentNodeIds.some((id) => collapsed.has(id));

  const toggleSubLevels = () => {
    if (anySubCollapsed) {
      setCollapsed((prev) => {
        const next = new Set(prev);
        for (const id of parentNodeIds) next.delete(id);
        return next;
      });
    } else {
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (root) next.delete(root.id);
        for (const id of parentNodeIds) next.add(id);
        return next;
      });
    }
  };

  const renderNode = (node: IncidentParticipant, depth: number) => {
    const children = childrenByParent.get(node.id) ?? [];
    const hasChildren = children.length > 0;
    const isExpanded = !collapsed.has(node.id);
    const totalInvited = hasChildren ? countDescendants(node.id, childrenByParent) : 0;
    const now = syncedNow();
    const visualStatus = getParticipantVisualStatus(node, now);
    const canKick = kickableIds.has(node.id);
    const isSelf = viewerParticipantId ? node.id === viewerParticipantId : false;
    const lastSeenTs = getParticipantLastSeenTs(node);
    const lastSeenStr = `${formatClock(lastSeenTs)} (${formatRelativeAge(lastSeenTs, now)})`;

    const statusText =
      visualStatus === 'online'
        ? node.location
          ? `Online · GPS ${formatRelativeAge(node.location.updatedAt, now)}`
          : 'Online · No GPS'
        : visualStatus === 'disconnected'
          ? `Disconnected · Last seen ${lastSeenStr}`
          : `Offline · Last seen ${lastSeenStr}`;

    return (
      <div key={node.id} className="tree-node" data-testid={`participant-row-${node.id}`}>
        <div
          className={`tree-row ${visualStatus === 'offline' ? 'tree-row-left' : ''} ${isSelf ? 'tree-row-self' : ''}`}
          onContextMenu={(e) => {
            if (
              canToggleReadOnly &&
              !readOnly &&
              node.role === 'observer' &&
              node.presence !== 'left' &&
              onToggleReadOnly
            ) {
              e.preventDefault();
              setContextMenu({ participant: node, x: e.clientX, y: e.clientY });
            }
          }}
        >
          <button
            type="button"
            className={`tree-toggle ${hasChildren ? 'is-folder' : 'is-leaf'}`}
            onClick={() => hasChildren && toggleNode(node.id)}
            disabled={!hasChildren}
            aria-expanded={hasChildren ? isExpanded : undefined}
            aria-label={hasChildren ? `${isExpanded ? 'Collapse' : 'Expand'} ${node.name}` : undefined}
          >
            <FolderGlyph hasChildren={hasChildren} expanded={isExpanded} />
          </button>

          <div className="tree-node-info">
            <div className="participant-top">
              <span className={`presence-dot ${visualStatus}`} />
              {node.liveStream?.active && node.presence === 'online' && onWatchStream && (
                <button
                  type="button"
                  className="roster-live-video-btn"
                  onClick={() => onWatchStream(node)}
                  title={`Watch ${node.name}'s live ${node.liveStream.kind} feed`}
                  data-testid={`watch-stream-${node.id}`}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z" />
                  </svg>
                  <span>LIVE</span>
                </button>
              )}
              <strong className="participant-name">{node.name}</strong>
              {isSelf && <span className="pill pill-self">YOU</span>}
              <span className={`pill pill-role-${node.role}`}>{node.role.toUpperCase()}</span>
              {node.readOnly && <span className="pill pill-readonly">READ-ONLY</span>}
              {node.responderType && (
                <span className="pill">{RESPONDER_TYPE_LABELS[node.responderType]}</span>
              )}
              {hasChildren && (
                <span className="tree-folder-count" title={`${totalInvited} invited under ${node.name}`}>
                  {totalInvited}
                </span>
              )}
            </div>
            <div className="participant-meta">
              {depth === 0
                ? 'Root (Owner)'
                : node.invitedBy
                  ? `Invited by ${
                      node.invitedBy.role === 'owner'
                        ? 'Owner'
                        : activeIds.has(node.invitedBy.participantId)
                          ? node.invitedBy.name
                          : `${node.invitedBy.name} (left)`
                    }`
                  : 'Invited'}{' '}
              · {statusText}
            </div>
          </div>

          <div className="participant-row-actions">
            {!readOnly && !isSelf && node.presence !== 'left' && onTagParticipant && (
              <button
                type="button"
                className="roster-tag-btn"
                onClick={() => onTagParticipant(node)}
                title={`Tag @${node.name} in Chat (requires ack)`}
                data-testid={`tag-participant-${node.id}`}
              >
                @Tag
              </button>
            )}
            {node.location && onLocate && (
              <button
                type="button"
                className="btn btn-small btn-locate"
                onClick={() => onLocate(node)}
                title={`Locate ${node.name} (${node.location.latitude.toFixed(4)}, ${node.location.longitude.toFixed(4)})`}
                data-testid={`locate-participant-${node.id}`}
              >
                Locate
              </button>
            )}
            {canKick && (
              <button
                type="button"
                className="btn btn-danger btn-small"
                onClick={() => onKick(node.id)}
                disabled={kickingId === node.id}
                title={hasChildren ? 'Kick participant and everyone they invited' : 'Kick participant'}
                data-testid={`kick-participant-${node.id}`}
              >
                {kickingId === node.id ? '…' : 'Kick'}
              </button>
            )}
          </div>
        </div>

        {hasChildren && isExpanded && (
          <div className="tree-children" data-testid={`participant-children-${node.id}`}>
            {children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const orderedActivity = useMemo(() => [...activity].slice(-50).reverse(), [activity]);
  const activeCount = useMemo(
    () => participants.filter((p) => p.presence !== 'left').length,
    [participants],
  );

  return (
    <section className="panel participants-popover" data-testid={TESTIDS.participantsPanel}>
      <div className="participants-popover-head">
        <div className="participants-tabs">
          <button
            type="button"
            className={`btn btn-small ${tab === 'roster' ? 'btn-primary' : ''}`}
            onClick={() => setTab('roster')}
            data-testid={TESTIDS.participantsTabRoster}
          >
            Roster ({activeCount})
          </button>
          <button
            type="button"
            className={`btn btn-small ${tab === 'feed' ? 'btn-primary' : ''}`}
            onClick={() => setTab('feed')}
            data-testid={TESTIDS.participantsTabFeed}
          >
            Feed ({observations.length})
          </button>
          <button
            type="button"
            className={`btn btn-small ${tab === 'chat' ? 'btn-primary' : ''}`}
            onClick={() => setTab('chat')}
            data-testid={TESTIDS.participantsTabChat}
          >
            Chat ({messages.length})
          </button>
          <button
            type="button"
            className={`btn btn-small ${tab === 'annotations' ? 'btn-primary' : ''}`}
            onClick={() => setTab('annotations')}
            data-testid={TESTIDS.participantsTabAnnotations}
          >
            Pins ({annotations.length})
          </button>
          <button
            type="button"
            className={`btn btn-small ${tab === 'activity' ? 'btn-primary' : ''}`}
            onClick={() => setTab('activity')}
            data-testid={TESTIDS.participantsTabActivity}
          >
            Activity ({activity.length})
          </button>
        </div>
        <div className="participants-popover-actions">
          {tab === 'roster' && parentNodeIds.length > 0 && (
            <button
              type="button"
              className="btn-ghost btn-small"
              onClick={toggleSubLevels}
              data-testid="participants-toggle-sublevels"
            >
              {anySubCollapsed ? 'Expand All' : 'Main Only'}
            </button>
          )}
          <button type="button" className="btn-ghost btn-small" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      {tab === 'roster' ? (
        <div className="participants-tree">
          {root ? (
            renderNode(root, 0)
          ) : (
            <div className="muted" style={{ fontSize: 12 }}>
              No participants loaded yet.
            </div>
          )}
        </div>
      ) : tab === 'feed' ? (
        <FieldFeedView
          observations={observations}
          annotations={annotations}
          preselectedAnnotationId={preselectedFeedAnnotationId}
          authCreds={authCreds}
          viewerParticipantId={viewerParticipantId}
          readOnly={readOnly}
          defaultLocation={defaultLocation}
          selectedDroneId={selectedDroneId}
          selectedDroneName={selectedDroneName}
          selectedDroneCoord={selectedDroneCoord}
          selectedDroneSnapshot={selectedDroneSnapshot}
          onPostObservation={onPostObservation ?? (async () => undefined)}
          onLocateObservation={onLocateObservation}
          onLocateAnnotation={(annId) => {
            const ann = annotations.find((a) => a.id === annId);
            if (ann) onLocateAnnotation?.(ann);
          }}
          onSelectDrone={onSelectDrone}
          onDiscussObservation={onDiscussObservation}
          localStream={localStream}
          liveStreamKind={liveStreamKind}
          liveStreamBusy={liveStreamBusy}
          liveStreamError={liveStreamError}
          onStartLiveStream={onStartLiveStream}
          onStopLiveStream={onStopLiveStream}
        />
      ) : tab === 'chat' ? (
        <ChatPanelView
          messages={messages}
          participants={participants}
          annotations={annotations}
          viewerParticipantId={viewerParticipantId}
          readOnly={readOnly}
          defaultLocation={defaultLocation}
          selectedDroneId={selectedDroneId}
          selectedDroneName={selectedDroneName}
          selectedDroneCoord={selectedDroneCoord}
          selectedDroneSnapshot={selectedDroneSnapshot}
          draftSeed={chatDraftSeed}
          onSendMessage={onSendMessage ?? (async () => undefined)}
          onAckMessage={onAckMessage ?? (async () => undefined)}
          onLocateCoord={onLocateCoord}
          onLocateAnnotation={(annId) => {
            const ann = annotations.find((a) => a.id === annId);
            if (ann) onLocateAnnotation?.(ann);
          }}
          onSelectDrone={onSelectDrone}
        />
      ) : tab === 'annotations' ? (
        <AnnotationsPanelView
          annotations={annotations}
          observations={observations}
          messages={messages}
          viewerRole={viewerRole}
          viewerParticipantId={viewerParticipantId}
          readOnly={readOnly}
          drawMode={annDrawMode}
          draftPoints={annDraftPoints}
          onStartDraw={onStartAnnDraw ?? (() => undefined)}
          onUndoPoint={onUndoAnnPoint ?? (() => undefined)}
          onClearPoints={onClearAnnPoints ?? (() => undefined)}
          onCancelDraw={onCancelAnnDraw ?? (() => undefined)}
          onSaveAnnotation={onSaveAnnotation ?? (async () => undefined)}
          onUpdateAnnotation={onUpdateAnnotation ?? (async () => undefined)}
          onDeleteAnnotation={onDeleteAnnotation ?? (async () => undefined)}
          onLocateAnnotation={onLocateAnnotation ?? (() => undefined)}
          onAttachToFeed={onAttachAnnotationToFeed}
          onDiscussInChat={onDiscussAnnotation}
          onAskDroneLook={onAskDroneLook}
        />
      ) : (
        <div className="activity-feed">
          {orderedActivity.length === 0 ? (
            <div className="muted" style={{ fontSize: 12 }}>
              No presence activity recorded yet.
            </div>
          ) : (
            orderedActivity.map((ev) => (
              <div key={ev.id} className="activity-row">
                <span className="activity-time">{formatClock(ev.timestamp)}</span>
                <span
                  className={`presence-dot ${
                    ev.kind === 'joined' ||
                    ev.kind === 'rejoined' ||
                    ev.kind === 'connected' ||
                    ev.kind === 'observation_shared' ||
                    ev.kind === 'stream_started' ||
                    ev.kind === 'message_sent' ||
                    ev.kind === 'message_acked' ||
                    ev.kind === 'annotation_changed' ||
                    ev.kind === 'participant_readonly_changed'
                      ? 'online'
                      : ev.kind === 'left' || ev.kind === 'ended'
                        ? 'left'
                        : 'disconnected'
                  }`}
                />
                <span className="activity-text">
                  <strong>{ev.participantName}</strong> {formatActivityText(ev)}
                </span>
              </div>
            ))
          )}
        </div>
      )}
      {contextMenu && (
        <div
          className="roster-context-backdrop"
          onClick={() => setContextMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setContextMenu(null);
          }}
        >
          <div
            className="roster-context-menu"
            style={{
              left: Math.min(contextMenu.x, (typeof window !== 'undefined' ? window.innerWidth : 800) - 210),
              top: Math.min(contextMenu.y, (typeof window !== 'undefined' ? window.innerHeight : 600) - 100),
            }}
            onClick={(e) => e.stopPropagation()}
            data-testid={TESTIDS.rosterContextMenu}
          >
            <div className="muted" style={{ fontSize: 10, padding: '2px 8px' }}>
              {contextMenu.participant.name}
            </div>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => {
                onToggleReadOnly?.(contextMenu.participant, !contextMenu.participant.readOnly);
                setContextMenu(null);
              }}
              data-testid={`context-toggle-readonly-${contextMenu.participant.id}`}
            >
              {contextMenu.participant.readOnly ? 'Disable Read-Only Mode' : 'Enable Read-Only Mode'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
