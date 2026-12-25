export const KITCHEN_TIMER_STORAGE_KEY = 'mise.kitchenTimers.v1';
export const MAX_KITCHEN_TIMERS = 100;
export const MAX_TIMER_SECONDS = 604800;

export type TimerAssociation = {
  recipeId: string;
  recipeTitle: string;
  stepId?: string;
  stepLabel?: string;
};

export type TimerDraft = {
  label: string;
  seconds: number;
  association?: TimerAssociation;
  sourceKey?: string;
};

export type KitchenTimer = {
  id: string;
  label: string;
  durationSeconds: number;
  status: 'running' | 'paused' | 'finished';
  createdAt: number;
  endsAt: number | null;
  remainingMs: number | null;
  association?: TimerAssociation;
  sourceKey?: string;
  finishedAt: number | null;
  alarmPending: boolean;
  alarmPlayed: boolean;
  updatedAt: number;
  updatedBy: string;
};

export function validateTimerDraft(value: TimerDraft): string | null {
  const label = typeof value.label === 'string' ? value.label.trim() : '';
  if (!label) return 'Enter a timer name.';
  if (label.length > 120) return 'Timer names must be 120 characters or fewer.';
  if (!Number.isSafeInteger(value.seconds) || value.seconds < 1 || value.seconds > MAX_TIMER_SECONDS) return 'Enter a duration from 1 second to 7 days.';
  return null;
}

export function createKitchenTimer(draft: TimerDraft, now: number, id: string, updatedBy = 'local'): KitchenTimer {
  const error = validateTimerDraft(draft);
  if (error) throw new Error(error);
  const label = draft.label.trim();
  const association = draft.association && draft.association.recipeId && draft.association.recipeTitle
    ? { ...draft.association, recipeTitle: draft.association.recipeTitle.slice(0, 200), stepLabel: draft.association.stepLabel?.slice(0, 200) }
    : undefined;
  return {
    id,
    label,
    durationSeconds: draft.seconds,
    status: 'running',
    createdAt: now,
    endsAt: now + draft.seconds * 1000,
    remainingMs: null,
    ...(association ? { association } : {}),
    ...(draft.sourceKey ? { sourceKey: draft.sourceKey.slice(0, 512) } : {}),
    finishedAt: null,
    alarmPending: false,
    alarmPlayed: false,
    updatedAt: now,
    updatedBy,
  };
}

export function stableTimerValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableTimerValue).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableTimerValue((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function newerTimer(left: KitchenTimer, right: KitchenTimer): KitchenTimer {
  if (left.updatedAt !== right.updatedAt) return left.updatedAt > right.updatedAt ? left : right;
  if (left.updatedBy !== right.updatedBy) return left.updatedBy > right.updatedBy ? left : right;
  return stableTimerValue(left) >= stableTimerValue(right) ? left : right;
}

export function mergeKitchenTimers(...lists: KitchenTimer[][]): KitchenTimer[] {
  const byId = new Map<string, KitchenTimer>();
  for (const list of lists) for (const timer of list) {
    const previous = byId.get(timer.id);
    byId.set(timer.id, previous ? newerTimer(previous, timer) : timer);
  }
  return [...byId.values()].sort((left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id));
}

export function timerRemainingMs(timer: KitchenTimer, now: number): number {
  if (timer.status === 'paused') return Math.max(0, timer.remainingMs || 0);
  if (timer.status === 'finished') return 0;
  return Math.max(0, (timer.endsAt || now) - now);
}

export function formatTimerRemaining(remainingMs: number): string {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (days) return `${days}d ${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  if (hours) return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

export function finishExpiredTimers(timers: KitchenTimer[], now: number, foreground: boolean, updatedBy = 'timer-service'): KitchenTimer[] {
  let changed = false;
  const next = timers.map(timer => {
    if (timer.status !== 'running' || timerRemainingMs(timer, now) > 0) return timer;
    changed = true;
    return {
      ...timer,
      status: 'finished' as const,
      endsAt: null,
      remainingMs: 0,
      finishedAt: timer.endsAt || now,
      alarmPending: foreground,
      alarmPlayed: !foreground,
      updatedAt: now,
      updatedBy,
    };
  });
  return changed ? next : timers;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeStoredTimer(value: unknown, now: number): KitchenTimer | null {
  if (!isObject(value) || typeof value.id !== 'string' || !value.id || value.id.length > 128) return null;
  if (typeof value.label !== 'string' || !value.label.trim() || value.label.trim().length > 120) return null;
  if (!Number.isSafeInteger(value.durationSeconds) || (value.durationSeconds as number) < 1 || (value.durationSeconds as number) > MAX_TIMER_SECONDS) return null;
  if (!Number.isFinite(value.createdAt) || !['running', 'paused', 'finished'].includes(String(value.status))) return null;
  let association: TimerAssociation | undefined;
  if (isObject(value.association) && typeof value.association.recipeId === 'string' && typeof value.association.recipeTitle === 'string') {
    association = {
      recipeId: value.association.recipeId.slice(0, 512),
      recipeTitle: value.association.recipeTitle.slice(0, 200),
      ...(typeof value.association.stepId === 'string' ? { stepId: value.association.stepId.slice(0, 512) } : {}),
      ...(typeof value.association.stepLabel === 'string' ? { stepLabel: value.association.stepLabel.slice(0, 200) } : {}),
    };
  }
  const common = {
    id: value.id,
    label: value.label.trim(),
    durationSeconds: value.durationSeconds as number,
    createdAt: value.createdAt as number,
    updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt as number : value.createdAt as number,
    updatedBy: typeof value.updatedBy === 'string' && value.updatedBy.length <= 128 ? value.updatedBy : 'legacy',
    ...(association ? { association } : {}),
    ...(typeof value.sourceKey === 'string' && value.sourceKey.length <= 512 ? { sourceKey: value.sourceKey } : {}),
  };
  if (value.status === 'running' && Number.isFinite(value.endsAt)) {
    const endsAt = value.endsAt as number;
    if (endsAt <= now) return { ...common, status: 'finished', endsAt: null, remainingMs: 0, finishedAt: endsAt, alarmPending: false, alarmPlayed: true };
    return { ...common, status: 'running', endsAt, remainingMs: null, finishedAt: null, alarmPending: false, alarmPlayed: false };
  }
  if (value.status === 'paused' && Number.isFinite(value.remainingMs) && (value.remainingMs as number) >= 0 && (value.remainingMs as number) <= MAX_TIMER_SECONDS * 1000) {
    return { ...common, status: 'paused', endsAt: null, remainingMs: value.remainingMs as number, finishedAt: null, alarmPending: false, alarmPlayed: false };
  }
  if (value.status === 'finished' && Number.isFinite(value.finishedAt)) {
    return { ...common, status: 'finished', endsAt: null, remainingMs: 0, finishedAt: value.finishedAt as number, alarmPending: false, alarmPlayed: true };
  }
  return null;
}

export function parseStoredTimers(raw: string | null, now: number): KitchenTimer[] | null {
  if (!raw) return [];
  if (raw.length > 500_000) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value) || value.length > MAX_KITCHEN_TIMERS) return null;
    const timers = value.map(item => normalizeStoredTimer(item, now));
    if (timers.some(timer => timer === null)) return null;
    return timers as KitchenTimer[];
  } catch {
    return null;
  }
}
