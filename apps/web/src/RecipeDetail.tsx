import { useEffect, useLayoutEffect, useRef, useState } from 'react';

type Measurement = { quantity?: { kind: string; value?: { n: number; d: number }; min?: { n: number; d: number }; max?: { n: number; d: number }; text?: string }; unit?: string; unitText?: string; approximate?: boolean };
type Ingredient = { id: string; name: string; display: string; measurement?: Measurement; preparation?: string; optional?: boolean };
type Step = { id: string; text: string; duration?: { display: string }; temperatures?: { display: string }[] };
type Recipe = { title: string; description?: string; yield?: { display: string }; times?: Record<string, { display: string }>; equipment?: string[]; ingredientGroups: { name?: string; items: Ingredient[] }[]; instructionGroups: { name?: string; steps: Step[] }[]; notes?: { kind: string; text: string }[]; tags?: string[]; category?: string; cuisine?: string; photos?: unknown[] };
type RecordResponse = { id: string; revision: number; payload: { recipe: Recipe; provenance?: Record<string, string> } };

function IngredientLine({ item }: { item: Ingredient }) {
  return <li><span className="ingredient-quantity">{item.display}</span>{item.preparation && <span className="ingredient-preparation">{item.preparation}</span>}{item.optional && <span className="optional-label">optional</span>}</li>;
}

export function RecipeDetail({ id, onBack, onEdit, onDuplicate, favorite, favoriteError, onToggleFavorite }: { id: string; onBack: () => void; onEdit: () => void; onDuplicate: () => void; favorite: boolean; favoriteError: string; onToggleFavorite: () => void }) {
  const [record, setRecord] = useState<RecordResponse | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<'ingredients' | 'instructions'>('ingredients');
  const ingredientScroll = useRef(0);
  const instructionScroll = useRef(0);
  const recipe = record?.payload.recipe;
  useEffect(() => {
    let active = true;
    fetch(`/api/recipes/${encodeURIComponent(id)}`, { cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error(response.status === 404 ? 'This recipe was not found.' : 'The recipe could not be loaded. Check the local service and try again.');
      return response.json() as Promise<RecordResponse>;
    }).then(value => { if (active) setRecord(value); }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'The recipe could not be loaded.'); });
    return () => { active = false; };
  }, [id]);
  useLayoutEffect(() => {
    const panel = document.querySelector<HTMLElement>(tab === 'ingredients' ? '.detail-ingredients .detail-mobile-panel' : '.detail-instructions .detail-mobile-panel');
    if (panel) panel.scrollTop = tab === 'ingredients' ? ingredientScroll.current : instructionScroll.current;
  }, [tab]);
  function switchTab(next: 'ingredients' | 'instructions') {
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
  if (error) return <section className="detail-message" role="alert"><h2>Recipe unavailable</h2><p>{error}</p><button className="secondary" onClick={onBack}>Back to cookbook</button></section>;
  if (!recipe) return <section className="detail-message" aria-live="polite"><p className="eyebrow">RECIPE</p><h2>Loading recipe…</h2></section>;
  const ingredientContent = <div className="detail-groups detail-mobile-panel" tabIndex={0}>{recipe.ingredientGroups.map((group, index) => <section className="detail-group" key={`ingredient-${index}`}><h3>{group.name || `Ingredients ${recipe.ingredientGroups.length > 1 ? index + 1 : ''}`}</h3><ul className="ingredient-list">{group.items.map(item => <IngredientLine item={item} key={item.id} />)}</ul></section>)}</div>;
  const instructionContent = <div className="detail-groups detail-mobile-panel" tabIndex={0}>{recipe.instructionGroups.map((group, index) => <section className="detail-group" key={`steps-${index}`}><h3>{group.name || `Method ${recipe.instructionGroups.length > 1 ? index + 1 : ''}`}</h3><ol className="instruction-list">{group.steps.map(step => <li key={step.id}><span>{step.text}</span>{step.duration && <small>{step.duration.display}</small>}{step.temperatures?.map((temperature, i) => <small key={i}>{temperature.display}</small>)}</li>)}</ol></section>)}</div>;
  return <article className="recipe-detail">
    <button className="detail-back" onClick={onBack}>← Cookbook</button>
    <div className="detail-actions"><button aria-pressed={favorite} onClick={onToggleFavorite}>{favorite ? '★ Remove favorite' : '☆ Add favorite'}</button><button onClick={() => window.print()}>Print recipe</button><button onClick={onEdit}>Edit recipe</button><button className="secondary" onClick={onDuplicate}>Duplicate</button><a className="detail-export" href={`/api/recipes/${encodeURIComponent(id)}/export`}>Export JSON</a><button className="secondary" onClick={() => { setActionError(''); dialog.current?.showModal(); }}>Delete recipe</button></div>
    {favoriteError && <p role="alert">{favoriteError}</p>}
    <dialog ref={dialog} className="lifecycle-dialog" aria-labelledby="delete-title" onCancel={event => { if (deleting) event.preventDefault(); }}><h2 id="delete-title">Delete {recipe.title}?</h2><p>This permanently deletes the recipe. This cannot be undone.</p>{actionError && <p role="alert">{actionError}</p>}<div className="actions"><button className="secondary" autoFocus disabled={deleting} onClick={() => dialog.current?.close()}>Cancel</button><button disabled={deleting} onClick={deleteRecipe}>{deleting ? 'Deleting…' : 'Delete permanently'}</button></div></dialog>
    <header className="recipe-detail-header"><div><p className="eyebrow">{recipe.category || 'RECIPE'}{recipe.cuisine ? ` · ${recipe.cuisine}` : ''}</p><h1>{recipe.title}</h1>{recipe.description && <p className="recipe-description">{recipe.description}</p>}
      <div className="recipe-facts">{recipe.yield && <span><b>Yield</b> {recipe.yield.display}</span>}{recipe.times && Object.entries(recipe.times).filter(([, value]) => value?.display).map(([name, value]) => <span key={name}><b>{name}</b> {value.display}</span>)}</div></div></header>
    {recipe.tags?.length ? <ul className="recipe-tags" aria-label="Tags">{recipe.tags.map(tag => <li key={tag}>{tag}</li>)}</ul> : null}
    <div className="detail-mobile-tabs" role="tablist" aria-label="Recipe sections"><button role="tab" aria-selected={tab === 'ingredients'} onClick={() => switchTab('ingredients')}>Ingredients</button><button role="tab" aria-selected={tab === 'instructions'} onClick={() => switchTab('instructions')}>Instructions</button></div>
    <div className="recipe-detail-columns"><section className={`detail-section detail-ingredients ${tab === 'ingredients' ? 'selected' : ''}`} aria-label="Ingredients"><h2>Ingredients</h2>{ingredientContent}</section><section className={`detail-section detail-instructions ${tab === 'instructions' ? 'selected' : ''}`} aria-label="Instructions"><h2>Instructions</h2>{instructionContent}</section></div>
    {recipe.equipment?.length ? <section className="detail-notes"><h2>Equipment</h2><ul>{recipe.equipment.map(item => <li key={item}>{item}</li>)}</ul></section> : null}
    {recipe.notes?.length ? <section className="detail-notes"><h2>Notes</h2>{recipe.notes.map((note, i) => <p key={i}>{note.text}</p>)}</section> : null}
    <details className="recipe-provenance"><summary>Source details</summary><dl>{Object.entries(record.payload.provenance || {}).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl></details>
  </article>;
}
