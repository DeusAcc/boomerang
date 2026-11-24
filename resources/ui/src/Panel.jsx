// Issue context panel: "work items like this came back N times, for these reasons; check this before closing".
import { useCallback, useEffect, useState } from 'react';
import { call, openIssue, scanProject } from './api.js';
import { Badge, LEVEL, pct, ErrorBox, Spinner } from './ui.jsx';

function QuickReason({ issueKey, reopenId, causes, onSaved }) {
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const pick = async (cause) => {
    setBusy(cause);
    setErr(null);
    try { await call('setReason', { issueKey, reopenId, cause }); onSaved(); } catch (e) { setErr(e.message); } finally { setBusy(null); }
  };
  return (
    <section className="ask" aria-label="Why did this come back?">
      <h3>Why did this come back?</h3>
      <p className="sub">One click. It teaches Boomerang what to warn about next time.</p>
      <div className="chips">
        {causes.map((c) => (
          <button key={c.id} type="button" className="chip chip-btn" disabled={!!busy} onClick={() => pick(c.id)}>{busy === c.id ? 'Saving...' : c.label}</button>
        ))}
      </div>
      {err && <p className="err">{err}</p>}
    </section>
  );
}

function Guard({ issueKey, guard, onChange }) {
  const [busy, setBusy] = useState(false);
  const run = async (fn, payload) => {
    setBusy(true);
    try { onChange(await call(fn, { issueKey, ...payload })); } finally { setBusy(false); }
  };
  const open = guard.checks.filter((c) => !c.done).length;
  return (
    <section className={`guard ${open && !guard.overridden ? 'guard-on' : 'guard-off'}`}>
      <h3>{guard.overridden ? 'Closed anyway' : open ? `Done is blocked: ${open} check${open > 1 ? 's' : ''} open` : 'All checks done: you can close'}</h3>
      {guard.similarReopened > 0 && <p className="sub">{guard.similarReopened} of {guard.similarClosed} work items like this came back{guard.cases.length ? ` (${guard.cases.join(', ')})` : ''}.</p>}
      <ul className="check">
        {guard.checks.map((c, i) => (
          <li key={i}><label><input type="checkbox" disabled={busy} checked={c.done} onChange={() => run('guardToggle', { index: i, done: !c.done })} /> <span>{c.text}{c.cases?.length > 0 && <span className="from"> (from {c.cases.join(', ')})</span>}</span></label></li>
        ))}
      </ul>
      {open > 0 && !guard.overridden && <button type="button" className="btn btn-subtle" disabled={busy} onClick={() => run('guardOverride', { reason: '' })}>Close anyway</button>}
    </section>
  );
}

export default function Panel({ issueKey }) {
  const [state, setState] = useState({ loading: true });
  const [scan, setScan] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => call('getIssueRisk', { issueKey }).then((data) => setState({ data }), (error) => setState({ error })), [issueKey]);
  useEffect(() => { load(); }, [load]);

  if (state.loading) return <Spinner />;
  if (state.error) return <ErrorBox error={state.error} onRetry={load} />;
  const { data } = state;
  const r = data.risk;

  if (!data.scanned) {
    const run = async () => {
      setScan({ scanned: 0 });
      try { await scanProject(data.issue.project, setScan); await load(); } catch (e) { setState({ error: e }); }
      setScan(null);
    };
    return (
      <div className="panel">
        <p>Boomerang has not read the history of <b>{data.issue.project}</b> yet. The scan reads every work item's status changes once; new reopens are then caught live.</p>
        <button type="button" className="btn btn-primary" disabled={!!scan} onClick={run}>{scan ? `Scanning... ${scan.scanned} work items` : 'Scan this project'}</button>
      </div>
    );
  }

  const done = data.issue.statusCategory === 'done';
  const guard = async () => {
    setBusy(true);
    try { const g = await call('guardCreate', { issueKey: data.issue.key }); setState({ data: { ...data, guard: g } }); } catch (e) { setState({ error: e }); }
    setBusy(false);
  };
  const closeAnyway = async () => {
    setBusy(true);
    try { const g = await call('guardOverride', { issueKey: data.issue.key, reason: '' }); setState({ data: { ...data, guard: g } }); } catch (e) { setState({ error: e }); }
    setBusy(false);
  };
  const autoBlocked = !done && !data.guard && data.autoGuard && r.level === 'high';
  const known = r.causes.filter((c) => c.cause !== 'unknown');
  return (
    <div className="panel">
      {data.needsReason.length > 0 && <QuickReason issueKey={data.issue.key} reopenId={data.needsReason[data.needsReason.length - 1]} causes={data.causes} onSaved={load} />}

      <header className="risk-head">
        <Badge level={r.level} />
        <div>
          <p className="headline">
            {r.similarReopened > 0
              ? <><b>{r.similarReopened} of {r.similarCount}</b> work items like this came back</>
              : LEVEL[r.level].line}
          </p>
          {r.similarCount > 0 && (
            <p className="sub">{pct(r.localRate)} of similar closed work items; {pct(r.baseRate)} across the project{r.top ? '; top 10% for this project' : ''}</p>
          )}
        </div>
      </header>

      {known.length > 0 && (
        <section>
          <h3>Why they came back</h3>
          <div className="chips">{r.causes.map((c) => <span key={c.cause} className={`chip cause-${c.cause}`}>{c.label} <b>{c.count}</b></span>)}</div>
        </section>
      )}

      {!done && data.guard && <Guard issueKey={data.issue.key} guard={data.guard} onChange={(guard) => setState({ data: { ...data, guard } })} />}

      {r.checklist.length > 0 && !done && !data.guard && (
        <section>
          <h3>Common checks for these causes</h3>
          <ul className="check">{r.checklist.map((c, i) => <li key={i}>{c.text}</li>)}</ul>
          {autoBlocked && <p className="warn">Auto-guard: Done is refused until this is guarded, or someone closes it anyway.</p>}
          {!autoBlocked && !data.autoGuard && r.level === 'high' && <p className="warn">{r.similarReopened} of {r.similarCount} work items like this came back. Nothing blocks Done here: guard it and Jira asks for the checks first.</p>}
          <button type="button" className="btn btn-primary" disabled={busy} onClick={guard}>{busy ? 'Guarding...' : 'Guard this before closing'}</button>
          {autoBlocked && <button type="button" className="btn btn-subtle" disabled={busy} onClick={closeAnyway}>Close anyway</button>}
          <p className="sub">Done is blocked until these are ticked. Anyone can still close anyway; it is recorded.</p>
        </section>
      )}
      {autoBlocked && !r.checklist.length && (
        <section className="guard guard-on">
          <h3>Done is blocked: high reopen risk</h3>
          <button type="button" className="btn btn-subtle" disabled={busy} onClick={closeAnyway}>Close anyway</button>
        </section>
      )}

      {r.cases.length > 0 && (
        <section>
          <h3>Past cases</h3>
          <ul className="cases">
            {r.cases.map((c) => (
              <li key={c.key}>
                <a href={`/browse/${c.key}`} onClick={(e) => openIssue(c.key, e)}><b>{c.key}</b> {c.summary}</a>
                <span className="meta">reopened {c.reopens}x &middot; {c.why.join(' · ')}</span>
                {c.reasons.filter((x) => x.note).slice(0, 1).map((x, i) => <q key={i}>{x.note}</q>)}
              </li>
            ))}
          </ul>
        </section>
      )}

      {r.own.length > 0 && (
        <section>
          <h3>This work item came back {r.own.length}x</h3>
          <ul className="own">{r.own.map((o) => <li key={o.id}><span className={`chip cause-${o.cause}`}>{o.label}</span> {new Date(o.at).toLocaleDateString()}{o.note ? <q>{o.note}</q> : null}</li>)}</ul>
        </section>
      )}
      <p className="foot">Similar = same component, epic or labels and similar summary words. Reopen = moved from a Done status back to an open one.</p>
    </div>
  );
}
