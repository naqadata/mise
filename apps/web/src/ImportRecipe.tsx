import { Button, Card, Loading, Notice } from './components/ui';
import { useState } from 'react';

type Group<T> = { name?: string } & T;
type TimerSuggestion = { id: string; label: string; seconds: number };
type Step = { id: string; text: string; content?: ({kind:'text';text:string}|{kind:'ingredient_quantity';original:string;ingredientId:string;quantity:unknown;id:string})[]; timerSuggestions?: TimerSuggestion[] };
type Method = { id: string; name: string; ingredientGroups?: Group<{items: {id: string; display: string}[]}>[]; instructionGroups: Group<{steps: Step[]}>[]; equipment?: string[] };
type Recipe = { title: string; description?: string; ingredientGroups: Group<{items: {id: string; display: string}[]}>[]; instructionGroups?: Group<{steps: Step[]}>[]; instructionSequence?: ({kind:'shared';groups:Group<{steps:Step[]}>[]}|{kind:'method';methods:Method[]})[]; defaultMethodId?: string; notes?: {kind: string; text: string}[] };
type Preview = { submissionId: string; payload: { schemaVersion: 1 | 2 | 3; recipe: Recipe }; duplicate: { id: string; title: string } | null };
type Result = { status: string; recipeId?: string | null; duplicate?: { id: string; title: string } };

async function send(path: string, body: string) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, cache: 'no-store' });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'The request could not be completed.');
  return result;
}

export function ImportRecipe() {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<Result | null>(null);

  async function inspect() {
    setBusy(true); setMessage(''); setPreview(null); setConfirmed(false); setResult(null);
    try { setPreview(await send('/api/imports/preview', text) as Preview); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Preview failed.'); }
    finally { setBusy(false); }
  }
  async function save(copy: boolean) {
    if (!preview || !confirmed) return;
    setBusy(true); setMessage('');
    try {
      const response = await send('/api/imports/confirm', JSON.stringify({ confirmed: true, submission: {
        submissionId: preview.submissionId, payload: preview.payload, duplicatePolicy: copy ? 'allow_identical' : 'review',
      } })) as Result;
      setResult(response);
      if (response.status === 'duplicate' && response.duplicate) setPreview({ ...preview, duplicate: response.duplicate });
      else setPreview(null);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Save failed. Try again.'); }
    finally { setBusy(false); }
  }
  function cancel() { setText(''); setPreview(null); setConfirmed(false); setResult(null); setMessage('Import cancelled. Nothing was saved.'); }

  return <Card className="import-card" aria-labelledby="import-heading" aria-busy={busy}>
    <p className="eyebrow">MANUAL IMPORT</p>
    <h2 id="import-heading">Import a recipe</h2>
    <p>Paste a portable Mise v1, v2 or v3 recipe JSON document, then review it before saving.</p>
    <label htmlFor="recipe-json">Recipe JSON</label>
    <textarea id="recipe-json" value={text} disabled={busy} spellCheck={false} onChange={(event) => {
      setText(event.target.value); setPreview(null); setConfirmed(false); setResult(null); setMessage('');
    }} placeholder="Paste recipe JSON here" />
    <div className="actions"><Button type="button" disabled={busy || !text.trim()} onClick={inspect}>{busy ? <Loading label="Previewing recipe" /> : 'Preview recipe'}</Button>
      <Button type="button" className="secondary" disabled={busy || !text} onClick={cancel}>Cancel</Button></div>
    {message && <Notice tone="error" className="notice">{message}</Notice>}
    {result && result.status !== 'duplicate' && <Notice tone="success" className="notice">{result.status === 'replayed' ? 'This submission was already processed.' : 'Recipe saved.'}</Notice>}
    {preview && <div className="preview" aria-labelledby="preview-heading">
      <h3 id="preview-heading">Review: {preview.payload.recipe.title}</h3>
      <p>Recipe contract version {preview.payload.schemaVersion}</p>
      <p>Review every field, including quantities, instructions, notes and source details.</p>
      {preview.payload.recipe.description && <p>{preview.payload.recipe.description}</p>}
      <h4>Ingredients</h4>
      {preview.payload.recipe.ingredientGroups.map((group, index) => <div key={index}>
        {group.name && <strong>{group.name}</strong>}
        <ul>{group.items.map(item => <li key={item.id}>{item.display}</li>)}</ul>
      </div>)}
      <h4>Instructions</h4>
      {(preview.payload.recipe.instructionSequence || [{kind:'shared' as const,groups:preview.payload.recipe.instructionGroups || []}]).map((block, blockIndex) => block.kind === 'shared' ? <section key={`shared-${blockIndex}`}><h4>{preview.payload.recipe.instructionSequence ? 'Shared instructions' : undefined}</h4>{block.groups.map((group,index)=><div key={index}>{group.name && <strong>{group.name}</strong>}<ol>{group.steps.map(step=><li key={step.id}>{step.text}{step.timerSuggestions?.length?<ul aria-label="Timer suggestions">{step.timerSuggestions.map(timer=><li key={timer.id}>{timer.label} — {timer.seconds} seconds</li>)}</ul>:null}</li>)}</ol></div>)}</section> : <section key={`methods-${blockIndex}`}><h4>Cooking methods</h4>{block.methods.map(method=><article key={method.id}><h5>{method.name}{method.id===preview.payload.recipe.defaultMethodId?' (default)':''}</h5>{method.ingredientGroups?.map((group,index)=><div key={index}><strong>{group.name||'Method additions'}</strong><ul>{group.items.map(item=><li key={item.id}>{item.display}</li>)}</ul></div>)}{method.equipment?.length?<p>Equipment: {method.equipment.join(', ')}</p>:null}{method.instructionGroups.map((group,index)=><div key={index}>{group.name&&<strong>{group.name}</strong>}<ol>{group.steps.map(step=><li key={step.id}>{step.text}{step.timerSuggestions?.length?<ul aria-label="Timer suggestions">{step.timerSuggestions.map(timer=><li key={timer.id}>{timer.label} — {timer.seconds} seconds</li>)}</ul>:null}</li>)}</ol></div>)}</article>)}</section>)}
      {preview.payload.recipe.notes?.length ? <><h4>Notes</h4><ul>{preview.payload.recipe.notes.map((note, index) => <li key={index}>{note.text}</li>)}</ul></> : null}
      <details><summary>Review all recipe data and source details</summary><pre tabIndex={0}>{JSON.stringify(preview.payload, null, 2)}</pre></details>
      {preview.duplicate && <p className="notice" role="status">An identical recipe already exists: {preview.duplicate.title}. You can cancel or deliberately save another copy.</p>}
      <label className="consent"><input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />
        I reviewed this recipe. It is complete and clear, and I approve saving it as shown.</label>
      <div className="actions"><Button type="button" disabled={busy || !confirmed} onClick={() => save(Boolean(preview.duplicate))}>{busy ? <Loading label="Saving recipe" /> : preview.duplicate ? 'Save another copy' : 'Save recipe as shown'}</Button>
        <Button type="button" className="secondary" disabled={busy} onClick={cancel}>Cancel import</Button></div>
    </div>}
  </Card>;
}
