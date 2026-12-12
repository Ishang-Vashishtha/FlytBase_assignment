import { useEffect, useState } from 'react';
import { config } from '../config';
import { socketClient } from '../socket/socket-client';

let activeBugs = new Set<string>();
const listeners = new Set<() => void>();
let initialized = false;

function setBugs(list: string[]) {
  activeBugs = new Set(list);
  for (const l of listeners) l();
}

export function setInjectedBugsForTest(list: string[]): void {
  setBugs(list);
}

export function initBugFlagsSync(): void {
  if (initialized || typeof window === 'undefined' || typeof fetch !== 'function') return;
  initialized = true;
  if (import.meta.env?.MODE === 'test') return;

  fetch(`${config.apiUrl}/api/__bug_switch`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data: { bugs?: string[] } | null) => {
      if (data?.bugs && Array.isArray(data.bugs)) setBugs(data.bugs);
    })
    .catch(() => undefined);

  socketClient.onEvent('debug:bugs', (payload) => {
    const p = payload as { bugs?: string[] } | undefined;
    if (p?.bugs && Array.isArray(p.bugs)) setBugs(p.bugs);
  });
}

export function hasInjectedBug(id: string): boolean {
  return activeBugs.has(id);
}

export function useInjectedBugs(): Set<string> {
  const [, setTick] = useState(0);
  useEffect(() => {
    initBugFlagsSync();
    const cb = () => setTick((t) => t + 1);
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  }, []);
  return activeBugs;
}
