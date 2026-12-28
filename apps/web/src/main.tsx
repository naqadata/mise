import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { ImportRecipe } from './ImportRecipe';
import { RecipeDetail } from './RecipeDetail';
import { RecipeEditor } from './RecipeEditor';
import { KitchenTimersProvider, useKitchenTimers } from './KitchenTimers';

type Health = { status: string; service: string };
type ConnectionState = 'checking' | 'online' | 'offline';
type Section = 'cookbook' | 'favorites' | 'recent' | 'categories' | 'settings' | 'detail' | 'editor';
type RecipeItem = { id: string; payload: { recipe: { title: string; description?: string; category?: string } } };
type RecipeList = { items: RecipeItem[]; categoryIdentities: Record<string, string>; total: number; categories: Category[]; tags: Category[] };
type Category = { identity: string; label: string; count: number };
type LibraryView = 'grid' | 'list';
type SortOrder = 'relevance' | 'name' | 'added' | 'modified' | 'time';
type LibrarySnapshot = { section: 'cookbook' | 'favorites' | 'recent' | 'categories'; query: string; selectedCategory: string; selectedTag: string; maxMinutes: string; sort: SortOrder; favoritesOnly: boolean; libraryView: LibraryView; loadedCount: number; scrollY: number };

function readLibraryView(): LibraryView {
  try { return localStorage.getItem('mise.libraryView') === 'list' ? 'list' : 'grid'; }
  catch { return 'grid'; }
}

function readFavoriteIds(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('mise.favoriteIds') || '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

function Icon({ name }: { name: 'grid' | 'list' | 'search' | 'filters' }) {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{name === 'grid' ? <><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><rect x="14" y="14" width="7" height="7" /></> : name === 'list' ? <><path d="M9 6h12M9 12h12M9 18h12" /><path d="M3 6h2M3 12h2M3 18h2" /></> : name === 'search' ? <><circle cx="11" cy="11" r="7" /><path d="m16 16 5 5" /></> : <><path d="M4 6h16M4 12h16M4 18h16" /><path d="M8 4v4M16 10v4M10 16v4" /></>}</svg>;
}

function App() {
  const kitchenTimers = useKitchenTimers();
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'system');
  const [section, setSection] = useState<Section>(() => new URLSearchParams(location.search).has('editor') ? 'editor' : new URLSearchParams(location.search).has('recipe') ? 'detail' : 'cookbook');
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [libraryView, setLibraryView] = useState<LibraryView>(readLibraryView);
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [maxMinutes, setMaxMinutes] = useState('');
  const [sort, setSort] = useState<SortOrder>('relevance');
  const [favoriteIds, setFavoriteIds] = useState<string[]>(readFavoriteIds);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [state, setState] = useState<ConnectionState>('checking');
  const [health, setHealth] = useState<Health | null>(null);
  const [recipes, setRecipes] = useState<RecipeItem[]>([]);
  const [categoryIdentities, setCategoryIdentities] = useState<Record<string, string>>({});
  const [categories, setCategories] = useState<Category[]>([]);
  const [tags, setTags] = useState<Category[]>([]);
  const [total, setTotal] = useState(0);
  const [recipesLoading, setRecipesLoading] = useState(true);
  const [preserveResultsWhileLoading, setPreserveResultsWhileLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [recipesError, setRecipesError] = useState('');
  const [favoriteError, setFavoriteError] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersTriggerRef = useRef<HTMLButtonElement>(null);
  const filtersDialogRef = useRef<HTMLElement>(null);
  const returnSnapshot = useRef<LibrarySnapshot | null>(null);
  const pendingScrollRestore = useRef<number | null>(null);
  const returnPageCount = useRef(1);
  const [returnRefresh, setReturnRefresh] = useState(0);
  const consumedReturnRefresh = useRef(0);
  const requestGeneration = useRef(0);
  const loadMoreSequence = useRef(0);
  const activeFilterCount = Number(Boolean(selectedCategory)) + Number(Boolean(selectedTag)) + Number(Boolean(maxMinutes)) + Number(section === 'cookbook' && favoritesOnly);
  const resultsPending = recipesLoading || query !== debouncedQuery;

  useLayoutEffect(() => {
    if (!filtersOpen) return;
    const dialog = filtersDialogRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog?.querySelector<HTMLButtonElement>('[data-filter-close]')?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setFiltersOpen(false);
        filtersTriggerRef.current?.focus();
      }
      if (event.key !== 'Tab' || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [filtersOpen]);

  function closeFilters() {
    setFiltersOpen(false);
    requestAnimationFrame(() => filtersTriggerRef.current?.focus());
  }

  function resetFilters() {
    setSelectedCategory('');
    setSelectedTag('');
    setMaxMinutes('');
    setFavoritesOnly(false);
    setSort('relevance');
  }

  function changeLibraryView(value: LibraryView) {
    setLibraryView(value);
    try { localStorage.setItem('mise.libraryView', value); }
    catch { /* The selection still applies in this tab when storage is unavailable. */ }
  }

  function changeTheme(value: string) {
    if (value === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = value;
    setTheme(value);
    try {
      if (value === 'system') localStorage.removeItem('mise.theme');
      else localStorage.setItem('mise.theme', value);
    } catch { /* The selection still applies in this tab when storage is unavailable. */ }
  }

  function toggleFavorite(id: string) {
    const next = new Set(favoriteIds);
    next.has(id) ? next.delete(id) : next.add(id);
    try { localStorage.setItem('mise.favoriteIds', JSON.stringify([...next])); setFavoriteIds([...next]); if (section === 'favorites' && !next.has(id)) setRecipes(items => items.filter(item => item.id !== id)); setFavoriteError(''); }
    catch { setFavoriteError('Favorite could not be saved. Your previous favorites are unchanged.'); }
  }

  function criteriaFor(offset: number) {
    const inFavorites = section === 'favorites';
    const inCookbook = section === 'cookbook' || section === 'categories';
    return { query: debouncedQuery, category: selectedCategory || null, tag: selectedTag || null,
      max_total_seconds: maxMinutes ? Number(maxMinutes) * 60 : null,
      sort: section === 'recent' ? 'added' : sort,
      favorites_only: inFavorites || (inCookbook && favoritesOnly),
      favorite_ids: inFavorites || (inCookbook && favoritesOnly) ? favoriteIds : [], limit: 100, offset };
  }

  useEffect(() => {
    let active = true;
    fetch('/api/health', { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error('Health request failed');
        return response.json() as Promise<Health>;
      })
      .then((result) => {
        if (!active) return;
        setHealth(result);
        setState('online');
      })
      .catch(() => {
        if (active) setState('offline');
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const syncFavorites = () => setFavoriteIds(readFavoriteIds());
    addEventListener('storage', syncFavorites);
    return () => removeEventListener('storage', syncFavorites);
  }, []);

  useEffect(() => {
    if (section === 'cookbook' || section === 'favorites') {
      const stored = readFavoriteIds();
      setFavoriteIds(current => current.length === stored.length && current.every((id, index) => id === stored[index]) ? current : stored);
    }
  }, [section]);

  useEffect(() => {
    requestGeneration.current += 1;
    loadMoreSequence.current += 1;
    setLoadingMore(false);
  }, [query, selectedCategory, selectedTag, maxMinutes, sort, favoritesOnly, favoriteIds, section]);

  useEffect(() => {
    if (!['cookbook', 'categories', 'favorites', 'recent'].includes(section)) return;
    const generation = requestGeneration.current;
    const refreshingReturn = returnRefresh > consumedReturnRefresh.current;
    if (refreshingReturn) consumedReturnRefresh.current = returnRefresh;
    const pageCount = refreshingReturn ? returnPageCount.current : 1;
    setRecipesLoading(true);
    setPreserveResultsWhileLoading(refreshingReturn);
    setRecipesError('');
    const loadPage = async (offset: number) => {
      const response = await fetch('/api/recipes/search', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(criteriaFor(offset)) });
      if (!response.ok) throw new Error('Your recipes could not be loaded. Check the local service and try again.');
      return response.json() as Promise<RecipeList>;
    };
    void (async () => {
      try {
        const first = await loadPage(0);
        const items = [...first.items];
        const identities = { ...(first.categoryIdentities || {}) };
        for (let page = 1; refreshingReturn && page < pageCount; page += 1) {
          if (items.length >= first.total) break;
          const next = await loadPage(page * 100);
          items.push(...next.items);
          Object.assign(identities, next.categoryIdentities || {});
          if (!next.items.length) break;
        }
        if (generation !== requestGeneration.current) return;
        setRecipes(items); setCategoryIdentities(identities);
        setCategories(first.categories || []); setTags(first.tags || []); setTotal(first.total || 0);
      } catch (error) {
        if (generation === requestGeneration.current) {
          setRecipesError(error instanceof Error ? error.message : 'Your recipes could not be loaded.');
        }
      } finally {
        if (generation === requestGeneration.current) { setRecipesLoading(false); setPreserveResultsWhileLoading(false); }
      }
    })();
  }, [section, debouncedQuery, selectedCategory, selectedTag, maxMinutes, sort, favoritesOnly, favoriteIds, returnRefresh]);

  useLayoutEffect(() => {
    if (!recipesLoading && !preserveResultsWhileLoading && pendingScrollRestore.current !== null && ['cookbook', 'categories', 'favorites', 'recent'].includes(section)) {
      window.scrollTo(0, pendingScrollRestore.current);
      pendingScrollRestore.current = null;
    }
  }, [recipes, recipesLoading, preserveResultsWhileLoading, section]);

  useEffect(() => {
    const syncLocation = (event: PopStateEvent) => {
      const params = new URLSearchParams(location.search);
      if (!params.has('recipe') && !params.has('editor')) { returnToLibrary(event.state?.miseLibrary as LibrarySnapshot | undefined); return; }
      setSection(params.has('editor') ? 'editor' : 'detail');
    };
    addEventListener('popstate', syncLocation);
    return () => removeEventListener('popstate', syncLocation);
  }, []);

  function captureLibraryReturn(): LibrarySnapshot {
    const snapshot: LibrarySnapshot = { section: ['cookbook', 'favorites', 'recent', 'categories'].includes(section) ? section as LibrarySnapshot['section'] : returnSnapshot.current?.section || 'cookbook', query, selectedCategory, selectedTag, maxMinutes, sort, favoritesOnly, libraryView, loadedCount: recipes.length, scrollY: window.scrollY };
    returnSnapshot.current = snapshot;
    return snapshot;
  }
  function openRecipe(id: string) { const snapshot = captureLibraryReturn(); history.replaceState({ ...history.state, miseLibrary: snapshot }, '', location.href); history.pushState({}, '', `/?recipe=${encodeURIComponent(id)}`); setSection('detail'); }
  function openEditor(id?: string) { const snapshot = captureLibraryReturn(); history.replaceState({ ...history.state, miseLibrary: snapshot }, '', location.href); history.pushState({ miseLibrary: snapshot }, '', id ? `/?editor=${encodeURIComponent(id)}` : '/?editor=new'); setSection('editor'); }
  function duplicateRecipe(id: string) { const snapshot = returnSnapshot.current || captureLibraryReturn(); history.pushState({ miseLibrary: snapshot }, '', `/?editor=new&duplicate=${encodeURIComponent(id)}`); setSection('editor'); }
  function returnToLibrary(snapshot = returnSnapshot.current || undefined) {
    const target = snapshot || captureLibraryReturn();
    returnSnapshot.current = target;
    returnPageCount.current = Math.max(1, Math.ceil(target.loadedCount / 100));
    pendingScrollRestore.current = target.scrollY;
    setQuery(target.query); setDebouncedQuery(target.query); setSelectedCategory(target.selectedCategory); setSelectedTag(target.selectedTag); setMaxMinutes(target.maxMinutes); setSort(target.sort); setFavoritesOnly(target.favoritesOnly); setLibraryView(target.libraryView);
    setSection(target.section); setRecipesLoading(true); setPreserveResultsWhileLoading(true); setReturnRefresh(value => value + 1);
  }
  function editorCancel() { history.pushState({ miseLibrary: returnSnapshot.current }, '', '/'); returnToLibrary(); }
  function cancelEditor() { const source = new URLSearchParams(location.search).get('duplicate'); if (source) openRecipe(source); else editorCancel(); }
  function editorSaved(id: string) { history.pushState({}, '', `/?recipe=${encodeURIComponent(id)}`); setSection('detail'); }

  async function loadMore() {
    const nextOffset = recipes.length;
    const generation = requestGeneration.current;
    const sequence = ++loadMoreSequence.current;
    setLoadingMore(true);
    try {
      const response = await fetch('/api/recipes/search', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(criteriaFor(nextOffset)) });
      if (!response.ok) throw new Error('More recipes could not be loaded. Try again.');
      const result = await response.json() as RecipeList;
      if (generation !== requestGeneration.current || sequence !== loadMoreSequence.current) return;
      setRecipes(current => [...current, ...result.items]);
      setCategoryIdentities(current => ({ ...current, ...result.categoryIdentities }));
    } catch (error) { if (generation === requestGeneration.current && sequence === loadMoreSequence.current) setRecipesError(error instanceof Error ? error.message : 'More recipes could not be loaded.'); }
    finally {
      if (generation === requestGeneration.current && sequence === loadMoreSequence.current) {
        setLoadingMore(false);
      }
    }
  }

  const message = {
    checking: 'Checking local service…',
    online: 'Service is responding',
    offline: 'Service did not respond',
  }[state];

  const navigation: { id: Section; label: string; symbol: string }[] = [
    { id: 'cookbook', label: 'Cookbook', symbol: '▤' },
    { id: 'favorites', label: 'Favorites', symbol: '♡' },
    { id: 'recent', label: 'Recently added', symbol: '◷' },
    { id: 'categories', label: 'Categories', symbol: '◫' },
    { id: 'settings', label: 'Settings', symbol: '⚙' },
  ];
  const categoryLabelByIdentity = new Map(categories.map(category => [category.identity, category.label]));
  const visibleRecipes = recipes;

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Sidebar navigation">
        <a className="wordmark" href="/" aria-label="Mise home">mise<span>.</span></a>
        <nav>
          {navigation.map(item => (
            <button key={item.id} className={section === item.id ? 'nav-link active' : 'nav-link'}
              aria-current={section === item.id ? 'page' : undefined}
              onClick={() => setSection(item.id)}>
              <span aria-hidden="true">{item.symbol}</span>{item.label}
            </button>
          ))}
        </nav>
        <button type="button" className="nav-link timer-nav-link" onClick={() => kitchenTimers.openPanel()}><span aria-hidden="true">◷</span>Timers{ kitchenTimers.timers.some(timer => timer.status === 'running') ? ` · ${kitchenTimers.timers.filter(timer => timer.status === 'running').length} running` : ''}{ kitchenTimers.timers.some(timer => timer.status === 'finished') ? ` · ${kitchenTimers.timers.filter(timer => timer.status === 'finished').length} finished` : ''}</button>
        <label className="theme-control">Theme
          <select value={theme} onChange={event => changeTheme(event.target.value)}>
            <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
          </select>
        </label>
      </aside>
      <main className={section === 'detail' || section === 'editor' ? 'workspace detail-workspace' : 'workspace'}>
        <header className="mobile-header">
          <a className="wordmark" href="/" aria-label="Mise home">mise<span>.</span></a>
          <button type="button" className="mobile-timer-button" onClick={() => kitchenTimers.openPanel()}>◷ Timers</button>
          <label className="theme-control">Theme
            <select value={theme} onChange={event => changeTheme(event.target.value)}>
              <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
            </select>
          </label>
        </header>
        <div className="workspace-heading">
          <div><p className="eyebrow">YOUR KITCHEN, IN ORDER</p><h1>{navigation.find(item => item.id === section)?.label}</h1></div>
          {(section === 'cookbook' || section === 'categories') && <button className="new-recipe" onClick={() => openEditor()}>New recipe</button>}
        </div>
        {section === 'editor' ? <RecipeEditor id={new URLSearchParams(location.search).get('editor') === 'new' ? undefined : new URLSearchParams(location.search).get('editor') || undefined} duplicateId={new URLSearchParams(location.search).get('duplicate') || undefined} onCancel={cancelEditor} onSaved={editorSaved} /> : section === 'detail' ? <RecipeDetail id={new URLSearchParams(location.search).get('recipe') || ''} favorite={favoriteIds.includes(new URLSearchParams(location.search).get('recipe') || '')} favoriteError={favoriteError} onToggleFavorite={() => toggleFavorite(new URLSearchParams(location.search).get('recipe') || '')} onBack={editorCancel} onEdit={() => openEditor(new URLSearchParams(location.search).get('recipe') || undefined)} onDuplicate={() => duplicateRecipe(new URLSearchParams(location.search).get('recipe') || '')} /> : ['cookbook', 'favorites', 'recent'].includes(section) ? <>
          {favoriteError && <p role="alert">{favoriteError}</p>}
          <div className="compact-toolbar">
            <div className="view-switch" role="group" aria-label="Recipe layout">
              <button type="button" aria-label="Grid" title="Grid" aria-pressed={libraryView === 'grid'} onClick={() => changeLibraryView('grid')}><Icon name="grid" /></button>
              <button type="button" aria-label="List" title="List" aria-pressed={libraryView === 'list'} onClick={() => changeLibraryView('list')}><Icon name="list" /></button>
            </div>
            <p className="compact-count" role="status">{recipesLoading ? 'Updating…' : `${visibleRecipes.length} of ${total} ${total === 1 ? 'recipe' : 'recipes'}`}</p>
            <div className="toolbar-actions">
              <button type="button" className="toolbar-icon" aria-label="Search" title="Search" aria-expanded={searchOpen} aria-controls="recipe-search-panel" data-active={Boolean(query)} onClick={() => { if (searchOpen) { searchRef.current?.blur(); setSearchOpen(false); } else { setSearchOpen(true); requestAnimationFrame(() => searchRef.current?.focus()); } }}><Icon name="search" />{query && <span className="query-indicator" />}</button>
              <button ref={filtersTriggerRef} type="button" className="toolbar-icon filters-trigger" aria-label={`Filters & sort, ${activeFilterCount} active filters`} title="Filters & sort" aria-expanded={filtersOpen} aria-controls="library-filters-dialog" onClick={() => setFiltersOpen(true)}><Icon name="filters" /><span className={activeFilterCount ? 'filter-count active' : 'filter-count'} aria-label={`${activeFilterCount} active filters`}>{activeFilterCount}</span></button>
            </div>
          </div>
          <div id="recipe-search-panel" className="search-disclosure" data-open={searchOpen} inert={!searchOpen}>
            <div className="search-disclosure-inner"><div className="compact-search"><input ref={searchRef} aria-label="Search your recipes" type="search" placeholder="Search recipes…" value={query} onChange={event => setQuery(event.target.value)} />{query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); searchRef.current?.focus(); }}>×</button>}</div></div>
          </div>
          {filtersOpen && <div className="filters-overlay" onMouseDown={event => { if (event.target === event.currentTarget) closeFilters(); }}>
            <section ref={filtersDialogRef} id="library-filters-dialog" className="filters-dialog" role="dialog" aria-modal="true" aria-labelledby="filters-heading">
              <header className="filters-header"><h2 id="filters-heading">Filters &amp; sort</h2><button type="button" className="filters-close" data-filter-close aria-label="Close filters and sort" onClick={closeFilters}>×</button></header>
              <div className="search-filters" aria-label="Filter and sort recipes">
                <label>Category<select aria-label="Category" value={selectedCategory} onChange={event => setSelectedCategory(event.target.value)}><option value="">All categories</option>{categories.map(category => <option key={category.identity} value={category.identity}>{category.label} ({category.count})</option>)}</select></label>
                <label>Tag<select aria-label="Tag" value={selectedTag} onChange={event => setSelectedTag(event.target.value)}><option value="">All tags</option>{tags.map(tag => <option key={tag.identity} value={tag.identity}>{tag.label} ({tag.count})</option>)}</select></label>
                <label>Max minutes<input aria-label="Maximum total minutes" type="number" min="0" max="525600" value={maxMinutes} onChange={event => setMaxMinutes(event.target.value)} placeholder="Any" /></label>
                {section !== 'recent' && <label>Sort by<select aria-label="Sort recipes" value={sort} onChange={event => setSort(event.target.value as SortOrder)}><option value="relevance">Best match</option><option value="name">Name</option><option value="added">Recently added</option><option value="modified">Recently modified</option><option value="time">Total time</option></select></label>}
                {section === 'cookbook' && <label className="favorites-filter"><input type="checkbox" checked={favoritesOnly} onChange={event => setFavoritesOnly(event.target.checked)} />Favorites only</label>}
              </div>
              <div className="filters-footer">
                <button type="button" className="secondary filters-reset" onClick={resetFilters}>Reset filters</button>
                <p className="filters-result-count" role="status" aria-live="polite">{resultsPending ? 'Updating recipe count…' : recipesError ? 'Recipe count unavailable' : `${total} ${total === 1 ? 'recipe' : 'recipes'}`}</p>
                <button type="button" className="filters-show" disabled={resultsPending || Boolean(recipesError)} onClick={closeFilters}>{resultsPending ? 'Updating…' : recipesError ? 'Results unavailable' : `Show ${total} ${total === 1 ? 'recipe' : 'recipes'}`}</button>
              </div>
            </section>
          </div>}
          <section className="library-results" aria-live="polite">
          {recipesLoading && !preserveResultsWhileLoading ? <p className="empty-state" role="status">Loading your recipes…</p> : recipesError ? <p className="empty-state" role="alert">{recipesError}</p> : <>
            {visibleRecipes.length ? <div className={`recipe-library ${libraryView === 'list' ? 'recipe-library-list' : ''}`} aria-label="Recipes">
              {visibleRecipes.map(item => <article className="recipe-card" key={item.id}>
                <button className="recipe-card-open" onClick={() => openRecipe(item.id)}><span className="eyebrow">{categoryLabelByIdentity.get(categoryIdentities[item.id]) || 'RECIPE'}</span><strong>{item.payload.recipe.title}</strong>
                  {item.payload.recipe.description && <span>{item.payload.recipe.description}</span>}<span className="recipe-card-link">View recipe →</span>
                </button><button className="favorite-toggle" aria-label={favoriteIds.includes(item.id) ? 'Remove from favorites' : 'Add to favorites'} aria-pressed={favoriteIds.includes(item.id)} onClick={() => toggleFavorite(item.id)}>{favoriteIds.includes(item.id) ? '★' : '☆'}</button>
              </article>)}
            </div> : <section className="empty-state"><h2>{section === 'favorites' ? 'No favorite recipes' : query || selectedCategory || selectedTag || maxMinutes || favoritesOnly ? 'No recipes match' : 'Your cookbook is ready'}</h2><p>{section === 'favorites' ? 'Use the star on a recipe to add it here.' : query || selectedCategory || selectedTag || maxMinutes || favoritesOnly ? 'Try another search or filter.' : 'Recipes you add will appear here.'}</p>{(query || selectedCategory || selectedTag || maxMinutes || favoritesOnly) && <button className="secondary" onClick={() => { setQuery(''); setSelectedCategory(''); setSelectedTag(''); setMaxMinutes(''); setFavoritesOnly(false); }}>Clear search and filters</button>}</section>}
            {recipes.length < total && <button className="secondary load-more" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? 'Loading…' : 'Load more recipes'}</button>}
          </>}
          </section>
          <section className="status-card" aria-labelledby="status-heading" aria-live="polite">
            <div className={`status-mark status-${state}`} aria-hidden="true" />
            <div className="status-content"><p className="eyebrow">SYSTEM CHECK</p><h2 id="status-heading">{message}</h2>
              <p className="status-detail">{health ? `${health.service} · ${health.status}` : 'Local API health endpoint'}</p></div>
            <span className="status-tag">{state.toUpperCase()}</span>
          </section>
          <ImportRecipe />
        </> : section === 'categories' ? <section className="category-page" aria-label="Recipe categories">
          {recipesLoading ? <p className="empty-state" role="status">Loading categories…</p> : recipesError ? <p className="empty-state" role="alert">{recipesError}</p> : categories.length ? <div className="category-grid">{categories.map(category => <button className="category-card" key={category.identity} onClick={() => { setSelectedCategory(category.identity); setSection('cookbook'); }}><span className="eyebrow">CATEGORY</span><strong>{category.label}</strong><span>{category.count} recipes</span></button>)}</div> : <section className="empty-state"><h2>No categories yet</h2><p>Add a primary category while editing a recipe, and it will appear here.</p></section>}
        </section> : <section className="empty-state"><h2>Settings</h2>
          <p>{section === 'settings' ? 'Choose your preferred color theme from the navigation.' : 'Recipes you add will appear here.'}</p></section>}
        <footer>Local access only</footer>
      </main>
      <nav className={section === 'detail' ? 'mobile-nav hidden' : 'mobile-nav'} aria-label="Mobile navigation">
        {navigation.map(item => <button key={item.id} className={section === item.id ? 'nav-link active' : 'nav-link'}
          aria-current={section === item.id ? 'page' : undefined} onClick={() => setSection(item.id)}>
          <span aria-hidden="true">{item.symbol}</span>{item.label}
        </button>)}
      </nav>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><KitchenTimersProvider><App /></KitchenTimersProvider></StrictMode>);
