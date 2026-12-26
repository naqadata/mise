import type { DisplayMode } from '@mise/core/quantity';
import { AppState, ChoiceGroup, Page } from '../../components/AppState';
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
  const { ready, themeMode, displayMode, unitPreferences, loadError, saveError, retryLoad, retrySave, setThemeMode, setDisplayMode, setUnitPreference } = useSettings();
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
      </>}
    </Page>
  );
}
