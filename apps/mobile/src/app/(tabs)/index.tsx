import Constants from 'expo-constants';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Page } from '../../components/AppState';

const API_ORIGIN = Constants.expoConfig?.extra?.miseApiOrigin as string | undefined;
const REQUEST_TIMEOUT_MS = 8000;
type ConnectionState = { kind: 'loading' } | { kind: 'connected'; description: string } | { kind: 'disconnected'; description: string };

export default function LibraryScreen() {
  const [connection, setConnection] = useState<ConnectionState>({ kind: 'loading' });
  const checkConnection = useCallback(async () => {
    setConnection({ kind: 'loading' });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      if (!API_ORIGIN) throw new Error('Cookbook origin is not configured. Rebuild the development app.');
      const response = await fetch(`${API_ORIGIN}/api/health`, { signal: controller.signal });
      if (!response.ok) throw new Error(`The cookbook service returned HTTP ${response.status}.`);
      const body = await response.json();
      setConnection({ kind: 'connected', description: `Connected to ${body.service ?? 'the cookbook API'}.` });
    } catch (error) {
      const description = error instanceof Error && error.name === 'AbortError'
        ? 'The cookbook service did not respond within 8 seconds.'
        : error instanceof Error && error.message.startsWith('The cookbook service returned HTTP ')
          ? error.message
          : 'Could not reach the cookbook service. Check the trusted LAN connection and try again.';
      setConnection({ kind: 'disconnected', description });
    } finally {
      clearTimeout(timeout);
    }
  }, []);

  useEffect(() => { void checkConnection(); }, [checkConnection]);

  return (
    <Page title="Cookbook" description="Your recipes, ready for the kitchen.">
      {connection.kind === 'loading' && <AppState kind="loading" title="Checking the cookbook service" description="Looking for the trusted home network." />}
      {connection.kind === 'connected' && <AppState kind="ready" title="Cookbook service available" description={connection.description} />}
      {connection.kind === 'disconnected' && <AppState kind="disconnected" title="Cookbook service unavailable" description={connection.description} actionLabel="Try again" onAction={() => void checkConnection()} />}
      <AppState kind="empty" title="The recipe library is next" description="Browse, search and recipe details will arrive in MISE-66. No sample recipes are shown here." />
    </Page>
  );
}
