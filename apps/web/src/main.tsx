import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { ImportRecipe } from './ImportRecipe';

type Health = { status: string; service: string };

type ConnectionState = 'checking' | 'online' | 'offline';

function App() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'system');

  function changeTheme(value: string) {
    if (value === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = value;
    setTheme(value);
    try {
      if (value === 'system') localStorage.removeItem('mise.theme');
      else localStorage.setItem('mise.theme', value);
    } catch { /* The selection still applies in this tab when storage is unavailable. */ }
  }

  const [state, setState] = useState<ConnectionState>('checking');
  const [health, setHealth] = useState<Health | null>(null);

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
    return () => {
      active = false;
    };
  }, []);

  const message = {
    checking: 'Checking local service…',
    online: 'Service is responding',
    offline: 'Service did not respond',
  }[state];

  return (
    <main className="page-shell">
      <header className="topbar">
        <a className="wordmark" href="/" aria-label="Mise home">mise<span>.</span></a>
        <label className="theme-control">
          Theme
          <select value={theme} onChange={(event) => changeTheme(event.target.value)}>
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
      </header>
      <section className="intro" aria-labelledby="page-title">
        <p className="eyebrow">YOUR KITCHEN, IN ORDER</p>
        <h1 id="page-title">A good place to begin.</h1>
        <p className="intro-copy">Your private Mise workspace is ready for the next piece.</p>
      </section>
      <section className="status-card" aria-labelledby="status-heading" aria-live="polite">
        <div className={`status-mark status-${state}`} aria-hidden="true" />
        <div className="status-content">
          <p className="eyebrow">SYSTEM CHECK</p>
          <h2 id="status-heading">{message}</h2>
          <p className="status-detail">
            {health ? `${health.service} · ${health.status}` : 'Local API health endpoint'}
          </p>
        </div>
        <span className="status-tag">{state.toUpperCase()}</span>
      </section>
      <ImportRecipe />
      <footer>Local access only</footer>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
