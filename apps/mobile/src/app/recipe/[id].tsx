import AsyncStorage from '@react-native-async-storage/async-storage';
import { formatInlineQuantity, formatIngredient, formatTargetInput, hasScalableYield, identityScale, multiplyTargetInput, servingScale, type Ingredient } from '@mise/core/quantity';
import { projectRecipeMethod, recipeMethods, type RecipeWithMethods } from '@mise/core/recipe-projection';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { BackHandler, Image, Modal, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppState, Page } from '../../components/AppState';
import { measureAnchor } from '../../components/measureAnchor';
import { useCookbookCache } from '../../cookbook/CookbookCacheProvider';
import { useFavorites } from '../../cookbook/FavoritesProvider';
import { deleteRecipe, getRecipe, type Recipe, type RecipeInstructionGroup, type RecipeRecord, type RecipeStep } from '../../cookbook/cookbookApi';
import { getRecipeWithOfflineFallback } from '../../cookbook/offlineCookbookRepository';
import { createRecipeShareFileName, createRecipeShareJson } from '../../cookbook/recipeSharing';
import { methodKey as cookMethodKey, sessionKey } from '../../cooking/cookSession';
import { useSettings } from '../../settings/SettingsProvider';

type MethodState = { version: 1; methodProgress: Record<string, unknown>; selectedMethodId?: string };

function parseMethodState(raw: string | null): MethodState {
  try {
    const value: unknown = JSON.parse(raw || 'null');
    if (value && typeof value === 'object' && 'version' in value && value.version === 1) {
      const methodProgress = 'methodProgress' in value && value.methodProgress && typeof value.methodProgress === 'object' && !Array.isArray(value.methodProgress)
        ? value.methodProgress as Record<string, unknown>
        : {};
      const selectedMethodId = 'selectedMethodId' in value && typeof value.selectedMethodId === 'string' ? value.selectedMethodId : undefined;
      return { version: 1, methodProgress, selectedMethodId };
    }
  } catch { /* Ignore malformed local state and use the recipe default. */ }
  return { version: 1, methodProgress: {} };
}

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)');
}

function SectionTitle({ children }: { children: string }) {
  const { colors } = useSettings();
  return <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.ink }]}>{children}</Text>;
}

function Bullet({ children }: { children: string }) {
  const { colors } = useSettings();
  return <View style={styles.bulletRow}><Text style={[styles.bullet, { color: colors.sage }]}>•</Text><Text style={[styles.body, { color: colors.ink }]}>{children}</Text></View>;
}

function RecipeSteps({ group, ingredients, scale, displayMode, unitPreferences, index }: {
  group: RecipeInstructionGroup;
  ingredients: Map<string, Ingredient>;
  scale: ReturnType<typeof identityScale> | null;
  displayMode: ReturnType<typeof useSettings>['displayMode'];
  unitPreferences: ReturnType<typeof useSettings>['unitPreferences'];
  index: number;
}) {
  const { colors } = useSettings();
  return (
    <View style={styles.group}>
      <Text accessibilityRole="header" style={[styles.groupTitle, { color: colors.ink }]}>{group.name || `Method${index > 0 ? ` ${index + 1}` : ''}`}</Text>
      {group.steps.map((step: RecipeStep, stepIndex: number) => (
        <View key={step.id} style={styles.stepRow}>
          <View style={[styles.stepNumber, { backgroundColor: colors.action }]}><Text style={[styles.stepNumberText, { color: colors.onAction }]}>{stepIndex + 1}</Text></View>
          <View style={styles.stepCopy}>
            <Text style={[styles.body, { color: colors.ink }]}>{step.content?.length
              ? step.content.map((part, partIndex) => part.kind === 'text'
                ? part.text
                : formatInlineQuantity(ingredients.get(part.ingredientId), part, scale, displayMode, unitPreferences)).join('')
              : step.text}</Text>
            {step.duration?.display ? <Text style={[styles.stepMeta, { color: colors.muted }]}>Time: {step.duration.display}</Text> : null}
            {step.temperatures?.map((temperature, temperatureIndex) => <Text key={`${step.id}-temperature-${temperatureIndex}`} style={[styles.stepMeta, { color: colors.muted }]}>{temperature.display}</Text>)}
          </View>
        </View>
      ))}
    </View>
  );
}

export default function RecipeDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors, displayMode, unitPreferences } = useSettings();
  const favorites = useFavorites();
  const cookbookCache = useCookbookCache();
  const [record, setRecord] = useState<RecipeRecord | null>(null);
  const [recordRequestId, setRecordRequestId] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ id: string; message: string } | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [selectedMethodId, setSelectedMethodId] = useState('');
  const methodSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const [methodSaveErrorId, setMethodSaveErrorId] = useState('');
  const [targetServings, setTargetServings] = useState('');
  const [photoFailedId, setPhotoFailedId] = useState('');
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteNeedsReload, setDeleteNeedsReload] = useState(false);
  const restoreAfterConflict = useRef(false);
  const [activeSection, setActiveSection] = useState<'ingredients' | 'instructions'>('ingredients');
  const [optionsExpanded, setOptionsExpanded] = useState(false);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const moreTrigger = useRef<React.ElementRef<typeof View>>(null);
  const [moreAnchor, setMoreAnchor] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const windowSize = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const openMore = () => {
    if (moreExpanded) { setMoreExpanded(false); return; }
    measureAnchor(moreTrigger.current, (x, y, width, height) => {
      setMoreAnchor({ x, y, width, height });
      setMoreExpanded(true);
    });
  };
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  useEffect(() => {
    if (!deleteConfirm) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!deleting) { setDeleteConfirm(false); setDeleteError(''); }
      return true;
    });
    return () => subscription.remove();
  }, [deleteConfirm, deleting]);
  const scrollViewRef = useRef<ScrollViewInstance>(null);
  const sectionTabHeight = useRef(48);
  const sectionOffsets = useRef({ ingredients: 0, instructions: 0 });
  const sectionReadOffsets = useRef({ ingredients: 0, instructions: 0 });
  const programmaticSection = useRef<'ingredients' | 'instructions' | null>(null);
  const programmaticOffset = useRef(0);
  const jumpToSection = (section: 'ingredients' | 'instructions') => {
    setActiveSection(section);
    const y = Math.max(0, sectionOffsets.current[section] + sectionReadOffsets.current[section] - sectionTabHeight.current);
    programmaticSection.current = section;
    programmaticOffset.current = y;
    scrollViewRef.current?.scrollTo({ y, animated: true });
  };

  useEffect(() => {
    let active = true;
    sectionOffsets.current = { ingredients: 0, instructions: 0 };
    sectionReadOffsets.current = { ingredients: 0, instructions: 0 };
    programmaticSection.current = null;
    const controller = new AbortController();
    void getRecipeWithOfflineFallback(id, controller.signal).then(async (loaded) => {
      const recipe = loaded.payload.recipe;
      const methods = recipeMethods(recipe as RecipeWithMethods);
      const fallback = recipe.defaultMethodId || methods[0]?.id || '';
      let chosen = fallback;
      try {
        const stored = parseMethodState(await AsyncStorage.getItem(cookMethodKey(loaded.id)));
        if (stored.selectedMethodId && methods.some((method) => method.id === stored.selectedMethodId)) chosen = stored.selectedMethodId;
      } catch {
        if (active) setMethodSaveErrorId(id);
      }
      if (!active) return;
      if (restoreAfterConflict.current) {
        restoreAfterConflict.current = false;
        void cookbookCache.restoreRecipe(loaded.id);
      }
      setSelectedMethodId(chosen);
      setTargetServings(defaultServingText(recipe));
      setRecord(loaded);
      setRecordRequestId(id);
      setLoadError(null);
    }).catch((reason: unknown) => {
      if (active) setLoadError({ id, message: reason instanceof Error ? reason.message : 'The recipe could not be loaded.' });
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; controller.abort(); };
  }, [id, retryCount, cookbookCache.restoreRecipe]);

  const error = loadError?.id === id ? loadError.message : '';
  const methodSaveError = methodSaveErrorId === id;
  const photoFailed = photoFailedId === id;
  const isCurrentRecord = recordRequestId === id;
  const rawRecipe = isCurrentRecord ? record?.payload.recipe : undefined;
  const methods = useMemo(() => rawRecipe ? recipeMethods(rawRecipe as RecipeWithMethods) : [], [rawRecipe]);
  const methodId = methods.some((method) => method.id === selectedMethodId) ? selectedMethodId : rawRecipe?.defaultMethodId || methods[0]?.id || '';
  const recipe = useMemo(() => {
    if (!rawRecipe) return null;
    try { return projectRecipeMethod(rawRecipe as RecipeWithMethods, methodId || undefined) as Recipe; }
    catch { return rawRecipe; }
  }, [methodId, rawRecipe]);
  const servings = recipe?.yield?.measurement;
  const scale = servingScale(servings, targetServings) || identityScale();
  const hasNumericYield = hasScalableYield(servings);
  const servingScaleAvailable = servingScale(servings, targetServings) !== null;
  const ingredientById = useMemo(() => new Map((recipe?.ingredientGroups || []).flatMap((group) => group.items.map((ingredient) => [ingredient.id, ingredient] as const))), [recipe]);
  const photo = recipe?.photos?.find((candidate) => candidate.kind === 'external_url');

  const updateMethod = (next: string) => {
    if (!methods.some((method) => method.id === next)) return;
    setSelectedMethodId(next);
    setMethodSaveErrorId('');
    void saveSelectedMethod(next).catch(() => setMethodSaveErrorId(id));
  };

  const saveMethodAgain = () => {
    if (!selectedMethodId) return;
    setMethodSaveErrorId('');
    void saveSelectedMethod(selectedMethodId).catch(() => setMethodSaveErrorId(id));
  };

  async function saveSelectedMethod(next: string) {
    const save = methodSaveQueue.current.catch(() => undefined).then(async () => {
      const current = parseMethodState(await AsyncStorage.getItem(cookMethodKey(id)));
      await AsyncStorage.setItem(cookMethodKey(id), JSON.stringify({ ...current, selectedMethodId: next } satisfies MethodState));
    });
    methodSaveQueue.current = save;
    await save;
  }

  async function shareRecipe() {
    if (sharing) return;
    setSharing(true);
    setShareError('');
    let file: File | null = null;
    try {
      // Re-read at handoff time. A stale detail screen or unavailable API must not
      // send an old revision to a recipient.
      const current = await getRecipe(id);
      if (!(await Sharing.isAvailableAsync())) throw new Error('File sharing is unavailable on this device.');
      file = new File(Paths.cache, createRecipeShareFileName(current));
      if (file.exists) file.delete();
      file.create();
      await file.write(createRecipeShareJson(current));
      await Sharing.shareAsync(file.uri, {
        mimeType: 'application/json',
        dialogTitle: `Share ${current.payload.recipe.title}`,
      });
    } catch (reason) {
      setShareError(reason instanceof Error ? reason.message : 'The recipe could not be shared. Check the connection and try again.');
    } finally {
      try { if (file?.exists) file.delete(); } catch { /* The app-private cache is cleared by Android if cleanup is unavailable. */ }
      setSharing(false);
    }
  }

  async function confirmDelete() {
    if (!record || deleting || cookbookCache.connection !== 'online') return;
    setDeleting(true);
    setDeleteError('');
    try {
      // Persist suppression before the server mutation. If storage is unavailable,
      // leave the server recipe untouched so it cannot return from an old cache.
      if (!(await cookbookCache.forgetRecipe(record.id))) {
        throw new Error('The delete was not sent because the offline copy could not be safely suppressed. Check storage and try again.');
      }
      await deleteRecipe(record.id, record.revision);
      if (favorites.isFavorite(record.id)) favorites.toggleFavorite(record.id);
      await AsyncStorage.removeItem(sessionKey(record.id)).catch(() => undefined);
      await AsyncStorage.removeItem(cookMethodKey(record.id)).catch(() => undefined);
      goBack();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'The recipe could not be deleted. Try again.';
      setDeleteError(message);
      const needsReload = message.startsWith('This recipe changed') || message.startsWith('This recipe no longer exists');
      restoreAfterConflict.current = needsReload;
      setDeleteNeedsReload(needsReload);
    } finally {
      setDeleting(false);
    }
  }

  if (loading || (!isCurrentRecord && !error)) return <Page title="Recipe" description="Loading the selected recipe."><AppState kind="loading" title="Loading recipe" description="Reading the canonical recipe from your private cookbook." /></Page>;
  if (error || !isCurrentRecord || !record || !recipe) return <Page title="Recipe unavailable" description="Return to your cookbook or retry the request."><AppState kind="error" title="Recipe unavailable" description={error || 'This recipe could not be loaded.'} actionLabel="Try again" onAction={() => { setLoading(true); setRetryCount((count) => count + 1); }} /><Pressable accessibilityRole="button" onPress={goBack} style={[styles.backButton, { borderColor: colors.divider }]}><Text style={{ color: colors.action, fontWeight: '700' }}>Back to cookbook</Text></Pressable></Page>;

  const cachedPhotoUrl = photo ? cookbookCache.photoUri(photo.reference) : null;
  const firstImageUrl = photo && (cachedPhotoUrl || cookbookCache.connection !== 'offline') ? cachedPhotoUrl || photo.reference : undefined;
  const facts: { label: string; display: string }[] = [
    ...Object.entries(recipe.times || {}).flatMap(([name, value]) => {
      if (name === 'other' && Array.isArray(value)) return value.flatMap((entry) => 'label' in entry && 'duration' in entry && entry.duration.display ? [{ label: entry.label, display: entry.duration.display }] : []);
      if (Array.isArray(value)) return value.flatMap((entry, index) => 'display' in entry && entry.display ? [{ label: `${name} ${index + 1}`, display: entry.display }] : []);
      return value && 'display' in value && value.display ? [{ label: name, display: value.display }] : [];
    }),
    ...Object.entries(recipe.methodTimes || {}).flatMap(([name, value]) => value.display ? [{ label: `${recipe.selectedMethod?.name || 'Method'} ${name}`, display: value.display }] : []),
  ];
  return (
    <Page
      title={recipe.title}
      description={[recipe.category, recipe.cuisine, recipe.yield?.display ? `Yield: ${recipe.yield.display}` : null, recipe.description].filter(Boolean).join(' · ') || 'Recipe'}
      header={<View style={styles.detailToolbar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back to cookbook" onPress={goBack} style={styles.toolbarAction}><Text style={[styles.toolbarIcon, { color: colors.action }]}>←</Text></Pressable>
        <View style={styles.toolbarActions}>
          <Pressable accessibilityRole="button" accessibilityLabel="Start or resume cooking" accessibilityState={{ disabled: deleting }} disabled={deleting} onPress={() => router.push({ pathname: '/session/[id]', params: { id, targetServings } })} style={[styles.playAction, { backgroundColor: colors.action }]}><Text style={[styles.playIcon, { color: colors.onAction }]}>▶</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={favorites.isFavorite(id) ? 'Remove favorite' : 'Add favorite'} accessibilityState={{ selected: favorites.isFavorite(id), disabled: !favorites.canWrite }} disabled={!favorites.canWrite} onPress={() => favorites.toggleFavorite(id)} style={[styles.toolbarAction, { opacity: favorites.canWrite ? 1 : 0.55 }]}><Text style={[styles.toolbarIcon, { color: favorites.isFavorite(id) ? colors.sage : colors.action }]}>{favorites.isFavorite(id) ? '★' : '☆'}</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Share recipe" accessibilityState={{ disabled: sharing }} disabled={sharing} onPress={() => { void shareRecipe(); }} style={[styles.toolbarAction, { opacity: sharing ? 0.6 : 1 }]}><Text style={[styles.toolbarIcon, { color: colors.action }]}>↗</Text></Pressable>
          <Pressable ref={moreTrigger} accessibilityRole="button" accessibilityLabel="More recipe actions" accessibilityState={{ expanded: moreExpanded }} onPress={openMore} style={[styles.toolbarAction, { borderColor: colors.divider, borderWidth: 1 }]}><Text style={[styles.toolbarIcon, { color: colors.action }]}>⋮</Text></Pressable>
        </View>
      </View>}
      scrollViewRef={scrollViewRef}
      stickyHeader={<View testID="recipe-section-tabs" onLayout={(event) => { const height = event.nativeEvent.layout.height; if (height > 0) sectionTabHeight.current = height; }} accessibilityRole="tablist" accessibilityLabel="Recipe sections" style={[styles.sectionTabs, { borderBottomColor: colors.divider, backgroundColor: colors.page }]}>
        {(['ingredients', 'instructions'] as const).map((section) => {
          const selected = activeSection === section;
          const label = section === 'ingredients' ? 'Ingredients' : 'Instructions';
          return <Pressable key={section} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected }} onPress={() => jumpToSection(section)} style={[styles.sectionTab, { borderBottomColor: selected ? colors.sage : 'transparent' }]}><Text style={{ color: selected ? colors.ink : colors.muted, fontWeight: selected ? '700' : '500', textAlign: 'center' }}>{label}</Text></Pressable>;
        })}
      </View>}
      onScroll={(event) => {
        const y = event.nativeEvent.contentOffset.y;
        const visibleSection = y + sectionTabHeight.current >= sectionOffsets.current.instructions
          ? 'instructions'
          : y + sectionTabHeight.current >= sectionOffsets.current.ingredients ? 'ingredients' : null;
        if (programmaticSection.current) {
          const target = programmaticSection.current;
          if (target) setActiveSection(target);
          if (visibleSection === target) {
            sectionReadOffsets.current[target] = Math.max(0, y + sectionTabHeight.current - sectionOffsets.current[target]);
            if (Math.abs(y - programmaticOffset.current) <= 2) programmaticSection.current = null;
          }
          return;
        }
        if (visibleSection) setActiveSection(visibleSection);
        if (visibleSection === 'ingredients') {
          sectionReadOffsets.current.ingredients = Math.max(0, y + sectionTabHeight.current - sectionOffsets.current.ingredients);
        } else if (visibleSection === 'instructions') {
          sectionReadOffsets.current.instructions = Math.max(0, y + sectionTabHeight.current - sectionOffsets.current.instructions);
        }
      }}
      onScrollEndDrag={() => { programmaticSection.current = null; }}
      onMomentumScrollEnd={() => { programmaticSection.current = null; }}
    >
      <Modal transparent visible={moreExpanded} statusBarTranslucent animationType="none" onRequestClose={() => setMoreExpanded(false)}>
        <View style={styles.menuOverlay}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss recipe actions" onPress={() => setMoreExpanded(false)} style={StyleSheet.absoluteFill} />
          <View accessibilityRole="menu" accessibilityLabel="More recipe actions" style={[styles.nativeOverflow, { borderColor: colors.divider, backgroundColor: colors.surface, left: Math.max(insets.left + 8, Math.min(moreAnchor.x + moreAnchor.width - 200, windowSize.width - insets.right - 208)), top: Math.max(insets.top + 8, Math.min(moreAnchor.y + moreAnchor.height + 6, windowSize.height - insets.bottom - (cookbookCache.connection !== 'online' ? 130 : 70))) }]}>
            <Pressable accessibilityRole="menuitem" accessibilityLabel="Delete recipe" accessibilityState={{ disabled: cookbookCache.connection !== 'online' || deleting }} disabled={cookbookCache.connection !== 'online' || deleting} onPress={() => { setMoreExpanded(false); setDeleteConfirm(true); }} style={styles.overflowAction}><Text style={{ color: colors.error, fontWeight: '600' }}>{deleting ? 'Deleting…' : 'Delete recipe'}</Text></Pressable>
            {cookbookCache.connection !== 'online' && <Text style={[styles.notice, { color: colors.muted }]}>Connect to your cookbook to delete this recipe.</Text>}
          </View>
        </View>
      </Modal>
      {deleteConfirm && <View accessibilityRole="alert" style={[styles.nativeConfirm, { borderColor: colors.error, backgroundColor: colors.surface }]}>
        <Text accessibilityRole="header" style={[styles.groupTitle, { color: colors.ink }]}>Delete {recipe.title}?</Text>
        <Text style={[styles.body, { color: colors.ink }]}>This permanently deletes the recipe. This cannot be undone.</Text>
        {deleteError ? <Text accessibilityRole="alert" style={[styles.notice, { color: colors.error }]}>{deleteError}</Text> : null}
        <View style={styles.confirmActions}>
          <Pressable accessibilityRole="button" disabled={deleting} onPress={() => { setDeleteConfirm(false); setDeleteError(''); }} style={[styles.confirmButton, { borderColor: colors.divider }]}><Text style={{ color: colors.ink, fontWeight: '600' }}>Cancel</Text></Pressable>
          {deleteError && deleteNeedsReload
            ? <Pressable accessibilityRole="button" disabled={deleting || cookbookCache.connection !== 'online'} onPress={() => { setDeleteConfirm(false); setDeleteError(''); setDeleteNeedsReload(false); setRetryCount((count) => count + 1); }} style={[styles.confirmButton, { borderColor: colors.action }]}><Text style={{ color: colors.action, fontWeight: '700' }}>Reload recipe</Text></Pressable>
            : <Pressable accessibilityRole="button" disabled={deleting || cookbookCache.connection !== 'online'} onPress={() => { void confirmDelete(); }} style={[styles.confirmButton, { borderColor: colors.error, backgroundColor: colors.error }]}><Text style={{ color: colors.onAction, fontWeight: '700' }}>{deleting ? 'Deleting…' : 'Delete permanently'}</Text></Pressable>}
        </View>
      </View>}
      <View style={[styles.optionsCard, { borderColor: colors.divider, backgroundColor: colors.surface }]}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: optionsExpanded }} onPress={() => setOptionsExpanded((expanded) => !expanded)} style={styles.optionsToggle}>
          <Text style={[styles.optionsTitle, { color: colors.ink }]}>Options</Text>
          <Text style={[styles.optionsSummary, { color: colors.muted }]}>{[recipe.selectedMethod?.name, targetServings ? `${targetServings} servings` : null].filter(Boolean).join(' · ') || 'Cooking method and servings'}</Text>
          <Text accessibilityElementsHidden style={[styles.optionsChevron, { color: colors.action }]}>{optionsExpanded ? '⌃' : '⌄'}</Text>
        </Pressable>
        {optionsExpanded && <View style={styles.optionsContent}>
          {methods.length > 0 && <View style={styles.group}><Text accessibilityRole="header" style={[styles.groupTitle, { color: colors.ink }]}>Cooking method</Text><View accessibilityRole="radiogroup" accessibilityLabel="Cooking method" style={styles.methodChoices}>{methods.map((method) => { const selected = method.id === methodId; return <Pressable key={method.id} accessibilityRole="radio" accessibilityState={{ checked: selected }} onPress={() => updateMethod(method.id)} style={[styles.methodChip, { backgroundColor: selected ? colors.action : colors.surface, borderColor: selected ? colors.action : colors.divider }]}><Text style={{ color: selected ? colors.onAction : colors.ink, fontWeight: selected ? '700' : '500' }}>{method.name}{method.id === recipe.defaultMethodId ? ' · default' : ''}</Text></Pressable>; })}</View></View>}
          <View style={styles.group}><Text accessibilityRole="header" style={[styles.groupTitle, { color: colors.ink }]}>Servings</Text>{hasNumericYield ? <View style={styles.servingControls}><TextInput accessibilityLabel="Servings" keyboardType="decimal-pad" value={targetServings} onChangeText={setTargetServings} style={[styles.servingInput, { color: colors.ink, borderColor: colors.divider, backgroundColor: colors.page }]} />{([[1, 2, 'Scale servings by half', '½×'], [2, 1, 'Double servings', '2×'], [3, 1, 'Triple servings', '3×']] as const).map(([numerator, denominator, label, text]) => <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} disabled={!servingScaleAvailable || !multiplyTargetInput(targetServings, numerator, denominator)} onPress={() => { const next = multiplyTargetInput(targetServings, numerator, denominator); if (next) setTargetServings(next); }} style={[styles.scaleButton, { borderColor: colors.divider }]}><Text style={{ color: colors.action, fontWeight: '700' }}>{text}</Text></Pressable>)}</View> : <Text style={[styles.notice, { color: colors.muted }]}>Serving scaling is unavailable because this recipe has no numeric serving yield.</Text>}{hasNumericYield && !servingScaleAvailable && <Text style={[styles.notice, { color: colors.error }]}>Enter a serving count from ⅛ to 10,000. Ingredient amounts are shown at the original quantity.</Text>}</View>
        </View>}
      </View>
      {cookbookCache.connection === 'offline' && <Text accessibilityRole="summary" style={[styles.meta, { color: colors.muted }]}>Offline copy · last refreshed {cookbookCache.snapshot ? new Date(cookbookCache.snapshot.refreshedAt).toLocaleString() : 'not available'}</Text>}
      {sharing ? <Text style={[styles.preference, { color: colors.muted }]}>Preparing recipe for ChatGPT…</Text> : null}
      {shareError ? <AppState kind="error" title="Recipe was not shared" description={shareError} actionLabel="Try again" onAction={() => { void shareRecipe(); }} /> : null}
      {favorites.loadError && <AppState kind="error" title="Favorite choices could not be read" description="Favorite changes are paused to protect saved choices. Retry loading before making changes." actionLabel="Retry loading favorites" onAction={favorites.retryLoad} />}
      {favorites.saveError && <AppState kind="error" title="Favorite could not be saved" description="Your current choice is active for this session." actionLabel="Retry saving favorite" onAction={favorites.retrySave} />}
      {methodSaveError && <AppState kind="error" title="Cooking method could not be saved" description="Your selected method is still active for this view." actionLabel="Retry saving method" onAction={saveMethodAgain} />}
      {firstImageUrl && !photoFailed && <Image accessibilityLabel={photo?.caption || `${recipe.title} photo`} source={{ uri: firstImageUrl }} onError={() => setPhotoFailedId(id)} resizeMode="cover" style={styles.photo} />}
      {photoFailed && <AppState kind="empty" title="Photo unavailable" description={photo?.caption || 'The recipe photo could not be loaded.'} />}
      {!firstImageUrl && recipe.photos?.length ? <AppState kind="empty" title="Photo unavailable" description={cookbookCache.connection === 'offline' ? 'This photo is not saved on this device.' : 'This photo reference is not currently served by the cookbook API.'} /> : null}
      {recipe.description ? <Text style={[styles.description, { color: colors.muted }]}>{recipe.description}</Text> : null}
      {facts.length ? <View style={[styles.facts, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
      {facts.map((fact) => <View key={`${fact.label}-${fact.display}`} style={styles.fact}><Text style={[styles.factLabel, { color: colors.muted }]}>{fact.label}</Text><Text style={[styles.factValue, { color: colors.ink }]}>{fact.display}</Text></View>)}
      </View> : null}
      {recipe.tags?.length ? <View accessibilityLabel="Recipe tags" style={styles.tags}>{recipe.tags.map((tag) => <View key={tag} style={[styles.tag, { backgroundColor: colors.surface, borderColor: colors.divider }]}><Text style={{ color: colors.ink, fontSize: 13 }}>{tag}</Text></View>)}</View> : null}

      <View testID="recipe-ingredients-section" onLayout={(event) => { sectionOffsets.current.ingredients = event.nativeEvent.layout.y; }} style={[styles.measurements, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
        <Text accessibilityRole="header" style={[styles.groupTitle, { color: colors.ink }]}>Ingredients</Text>
        <Text style={[styles.preference, { color: colors.muted }]}>Measurements: {displayMode}</Text>
        {recipe.ingredientGroups.map((group, groupIndex) => <View key={`ingredient-group-${groupIndex}`} style={styles.group}>
          <Text accessibilityRole="header" style={[styles.groupTitle, { color: colors.ink }]}>{group.name || `Ingredients${recipe.ingredientGroups.length > 1 ? ` ${groupIndex + 1}` : ''}`}</Text>
          {group.items.map((ingredient) => <View key={ingredient.id} style={styles.ingredientRow}>
            <Text style={[styles.ingredientName, { color: colors.ink }]}>{formatIngredient(ingredient, scale, displayMode, unitPreferences)}</Text>
            {ingredient.preparation ? <Text style={[styles.ingredientDetail, { color: colors.muted }]}>{ingredient.preparation}</Text> : null}
            {ingredient.optional ? <Text style={[styles.optional, { color: colors.accentText }]}>Optional</Text> : null}
          </View>)}
        </View>)}
      </View>

      <View testID="recipe-instructions-section" onLayout={(event) => { sectionOffsets.current.instructions = event.nativeEvent.layout.y; }} style={styles.group}>
        <SectionTitle>Instructions</SectionTitle>
        {(recipe.instructionGroups || []).map((group, groupIndex) => <RecipeSteps key={`instruction-group-${groupIndex}`} group={group} index={groupIndex} ingredients={ingredientById} scale={scale} displayMode={displayMode} unitPreferences={unitPreferences} />)}
      </View>
      {recipe.equipment?.length ? <View style={styles.group}><SectionTitle>Equipment</SectionTitle>{recipe.equipment.map((item, index) => <Bullet key={`${item}-${index}`}>{item}</Bullet>)}</View> : null}
      {recipe.notes?.length ? <View style={styles.group}><SectionTitle>Notes</SectionTitle>{recipe.notes.map((note, index) => <View key={`note-${index}`} style={styles.note}><Text style={[styles.noteKind, { color: colors.accentText }]}>{note.kind}</Text><Text style={[styles.body, { color: colors.ink }]}>{note.text}</Text></View>)}</View> : null}
      {record.payload.provenance && <Text style={[styles.preference, { color: colors.muted }]}>Source: {record.payload.provenance.sourceTitle || record.payload.provenance.source || 'Recipe collection'}</Text>}
    </Page>
  );
}

function defaultServingText(recipe: Recipe): string {
  const measurement = recipe.yield?.measurement;
  const quantity = measurement?.quantity;
  return hasScalableYield(measurement) && quantity?.kind === 'exact'
    ? formatTargetInput(quantity.value)
    : '';
}

const styles = StyleSheet.create({
  backButton: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', borderWidth: 1, borderRadius: 10, paddingHorizontal: 14 },
  detailToolbar: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  toolbarActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  toolbarAction: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  toolbarIcon: { fontSize: 24, lineHeight: 28, textAlign: 'center', textAlignVertical: 'center', includeFontPadding: false, fontWeight: '600' },
  playAction: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  playIcon: { fontSize: 18, lineHeight: 24, textAlign: 'center', includeFontPadding: false },
  menuOverlay: { flex: 1 },
  nativeOverflow: { position: 'absolute', width: 200, gap: 4, borderWidth: 1, borderRadius: 10, padding: 8, elevation: 8 },
  overflowAction: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  nativeConfirm: { gap: 10, borderWidth: 1, borderRadius: 10, padding: 12 },
  confirmActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  confirmButton: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderRadius: 8, paddingHorizontal: 12 },
  actionRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12 },
  sectionTabs: { width: '100%', flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  sectionTab: { flex: 1, minHeight: 48, justifyContent: 'center', paddingHorizontal: 8, borderBottomWidth: 2 },
  startCooking: { minHeight: 48, alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: 16, borderRadius: 10 },
  meta: { fontSize: 14 },
  photo: { width: '100%', height: 220, borderRadius: 14, backgroundColor: '#d5d5cd' },
  description: { fontSize: 16, lineHeight: 24 },
  facts: { borderWidth: 1, borderRadius: 12, padding: 14, flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  fact: { minWidth: '28%', gap: 2 },
  factLabel: { fontSize: 12, textTransform: 'capitalize' },
  factValue: { fontSize: 15, fontWeight: '600' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tag: { borderWidth: 1, borderRadius: 16, paddingVertical: 6, paddingHorizontal: 10 },
  sectionTitle: { fontSize: 23, fontWeight: '700' },
  group: { gap: 12 },
  optionsCard: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  optionsToggle: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12 },
  optionsTitle: { fontSize: 15, fontWeight: '700' },
  optionsSummary: { flex: 1, fontSize: 13 },
  optionsChevron: { fontSize: 18, fontWeight: '700' },
  optionsContent: { gap: 16, padding: 12, paddingTop: 4 },
  groupTitle: { fontSize: 18, fontWeight: '700' },
  methodChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  methodChip: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderRadius: 10, paddingHorizontal: 12 },
  measurements: { borderWidth: 1, borderRadius: 14, padding: 12, gap: 10 },
  servingControls: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  servingInput: { minWidth: 80, minHeight: 44, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, fontSize: 16 },
  scaleButton: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderRadius: 8 },
  notice: { fontSize: 14, lineHeight: 21 },
  preference: { fontSize: 13 },
  ingredientRow: { gap: 3, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#d5d5cd' },
  ingredientName: { fontSize: 16, fontWeight: '600' },
  ingredientDetail: { fontSize: 14 },
  optional: { fontSize: 12, fontWeight: '700' },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 8 },
  stepNumber: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  stepNumberText: { fontSize: 14, fontWeight: '700' },
  stepCopy: { flex: 1, gap: 6 },
  body: { fontSize: 16, lineHeight: 24 },
  stepMeta: { fontSize: 14 },
  bulletRow: { flexDirection: 'row', gap: 10 },
  bullet: { fontSize: 20, lineHeight: 24 },
  note: { gap: 4 },
  noteKind: { fontSize: 13, fontWeight: '700', textTransform: 'capitalize' },
});
