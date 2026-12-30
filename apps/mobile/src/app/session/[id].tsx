import AsyncStorage from '@react-native-async-storage/async-storage';
import { formatInlineQuantity, formatIngredient, formatTargetInput, hasScalableYield, identityScale, multiplyTargetInput, servingScale, type Ingredient } from '@mise/core/quantity';
import { projectRecipeMethod, recipeMethods, type RecipeWithMethods } from '@mise/core/recipe-projection';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';
import { AppState, Page } from '../../components/AppState';
import { type Recipe, type RecipeRecord, type RecipeStep } from '../../cookbook/cookbookApi';
import { getRecipeWithOfflineFallback } from '../../cookbook/offlineCookbookRepository';
import { loadCookSession, methodKey, parseMethodState, saveCookSession, type CookSession, type MethodState } from '../../cooking/cookSession';
import { useSettings } from '../../settings/SettingsProvider';
import { useKitchenTimers } from '../../timers/KitchenTimersProvider';
import { useCookKeepAwake } from '../../timers/useCookKeepAwake';

function goBack() { router.replace('/(tabs)/sessions'); }
function initialServingText(recipe: Recipe): string {
  const yieldValue = recipe.yield?.measurement;
  return hasScalableYield(yieldValue) && yieldValue?.quantity?.kind === 'exact' ? formatTargetInput(yieldValue.quantity.value) : '';
}

export default function SessionDestination() {
  const { id, targetServings: requestedTargetServings } = useLocalSearchParams<{ id: string; targetServings?: string }>();
  return <SessionScreen key={JSON.stringify([id, requestedTargetServings])} id={id} requestedTargetServings={requestedTargetServings} />;
}

function SessionScreen({ id, requestedTargetServings }: { id: string; requestedTargetServings?: string }) {
  const { colors, displayMode, unitPreferences } = useSettings();
  const { height: windowHeight } = useWindowDimensions();
  const { startTimer, timers } = useKitchenTimers();
  const [keepAwakeEnabled, setKeepAwakeEnabled] = useState(false);
  const [timerError, setTimerError] = useState('');
  const keepAwake = useCookKeepAwake(keepAwakeEnabled);
  const [record, setRecord] = useState<RecipeRecord | null>(null);
  const [session, setSession] = useState<CookSession | null>(null);
  const [methodState, setMethodState] = useState<MethodState | null>(null);
  const [methodNotice, setMethodNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [storageReadable, setStorageReadable] = useState(false);
  const [ingredientsOpen, setIngredientsOpen] = useState(false);
  const [timersOpen, setTimersOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const storageReadableRef = useRef(false);
  const [stepOffsets, setStepOffsets] = useState<Record<string, { groupIndex: number; local: number }>>({});
  const [instructionTop, setInstructionTop] = useState(0);
  const [groupTops, setGroupTops] = useState<Record<number, number>>({});
  const [currentScrollY, setCurrentScrollY] = useState(0);
  const retryLoading = useCallback(() => {
    storageReadableRef.current = false;
    setLoading(true); setError(''); setRecord(null); setSession(null); setMethodState(null);
    setStorageReadable(false); setStorageAvailable(true);
    setRetry((value) => value + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    storageReadableRef.current = false;
    void (async () => {
      try {
        const loaded = await getRecipeWithOfflineFallback(id, controller.signal);
        const rawRecipe = loaded.payload.recipe;
        const methods = recipeMethods(rawRecipe as RecipeWithMethods);
        const fallbackMethodId = rawRecipe.defaultMethodId || methods[0]?.id || '';
        let methodStorageReadAvailable = true;
        let rawMethodState: string | null = null;
        try { rawMethodState = await AsyncStorage.getItem(methodKey(id)); } catch { methodStorageReadAvailable = false; }
        const stepIdsByMethod: Record<string, Set<string>> = {};
        const ingredientIdsByMethod: Record<string, Set<string>> = {};
        const projectedByMethod: Record<string, Recipe> = {};
        for (const method of methods) {
          const projected = projectRecipeMethod(rawRecipe as RecipeWithMethods, method.id) as Recipe;
          projectedByMethod[method.id] = projected;
          stepIdsByMethod[method.id] = new Set((projected.instructionGroups || []).flatMap((group) => group.steps.map((step) => step.id)));
          ingredientIdsByMethod[method.id] = new Set(projected.ingredientGroups.flatMap((group) => group.items.map((item) => item.id)));
        }
        let savedSelectedMethodId = '';
        try {
          const value: unknown = JSON.parse(rawMethodState || 'null');
          if (value && typeof value === 'object' && 'selectedMethodId' in value && typeof value.selectedMethodId === 'string') savedSelectedMethodId = value.selectedMethodId;
        } catch { /* Corrupt method state uses the recipe default. */ }
        const stored = parseMethodState(rawMethodState, methods.map((method) => method.id), fallbackMethodId, stepIdsByMethod, ingredientIdsByMethod);
        const chosen = stored.selectedMethodId || fallbackMethodId;
        const projected = projectedByMethod[chosen] || rawRecipe;
        const servings = projected.yield?.measurement;
        const input = {
          recipeId: loaded.id, recipeRevision: loaded.revision, recipeTitle: rawRecipe.title,
          stepIds: (projected.instructionGroups || []).flatMap((group) => group.steps.map((step) => step.id)),
          ingredientIds: projected.ingredientGroups.flatMap((group) => group.items.map((item) => item.id)),
          servings, defaultTargetServings: initialServingText(projected), requestedTargetServings, selectedMethodId: chosen,
        };
        const loadedSession = await loadCookSession(input, { allowPersistence: methodStorageReadAvailable });
        const methodProgress = stored.methodProgress;
        const currentProgress = methodProgress[chosen];
        if (currentProgress && rawMethodState) {
          loadedSession.session.activeStepId = currentProgress.activeStepId;
          loadedSession.session.checkedIngredientIds = currentProgress.checkedIngredientIds;
        }
        if (!rawMethodState) {
          // Import surviving legacy single-method progress into the selected method.
          const progress = methodProgress[chosen];
          if (progress && stepIdsByMethod[chosen]?.has(loadedSession.session.activeStepId)) progress.activeStepId = loadedSession.session.activeStepId;
          if (progress) progress.checkedIngredientIds = [...new Set([...progress.checkedIngredientIds, ...loadedSession.session.checkedIngredientIds])];
        }
        if (!active) return;
        const canReadAllProgress = loadedSession.storageReadable && methodStorageReadAvailable;
        storageReadableRef.current = canReadAllProgress;
        setRecord(loaded); setSession(loadedSession.session); setMethodState({ ...stored, methodProgress });
        setMethodNotice(savedSelectedMethodId && !methods.some((method) => method.id === savedSelectedMethodId) ? `The saved ${savedSelectedMethodId} method was removed. Switched to ${methods.find((method) => method.id === chosen)?.name || 'the recipe default'}; remaining progress was kept where it still applies.` : '');
        setStorageReadable(canReadAllProgress);
        setStorageAvailable(loadedSession.storageAvailable && methodStorageReadAvailable);
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'The cooking session could not be loaded.');
      } finally { if (active) setLoading(false); }
    })();
    return () => { active = false; controller.abort(); };
  }, [id, requestedTargetServings, retry]);

  const rawRecipe = record?.payload.recipe;
  const methods = useMemo(() => rawRecipe ? recipeMethods(rawRecipe as RecipeWithMethods) : [], [rawRecipe]);
  const selectedMethodId = methodState?.selectedMethodId || rawRecipe?.defaultMethodId || methods[0]?.id || '';
  const recipe = useMemo(() => rawRecipe ? projectRecipeMethod(rawRecipe as RecipeWithMethods, selectedMethodId || undefined) as Recipe : null, [rawRecipe, selectedMethodId]);
  const allSteps = useMemo(() => (recipe?.instructionGroups || []).flatMap((group) => group.steps), [recipe]);
  const servings = recipe?.yield?.measurement;
  const targetServings = session?.targetServings ?? (recipe ? initialServingText(recipe) : '');
  const scale = servingScale(servings, targetServings) || identityScale();
  const ingredientById = useMemo(() => new Map((recipe?.ingredientGroups || []).flatMap((group) => group.items.map((item) => [item.id, item] as const))), [recipe]);
  const currentStepIndex = Math.max(0, allSteps.findIndex((step) => step.id === session?.activeStepId));
  const offsetForStep = (id: string) => {
    const step = stepOffsets[id];
    return step ? instructionTop + (groupTops[step.groupIndex] || 0) + step.local : undefined;
  };
  const activeStepOffset = offsetForStep(session?.activeStepId || '');
  const currentStepOffscreen = activeStepOffset !== undefined &&
    (activeStepOffset < currentScrollY + 100 || activeStepOffset > currentScrollY + windowHeight - 160);
  const runningTimerCount = timers.filter((timer) => timer.status === 'running').length;

  const persist = useCallback((nextSession: CookSession, nextMethodState: MethodState) => {
    if (!storageReadableRef.current) return;
    const operation = saveQueue.current.catch(() => undefined).then(async () => {
      if (!storageReadableRef.current) return;
      const [sessionSaved] = await Promise.all([
        saveCookSession(nextSession),
        AsyncStorage.setItem(methodKey(nextSession.recipeId), JSON.stringify(nextMethodState)),
      ]);
      setStorageAvailable(sessionSaved);
    }).catch(() => setStorageAvailable(false));
    saveQueue.current = operation;
  }, []);

  const updateProgress = useCallback((change: Partial<Pick<CookSession, 'activeStepId' | 'checkedIngredientIds' | 'targetServings'>>) => {
    if (!session || !methodState) return;
    const updated: CookSession = { ...session, ...change };
    const progress = { activeStepId: updated.activeStepId, checkedIngredientIds: updated.checkedIngredientIds };
    const methodProgress = { ...methodState.methodProgress, [selectedMethodId]: progress };
    if (change.checkedIngredientIds && rawRecipe) {
      const sharedIds = new Set(rawRecipe.ingredientGroups.flatMap((group) => group.items.map((item) => item.id)));
      const selectedShared = updated.checkedIngredientIds.filter((item) => sharedIds.has(item));
      for (const [methodId, methodProgressItem] of Object.entries(methodProgress)) {
        if (methodId === selectedMethodId) continue;
        methodProgress[methodId] = { ...methodProgressItem, checkedIngredientIds: [...new Set([...methodProgressItem.checkedIngredientIds.filter((item) => !sharedIds.has(item)), ...selectedShared])] };
      }
    }
    const nextMethodState: MethodState = { ...methodState, methodProgress };
    setSession(updated); setMethodState(nextMethodState);
    persist(updated, nextMethodState);
  }, [methodState, persist, rawRecipe, selectedMethodId, session]);

  const selectMethod = (nextMethodId: string) => {
    if (!record || !recipe || !methodState || !session || nextMethodId === selectedMethodId) return;
    const next = methods.find((method) => method.id === nextMethodId);
    if (!next) return;
    Alert.alert('Switch cooking method?', `Your progress for ${rawRecipe?.selectedMethod?.name || methods.find((item) => item.id === selectedMethodId)?.name} is saved. Switch to ${next.name}?`, [
      { text: 'Keep current method', style: 'cancel' },
      { text: 'Switch method', onPress: () => {
        const nextProgress = methodState.methodProgress[nextMethodId] || { activeStepId: '', checkedIngredientIds: [] };
        const projected = projectRecipeMethod(record.payload.recipe as RecipeWithMethods, nextMethodId) as Recipe;
        const nextStepIds = (projected.instructionGroups || []).flatMap((group) => group.steps.map((step) => step.id));
        const updatedProgress = { ...methodState.methodProgress, [nextMethodId]: { activeStepId: nextProgress.activeStepId || nextStepIds[0] || '', checkedIngredientIds: nextProgress.checkedIngredientIds } };
        const updatedState = { ...methodState, methodProgress: updatedProgress, selectedMethodId: nextMethodId };
        const nextSession = { ...session, selectedMethodId: nextMethodId, activeStepId: updatedProgress[nextMethodId].activeStepId, checkedIngredientIds: updatedProgress[nextMethodId].checkedIngredientIds };
        setMethodState(updatedState); setSession(nextSession);
        persist(nextSession, updatedState);
      } },
    ]);
  };

  const moveToStep = (step: RecipeStep) => {
    updateProgress({ activeStepId: step.id });
    const y = offsetForStep(step.id);
    if (typeof y === 'number') scrollRef.current?.scrollTo({ y: Math.max(0, y - 120), animated: true });
  };

  if (loading) return <Page title="Cooking session" description="Loading your saved cooking progress."><AppState kind="loading" title="Opening session" description="Reading the current recipe and device-local progress." /></Page>;
  if (error || !record || !recipe || !session || !methodState) return <Page title="Session unavailable" description="The recipe could not be loaded for this cooking session."><AppState kind="error" title="Session unavailable" description={error || 'This recipe is unavailable.'} actionLabel="Try again" onAction={retryLoading} /><Pressable accessibilityRole="button" onPress={goBack}><Text style={{ color: colors.action, fontWeight: '700' }}>Back to sessions</Text></Pressable></Page>;

  const ingredientItems = recipe.ingredientGroups.flatMap((group) => group.items);
  const activeStep = allSteps[currentStepIndex];
  const timerSuggestions = allSteps.flatMap((step) => (step.timerSuggestions || []).map((suggestion) => ({ ...suggestion, stepId: step.id, stepText: step.text })));
  const changeStep = (nextIndex: number) => { const step = allSteps[nextIndex]; if (step) moveToStep(step); };
  return <Page title={recipe.title} description={`${recipe.selectedMethod?.name || 'Cooking session'} · saved on this device`} scrollViewRef={scrollRef} onScroll={(event) => setCurrentScrollY(event.nativeEvent.contentOffset.y)} header={
    <View style={styles.sessionHeader}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back to sessions" onPress={goBack} style={[styles.headerIconButton, { backgroundColor: colors.surface, borderColor: colors.divider }]}><Text style={[styles.headerIcon, { color: colors.action }]}>‹</Text></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Session settings" accessibilityHint="Opens screen wake settings" onPress={() => setSettingsOpen(true)} style={[styles.headerIconButton, { backgroundColor: colors.surface, borderColor: colors.divider }]}><Text style={[styles.headerIcon, { color: colors.action }]}>⋯</Text></Pressable>
    </View>
  } stickyHeader={
    <View testID="cook-controls-toolbar" style={[styles.toolbar, { backgroundColor: colors.page, borderColor: colors.divider }]}>
      <Pressable testID="cook-ingredients-control" accessibilityRole="button" accessibilityLabel={`Ingredients ${session.checkedIngredientIds.length} of ${ingredientItems.length} checked`} accessibilityHint="Opens the ingredient checklist" onPress={() => setIngredientsOpen(true)} style={[styles.toolbarIconButton, { backgroundColor: colors.surface, borderColor: colors.divider }]}><Text accessibilityElementsHidden style={[styles.toolbarGlyph, { color: colors.action }]}>☷</Text><Text style={[styles.toolbarBadge, { color: colors.action }]}>{session.checkedIngredientIds.length}/{ingredientItems.length}</Text></Pressable>
      <Pressable testID="cook-previous-control" accessibilityRole="button" accessibilityLabel="Previous step" disabled={currentStepIndex === 0} onPress={() => changeStep(currentStepIndex - 1)} style={[styles.toolbarIconButton, { backgroundColor: colors.surface, borderColor: colors.divider, opacity: currentStepIndex === 0 ? 0.45 : 1 }]}><Text accessibilityElementsHidden style={[styles.toolbarArrow, { color: colors.action }]}>←</Text></Pressable>
      <Pressable testID="cook-step-counter" accessibilityRole="button" accessibilityLabel={`Return to active step ${currentStepIndex + 1} of ${allSteps.length}${currentStepOffscreen ? ', currently off screen' : ''}`} accessibilityHint="Scrolls to the selected cooking step" onPress={() => activeStep && moveToStep(activeStep)} style={[styles.toolbarCounterButton, { backgroundColor: colors.surface, borderColor: colors.action }]}><Text style={[styles.toolbarCounter, { color: colors.action }]}>{currentStepIndex + 1} / {allSteps.length}</Text></Pressable>
      <Pressable testID="cook-next-control" accessibilityRole="button" accessibilityLabel="Next step" disabled={currentStepIndex >= allSteps.length - 1} onPress={() => changeStep(currentStepIndex + 1)} style={[styles.toolbarIconButton, { backgroundColor: colors.surface, borderColor: colors.divider, opacity: currentStepIndex >= allSteps.length - 1 ? 0.45 : 1 }]}><Text accessibilityElementsHidden style={[styles.toolbarArrow, { color: colors.action }]}>→</Text></Pressable>
      <Pressable testID="cook-timers-control" accessibilityRole="button" accessibilityLabel={`Timers${runningTimerCount ? `, ${runningTimerCount} running` : ''}`} accessibilityHint="Opens step timer suggestions" onPress={() => setTimersOpen(true)} style={[styles.toolbarIconButton, { backgroundColor: colors.surface, borderColor: colors.divider }]}><Text accessibilityElementsHidden style={[styles.toolbarGlyph, { color: colors.action }]}>◷</Text>{runningTimerCount > 0 && <Text style={[styles.toolbarBadge, { color: colors.action }]}>{runningTimerCount}</Text>}</Pressable>
    </View>
  }>
    {keepAwake.error ? <AppState kind="disconnected" title="Screen wake control unavailable" description={keepAwake.error} /> : null}
    {timerError ? <AppState kind="error" title="Timer not started" description={timerError} /> : null}
    {!storageReadable ? <AppState kind="error" title="Saved progress could not be read" description="Existing session or method progress is protected. No cooking changes will be written until device storage can be read again." actionLabel="Retry loading progress" onAction={retryLoading} /> : !storageAvailable && <AppState kind="error" title="Progress may not be saved" description="Device storage is unavailable. You can keep cooking in this view, but changes may be lost if it closes." actionLabel="Retry saving progress" onAction={() => persist(session, methodState)} />}
    {methodNotice ? <AppState kind="empty" title="Cooking method updated" description={methodNotice} /> : null}
    {methods.length > 1 && <View style={styles.group}><Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>Cooking method</Text><View style={styles.choices}>{methods.map((method) => <Pressable key={method.id} accessibilityRole="radio" accessibilityState={{ checked: method.id === selectedMethodId }} onPress={() => selectMethod(method.id)} style={[styles.choice, { backgroundColor: method.id === selectedMethodId ? colors.action : colors.surface, borderColor: method.id === selectedMethodId ? colors.action : colors.divider }]}><Text style={{ color: method.id === selectedMethodId ? colors.onAction : colors.ink, fontWeight: '600' }}>{method.name}</Text></Pressable>)}</View></View>}
    {hasScalableYield(servings) && <View style={styles.group}><Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>Servings</Text><View style={styles.servings}><TextInput accessibilityLabel="Servings" keyboardType="decimal-pad" value={targetServings} onChangeText={(value) => updateProgress({ targetServings: value })} style={[styles.servingInput, { color: colors.ink, borderColor: colors.divider, backgroundColor: colors.surface }]} />{[0.5, 2, 3].map((factor) => <Pressable key={factor} accessibilityRole="button" accessibilityLabel={factor === 0.5 ? 'Scale servings by half' : `Scale servings by ${factor}`} onPress={() => { const value = multiplyTargetInput(targetServings, factor === 0.5 ? 1 : factor, factor === 0.5 ? 2 : 1); if (value) updateProgress({ targetServings: value }); }} style={[styles.smallButton, { borderColor: colors.divider }]}><Text style={{ color: colors.action, fontWeight: '700' }}>{factor === 0.5 ? '½×' : `${factor}×`}</Text></Pressable>)}</View><Text style={{ color: colors.muted }}>Scaling uses the shared recipe quantity rules. Measurement display: {displayMode}.</Text></View>}
    <View style={styles.group}><Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>Ingredients</Text>{recipe.ingredientGroups.map((group, groupIndex) => <View key={`ingredient-group-${groupIndex}`} style={styles.group}><Text style={[styles.groupTitle, { color: colors.ink }]}>{group.name || `Ingredients ${groupIndex + 1}`}</Text>{group.items.map((item: Ingredient) => <Text key={item.id} style={[styles.body, { color: colors.ink }]}>{formatIngredient(item, scale, displayMode, unitPreferences)}{item.preparation ? `, ${item.preparation}` : ''}{item.optional ? ' (optional)' : ''}</Text>)}</View>)}</View>
    <View testID="instructions-section" style={styles.group} onLayout={(event) => { setInstructionTop(event.nativeEvent.layout.y); }}><Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>Instructions</Text>{(recipe.instructionGroups || []).map((group, groupIndex) => <View key={`group-${groupIndex}`} testID={`instruction-group-${groupIndex}`} style={styles.group} onLayout={(event) => { const top = event.nativeEvent.layout.y; setGroupTops((previous) => previous[groupIndex] === top ? previous : { ...previous, [groupIndex]: top }); }}>{/* Step layout is local to this group. Keep the full content offset for ScrollView.scrollTo. */}<Text style={[styles.groupTitle, { color: colors.ink }]}>{group.name || `Method ${groupIndex + 1}`}</Text>{group.steps.map((step: RecipeStep, stepIndex: number) => <View key={step.id} testID={`cook-step-${step.id}`} onLayout={(event) => { const local = event.nativeEvent.layout.y; setStepOffsets((previous) => previous[step.id]?.local === local && previous[step.id]?.groupIndex === groupIndex ? previous : { ...previous, [step.id]: { groupIndex, local } }); }}><Pressable accessibilityRole="button" accessibilityLabel={`Step ${stepIndex + 1}: ${step.text}`} accessibilityState={{ selected: step.id === session.activeStepId }} onPress={() => moveToStep(step)} style={[styles.step, { backgroundColor: step.id === session.activeStepId ? colors.surface : colors.page, borderColor: step.id === session.activeStepId ? colors.action : colors.divider }]}><View style={[styles.stepNumber, { backgroundColor: step.id === session.activeStepId ? colors.action : colors.divider }]}><Text style={{ color: step.id === session.activeStepId ? colors.onAction : colors.ink, fontWeight: '700' }}>{stepIndex + 1}</Text></View><View style={{ flex: 1, gap: 8 }}><Text style={[styles.body, { color: colors.ink }]}>{step.content?.length ? step.content.map((part) => part.kind === 'text' ? part.text : formatInlineQuantity(ingredientById.get(part.ingredientId), part, scale, displayMode, unitPreferences)).join('') : step.text}</Text>{step.duration?.display ? <Text style={{ color: colors.muted }}>Time: {step.duration.display}</Text> : null}{step.temperatures?.map((temperature, index) => <Text key={index} style={{ color: colors.muted }}>{temperature.display}</Text>)}{step.timerSuggestions?.map((suggestion) => <Text key={suggestion.id} style={{ color: colors.muted }}>Timer suggestion: {suggestion.label}</Text>)}</View></Pressable></View>)}</View>)}</View>
    {recipe.equipment?.length ? <View style={styles.group}><Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>Equipment</Text>{recipe.equipment.map((item, index) => <Text key={`${item}-${index}`} style={[styles.body, { color: colors.ink }]}>• {item}</Text>)}</View> : null}
    {recipe.notes?.length ? <View style={styles.group}><Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>Notes</Text>{recipe.notes.map((note, index) => <Text key={index} style={[styles.body, { color: colors.ink }]}>{note.text}</Text>)}</View> : null}
    <Pressable accessibilityRole="button" onPress={() => Alert.alert('Start this recipe over?', 'This resets this recipe’s checklist, servings, and progress for every method. Global timers are not changed.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Start over', style: 'destructive', onPress: () => {
      const freshProgress = Object.fromEntries(methods.map((method) => { const projected = projectRecipeMethod(record.payload.recipe as RecipeWithMethods, method.id) as Recipe; return [method.id, { activeStepId: projected.instructionGroups?.[0]?.steps[0]?.id || '', checkedIngredientIds: [] }]; }));
      const chosen = record.payload.recipe.defaultMethodId || methods[0]?.id || '';
      const projected = projectRecipeMethod(record.payload.recipe as RecipeWithMethods, chosen) as Recipe;
      const fresh: CookSession = { ...session, recipeRevision: record.revision, selectedMethodId: chosen, activeStepId: projected.instructionGroups?.[0]?.steps[0]?.id || '', checkedIngredientIds: [], targetServings: initialServingText(projected) };
      const freshState: MethodState = { version: 1, selectedMethodId: chosen, methodProgress: freshProgress };
      setSession(fresh); setMethodState(freshState);
      persist(fresh, freshState);
    } }])} style={[styles.reset, { borderColor: colors.divider }]}><Text style={{ color: colors.action, fontWeight: '700' }}>Start this recipe over</Text></Pressable>
    {ingredientsOpen && <Modal visible animationType="slide" onRequestClose={() => setIngredientsOpen(false)}><View style={[styles.modal, { backgroundColor: colors.page }]}><Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>Ingredient checklist</Text><Pressable accessibilityRole="button" onPress={() => setIngredientsOpen(false)} style={[styles.smallButton, { borderColor: colors.divider }]}><Text style={{ color: colors.action, fontWeight: '700' }}>Close checklist</Text></Pressable><ScrollView contentContainerStyle={styles.modalContent}>{recipe.ingredientGroups.map((group, groupIndex) => <View key={groupIndex} style={styles.group}><Text style={[styles.groupTitle, { color: colors.ink }]}>{group.name || `Ingredients ${groupIndex + 1}`}</Text>{group.items.map((item) => { const checked = session.checkedIngredientIds.includes(item.id); return <Pressable key={item.id} accessibilityRole="checkbox" accessibilityState={{ checked }} onPress={() => updateProgress({ checkedIngredientIds: checked ? session.checkedIngredientIds.filter((id) => id !== item.id) : [...session.checkedIngredientIds, item.id] })} style={[styles.checkRow, { borderColor: colors.divider, backgroundColor: colors.surface }]}><Text style={{ color: colors.action, fontSize: 18, fontWeight: '700' }}>{checked ? '☑' : '□'}</Text><Text style={[styles.body, { color: colors.ink }]}>{formatIngredient(item, scale, displayMode, unitPreferences)}</Text></Pressable>; })}</View>)}</ScrollView></View></Modal>}
    {timersOpen && <Modal visible animationType="slide" onRequestClose={() => setTimersOpen(false)}><View style={[styles.modal, { backgroundColor: colors.page }]}><Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>Step timers</Text><Pressable accessibilityRole="button" onPress={() => setTimersOpen(false)} style={[styles.smallButton, { borderColor: colors.divider }]}><Text style={{ color: colors.action, fontWeight: '700' }}>Close timers</Text></Pressable><Pressable accessibilityRole="button" onPress={() => { setTimersOpen(false); router.push('/(tabs)/timers'); }} style={[styles.smallButton, { borderColor: colors.divider }]}><Text style={{ color: colors.action, fontWeight: '700' }}>Manage all timers</Text></Pressable>{timerSuggestions.length ? timerSuggestions.map((suggestion) => <View key={suggestion.id} style={[styles.timerCard, { backgroundColor: colors.surface, borderColor: colors.divider }]}><Text style={[styles.groupTitle, { color: colors.ink }]}>{suggestion.label}</Text><Text style={{ color: colors.muted }}>{Math.floor(suggestion.seconds / 60) ? `${Math.floor(suggestion.seconds / 60)} min ` : ''}{suggestion.seconds % 60 ? `${suggestion.seconds % 60} sec` : ''} · {suggestion.stepText}</Text><Pressable accessibilityRole="button" accessibilityLabel={`Start ${suggestion.label} timer`} onPress={async () => { const error = await startTimer({ label: suggestion.label, seconds: suggestion.seconds, sourceKey: `${id}:${suggestion.stepId}:${suggestion.id}`, association: { recipeId: id, recipeTitle: recipe.title, stepId: suggestion.stepId, stepLabel: suggestion.stepText } }); if (error) setTimerError(error); else { setTimerError(''); setTimersOpen(false); router.push('/(tabs)/timers'); } }} style={[styles.smallButton, { borderColor: colors.divider }]}><Text style={{ color: colors.action, fontWeight: '700' }}>Start timer</Text></Pressable></View>) : <AppState kind="empty" title="No timer suggestions" description="This recipe has no step-specific timers. You can start a manual timer from the Timers tab." />}</View></Modal>}
    {settingsOpen && <Modal visible transparent animationType="fade" onRequestClose={() => setSettingsOpen(false)}><View style={styles.settingsBackdrop}><View accessibilityViewIsModal style={[styles.settingsPanel, { backgroundColor: colors.surface, borderColor: colors.divider }]}><View style={styles.settingsHeadingRow}><Text accessibilityRole="header" style={[styles.heading, { color: colors.ink }]}>Session settings</Text><Pressable accessibilityRole="button" accessibilityLabel="Close session settings" onPress={() => setSettingsOpen(false)} style={[styles.smallButton, { borderColor: colors.divider }]}><Text style={{ color: colors.action, fontWeight: '700' }}>Close</Text></Pressable></View><Pressable testID="keep-awake-setting-switch" accessibilityRole="switch" accessibilityLabel="Keep screen awake" accessibilityState={{ checked: keepAwakeEnabled }} onPress={() => setKeepAwakeEnabled((value) => !value)} style={[styles.keepAwakeSetting, { borderColor: colors.divider, backgroundColor: colors.page }]}><Text style={{ color: colors.ink, fontSize: 16, fontWeight: '700' }}>{keepAwakeEnabled ? 'Screen awake' : 'Keep screen awake'}</Text><Text style={{ color: colors.muted }}>{keepAwakeEnabled ? (keepAwake.active ? 'Active for this cooking session' : 'Waiting for the screen to become active') : 'The display can sleep normally'}</Text>{keepAwake.error ? <Text style={{ color: colors.error }}>{keepAwake.error}</Text> : null}</Pressable></View></View></Modal>}
  </Page>;
}

const styles = StyleSheet.create({
  sessionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 }, headerIconButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 12 }, headerIcon: { fontSize: 32, lineHeight: 36, fontWeight: '600' },
  toolbar: { flexDirection: 'row', flexWrap: 'nowrap', alignItems: 'center', justifyContent: 'space-between', gap: 4, borderBottomWidth: 1, paddingBottom: 6 }, toolbarIconButton: { position: 'relative', flexGrow: 0, flexShrink: 1, flexBasis: 44, minWidth: 38, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 9, borderWidth: 1 }, toolbarGlyph: { fontSize: 23, lineHeight: 26 }, toolbarArrow: { fontSize: 28, lineHeight: 32, fontWeight: '500' }, toolbarBadge: { position: 'absolute', right: 1, bottom: 1, fontSize: 10, lineHeight: 12, fontWeight: '700', fontVariant: ['tabular-nums'] }, toolbarCounterButton: { flexGrow: 1, flexShrink: 1, flexBasis: 62, minWidth: 46, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 9, paddingHorizontal: 2 }, toolbarCounter: { fontSize: 16, fontWeight: '700', fontVariant: ['tabular-nums'] },
  smallButton: { minHeight: 42, justifyContent: 'center', paddingHorizontal: 10, borderWidth: 1, borderRadius: 9 },
  settingsBackdrop: { flex: 1, justifyContent: 'flex-start', alignItems: 'flex-end', paddingTop: 12, paddingHorizontal: 16, backgroundColor: 'rgba(0,0,0,0.18)' }, settingsPanel: { width: '100%', maxWidth: 420, borderWidth: 1, borderRadius: 16, padding: 18, gap: 16, elevation: 8 }, settingsHeadingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }, keepAwakeSetting: { minHeight: 72, justifyContent: 'center', gap: 5, borderWidth: 1, borderRadius: 12, padding: 14 },
  group: { gap: 12 }, heading: { fontSize: 21, fontWeight: '700' }, groupTitle: { fontSize: 17, fontWeight: '700' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, choice: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 10, borderWidth: 1 }, servings: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }, servingInput: { minWidth: 82, minHeight: 44, borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, fontSize: 16 },
  body: { fontSize: 16, lineHeight: 24 }, step: { flexDirection: 'row', gap: 12, borderWidth: 1, borderRadius: 12, padding: 14 }, stepNumber: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }, reset: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderWidth: 1, borderRadius: 9 },
  modal: { flex: 1, paddingTop: 56, paddingHorizontal: 22, gap: 12 }, modalContent: { paddingBottom: 30, gap: 18 }, checkRow: { minHeight: 52, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }, timerCard: { padding: 14, gap: 6, borderWidth: 1, borderRadius: 12 },
});
