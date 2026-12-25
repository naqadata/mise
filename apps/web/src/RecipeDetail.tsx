import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatIngredient, formatInlineQuantity, formatTargetInput, identityScale, multiplyTargetInput, servingScale, type DisplayMode, type Ingredient, type UnitPreferences } from './quantityDisplay';
import { CookMode } from './CookMode';
import { createDefaultCookSession, loadCookSession, saveCookSession, type CookSession, type CookSessionInput } from './cookSession';

type StepContent = { kind: 'text'; text: string } | { kind: 'ingredient_quantity'; id: string; ingredientId: string; original: string; quantity: { kind: 'full' | 'fraction'; value?: { n: number; d: number } } };
type Step = { id: string; text: string; content?: StepContent[]; duration?: { display: string }; temperatures?: { display: string }[]; timerSuggestions?: { id: string; label: string; seconds: number }[] };
type Recipe = { title: string; description?: string; yield?: { display: string; measurement?: Ingredient['measurement'] }; times?: Record<string, { display: string }>; equipment?: string[]; ingredientGroups: { name?: string; items: Ingredient[] }[]; instructionGroups: { name?: string; steps: Step[] }[]; notes?: { kind: string; text: string }[]; tags?: string[]; category?: string; cuisine?: string; photos?: unknown[] };
type RecordResponse = { id: string; revision: number; payload: { recipe: Recipe; provenance?: Record<string, string> } };

function sessionInput(record: RecordResponse): CookSessionInput {
  const recipe = record.payload.recipe;
  const servings = recipe.yield?.measurement;
  const quantity = servings?.quantity;
  const defaultTargetServings = quantity?.kind === 'exact' && ['portion','serving'].includes(servings?.unit || '')
    ? formatTargetInput(quantity.value)
    : '';
  return {
    recipeId: record.id,
    recipeRevision: record.revision,
    stepIds: recipe.instructionGroups.flatMap(group => group.steps.map(step => step.id)),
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
  const [tab, setTab] = useState<'ingredients' | 'instructions'>('ingredients');
  const [displayMode, setDisplayMode] = useState<DisplayMode>(readDisplayMode);
  const [unitPreferences, setUnitPreferences] = useState<UnitPreferences>(readUnitPreferences);
  const [cookSession, setCookSession] = useState<CookSession | null>(null);
  const [cookStorageAvailable, setCookStorageAvailable] = useState(true);
  const [isCooking, setIsCooking] = useState(false);
  const ingredientScroll = useRef(0);
  const instructionScroll = useRef(0);
  const documentScroll = useRef<number | null>(null);
  const recipe = record?.payload.recipe;
  const servings = recipe?.yield?.measurement;
  const currentSession = record?.id === id && cookSession?.recipeId === id && cookSession.recipeRevision === record.revision ? cookSession : null;
  const defaultTargetServings = servings?.quantity?.kind === 'exact' && ['portion','serving'].includes(servings.unit || '') ? formatTargetInput(servings.quantity.value) : '';
  const targetServings = currentSession?.targetServings ?? defaultTargetServings;
  const hasNumericYield = servings?.quantity?.kind === 'exact' && ['portion','serving'].includes(servings.unit || '') && servings.quantity.value.n > 0 && servings.quantity.value.d > 0;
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
  function updateCookSession(change: Partial<Pick<CookSession, 'activeStepId' | 'checkedIngredientIds' | 'targetServings'>>) {
    if (!currentSession) return;
    const next = { ...currentSession, ...change };
    setCookSession(next);
    setCookStorageAvailable(saveCookSession(next));
  }
  function startCookSessionOver() {
    if (!record || record.id !== id) return;
    const next = createDefaultCookSession(sessionInput(record));
    setCookSession(next);
    setCookStorageAvailable(saveCookSession(next));
  }
  function multiplyServings(multiplier: number) {
    const numerator = multiplier === 0.5 ? 1 : multiplier;
    const denominator = multiplier === 0.5 ? 2 : 1;
    const next = multiplyTargetInput(targetServings, numerator, denominator);
    if (next) updateCookSession({ targetServings: next });
  }
  if (error) return <section className="detail-message" role="alert"><h2>Recipe unavailable</h2><p>{error}</p><button className="secondary" onClick={onBack}>Back to cookbook</button></section>;
  if (!recipe) return <section className="detail-message" aria-live="polite"><p className="eyebrow">RECIPE</p><h2>Loading recipe…</h2></section>;
  const ingredientById = new Map(recipe.ingredientGroups.flatMap(group => group.items.map(item => [item.id, item] as const)));
  const ingredientContent = <div className="detail-groups detail-mobile-panel" tabIndex={0}>{recipe.ingredientGroups.map((group, index) => <section className="detail-group" key={`ingredient-${index}`}><h3>{group.name || `Ingredients ${recipe.ingredientGroups.length > 1 ? index + 1 : ''}`}</h3><ul className="ingredient-list">{group.items.map(item => <IngredientLine item={item} display={formatIngredient(item, displayScale, displayMode, unitPreferences)} key={item.id} />)}</ul></section>)}</div>;
  const servingInputInvalid = hasNumericYield && !scaling;
  const canMultiplyServings = (numerator: number, denominator: number) => !!scaling && multiplyTargetInput(targetServings, numerator, denominator) !== null;
  const instructionContent = <div className="detail-groups detail-mobile-panel" tabIndex={0}>{(isAdjusted || displayMode !== 'original') && <p className="quantity-notice">Only linked instruction quantities adjust; amounts left in prose remain as written when servings or measurement units change.</p>}{recipe.instructionGroups.map((group, index) => <section className="detail-group" key={`steps-${index}`}><h3>{group.name || `Method ${recipe.instructionGroups.length > 1 ? index + 1 : ''}`}</h3><ol className="instruction-list">{group.steps.map(step => <li key={step.id}><span>{step.content?.length ? step.content.map((part, partIndex) => part.kind === 'text' ? part.text : <span className="ingredient-quantity" key={`${part.id}-${partIndex}`}>{formatInlineQuantity(ingredientById.get(part.ingredientId), part, displayScale, displayMode, unitPreferences)}</span>) : step.text}</span>{step.duration && <small>{step.duration.display}</small>}{step.temperatures?.map((temperature, i) => <small key={i}>{temperature.display}</small>)}</li>)}</ol></section>)}</div>;
  return <article className={isCooking ? 'recipe-detail recipe-detail-cooking' : 'recipe-detail'}>
    {!isCooking && <button className="detail-back" onClick={onBack}>← Cookbook</button>}
    {!isCooking && <div className="detail-actions"><button aria-pressed={favorite} onClick={onToggleFavorite}>{favorite ? '★ Remove favorite' : '☆ Add favorite'}</button><button onClick={() => window.print()}>Print recipe</button><button onClick={onEdit}>Edit recipe</button><button className="secondary" onClick={onDuplicate}>Duplicate</button><a className="detail-export" href={`/api/recipes/${encodeURIComponent(id)}/export`}>Export JSON</a><button className="secondary" onClick={() => { setActionError(''); dialog.current?.showModal(); }}>Delete recipe</button><button className="secondary" disabled={!currentSession} onClick={() => setIsCooking(true)}>Start cooking</button></div>}
    {!isCooking && favoriteError && <p role="alert">{favoriteError}</p>}
    <section className="measurement-controls" aria-label="Serving and measurement controls">
      {hasNumericYield && <div className="serving-control"><label>Servings<input aria-label="Servings" type="text" inputMode="decimal" value={targetServings} aria-invalid={servingInputInvalid} onChange={event => updateCookSession({ targetServings: event.target.value })} /></label><div className="serving-multipliers" aria-label="Quick serving multipliers"><button type="button" className="secondary" onClick={() => multiplyServings(0.5)} disabled={!canMultiplyServings(1, 2)}>½×</button><button type="button" className="secondary" onClick={() => multiplyServings(2)} disabled={!canMultiplyServings(2, 1)}>2×</button><button type="button" className="secondary" onClick={() => multiplyServings(3)} disabled={!canMultiplyServings(3, 1)}>3×</button></div></div>}
      <label>Measurements<select value={displayMode} onChange={event => updateDisplayMode(event.target.value as DisplayMode)}><option value="original">Original</option><option value="metric">Metric</option><option value="us">US customary</option><option value="preferred">Preferred</option></select></label>
      {displayMode === 'preferred' && <div className="preferred-units"><label>Mass<select aria-label="Preferred mass units" value={unitPreferences.mass} onChange={event => updatePreference('mass', event.target.value as UnitPreferences['mass'])}><option value="metric">Metric (g, kg)</option><option value="us">US customary (oz, lb)</option></select></label><label>Volume<select aria-label="Preferred volume units" value={unitPreferences.volume} onChange={event => updatePreference('volume', event.target.value as UnitPreferences['volume'])}><option value="us">US customary (cups, spoons, fl oz)</option><option value="metric">Metric (ml, l)</option></select></label></div>}
      {!hasNumericYield && <p className="quantity-notice">Serving scaling is unavailable because this recipe does not have a numeric servings or portions yield. Measurement conversion remains available.</p>}
      {servingInputInvalid && <p className="quantity-notice">Enter a positive serving count (at least ⅛ and no more than 10,000), as a decimal or fraction. Measurements are shown at the recipe’s original quantity.</p>}
    </section>
    {!isCooking && <dialog ref={dialog} className="lifecycle-dialog" aria-labelledby="delete-title" onCancel={event => { if (deleting) event.preventDefault(); }}><h2 id="delete-title">Delete {recipe.title}?</h2><p>This permanently deletes the recipe. This cannot be undone.</p>{actionError && <p role="alert">{actionError}</p>}<div className="actions"><button className="secondary" autoFocus disabled={deleting} onClick={() => dialog.current?.close()}>Cancel</button><button disabled={deleting} onClick={deleteRecipe}>{deleting ? 'Deleting…' : 'Delete permanently'}</button></div></dialog>}
    {isCooking && currentSession ? <CookMode recipeId={id} recipe={recipe} session={currentSession} storageAvailable={cookStorageAvailable} formatIngredient={item => formatIngredient(item, displayScale, displayMode, unitPreferences)} formatInline={reference => formatInlineQuantity(ingredientById.get(reference.ingredientId), reference, displayScale, displayMode, unitPreferences)} quantityNoticeVisible={isAdjusted || displayMode !== 'original'} onSessionChange={updateCookSession} onStartOver={startCookSessionOver} onExit={() => setIsCooking(false)} /> : <>
      <header className="recipe-detail-header"><div><p className="eyebrow">{recipe.category || 'RECIPE'}{recipe.cuisine ? ` · ${recipe.cuisine}` : ''}</p><h1>{recipe.title}</h1>{recipe.description && <p className="recipe-description">{recipe.description}</p>}
        <div className="recipe-facts">{recipe.yield && <span><b>Yield</b> {recipe.yield.display}</span>}{recipe.times && Object.entries(recipe.times).filter(([, value]) => value?.display).map(([name, value]) => <span key={name}><b>{name}</b> {value.display}</span>)}</div></div></header>
      {recipe.tags?.length ? <ul className="recipe-tags" aria-label="Tags">{recipe.tags.map(tag => <li key={tag}>{tag}</li>)}</ul> : null}
      <div className="detail-mobile-tabs" role="tablist" aria-label="Recipe sections"><button role="tab" aria-selected={tab === 'ingredients'} onPointerDown={() => { documentScroll.current = window.scrollY; }} onKeyDown={() => { documentScroll.current = window.scrollY; }} onClick={() => switchTab('ingredients')}>Ingredients</button><button role="tab" aria-selected={tab === 'instructions'} onPointerDown={() => { documentScroll.current = window.scrollY; }} onKeyDown={() => { documentScroll.current = window.scrollY; }} onClick={() => switchTab('instructions')}>Instructions</button></div>
      <div className="recipe-detail-columns"><section className={`detail-section detail-ingredients ${tab === 'ingredients' ? 'selected' : ''}`} aria-label="Ingredients"><h2>Ingredients</h2>{ingredientContent}</section><section className={`detail-section detail-instructions ${tab === 'instructions' ? 'selected' : ''}`} aria-label="Instructions"><h2>Instructions</h2>{instructionContent}</section></div>
      {recipe.equipment?.length ? <section className="detail-notes"><h2>Equipment</h2><ul>{recipe.equipment.map(item => <li key={item}>{item}</li>)}</ul></section> : null}
      {recipe.notes?.length ? <section className="detail-notes"><h2>Notes</h2>{recipe.notes.map((note, i) => <p key={i}>{note.text}</p>)}</section> : null}
      <details className="recipe-provenance"><summary>Source details</summary><dl>{Object.entries(record.payload.provenance || {}).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl></details>
    </>}
  </article>;
}
