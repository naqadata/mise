import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';
import { AppState, Page } from '../../components/AppState';
import { useSettings } from '../../settings/SettingsProvider';

export default function RecipeDestination() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useSettings();
  return (
    <Page title="Recipe" description="A destination for the native cookbook.">
      <Pressable accessibilityRole="button" onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))} style={styles.back}>
        <Text style={{ color: colors.action, fontSize: 16, fontWeight: '700' }}>Back to Mise</Text>
      </Pressable>
      <AppState kind="empty" title="Recipe details are next" description={`Recipe ${id} will be shown by MISE-66. No recipe content is loaded in this foundation screen.`} />
    </Page>
  );
}

const styles = StyleSheet.create({ back: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' } });
