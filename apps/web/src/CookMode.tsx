import { useEffect, useRef, useState } from 'react';
import type { Ingredient } from '@mise/core/quantity';
import type { CookSession } from './cookSession';
import { useKitchenTimers } from './KitchenTimers';
import { useScreenWakeLock } from './useScreenWakeLock';

type QuantityReference = { original: string; quantity: { kind: 'full' | 'fraction'; value?: { n: number; d: number } } };
type CookStepContent = { kind: 'text'; text: string } | ({ kind: 'ingredient_quantity'; id: string; ingredientId: string } & QuantityReference);
type CookStep = { id: string; text: string; content?: CookStepContent[]; duration?: { display: string }; temperatures?: { display: string }[]; timerSuggestions?: { id: string; label: string; seconds: number }[] };
type CookModeRecipe = {
  title: string;
  description?: string;
  category?: string;
  cuisine?: string;
  tags?: string[];
  yield?: { display: string };
  times?: Record<string, { display: string }>;
  methodTimes?: Record<string, { display: string }>;
  equipment?: string[];
  notes?: { kind: string; text: string }[];
  ingredientGroups: { name?: string; items: Ingredient[] }[];
  instructionGroups: { name?: string; steps: CookStep[] }[];
  selectedMethod?: { id: string; name: string };
};

export function CookMode({ recipeId, recipe, session, storageAvailable, methodOptions = [], selectedMethodId = '', onMethodChange, formatIngredient, formatInline, quantityNoticeVisible, onSessionChange, onStartOver, onExit }: {
  recipeId: string;
  recipe: CookModeRecipe;
  session: CookSession;
  storageAvailable: boolean;
  methodOptions?: { id: string; name: string }[];
  selectedMethodId?: string;
  onMethodChange?: (methodId: string) => void;
  formatIngredient: (item: Ingredient) => string;
  formatInline: (reference: Extract<CookStepContent, { kind: 'ingredient_quantity' }>) => string;
  quantityNoticeVisible: boolean;
  onSessionChange: (change: Partial<Pick<CookSession, 'activeStepId' | 'checkedIngredientIds' | 'targetServings'>>) => void;
  onStartOver: () => void;
  onExit: () => void;
}) {
  const steps = recipe.instructionGroups.flatMap(group => group.steps);
  const activeStepId = session.activeStepId;
  const checkedIds = new Set(session.checkedIngredientIds);
  const timers = useKitchenTimers();
  const runningTimerCount = timers.timers.filter(timer => timer.status === 'running').length;
  const screenWake = useScreenWakeLock();
  const [timerError, setTimerError] = useState<{ stepId: string; message: string } | null>(null);
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false);
  const [currentStepOffscreen, setCurrentStepOffscreen] = useState(false);
  const stepNodes = useRef(new Map<string, HTMLButtonElement>());
  const ingredientsDialog = useRef<HTMLDialogElement>(null);
  const startOverDialog = useRef<HTMLDialogElement>(null);
  const methodChangeDialog = useRef<HTMLDialogElement>(null);
  const [pendingMethodId, setPendingMethodId] = useState('');
  const activeIndex = Math.max(0, steps.findIndex(step => step.id === activeStepId));

  useEffect(() => {
    const updateCurrentStepVisibility = () => {
      const node = stepNodes.current.get(activeStepId);
      if (!node) { setCurrentStepOffscreen(false); return; }
      const bounds = node.getBoundingClientRect();
      const visible = bounds.bottom > 72 && bounds.top < window.innerHeight - 88;
      setCurrentStepOffscreen(!visible);
    };
    updateCurrentStepVisibility();
    window.addEventListener('scroll', updateCurrentStepVisibility, { passive: true });
    window.addEventListener('resize', updateCurrentStepVisibility);
    return () => {
      window.removeEventListener('scroll', updateCurrentStepVisibility);
      window.removeEventListener('resize', updateCurrentStepVisibility);
    };
  }, [activeStepId]);

  useEffect(() => {
    if (activeStepId) stepNodes.current.get(activeStepId)?.focus();
  }, []);

  function scrollToStep(index: number) {
    const step = steps[index];
    if (!step) return;
    onSessionChange({ activeStepId: step.id });
    stepNodes.current.get(step.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function toggleIngredient(id: string) {
    const next = new Set(checkedIds);
    if (next.has(id)) next.delete(id); else next.add(id);
    onSessionChange({ checkedIngredientIds: [...next] });
  }

  function checklist() {
    return recipe.ingredientGroups.map((group, groupIndex) => <section className="cook-ingredient-group" key={`${group.name || 'ingredients'}-${groupIndex}`}>
      <h3>{group.name || `Ingredients ${recipe.ingredientGroups.length > 1 ? groupIndex + 1 : ''}`}</h3>
      <ul>{group.items.map(item => {
        const display = formatIngredient(item);
        const readableDisplay = display.toLocaleLowerCase().includes(item.name.toLocaleLowerCase()) ? display : `${display} ${item.name}`;
        return <li key={item.id}>
          <label className={checkedIds.has(item.id) ? 'cook-ingredient checked' : 'cook-ingredient'}>
            <input type="checkbox" checked={checkedIds.has(item.id)} onChange={() => toggleIngredient(item.id)} />
            <span><strong>{readableDisplay}</strong>{item.preparation && <small>{item.preparation}</small>}{item.optional && <small>optional</small>}</span>
          </label>
        </li>;
      })}</ul>
    </section>);
  }

  function stepContent(step: CookStep) {
    if (!step.content?.length) return step.text;
    return step.content.map((part, partIndex) => part.kind === 'text'
      ? <span key={`text-${partIndex}`}>{part.text}</span>
      : <span className="ingredient-quantity" key={part.id}>{formatInline(part)}</span>);
  }

  return <section className="cook-mode" aria-label="Cooking mode">
    <header className="cook-mode-header">
      <div className="cook-mobile-session-actions">
        <button type="button" className="secondary cook-mobile-back" aria-label="Exit cooking" onClick={onExit}>← Recipe</button>
        <div className="cook-session-settings">
          <button type="button" className="cook-session-settings-trigger" aria-label="Session settings" aria-expanded={mobileSettingsOpen} aria-controls="cook-session-settings-panel" onClick={() => setMobileSettingsOpen(open => !open)}><span aria-hidden="true">⋯</span></button>
          {mobileSettingsOpen && <div id="cook-session-settings-panel" className="cook-session-settings-panel">
            <div className="screen-wake-control">
              <button type="button" className="secondary" aria-pressed={screenWake.enabled} onClick={screenWake.toggle}>{screenWake.enabled ? 'Turn off screen wake' : 'Keep screen awake'}</button>
              <p role="status" aria-live="polite">{screenWake.status}</p>
            </div>
            <button type="button" className="secondary" onClick={() => startOverDialog.current?.showModal()}>Start over</button>
          </div>}
        </div>
      </div>
      <div>
        <p className="eyebrow">COOK MODE{recipe.category ? ` · ${recipe.category}` : ''}{recipe.cuisine ? ` · ${recipe.cuisine}` : ''}</p>
        <h1>{recipe.title}</h1>
        {(recipe.yield?.display || session.targetServings || recipe.times) && <div className="recipe-facts cook-mode-facts">
          {session.targetServings && <span><b>Target servings</b> {session.targetServings}</span>}
          {recipe.yield?.display && <span><b>{session.targetServings ? 'Original yield' : 'Yield'}</b> {recipe.yield.display}</span>}
          {recipe.times && Object.entries(recipe.times).filter(([, value]) => value?.display).map(([name, value]) => <span key={name}><b>{name}</b> {value.display}</span>)}
          {recipe.methodTimes && Object.entries(recipe.methodTimes).filter(([, value]) => value?.display).map(([name,value])=><span key={`method-${name}`}><b>{recipe.selectedMethod?.name} {name}</b> {value.display}</span>)}
        </div>}
        {methodOptions.length > 1 && <label className="method-selector">Cooking method<select aria-label="Cooking method" value={selectedMethodId} onChange={event => { setPendingMethodId(event.target.value); methodChangeDialog.current?.showModal(); }}><option value={selectedMethodId}>{recipe.selectedMethod?.name || methodOptions.find(method => method.id === selectedMethodId)?.name}</option>{methodOptions.filter(method => method.id !== selectedMethodId).map(method => <option key={method.id} value={method.id}>{method.name}</option>)}</select></label>}
        {recipe.description && <p className="cook-mode-description">{recipe.description}</p>}
        {recipe.tags?.length ? <ul className="recipe-tags cook-mode-tags" aria-label="Recipe tags">{recipe.tags.map(tag => <li key={tag}>{tag}</li>)}</ul> : null}
      </div>
      <div className="cook-mode-header-actions">
        <div className="screen-wake-control">
          <button type="button" className="secondary" aria-pressed={screenWake.enabled} onClick={screenWake.toggle}>{screenWake.enabled ? 'Turn off screen wake' : 'Keep screen awake'}</button>
          <p role="status" aria-live="polite">{screenWake.status}</p>
        </div>
        <button type="button" className="secondary" onClick={() => startOverDialog.current?.showModal()}>Start over</button>
        <button type="button" className="secondary cook-exit" onClick={onExit}>Exit cooking</button>
      </div>
    </header>

    <nav className="cook-mobile-controls" aria-label="Cooking controls">
      <button type="button" aria-label={`Ingredients ${checkedIds.size} of ${recipe.ingredientGroups.reduce((count, group) => count + group.items.length, 0)} checked`} onClick={() => ingredientsDialog.current?.showModal()}><span aria-hidden="true">☷</span><small>{checkedIds.size}/{recipe.ingredientGroups.reduce((count, group) => count + group.items.length, 0)}</small></button>
      <button type="button" aria-label="Previous step" disabled={activeIndex <= 0} onClick={() => scrollToStep(activeIndex - 1)}><span aria-hidden="true">←</span></button>
      <button type="button" aria-label={`Return to active step ${activeIndex + 1} of ${steps.length}${currentStepOffscreen ? ', currently off screen' : ''}`} onClick={() => scrollToStep(activeIndex)}>{activeIndex + 1} / {steps.length}</button>
      <button type="button" aria-label="Next step" disabled={activeIndex >= steps.length - 1} onClick={() => scrollToStep(activeIndex + 1)}><span aria-hidden="true">→</span></button>
      <button type="button" aria-label={`Timers${runningTimerCount ? `, ${runningTimerCount} running` : ''}`} onClick={() => timers.openPanel()}><span aria-hidden="true">◷</span>{runningTimerCount > 0 && <small>{runningTimerCount}</small>}</button>
    </nav>
    {!storageAvailable && <p className="quantity-notice" role="status">Browser storage is unavailable. Cooking progress will stay in memory until you leave or reload this page.</p>}

    <div className="cook-mode-layout">
      <aside className="cook-ingredient-panel" aria-label="Ingredient checklist">
        <h2>Ingredients</h2>
        <div className="cook-ingredient-scroll">{checklist()}</div>
      </aside>

      <section className="cook-instructions" aria-label="Instructions">
        {quantityNoticeVisible && <p className="quantity-notice">Only linked instruction quantities adjust; amounts left in prose remain as written when servings or measurement units change.</p>}
        <nav className="cook-step-navigation" aria-label="Step navigation">
          <button type="button" className="secondary" aria-label="Previous step" disabled={activeIndex <= 0} onClick={() => scrollToStep(activeIndex - 1)}>← Previous</button>
          <button type="button" className="secondary" aria-label={`Return to active step ${activeIndex + 1} of ${steps.length}`} onClick={() => scrollToStep(activeIndex)}>{activeIndex + 1} / {steps.length}</button>
          <button type="button" className="secondary" aria-label="Next step" disabled={activeIndex >= steps.length - 1} onClick={() => scrollToStep(activeIndex + 1)}>Next →</button>
          <button type="button" className="secondary" aria-label={`Timers${runningTimerCount ? `, ${runningTimerCount} running` : ''}`} onClick={() => timers.openPanel()}>Timers{runningTimerCount ? ` · ${runningTimerCount}` : ''}</button>
        </nav>
        <div className="cook-instruction-groups">
          {recipe.instructionGroups.map((group, groupIndex) => <section className="cook-instruction-group" key={`${group.name || 'method'}-${groupIndex}`}>
            <h2>{group.name || `Method ${recipe.instructionGroups.length > 1 ? groupIndex + 1 : ''}`}</h2>
            <ol>{group.steps.map(step => <li key={step.id}>
              <button
                type="button"
                className={activeStepId === step.id ? 'cook-step active' : 'cook-step'}
                aria-current={activeStepId === step.id ? 'step' : undefined}
                onClick={() => onSessionChange({ activeStepId: step.id })}
                ref={node => { if (node) stepNodes.current.set(step.id, node); else stepNodes.current.delete(step.id); }}
              >{stepContent(step)}</button>
              <div className="cook-step-metadata">
                {step.duration && <span>{step.duration.display}</span>}
                {step.temperatures?.map((temperature, index) => <span key={`${step.id}-temperature-${index}`}>{temperature.display}</span>)}
              </div>
              {step.timerSuggestions?.map(suggestion => {
                const association = { recipeId, recipeTitle: recipe.title, stepId: step.id, stepLabel: `Step ${steps.indexOf(step) + 1}` };
                const timerDraft = { label: suggestion.label, seconds: suggestion.seconds, association, sourceKey: `${recipeId}:${step.id}:${suggestion.id}` };
                return <div className="step-timer-suggestion" key={suggestion.id}><span>{suggestion.label} · {Math.ceil(suggestion.seconds / 60)} min</span><button type="button" onClick={() => { const message = timers.startTimer(timerDraft); setTimerError(message ? { stepId: step.id, message } : null); }}>Start timer</button><button type="button" className="secondary" onClick={() => timers.openPanel(timerDraft)}>Adjust</button></div>;
              })}
              {timerError?.stepId === step.id ? <p className="quantity-notice cook-timer-error" role="status" aria-live="polite">{timerError.message}</p> : null}
            </li>)}</ol>
          </section>)}
        </div>
        {recipe.equipment?.length ? <section className="detail-notes cook-mode-details"><h2>Equipment</h2><ul>{recipe.equipment.map(item => <li key={item}>{item}</li>)}</ul></section> : null}
        {recipe.notes?.length ? <section className="detail-notes cook-mode-details"><h2>Notes</h2>{recipe.notes.map((note, index) => <p key={`${note.kind}-${index}`}>{note.text}</p>)}</section> : null}
      </section>
    </div>

    <dialog
      className="cook-ingredients-dialog"
      ref={ingredientsDialog}
      aria-labelledby="cook-ingredients-title"
      onClick={event => { if (event.target === event.currentTarget) ingredientsDialog.current?.close(); }}
    >
      <div className="cook-ingredients-sheet">
        <header><h2 id="cook-ingredients-title">Ingredients</h2><button type="button" className="secondary" onClick={() => ingredientsDialog.current?.close()}>Close</button></header>
        <div className="cook-ingredient-scroll">{checklist()}</div>
      </div>
    </dialog>
    <dialog className="lifecycle-dialog" ref={startOverDialog} aria-labelledby="cook-start-over-title">
      <h2 id="cook-start-over-title">Start over with {recipe.title}?</h2>
      <p>This resets this recipe’s active step, ingredient checklist, and serving adjustment. Other recipes, measurement preferences, and timers are unchanged.</p>
      <div className="actions">
        <button type="button" className="secondary" autoFocus onClick={() => startOverDialog.current?.close()}>Cancel</button>
        <button type="button" onClick={() => { onStartOver(); startOverDialog.current?.close(); }}>Start over</button>
      </div>
    </dialog>
    <dialog className="lifecycle-dialog" ref={methodChangeDialog} aria-labelledby="cook-method-change-title">
      <h2 id="cook-method-change-title">Switch cooking method?</h2>
      <p>Your progress for this method will be preserved. The other method resumes where you left it, or starts at its first step. Running timers will continue unchanged.</p>
      <div className="actions"><button type="button" className="secondary" autoFocus onClick={() => { setPendingMethodId(''); methodChangeDialog.current?.close(); }}>Keep current method</button><button type="button" onClick={() => { if (pendingMethodId) onMethodChange?.(pendingMethodId); setPendingMethodId(''); methodChangeDialog.current?.close(); }}>Switch method</button></div>
    </dialog>
  </section>;
}
