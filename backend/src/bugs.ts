export const ALL_INJECTABLE_BUGS = [
  'double_join',
  'stale_looks_live',
  'video_label_mismatch',
  'scope_leak',
  'missed_ack_log',
  'closed_mutation_leak',
] as const;

export type InjectedBugId = (typeof ALL_INJECTABLE_BUGS)[number];

const VALID_BUG_IDS = new Set<string>(ALL_INJECTABLE_BUGS);

function parseEnvBugs(): Set<InjectedBugId> {
  const raw = process.env.ACTIVE_BUGS ?? '';
  const out = new Set<InjectedBugId>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (VALID_BUG_IDS.has(trimmed)) {
      out.add(trimmed as InjectedBugId);
    }
  }
  return out;
}

class BugRegistry {
  private active = parseEnvBugs();

  has(id: InjectedBugId): boolean {
    return this.active.has(id);
  }

  list(): InjectedBugId[] {
    return Array.from(this.active);
  }

  setAll(ids: string[]): InjectedBugId[] {
    this.active.clear();
    for (const id of ids) {
      if (VALID_BUG_IDS.has(id)) this.active.add(id as InjectedBugId);
    }
    return this.list();
  }

  enable(id: string): InjectedBugId[] {
    if (VALID_BUG_IDS.has(id)) this.active.add(id as InjectedBugId);
    return this.list();
  }

  disable(id: string): InjectedBugId[] {
    this.active.delete(id as InjectedBugId);
    return this.list();
  }

  clear(): InjectedBugId[] {
    this.active.clear();
    return [];
  }
}

export const bugRegistry = new BugRegistry();
