import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';
import { AppState, Page } from '../../components/AppState';
import { useSettings } from '../../settings/SettingsProvider';

export default function SessionDestination() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useSettings();
  return (
    <Page title="Cooking session" description="A destination for device-local cooking progress.">
      <Pressable accessibilityRole="button" onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/sessions'))} style={styles.back}>
        <Text style={{ color: colors.action, fontSize: 16, fontWeight: '700' }}>Back to Mise</Text>
      </Pressable>
      <AppState kind="empty" title="Cooking sessions are next" description={`Session ${id} will be handled by MISE-67. No session content is loaded in this foundation screen.`} />
    </Page>
  );
}

const styles = StyleSheet.create({ back: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' } });
