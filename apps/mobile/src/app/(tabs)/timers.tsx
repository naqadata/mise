import { formatTimerRemaining, timerRemainingMs, type KitchenTimer, type TimerDraft } from '@mise/core/kitchen-timers';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { AppState, Page } from '../../components/AppState';
import { useKitchenTimers } from '../../timers/KitchenTimersProvider';
import { useSettings } from '../../settings/SettingsProvider';

export default function TimersScreen() {
  const { colors } = useSettings();
  const { timers, now, ready, storageReadable, storageAvailable, storageError, alarmError, capabilities, retryLoad, enableAlarmAccess, startTimer, updateTimer, removeTimer } = useKitchenTimers();
  const [label, setLabel] = useState('');
  const [seconds, setSeconds] = useState('60');
  const [formError, setFormError] = useState('');
  const [permissionBusy, setPermissionBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const createTimer = async () => {
    const draft: TimerDraft = { label, seconds: Number(seconds) };
    const error = await startTimer(draft);
    if (error) { setFormError(error); return; }
    setLabel(''); setSeconds('60'); setFormError('');
  };

  const manageAlarmAccess = async () => {
    setPermissionBusy(true);
    try { await enableAlarmAccess(); }
    finally { setPermissionBusy(false); }
  };

  const act = async (action: () => Promise<void>) => {
    setActionBusy(true);
    try { await action(); }
    finally { setActionBusy(false); }
  };

  const button = (text: string, onPress: () => void, accessibilityLabel = text) => (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} disabled={actionBusy} style={[styles.button, { borderColor: colors.divider, opacity: actionBusy ? 0.65 : 1 }]}>
      <Text style={{ color: colors.action, fontWeight: '700' }}>{text}</Text>
    </Pressable>
  );

  return <Page title="Timers" description="Named timers keep running across recipes and use Android scheduled notifications when allowed.">
    {!ready ? <AppState kind="loading" title="Loading timers" description="Restoring saved timer deadlines." /> : null}
    {ready && !storageReadable ? <AppState kind="error" title="Saved timers could not be read" description={storageError || 'No timer changes will be saved until storage can be read.'} actionLabel="Retry loading timers" onAction={retryLoad} /> : null}
    {storageError && storageReadable ? <AppState kind="error" title="Timer storage issue" description={storageError} /> : null}
    {ready && storageReadable ? <>
      {!capabilities.notificationsGranted && <AppState kind="disconnected" title="Timer notifications are off" description="Timers still count down and stay visible, but Android cannot alert when they finish." />}
      {capabilities.notificationsGranted && !capabilities.channelEnabled && <AppState kind="disconnected" title="Timer notification channel is off" description="Enable the Cooking timers notification channel in Android Settings to receive alarms." />}
      {capabilities.channelEnabled && !capabilities.channelSoundEnabled ? <Text style={{ color: colors.muted }}>Timer sound is disabled in Android notification channel settings.</Text> : null}
      {capabilities.channelEnabled && !capabilities.channelVibrationEnabled ? <Text style={{ color: colors.muted }}>Timer vibration is disabled in Android notification channel settings.</Text> : null}
      {capabilities.notificationsGranted && !capabilities.exactAlarmsGranted && <AppState kind="disconnected" title="Exact alarms are off" description="Android may deliver timer notifications late. Allow exact alarms for more punctual delivery." />}
      {alarmError ? <Text accessibilityRole="alert" style={{ color: colors.error }}>{alarmError}</Text> : null}
      <Pressable accessibilityRole="button" onPress={() => void manageAlarmAccess()} disabled={permissionBusy} style={[styles.primary, { backgroundColor: colors.action, opacity: permissionBusy ? 0.65 : 1 }]}>
        <Text style={{ color: colors.onAction, fontWeight: '700' }}>{permissionBusy ? 'Checking Android settings…' : 'Enable timer notifications and exact alarms'}</Text>
      </Pressable>
      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>New timer</Text>
        <Text style={{ color: colors.ink }}>Timer name</Text>
        <TextInput accessibilityLabel="Timer name" placeholder="Timer name" placeholderTextColor={colors.muted} value={label} maxLength={120} onChangeText={setLabel} style={[styles.input, { color: colors.ink, borderColor: colors.divider }]} />
        <Text style={{ color: colors.ink }}>Duration in seconds</Text>
        <TextInput accessibilityLabel="Duration in seconds" placeholder="Seconds" placeholderTextColor={colors.muted} keyboardType="number-pad" value={seconds} onChangeText={setSeconds} style={[styles.input, { color: colors.ink, borderColor: colors.divider }]} />
        {formError ? <Text accessibilityRole="alert" style={{ color: colors.error }}>{formError}</Text> : null}
        <Pressable accessibilityRole="button" onPress={() => void createTimer()} style={[styles.primary, { backgroundColor: colors.action }]}><Text style={{ color: colors.onAction, fontWeight: '700' }}>Start timer</Text></Pressable>
      </View>
      {!storageAvailable ? <Text style={{ color: colors.error }}>Timer storage is currently unavailable; saved deadlines may not survive closing Mise.</Text> : null}
      <Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>Your timers</Text>
      {!timers.length ? <AppState kind="empty" title="No timers yet" description="Start one here or from a timer suggestion in cook mode." /> : timers.map(timer => <TimerCard key={timer.id} timer={timer} now={now} colors={colors} updateTimer={updateTimer} removeTimer={removeTimer} act={act} button={button} />)}
      <Text style={{ color: colors.muted }}>Android controls alarm delivery. Do Not Disturb, notification-channel settings, permission changes, force-stop, reboot handling and HyperOS battery policy can change delivery. A running deadline is saved locally; no alarm guarantee is made when Android disallows delivery.</Text>
    </> : null}
  </Page>;
}

function TimerCard({ timer, now, colors, updateTimer, removeTimer, act, button }: {
  timer: KitchenTimer; now: number; colors: ReturnType<typeof useSettings>['colors'];
  updateTimer: (id: string, update: (timer: KitchenTimer) => KitchenTimer) => Promise<void>;
  removeTimer: (id: string) => Promise<void>; act: (action: () => Promise<void>) => Promise<void>;
  button: (text: string, onPress: () => void, accessibilityLabel?: string) => React.ReactNode;
}) {
  const remaining = timerRemainingMs(timer, now);
  const adjust = (value: KitchenTimer) => value.status === 'paused'
    ? { ...value, remainingMs: Math.min(604800000, (value.remainingMs || 0) + 60000), durationSeconds: Math.min(604800, value.durationSeconds + 60) }
    : { ...value, endsAt: (value.endsAt || now) + 60000, durationSeconds: Math.min(604800, value.durationSeconds + 60) };
  return <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
    <Text style={[styles.timerName, { color: colors.ink }]}>{timer.label}</Text>
    <Text accessibilityLabel={`${timer.label} remaining`} style={[styles.remaining, { color: colors.action }]}>{timer.status === 'finished' ? 'Finished' : timer.status === 'paused' ? `Paused · ${formatTimerRemaining(remaining)}` : formatTimerRemaining(remaining)}</Text>
    {timer.association ? <Text style={{ color: colors.muted }}>{timer.association.recipeTitle}{timer.association.stepLabel ? ` · ${timer.association.stepLabel}` : ''}</Text> : null}
    <View style={styles.actions}>
      {timer.status === 'running' ? button('Pause', () => void act(() => updateTimer(timer.id, value => ({ ...value, status: 'paused', endsAt: null, remainingMs: timerRemainingMs(value, Date.now()), alarmPending: false })))) : null}
      {timer.status === 'paused' ? button('Resume', () => void act(() => updateTimer(timer.id, value => ({ ...value, status: 'running', endsAt: Date.now() + timerRemainingMs(value, Date.now()), remainingMs: null })))) : null}
      {timer.status !== 'finished' ? button('+1 min', () => void act(() => updateTimer(timer.id, adjust))) : null}
      {button(timer.status === 'finished' ? 'Dismiss' : 'Cancel', () => void act(() => removeTimer(timer.id)))}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 10 },
  heading: { fontSize: 20, fontWeight: '700' }, timerName: { fontSize: 18, fontWeight: '700' },
  remaining: { fontSize: 26, fontVariant: ['tabular-nums'], fontWeight: '700' },
  input: { minHeight: 46, borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, fontSize: 16 },
  primary: { alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 16, borderRadius: 9, justifyContent: 'center' },
  button: { minHeight: 42, paddingHorizontal: 12, borderRadius: 9, borderWidth: 1, justifyContent: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
