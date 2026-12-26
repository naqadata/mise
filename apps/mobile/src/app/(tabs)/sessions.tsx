import { AppState, Page } from '../../components/AppState';

export default function SessionsScreen() {
  return (
    <Page title="Cooking sessions" description="Pick up your cooking from this device.">
      <AppState kind="empty" title="No sessions yet" description="Device-local session creation and restore are planned for MISE-67. No session data is being saved yet." />
    </Page>
  );
}
