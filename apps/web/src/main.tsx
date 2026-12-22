import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

function App() {
  return (
    <main>
      <p>Mise development workspace</p>
      <h1>Foundation scaffold</h1>
      <p>The local recipe API is available at <code>/api/health</code>.</p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
