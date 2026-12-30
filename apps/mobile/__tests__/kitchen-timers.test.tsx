import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { act, cleanup, fireEvent, renderRouter, waitFor } from 'expo-router/testing-library';
import { Platform, Pressable, Text } from 'react-native';
import { KITCHEN_TIMER_STORAGE_KEY, type KitchenTimer } from '@mise/core/kitchen-timers';
import { useKitchenTimers } from '../src/timers/KitchenTimersProvider';
import { miseRoutes } from '../testUtils/navigationHarness';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

let scheduled: Array<{ identifier: string; content: { data?: Record<string, unknown> }; trigger: unknown }>;
let scheduleSequence: number;
const platformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');
const mockStorage = AsyncStorage as typeof AsyncStorage & { __INTERNAL_MOCK_STORAGE__: Record<string, string> };

function ConcurrentStartHarness() {
  const { startTimer } = useKitchenTimers();
  return <Pressable accessibilityRole="button" onPress={() => {
    void startTimer({ label: 'Sauce', seconds: 90, sourceKey: 'recipe-a:step-a:sauce', association: { recipeId: 'recipe-a', recipeTitle: 'Recipe A', stepId: 'step-a', stepLabel: 'Sauce' } });
    void startTimer({ label: 'Pasta', seconds: 120, sourceKey: 'recipe-b:step-b:pasta', association: { recipeId: 'recipe-b', recipeTitle: 'Recipe B', stepId: 'step-b', stepLabel: 'Pasta' } });
  }}><Text>Start independent timers</Text></Pressable>;
}

function AlarmReconcileHarness() {
  const { enableAlarmAccess, storageReadable } = useKitchenTimers();
  return <><Text>{storageReadable ? 'Storage readable' : 'Storage unreadable'}</Text><Pressable accessibilityRole="button" onPress={() => void enableAlarmAccess()}><Text>Reconcile timer alarms</Text></Pressable></>;
}

function RetryRaceHarness() {
  const { startTimer, retryLoad, enableAlarmAccess, ready, timers } = useKitchenTimers();
  return <>
    <Text>{ready ? 'Timers ready' : 'Timers loading'}</Text>
    {timers.map(timer => <Text key={timer.id}>{timer.label}</Text>)}
    <Pressable accessibilityRole="button" onPress={() => { void startTimer({ label: 'Queued timer', seconds: 300 }); }}><Text>Queue timer</Text></Pressable>
    <Pressable accessibilityRole="button" onPress={retryLoad}><Text>Retry timers</Text></Pressable>
    <Pressable accessibilityRole="button" onPress={() => { void enableAlarmAccess(); }}><Text>Refresh alarms</Text></Pressable>
  </>;
}

beforeEach(async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  await AsyncStorage.clear();
  scheduled = [];
  scheduleSequence = 0;
  jest.clearAllMocks();
  jest.mocked(AsyncStorage.getItem).mockImplementation(async key => mockStorage.__INTERNAL_MOCK_STORAGE__[key] ?? null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => { mockStorage.__INTERNAL_MOCK_STORAGE__[key] = value; });
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ granted: true, status: 'granted' } as never);
  jest.mocked(Notifications.getExactAlarmPermissionsAsync).mockResolvedValue({ granted: true, status: 'granted' } as never);
  jest.mocked(Notifications.getNotificationChannelAsync).mockResolvedValue({ id: 'mise-cooking-timers-v2', importance: Notifications.AndroidImportance.MAX, sound: 'default', enableVibrate: true } as never);
  jest.mocked(Notifications.getAllScheduledNotificationsAsync).mockImplementation(async () => scheduled as never);
  jest.mocked(Notifications.scheduleNotificationAsync).mockImplementation(async request => {
    const identifier = `timer-notification-${++scheduleSequence}`;
    scheduled.push({ identifier, content: request.content, trigger: request.trigger });
    return identifier;
  });
  jest.mocked(Notifications.cancelScheduledNotificationAsync).mockImplementation(async identifier => {
    scheduled = scheduled.filter(item => item.identifier !== identifier);
  });
});
afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
  if (platformDescriptor) Object.defineProperty(Platform, 'OS', platformDescriptor);
});

it('schedules an absolute OS alarm for a named timer and cancels it when paused', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/(tabs)/timers' });
  await view.findByText('No timers yet');
  await fireEvent.changeText(view.getByLabelText('Timer name'), 'Pasta water');
  await fireEvent.changeText(view.getByLabelText('Duration in seconds'), '90');
  await fireEvent.press(view.getByRole('button', { name: 'Start timer' }));
  await view.findByText('Pasta water');

  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
  expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith('mise-cooking-timers-v2', expect.objectContaining({ enableVibrate: true, vibrationPattern: [0, 250, 150, 250] }));
  const request = jest.mocked(Notifications.scheduleNotificationAsync).mock.calls[0][0];
  expect(request.trigger).toMatchObject({ type: 'date', delivery: 'alarmClock', channelId: 'mise-cooking-timers-v2' });
  expect(request.content).toMatchObject({ title: 'Timer finished: Pasta water', data: { miseTimerEndAt: expect.any(Number) } });
  expect(new Date((request.trigger as { date: Date }).date).getTime()).toBeGreaterThan(Date.now());

  await fireEvent.press(view.getByRole('button', { name: 'Pause' }));
  await waitFor(() => expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('timer-notification-1'));
  const saved = JSON.parse((await AsyncStorage.getItem(KITCHEN_TIMER_STORAGE_KEY)) || '[]') as KitchenTimer[];
  expect(saved[0]).toMatchObject({ label: 'Pasta water', status: 'paused', endsAt: null });
});

it('reschedules the OS alarm after resume and extension, then cancels it', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/(tabs)/timers' });
  await view.findByText('No timers yet');
  await fireEvent.changeText(view.getByLabelText('Timer name'), 'Rice');
  await fireEvent.changeText(view.getByLabelText('Duration in seconds'), '90');
  await fireEvent.press(view.getByRole('button', { name: 'Start timer' }));
  await view.findByText('Rice');
  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);

  await fireEvent.press(view.getByRole('button', { name: 'Pause' }));
  await waitFor(() => expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('timer-notification-1'));
  await fireEvent.press(view.getByRole('button', { name: 'Resume' }));
  await waitFor(() => expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(2));
  const resumedEnd = (jest.mocked(Notifications.scheduleNotificationAsync).mock.calls[1][0].trigger as { date: Date }).date.getTime();

  await fireEvent.press(view.getByRole('button', { name: '+1 min' }));
  await waitFor(() => expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(3));
  const extendedEnd = (jest.mocked(Notifications.scheduleNotificationAsync).mock.calls[2][0].trigger as { date: Date }).date.getTime();
  expect(extendedEnd).toBeGreaterThanOrEqual(resumedEnd + 60_000);
  expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('timer-notification-2');

  await fireEvent.press(view.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('timer-notification-3'));
  expect(scheduled).toHaveLength(0);
});

it('uses best-effort delivery and shows the degraded exact-alarm state', async () => {
  jest.mocked(Notifications.getExactAlarmPermissionsAsync).mockResolvedValue({ granted: false, status: 'denied' } as never);
  const view = await renderRouter(miseRoutes, { initialUrl: '/(tabs)/timers' });
  await view.findByText('Exact alarms are off');
  await fireEvent.changeText(view.getByLabelText('Timer name'), 'Oven');
  await fireEvent.press(view.getByRole('button', { name: 'Start timer' }));

  const request = jest.mocked(Notifications.scheduleNotificationAsync).mock.calls[0][0];
  expect(request.trigger).toMatchObject({ delivery: 'bestEffort' });
  expect(view.getAllByText(/may deliver timer notifications late/).length).toBeGreaterThan(0);
});

it('restores a saved absolute deadline and re-registers its OS alarm', async () => {
  const endsAt = Date.now() + 120_000;
  const saved: KitchenTimer = { id: 'saved-id', label: 'Rest', durationSeconds: 180, status: 'running', createdAt: Date.now() - 60_000, endsAt, remainingMs: null, finishedAt: null, alarmPending: false, alarmPlayed: false, updatedAt: Date.now(), updatedBy: 'test' };
  await AsyncStorage.setItem(KITCHEN_TIMER_STORAGE_KEY, JSON.stringify([saved]));
  const view = await renderRouter(miseRoutes, { initialUrl: '/(tabs)/timers' });
  await view.findByText('Rest');

  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
  expect(jest.mocked(Notifications.scheduleNotificationAsync).mock.calls[0][0].content.data).toMatchObject({ miseTimerId: 'saved-id', miseTimerEndAt: endsAt, miseTimerExact: true });
  expect(jest.mocked(Notifications.scheduleNotificationAsync).mock.calls[0][0].trigger).toMatchObject({ delivery: 'alarmClock' });
});

it('ignores a notification callback from a superseded timer deadline', async () => {
  const originalEnd = Date.now() + 120_000;
  const saved: KitchenTimer = { id: 'stale-callback', label: 'Rice', durationSeconds: 180, status: 'running', createdAt: Date.now(), endsAt: originalEnd, remainingMs: null, finishedAt: null, alarmPending: false, alarmPlayed: false, updatedAt: Date.now(), updatedBy: 'test' };
  await AsyncStorage.setItem(KITCHEN_TIMER_STORAGE_KEY, JSON.stringify([saved]));
  const view = await renderRouter(miseRoutes, { initialUrl: '/(tabs)/timers' });
  await view.findByText('Rice');
  const receivedListener = jest.mocked(Notifications.addNotificationReceivedListener).mock.calls.at(-1)?.[0];
  expect(receivedListener).toBeDefined();

  await fireEvent.press(view.getByRole('button', { name: '+1 min' }));
  await waitFor(() => expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(2));
  const currentEnd = (jest.mocked(Notifications.scheduleNotificationAsync).mock.calls[1][0].trigger as { date: Date }).date.getTime();
  expect(currentEnd).toBeGreaterThan(originalEnd);

  receivedListener?.({ request: { content: { data: { miseTimerId: 'stale-callback', miseTimerEndAt: originalEnd } } } } as unknown as Notifications.Notification);
  await waitFor(async () => {
    const current = JSON.parse((await AsyncStorage.getItem(KITCHEN_TIMER_STORAGE_KEY)) || '[]') as KitchenTimer[];
    expect(current[0]).toMatchObject({ status: 'running', endsAt: currentEnd, alarmPlayed: false });
  });
  expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('timer-notification-1');
  expect(scheduled).toHaveLength(1);
  expect(scheduled[0].content.data).toMatchObject({ miseTimerId: 'stale-callback', miseTimerEndAt: currentEnd });
});

it('keeps concurrent independent starts and schedules both alarms', async () => {
  const routes = { ...miseRoutes, '(tabs)/concurrent-test': ConcurrentStartHarness };
  const view = await renderRouter(routes, { initialUrl: '/(tabs)/concurrent-test' });
  await fireEvent.press(view.getByRole('button', { name: 'Start independent timers' }));

  await waitFor(async () => {
    const stored = JSON.parse((await AsyncStorage.getItem(KITCHEN_TIMER_STORAGE_KEY)) || '[]') as KitchenTimer[];
    expect(stored.map(timer => timer.label).sort()).toEqual(['Pasta', 'Sauce']);
  });
  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(2);
});

it('does not replace a completed queued write with an older retry snapshot', async () => {
  let releaseWrite!: () => void;
  let releaseRead!: () => void;
  const writeGate = new Promise<void>(resolve => { releaseWrite = resolve; });
  const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
  let timerReads = 0;
  jest.mocked(AsyncStorage.getItem).mockImplementation(async key => {
    if (key !== KITCHEN_TIMER_STORAGE_KEY) return mockStorage.__INTERNAL_MOCK_STORAGE__[key] ?? null;
    timerReads += 1;
    const snapshot = mockStorage.__INTERNAL_MOCK_STORAGE__[key] ?? null;
    if (timerReads > 1) await readGate;
    return snapshot;
  });
  let writeStarted = false;
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
    if (key === KITCHEN_TIMER_STORAGE_KEY) { writeStarted = true; await writeGate; }
    mockStorage.__INTERNAL_MOCK_STORAGE__[key] = value;
  });
  const routes = { ...miseRoutes, '(tabs)/retry-race': RetryRaceHarness };
  const view = await renderRouter(routes, { initialUrl: '/(tabs)/retry-race' });
  await view.findByText('Timers ready');
  await fireEvent.press(view.getByRole('button', { name: 'Queue timer' }));
  await waitFor(() => expect(writeStarted).toBe(true));
  await fireEvent.press(view.getByRole('button', { name: 'Retry timers' }));
  await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
  expect(timerReads).toBe(1);
  releaseWrite();
  await waitFor(() => expect(mockStorage.__INTERNAL_MOCK_STORAGE__[KITCHEN_TIMER_STORAGE_KEY]).toContain('Queued timer'));
  releaseRead();
  await view.findByText('Timers ready');
  await view.findByText('Queued timer');
  await waitFor(() => expect(scheduled.some(item => item.content.data?.miseTimerId)).toBe(true));
  expect(JSON.parse(mockStorage.__INTERNAL_MOCK_STORAGE__[KITCHEN_TIMER_STORAGE_KEY])[0].label).toBe('Queued timer');
});

it('does not cancel a newer alarm when an old reconciliation overlaps a retry', async () => {
  const endsAt = Date.now() + 300_000;
  const saved: KitchenTimer = { id: 'old', label: 'Old timer', durationSeconds: 300, status: 'running', createdAt: Date.now(), endsAt, remainingMs: null, finishedAt: null, alarmPending: false, alarmPlayed: false, updatedAt: Date.now(), updatedBy: 'test' };
  await AsyncStorage.setItem(KITCHEN_TIMER_STORAGE_KEY, JSON.stringify([saved]));
  const routes = { ...miseRoutes, '(tabs)/retry-race': RetryRaceHarness };
  const view = await renderRouter(routes, { initialUrl: '/(tabs)/retry-race' });
  await view.findByText('Old timer');
  await waitFor(() => expect(scheduled).toHaveLength(1));
  const newer = { ...saved, id: 'new', label: 'New timer' };
  mockStorage.__INTERNAL_MOCK_STORAGE__[KITCHEN_TIMER_STORAGE_KEY] = JSON.stringify([newer]);
  scheduled = [{ identifier: 'new-os-alarm', content: { data: { miseTimerId: newer.id, miseTimerEndAt: endsAt, miseTimerExact: true } }, trigger: {} }];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let enumerating = false;
  jest.mocked(Notifications.getAllScheduledNotificationsAsync).mockImplementationOnce(async () => {
    enumerating = true;
    await gate;
    return scheduled as never;
  });
  await fireEvent.press(view.getByRole('button', { name: 'Refresh alarms' }));
  await waitFor(() => expect(enumerating).toBe(true));
  await fireEvent.press(view.getByRole('button', { name: 'Retry timers' }));
  release();
  await view.findByText('New timer');
  expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalledWith('new-os-alarm');
  expect(scheduled.some(item => item.identifier === 'new-os-alarm')).toBe(true);
});

it('replaces exact alarms with best-effort schedules after exact access is revoked', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/(tabs)/timers' });
  await view.findByText('No timers yet');
  await fireEvent.changeText(view.getByLabelText('Timer name'), 'Rice');
  await fireEvent.press(view.getByRole('button', { name: 'Start timer' }));
  await view.findByText('Rice');
  expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);

  jest.mocked(Notifications.getExactAlarmPermissionsAsync).mockResolvedValue({ granted: false, status: 'denied' } as never);
  jest.mocked(Notifications.requestExactAlarmPermissionsAsync).mockResolvedValue({ granted: false, status: 'denied' } as never);
  await fireEvent.press(view.getByRole('button', { name: 'Enable timer notifications and exact alarms' }));

  await waitFor(() => expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(2));
  expect(Notifications.cancelScheduledNotificationAsync).toHaveBeenCalledWith('timer-notification-1');
  expect(jest.mocked(Notifications.scheduleNotificationAsync).mock.calls[1][0].trigger).toMatchObject({ delivery: 'bestEffort' });
});

it('honors notification denial and a disabled Android timer channel', async () => {
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({ granted: false, status: 'denied' } as never);
  jest.mocked(Notifications.requestPermissionsAsync).mockResolvedValue({ granted: false, status: 'denied' } as never);
  jest.mocked(Notifications.getNotificationChannelAsync).mockResolvedValue({ id: 'mise-cooking-timers-v2', importance: Notifications.AndroidImportance.NONE, sound: null, enableVibrate: false } as never);
  const view = await renderRouter(miseRoutes, { initialUrl: '/(tabs)/timers' });
  await view.findByText('Timer notifications are off');

  await fireEvent.press(view.getByRole('button', { name: 'Enable timer notifications and exact alarms' }));
  await waitFor(() => expect(Notifications.requestPermissionsAsync).toHaveBeenCalled());
  expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  expect(view.getByText('Timer notifications are off')).toBeTruthy();
});

it('reports a disabled timer notification channel even when app notifications are allowed', async () => {
  jest.mocked(Notifications.getNotificationChannelAsync).mockResolvedValue({ id: 'mise-cooking-timers-v2', importance: Notifications.AndroidImportance.NONE, sound: null, enableVibrate: false } as never);
  const view = await renderRouter(miseRoutes, { initialUrl: '/(tabs)/timers' });
  await view.findByText('Timer notification channel is off');
  await fireEvent.changeText(view.getByLabelText('Timer name'), 'Tea');
  await fireEvent.press(view.getByRole('button', { name: 'Start timer' }));
  await view.findByText('Tea');
  expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
});

it('does not write defaults when saved timer storage cannot be read', async () => {
  const getItem = jest.spyOn(AsyncStorage, 'getItem').mockImplementation(async key => {
    if (key === KITCHEN_TIMER_STORAGE_KEY) throw new Error('storage offline');
    return null;
  });
  const setItem = jest.spyOn(AsyncStorage, 'setItem');
  const view = await renderRouter(miseRoutes, { initialUrl: '/(tabs)/timers' });

  await view.findByText('Saved timers could not be read');
  expect(setItem).not.toHaveBeenCalledWith(KITCHEN_TIMER_STORAGE_KEY, expect.any(String));
  expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  getItem.mockRestore();
  setItem.mockRestore();
});

it('does not cancel OS alarms when reconciliation runs after timer storage read fails', async () => {
  scheduled = [{
    identifier: 'existing-os-alarm',
    content: { data: { miseTimerId: 'previously-saved', miseTimerEndAt: Date.now() + 120_000, miseTimerExact: true } },
    trigger: {},
  }];
  jest.spyOn(AsyncStorage, 'getItem').mockImplementation(async key => {
    if (key === KITCHEN_TIMER_STORAGE_KEY) throw new Error('storage offline');
    return null;
  });
  const routes = { ...miseRoutes, '(tabs)/reconcile-test': AlarmReconcileHarness };
  const view = await renderRouter(routes, { initialUrl: '/(tabs)/reconcile-test' });
  await view.findByText('Storage unreadable');

  await fireEvent.press(view.getByRole('button', { name: 'Reconcile timer alarms' }));
  await waitFor(() => expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledTimes(2));
  expect(Notifications.getAllScheduledNotificationsAsync).not.toHaveBeenCalled();
  expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
  expect(scheduled).toHaveLength(1);
  expect(scheduled[0].identifier).toBe('existing-os-alarm');
});

it('preserves the saved running timer and OS alarm when a control write fails', async () => {
  const view = await renderRouter(miseRoutes, { initialUrl: '/(tabs)/timers' });
  await view.findByText('No timers yet');
  await fireEvent.changeText(view.getByLabelText('Timer name'), 'Soup');
  await fireEvent.press(view.getByRole('button', { name: 'Start timer' }));
  await view.findByText('Soup');
  const before = await AsyncStorage.getItem(KITCHEN_TIMER_STORAGE_KEY);
  await waitFor(() => expect(scheduled).toHaveLength(1));

  const setItem = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('storage offline'));
  await fireEvent.press(view.getByRole('button', { name: 'Pause' }));
  await view.findByText(/previous timer state was restored/);
  expect(await AsyncStorage.getItem(KITCHEN_TIMER_STORAGE_KEY)).toBe(before);
  expect(scheduled).toHaveLength(1);
  expect(Notifications.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
  expect(view.getByRole('button', { name: 'Pause' })).toBeTruthy();
  setItem.mockRestore();
});
