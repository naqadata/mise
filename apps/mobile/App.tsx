import { useState } from 'react';
import { ActivityIndicator, Button, SafeAreaView, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';

const API_ORIGIN = Constants.expoConfig?.extra?.miseApiOrigin as string | undefined;
const REQUEST_TIMEOUT_MS = 8000;
if (!API_ORIGIN) throw new Error('Cookbook API origin is missing. Rebuild with EXPO_PUBLIC_MISE_API_ORIGIN configured.');

export default function App() {
  const [result, setResult] = useState('Ready to check the cookbook service.');
  const [busy, setBusy] = useState(false);

  async function checkService() {
    setBusy(true);
    setResult('Connecting to the cookbook service…');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`${API_ORIGIN}/api/health`, { signal: controller.signal });
      if (!response.ok) throw new Error(`The cookbook service returned HTTP ${response.status}.`);
      const body = await response.json();
      setResult(`Connected: ${body.service ?? 'cookbook API'} is ${body.status ?? 'available'}.`);
    } catch (error) {
      const message = error instanceof Error && error.name === 'AbortError'
        ? 'The cookbook service did not respond within 8 seconds.'
        : error instanceof Error && error.message.startsWith('The cookbook service returned HTTP ')
          ? error.message
          : 'Could not reach the cookbook service. Check your trusted-LAN or VPN connection and try again.';
      setResult(message);
    } finally {
      clearTimeout(timeout);
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.content}>
        <Text style={styles.title}>Mise</Text>
        <Text style={styles.subtitle}>Your cookbook, ready for the kitchen.</Text>
        <Button title={busy ? 'Checking…' : 'Check connection'} disabled={busy} onPress={checkService} />
        {busy && <ActivityIndicator style={styles.spinner} />}
        <Text accessibilityLiveRegion="polite" style={styles.result}>{result}</Text>
        <Text style={styles.note}>Available on the trusted home network. Recipe service access is read-only.</Text>
      </View>
      <StatusBar style="auto" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f7f5ef',
  },
  content: { flex: 1, justifyContent: 'center', padding: 24, gap: 16 },
  title: { color: '#29332c', fontSize: 34, fontWeight: '700' },
  subtitle: { color: '#62685e', fontSize: 16, marginBottom: 28 },
  spinner: { marginTop: 8 },
  result: { color: '#29332c', fontSize: 16, lineHeight: 24, marginTop: 8 },
  note: { color: '#62685e', fontSize: 13, lineHeight: 20, marginTop: 16 },
});
