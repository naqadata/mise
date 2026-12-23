import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { ImportRecipe } from './ImportRecipe';
import { Field } from './components/ui';

type Health = { status: string; service: string };
type ConnectionState = 'checking' | 'online' | 'offline';
type Section = 'cookbook' | 'favorites' | 'categories' | 'settings' | 'detail';

function App() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'system');
  const [section, setSection] = useState<Section>('cookbook');
  const [query, setQuery] = useState('');
  const [state, setState] = useState<ConnectionState>('checking');
  const [health, setHealth] = useState<Health | null>(null);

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
      <main className="workspace">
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
          {section === 'cookbook' && <button className="new-recipe" onClick={() => document.querySelector('#recipe-json')?.scrollIntoView({ behavior: 'smooth' })}>New recipe</button>}
        </div>
        {section === 'cookbook' ? <>
          <Field className="search-field" id="recipe-search" label="Search your recipes" type="search"
            placeholder="Search recipes…" value={query} onChange={event => setQuery(event.target.value)} />
          <p className="empty-state">Your cookbook is ready for its first recipe.</p>
          <section className="status-card" aria-labelledby="status-heading" aria-live="polite">
            <div className={`status-mark status-${state}`} aria-hidden="true" />
            <div className="status-content"><p className="eyebrow">SYSTEM CHECK</p><h2 id="status-heading">{message}</h2>
              <p className="status-detail">{health ? `${health.service} · ${health.status}` : 'Local API health endpoint'}</p></div>
            <span className="status-tag">{state.toUpperCase()}</span>
          </section>
          <ImportRecipe />
        </> : <section className="empty-state"><h2>{section === 'favorites' ? 'No favorites yet' : section === 'categories' ? 'No categories yet' : 'Settings'}</h2>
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
