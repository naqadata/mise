import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSettings } from '../settings/SettingsProvider';

export type AppStateKind = 'loading' | 'empty' | 'error' | 'disconnected' | 'ready';

export function AppState({
  kind,
  title,
  description,
  actionLabel,
  onAction,
}: {
  kind: AppStateKind;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const { colors } = useSettings();
  const isAlert = kind === 'error' || kind === 'disconnected';
  return (
    <View
      accessibilityRole={isAlert ? 'alert' : 'summary'}
      accessibilityLiveRegion={kind === 'loading' ? 'polite' : undefined}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.divider }]}
      testID={`app-state-${kind}`}
    >
      {kind === 'loading' && <ActivityIndicator accessibilityLabel={title} color={colors.action} style={styles.spinner} />}
      <Text style={[styles.title, { color: isAlert ? colors.error : colors.ink }]}>{title}</Text>
      <Text style={[styles.description, { color: colors.muted }]}>{description}</Text>
      {actionLabel && onAction && (
        <Pressable
          accessibilityRole="button"
          onPress={onAction}
          style={({ pressed }) => [styles.action, { backgroundColor: colors.action, opacity: pressed ? 0.82 : 1 }]}
        >
          <Text style={[styles.actionText, { color: colors.onAction }]}>{actionLabel}</Text>
        </Pressable>
      )}
    </View>
  );
}

export function Page({ title, description, children, header, scrollViewRef, onScroll, onScrollEndDrag, onMomentumScrollEnd, stickyHeader }: {
  title: string;
  description: string;
  children: React.ReactNode;
  header?: React.ReactNode;
  scrollViewRef?: React.RefObject<ScrollViewInstance | null>;
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onScrollEndDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onMomentumScrollEnd?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  stickyHeader?: React.ReactNode;
}) {
  const { colors } = useSettings();
  return (
    <SafeAreaView edges={['top']} style={[styles.page, { backgroundColor: colors.page }]}>
      {header && <View style={styles.pageHeader}>{header}</View>}
      <ScrollView ref={scrollViewRef} onScroll={onScroll} onScrollEndDrag={onScrollEndDrag} onMomentumScrollEnd={onMomentumScrollEnd} scrollEventThrottle={onScroll ? 16 : undefined} stickyHeaderIndices={stickyHeader ? [2] : undefined} testID={scrollViewRef ? 'page-scroll-view' : undefined} contentContainerStyle={styles.content}>
        <Text accessibilityRole="header" style={[styles.pageTitle, { color: colors.ink }]}>{title}</Text>
        <Text style={[styles.pageDescription, { color: colors.muted }]}>{description}</Text>
        {stickyHeader && <View style={{ backgroundColor: colors.page }}>{stickyHeader}</View>}
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

export function ChoiceGroup<T extends string>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: T;
  choices: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  const { colors } = useSettings();
  return (
    <View style={styles.group}>
      <Text accessibilityRole="header" style={[styles.groupLabel, { color: colors.ink }]}>{label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.choices}>
        {choices.map((choice) => {
          const selected = choice.value === value;
          return (
            <Pressable
              key={choice.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              onPress={() => onChange(choice.value)}
              style={({ pressed }) => [
                styles.choice,
                { backgroundColor: selected ? colors.action : colors.surface, borderColor: selected ? colors.action : colors.divider, opacity: pressed ? 0.82 : 1 },
              ]}
            >
              <Text style={{ color: selected ? colors.onAction : colors.ink, fontSize: 15, fontWeight: selected ? '700' : '500' }}>{choice.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  pageHeader: { paddingHorizontal: 24, paddingTop: 6 },
  content: { paddingHorizontal: 24, paddingTop: 28, paddingBottom: 36, gap: 18 },
  pageTitle: { fontFamily: 'serif', fontSize: 30, fontWeight: '700' },
  pageDescription: { fontSize: 16, marginTop: -10 },
  card: { borderRadius: 14, borderWidth: 1, padding: 18, gap: 8 },
  spinner: { alignSelf: 'flex-start', marginBottom: 4 },
  title: { fontSize: 17, fontWeight: '700' },
  description: { fontSize: 15 },
  action: { alignSelf: 'flex-start', borderRadius: 9, minHeight: 44, justifyContent: 'center', marginTop: 6, paddingHorizontal: 16 },
  actionText: { fontSize: 15, fontWeight: '700' },
  group: { gap: 10 },
  groupLabel: { fontSize: 16, fontWeight: '700' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { borderRadius: 10, borderWidth: 1, minHeight: 44, justifyContent: 'center', paddingHorizontal: 14 },
});
