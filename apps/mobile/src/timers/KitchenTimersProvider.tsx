import AsyncStorage from '@react-native-async-storage/async-storage';
import { createKitchenTimer, finishExpiredTimers, KITCHEN_TIMER_STORAGE_KEY, MAX_KITCHEN_TIMERS, parseStoredTimers, timerRemainingMs, validateTimerDraft, type KitchenTimer, type TimerDraft } from '@mise/core/kitchen-timers';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { AppState, Platform } from 'react-native';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';

const TIMER_CHANNEL_ID = 'mise-cooking-timers-v2';
type AlarmCapabilities = { notificationsGranted: boolean; exactAlarmsGranted: boolean; channelEnabled: boolean; channelSoundEnabled: boolean; channelVibrationEnabled: boolean; checked: boolean };
type TimerContextValue = {
  timers: KitchenTimer[];
  now: number;
  ready: boolean;
  storageReadable: boolean;
  storageAvailable: boolean;
  storageError: string;
  alarmError: string;
  capabilities: AlarmCapabilities;
  retryLoad: () => void;
  enableAlarmAccess: () => Promise<void>;
  startTimer: (draft: TimerDraft) => Promise<string | null>;
  updateTimer: (id: string, update: (timer: KitchenTimer) => KitchenTimer) => Promise<void>;
  removeTimer: (id: string) => Promise<void>;
};

const TimerContext = createContext<TimerContextValue | null>(null);
const timerId = () => globalThis.crypto?.randomUUID?.() || `timer-${Date.now()}-${Math.random().toString(36).slice(2)}`;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldPlaySound: true, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true }),
});

export function KitchenTimersProvider({ children }: PropsWithChildren) {
  const [timers, setTimers] = useState<KitchenTimer[]>([]);
  const timersRef = useRef(timers);
  const [now, setNow] = useState(Date.now);
  const [ready, setReady] = useState(false);
  const [storageReadable, setStorageReadable] = useState(false);
  const storageReadableRef = useRef(false);
  const loadEpoch = useRef(0);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [storageError, setStorageError] = useState('');
  const [alarmError, setAlarmError] = useState('');
  const [capabilities, setCapabilities] = useState<AlarmCapabilities>({ notificationsGranted: false, exactAlarmsGranted: false, channelEnabled: false, channelSoundEnabled: false, channelVibrationEnabled: false, checked: false });
  const capabilitiesRef = useRef(capabilities);
  const [loadGeneration, setLoadGeneration] = useState(0);
  const writeQueue = useRef<Promise<void>>(Promise.resolve());
  const alarmQueue = useRef<Promise<void>>(Promise.resolve());
  const [writerId] = useState(timerId);

  const refreshCapabilities = useCallback(async () => {
    try {
      const notificationStatus = await Notifications.getPermissionsAsync();
      const exactStatus = Platform.OS === 'android' ? await Notifications.getExactAlarmPermissionsAsync() : { granted: true };
      const channel = Platform.OS === 'android' ? await Notifications.getNotificationChannelAsync(TIMER_CHANNEL_ID) : null;
      const next = {
        notificationsGranted: notificationStatus.granted,
        exactAlarmsGranted: exactStatus.granted,
        channelEnabled: Platform.OS !== 'android' || !!channel && channel.importance > AndroidImportance.NONE,
        channelSoundEnabled: Platform.OS !== 'android' || !!channel && channel.sound !== null,
        channelVibrationEnabled: Platform.OS !== 'android' || !!channel && channel.enableVibrate,
        checked: true,
      };
      capabilitiesRef.current = next;
      setCapabilities(next);
      return next;
    } catch {
      const next = { notificationsGranted: false, exactAlarmsGranted: false, channelEnabled: false, channelSoundEnabled: false, channelVibrationEnabled: false, checked: true };
      capabilitiesRef.current = next;
      setCapabilities(next);
      return next;
    }
  }, []);

  const reconcileAlarms = useCallback((nextTimers: KitchenTimer[], access = capabilitiesRef.current) => {
    const epoch = loadEpoch.current;
    const current = () => storageReadableRef.current && loadEpoch.current === epoch;
    const operation = alarmQueue.current.catch(() => undefined).then(async () => {
      try {
        // A foreground event or permission refresh can race with initial loading or
        // a failed retry. Until timer storage is readable, the in-memory empty list
        // is not authoritative and must never cancel OS-owned schedules.
        if (!current()) return;
        const scheduled = await Notifications.getAllScheduledNotificationsAsync();
        if (!current()) return;
        const owned = scheduled.filter(item => typeof item.content.data?.miseTimerId === 'string');
        const canNotify = access.notificationsGranted && access.channelEnabled;
        const desiredRunning = new Map(nextTimers
          .filter(timer => timer.status === 'running' && !!timer.endsAt && timer.endsAt > Date.now())
          .map(timer => [timer.id, timer]));
        const keep = new Set<string>();
        for (const request of owned) {
          if (!current()) return;
          const id = request.content.data?.miseTimerId;
          const scheduledEnd = request.content.data?.miseTimerEndAt;
          const running = typeof id === 'string' ? desiredRunning.get(id) : undefined;
          const pendingFinished = typeof id === 'string' ? nextTimers.find(timer => timer.id === id && timer.status === 'finished') : undefined;
          const scheduledExactMode = request.content.data?.miseTimerExact;
          if (canNotify && running && scheduledEnd === running.endsAt && scheduledExactMode === access.exactAlarmsGranted) keep.add(request.identifier);
          else if (canNotify && pendingFinished && scheduledEnd === pendingFinished.finishedAt && scheduledExactMode === access.exactAlarmsGranted) keep.add(request.identifier);
          else await Notifications.cancelScheduledNotificationAsync(request.identifier);
        }
        if (!canNotify) {
          setAlarmError('');
          return;
        }
        const scheduledIds = new Set(owned.filter(item => keep.has(item.identifier)).map(item => item.content.data?.miseTimerId).filter((id): id is string => typeof id === 'string'));
        for (const timer of desiredRunning.values()) {
          if (!current()) return;
          if (scheduledIds.has(timer.id)) continue;
          await Notifications.scheduleNotificationAsync({
            content: {
              title: `Timer finished: ${timer.label}`,
              body: timer.association?.stepLabel ? `${timer.association.recipeTitle} · ${timer.association.stepLabel}` : 'Your cooking timer is done.',
              sound: 'default',
              data: { miseTimerId: timer.id, miseTimerEndAt: timer.endsAt, miseTimerExact: access.exactAlarmsGranted },
            },
            trigger: {
              type: Notifications.SchedulableTriggerInputTypes.DATE,
              date: new Date(timer.endsAt!),
              channelId: TIMER_CHANNEL_ID,
              delivery: access.exactAlarmsGranted ? 'alarmClock' : 'bestEffort',
            },
          });
        }
        setAlarmError('');
      } catch (error) {
        setAlarmError(error instanceof Error ? `Timer alarm scheduling failed: ${error.message}` : 'Timer alarm scheduling failed. Running timers are still saved in Mise.');
      }
    });
    alarmQueue.current = operation;
    return operation;
  }, []);

  const persistTimers = useCallback((update: KitchenTimer[] | ((current: KitchenTimer[]) => KitchenTimer[])) => {
    const operation = writeQueue.current.catch(() => undefined).then(async () => {
      if (!storageReadableRef.current) {
        setStorageError('Saved timers could not be read. Retry loading before changing timers.');
        return false;
      }
      const previous = timersRef.current;
      const next = typeof update === 'function' ? update(timersRef.current) : update;
      try {
        await AsyncStorage.setItem(KITCHEN_TIMER_STORAGE_KEY, JSON.stringify(next));
        timersRef.current = next;
        setTimers(next);
        setStorageAvailable(true);
        setStorageError('');
        await reconcileAlarms(next);
        return true;
      } catch {
        timersRef.current = previous;
        setTimers(previous);
        setStorageAvailable(false);
        setStorageError('Timer changes could not be saved. The previous timer state was restored and its prior alarm remains in place. Retry the action after device storage is available.');
        return false;
      }
    });
    writeQueue.current = operation.then(() => undefined);
    return operation;
  }, [reconcileAlarms]);

  useEffect(() => {
    let active = true;
    storageReadableRef.current = false;
    void (async () => {
      let nextCapabilities = capabilitiesRef.current;
      try {
        // A retry must read after every write already accepted by the queue.
        // Otherwise a delayed read can restore an older snapshot over that write.
        await writeQueue.current;
        await alarmQueue.current;
        if (!active) return;
        await Notifications.setNotificationChannelAsync(TIMER_CHANNEL_ID, {
          name: 'Cooking timers',
          importance: AndroidImportance.MAX,
          vibrationPattern: [0, 250, 150, 250],
          enableVibrate: true,
        });
        nextCapabilities = await refreshCapabilities();
        const raw = await AsyncStorage.getItem(KITCHEN_TIMER_STORAGE_KEY);
        if (!active) return;
        if (raw === null) {
          storageReadableRef.current = true;
          setStorageReadable(true);
          setTimers([]);
          timersRef.current = [];
          setReady(true);
          await reconcileAlarms([], nextCapabilities);
          return;
        }
        const parsed = parseStoredTimers(raw, Date.now());
        if (!parsed) {
          storageReadableRef.current = true;
          setStorageReadable(true);
          setStorageError('Saved timer data could not be read. The timer list was reset.');
          setStorageAvailable(false);
          setTimers([]);
          timersRef.current = [];
          setReady(true);
          await reconcileAlarms([], nextCapabilities);
          return;
        }
        const restored = finishExpiredTimers(parsed, Date.now(), false, writerId);
        storageReadableRef.current = true;
        setStorageReadable(true);
        setTimers(restored);
        timersRef.current = restored;
        setReady(true);
        await reconcileAlarms(restored, nextCapabilities);
      } catch {
        if (!active) return;
        setStorageReadable(false);
        storageReadableRef.current = false;
        setStorageAvailable(false);
        setStorageError('Saved timers could not be read. No timer changes will be written until storage can be read again.');
        setReady(true);
      }
    })();
    return () => { active = false; };
  }, [loadGeneration, reconcileAlarms, refreshCapabilities, writerId]);

  useEffect(() => {
    const tick = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (finishExpiredTimers(timersRef.current, current, true, writerId) !== timersRef.current) {
        void persistTimers(currentTimers => finishExpiredTimers(currentTimers, current, true, writerId));
      }
    }, 1000);
    const received = Notifications.addNotificationReceivedListener(notification => {
      const id = notification.request.content.data?.miseTimerId;
      const scheduledEnd = notification.request.content.data?.miseTimerEndAt;
      if (typeof id !== 'string' || typeof scheduledEnd !== 'number' || !Number.isFinite(scheduledEnd)) return;
      const at = Date.now();
      void persistTimers(current => current.map(timer => {
        // Date triggers can arrive after an extension, pause or cancellation. Only
        // the notification for the current running deadline may finish this timer.
        if (timer.id !== id || timer.status !== 'running' || timer.endsAt !== scheduledEnd) return timer;
        return {
          ...timer, status: 'finished' as const, endsAt: null, remainingMs: 0,
          finishedAt: scheduledEnd, alarmPending: false, alarmPlayed: true, updatedAt: at, updatedBy: writerId,
        };
      }));
    });
    const appState = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      void refreshCapabilities().then(access => reconcileAlarms(timersRef.current, access));
      setNow(Date.now());
      if (finishExpiredTimers(timersRef.current, Date.now(), true, writerId) !== timersRef.current) {
        const current = Date.now();
        void persistTimers(currentTimers => finishExpiredTimers(currentTimers, current, true, writerId));
      }
    });
    return () => { clearInterval(tick); received.remove(); appState.remove(); };
  }, [persistTimers, reconcileAlarms, refreshCapabilities, writerId]);

  const enableAlarmAccess = useCallback(async () => {
    try {
      await Notifications.setNotificationChannelAsync(TIMER_CHANNEL_ID, {
        name: 'Cooking timers', importance: AndroidImportance.MAX,
        vibrationPattern: [0, 250, 150, 250], enableVibrate: true,
      });
      let notificationStatus = await Notifications.getPermissionsAsync();
      if (!notificationStatus.granted) notificationStatus = await Notifications.requestPermissionsAsync();
      let exactStatus = Platform.OS === 'android' ? await Notifications.getExactAlarmPermissionsAsync() : { granted: true };
      if (!exactStatus.granted && Platform.OS === 'android') exactStatus = await Notifications.requestExactAlarmPermissionsAsync();
      const next = await refreshCapabilities();
      await reconcileAlarms(timersRef.current, next);
    } catch (error) {
      setAlarmError(error instanceof Error ? `Alarm permission could not be updated: ${error.message}` : 'Alarm permission could not be updated. Check Android Settings and retry.');
      await refreshCapabilities();
    }
  }, [reconcileAlarms, refreshCapabilities]);

  const startTimer = useCallback(async (draft: TimerDraft) => {
    if (!storageReadableRef.current) return 'Saved timers could not be read. Retry loading before starting a timer.';
    const validation = validateTimerDraft(draft);
    if (validation) return validation;
    if (draft.sourceKey && timersRef.current.some(timer => timer.sourceKey === draft.sourceKey && ['running', 'paused'].includes(timer.status))) return 'A timer for this step is already active.';
    if (timersRef.current.length >= MAX_KITCHEN_TIMERS) return `You have ${MAX_KITCHEN_TIMERS} timers. Dismiss one before starting another.`;
    const timer = createKitchenTimer(draft, Date.now(), timerId(), writerId);
    let duplicate = false;
    let full = false;
    const saved = await persistTimers(current => {
      duplicate = !!draft.sourceKey && current.some(item => item.sourceKey === draft.sourceKey && ['running', 'paused'].includes(item.status));
      full = current.length >= MAX_KITCHEN_TIMERS;
      return duplicate || full ? current : [timer, ...current];
    });
    if (duplicate) return 'A timer for this step is already active.';
    if (full) return `You have ${MAX_KITCHEN_TIMERS} timers. Dismiss one before starting another.`;
    if (!saved) return 'Timer could not be saved. Check device storage and retry.';
    return null;
  }, [persistTimers, writerId]);

  const updateTimer = useCallback(async (id: string, update: (timer: KitchenTimer) => KitchenTimer) => {
    if (!storageReadableRef.current) return;
    const at = Date.now();
    await persistTimers(current => current.map(timer => timer.id === id ? { ...update(timer), updatedAt: at, updatedBy: writerId } : timer));
  }, [persistTimers, writerId]);

  const removeTimer = useCallback(async (id: string) => {
    if (!storageReadableRef.current) return;
    await persistTimers(current => current.filter(timer => timer.id !== id));
  }, [persistTimers]);

  const value = useMemo<TimerContextValue>(() => ({
    timers, now, ready, storageReadable, storageAvailable, storageError, alarmError, capabilities,
    retryLoad: () => {
      loadEpoch.current += 1;
      storageReadableRef.current = false;
      setReady(false);
      setStorageReadable(false);
      setStorageError('');
      setLoadGeneration(value => value + 1);
    }, enableAlarmAccess,
    startTimer, updateTimer, removeTimer,
  }), [timers, now, ready, storageReadable, storageAvailable, storageError, alarmError, capabilities, enableAlarmAccess, startTimer, updateTimer, removeTimer]);

  return <TimerContext.Provider value={value}>{children}</TimerContext.Provider>;
}

export function useKitchenTimers() {
  const value = useContext(TimerContext);
  if (!value) throw new Error('useKitchenTimers must be used inside KitchenTimersProvider.');
  return value;
}
