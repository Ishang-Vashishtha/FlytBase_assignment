import { create } from 'zustand';
import type { GeoPoint, Incident, IncidentInvites } from '@cockpit/protocol';

const OWNER_STORAGE_KEY = 'flytbase_incident_owner';
const OWNER_TOKENS_MAP_KEY = 'flytbase_owner_tokens';

interface StoredOwnerSession {
  incidentId: string;
  ownerToken: string;
}

function readStoredOwner(): StoredOwnerSession | null {
  try {
    const raw = localStorage.getItem(OWNER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredOwnerSession>;
    if (typeof parsed.incidentId === 'string' && typeof parsed.ownerToken === 'string') {
      return { incidentId: parsed.incidentId, ownerToken: parsed.ownerToken };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeStoredOwner(session: StoredOwnerSession | null): void {
  try {
    if (!session) localStorage.removeItem(OWNER_STORAGE_KEY);
    else localStorage.setItem(OWNER_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // ignore storage errors
  }
}

function readOwnerTokensMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(OWNER_TOKENS_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeOwnerTokensMap(map: Record<string, string>): void {
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(OWNER_TOKENS_MAP_KEY);
    else localStorage.setItem(OWNER_TOKENS_MAP_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export interface IncidentState {
  activeIncident: Incident | null;
  ownerIncidentId: string | null;
  ownerToken: string | null;
  ownerTokensByIncident: Record<string, string>;
  lastClosedIncidentId: string | null;
  invites: IncidentInvites | null;
  drawerOpen: boolean;
  drawingMode: boolean;
  draftPoints: GeoPoint[];
  setActiveIncident: (incident: Incident | null, invites?: IncidentInvites | null) => void;
  setOwnerSession: (incident: Incident, ownerToken: string, invites: IncidentInvites) => void;
  setLastClosedIncidentId: (incidentId: string | null) => void;
  setInvites: (invites: IncidentInvites | null) => void;
  setDrawerOpen: (open: boolean) => void;
  startDrawing: (initialPoints?: GeoPoint[]) => void;
  addDraftPoint: (point: GeoPoint) => void;
  undoDraftPoint: () => void;
  clearDraftPoints: () => void;
  stopDrawing: () => void;
  reset: () => void;
}

const initialOwner = typeof window !== 'undefined' ? readStoredOwner() : null;
const initialTokensMap = typeof window !== 'undefined' ? readOwnerTokensMap() : {};
if (initialOwner && !initialTokensMap[initialOwner.incidentId]) {
  initialTokensMap[initialOwner.incidentId] = initialOwner.ownerToken;
}

export const useIncidentStore = create<IncidentState>((set, get) => ({
  activeIncident: null,
  ownerIncidentId: initialOwner?.incidentId ?? null,
  ownerToken: initialOwner?.ownerToken ?? null,
  ownerTokensByIncident: initialTokensMap,
  lastClosedIncidentId: null,
  invites: null,
  drawerOpen: false,
  drawingMode: false,
  draftPoints: [],

  setActiveIncident(incident, invites) {
    const active = incident && incident.status === 'active' ? incident : null;
    const { ownerIncidentId } = get();
    if (!active || (ownerIncidentId && ownerIncidentId !== active.id)) {
      writeStoredOwner(null);
      set({ activeIncident: active, ownerIncidentId: null, ownerToken: null, invites: null });
      return;
    }
    set((s) => ({
      activeIncident: active,
      invites: invites !== undefined ? invites : s.invites,
    }));
  },

  setOwnerSession(incident, ownerToken, invites) {
    writeStoredOwner({ incidentId: incident.id, ownerToken });
    const nextMap = { ...get().ownerTokensByIncident, [incident.id]: ownerToken };
    writeOwnerTokensMap(nextMap);
    set({
      activeIncident: incident,
      ownerIncidentId: incident.id,
      ownerToken,
      ownerTokensByIncident: nextMap,
      lastClosedIncidentId: null,
      invites,
    });
  },

  setLastClosedIncidentId(incidentId) {
    set({ lastClosedIncidentId: incidentId });
  },

  setInvites(invites) {
    set({ invites });
  },

  setDrawerOpen(open) {
    set({ drawerOpen: open, ...(open ? {} : { drawingMode: false }) });
  },

  startDrawing(initialPoints = []) {
    set({ drawingMode: true, draftPoints: [...initialPoints] });
  },

  addDraftPoint(point) {
    set((s) => ({ draftPoints: [...s.draftPoints, point] }));
  },

  undoDraftPoint() {
    set((s) => ({ draftPoints: s.draftPoints.slice(0, -1) }));
  },

  clearDraftPoints() {
    set({ draftPoints: [] });
  },

  stopDrawing() {
    set({ drawingMode: false });
  },

  reset() {
    writeStoredOwner(null);
    writeOwnerTokensMap({});
    set({
      activeIncident: null,
      ownerIncidentId: null,
      ownerToken: null,
      ownerTokensByIncident: {},
      lastClosedIncidentId: null,
      invites: null,
      drawerOpen: false,
      drawingMode: false,
      draftPoints: [],
    });
  },
}));
