import { useFocusEffect, router } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AppState, Page } from '../../components/AppState';
import { listCookSessions, type CookSession } from '../../cooking/cookSession';
import { useSettings } from '../../settings/SettingsProvider';

export default function SessionsScreen() {
  const { colors } = useSettings();
  const [sessions, setSessions] = useState<CookSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useFocusEffect(useCallback(() => {
    let active = true;
    setLoading(true); setError('');
    void listCookSessions().then((result) => { if (active) setSessions(result); }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Saved sessions could not be read.'); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [retry]));
  return <Page title="Cooking sessions" description="Pick up your cooking from this device.">
    {loading && <AppState kind="loading" title="Loading sessions" description="Reading saved cooking progress from this device." />}
    {error && <AppState kind="error" title="Sessions unavailable" description={error} actionLabel="Try again" onAction={() => setRetry((value) => value + 1)} />}
    {!loading && !error && sessions.length === 0 && <AppState kind="empty" title="No cooking sessions yet" description="Open a recipe and choose Start or resume cooking. Sessions stay on this device." />}
    {!error && sessions.map((session) => <Pressable key={session.recipeId} testID={`resume-session-${session.recipeId}`} accessibilityRole="button" accessibilityLabel={`Resume cooking ${session.recipeTitle}`} onPress={() => router.push({ pathname: '/session/[id]', params: { id: session.recipeId } })} style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
      <Text style={[styles.title, { color: colors.ink }]}>{session.recipeTitle || 'Saved recipe'}</Text>
      <Text style={{ color: colors.muted }}>Step progress saved · {session.checkedIngredientIds.length} ingredients checked</Text>
      <View style={[styles.resume, { backgroundColor: colors.action }]}><Text style={{ color: colors.onAction, fontWeight: '700' }}>Resume cooking</Text></View>
    </Pressable>)}
  </Page>;
}

const styles = StyleSheet.create({ card: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 9 }, title: { fontSize: 18, fontWeight: '700' }, resume: { alignSelf: 'flex-start', minHeight: 40, justifyContent: 'center', borderRadius: 8, paddingHorizontal: 12 } });
