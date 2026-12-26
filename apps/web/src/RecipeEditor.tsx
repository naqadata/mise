import { useEffect, useState } from 'react';

type RecipeDoc = { schemaVersion: 1 | 2 | 3; provenance: Record<string, unknown>; recipe: Record<string, unknown> & {
  title: string; description?: string; category?: string; tags?: string[]; ingredientGroups: { name?: string; items: { id: string; name: string; display: string; measurement: Record<string, unknown>; optional: boolean; [key: string]: unknown }[] }[];
  instructionGroups?: { name?: string; steps: { id: string; text: string; content?: unknown[]; timerSuggestions?: { id: string; label: string; seconds: number }[]; [key: string]: unknown }[] }[];
  instructionSequence?: ({ kind: 'shared'; groups: NonNullable<RecipeDoc['recipe']['instructionGroups']> } | { kind: 'method'; methods: { id: string; name: string; ingredientGroups?: RecipeDoc['recipe']['ingredientGroups']; instructionGroups: NonNullable<RecipeDoc['recipe']['instructionGroups']>; [key: string]: unknown }[] })[];
  defaultMethodId?: string; notes?: { kind: 'tip' | 'storage' | 'variation' | 'substitution' | 'other'; text: string }[];
} };
type RecordData = { id: string; revision: number; payload: RecipeDoc };
type Taxonomy = { categories: string[]; tags: string[] };
type Measure = { quantity: { kind: 'unspecified' | 'qualitative' | 'exact' | 'range'; text?: string; value?: { n: number; d: number }; min?: { n: number; d: number }; max?: { n: number; d: number } }; unit?: string; unitText?: string; approximate: boolean };
type StepContentPart = { kind: 'text'; text: string } | { kind: 'ingredient_quantity'; id: string; ingredientId: string; original: string; quantity: { kind: 'full' } | { kind: 'fraction'; value: { n: number; d: number } } };
type TimerSuggestion = { id: string; label: string; seconds: number };
type EditableStep = { id: string; text: string; content?: StepContentPart[]; timerSuggestions?: TimerSuggestion[]; [key: string]: unknown };
type RecipeMethodDoc = { id: string; name: string; ingredientGroups?: RecipeDoc['recipe']['ingredientGroups']; instructionGroups: NonNullable<RecipeDoc['recipe']['instructionGroups']>; [key: string]: unknown };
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

function StepContentEditor({ step, index, ingredientNames, onApply, onRemove, onMoveUp, onPendingChange }: { step: EditableStep; index: number; ingredientNames: Map<string, string>; onApply: (next: EditableStep) => void; onRemove: () => void; onMoveUp: () => void; onPendingChange: (pending: boolean) => void }) {
  const [draft, setDraft] = useState(step.text);
  const [timers, setTimers] = useState<TimerSuggestion[]>(step.timerSuggestions || []);
  const [resolution, setResolution] = useState<{ text: string; content?: StepContentPart[]; unmatched: string[]; retained: Array<{ reference: Extract<StepContentPart, {kind:'ingredient_quantity'}>; ingredientName: string; keep: boolean; contextChanged: boolean }> } | null>(null);
  const changed = draft !== step.text;
  function review() {
    const references = (step.content || []).filter((part): part is Extract<StepContentPart, {kind:'ingredient_quantity'}> => part.kind === 'ingredient_quantity');
    const source = step.text;
    const sourceOffsets = new Map<string, number>();
    let sourceCursor = 0;
    for (const part of step.content || []) {
      if (part.kind === 'ingredient_quantity') {
        sourceOffsets.set(part.id, sourceCursor);
        sourceCursor += part.original.length;
      } else sourceCursor += part.text.length;
    }
    const alphanumeric = /[\p{L}\p{N}]/u;
    const occurrences = (value: string) => {
      const positions: number[] = [];
      let from = 0;
      while (from <= draft.length - value.length) {
        const position = draft.indexOf(value, from);
        if (position < 0) break;
        const end = position + value.length;
        const leftJoined = alphanumeric.test(value[0]) && position > 0 && alphanumeric.test(draft[position - 1]);
        const rightJoined = alphanumeric.test(value[value.length - 1]) && end < draft.length && alphanumeric.test(draft[end]);
        if (!leftJoined && !rightJoined) positions.push(position);
        from = position + Math.max(1, value.length);
      }
      return positions;
    };
    const neighbor = (text: string, position: number, side: 'left' | 'right') => {
      const segment = side === 'left' ? text.slice(0, position) : text.slice(position);
      const words = [...segment.matchAll(/[\p{L}\p{N}]+/gu)];
      return (side === 'left' ? words.at(-1)?.[0] : words[0]?.[0])?.normalize('NFKC').toLocaleLowerCase('en-US') || '';
    };
    const matches: Array<{ position: number; reference: Extract<StepContentPart, {kind:'ingredient_quantity'}>; contextChanged: boolean }> = [];
    const unmatched: string[] = [];
    const byOriginal = new Map<string, typeof references>();
    for (const reference of references) byOriginal.set(reference.original, [...(byOriginal.get(reference.original) || []), reference]);
    for (const [original, groupedReferences] of byOriginal) {
      const positions = occurrences(original);
      if (groupedReferences.length === 1 && positions.length === 1) {
        const reference = groupedReferences[0];
        const sourcePosition = sourceOffsets.get(reference.id) ?? 0;
        const contextChanged = neighbor(source, sourcePosition, 'left') !== neighbor(draft, positions[0], 'left')
          || neighbor(source, sourcePosition + original.length, 'right') !== neighbor(draft, positions[0] + original.length, 'right');
        matches.push({ position: positions[0], reference, contextChanged });
        continue;
      }
      const assigned = new Set<number>();
      for (const reference of groupedReferences) {
        const sourcePosition = sourceOffsets.get(reference.id) ?? 0;
        const prefix = source.slice(Math.max(0, sourcePosition - 32), sourcePosition);
        const suffix = source.slice(sourcePosition + original.length, sourcePosition + original.length + 32);
        const anchored = positions.filter(position => draft.slice(Math.max(0, position - prefix.length), position) === prefix
          && draft.slice(position + original.length, position + original.length + suffix.length) === suffix);
        const position = anchored.length === 1 && !assigned.has(anchored[0]) ? anchored[0] : undefined;
        if (position === undefined) unmatched.push(reference.id);
        else { assigned.add(position); matches.push({ position, reference, contextChanged: false }); }
      }
    }
    matches.sort((a, b) => a.position - b.position);
    let cursor = 0; const content: StepContentPart[] = [];
    const retained: Array<{ reference: Extract<StepContentPart, {kind:'ingredient_quantity'}>; ingredientName: string; keep: boolean; contextChanged: boolean }> = [];
    for (const match of matches) {
      if (match.position < cursor) { unmatched.push(match.reference.id); continue; }
      if (match.position > cursor) content.push({ kind: 'text', text: draft.slice(cursor, match.position) });
      content.push(match.reference); cursor = match.position + match.reference.original.length;
      retained.push({ reference: match.reference, ingredientName: ingredientNames.get(match.reference.ingredientId) || match.reference.ingredientId, keep: !match.contextChanged, contextChanged: match.contextChanged });
    }
    if (cursor < draft.length) content.push({ kind: 'text', text: draft.slice(cursor) });
    const nextContent: StepContentPart[] | undefined = step.content ? (content.length ? content : [{ kind: 'text', text: draft }]) : undefined;
    setResolution({ text: draft, content: nextContent, unmatched, retained });
  }
  function apply() {
    if (!resolution) return;
    const retainedIds = new Set(resolution.retained.filter(item => item.keep).map(item => item.reference.id));
    const content = resolution.content?.reduce<StepContentPart[]>((result, part) => {
      const next = part.kind === 'ingredient_quantity' && !retainedIds.has(part.id) ? { kind: 'text' as const, text: part.original } : part;
      const previous = result.at(-1);
      if (next.kind === 'text' && previous?.kind === 'text') previous.text += next.text;
      else result.push(next);
      return result;
    }, []);
    onApply({ ...step, text: resolution.text, ...(content ? { content } : {}), timerSuggestions: timers });
    onPendingChange(false);
    setResolution(null);
  }
  function updateTimer(index: number, update: (timer: TimerSuggestion) => TimerSuggestion) {
    setTimers(old => { const next = old.map((item, i) => i === index ? update(item) : item); onApply({ ...step, timerSuggestions: next }); return next; });
  }
  function removeTimer(index: number) {
    setTimers(old => { const next = old.filter((_, i) => i !== index); onApply({ ...step, timerSuggestions: next }); return next; });
  }
  return <div className="editor-row editor-step editor-step-review">
    <label>Step {index + 1}<textarea required maxLength={4000} style={inputStyle} value={draft} onChange={event => {
      const text = event.target.value;
      setDraft(text); setResolution(null);
      const hasReferences = !!step.content?.some(part => part.kind === 'ingredient_quantity');
      const needsReview = text !== step.text && !!(hasReferences || step.timerSuggestions?.length);
      onPendingChange(needsReview);
      if (!needsReview && !(hasReferences && text === step.text)) onApply({ ...step, text, ...(step.content ? { content: [{ kind: 'text', text }] } : {}) });
    }} /></label>
    {changed && <button type="button" className="secondary" onClick={review}>Review instruction changes</button>}
    {step.timerSuggestions?.length ? <fieldset className="timer-suggestion-editor"><legend>Timer suggestions{changed ? ' · review after instruction change' : ''}</legend>
      {timers.map((timer, ti) => <div className="editor-row" key={timer.id}><label>Label<input maxLength={120} value={timer.label} onChange={event => updateTimer(ti, item => ({ ...item, label: event.target.value }))} /></label><label>Seconds<input type="number" min={1} max={604800} value={timer.seconds} onChange={event => updateTimer(ti, item => ({ ...item, seconds: Number(event.target.value) }))} /></label><button type="button" className="secondary" onClick={() => removeTimer(ti)}>Remove suggestion</button></div>)}
      <p className="editor-hint">Suggestions are recipe data. Editing an instruction may make them stale; review the label and duration before saving.</p>
    </fieldset> : null}
    {resolution && <section className="step-resolution" role="group" aria-label="Resolve instruction changes"><p>Review the changed instruction and each proposed quantity link. Uncheck a link to keep its readable text without the structured reference. Timer suggestions above are ready for review.{resolution.unmatched.length ? ` ${resolution.unmatched.length} reference${resolution.unmatched.length === 1 ? '' : 's'} could not be matched and will remain as ordinary text.` : ''}</p>{resolution.retained.map(item => <label className="reference-choice" key={item.reference.id}><input type="checkbox" checked={item.keep} onChange={event => setResolution(current => current ? { ...current, retained: current.retained.map(value => value.reference.id === item.reference.id ? { ...value, keep: event.target.checked } : value) } : current)} /><span><strong>Keep structured reference to {item.ingredientName}</strong><br />{item.reference.original}{item.contextChanged && <small>Nearby wording changed; confirm this quantity still refers to {item.ingredientName}.</small>}</span></label>)}<button type="button" onClick={apply}>Apply reviewed changes</button><button type="button" className="secondary" onClick={() => { setDraft(step.text); setTimers(step.timerSuggestions || []); setResolution(null); onPendingChange(false); }}>Cancel changes</button></section>}
    <div className="actions"><button type="button" className="secondary" aria-label={`Move step ${index + 1} up`} disabled={index === 0} onClick={onMoveUp}>↑</button><button type="button" className="secondary" onClick={onRemove}>Remove</button></div>
  </div>;
}

export function RecipeEditor({ id, duplicateId, onCancel, onSaved }: { id?: string; duplicateId?: string; onCancel: () => void; onSaved: (id: string) => void }) {
  const [doc, setDoc] = useState<RecipeDoc>(() => freshRecipe());
  const [revision, setRevision] = useState<number>();
  const [loaded, setLoaded] = useState(!id && !duplicateId);
  const [loadFailed, setLoadFailed] = useState(false);
  const [duplicate, setDuplicate] = useState<{ submissionId: string; payload: RecipeDoc; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingInstructionReviews, setPendingInstructionReviews] = useState<Set<string>>(() => new Set());
  const [editorEpoch, setEditorEpoch] = useState(0);
  const [editorMethodId, setEditorMethodId] = useState('');
  const [instructionScope, setInstructionScope] = useState('');
  const [ingredientScope, setIngredientScope] = useState('shared');
  const [error, setError] = useState('');
  const [taxonomy, setTaxonomy] = useState<Taxonomy>({ categories: [], tags: [] });
  const [tagsText, setTagsText] = useState('');
  const [notesText, setNotesText] = useState('');
  const [baseline, setBaseline] = useState('');
  const [conflict, setConflict] = useState(false);

  function setRecipe(update: (recipe: RecipeDoc['recipe']) => RecipeDoc['recipe']) { setDoc(old => ({ ...old, recipe: update(old.recipe) })); }
  function setInstructionGroups(update: (groups: NonNullable<RecipeDoc['recipe']['instructionGroups']>) => NonNullable<RecipeDoc['recipe']['instructionGroups']>) {
    setRecipe(recipe => !recipe.instructionSequence
      ? { ...recipe, instructionGroups: update(recipe.instructionGroups || []) }
      : { ...recipe, instructionSequence: recipe.instructionSequence.map((block, index) => {
          if (instructionScope.startsWith('shared-') && block.kind === 'shared' && index === Number(instructionScope.slice(7))) return { ...block, groups: update(block.groups) };
          if (block.kind === 'method') return { ...block, methods: block.methods.map(method => method.id === instructionScope ? { ...method, instructionGroups: update(method.instructionGroups) } : method) };
          return block;
        }) });
  }
  function setIngredientGroups(update: (groups: RecipeDoc['recipe']['ingredientGroups']) => RecipeDoc['recipe']['ingredientGroups']) {
    setRecipe(recipe => ingredientScope === 'shared' || !recipe.instructionSequence
      ? { ...recipe, ingredientGroups: update(recipe.ingredientGroups) }
      : { ...recipe, instructionSequence: recipe.instructionSequence.map(block => block.kind === 'method'
          ? { ...block, methods: block.methods.map(method => method.id === ingredientScope ? { ...method, ingredientGroups: update(method.ingredientGroups || []) } : method) }
          : block) });
  }
  function setMethods(update: (methods: RecipeMethodDoc[]) => RecipeMethodDoc[]) {
    setRecipe(recipe => ({ ...recipe, instructionSequence: (recipe.instructionSequence || []).map(block => block.kind === 'method' ? { ...block, methods: update(block.methods) } : block) }));
  }
  function createAlternativeMethods() {
    const methodId = () => `method_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const ovenId = methodId();
    const grillId = methodId();
    setEditorMethodId(ovenId); setInstructionScope(ovenId);
    setDoc(old => {
      const method = (id: string, name: string): RecipeMethodDoc => ({ id, name, instructionGroups: [{ steps: [{ id: `step_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`, text: '' }] }] });
      const { instructionGroups, ...rest } = old.recipe;
      return { ...old, schemaVersion: 3, recipe: { ...rest, instructionSequence: [{ kind: 'shared', groups: instructionGroups || [] }, { kind: 'method', methods: [method(ovenId, 'Oven'), method(grillId, 'Grill')] }], defaultMethodId: ovenId } };
    });
  }
  function addMethod() {
    const id = `method_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
    setMethods(methods => [...methods, { id, name: `Method ${methods.length + 1}`, instructionGroups: [{ steps: [{ id: `step_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`, text: '' }] }] }]);
  }
  function addSharedSection() {
    const index = doc.recipe.instructionSequence?.length || 0;
    setRecipe(recipe => ({ ...recipe, instructionSequence: [...(recipe.instructionSequence || []), { kind: 'shared', groups: [{ name: 'Finish', steps: [{ id: `step_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`, text: '' }] }] }] }));
    setInstructionScope(`shared-${index}`);
  }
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
      const defaultMethod = next.recipe.defaultMethodId || next.recipe.instructionSequence?.find(block => block.kind === 'method')?.methods[0]?.id || '';
      setEditorMethodId(defaultMethod); setInstructionScope(defaultMethod);
      setTagsText(next.recipe.tags?.join(', ') || ''); setNotesText((next.recipe.notes || []).map(note => note.text).join('\n'));
      setBaseline(JSON.stringify(next)); setLoaded(true);
    }).catch(reason => { if (active) { setError(reason instanceof Error ? reason.message : 'The recipe could not be loaded.'); setLoadFailed(true); setLoaded(true); } });
    return () => { active = false; };
  }, [id, duplicateId]);

  const dirty = pendingInstructionReviews.size > 0 || JSON.stringify(doc) !== baseline || tagsText !== (doc.recipe.tags || []).join(', ') || notesText !== (doc.recipe.notes || []).map(note => note.text).join('\n');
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
    const methodBlocks = recipe.instructionSequence?.filter((block): block is Extract<NonNullable<RecipeDoc['recipe']['instructionSequence']>[number], { kind: 'method' }> => block.kind === 'method') || [];
    const hasCompleteGroup = (ingredients: RecipeDoc['recipe']['ingredientGroups']) => ingredients.some(group => group.items.length && group.items.every(item => item.name.trim() && item.display.trim()));
    if (!hasCompleteGroup(recipe.ingredientGroups) || methodBlocks.some(block => block.methods.some(method => method.ingredientGroups?.length && !hasCompleteGroup(method.ingredientGroups)))) { setError('Each ingredient scope needs a complete ingredient group.'); return; }
    const instructionSets = methodBlocks.length ? methodBlocks.flatMap(block => block.methods.map(method => method.instructionGroups)) : [recipe.instructionGroups || []];
    if (instructionSets.some(instructions => !instructions.some(group => group.steps.length && group.steps.every(step => step.text.trim())))) { setError('Each cooking method needs at least one complete instruction group.'); return; }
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
      const defaultMethod = latest.payload.recipe.defaultMethodId || latest.payload.recipe.instructionSequence?.find(block => block.kind === 'method')?.methods[0]?.id || '';
      setEditorMethodId(defaultMethod); setInstructionScope(defaultMethod);
      setTagsText(latest.payload.recipe.tags?.join(', ') || ''); setNotesText((latest.payload.recipe.notes || []).map(note => note.text).join('\n'));
      setBaseline(JSON.stringify(latest.payload)); setPendingInstructionReviews(new Set()); setEditorEpoch(value => value + 1); setConflict(false); setError('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The latest recipe could not be loaded.'); }
    finally { setBusy(false); }
  }

  if (!loaded) return <section className="detail-message" aria-live="polite"><h2>Loading editor…</h2></section>;
  if (loadFailed) return <section className="detail-message" role="alert"><h2>Recipe unavailable</h2><p>{error}</p><button onClick={onCancel}>{duplicateId ? 'Back to recipe' : 'Back to cookbook'}</button></section>;
  const sharedGroups = doc.recipe.ingredientGroups;
  const methodBlocks = doc.recipe.instructionSequence?.filter((block): block is Extract<NonNullable<RecipeDoc['recipe']['instructionSequence']>[number], { kind: 'method' }> => block.kind === 'method') || [];
  const methods = methodBlocks.flatMap(block => block.methods);
  const selectedMethod = methods.find(method => method.id === editorMethodId) || methods[0];
  const groups = ingredientScope === 'shared' || !methods.length ? sharedGroups : methods.find(method => method.id === ingredientScope)?.ingredientGroups || [];
  const instructionGroups = methods.length
    ? doc.recipe.instructionSequence?.flatMap((block, index) => instructionScope === `shared-${index}` && block.kind === 'shared' ? [block.groups] : block.kind === 'method' ? block.methods.filter(method => method.id === instructionScope).map(method => method.instructionGroups) : [])[0] || selectedMethod?.instructionGroups || []
    : doc.recipe.instructionGroups || [];
  const instructionScopes = doc.recipe.instructionSequence?.flatMap((block, index) => block.kind === 'shared' ? [{ id: `shared-${index}`, label: `Shared steps · section ${index + 1}` }] : block.methods.map(method => ({ id: method.id, label: method.name }))) || [];
  const ingredientNames = new Map([...sharedGroups, ...methods.flatMap(method => method.ingredientGroups || [])].flatMap(group => group.items.map(item => [item.id, item.name] as const)));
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
    {!doc.recipe.instructionSequence && <fieldset className="editor-card" disabled={!!duplicate || busy}><legend>Alternative cooking methods</legend><p className="editor-hint">Move the current instructions into shared preparation, then add named methods with their own steps. Existing ingredient and step IDs stay intact.</p><button type="button" className="secondary" onClick={createAlternativeMethods}>Create alternative methods</button></fieldset>}
    {methods.length > 0 && <fieldset className="editor-card" disabled={!!duplicate || busy}><legend>Manage cooking methods</legend><label>Default method<select style={inputStyle} value={String(doc.recipe.defaultMethodId || '')} onChange={event => setRecipe(recipe => ({ ...recipe, defaultMethodId: event.target.value }))}>{methods.map(method => <option key={method.id} value={method.id}>{method.name || 'Unnamed method'}</option>)}</select></label><p className="editor-hint">The default opens first in recipe detail and cook mode. Keep at least two methods.</p>
      {methods.map((method, index) => <div className="editable-group" key={method.id}><label>{`Method ${index + 1} name`}<input required maxLength={200} style={inputStyle} value={method.name} onChange={event => setMethods(current => current.map(value => value.id === method.id ? { ...value, name: event.target.value } : value))} /></label><button type="button" className="secondary" disabled={methods.length <= 2 || busy} onClick={() => { const next = methods.filter(value => value.id !== method.id); setMethods(() => next); if (doc.recipe.defaultMethodId === method.id) setRecipe(recipe => ({ ...recipe, defaultMethodId: next[0].id })); if (instructionScope === method.id) { setInstructionScope(next[0].id); setEditorMethodId(next[0].id); } }}>Remove method</button></div>)}
      <button type="button" className="secondary" disabled={methods.length >= 20} onClick={addMethod}>Add method</button>
    </fieldset>}
    <fieldset className="editor-card" disabled={!!duplicate || busy}><legend>Ingredients</legend><p className="editor-hint">Keep quantities and original units as shown. Group order is preserved in the saved recipe.</p>
      {methods.length > 0 && <label>Ingredient scope<select style={inputStyle} value={ingredientScope} onChange={event => setIngredientScope(event.target.value)}><option value="shared">Shared ingredients</option>{methods.map(method => <option key={method.id} value={method.id}>{method.name} additions</option>)}</select></label>}
      {groups.map((group, gi) => <section className="editable-group" key={`i-${ingredientScope}-${gi}`}><div className="editor-group-head"><label>Group name<input style={inputStyle} value={group.name || ''} onChange={event => setIngredientGroups(current => current.map((value, i) => i === gi ? { ...value, name: event.target.value || undefined } : value))} /></label><button type="button" className="secondary" disabled={gi === 0 || busy} aria-label={`Move ingredient group ${gi + 1} up`} onClick={() => setIngredientGroups(current => { const next = [...current]; [next[gi - 1], next[gi]] = [next[gi], next[gi - 1]]; return next; })}>↑</button></div>
        {group.items.map((item, ii) => <div className="editor-row ingredient-editor-row" key={item.id}><label>Ingredient<input required style={inputStyle} value={item.name} onChange={event => setIngredientGroups(current => current.map((value, i) => i === gi ? { ...value, items: value.items.map((entry, j) => j === ii ? { ...entry, name: event.target.value } : entry) } : value))} /></label><label>Display text<input required style={inputStyle} value={item.display} onChange={event => setIngredientGroups(current => current.map((value, i) => i === gi ? { ...value, items: value.items.map((entry, j) => j === ii ? { ...entry, display: event.target.value } : entry) } : value))} /></label><MeasurementFields value={item.measurement as Measure} onChange={measurement => setIngredientGroups(current => current.map((value, i) => i === gi ? { ...value, items: value.items.map((entry, j) => j === ii ? { ...entry, measurement } : entry) } : value))} /><button type="button" className="secondary" aria-label={`Remove ${item.name || 'ingredient'}`} onClick={() => setIngredientGroups(current => current.map((value, i) => i === gi ? { ...value, items: value.items.filter((_, j) => j !== ii) } : value))}>Remove</button></div>)}
        <button type="button" className="secondary" onClick={() => setIngredientGroups(current => current.map((value, i) => i === gi ? { ...value, items: [...value.items, { id: crypto.randomUUID(), name: '', display: '', measurement: { quantity: { kind: 'unspecified' }, approximate: false }, optional: false }] } : value))}>Add ingredient</button>
      </section>)}
      <button type="button" className="secondary" onClick={() => setIngredientGroups(current => [...current, { name: '', items: [{ id: crypto.randomUUID(), name: '', display: '', measurement: { quantity: { kind: 'unspecified' }, approximate: false }, optional: false }] }])}>Add ingredient group</button>
    </fieldset>
    <fieldset className="editor-card" disabled={!!duplicate || busy}><legend>Instructions</legend>
      {methods.length > 0 && <><label>Instruction scope<select style={inputStyle} value={instructionScope} onChange={event => { const value = event.target.value; setInstructionScope(value); if (!value.startsWith('shared-')) setEditorMethodId(value); }}><option value="">Choose instructions</option>{instructionScopes.map(scope => <option key={scope.id} value={scope.id}>{scope.label}</option>)}</select></label><p className="editor-hint">Shared sections remain in sequence. Edit one shared section or one named method at a time.</p><button type="button" className="secondary" onClick={addSharedSection}>Add shared section after current sequence</button></>}
      {instructionGroups.map((group, gi) => <section className="editable-group" key={`s-${instructionScope || selectedMethod?.id || 'single'}-${gi}`}><label>Group name<input style={inputStyle} value={group.name || ''} onChange={event => setInstructionGroups(current => current.map((value, i) => i === gi ? { ...value, name: event.target.value || undefined } : value))} /></label>
      {group.steps.map((step, si) => <StepContentEditor key={`${editorEpoch}-${step.id}`} step={step as EditableStep} index={si} ingredientNames={ingredientNames} onPendingChange={pending => setPendingInstructionReviews(current => { const next = new Set(current); if (pending) next.add(step.id); else next.delete(step.id); return next; })} onApply={next => setInstructionGroups(current => current.map((value, i) => i === gi ? { ...value, steps: value.steps.map((entry, j) => j === si ? next : entry) } : value))} onMoveUp={() => setInstructionGroups(current => current.map((value, i) => { if (i !== gi) return value; const next = [...value.steps]; [next[si - 1], next[si]] = [next[si], next[si - 1]]; return { ...value, steps: next }; }))} onRemove={() => { setPendingInstructionReviews(current => { const next = new Set(current); next.delete(step.id); return next; }); setInstructionGroups(current => current.map((value, i) => i === gi ? { ...value, steps: value.steps.filter((_, j) => j !== si) } : value)); }} />)}
      <button type="button" className="secondary" onClick={() => setInstructionGroups(current => current.map((value, i) => i === gi ? { ...value, steps: [...value.steps, { id: crypto.randomUUID(), text: '' }] } : value))}>Add step</button>
    </section>)}<button type="button" className="secondary" onClick={() => setInstructionGroups(current => [...current, { name: '', steps: [{ id: crypto.randomUUID(), text: '' }] }])}>Add instruction group</button></fieldset>
    <fieldset className="editor-card" disabled={!!duplicate || busy}><legend>Personal notes</legend><label>Notes, one per line<textarea style={inputStyle} rows={5} value={notesText} onChange={event => setNotesText(event.target.value)} /></label></fieldset>
    {pendingInstructionReviews.size > 0 && <p className="editor-error" role="status">Review or cancel changed instructions before saving.</p>}
    <div className="actions"><button type="submit" disabled={busy || !!duplicate || pendingInstructionReviews.size > 0}>{busy ? 'Saving…' : id ? 'Save changes' : 'Create recipe'}</button><button type="button" className="secondary" disabled={busy} onClick={leave}>Cancel</button></div>
  </form>;
}
