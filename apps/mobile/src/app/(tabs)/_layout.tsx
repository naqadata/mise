import { NativeTabs } from 'expo-router/native-tabs';
import { useSettings } from '../../settings/SettingsProvider';

export default function TabLayout() {
  const { colors } = useSettings();
  return (
    <NativeTabs
      backBehavior="initialRoute"
      backgroundColor={colors.surface}
      tintColor={colors.action}
      indicatorColor={colors.action}
      iconColor={{ default: colors.muted, selected: colors.onAction }}
      labelStyle={{ default: { color: colors.muted }, selected: { color: colors.action } }}
    >
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Icon md="menu_book" />
        <NativeTabs.Trigger.Label>Library</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="sessions">
        <NativeTabs.Trigger.Icon md="restaurant" />
        <NativeTabs.Trigger.Label>Sessions</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="timers">
        <NativeTabs.Trigger.Icon md="timer" />
        <NativeTabs.Trigger.Label>Timers</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Icon md="settings" />
        <NativeTabs.Trigger.Label>Settings</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
