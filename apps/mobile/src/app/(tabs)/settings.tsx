import type { DisplayMode } from '@mise/core/quantity';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { AppState, ChoiceGroup, Page } from '../../components/AppState';
import { useCookbookCache } from '../../cookbook/CookbookCacheProvider';
import { useSettings } from '../../settings/SettingsProvider';
import type { ThemeMode } from '../../theme/tokens';

const themeChoices: ReadonlyArray<{ value: ThemeMode; label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];
const displayChoices: ReadonlyArray<{ value: DisplayMode; label: string }> = [
  { value: 'original', label: 'Original' },
  { value: 'metric', label: 'Metric' },
  { value: 'us', label: 'US customary' },
  { value: 'preferred', label: 'Preferred' },
];

export default function SettingsScreen() {
  const { ready, themeMode, displayMode, unitPreferences, loadError, saveError, retryLoad, retrySave, setThemeMode, setDisplayMode, setUnitPreference, colors } = useSettings();
  const cookbookCache = useCookbookCache();
  return (
    <Page title="Settings" description="Choose how Mise looks and how recipe quantities read.">
      {!ready && <AppState kind="loading" title="Loading settings" description="Reading this device’s saved preferences." />}
      {ready && <>
      {loadError && <AppState kind="error" title="Saved settings could not be read" description="Your current choices are still available. Retrying will preserve any choices you have changed." actionLabel="Retry loading" onAction={retryLoad} />}
      {saveError && <AppState kind="error" title="Settings could not be saved" description="Your current choices are still active. Retry saving to keep them after restart." actionLabel="Retry saving" onAction={retrySave} />}
      <ChoiceGroup label="Appearance" value={themeMode} choices={themeChoices} onChange={setThemeMode} />
      <ChoiceGroup label="Measurements" value={displayMode} choices={displayChoices} onChange={setDisplayMode} />
      {displayMode === 'preferred' && (
        <>
          <ChoiceGroup label="Preferred mass units" value={unitPreferences.mass} choices={[{ value: 'metric', label: 'Metric (g, kg)' }, { value: 'us', label: 'US customary (oz, lb)' }]} onChange={(value) => setUnitPreference('mass', value)} />
          <ChoiceGroup label="Preferred volume units" value={unitPreferences.volume} choices={[{ value: 'us', label: 'US customary (cups, spoons)' }, { value: 'metric', label: 'Metric (ml, l)' }]} onChange={(value) => setUnitPreference('volume', value)} />
        </>
      )}
      <View style={[styles.cacheCard, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
        <Text accessibilityRole="header" style={[styles.cacheTitle, { color: colors.ink }]}>Offline cookbook</Text>
        <Text style={{ color: colors.muted }}>
          {cookbookCache.snapshot
            ? `${cookbookCache.snapshot.records.length} recipes · refreshed ${new Date(cookbookCache.snapshot.refreshedAt).toLocaleString()} · ${(cookbookCache.snapshot.mediaBytes / (1024 * 1024)).toFixed(1)} MB of photos`
            : 'No cookbook copy is saved on this device.'}
        </Text>
        {cookbookCache.refreshError ? <Text accessibilityRole="alert" style={{ color: colors.error }}>{cookbookCache.refreshError}</Text> : null}
        {cookbookCache.cacheError ? <Text accessibilityRole="alert" style={{ color: colors.error }}>{cookbookCache.cacheError}</Text> : null}
        <View style={styles.cacheActions}>
          <Pressable accessibilityRole="button" disabled={cookbookCache.refreshing} onPress={() => { void cookbookCache.refresh(); }} style={[styles.cacheButton, { backgroundColor: colors.action, opacity: cookbookCache.refreshing ? 0.6 : 1 }]}>
            <Text style={{ color: colors.onAction, fontWeight: '700' }}>{cookbookCache.refreshing ? 'Refreshing…' : 'Refresh now'}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={!cookbookCache.snapshot || cookbookCache.refreshing} onPress={() => Alert.alert('Clear offline cookbook?', 'This removes downloaded recipes and photos. Device-local favorites, cooking sessions and timers stay saved.', [
            { text: 'Keep copy', style: 'cancel' },
            { text: 'Clear copy', style: 'destructive', onPress: () => { void cookbookCache.clear(); } },
          ])} style={[styles.cacheButton, { borderColor: colors.divider, opacity: !cookbookCache.snapshot || cookbookCache.refreshing ? 0.5 : 1 }]}>
            <Text style={{ color: colors.action, fontWeight: '700' }}>Clear copy</Text>
          </Pressable>
        </View>
      </View>
      </>}
    </Page>
  );
}

const styles = StyleSheet.create({
  cacheCard: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 10 },
  cacheTitle: { fontSize: 16, fontWeight: '700' },
  cacheActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  cacheButton: { minHeight: 44, borderWidth: 1, borderRadius: 9, justifyContent: 'center', paddingHorizontal: 14 },
});
