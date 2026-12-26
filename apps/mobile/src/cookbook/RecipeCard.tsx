import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSettings } from '../settings/SettingsProvider';
import type { RecipeRecord } from './cookbookApi';

export function RecipeCard({
  record,
  view,
  favorite,
  favoriteWritable = true,
  onOpen,
  onToggleFavorite,
}: {
  record: RecipeRecord;
  view: 'grid' | 'list';
  favorite: boolean;
  favoriteWritable?: boolean;
  onOpen: () => void;
  onToggleFavorite: () => void;
}) {
  const { colors } = useSettings();
  const recipe = record.payload.recipe;
  const totalTime = recipe.times?.total;
  const timeLabel = totalTime && !Array.isArray(totalTime) ? totalTime.display : undefined;
  return (
    <View style={[styles.card, view === 'grid' && styles.gridCard, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Open ${recipe.title}`} onPress={onOpen} style={styles.open}>
        <Text style={[styles.category, { color: colors.accentText }]}>{[recipe.category, recipe.cuisine].filter(Boolean).join(' · ') || 'RECIPE'}</Text>
        <Text style={[styles.title, { color: colors.ink }]}>{recipe.title}</Text>
        {recipe.description ? <Text numberOfLines={view === 'grid' ? 3 : 2} style={[styles.description, { color: colors.muted }]}>{recipe.description}</Text> : null}
        <View style={styles.meta}>
          {timeLabel ? <Text style={[styles.metaText, { color: colors.muted }]}>Total {timeLabel}</Text> : null}
          {recipe.yield?.display ? <Text style={[styles.metaText, { color: colors.muted }]}>{recipe.yield.display}</Text> : null}
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={favorite ? `Remove ${recipe.title} from favorites` : `Add ${recipe.title} to favorites`}
        accessibilityState={{ selected: favorite, disabled: !favoriteWritable }}
        onPress={onToggleFavorite}
        disabled={!favoriteWritable}
        style={({ pressed }) => [styles.favorite, { borderColor: colors.divider, opacity: pressed ? 0.75 : 1 }]}
      >
        <Text style={[styles.favoriteText, { color: favorite ? colors.accentText : colors.muted }]}>{favorite ? '★ Favorite' : '☆ Favorite'}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexGrow: 1, flexBasis: '100%', borderWidth: 1, borderRadius: 14, padding: 16, gap: 10 },
  gridCard: { flexBasis: '47%', minWidth: '47%' },
  open: { gap: 8, flexGrow: 1 },
  category: { fontSize: 12, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase' },
  title: { fontSize: 18, fontWeight: '700' },
  description: { fontSize: 14, lineHeight: 20 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 2 },
  metaText: { fontSize: 13 },
  favorite: { minHeight: 42, justifyContent: 'center', alignSelf: 'flex-start', borderWidth: 1, borderRadius: 9, paddingHorizontal: 12 },
  favoriteText: { fontSize: 14, fontWeight: '700' },
});
