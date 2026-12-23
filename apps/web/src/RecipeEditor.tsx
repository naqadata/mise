import { useEffect, useState } from 'react';

type RecipeDoc = { schemaVersion: 1; provenance: Record<string, unknown>; recipe: Record<string, unknown> & {
  title: string; description?: string; category?: string; tags?: string[]; ingredientGroups: { name?: string; items: { id: string; name: string; display: string; measurement: Record<string, unknown>; optional: boolean; [key: string]: unknown }[] }[];
  instructionGroups: { name?: string; steps: { id: string; text: string; [key: string]: unknown }[] }[]; notes?: { kind: 'tip' | 'storage' | 'variation' | 'substitution' | 'other'; text: string }[];
} };
type RecordData = { id: string; revision: number; payload: RecipeDoc };
type Taxonomy = { categories: string[]; tags: string[] };
type Measure = { quantity: { kind: 'unspecified' | 'qualitative' | 'exact' | 'range'; text?: string; value?: { n: number; d: number }; min?: { n: number; d: number }; max?: { n: number; d: number } }; unit?: string; unitText?: string; approximate: boolean };
const units = ['g','kg','mg','oz_mass','lb','ml','l','tsp_us','tbsp_us','cup_us','fl_oz_us','pt_us','qt_us','gal_us','count','clove','leaf','can','package','slice','stick','pinch','dash','serving','portion','item','loaf','batch','other'];

function MeasurementFields({ value, onChange }: { value: Measure; onChange: (next: Measure) => void }) {
  const quantity = value.quantity;
  const numberField = (label: string, n: number | undefined, d: number | undefined, set: (n: number, d: number) => void) => <div className="quantity-pair"><label>{label} numerator<input type="number" min="1" max="1000000000" required style={inputStyle} value={n ?? ''} onChange={e => set(Number(e.target.value), d || 1)} /></label><label>{label} denominator<input type="number" min="1" max="1000000000" required style={inputStyle} value={d ?? 1} onChange={e => set(n || 1, Number(e.target.value))} /></label></div>;
  return <div className="measure-editor"><label>Structured quantity<select style={inputStyle} value={quantity.kind} onChange={e => { const kind = e.target.value as Measure['quantity']['kind']; onChange({ ...value, quantity: kind === 'exact' ? { kind, value: { n: 1, d: 1 } } : kind === 'range' ? { kind, min: { n: 1, d: 1 }, max: { n: 2, d: 1 } } : kind === 'qualitative' ? { kind, text: '' } : { kind } }); }}><option value="unspecified">Unspecified</option><option value="qualitative">Qualitative</option><option value="exact">Exact</option><option value="range">Range</option></select></label>
    {quantity.kind === 'qualitative' && <label>Quantity text<input required style={inputStyle} value={quantity.text || ''} onChange={e => onChange({ ...value, quantity: { kind: 'qualitative', text: e.target.value } })} /></label>}
    {quantity.kind === 'exact' && numberField('Amount', quantity.value?.n, quantity.value?.d, (n, d) => onChange({ ...value, quantity: { kind: 'exact', value: { n, d } } }))}
    {quantity.kind === 'range' && <>{numberField('Minimum', quantity.min?.n, quantity.min?.d, (n, d) => onChange({ ...value, quantity: { ...quantity, kind: 'range', min: { n, d } } }))}{numberField('Maximum', quantity.max?.n, quantity.max?.d, (n, d) => onChange({ ...value, quantity: { ...quantity, kind: 'range', max: { n, d } } }))}</>}
    {(quantity.kind === 'exact' || quantity.kind === 'range') && <label>Unit<select required style={inputStyle} value={value.unit || ''} onChange={e => onChange({ ...value, unit: e.target.value, ...(e.target.value === 'other' ? { unitText: value.unitText || '' } : { unitText: undefined }) })}><option value="">Choose a unit</option>{units.map(unit => <option key={unit}>{unit}</option>)}</select></label>}
    {value.unit === 'other' && <label>Unit name<input required style={inputStyle} value={value.unitText || ''} onChange={e => onChange({ ...value, unitText: e.target.value })} /></label>}
    <label className="measure-approx"><input type="checkbox" checked={value.approximate} onChange={e => onChange({ ...value, approximate: e.target.checked })} /> Approximate</label>
  </div>;
}

const freshRecipe = (): RecipeDoc => ({ schemaVersion: 1, provenance: { source: 'manual' }, recipe: {
  title: '', ingredientGroups: [{ items: [{ id: crypto.randomUUID(), name: '', display: '', measurement: { quantity: { kind: 'unspecified' }, approximate: false }, optional: false }] }],
  instructionGroups: [{ steps: [{ id: crypto.randomUUID(), text: '' }] }], notes: [], tags: [],
} });
const inputStyle = { display: 'block', width: '100%', marginTop: 6, padding: '11px 12px', border: '1px solid var(--stone)', borderRadius: 6, background: 'var(--surface)', color: 'var(--ink)', font: 'inherit' } as const;

export function RecipeEditor({ id, duplicateId, onCancel, onSaved }: { id?: string; duplicateId?: string; onCancel: () => void; onSaved: (id: string) => void }) {
  const [doc, setDoc] = useState<RecipeDoc>(() => freshRecipe());
  const [revision, setRevision] = useState<number>();
  const [loaded, setLoaded] = useState(!id && !duplicateId);
  const [loadFailed, setLoadFailed] = useState(false);
  const [duplicate, setDuplicate] = useState<{ submissionId: string; payload: RecipeDoc; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [taxonomy, setTaxonomy] = useState<Taxonomy>({ categories: [], tags: [] });
  const [tagsText, setTagsText] = useState('');
  const [notesText, setNotesText] = useState('');
  const [baseline, setBaseline] = useState('');
  const [conflict, setConflict] = useState(false);

  function setRecipe(update: (recipe: RecipeDoc['recipe']) => RecipeDoc['recipe']) { setDoc(old => ({ ...old, recipe: update(old.recipe) })); }
  useEffect(() => {
    let active = true;
    fetch('/api/taxonomy', { cache: 'no-store' }).then(response => response.json() as Promise<Taxonomy>).then(value => { if (active) setTaxonomy(value); }).catch(() => undefined);
    const sourceId = id || duplicateId;
    if (sourceId) fetch(`/api/recipes/${encodeURIComponent(sourceId)}`, { cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error(response.status === 404 ? 'This recipe no longer exists.' : 'The recipe could not be loaded.');
      return { data: await response.json() as RecordData, etag: response.headers.get('etag') };
    }).then(({ data, etag }) => {
      if (!active) return;
      const next = structuredClone(data.payload);
      setDoc(next); setRevision(Number(etag?.replaceAll('"', '') || data.revision));
      setTagsText(next.recipe.tags?.join(', ') || ''); setNotesText((next.recipe.notes || []).map(note => note.text).join('\n'));
      setBaseline(JSON.stringify(next)); setLoaded(true);
    }).catch(reason => { if (active) { setError(reason instanceof Error ? reason.message : 'The recipe could not be loaded.'); setLoadFailed(true); setLoaded(true); } });
    return () => { active = false; };
  }, [id, duplicateId]);

  const dirty = JSON.stringify(doc) !== baseline || tagsText !== (doc.recipe.tags || []).join(', ') || notesText !== (doc.recipe.notes || []).map(note => note.text).join('\n');
  function leave() { if (!dirty || window.confirm('Discard your unsaved recipe changes?')) onCancel(); }
  async function save(event: React.FormEvent) {
    event.preventDefault(); setError(''); setConflict(false);
    const tagsByIdentity = new Map<string, string>();
    for (const rawTag of tagsText.split(',')) {
      const tag = rawTag.trim();
      if (!tag) continue;
      const identity = tag.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ');
      if (!tagsByIdentity.has(identity)) tagsByIdentity.set(identity, taxonomy.tags.find(value => value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ') === identity) || tag);
    }
    const tags = [...tagsByIdentity.values()];
    const notes = notesText.split('\n').map(text => text.trim()).filter(Boolean).map((text, index) => ({ kind: doc.recipe.notes?.[index]?.kind || 'other', text }));
    const normalizedCategory = String(doc.recipe.category || '').trim();
    const category = taxonomy.categories.find(value => value.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ') === normalizedCategory.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ')) || normalizedCategory;
    const recipe = { ...doc.recipe, title: doc.recipe.title.trim(), category: duplicateId ? doc.recipe.category : category || undefined, tags: duplicateId && tagsText === (doc.recipe.tags || []).join(', ') ? doc.recipe.tags : tags, notes: duplicateId && notesText === (doc.recipe.notes || []).map(note => note.text).join('\n') ? doc.recipe.notes : notes };
    if (!recipe.title) { setError('Add a recipe title before saving.'); return; }
    if (!recipe.ingredientGroups.some(group => group.items.length && group.items.every(item => item.name.trim() && item.display.trim()))) { setError('Each ingredient needs a name and quantity or display text.'); return; }
    if (!recipe.instructionGroups.some(group => group.steps.length && group.steps.every(step => step.text.trim()))) { setError('Each instruction needs text.'); return; }
    const payload: RecipeDoc = { ...doc, recipe };
    setBusy(true);
    try {
      if (duplicateId) {
        const previewResponse = await fetch('/api/imports/preview', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        const preview = await previewResponse.json() as { detail?: string; submissionId: string; payload: RecipeDoc; duplicate: { title: string } | null };
        if (!previewResponse.ok) throw new Error(preview.detail || 'The copy could not be reviewed. Your draft is still here.');
        if (preview.duplicate) { setDuplicate({ submissionId: preview.submissionId, payload: preview.payload, title: preview.duplicate.title }); return; }
        await confirmCopy(preview.submissionId, preview.payload, false);
        return;
      }
      const response = await fetch(id ? `/api/recipes/${encodeURIComponent(id)}` : '/api/recipes', {
        method: id ? 'PUT' : 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', ...(id ? { 'If-Match': `"${revision}"` } : {}) }, body: JSON.stringify(payload),
      });
      if (response.status === 409) { setConflict(true); setError('This recipe changed elsewhere. Your draft is still here; reload the latest recipe and review your changes before saving.'); return; }
      const result = await response.json().catch(() => ({})) as { detail?: string; id?: string };
      if (!response.ok) throw new Error(result.detail || 'The recipe could not be saved. Your draft is still here.');
      const savedId = id || result.id;
      if (!savedId) throw new Error('The recipe was saved, but its identifier was not returned.');
      onSaved(savedId);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The recipe could not be saved. Your draft is still here.'); }
    finally { setBusy(false); }
  }
  async function confirmCopy(submissionId: string, payload: RecipeDoc, allow: boolean) {
    const response = await fetch('/api/imports/confirm', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true, submission: { submissionId, payload, duplicatePolicy: allow ? 'allow_identical' : 'review' } }) });
    const result = await response.json() as { status?: string; recipeId?: string; detail?: string; duplicate?: { title: string } };
    if (!response.ok) throw new Error(result.detail || 'The copy could not be saved. Your draft is still here.');
    if (result.status === 'duplicate' && result.duplicate) { setDuplicate({ submissionId, payload, title: result.duplicate.title }); return; }
    if (!result.recipeId) throw new Error('The copy was saved, but its identifier was not returned.');
    onSaved(result.recipeId);
  }
  async function saveIdentical() {
    if (!duplicate || busy) return;
    setBusy(true); setError('');
    try { await confirmCopy(duplicate.submissionId, duplicate.payload, true); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'The copy could not be saved. Your draft is still here.'); }
    finally { setBusy(false); }
  }
  async function reloadLatest() {
    if (!id || !window.confirm('Replace this draft with the latest saved recipe?')) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/recipes/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (!response.ok) throw new Error('The latest recipe could not be loaded.');
      const latest = await response.json() as RecordData;
      setDoc(structuredClone(latest.payload)); setRevision(latest.revision);
      setTagsText(latest.payload.recipe.tags?.join(', ') || ''); setNotesText((latest.payload.recipe.notes || []).map(note => note.text).join('\n'));
      setBaseline(JSON.stringify(latest.payload)); setConflict(false); setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The latest recipe could not be loaded.'); }
    finally { setBusy(false); }
  }

  if (!loaded) return <section className="detail-message" aria-live="polite"><h2>Loading editor…</h2></section>;
  if (loadFailed) return <section className="detail-message" role="alert"><h2>Recipe unavailable</h2><p>{error}</p><button onClick={onCancel}>{duplicateId ? 'Back to recipe' : 'Back to cookbook'}</button></section>;
  const groups = doc.recipe.ingredientGroups;
  const instructionGroups = doc.recipe.instructionGroups;
  return <form className="recipe-editor" onSubmit={save} aria-busy={busy}>
    <button type="button" className="detail-back" onClick={leave}>← Cancel</button>
    <p className="eyebrow">RECIPE EDITOR</p><h1>{id ? 'Edit recipe' : duplicateId ? 'Duplicate recipe' : 'New recipe'}</h1>
    {error && <p role="alert" className="editor-error">{error}{conflict && <button type="button" className="secondary" disabled={busy} onClick={reloadLatest}>Reload latest recipe</button>}</p>}
    {duplicate && <div className="editor-error" role="status"><p>An identical recipe already exists: {duplicate.title}. Save another copy, or continue editing your draft.</p><div className="actions"><button type="button" disabled={busy} onClick={saveIdentical}>Save another copy</button><button type="button" className="secondary" disabled={busy} onClick={() => setDuplicate(null)}>Continue editing</button></div></div>}
    <fieldset className="editor-card" disabled={!!duplicate || busy}><legend>Recipe details</legend>
      <label>Title<input required maxLength={200} style={inputStyle} value={doc.recipe.title} onChange={event => setRecipe(recipe => ({ ...recipe, title: event.target.value }))} /></label>
      <label>Description<textarea maxLength={4000} style={inputStyle} value={String(doc.recipe.description || '')} onChange={event => setRecipe(recipe => ({ ...recipe, description: event.target.value || undefined }))} /></label>
      <div className="editor-grid"><label>Primary category<input list="recipe-categories" maxLength={100} style={inputStyle} value={String(doc.recipe.category || '')} onChange={event => setRecipe(recipe => ({ ...recipe, category: event.target.value.trim() || undefined }))} /><datalist id="recipe-categories">{taxonomy.categories.map(value => <option key={value} value={value} />)}</datalist></label>
        <label>Tags, separated by commas<input list="recipe-tags" style={inputStyle} value={tagsText} onChange={event => setTagsText(event.target.value)} /><datalist id="recipe-tags">{taxonomy.tags.map(value => <option key={value} value={value} />)}</datalist></label></div>
      <label>Yield<input style={inputStyle} value={String((doc.recipe.yield as { display?: string } | undefined)?.display || '')} onChange={event => setRecipe(recipe => ({ ...recipe, yield: event.target.value ? { ...(recipe.yield as object || {}), display: event.target.value } : undefined }))} /></label>
    </fieldset>
    <fieldset className="editor-card" disabled={!!duplicate || busy}><legend>Ingredients</legend><p className="editor-hint">Keep quantities and original units as shown. Group order is preserved in the saved recipe.</p>
      {groups.map((group, gi) => <section className="editable-group" key={`i-${gi}`}><div className="editor-group-head"><label>Group name<input style={inputStyle} value={group.name || ''} onChange={event => setRecipe(recipe => ({ ...recipe, ingredientGroups: recipe.ingredientGroups.map((value, i) => i === gi ? { ...value, name: event.target.value || undefined } : value) }))} /></label><button type="button" className="secondary" disabled={gi === 0 || busy} aria-label={`Move ingredient group ${gi + 1} up`} onClick={() => setRecipe(recipe => { const next = [...recipe.ingredientGroups]; [next[gi - 1], next[gi]] = [next[gi], next[gi - 1]]; return { ...recipe, ingredientGroups: next }; })}>↑</button></div>
        {group.items.map((item, ii) => <div className="editor-row ingredient-editor-row" key={item.id}><label>Ingredient<input required style={inputStyle} value={item.name} onChange={event => setRecipe(recipe => ({ ...recipe, ingredientGroups: recipe.ingredientGroups.map((value, i) => i === gi ? { ...value, items: value.items.map((entry, j) => j === ii ? { ...entry, name: event.target.value } : entry) } : value) }))} /></label><label>Display text<input required style={inputStyle} value={item.display} onChange={event => setRecipe(recipe => ({ ...recipe, ingredientGroups: recipe.ingredientGroups.map((value, i) => i === gi ? { ...value, items: value.items.map((entry, j) => j === ii ? { ...entry, display: event.target.value } : entry) } : value) }))} /></label><MeasurementFields value={item.measurement as Measure} onChange={measurement => setRecipe(recipe => ({ ...recipe, ingredientGroups: recipe.ingredientGroups.map((value, i) => i === gi ? { ...value, items: value.items.map((entry, j) => j === ii ? { ...entry, measurement } : entry) } : value) }))} /><button type="button" className="secondary" aria-label={`Remove ${item.name || 'ingredient'}`} onClick={() => setRecipe(recipe => ({ ...recipe, ingredientGroups: recipe.ingredientGroups.map((value, i) => i === gi ? { ...value, items: value.items.filter((_, j) => j !== ii) } : value) }))}>Remove</button></div>)}
        <button type="button" className="secondary" onClick={() => setRecipe(recipe => ({ ...recipe, ingredientGroups: recipe.ingredientGroups.map((value, i) => i === gi ? { ...value, items: [...value.items, { id: crypto.randomUUID(), name: '', display: '', measurement: { quantity: { kind: 'unspecified' }, approximate: false }, optional: false }] } : value) }))}>Add ingredient</button>
      </section>)}
      <button type="button" className="secondary" onClick={() => setRecipe(recipe => ({ ...recipe, ingredientGroups: [...recipe.ingredientGroups, { name: '', items: [{ id: crypto.randomUUID(), name: '', display: '', measurement: { quantity: { kind: 'unspecified' }, approximate: false }, optional: false }] }] }))}>Add ingredient group</button>
    </fieldset>
    <fieldset className="editor-card" disabled={!!duplicate || busy}><legend>Instructions</legend>{instructionGroups.map((group, gi) => <section className="editable-group" key={`s-${gi}`}><label>Group name<input style={inputStyle} value={group.name || ''} onChange={event => setRecipe(recipe => ({ ...recipe, instructionGroups: recipe.instructionGroups.map((value, i) => i === gi ? { ...value, name: event.target.value || undefined } : value) }))} /></label>
      {group.steps.map((step, si) => <div className="editor-row editor-step" key={step.id}><label>Step {si + 1}<textarea required maxLength={4000} style={inputStyle} value={step.text} onChange={event => setRecipe(recipe => ({ ...recipe, instructionGroups: recipe.instructionGroups.map((value, i) => i === gi ? { ...value, steps: value.steps.map((entry, j) => j === si ? { ...entry, text: event.target.value } : entry) } : value) }))} /></label><button type="button" className="secondary" aria-label={`Move step ${si + 1} up`} disabled={si === 0} onClick={() => setRecipe(recipe => ({ ...recipe, instructionGroups: recipe.instructionGroups.map((value, i) => { if (i !== gi) return value; const next = [...value.steps]; [next[si - 1], next[si]] = [next[si], next[si - 1]]; return { ...value, steps: next }; }) }))}>↑</button><button type="button" className="secondary" aria-label={`Remove step ${si + 1}`} onClick={() => setRecipe(recipe => ({ ...recipe, instructionGroups: recipe.instructionGroups.map((value, i) => i === gi ? { ...value, steps: value.steps.filter((_, j) => j !== si) } : value) }))}>Remove</button></div>)}
      <button type="button" className="secondary" onClick={() => setRecipe(recipe => ({ ...recipe, instructionGroups: recipe.instructionGroups.map((value, i) => i === gi ? { ...value, steps: [...value.steps, { id: crypto.randomUUID(), text: '' }] } : value) }))}>Add step</button>
    </section>)}<button type="button" className="secondary" onClick={() => setRecipe(recipe => ({ ...recipe, instructionGroups: [...recipe.instructionGroups, { name: '', steps: [{ id: crypto.randomUUID(), text: '' }] }] }))}>Add instruction group</button></fieldset>
    <fieldset className="editor-card" disabled={!!duplicate || busy}><legend>Personal notes</legend><label>Notes, one per line<textarea style={inputStyle} rows={5} value={notesText} onChange={event => setNotesText(event.target.value)} /></label></fieldset>
    <div className="actions"><button type="submit" disabled={busy || !!duplicate}>{busy ? 'Saving…' : id ? 'Save changes' : 'Create recipe'}</button><button type="button" className="secondary" disabled={busy} onClick={leave}>Cancel</button></div>
  </form>;
}
