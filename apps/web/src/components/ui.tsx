import type { ButtonHTMLAttributes, HTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

export function Button({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button className={['ui-button', className].filter(Boolean).join(' ')} {...props} />;
}

export function Card({ className = '', ...props }: HTMLAttributes<HTMLElement>) {
  return <section className={['ui-card', className].filter(Boolean).join(' ')} {...props} />;
}

export function Field({ label, id, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; id: string }) {
  return <label className="ui-field" htmlFor={id}>{label}<input id={id} {...props} /></label>;
}

export function Notice({ children, tone = 'info', ...props }: HTMLAttributes<HTMLDivElement> & { children: ReactNode; tone?: 'info' | 'error' | 'success' }) {
  return <div className={`ui-notice ui-notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'} {...props}>{children}</div>;
}

export function Loading({ label }: { label: string }) {
  return <span className="ui-loading" role="status" aria-live="polite"><span aria-hidden="true" />{label}</span>;
}

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return <dialog className="ui-dialog" open aria-labelledby="dialog-title">
    <div className="ui-dialog-panel"><h2 id="dialog-title">{title}</h2>{children}
      <Button type="button" className="secondary" onClick={onClose}>Close</Button>
    </div>
  </dialog>;
}
