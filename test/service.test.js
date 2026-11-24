import { describe, it, expect, beforeEach } from 'vitest';
import * as svc from '../src/forge/service.js';
import { memoryStore, fakeJira } from './fakes/memory.js';
import { SAMPLE_ITEMS } from '../src/core/sample.js';
import { casesForPrompt } from '../src/core/checks.js';

let t;
let d;
const clock = () => { t += 30000; return new Date(t).toISOString(); };

async function playSample() {
  const s = await svc.sampleStart(d, {}, 'user-1');
  // steps of 4 items (each step creates its items in parallel); the fake clock ticks 30 s per call, so the steps
  // run one after the other here to keep the mis-click under 5 simulated minutes
  let made = 0;
  for (let i = 0; i < SAMPLE_ITEMS.length; i += 4) made += (await svc.sampleStep(d, { from: i, to: i + 4 })).created;
  expect(made).toBe(SAMPLE_ITEMS.length);
  return s;
}
async function scanAll(key) {
  let r = await svc.scanStep(d, { projectKey: key });
  while (!r.done) r = await svc.scanStep(d, { projectKey: key, cursor: r.cursor });
  return r;
}

beforeEach(() => {
  t = Date.parse('2026-11-01T08:00:00Z');
  d = { jira: fakeJira({ clock }), store: memoryStore(), now: () => new Date(t).toISOString() };
});

describe('sample project + scan', () => {
  it('creates the sample with real transitions, and the scan finds the reopens and their reasons', async () => {
    const s = await playSample();
    expect(s.projectKey).toBe('BOOM');
    expect([...d.jira.issues.values()].filter((i) => i.fields.project.key === 'BOOM').length).toBe(SAMPLE_ITEMS.length + 3);
    const reopenSteps = SAMPLE_ITEMS.flatMap((i) => i.steps.filter((x) => x.reopen !== undefined)).length;
    expect(d.jira.calls.filter((c) => c[3] === 'app').length).toBe(reopenSteps);
    const r = await scanAll('BOOM');
    expect(r.meta).toMatchObject({ status: 'done', reopens: reopenSteps, ignored: 1 });
    const stats = (await svc.getProjectStats(d, { projectKey: 'BOOM' })).stats;
    expect(stats.totals.reopens).toBe(reopenSteps);
    expect(stats.totals.withoutReason).toBe(1);
    expect(stats.byComponent[0].key).toBe('Payments');
    expect(stats.top3.map((c) => c.cause)).toContain('environment');
    // entity property for JQL
    const jpy = [...d.jira.issues.values()].find((i) => i.fields.summary.startsWith('Refund amount rounding'));
    expect(jpy.property).toMatchObject({ reopens: 1, lastCause: 'test' });
  });
  it('a full scan drops records left over from a deleted project with the same key', async () => {
    await d.store.set('item:BOOM:99999', { id: '99999', key: 'BOOM-1', project: 'BOOM', summary: 'old', closes: [{ at: d.now() }], reopens: [] });
    await playSample();
    const r = await scanAll('BOOM');
    expect(r.meta.dropped).toBe(1);
    expect(await d.store.get('item:BOOM:99999')).toBeUndefined();
    expect((await svc.getProjectStats(d, { projectKey: 'BOOM' })).stats.totals.closed).toBe(r.meta.closed);
  });
  it('the same bounce, undone after more than 5 minutes, is a real reopen', async () => {
    const slow = () => { t += 7 * 60000; return new Date(t).toISOString(); };
    d.jira = fakeJira({ clock: slow });
    await playSample();
    const r = await scanAll('BOOM');
    const reopenSteps = SAMPLE_ITEMS.flatMap((i) => i.steps.filter((x) => x.reopen !== undefined)).length;
    expect(r.meta).toMatchObject({ ignored: 0, reopens: reopenSteps + 1 });
  });
  it('a second scan keeps reasons picked by hand', async () => {
    await playSample();
    await scanAll('BOOM');
    const partial = [...d.jira.issues.values()].find((i) => i.fields.summary.startsWith('Partial refund'));
    const risk = await svc.getIssueRisk(d, { issueKey: partial.key });
    expect(risk.needsReason).toHaveLength(1);
    await svc.setReason(d, { issueKey: partial.key, reopenId: risk.needsReason[0], cause: 'data' }, 'user-1');
    await scanAll('BOOM');
    const again = await svc.getIssueRisk(d, { issueKey: partial.key });
    expect(again.needsReason).toHaveLength(0);
    expect(again.risk.own[0].cause).toBe('data');
  });
});

describe('panel risk', () => {
  it('the open KRW item is high risk, with clickable past cases and a checklist', async () => {
    await playSample();
    await scanAll('BOOM');
    const krw = [...d.jira.issues.values()].find((i) => i.fields.summary.startsWith('Refund rounding for KRW'));
    const r = await svc.getIssueRisk(d, { issueKey: krw.key });
    expect(r.scanned).toBe(true);
    expect(r.risk.level).toBe('high');
    expect(r.risk.cases[0].why.join(' ')).toMatch(/Payments/);
    expect(r.risk.checklist.length).toBeGreaterThan(0);
    const a = await svc.actionReopenRisk(d, { issueKey: krw.key });
    expect(a.summary).toMatch(/^BOOM-\d+: \d+ of \d+ similar closed work items came back \(.*\): high for this project\./);
    expect(a.summary).not.toMatch(/will|likely|risk:/);
  });
  it('the delivery-estimate cart item is low risk', async () => {
    await playSample();
    await scanAll('BOOM');
    const cart = [...d.jira.issues.values()].find((i) => i.fields.summary.startsWith('Cart: show delivery'));
    expect(['low', 'medium']).toContain((await svc.getIssueRisk(d, { issueKey: cart.key })).risk.level);
  });
  it('refuses items the person cannot see and bad input', async () => {
    await playSample();
    const k = [...d.jira.issues.keys()][5];
    d.jira.hidden.add(k);
    await expect(svc.getIssueRisk(d, { issueKey: k })).rejects.toThrow(/cannot see/);
    await expect(svc.getIssueRisk(d, { issueKey: 'nope' })).rejects.toThrow(/work item key/);
    await expect(svc.setReason(d, { issueKey: 'BOOM-1', reopenId: 'x', cause: 'banana' })).rejects.toThrow(/listed reasons/);
  });
  it('before a scan the panel says so', async () => {
    await playSample();
    const r = await svc.getIssueRisk(d, { issueKey: 'BOOM-4' });
    expect(r.scanned).toBe(false);
    expect((await svc.actionReopenRisk(d, { issueKey: 'BOOM-4' })).summary).toMatch(/not been scanned/);
  });
});

describe('live events', () => {
  it('a reopen event refreshes the record; a later comment fills the reason', async () => {
    await playSample();
    await scanAll('BOOM');
    const it = [...d.jira.issues.values()].find((i) => i.fields.summary.startsWith('Save cart for later'));
    await d.jira.moveTo(it.key, 'indeterminate', 'app');
    const h = it.histories.at(-1);
    const r = await svc.onIssueUpdated(d, { issue: { id: it.id, key: it.key }, changelog: { id: h.id, items: h.items } });
    expect(r).toMatchObject({ reopen: true, reopens: 1 });
    t += 60000;
    await d.jira.addComment(it.key, 'Not tested with an empty cart', 'user');
    const c = await svc.onIssueCommented(d, { issue: { id: it.id, key: it.key, fields: { project: { key: 'BOOM' } } } });
    expect(c.cause).toBe('test');
    expect((await svc.onIssueUpdated(d, { issue: { id: it.id, key: it.key }, changelog: { items: [{ field: 'summary' }] } })).skipped).toBeTruthy();
  });
});

describe('project actions and settings', () => {
  it('summarises the project and honours the days-per-reopen setting', async () => {
    await playSample();
    await scanAll('BOOM');
    await svc.saveSettings(d, { projectKey: 'BOOM', daysPerReopen: 2 });
    const a = await svc.actionProjectReopens(d, { projectKey: 'boom' });
    expect(a.summary).toMatch(/came back/);
    expect(a.cost).toMatchObject({ source: 'setting', daysPerReopen: 2 });
    expect(a.topCauses.length).toBe(3);
    await expect(svc.saveSettings(d, { projectKey: 'BOOM', daysPerReopen: 99 })).rejects.toThrow();
    expect((await svc.actionProjectReopens(d, { projectKey: 'OLD' })).summary).toMatch(/not been scanned/);
  });
  it('home lists projects with their scan state', async () => {
    await playSample();
    await scanAll('BOOM');
    const h = await svc.home(d);
    expect(h.projects.find((p) => p.key === 'BOOM').scan.status).toBe('done');
    expect(h.sample.projectKey).toBe('BOOM');
  });
});

describe('close gate', () => {
  it('blocks Done while guard checks are open, cites past cases, lets through when ticked or closed anyway', async () => {
    await playSample();
    await scanAll('BOOM');
    let key;
    for (let n = 1; n <= SAMPLE_ITEMS.length + 3 && !key; n++) {
      const r = await svc.getIssueRisk(d, { issueKey: `BOOM-${n}` }).catch(() => null);
      if (r?.risk.checklist.length && r.risk.cases.length) key = `BOOM-${n}`;
    }
    expect(key).toBeTruthy();
    await svc.saveSettings(d, { projectKey: 'BOOM', autoGuard: false });
    expect(await svc.gateVerdict(d, key)).toEqual({ result: true });
    const g = await svc.guardCreate(d, { issueKey: key }, 'user-1');
    expect(g.checks.length).toBeGreaterThan(0);
    let v = await svc.gateVerdict(d, key);
    expect(v.result).toBe(false);
    expect(v.errorMessage).toContain(g.cases[0]);
    for (let i = 0; i < g.checks.length; i++) await svc.guardToggle(d, { issueKey: key, index: i, done: true }, 'user-1');
    expect((await svc.gateVerdict(d, key)).result).toBe(true);
    await svc.guardToggle(d, { issueKey: key, index: 0, done: false }, 'user-1');
    expect((await svc.gateVerdict(d, key)).result).toBe(false);
    await svc.guardOverride(d, { issueKey: key, reason: 'hotfix' }, 'user-1');
    expect((await svc.gateVerdict(d, key)).result).toBe(true);
    expect((await svc.getIssueRisk(d, { issueKey: key })).guard.overridden.open.length).toBe(1);
  });

  it('auto-guard: a high-risk item nobody guarded is refused at Done, with what to do; Guard or Close anyway lets it through', async () => {
    await playSample();
    await scanAll('BOOM');
    const krw = [...d.jira.issues.values()].find((i) => i.fields.summary.startsWith('Refund rounding for KRW')).key;
    const cart = [...d.jira.issues.values()].find((i) => i.fields.summary.startsWith('Cart: show delivery')).key;
    expect((await svc.getProjectStats(d, { projectKey: 'BOOM' })).settings.autoGuard).toBe(true); // on by default on the sample
    expect((await svc.getIssueRisk(d, { issueKey: krw })).autoGuard).toBe(true);
    expect(await d.store.get(`guard:${krw}`)).toBeUndefined();

    const v = await svc.gateVerdict(d, krw);
    expect(v.result).toBe(false);
    expect(v.errorMessage).toMatch(/^Boomerang: \d+ of \d+ like this came back \(BOOM-\d+(, BOOM-\d+)*\)\. Guard it in the Boomerang panel, or Close anyway\.$/);
    expect(v.errorMessage.length).toBeLessThan(180); // Jira's flag shows about 4 lines
    expect((await svc.gateVerdict(d, cart)).result).toBe(true); // low risk passes

    // the sample is small (< 50 closed): no project cut, the fixed rule keeps the KRW item (BOOM-42 live) high
    expect(await svc.riskCutStep(d, { projectKey: 'BOOM' })).toMatchObject({ cut: null, n: 0 });
    expect((await svc.gateVerdict(d, krw)).result).toBe(false);
    // with a project cut the panel and the gate read it: a cut above its score lets it through, one below flags it
    await d.store.set('risk:BOOM', { cut: 0.99, n: 300 });
    expect((await svc.getIssueRisk(d, { issueKey: krw })).risk).toMatchObject({ level: 'medium', top: false });
    expect((await svc.gateVerdict(d, krw)).result).toBe(true);
    await d.store.set('risk:BOOM', { cut: 0.01, n: 300 });
    expect((await svc.getIssueRisk(d, { issueKey: krw })).risk).toMatchObject({ level: 'high', top: true });
    await d.store.delete('risk:BOOM');

    // Guard -> the open checks block, ticking them lets it through
    const g = await svc.guardCreate(d, { issueKey: krw }, 'user-1');
    const v2 = await svc.gateVerdict(d, krw);
    expect(v2.errorMessage).toMatch(/^Boomerang: tick the \d open checks? in the Boomerang panel, or Close anyway\./);
    expect(v2.errorMessage.length).toBeLessThan(180);
    for (let i = 0; i < g.checks.length; i++) await svc.guardToggle(d, { issueKey: krw, index: i, done: true }, 'user-1');
    expect((await svc.gateVerdict(d, krw)).result).toBe(true);

    // Close anyway without a guard is recorded and lets it through
    await d.store.delete(`guard:${krw}`);
    expect((await svc.gateVerdict(d, krw)).result).toBe(false);
    const o = await svc.guardOverride(d, { issueKey: krw, reason: '' }, 'user-1');
    expect(o).toMatchObject({ source: 'auto', checks: [], overridden: { by: 'user-1' } });
    expect((await svc.gateVerdict(d, krw)).result).toBe(true);

    // switched off for the project -> only guarded items are refused
    await d.store.delete(`guard:${krw}`);
    await svc.saveSettings(d, { projectKey: 'BOOM', autoGuard: false });
    expect((await svc.gateVerdict(d, krw)).result).toBe(true);
    expect((await svc.getProjectStats(d, { projectKey: 'BOOM' })).settings).toMatchObject({ autoGuard: false, daysPerReopen: null });
    await expect(svc.saveSettings(d, { projectKey: 'BOOM', autoGuard: 'yes' })).rejects.toThrow();
  });

  it('auto-guard is off by default outside the sample project', async () => {
    await playSample();
    await d.store.set('sample', { projectKey: 'OTHER' });
    expect((await svc.getProjectStats(d, { projectKey: 'BOOM' })).settings.autoGuard).toBe(false);
  });

  it('outside the sample a score alone never refuses Done: a stored auto-guard is ignored and cannot be turned on', async () => {
    await playSample();
    await scanAll('BOOM');
    const krw = [...d.jira.issues.values()].find((i) => i.fields.summary.startsWith('Refund rounding for KRW')).key;
    await d.store.set('sample', { projectKey: 'OTHER' });
    await d.store.set('settings:BOOM', { autoGuard: true });
    expect((await svc.getIssueRisk(d, { issueKey: krw })).risk.level).toBe('high');
    expect((await svc.getIssueRisk(d, { issueKey: krw })).autoGuard).toBe(false);
    expect(await svc.gateVerdict(d, krw)).toEqual({ result: true });
    await expect(svc.saveSettings(d, { projectKey: 'BOOM', autoGuard: true })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    const saved = await svc.saveSettings(d, { projectKey: 'BOOM', daysPerReopen: 2 });
    expect(saved).toMatchObject({ autoGuard: false, sample: false });
    expect(await d.store.get('settings:BOOM')).not.toHaveProperty('sample');
    await svc.guardCreate(d, { issueKey: krw }, 'user-1');
    expect((await svc.gateVerdict(d, krw)).result).toBe(false);
  });

  it('the project view counts a guarded close, and whether it came back', async () => {
    await playSample();
    await scanAll('BOOM');
    const krw = [...d.jira.issues.values()].find((i) => i.fields.summary.startsWith('Refund rounding for KRW')).key;
    expect((await svc.getProjectStats(d, { projectKey: 'BOOM' })).guards).toMatchObject({ since: null, comparable: false });
    const g = await svc.guardCreate(d, { issueKey: krw }, 'user-1');
    for (let i = 0; i < g.checks.length; i++) await svc.guardToggle(d, { issueKey: krw, index: i, done: true }, 'user-1');
    t += 60000;
    await d.jira.moveTo(krw, 'done', 'user');
    await svc.refreshIssue(d, krw);
    let s = await svc.getProjectStats(d, { projectKey: 'BOOM' });
    expect(s.guards.guarded).toEqual({ closes: 1, back: 0, rate: null });
    expect(s.guards.comparable).toBe(false);
    expect((await svc.actionProjectReopens(d, { projectKey: 'BOOM' })).summary).toMatch(/guarded closes with checks ticked 0 of 1 came back.*Too few closes to compare\./);
    t += 10 * 60000; // past the 5-minute mis-click window
    await d.jira.moveTo(krw, 'indeterminate', 'user');
    await svc.refreshIssue(d, krw);
    s = await svc.getProjectStats(d, { projectKey: 'BOOM' });
    expect(s.guards.guarded).toEqual({ closes: 1, back: 1, rate: null });
  });

  it('Rovo guard: Forge LLM checks keep only real past keys; invented keys fall back to the cause list', async () => {
    await playSample();
    await scanAll('BOOM');
    let key, risk;
    for (let n = 1; n <= SAMPLE_ITEMS.length + 3 && !key; n++) {
      const r = await svc.getIssueRisk(d, { issueKey: `BOOM-${n}` }).catch(() => null);
      if (r?.risk.checklist.length && r.risk.cases.length >= 2) { key = `BOOM-${n}`; risk = r.risk; }
    }
    const real = casesForPrompt(risk)[0].key;
    d.llm = { complete: async () => ({ model: 'fake', text: JSON.stringify({ checks: [{ text: `Retest the case from ${real}`, cases: [real] }, { text: 'Check BOOM-999 too', cases: ['BOOM-999'] }] }) }) };
    const r = await svc.actionGuard(d, { issueKey: key }, 'user-1');
    expect(r.checksFrom).toBe('forge-llm');
    expect(r.checks).toEqual([`Retest the case from ${real} (${real})`]);
    expect(r.pastCases).toEqual([real]);
    expect(d.jira.calls.length).toBeGreaterThan(0);
    const v = await svc.gateVerdict(d, key);
    expect(v.errorMessage).toContain(real);

    // a model that only invents keys -> deterministic checks from causes.js
    d.llm = { complete: async () => ({ model: 'fake', text: '{"checks":[{"text":"Check BOOM-777","cases":["BOOM-777"]}]}' }) };
    const g2 = await svc.guardCreate(d, { issueKey: key }, 'user-1').catch(() => null);
    expect(g2.checksFrom).toBe('forge-llm'); // cached proposal for the same cases
    await d.store.delete(`proposal:${key}`);
    const g3 = await svc.guardCreate(d, { issueKey: key }, 'user-1');
    expect(g3.checksFrom).toBe('rules');
    expect(g3.checks.map((c) => c.text)).toEqual(risk.checklist.slice(0, 3).map((c) => c.text));
    expect(JSON.stringify(g3)).not.toContain('BOOM-777');
  });
});
