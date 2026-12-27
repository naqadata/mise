import { expect, test } from '@playwright/test';
import { createKitchenTimer, finishExpiredTimers, formatTimerRemaining, mergeKitchenTimers, parseStoredTimers, timerRemainingMs } from '@mise/core/kitchen-timers';

test('absolute deadlines keep elapsed time stable and format remaining duration', () => {
  const started = createKitchenTimer({ label: 'Simmer', seconds: 90 }, 1_000, 'timer-1');
  expect(timerRemainingMs(started, 31_000)).toBe(60_000);
  expect(formatTimerRemaining(timerRemainingMs(started, 31_000))).toBe('1:00');
  const finished = finishExpiredTimers([started], 91_000, true)[0];
  expect(finished.status).toBe('finished');
  expect(finished.finishedAt).toBe(91_000);
  expect(finished.alarmPending).toBe(true);
});

test('paused time, storage recovery and corruption are handled deterministically', () => {
  const running = createKitchenTimer({ label: 'Rest', seconds: 75 }, 10_000, 'timer-2');
  const paused = { ...running, status: 'paused' as const, endsAt: null, remainingMs: timerRemainingMs(running, 25_000) };
  expect(timerRemainingMs(paused, 500_000)).toBe(60_000);
  const resumed = { ...paused, status: 'running' as const, endsAt: 700_000, remainingMs: null };
  expect(timerRemainingMs(resumed, 640_000)).toBe(60_000);
  expect(parseStoredTimers(JSON.stringify([running]), 20_000)?.[0].endsAt).toBe(running.endsAt);
  const recoveredExpired = parseStoredTimers(JSON.stringify([running]), 100_000)?.[0];
  expect(recoveredExpired?.status).toBe('finished');
  expect(recoveredExpired?.alarmPending).toBe(false);
  expect(parseStoredTimers('{broken', 1_000)).toBeNull();
  expect(parseStoredTimers(null, 1_000)).toEqual([]);
});

test('invalid duration and timer names are rejected', () => {
  expect(() => createKitchenTimer({ label: ' ', seconds: 2 }, 0, 'bad')).toThrow('Enter a timer name.');
  expect(() => createKitchenTimer({ label: 'Too long', seconds: 0 }, 0, 'bad')).toThrow('Enter a duration');
});

test('timer reconciliation keeps additions from both tabs and selects the newest update per timer', () => {
  const first = createKitchenTimer({ label: 'First tab', seconds: 60 }, 1_000, 'first', 'tab-a');
  const second = createKitchenTimer({ label: 'Second tab', seconds: 120 }, 1_001, 'second', 'tab-b');
  const paused = { ...first, status: 'paused' as const, endsAt: null, remainingMs: 45_000, updatedAt: 1_002, updatedBy: 'tab-b' };
  expect(mergeKitchenTimers([first], [second]).map(timer => timer.id)).toEqual(['second', 'first']);
  const merged = mergeKitchenTimers([first, second], [paused]);
  expect(merged.find(timer => timer.id === 'first')).toMatchObject({ status: 'paused', remainingMs: 45_000, updatedBy: 'tab-b' });
  expect(merged.map(timer => timer.id)).toEqual(['second', 'first']);
});
