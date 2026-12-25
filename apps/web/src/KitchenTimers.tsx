import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createKitchenTimer, finishExpiredTimers, formatTimerRemaining, KITCHEN_TIMER_STORAGE_KEY, MAX_KITCHEN_TIMERS, mergeKitchenTimers, parseStoredTimers, stableTimerValue, timerRemainingMs, validateTimerDraft, type KitchenTimer, type TimerDraft } from './KitchenTimerModel';

type TimerContextValue = { timers: KitchenTimer[]; openPanel: (draft?: TimerDraft) => void; startTimer: (draft: TimerDraft) => string | null };
const TimerContext = createContext<TimerContextValue | null>(null);
const uid = () => globalThis.crypto?.randomUUID?.() || `timer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const TOMBSTONE_STORAGE_KEY = `${KITCHEN_TIMER_STORAGE_KEY}.deleted`;
type DeletedTimers = Record<string, number>;

function parseDeletedTimers(raw: string | null, now: number): DeletedTimers | null {
  if (!raw) return {};
  if (raw.length > 500_000) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const result: DeletedTimers = {};
    for (const [id, removedAt] of Object.entries(value)) {
      if (id.length <= 128 && Number.isFinite(removedAt) && (removedAt as number) > now - 30 * 86400_000) result[id] = removedAt as number;
    }
    return Object.keys(result).length <= 5000 ? result : null;
  } catch { return null; }
}

function mergeDeletedTimers(...values: DeletedTimers[]): DeletedTimers {
  const result: DeletedTimers = {};
  for (const value of values) for (const [id, removedAt] of Object.entries(value)) result[id] = Math.max(result[id] || 0, removedAt);
  const entries = Object.entries(result).sort((left, right) => right[1] - left[1]).slice(0, 5000);
  return Object.fromEntries(entries);
}

function sameValue(left: unknown, right: unknown): boolean { return stableTimerValue(left) === stableTimerValue(right); }

function initialTimers(): { timers: KitchenTimer[]; deletedAt: DeletedTimers; available: boolean; corrupt: boolean } {
  try {
    const now = Date.now(); const deletedAt = parseDeletedTimers(localStorage.getItem(TOMBSTONE_STORAGE_KEY), now) || {};
    const value = parseStoredTimers(localStorage.getItem(KITCHEN_TIMER_STORAGE_KEY), now);
    return value ? { timers: finishExpiredTimers(value.filter(timer => !deletedAt[timer.id]), now, false), deletedAt, available: true, corrupt: false } : { timers: [], deletedAt, available: true, corrupt: true };
  } catch { return { timers: [], deletedAt: {}, available: false, corrupt: false }; }
}

export function useKitchenTimers() {
  const context = useContext(TimerContext);
  if (!context) throw new Error('useKitchenTimers must be used inside KitchenTimersProvider');
  return context;
}

export function KitchenTimersProvider({ children }: { children: React.ReactNode }) {
  const [initial] = useState(initialTimers);
  const [timers, setTimers] = useState(initial.timers);
  const [deletedAt, setDeletedAt] = useState(initial.deletedAt);
  const [storageAvailable, setStorageAvailable] = useState(initial.available);
  const [corruptNotice, setCorruptNotice] = useState(initial.corrupt);
  const [now, setNow] = useState(Date.now());
  const [panelOpen, setPanelOpen] = useState(false);
  const [draft, setDraft] = useState<TimerDraft>({ label: '', seconds: 60 });
  const [error, setError] = useState('');
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [soundMessage, setSoundMessage] = useState('Alarm sound needs to be enabled in this tab. Timers still finish visibly if sound is unavailable.');
  const audio = useRef<AudioContext | null>(null);
  const claimedAlarms = useRef(new Set<string>());
  const timersRef = useRef(timers);
  const deletedRef = useRef(deletedAt);
  const writerId = useRef(uid()).current;
  const pendingLocalWrite = useRef(false);
  timersRef.current = timers;
  deletedRef.current = deletedAt;

  function updateTimers(updater: (current: KitchenTimer[]) => KitchenTimer[]) {
    pendingLocalWrite.current = true;
    const next = updater(timersRef.current);
    timersRef.current = next;
    setTimers(next);
  }

  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 250); return () => clearInterval(id); }, []);
  useEffect(() => {
    const finished = finishExpiredTimers(timersRef.current, now, document.visibilityState === 'visible');
    if (finished !== timersRef.current) updateTimers(() => finished.map(timer => timer.status === 'finished' && timer.updatedBy === 'timer-service' ? { ...timer, updatedBy: writerId } : timer));
  }, [now]);
  useEffect(() => {
    if (!pendingLocalWrite.current) return;
    pendingLocalWrite.current = false;
    try {
      const storedRaw = localStorage.getItem(KITCHEN_TIMER_STORAGE_KEY);
      const stored = parseStoredTimers(storedRaw, Date.now()) || [];
      const storedDeleted = parseDeletedTimers(localStorage.getItem(TOMBSTONE_STORAGE_KEY), Date.now()) || {};
      const mergedDeleted = mergeDeletedTimers(deletedAt, storedDeleted);
      const mergedTimers = mergeKitchenTimers(timers, stored).filter(timer => !mergedDeleted[timer.id]);
      if (!sameValue(mergedDeleted, storedDeleted)) localStorage.setItem(TOMBSTONE_STORAGE_KEY, JSON.stringify(mergedDeleted));
      if (!sameValue(mergedTimers, stored)) localStorage.setItem(KITCHEN_TIMER_STORAGE_KEY, JSON.stringify(mergedTimers));
      setStorageAvailable(true);
      if (!sameValue(mergedDeleted, deletedRef.current)) { pendingLocalWrite.current = true; setDeletedAt(mergedDeleted); }
      if (!sameValue(mergedTimers, timersRef.current)) { pendingLocalWrite.current = true; setTimers(mergedTimers); }
    } catch { setStorageAvailable(false); }
  }, [timers, deletedAt]);
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === TOMBSTONE_STORAGE_KEY) {
        const incoming = parseDeletedTimers(event.newValue, Date.now());
        if (!incoming) return;
        const merged = mergeDeletedTimers(deletedRef.current, incoming);
        if (!sameValue(merged, incoming)) pendingLocalWrite.current = true;
        setDeletedAt(merged);
        setTimers(current => current.filter(timer => !merged[timer.id]));
        return;
      }
      if (event.key !== KITCHEN_TIMER_STORAGE_KEY) return;
      const parsed = parseStoredTimers(event.newValue, Date.now());
      if (!parsed) return;
      const merged = mergeKitchenTimers(timersRef.current, parsed).filter(timer => !deletedRef.current[timer.id]);
      const incoming = parsed.filter(timer => !deletedRef.current[timer.id]);
      if (!sameValue(merged, incoming)) {
        // Repair storage in this event turn. A state update alone is not enough
        // when the merge already matches local React state, because React may
        // have no new state transition to schedule the persistence effect.
        try {
          const latest = parseStoredTimers(localStorage.getItem(KITCHEN_TIMER_STORAGE_KEY), Date.now()) || [];
          const repaired = mergeKitchenTimers(merged, latest).filter(timer => !deletedRef.current[timer.id]);
          if (!sameValue(repaired, latest)) localStorage.setItem(KITCHEN_TIMER_STORAGE_KEY, JSON.stringify(repaired));
        } catch { setStorageAvailable(false); }
      }
      if (!sameValue(merged, timersRef.current)) {
        const next = finishExpiredTimers(merged, Date.now(), false, writerId);
        timersRef.current = next;
        setTimers(next);
      }
    }
    addEventListener('storage', sync); return () => removeEventListener('storage', sync);
  }, []);
  useEffect(() => {
    if (!soundEnabled || document.visibilityState !== 'visible') return;
    const pending = timers.filter(timer => timer.status === 'finished' && timer.alarmPending && !timer.alarmPlayed);
    if (!pending.length) return;
    try {
      const context = audio.current;
      if (!context || context.state !== 'running') return;
      for (const timer of pending) {
        let claimed = claimedAlarms.current.has(timer.id);
        try {
          const claimKey = `${KITCHEN_TIMER_STORAGE_KEY}.alarm.${timer.id}`;
          if (localStorage.getItem(claimKey)) claimed = true;
          else localStorage.setItem(claimKey, String(Date.now()));
        } catch { /* Per-tab claims still prevent repeat playback when storage is unavailable. */ }
        claimedAlarms.current.add(timer.id);
        if (claimed) continue;
        const oscillator = context.createOscillator(); const gain = context.createGain();
        oscillator.frequency.value = 880; gain.gain.setValueAtTime(0.0001, context.currentTime); gain.gain.exponentialRampToValueAtTime(0.18, context.currentTime + 0.02); gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.42);
        oscillator.connect(gain); gain.connect(context.destination); oscillator.start(); oscillator.stop(context.currentTime + 0.45);
      }
      updateTimers(current => current.map(timer => pending.some(item => item.id === timer.id) ? { ...timer, alarmPending: false, alarmPlayed: true, updatedAt: Date.now(), updatedBy: writerId } : timer));
    } catch { setSoundMessage('Sound playback is blocked. Finished timers remain visible.'); setSoundEnabled(false); }
  }, [timers, soundEnabled]);

  const openPanel = useCallback((nextDraft?: TimerDraft) => { setDraft(nextDraft || { label: '', seconds: 60 }); setError(''); setPanelOpen(true); }, []);
  const startTimer = useCallback((value: TimerDraft) => {
    if (value.sourceKey && timersRef.current.some(timer => timer.sourceKey === value.sourceKey && ['running', 'paused'].includes(timer.status))) return null;
    if (timersRef.current.length >= MAX_KITCHEN_TIMERS) return `You have ${MAX_KITCHEN_TIMERS} timers. Cancel or dismiss one before starting another.`;
    const validationError = validateTimerDraft(value);
    if (validationError) return `Timer not started: ${validationError}`;
    const timer = createKitchenTimer(value, Date.now(), uid(), writerId);
    updateTimers(current => [timer, ...current]); return null;
  }, [writerId]);
  const value = useMemo(() => ({ timers, openPanel, startTimer }), [timers, openPanel, startTimer]);
  const runningCount = timers.filter(timer => timer.status === 'running').length;
  const finishedCount = timers.filter(timer => timer.status === 'finished').length;
  function updateTimer(id: string, transform: (timer: KitchenTimer) => KitchenTimer) { const updatedAt = Date.now(); updateTimers(current => current.map(timer => timer.id === id ? { ...transform(timer), updatedAt, updatedBy: writerId } : timer)); }
  function removeTimer(id: string) {
    const removedAt = Date.now(); pendingLocalWrite.current = true;
    const next = mergeDeletedTimers(deletedRef.current, { [id]: removedAt });
    setDeletedAt(next);
    updateTimers(current => current.filter(timer => timer.id !== id));
  }
  async function enableSound() {
    try {
      const Context = window.AudioContext;
      if (!Context) throw new Error('Audio is unavailable in this browser.');
      const next = audio.current || new Context(); audio.current = next;
      await next.resume();
      const oscillator = next.createOscillator(); const gain = next.createGain(); gain.gain.value = 0.12; oscillator.frequency.value = 660; oscillator.connect(gain); gain.connect(next.destination); oscillator.start(); oscillator.stop(next.currentTime + 0.12);
      setSoundEnabled(true); setSoundMessage('Alarm sound is enabled while this tab is open and in the foreground.');
    } catch { setSoundEnabled(false); setSoundMessage('Sound could not be enabled. Finished timers remain visible.'); }
  }
  function submit(event: React.FormEvent) { event.preventDefault(); const message = startTimer(draft); if (message) { setError(message); return; } setDraft({ label: '', seconds: 60 }); setError(''); }

  return <TimerContext.Provider value={value}>{children}
    <button type="button" className="global-timer-trigger" aria-label={`Timers${runningCount ? `, ${runningCount} running` : ''}${finishedCount ? `, ${finishedCount} finished` : ''}`} onClick={() => openPanel()}><span aria-hidden="true">◷</span> Timers{runningCount ? ` · ${runningCount} running` : ''}{finishedCount ? ` · ${finishedCount} finished` : ''}</button>
    {finishedCount > 0 && <div className="timer-attention" role="status" aria-live="polite"><span>{finishedCount} timer{finishedCount === 1 ? '' : 's'} finished</span><button type="button" className="secondary" onClick={() => openPanel()}>Review timers</button></div>}
    {panelOpen && <div className="timer-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setPanelOpen(false); }}><section className="timer-panel" role="dialog" aria-modal="true" aria-labelledby="timer-panel-title">
      <header><div><p className="eyebrow">YOUR KITCHEN</p><h2 id="timer-panel-title">Timers</h2></div><button className="secondary" onClick={() => setPanelOpen(false)}>Close</button></header>
      {!storageAvailable && <p role="status" className="quantity-notice">Browser storage is unavailable. Timers will stay in memory until this page closes.</p>}
      {corruptNotice && <p role="status" className="quantity-notice">Saved timer data could not be read, so the timer list was cleared.</p>}
      <p className="timer-limit-note">Timers run while this page is open. Finished timers stay visible after the page is suspended; background alarms are not guaranteed.</p>
      <div className="timer-sound"><p role="status">{soundMessage}</p><button type="button" className="secondary" onClick={() => void enableSound()}>{soundEnabled ? 'Test alarm sound' : 'Enable alarm sound'}</button></div>
      <form className="timer-create" onSubmit={submit}><h3>New timer</h3><label>Name<input value={draft.label} maxLength={120} onChange={event => setDraft({ ...draft, label: event.target.value })} placeholder="e.g. Simmer sauce" /></label><label>Seconds<input type="number" min="1" max="604800" step="1" value={draft.seconds} onChange={event => setDraft({ ...draft, seconds: Number(event.target.value) })} /></label>{draft.association && <p className="timer-association">For {draft.association.recipeTitle}{draft.association.stepLabel ? ` · ${draft.association.stepLabel}` : ''}</p>}{error && <p role="alert">{error}</p>}<button type="submit">Start timer</button></form>
      <div className="timer-list" aria-label="Timer list">{timers.length ? timers.map(timer => <article className={`timer-card timer-${timer.status}`} key={timer.id}><div className="timer-card-main"><strong>{timer.label}</strong><output aria-label={`${timer.label} remaining`}>{timer.status === 'finished' ? 'Finished' : timer.status === 'paused' ? `Paused · ${formatTimerRemaining(timerRemainingMs(timer, now))}` : formatTimerRemaining(timerRemainingMs(timer, now))}</output>{timer.association && <small>{timer.association.recipeTitle}{timer.association.stepLabel ? ` · ${timer.association.stepLabel}` : ''}</small>}</div><div className="timer-card-actions">{timer.status === 'running' && <button className="secondary" onClick={() => updateTimer(timer.id, value => { const remainingMs = timerRemainingMs(value, Date.now()); return { ...value, status: 'paused', endsAt: null, remainingMs, alarmPending: false }; })}>Pause</button>}{timer.status === 'paused' && <button className="secondary" onClick={() => updateTimer(timer.id, value => ({ ...value, status: 'running', endsAt: Date.now() + timerRemainingMs(value, Date.now()), remainingMs: null }))}>Resume</button>}{timer.status !== 'finished' && <button className="secondary" onClick={() => updateTimer(timer.id, value => value.status === 'paused' ? { ...value, remainingMs: Math.min(604800000, timerRemainingMs(value, Date.now()) + 60000), durationSeconds: Math.min(604800, value.durationSeconds + 60) } : { ...value, endsAt: (value.endsAt || Date.now()) + 60000, durationSeconds: Math.min(604800, value.durationSeconds + 60) })}>+1 min</button>}{timer.status === 'finished' ? <button className="secondary" onClick={() => removeTimer(timer.id)}>Dismiss</button> : <button className="secondary" onClick={() => removeTimer(timer.id)}>Cancel</button>}</div></article>) : <p className="empty-state">No timers yet. Start one here or from a recipe step.</p>}</div>
    </section></div>}
  </TimerContext.Provider>;
}
