// Small shared pieces: risk badge, cause chip, buttons, empty and error states.
export const LEVEL = {
  high: { text: 'High', cls: 'lv-high', line: 'Work items like this one often come back.' },
  medium: { text: 'Medium', cls: 'lv-medium', line: 'Some work items like this one came back.' },
  low: { text: 'Low', cls: 'lv-low', line: 'Work items like this one stayed closed.' },
  none: { text: 'No history', cls: 'lv-none', line: 'Nothing like this has been closed in this project yet.' },
};
export const Badge = ({ level }) => <span className={`badge ${LEVEL[level].cls}`}>{LEVEL[level].text}</span>;
export const pct = (x) => `${Math.round((x || 0) * 100)}%`;
export const Logo = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="logo">
    <rect width="24" height="24" rx="6" fill="var(--b-brand)" />
    <path d="M6.5 15.5c2.6-6.4 7.6-8.8 11-7.6-3 .2-6.3 2.6-8 7.1z" fill="#fff" />
    <path d="M17.5 8l.6 3.4-3.3-.9z" fill="#fff" />
  </svg>
);
export function ErrorBox({ error, onRetry }) {
  return (
    <div className="msg msg-error" role="alert">
      <b>Could not load Boomerang.</b> {String(error?.message || error)}
      {onRetry && <button type="button" className="btn btn-subtle" onClick={onRetry}>Try again</button>}
    </div>
  );
}
export const Spinner = ({ label = 'Loading' }) => <div className="spin" role="status"><span className="dot" />{label}...</div>;
