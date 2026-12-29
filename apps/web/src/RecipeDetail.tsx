import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatIngredient, formatInlineQuantity, formatTargetInput, hasScalableYield, identityScale, multiplyTargetInput, servingScale, type DisplayMode, type Ingredient, type UnitPreferences } from '@mise/core/quantity';
import { CookMode } from './CookMode';
import { createDefaultCookSession, loadCookSession, saveCookSession, type CookSession, type CookSessionInput } from './cookSession';
import { projectRecipeMethod, recipeMethods, type RecipeWithMethods } from '@mise/core/recipe-projection';

type StepContent = { kind: 'text'; text: string } | { kind: 'ingredient_quantity'; id: string; ingredientId: string; original: string; quantity: { kind: 'full' | 'fraction'; value?: { n: number; d: number } } };
type Step = { id: string; text: string; content?: StepContent[]; duration?: { display: string }; temperatures?: { display: string }[]; timerSuggestions?: { id: string; label: string; seconds: number }[] };
type Recipe = { title: string; description?: string; yield?: { display: string; measurement?: Ingredient['measurement'] }; times?: Record<string, { display: string }>; methodTimes?: Record<string, { display: string }>; selectedMethod?: { id: string; name: string }; equipment?: string[]; ingredientGroups: { name?: string; items: Ingredient[] }[]; instructionGroups?: { name?: string; steps: Step[] }[]; instructionSequence?: RecipeWithMethods['instructionSequence']; defaultMethodId?: string; notes?: { kind: string; text: string }[]; tags?: string[]; category?: string; cuisine?: string; photos?: unknown[] };
type RecordResponse = { id: string; revision: number; payload: { recipe: Recipe; provenance?: Record<string, string> } };
type MethodSession = { activeStepId: string; checkedIngredientIds: string[] };
type MethodSessionStore = { version: 1; methodProgress: Record<string, MethodSession>; selectedMethodId?: string };
function methodStorageKey(recipeId: string) { return `mise.cookMethods.v1.${encodeURIComponent(recipeId)}`; }

function sessionInput(record: RecordResponse): CookSessionInput {
  const rawRecipe = record.payload.recipe;
  const recipe = projectRecipeMethod(rawRecipe as RecipeWithMethods, rawRecipe.defaultMethodId) as Recipe;
  const servings = recipe.yield?.measurement;
  const defaultTargetServings = hasScalableYield(servings) && servings?.quantity?.kind === 'exact'
    ? formatTargetInput(servings.quantity.value)
    : '';
  return {
    recipeId: record.id,
    recipeRevision: record.revision,
    stepIds: (recipe.instructionGroups || []).flatMap(group => group.steps.map(step => step.id)),
    ingredientIds: recipe.ingredientGroups.flatMap(group => group.items.map(item => item.id)),
    servings,
    defaultTargetServings,
  };
}

function IngredientLine({ item, display }: { item: Ingredient; display: string }) {
  return <li><span className="ingredient-quantity">{display}</span>{item.preparation && <span className="ingredient-preparation">{item.preparation}</span>}{item.optional && <span className="optional-label">optional</span>}</li>;
}

function readDisplayMode(): DisplayMode {
  try { const value = localStorage.getItem('mise.measurementDisplay'); return value === 'original' || value === 'metric' || value === 'us' || value === 'preferred' ? value : 'preferred'; }
  catch { return 'preferred'; }
}
function readUnitPreferences(): UnitPreferences {
  try {
    const value = JSON.parse(localStorage.getItem('mise.preferredUnits') || '{}') as Partial<UnitPreferences>;
    return { mass: value.mass === 'us' ? 'us' : 'metric', volume: value.volume === 'metric' ? 'metric' : 'us' };
  } catch { return { mass: 'metric', volume: 'us' }; }
}

export function RecipeDetail({ id, onBack, onEdit, onDuplicate, favorite, favoriteError, onToggleFavorite }: { id: string; onBack: () => void; onEdit: () => void; onDuplicate: () => void; favorite: boolean; favoriteError: string; onToggleFavorite: () => void }) {
  const [record, setRecord] = useState<RecordResponse | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const overflow = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (restoreFocus = false) => {
      const menu = overflow.current;
      if (!menu?.open) return;
      menu.open = false;
      if (restoreFocus) menu.querySelector<HTMLElement>('summary')?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (!overflow.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      const menu = overflow.current;
      if (!menu?.open) return;
      if (event.key === 'Escape') { event.preventDefault(); close(true); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const items = Array.from(menu.querySelectorAll<HTMLElement>('.detail-overflow-menu button, .detail-overflow-menu a'));
        const index = items.indexOf(document.activeElement as HTMLElement);
        const next = event.key === 'ArrowDown' ? (index + 1) % items.length : (index <= 0 ? items.length - 1 : index - 1);
        items[next]?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey); };
  }, []);
  const [tab, setTab] = useState<'ingredients' | 'instructions'>('ingredients');
  const [optionsExpanded, setOptionsExpanded] = useState(false);
  const [displayMode, setDisplayMode] = useState<DisplayMode>(readDisplayMode);
  const [unitPreferences, setUnitPreferences] = useState<UnitPreferences>(readUnitPreferences);
  const [cookSession, setCookSession] = useState<CookSession | null>(null);
  const [cookStorageAvailable, setCookStorageAvailable] = useState(true);
  const [isCooking, setIsCooking] = useState(false);
  const [selectedMethodId, setSelectedMethodId] = useState('');
  const [methodProgress, setMethodProgress] = useState<Record<string, MethodSession>>({});
  const ingredientScroll = useRef(0);
  const instructionScroll = useRef(0);
  const documentScroll = useRef<number | null>(null);
  const recipe = record?.payload.recipe;
  const methods = recipe ? recipeMethods(recipe as RecipeWithMethods) : [];
  const methodId = selectedMethodId || recipe?.defaultMethodId || methods[0]?.id;
  const effectiveRecipe = recipe ? projectRecipeMethod(recipe as RecipeWithMethods, methodId) as Recipe : null;
  const servings = recipe?.yield?.measurement;
  const baseSession = record?.id === id && cookSession?.recipeId === id && cookSession.recipeRevision === record.revision ? cookSession : null;
  const currentSession = baseSession ? { ...baseSession, ...(methodId ? methodProgress[methodId] : {}) } : null;
  const defaultTargetServings = hasScalableYield(servings) && servings?.quantity?.kind === 'exact' ? formatTargetInput(servings.quantity.value) : '';
  const targetServings = currentSession?.targetServings ?? defaultTargetServings;
  const hasNumericYield = hasScalableYield(servings);
  const scaling = servingScale(servings, targetServings);
  const displayScale = scaling || identityScale();
  const isAdjusted = !!scaling && (scaling.n !== scaling.d);
  useEffect(() => {
    let active = true;
    setRecord(null);
    setError('');
    setCookSession(null);
    fetch(`/api/recipes/${encodeURIComponent(id)}`, { cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error(response.status === 404 ? 'This recipe was not found.' : 'The recipe could not be loaded. Check the local service and try again.');
      return response.json() as Promise<RecordResponse>;
    }).then(value => {
      if (!active) return;
      const loaded = loadCookSession(sessionInput(value));
      const raw = value.payload.recipe;
      const availableMethods = recipeMethods(raw as RecipeWithMethods);
      let stored: MethodSessionStore | null = null;
      try { stored = JSON.parse(localStorage.getItem(methodStorageKey(value.id)) || 'null') as MethodSessionStore | null; } catch { stored = null; }
      const validStored = stored?.version === 1 && stored.methodProgress && typeof stored.methodProgress === 'object' ? stored.methodProgress : {};
      const nextMethodId = availableMethods.some(method => method.id === stored?.selectedMethodId) ? stored!.selectedMethodId! : raw.defaultMethodId || '';
      const progress: Record<string, MethodSession> = {};
      for (const method of availableMethods) {
        const projected = projectRecipeMethod(raw as RecipeWithMethods, method.id) as Recipe;
        const stepIds = new Set((projected.instructionGroups || []).flatMap(group => group.steps.map(step => step.id)));
        const ingredientIds = new Set(projected.ingredientGroups.flatMap(group => group.items.map(item => item.id)));
        const saved = validStored[method.id];
        progress[method.id] = { activeStepId: saved && stepIds.has(saved.activeStepId) ? saved.activeStepId : projected.instructionGroups?.[0]?.steps[0]?.id || '', checkedIngredientIds: saved && Array.isArray(saved.checkedIngredientIds) ? [...new Set(saved.checkedIngredientIds.filter(item => typeof item === 'string' && ingredientIds.has(item)))] : [] };
      }
      if (nextMethodId && progress[nextMethodId]) {
        const defaultSteps = new Set((projectRecipeMethod(raw as RecipeWithMethods, nextMethodId) as Recipe).instructionGroups?.flatMap(group => group.steps.map(step => step.id)) || []);
        const saved = validStored[nextMethodId];
        const hasValidMethodProgress = !!saved && defaultSteps.has(saved.activeStepId);
        if (!hasValidMethodProgress) {
          if (defaultSteps.has(loaded.session.activeStepId)) progress[nextMethodId].activeStepId = loaded.session.activeStepId;
          progress[nextMethodId].checkedIngredientIds = [...new Set([...progress[nextMethodId].checkedIngredientIds, ...loaded.session.checkedIngredientIds])];
        }
      }
      setSelectedMethodId(nextMethodId);
      setMethodProgress(progress);
      if (availableMethods.length) { try { localStorage.setItem(methodStorageKey(value.id), JSON.stringify({version:1,methodProgress:progress,selectedMethodId:nextMethodId})); } catch { /* Progress remains available for this view. */ } }
      setCookSession(loaded.session);
      setCookStorageAvailable(loaded.storageAvailable);
      setRecord(value);
    }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'The recipe could not be loaded.'); });
    return () => { active = false; };
  }, [id]);
  useLayoutEffect(() => {
    const panel = document.querySelector<HTMLElement>(tab === 'ingredients' ? '.detail-ingredients .detail-mobile-panel' : '.detail-instructions .detail-mobile-panel');
    if (panel) panel.scrollTop = tab === 'ingredients' ? ingredientScroll.current : instructionScroll.current;
    if (documentScroll.current !== null) {
      const position = documentScroll.current;
      documentScroll.current = null;
      requestAnimationFrame(() => window.scrollTo(0, position));
    }
  }, [tab]);
  function switchTab(next: 'ingredients' | 'instructions') {
    if (documentScroll.current === null) documentScroll.current = window.scrollY;
    const current = document.querySelector<HTMLElement>(tab === 'ingredients' ? '.detail-ingredients .detail-mobile-panel' : '.detail-instructions .detail-mobile-panel');
    if (current) {
      if (tab === 'ingredients') ingredientScroll.current = current.scrollTop;
      else instructionScroll.current = current.scrollTop;
    }
    setTab(next);
  }
  async function deleteRecipe() {
    if (!record || deleting) return;
    setDeleting(true); setActionError('');
    try {
      const response = await fetch(`/api/recipes/${encodeURIComponent(id)}`, { method: 'DELETE', cache: 'no-store', headers: { 'If-Match': `"${record.revision}"` } });
      if (response.status === 409) throw new Error('This recipe changed since you opened it. Reload the page and review it before deleting.');
      if (response.status === 404) throw new Error('This recipe no longer exists. Return to the cookbook to refresh.');
      if (!response.ok) throw new Error('The recipe could not be deleted. Please try again.');
      dialog.current?.close(); onBack();
    } catch (reason) { setActionError(reason instanceof Error ? reason.message : 'The recipe could not be deleted.'); }
    finally { setDeleting(false); }
  }
  function updateDisplayMode(value: DisplayMode) {
    setDisplayMode(value);
    try { localStorage.setItem('mise.measurementDisplay', value); } catch { /* The selection remains active in this view. */ }
  }
  function updatePreference(dimension: keyof UnitPreferences, value: UnitPreferences[keyof UnitPreferences]) {
    const next = { ...unitPreferences, [dimension]: value } as UnitPreferences;
    setUnitPreferences(next);
    try { localStorage.setItem('mise.preferredUnits', JSON.stringify(next)); } catch { /* The selection remains active in this view. */ }
  }
  function selectReaderMethod(nextId: string) {
    setSelectedMethodId(nextId);
    if (!record || !methods.some(method => method.id === nextId)) return;
    try { localStorage.setItem(methodStorageKey(record.id), JSON.stringify({version:1,methodProgress,selectedMethodId:nextId})); } catch { /* The selection remains active in this view. */ }
  }
  function updateCookSession(change: Partial<Pick<CookSession, 'activeStepId' | 'checkedIngredientIds' | 'targetServings'>>) {
    if (!currentSession) return;
    const next = { ...currentSession, ...change };
    setCookSession(next);
    setCookStorageAvailable(saveCookSession(next));
    if (methodId && recipe) {
      const sharedIds = new Set(recipe.ingredientGroups.flatMap(group => group.items.map(item => item.id)));
      const selectedShared = change.checkedIngredientIds ? change.checkedIngredientIds.filter(item => sharedIds.has(item)) : currentSession.checkedIngredientIds.filter(item => sharedIds.has(item));
      const updated = { ...methodProgress, [methodId]: { activeStepId: change.activeStepId ?? currentSession.activeStepId, checkedIngredientIds: change.checkedIngredientIds ?? currentSession.checkedIngredientIds } };
      if (change.checkedIngredientIds) for (const [id, progress] of Object.entries(updated)) updated[id] = { ...progress, checkedIngredientIds: [...new Set([...progress.checkedIngredientIds.filter(item => !sharedIds.has(item)), ...selectedShared])] };
      setMethodProgress(updated);
      try { localStorage.setItem(methodStorageKey(record!.id), JSON.stringify({version:1,methodProgress:updated,selectedMethodId:methodId})); } catch { /* Progress remains available for this view. */ }
    }
  }
  function switchMethod(nextId: string) {
    if (!record || !recipe || !baseSession) return;
    const projected = projectRecipeMethod(recipe as RecipeWithMethods, nextId) as Recipe;
    const prior = methodProgress[nextId] || { activeStepId: projected.instructionGroups?.[0]?.steps[0]?.id || '', checkedIngredientIds: [] };
    const next = { ...baseSession, activeStepId: prior.activeStepId, checkedIngredientIds: prior.checkedIngredientIds };
    setSelectedMethodId(nextId);
    setCookSession(next);
    setCookStorageAvailable(saveCookSession(next));
    const updated = { ...methodProgress, [nextId]: prior };
    setMethodProgress(updated);
    try { localStorage.setItem(methodStorageKey(record.id), JSON.stringify({version:1,methodProgress:updated,selectedMethodId:nextId})); } catch { /* Progress remains available for this view. */ }
  }
  function startCookSessionOver() {
    if (!record || record.id !== id) return;
    const next = createDefaultCookSession(sessionInput(record));
    setCookSession(next);
    setCookStorageAvailable(saveCookSession(next));
    if (recipe && methods.length) {
      const progress: Record<string, MethodSession> = {};
      for (const method of methods) { const projected = projectRecipeMethod(recipe as RecipeWithMethods, method.id) as Recipe; progress[method.id] = {activeStepId:projected.instructionGroups?.[0]?.steps[0]?.id || '',checkedIngredientIds:[]}; }
      const defaultId = recipe.defaultMethodId || methods[0].id;
      setSelectedMethodId(defaultId); setMethodProgress(progress);
      try { localStorage.setItem(methodStorageKey(record.id), JSON.stringify({version:1,methodProgress:progress,selectedMethodId:defaultId})); } catch { /* Progress remains available for this view. */ }
    }
  }
  function multiplyServings(multiplier: number) {
    const numerator = multiplier === 0.5 ? 1 : multiplier;
    const denominator = multiplier === 0.5 ? 2 : 1;
    const next = multiplyTargetInput(targetServings, numerator, denominator);
    if (next) updateCookSession({ targetServings: next });
  }
  if (error) return <section className="detail-message" role="alert"><h2>Recipe unavailable</h2><p>{error}</p><button className="secondary" onClick={onBack}>Back to cookbook</button></section>;
  if (!recipe) return <section className="detail-message" aria-live="polite"><p className="eyebrow">RECIPE</p><h2>Loading recipe…</h2></section>;
  const viewRecipe = effectiveRecipe || recipe;
  const ingredientById = new Map(viewRecipe.ingredientGroups.flatMap(group => group.items.map(item => [item.id, item] as const)));
  const ingredientContent = <div className="detail-groups detail-mobile-panel" tabIndex={0}>{viewRecipe.ingredientGroups.map((group, index) => <section className="detail-group" key={`ingredient-${index}`}><h3>{group.name || `Ingredients ${viewRecipe.ingredientGroups.length > 1 ? index + 1 : ''}`}</h3><ul className="ingredient-list">{group.items.map(item => <IngredientLine item={item} display={formatIngredient(item, displayScale, displayMode, unitPreferences)} key={item.id} />)}</ul></section>)}</div>;
  const servingInputInvalid = hasNumericYield && !scaling;
  const canMultiplyServings = (numerator: number, denominator: number) => !!scaling && multiplyTargetInput(targetServings, numerator, denominator) !== null;
  const recipeFacts = [
    ...(recipe.yield?.display ? [{ label: 'Yield', display: recipe.yield.display }] : []),
    ...Object.entries(recipe.times || {}).flatMap(([name, value]) => value?.display ? [{ label: name, display: value.display }] : []),
    ...Object.entries(viewRecipe.methodTimes || {}).flatMap(([name, value]) => value?.display ? [{ label: `${viewRecipe.selectedMethod?.name || 'Method'} ${name}`, display: value.display }] : []),
  ];
  const instructionContent = <div className="detail-groups detail-mobile-panel" tabIndex={0}>{(isAdjusted || displayMode !== 'original') && <p className="quantity-notice">Only linked instruction quantities adjust; amounts left in prose remain as written when servings or measurement units change.</p>}{viewRecipe.instructionGroups?.map((group, index) => <section className="detail-group" key={`steps-${index}`}><h3>{group.name || `Method ${viewRecipe.instructionGroups!.length > 1 ? index + 1 : ''}`}</h3><ol className="instruction-list">{group.steps.map(step => <li key={step.id}><span>{step.content?.length ? step.content.map((part, partIndex) => part.kind === 'text' ? part.text : <span className="ingredient-quantity" key={`${part.id}-${partIndex}`}>{formatInlineQuantity(ingredientById.get(part.ingredientId), part, displayScale, displayMode, unitPreferences)}</span>) : step.text}</span>{step.duration && <small>{step.duration.display}</small>}{step.temperatures?.map((temperature, i) => <small key={i}>{temperature.display}</small>)}</li>)}</ol></section>)}</div>;
  return <article className={isCooking ? 'recipe-detail recipe-detail-cooking' : 'recipe-detail'}>
    {!isCooking && <>
      <nav className="detail-mobile-toolbar" aria-label="Recipe actions">
        <button className="detail-toolbar-back" aria-label="Back to cookbook" onClick={onBack}>←</button>
        <div className="detail-toolbar-actions">
          <button className="detail-play-action" aria-label="Start or resume cooking" disabled={!currentSession} onClick={() => setIsCooking(true)}>▶</button>
          <button className="detail-icon-action" aria-label={favorite ? 'Remove favorite' : 'Add favorite'} aria-pressed={favorite} onClick={onToggleFavorite}>{favorite ? '★' : '☆'}</button>
          <button className="detail-icon-action" aria-label="Edit recipe" onClick={onEdit}>✎</button>
        <details ref={overflow} className="detail-overflow" onClick={event => { if ((event.target as HTMLElement).closest('.detail-overflow-menu button, .detail-overflow-menu a')) event.currentTarget.open = false; }}><summary aria-label="More recipe actions">⋮</summary><div className="detail-overflow-menu"><button onClick={() => window.print()}>Print recipe</button><button onClick={onDuplicate}>Duplicate</button><a href={`/api/recipes/${encodeURIComponent(id)}/export`}>Export JSON</a><button className="destructive" onClick={() => { setActionError(''); dialog.current?.showModal(); }}>Delete recipe</button></div></details>
        </div>
      </nav>
      <header className="recipe-detail-header"><div><p className="eyebrow">{recipe.category || 'RECIPE'}{recipe.cuisine ? ` · ${recipe.cuisine}` : ''}</p><h1>{recipe.title}</h1>{recipe.description && <p className="recipe-description">{recipe.description}</p>}
        {recipeFacts.length > 0 && <div className="recipe-facts">{recipeFacts.map(fact => <span key={`${fact.label}-${fact.display}`}><b>{fact.label}</b> {fact.display}</span>)}</div>}</div></header>
      <button className="detail-mobile-start" disabled={!currentSession} onClick={() => setIsCooking(true)}>Start cooking</button>
      <div className="detail-actions"><button aria-pressed={favorite} onClick={onToggleFavorite}>{favorite ? '★ Remove favorite' : '☆ Add favorite'}</button><button onClick={() => window.print()}>Print recipe</button><button onClick={onEdit}>Edit recipe</button><button className="secondary" onClick={onDuplicate}>Duplicate</button><a className="detail-export" href={`/api/recipes/${encodeURIComponent(id)}/export`}>Export JSON</a><button className="secondary" onClick={() => { setActionError(''); dialog.current?.showModal(); }}>Delete recipe</button><button className="secondary" disabled={!currentSession} onClick={() => setIsCooking(true)}>Start cooking</button></div>
      {favoriteError && <p role="alert">{favoriteError}</p>}
    </>}
    <section className={`detail-options ${optionsExpanded ? 'expanded' : ''}`} aria-label="Recipe options">
      <button type="button" className="detail-options-toggle" aria-expanded={optionsExpanded} onClick={() => setOptionsExpanded(value => !value)}><strong>Options</strong><span>{[viewRecipe.selectedMethod?.name, targetServings ? `${targetServings} servings` : null].filter(Boolean).join(' · ') || 'Cooking method and servings'}</span><span aria-hidden="true">{optionsExpanded ? '⌃' : '⌄'}</span></button>
      <div className="detail-options-content">
      {!isCooking && methods.length > 1 && <label className="method-selector">Cooking method<select aria-label="Cooking method" value={methodId} onChange={event => selectReaderMethod(event.target.value)}>{methods.map(method => <option key={method.id} value={method.id}>{method.name}{method.id === recipe.defaultMethodId ? ' (default)' : ''}</option>)}</select></label>}
      <section className="measurement-controls" aria-label="Serving and measurement controls">
      {hasNumericYield && <div className="serving-control"><label>Servings<input aria-label="Servings" type="text" inputMode="decimal" value={targetServings} aria-invalid={servingInputInvalid} onChange={event => updateCookSession({ targetServings: event.target.value })} /></label><div className="serving-multipliers" aria-label="Quick serving multipliers"><button type="button" className="secondary" onClick={() => multiplyServings(0.5)} disabled={!canMultiplyServings(1, 2)}>½×</button><button type="button" className="secondary" onClick={() => multiplyServings(2)} disabled={!canMultiplyServings(2, 1)}>2×</button><button type="button" className="secondary" onClick={() => multiplyServings(3)} disabled={!canMultiplyServings(3, 1)}>3×</button></div></div>}
      <label>Measurements<select value={displayMode} onChange={event => updateDisplayMode(event.target.value as DisplayMode)}><option value="original">Original</option><option value="metric">Metric</option><option value="us">US customary</option><option value="preferred">Preferred</option></select></label>
      {displayMode === 'preferred' && <div className="preferred-units"><label>Mass<select aria-label="Preferred mass units" value={unitPreferences.mass} onChange={event => updatePreference('mass', event.target.value as UnitPreferences['mass'])}><option value="metric">Metric (g, kg)</option><option value="us">US customary (oz, lb)</option></select></label><label>Volume<select aria-label="Preferred volume units" value={unitPreferences.volume} onChange={event => updatePreference('volume', event.target.value as UnitPreferences['volume'])}><option value="us">US customary (cups, spoons, fl oz)</option><option value="metric">Metric (ml, l)</option></select></label></div>}
      {!hasNumericYield && <p className="quantity-notice">Serving scaling is unavailable because this recipe does not have a numeric servings or portions yield. Measurement conversion remains available.</p>}
      {servingInputInvalid && <p className="quantity-notice">Enter a positive serving count (at least ⅛ and no more than 10,000), as a decimal or fraction. Measurements are shown at the recipe’s original quantity.</p>}
      </section>
      </div>
    </section>
    {!isCooking && <dialog ref={dialog} className="lifecycle-dialog" aria-labelledby="delete-title" onCancel={event => { if (deleting) event.preventDefault(); }}><h2 id="delete-title">Delete {recipe.title}?</h2><p>This permanently deletes the recipe. This cannot be undone.</p>{actionError && <p role="alert">{actionError}</p>}<div className="actions"><button className="secondary" autoFocus disabled={deleting} onClick={() => dialog.current?.close()}>Cancel</button><button disabled={deleting} onClick={deleteRecipe}>{deleting ? 'Deleting…' : 'Delete permanently'}</button></div></dialog>}
    {isCooking && currentSession ? <CookMode recipeId={id} recipe={{...viewRecipe, instructionGroups:viewRecipe.instructionGroups || []}} session={currentSession} storageAvailable={cookStorageAvailable} methodOptions={methods.map(method => ({id:method.id,name:method.name}))} selectedMethodId={methodId} onMethodChange={switchMethod} formatIngredient={item => formatIngredient(item, displayScale, displayMode, unitPreferences)} formatInline={reference => formatInlineQuantity(ingredientById.get(reference.ingredientId), reference, displayScale, displayMode, unitPreferences)} quantityNoticeVisible={isAdjusted || displayMode !== 'original'} onSessionChange={updateCookSession} onStartOver={startCookSessionOver} onExit={() => setIsCooking(false)} /> : <>
      {recipe.tags?.length ? <ul className="recipe-tags" aria-label="Tags">{recipe.tags.map(tag => <li key={tag}>{tag}</li>)}</ul> : null}
      <div className="detail-mobile-tabs" role="tablist" aria-label="Recipe sections"><button role="tab" aria-selected={tab === 'ingredients'} onPointerDown={() => { documentScroll.current = window.scrollY; }} onKeyDown={() => { documentScroll.current = window.scrollY; }} onClick={() => switchTab('ingredients')}>Ingredients</button><button role="tab" aria-selected={tab === 'instructions'} onPointerDown={() => { documentScroll.current = window.scrollY; }} onKeyDown={() => { documentScroll.current = window.scrollY; }} onClick={() => switchTab('instructions')}>Instructions</button></div>
      <div className="recipe-detail-columns"><section className={`detail-section detail-ingredients ${tab === 'ingredients' ? 'selected' : ''}`} aria-label="Ingredients"><h2>Ingredients</h2>{ingredientContent}</section><section className={`detail-section detail-instructions ${tab === 'instructions' ? 'selected' : ''}`} aria-label="Instructions"><h2>Instructions</h2>{instructionContent}</section></div>
      {viewRecipe.equipment?.length ? <section className="detail-notes"><h2>Equipment</h2><ul>{viewRecipe.equipment.map(item => <li key={item}>{item}</li>)}</ul></section> : null}
      {recipe.notes?.length ? <section className="detail-notes"><h2>Notes</h2>{recipe.notes.map((note, i) => <p key={i}>{note.text}</p>)}</section> : null}
      <details className="recipe-provenance"><summary>Source details</summary><dl>{Object.entries(record.payload.provenance || {}).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl></details>
    </>}
  </article>;
}
