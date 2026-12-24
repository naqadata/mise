import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { ImportRecipe } from './ImportRecipe';
import { Field } from './components/ui';
import { RecipeDetail } from './RecipeDetail';
import { RecipeEditor } from './RecipeEditor';

type Health = { status: string; service: string };
type ConnectionState = 'checking' | 'online' | 'offline';
type Section = 'cookbook' | 'favorites' | 'categories' | 'settings' | 'detail' | 'editor';
type RecipeItem = { id: string; payload: { recipe: { title: string; description?: string; category?: string } } };
type RecipeList = { items: RecipeItem[]; categoryIdentities: Record<string, string>; total: number; allTotal: number; categories: Category[]; tags: Category[] };
type Category = { identity: string; label: string; count: number };
type LibraryView = 'grid' | 'list';
type SortOrder = 'relevance' | 'name' | 'added' | 'modified' | 'time';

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

function App() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'system');
  const [section, setSection] = useState<Section>(() => new URLSearchParams(location.search).has('editor') ? 'editor' : new URLSearchParams(location.search).has('recipe') ? 'detail' : 'cookbook');
  const [query, setQuery] = useState('');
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
  const [allTotal, setAllTotal] = useState(0);
  const [recipesLoading, setRecipesLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [recipesError, setRecipesError] = useState('');
  const requestGeneration = useRef(0);
  const loadMoreSequence = useRef(0);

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
    if (section === 'cookbook' || section === 'favorites') setFavoriteIds(readFavoriteIds());
  }, [section]);

  useEffect(() => {
    requestGeneration.current += 1;
    loadMoreSequence.current += 1;
    setLoadingMore(false);
  }, [query, selectedCategory, selectedTag, maxMinutes, sort, favoritesOnly, favoriteIds, section]);

  useEffect(() => {
    if (section !== 'cookbook' && section !== 'categories') return;
    const generation = requestGeneration.current;
    setRecipesLoading(true);
    setRecipesError('');
    const criteria = {
      query: debouncedQuery,
      category: selectedCategory || null,
      tag: selectedTag || null,
      max_total_seconds: maxMinutes ? Number(maxMinutes) * 60 : null,
      sort,
      favorites_only: favoritesOnly,
      favorite_ids: favoritesOnly ? favoriteIds : [],
      limit: 100,
      offset: 0,
    };
    fetch('/api/recipes/search', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(criteria) }).then(async response => {
      if (!response.ok) throw new Error('Your recipes could not be loaded. Check the local service and try again.');
      return response.json() as Promise<RecipeList>;
    }).then(result => { if (generation === requestGeneration.current) {
      setRecipes(result.items); setCategoryIdentities(result.categoryIdentities || {});
      setCategories(result.categories || []); setTags(result.tags || []); setTotal(result.total || 0); setAllTotal(result.allTotal ?? result.total ?? 0);
    } }).catch(error => { if (generation === requestGeneration.current) setRecipesError(error instanceof Error ? error.message : 'Your recipes could not be loaded.'); }).finally(() => { if (generation === requestGeneration.current) setRecipesLoading(false); });
  }, [section, debouncedQuery, selectedCategory, selectedTag, maxMinutes, sort, favoritesOnly, favoriteIds]);

  useEffect(() => {
    const syncLocation = () => setSection(new URLSearchParams(location.search).has('editor') ? 'editor' : new URLSearchParams(location.search).has('recipe') ? 'detail' : 'cookbook');
    addEventListener('popstate', syncLocation);
    return () => removeEventListener('popstate', syncLocation);
  }, []);

  function openRecipe(id: string) { history.pushState({}, '', `/?recipe=${encodeURIComponent(id)}`); setSection('detail'); }
  function openEditor(id?: string) { history.pushState({}, '', id ? `/?editor=${encodeURIComponent(id)}` : '/?editor=new'); setSection('editor'); }
  function duplicateRecipe(id: string) { history.pushState({}, '', `/?editor=new&duplicate=${encodeURIComponent(id)}`); setSection('editor'); }
  function editorCancel() { history.pushState({}, '', '/'); setSection('cookbook'); }
  function cancelEditor() { const source = new URLSearchParams(location.search).get('duplicate'); if (source) openRecipe(source); else editorCancel(); }
  function editorSaved(id: string) { history.pushState({}, '', `/?recipe=${encodeURIComponent(id)}`); setSection('detail'); }

  async function loadMore() {
    const nextOffset = recipes.length;
    const generation = requestGeneration.current;
    const sequence = ++loadMoreSequence.current;
    setLoadingMore(true);
    try {
      const response = await fetch('/api/recipes/search', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        query: debouncedQuery, category: selectedCategory || null, tag: selectedTag || null,
        max_total_seconds: maxMinutes ? Number(maxMinutes) * 60 : null, sort, favorites_only: favoritesOnly,
        favorite_ids: favoritesOnly ? favoriteIds : [], limit: 100, offset: nextOffset,
      }) });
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
        <label className="theme-control">Theme
          <select value={theme} onChange={event => changeTheme(event.target.value)}>
            <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
          </select>
        </label>
      </aside>
      <main className={section === 'detail' || section === 'editor' ? 'workspace detail-workspace' : 'workspace'}>
        <header className="mobile-header">
          <a className="wordmark" href="/" aria-label="Mise home">mise<span>.</span></a>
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
        {section === 'editor' ? <RecipeEditor id={new URLSearchParams(location.search).get('editor') === 'new' ? undefined : new URLSearchParams(location.search).get('editor') || undefined} duplicateId={new URLSearchParams(location.search).get('duplicate') || undefined} onCancel={cancelEditor} onSaved={editorSaved} /> : section === 'detail' ? <RecipeDetail id={new URLSearchParams(location.search).get('recipe') || ''} onBack={editorCancel} onEdit={() => openEditor(new URLSearchParams(location.search).get('recipe') || undefined)} onDuplicate={() => duplicateRecipe(new URLSearchParams(location.search).get('recipe') || '')} /> : section === 'cookbook' ? <>
          <Field className="search-field" id="recipe-search" label="Search your recipes" type="search"
            placeholder="Search recipes…" value={query} onChange={event => setQuery(event.target.value)} />
          <div className="search-filters" aria-label="Filter and sort recipes">
            <label>Category<select aria-label="Category" value={selectedCategory} onChange={event => setSelectedCategory(event.target.value)}><option value="">All categories</option>{categories.map(category => <option key={category.identity} value={category.identity}>{category.label} ({category.count})</option>)}</select></label>
            <label>Tag<select aria-label="Tag" value={selectedTag} onChange={event => setSelectedTag(event.target.value)}><option value="">All tags</option>{tags.map(tag => <option key={tag.identity} value={tag.identity}>{tag.label} ({tag.count})</option>)}</select></label>
            <label>Max minutes<input aria-label="Maximum total minutes" type="number" min="0" max="525600" value={maxMinutes} onChange={event => setMaxMinutes(event.target.value)} placeholder="Any" /></label>
            <label>Sort by<select aria-label="Sort recipes" value={sort} onChange={event => setSort(event.target.value as SortOrder)}><option value="relevance">Best match</option><option value="name">Name</option><option value="added">Recently added</option><option value="modified">Recently modified</option><option value="time">Total time</option></select></label>
            <label className="favorites-filter"><input type="checkbox" checked={favoritesOnly} onChange={event => setFavoritesOnly(event.target.checked)} />Favorites only</label>
          </div>
          {categories.length > 0 && <nav className="category-shortcuts" aria-label="Browse by category">
            <button className={!selectedCategory ? 'category-shortcut selected' : 'category-shortcut'} aria-pressed={!selectedCategory} onClick={() => setSelectedCategory('')}>All recipes <span>{allTotal}</span></button>
            {categories.map(category => <button key={category.identity} className={selectedCategory === category.identity ? 'category-shortcut selected' : 'category-shortcut'} aria-pressed={selectedCategory === category.identity} onClick={() => setSelectedCategory(category.identity)}>{category.label}<span>{category.count}</span></button>)}
          </nav>}
          <section className="library-results" aria-live="polite">
          {recipesLoading ? <p className="empty-state" role="status">Loading your recipes…</p> : recipesError ? <p className="empty-state" role="alert">{recipesError}</p> : <>
            <div className="library-toolbar"><p className="library-count">{visibleRecipes.length} of {total} {total === 1 ? 'recipe' : 'recipes'}</p><div className="view-switch" role="group" aria-label="Recipe layout">
              <button aria-pressed={libraryView === 'grid'} onClick={() => changeLibraryView('grid')}>Grid</button>
              <button aria-pressed={libraryView === 'list'} onClick={() => changeLibraryView('list')}>List</button>
            </div></div>
            {visibleRecipes.length ? <div className={`recipe-library ${libraryView === 'list' ? 'recipe-library-list' : ''}`} aria-label="Recipes">
              {visibleRecipes.map(item => <button className="recipe-card" key={item.id} onClick={() => openRecipe(item.id)}>
                <span className="eyebrow">{categoryLabelByIdentity.get(categoryIdentities[item.id]) || 'RECIPE'}</span><strong>{item.payload.recipe.title}</strong>
                {item.payload.recipe.description && <span>{item.payload.recipe.description}</span>}<span className="recipe-card-link">View recipe →</span>
              </button>)}
            </div> : <section className="empty-state"><h2>{query || selectedCategory || selectedTag || maxMinutes || favoritesOnly ? 'No recipes match' : 'Your cookbook is ready'}</h2><p>{query || selectedCategory || selectedTag || maxMinutes || favoritesOnly ? 'Try another search or filter.' : 'Recipes you add will appear here.'}</p>{(query || selectedCategory || selectedTag || maxMinutes || favoritesOnly) && <button className="secondary" onClick={() => { setQuery(''); setSelectedCategory(''); setSelectedTag(''); setMaxMinutes(''); setFavoritesOnly(false); }}>Clear search and filters</button>}</section>}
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
        </section> : <section className="empty-state"><h2>{section === 'favorites' ? 'No favorites yet' : 'Settings'}</h2>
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

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
