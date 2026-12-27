jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => ({ id: 'mise-cooking-timers-v2' })),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  getExactAlarmPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  requestExactAlarmPermissionsAsync: jest.fn(async () => ({ granted: true, status: 'granted' })),
  getNotificationChannelAsync: jest.fn(async () => ({ id: 'mise-cooking-timers-v2', importance: 7, sound: 'default', enableVibrate: true })),
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
  scheduleNotificationAsync: jest.fn(async () => `scheduled-${Date.now()}-${Math.random()}`),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  AndroidImportance: { NONE: 2, MAX: 7 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
}));

jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn(async () => undefined),
  deactivateKeepAwake: jest.fn(async () => undefined),
  isAvailableAsync: jest.fn(async () => true),
}));

jest.mock('@expo/ui', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    BottomSheet: ({ isPresented, children }) => isPresented ? React.createElement(View, { testID: 'filters-sheet' }, children) : null,
    RNHostView: ({ children }) => React.createElement(View, null, children),
  };
});
