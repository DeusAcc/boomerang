// Project view (jira:projectPage) and the home page (jira:globalPage): pick a project or create the sample one.
import { useCallback, useEffect, useState } from 'react';
import { call, openIssue, scanProject } from './api.js';
import { ErrorBox, Logo, Spinner, pct } from './ui.jsx';

const SAMPLE_BATCH = 4; // work items per resolver call (created in parallel inside the call)
const SAMPLE_LANES = 4; // resolver calls at once
const SAMPLE_EPICS = 3;

/** Runs `jobs` (functions returning promises) with at most `lanes` at once. */
async function pool(jobs, lanes) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(lanes, jobs.length) }, async () => {
    while (next < jobs.length) await jobs[next++]();
  }));
}

function GateButton({ projectKey, gate, onDone }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  if (gate?.on) return <span className="chip chip-on" title="Done is refused while a work item has open Boomerang checks">Close gate on</span>;
  const turnOn = async () => {
    setBusy(true); setErr(null);
    try { await call('gateAttach', { projectKey }); await onDone(); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <>
      <button type="button" className="btn" disabled={busy} onClick={turnOn} title="Adds the Boomerang validator to the transitions into Done of this project's workflow">{busy ? 'Turning on...' : 'Turn on close gate'}</button>
      {err && <span className="err">{err}</span>}
    </>
  );
}

/** Per-project switch: the close gate also stops high-risk work items nobody guarded. */
function AutoGuard({ projectKey, on, onDone }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const flip = async () => {
    setBusy(true); setErr(null);
    try { await call('saveSettings', { projectKey, autoGuard: !on }); await onDone(); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <label className="toggle" title="When on, Done is refused on a high-risk work item until someone guards it or uses Close anyway in the Boomerang panel">
      <input type="checkbox" checked={on} disabled={busy} onChange={flip} /> Auto-guard high-risk items
      {err && <span className="err">{err}</span>}
    </label>
  );
}

function Rates({ title, rows }) {
  const top = rows.filter((r) => r.reopened > 0 && r.key !== '(none)').slice(0, 5);
  if (!top.length) return null;
  const max = Math.max(...top.map((r) => r.rate), 0.01);
  return (
    <section className="card">
      <h3>{title}</h3>
      <ul className="bars">
        {top.map((r) => (
          <li key={r.key}>
            <span className="bar-label">{r.key}</span>
            <span className="bar"><span style={{ width: `${(r.rate / max) * 100}%` }} /></span>
            <span className="bar-val">{pct(r.rate)} <small>{r.reopened}/{r.closed}</small></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const GUARD_ROWS = [['guarded', 'Guarded, checks ticked'], ['anyway', 'Closed anyway'], ['unguarded', 'Not guarded, same period']];

/** Guarded vs not guarded closes since the first guard: counts always, rates only from 10 closes per group. */
function GuardOutcomes({ g }) {
  if (!g) return null;
  const empty = !g.guarded?.closes && !g.anyway?.closes;
  return (
    <section className="card">
      <h3>Guarded vs not guarded</h3>
      {empty ? <p className="msg">No work item has been closed through a guard yet.</p> : (
        <>
          <ul className="bars counts">
            {GUARD_ROWS.map(([k, label]) => (
              <li key={k}>
                <span className="bar-label">{label}</span>
                <span className="bar-val">{g[k].back} of {g[k].closes} came back{g[k].rate !== null && <small> {pct(g[k].rate)}</small>}</span>
              </li>
            ))}
          </ul>
          <p className="sub">{g.comparable ? 'Counts since the first guard. A description of what happened, not proof that guards caused it.' : 'Too few closes to compare: rates appear from 10 closes per group.'}</p>
        </>
      )}
    </section>
  );
}

export default function Project({ projectKey, onBack }) {
  const [state, setState] = useState({ loading: true });
  const [scan, setScan] = useState(null);
  const load = useCallback(() => call('getProjectStats', { projectKey }).then((data) => setState({ data }), (error) => setState({ error })), [projectKey]);
  useEffect(() => { load(); }, [load]);
  if (state.loading) return <Spinner />;
  if (state.error) return <ErrorBox error={state.error} onRetry={load} />;
  const { data } = state;
  const s = data.stats;
  const run = async () => {
    setScan({ scanned: 0 });
    try { await scanProject(projectKey, setScan); await load(); } catch (e) { setState({ error: e }); }
    setScan(null);
  };
  return (
    <div className="page">
      <header className="page-head">
        <Logo size={28} />
        <h1>Why work comes back in {projectKey}</h1>
        {onBack && <button type="button" className="btn btn-subtle" onClick={onBack}>All projects</button>}
        {data.scan && <GateButton projectKey={projectKey} gate={data.gate} onDone={load} />}
        {data.scan && data.gate?.on && data.sample && <AutoGuard projectKey={projectKey} on={!!data.settings.autoGuard} onDone={load} />}
        <button type="button" className="btn" disabled={!!scan} onClick={run}>{scan ? `Scanning... ${scan.scanned}` : data.scan ? 'Rescan' : 'Scan history'}</button>
      </header>
      {!data.scan && !scan && <p className="msg">Boomerang has not read this project's history yet. The scan reads each work item's status changes once; new reopens are then caught live.</p>}
      {data.scan && (
        <>
          <div className="kpis">
            <div className="kpi"><b>{pct(s.totals.rate)}</b><span>of closed work items came back</span></div>
            <div className="kpi"><b>{s.totals.reopenedItems}</b><span>reopened of {s.totals.closed} closed</span></div>
            <div className="kpi"><b>{s.cost.days}</b><span>days of rework (est.)</span></div>
            <div className="kpi"><b>{s.totals.withoutReason}</b><span>{s.totals.withoutReason === 1 ? "reopen" : "reopens"} with no reason yet</span></div>
          </div>
          {s.causes?.length > 0 && (
            <section className="card">
              <h3>Why they came back</h3>
              <ul className="causes">
                {s.causes.map((c) => (
                  <li key={c.cause}>
                    <span className={`chip cause-${c.cause}`}>{c.label} <b>{c.count}</b></span>
                    {(c.examples || []).slice(0, 3).map((x) => <a key={x.key} href={`/browse/${x.key}`} onClick={(e) => openIssue(x.key, e)} title={x.note || x.summary}>{x.key}</a>)}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="grid2">
            <Rates title="Components" rows={s.byComponent || []} />
            <Rates title="Work types" rows={s.byType || []} />
          </div>
          <Rates title="Epics" rows={s.byEpic || []} />
          <GuardOutcomes g={data.guards} />
        </>
      )}
    </div>
  );
}

export function Home() {
  const [state, setState] = useState({ loading: true });
  const [open, setOpen] = useState(null);
  const [sample, setSample] = useState(null);
  const load = useCallback(() => call('home').then((data) => setState({ data }), (error) => setState({ error })), []);
  useEffect(() => { load(); }, [load]);
  if (open) return <Project projectKey={open} onBack={() => { setOpen(null); load(); }} />;
  if (state.loading) return <Spinner />;
  if (state.error) return <ErrorBox error={state.error} onRetry={load} />;
  const createSample = async () => {
    try {
      const st = await call('sampleStart');
      let created = 0;
      setSample({ stage: `Creating work items 0/${st.total}` });
      const jobs = [];
      for (let i = 0; i < st.total; i += SAMPLE_BATCH) {
        jobs.push(async () => {
          created += (await call('sampleStep', { from: i, to: i + SAMPLE_BATCH })).created;
          setSample({ stage: `Creating work items ${created}/${st.total}` });
        });
      }
      await pool(jobs, SAMPLE_LANES);
      setSample({ stage: 'Reading the history' });
      // The close gate goes on the sample's workflow while the scan runs; a failure only skips the gate.
      const gate = call('gateAttach', { projectKey: st.projectKey }).catch(() => null);
      // Search can lag a few seconds behind brand new work items: scan again until it sees them all.
      for (let i = 0; i < 3; i++) {
        const meta = await scanProject(st.projectKey);
        if (meta.scanned >= st.total + SAMPLE_EPICS) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
      await gate;
      setSample(null);
      setOpen(st.projectKey);
    } catch (e) { setSample(null); setState({ error: e }); }
  };
  const { projects } = state.data;
  const scanned = projects.filter((p) => p.scan);
  const others = projects.filter((p) => !p.scan);
  return (
    <div className="page">
      <header className="page-head"><Logo size={28} /><h1>Boomerang</h1></header>
      <p className="lead">See which work comes back after Done, and why, before you close the next one.</p>
      <section className="card">
        <h3>Try it on a sample project</h3>
        <p className="sub">Creates a small Jira project with a realistic history of closes and reopens, scans it and turns on the close gate. About 30 seconds; needs a Jira admin.</p>
        <button type="button" className="btn btn-primary" disabled={!!sample} onClick={createSample}>
          {sample ? `${sample.stage}...` : 'Create sample project'}
        </button>
      </section>
      <section className="card">
        <h3>Your projects</h3>
        {scanned.length > 0 && (
          <ul className="projects">
            {scanned.map((p) => (
              <li key={p.key}>
                <button type="button" className="link" onClick={() => setOpen(p.key)}><b>{p.key}</b> {p.name}</button>
                <span className="meta">{p.scan.reopened ?? p.scan.reopens} of {p.scan.closed} closed work items came back</span>
              </li>
            ))}
          </ul>
        )}
        {others.length > 0 && (
          <label className="pick">
            {scanned.length ? 'Scan another project' : 'Pick a project to scan'}{' '}
            <select value="" onChange={(e) => e.target.value && setOpen(e.target.value)}>
              <option value="">{others.length} not scanned yet...</option>
              {others.map((p) => <option key={p.key} value={p.key}>{p.key} {p.name}</option>)}
            </select>
          </label>
        )}
      </section>
    </div>
  );
}
