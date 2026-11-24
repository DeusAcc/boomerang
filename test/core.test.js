import { describe, it, expect } from 'vitest';
import { detectReopens, categoryLookup, normalizeHistory, eventReopen } from '../src/core/reopen.js';
import { classifyText, reasonFromComments, explicitCause, adfToText, CAUSES } from '../src/core/causes.js';
import { tokens, findSimilar, prepareIndex } from '../src/core/similarity.js';
import { projectStats, issueRisk, groupRates, trend, bucketFor, costBasis, closerRates, riskLevel, riskScore, riskCut, quantile, recentClosed, POOL_LIMIT, guardOutcomes } from '../src/core/stats.js';
import { SAMPLE_ITEMS, SAMPLE, pickKey, batches } from '../src/core/sample.js';

const STATUSES = [
  { id: '1', name: 'To Do', statusCategory: { key: 'new' } },
  { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
  { id: '10001', name: 'Done', statusCategory: { key: 'done' } },
  { id: '6', name: 'Closed', statusCategory: { key: 'done' } },
  { id: '7', name: 'In Review', statusCategory: { key: 'indeterminate' } },
];
const cat = categoryLookup(STATUSES);
const st = (from, to) => ({ field: 'status', fieldId: 'status', from: STATUSES.find((s) => s.name === from).id, fromString: from, to: STATUSES.find((s) => s.name === to).id, toString: to });
let hid = 100;
const h = (at, by, ...items) => ({ id: String(hid++), created: at, author: { accountId: by }, items });

describe('reopen detection from the changelog', () => {
  it('finds a done -> not-done move and links it to the close before it', () => {
    const r = detectReopens([
      h('2026-10-01T09:00:00.000Z', 'dev', st('To Do', 'In Progress')),
      h('2026-10-02T09:00:00.000Z', 'dev', st('In Progress', 'Done')),
      h('2026-10-04T09:00:00.000Z', 'qa', st('Done', 'In Progress')),
      h('2026-10-05T21:00:00.000Z', 'dev', st('In Progress', 'Done')),
    ].map((x) => normalizeHistory(x)), cat);
    expect(r.closes).toHaveLength(2);
    expect(r.reopens).toHaveLength(1);
    expect(r.reopens[0]).toMatchObject({ by: 'qa', closedBy: 'dev', closedAt: '2026-10-02T09:00:00.000Z', daysClosed: 2, reworkDays: 1.5, from: 'Done', to: 'In Progress' });
  });
  it('ignores moves inside the done category and into non-status fields', () => {
    const r = detectReopens([
      h('2026-10-01T09:00:00Z', 'dev', st('In Progress', 'Done')),
      h('2026-10-02T09:00:00Z', 'dev', st('Done', 'Closed'), { field: 'assignee', from: 'a', to: 'b' }),
    ], cat);
    expect(r.closes).toHaveLength(1);
    expect(r.reopens).toHaveLength(0);
  });
  it('a reopen from Closed (another done status) to To Do counts', () => {
    const r = detectReopens([h('2026-10-01T09:00:00Z', 'dev', st('In Progress', 'Closed')), h('2026-10-03T09:00:00Z', 'pm', st('Closed', 'To Do'))], cat);
    expect(r.reopens).toHaveLength(1);
    expect(r.reopens[0].reclosedAt).toBeNull();
  });
  it('treats a quick bounce by the same person as a mis-click, not a reopen', () => {
    const r = detectReopens([
      h('2026-10-01T09:00:00Z', 'dev', st('In Progress', 'Done')),
      h('2026-10-01T09:01:00Z', 'dev', st('Done', 'In Progress')),
      h('2026-10-01T15:00:00Z', 'dev', st('In Progress', 'Done')),
    ], cat);
    expect(r.reopens).toHaveLength(0);
    expect(r.ignored).toHaveLength(1);
    expect(r.closes).toHaveLength(1);
  });
  it('a quick reopen by someone else is real', () => {
    const r = detectReopens([h('2026-10-01T09:00:00Z', 'dev', st('In Progress', 'Done')), h('2026-10-01T09:01:00Z', 'qa', st('Done', 'In Review'))], cat);
    expect(r.reopens).toHaveLength(1);
  });
  it('sorts out-of-order histories and accepts epoch-ms timestamps (bulk fetch)', () => {
    const t0 = Date.parse('2026-10-01T09:00:00Z');
    const r = detectReopens([
      normalizeHistory({ id: 2, created: t0 + 86400000, author: { accountId: 'qa' }, items: [st('Done', 'In Progress')] }),
      normalizeHistory({ id: 1, created: t0, author: { accountId: 'dev' }, items: [st('In Progress', 'Done')] }),
    ], cat);
    expect(r.reopens).toHaveLength(1);
    expect(r.reopens[0].daysClosed).toBe(1);
  });
  it('unknown statuses fall back to names, then are skipped', () => {
    const r = detectReopens([h('2026-10-01T09:00:00Z', 'dev', { field: 'status', from: '999', fromString: 'Gone', to: '10001', toString: 'Done' })], cat);
    expect(r.closes).toHaveLength(0);
  });
  it('recognises a reopen in an issue-updated event changelog', () => {
    expect(eventReopen({ items: [st('Done', 'In Progress')] }, cat)).toBe(true);
    expect(eventReopen({ items: [st('In Progress', 'Done')] }, cat)).toBe(false);
    expect(eventReopen({ items: [{ field: 'summary' }] }, cat)).toBe(false);
  });
});

describe('cause classification', () => {
  it('reads the sample comments as the intended causes', () => {
    expect(classifyText('There is no test with zero-decimal currencies, only EUR was tested.').cause).toBe('test');
    expect(classifyText('Works on staging, but production still has the old webhook secret. The config change is missing.').cause).toBe('environment');
    expect(classifyText('Misunderstood requirement: the spec asks for both flows.').cause).toBe('requirement');
    expect(classifyText('Regression: since the fix, the last page is empty again').cause).toBe('regression');
    expect(classifyText('Only fixed on the checkout page, the invoice PDF still shows USD').cause).toBe('incomplete');
    expect(classifyText('Fails for phone numbers with special characters coming from the imported CSV data.').cause).toBe('data');
  });
  it('explains itself and says unknown when nothing matches', () => {
    const r = classifyText('Not tested on Safari');
    expect(r.matched).toContain('not tested');
    expect(r.confidence).toBeGreaterThan(0.5);
    expect(classifyText('Reopening, see call').cause).toBe('unknown');
  });
  it('an explicit tag wins', () => {
    expect(explicitCause('#reopen: env')).toBe('environment');
    expect(classifyText('cause=data but no test either').cause).toBe('data');
    expect(explicitCause('reason: banana')).toBeNull();
  });
  it('picks the reopener comment in the window, nearest first', () => {
    const reopen = { at: '2026-10-04T09:00:00Z', by: 'qa' };
    const comments = [
      { id: 'c1', at: '2026-10-01T09:00:00Z', by: 'qa', text: 'not tested at all' },
      { id: 'c2', at: '2026-10-04T09:02:00Z', by: 'pm', text: 'the spec asks for both flows' },
      { id: 'c3', at: '2026-10-04T09:05:00Z', by: 'qa', text: 'production config missing' },
    ];
    const r = reasonFromComments(reopen, comments);
    expect(r).toMatchObject({ cause: 'environment', commentId: 'c3' });
    expect(reasonFromComments(reopen, [comments[0]])).toBeNull();
  });
  it('a second reopen seconds after the first does not reuse the first comment', () => {
    const c1 = { id: 'c1', at: '2026-10-04T09:00:02Z', by: 'qa', text: 'Rounding edge case not tested' };
    const second = { at: '2026-10-04T09:00:06Z', by: 'qa', closedAt: '2026-10-04T09:00:04Z' };
    expect(reasonFromComments(second, [c1])).toBeNull();
    const c2 = { id: 'c2', at: '2026-10-04T09:00:07Z', by: 'qa', text: 'Old orders have a null value from the imported data' };
    expect(reasonFromComments(second, [c1, c2])).toMatchObject({ cause: 'data', commentId: 'c2' });
    expect(reasonFromComments({ at: second.at, by: 'qa' }, [c1, c2], { used: new Set(['c2']) })).toMatchObject({ commentId: 'c1' });
  });
  it('release and CI-bot bookkeeping comments are not a reason', () => {
    const reopen = { at: '2026-10-04T09:00:00Z', by: 'qa' };
    const bot = { id: 'b1', at: '2026-10-04T09:01:00Z', by: 'bot', text: 'Results for branch master: -1 overall, unit test failed' };
    const rel = { id: 'b2', at: '2026-10-04T09:02:00Z', by: 'rm', text: 'Resolved in release 1.38.0 (2024-10-15).' };
    expect(reasonFromComments(reopen, [bot, rel])).toBeNull();
  });
  it('flattens ADF comment bodies', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi ' }, { type: 'mention', attrs: { text: '@Ann' } }] }] };
    expect(adfToText(doc).trim()).toBe('Hi @Ann');
  });
  it('every cause has a checklist', () => {
    for (const c of CAUSES) expect(c.check.length).toBeGreaterThan(0);
  });
});

const close = (at, by = 'dev') => ({ at, by });
const reo = (at, closedAt, cause, extra = {}) => ({ at, by: 'qa', closedAt, closedBy: 'dev', reworkDays: 2, reason: cause ? { cause, note: `${cause} note` } : null, ...extra });
const ITEMS = [
  { key: 'P-1', summary: 'Refund rounding wrong for JPY', type: 'Bug', components: ['Payments'], labels: ['currency'], epic: { key: 'P-100', summary: 'Multi-currency' }, closes: [close('2026-09-01T10:00:00Z'), close('2026-09-05T10:00:00Z')], reopens: [reo('2026-09-02T10:00:00Z', '2026-09-01T10:00:00Z', 'test')] },
  { key: 'P-2', summary: 'Tax rounding off by one cent for CHF', type: 'Bug', components: ['Payments'], labels: ['currency'], epic: { key: 'P-100', summary: 'Multi-currency' }, closes: [close('2026-09-10T10:00:00Z'), close('2026-09-12T10:00:00Z')], reopens: [reo('2026-09-11T10:00:00Z', '2026-09-10T10:00:00Z', 'data')] },
  { key: 'P-3', summary: 'Currency symbol on invoice', type: 'Story', components: ['Payments'], labels: ['currency'], epic: { key: 'P-100', summary: 'Multi-currency' }, closes: [close('2026-10-01T10:00:00Z')], reopens: [] },
  { key: 'P-4', summary: 'Search ignores accents', type: 'Bug', components: ['Search'], labels: [], epic: null, closes: [close('2026-10-03T10:00:00Z')], reopens: [reo('2026-10-04T10:00:00Z', '2026-10-03T10:00:00Z', 'environment', { reclosedAt: null, reworkDays: null })] },
  { key: 'P-5', summary: 'Cart badge count', type: 'Bug', components: ['Cart'], labels: [], epic: null, closes: [close('2026-10-20T10:00:00Z', 'ann')], reopens: [] },
  { key: 'P-6', summary: 'Save cart for later', type: 'Story', components: ['Cart'], labels: [], epic: null, closes: [close('2026-11-02T10:00:00Z', 'ann')], reopens: [] },
  { key: 'P-7', summary: 'Gift message', type: 'Story', components: ['Cart'], labels: [], epic: null, closes: [], reopens: [] },
];

describe('similarity', () => {
  it('tokenizes with stop-words and light stemming', () => {
    expect(tokens('Fixed the refunds rounding for currencies')).toEqual(['refund', 'round', 'currency']);
  });
  it('finds items with the same component, epic and words, with reasons', () => {
    const t = { key: 'P-9', summary: 'Refund rounding for KRW', type: 'Bug', components: ['Payments'], labels: ['currency'], epic: { key: 'P-100' } };
    const m = findSimilar(t, ITEMS);
    expect(m[0].item.key).toBe('P-1');
    expect(m[0].reasons.map((r) => r.kind)).toEqual(expect.arrayContaining(['component', 'epic', 'label', 'words']));
    expect(m.map((x) => x.item.key)).not.toContain('P-5');
  });
  it('same type alone is not similar', () => {
    const t = { key: 'X', summary: 'zzz qqq', type: 'Bug', components: [], labels: [] };
    expect(findSimilar(t, ITEMS, { min: 0 })).toHaveLength(0);
  });
});

describe('statistics', () => {
  const s = projectStats(ITEMS);
  it('rates: reopened closed items over closed items', () => {
    expect(s.totals).toMatchObject({ items: 7, closed: 6, reopenedItems: 3, reopens: 3, rate: 0.5, withoutReason: 0 });
    expect(s.byComponent.find((r) => r.key === 'Payments')).toMatchObject({ closed: 3, reopened: 2, rate: 0.67 });
    expect(s.byComponent.find((r) => r.key === 'Cart').rate).toBe(0);
    expect(s.byEpic[0].key).toBe('P-100 Multi-currency');
  });
  it('top causes carry examples', () => {
    expect(s.top3.map((c) => c.cause).sort()).toEqual(['data', 'environment', 'test']);
    expect(s.top3[0].examples[0]).toHaveProperty('key');
  });
  it('closer rates', () => {
    const c = closerRates(ITEMS);
    expect(c.find((r) => r.key === 'dev')).toMatchObject({ closed: 6, reopened: 3, rate: 0.5 });
    expect(c.find((r) => r.key === 'ann').rate).toBe(0);
  });
  it('trend buckets by week over two months and marks bounced closes', () => {
    const t = trend(ITEMS);
    expect(t.unit).toBe('week');
    expect(t.points[0]).toMatchObject({ period: '2026-08-31', closes: 2, bounced: 1, rate: 0.5 });
    expect(t.points.reduce((x, p) => x + p.closes, 0)).toBe(8);
    expect(t.points.reduce((x, p) => x + p.bounced, 0)).toBe(3);
  });
  it('bucket size follows the span', () => {
    expect(bucketFor(400 * 86400000)).toBe('month');
    expect(bucketFor(5 * 86400000)).toBe('day');
    expect(bucketFor(10 * 3600000)).toBe('hour');
    expect(bucketFor(20 * 60000)).toBe('minute');
  });
  it('cost basis: setting, then measured median, then default', () => {
    expect(costBasis(ITEMS, 3).source).toBe('setting');
    expect(costBasis(ITEMS)).toMatchObject({ source: 'default', daysPerReopen: 1, measuredCount: 2 });
    const many = Array.from({ length: 5 }, (_, i) => ({ reopens: [{ reworkDays: 2 + i }] }));
    expect(costBasis(many)).toMatchObject({ source: 'measured', daysPerReopen: 4 });
    expect(s.cost.days).toBe(3);
  });
  it('groupRates puts items without the dimension in (none)', () => {
    expect(groupRates(ITEMS, (i) => i.labels).map((r) => r.key)).toContain('(none)');
  });
});

describe('risk on a work item', () => {
  it('high when similar items came back far above the base rate', () => {
    const t = { key: 'P-9', summary: 'Refund rounding for KRW', type: 'Bug', components: ['Payments'], labels: ['currency'], epic: { key: 'P-100' }, reopens: [] };
    const r = issueRisk(t, ITEMS);
    expect(r.level).toBe('high');
    expect(r.similarReopened).toBe(2);
    expect(r.cases[0]).toMatchObject({ key: 'P-1', reopens: 1 });
    expect(r.causes.map((c) => c.cause).sort()).toEqual(['data', 'test']);
    expect(r.checklist.length).toBe(4);
  });
  it('low when similar items stayed closed, none without history', () => {
    expect(issueRisk({ key: 'P-8', summary: 'Cart page slow', type: 'Bug', components: ['Cart'] }, ITEMS).level).toBe('low');
    expect(issueRisk({ key: 'P-8', summary: 'zzz', components: ['Nope'] }, ITEMS).level).toBe('none');
  });
});

describe('high-risk rule with a project cut', () => {
  it('score shrinks the local rate toward the base (A=5)', () => {
    expect(riskScore({ similar: 5, back: 2, base: 0.1 })).toBeCloseTo((2 + 0.5) / 10);
    expect(quantile([5, 1, 4, 2, 3], 0.9)).toBe(4);
    expect(quantile([], 0.9)).toBeNull();
  });
  it('with a cut: high needs 2 back, score above base and at or over the cut; without: the fixed rule', () => {
    const nb = { similar: 20, back: 3, base: 0.02 }; // local 15%: never high under the fixed rule
    expect(riskLevel(nb)).toBe('medium');
    expect(riskLevel(nb, { cut: 0.1 })).toBe('high');
    expect(riskLevel(nb, { cut: 0.2 })).toBe('medium');
    expect(riskLevel({ similar: 3, back: 1, base: 0.02 }, { cut: 0 })).toBe('medium'); // 1 back is never high
    expect(riskLevel({ similar: 10, back: 2, base: 0.5 }, { cut: 0 })).toBe('medium'); // score not above the base
    expect(riskLevel({ similar: 4, back: 2, base: 0.1 })).toBe('high');
  });
});

/** n synthetic closed items over a few components and words; every 9th came back. */
function synth(n) {
  const comps = ['Payments', 'Cart', 'Search', 'Auth', 'Billing', 'Mobile', 'Sync', 'Export'];
  const words = 'refund rounding currency cart checkout search index login token invoice tax export csv sync offline push'.split(' ');
  return Array.from({ length: n }, (_, i) => ({
    key: `S-${i + 1}`, summary: `${words[i % words.length]} ${words[(i * 7) % words.length]} ${words[(i * 3 + 1) % words.length]}`,
    type: i % 3 ? 'Bug' : 'Story', components: [comps[i % comps.length]], labels: i % 5 ? [] : ['hot'], epic: null,
    closes: [{ at: new Date(Date.UTC(2025, 0, 1) + i * 3600000).toISOString() }],
    reopens: i % 9 ? [] : [{ id: `r${i}`, at: new Date(Date.UTC(2025, 0, 1) + i * 3600000 + 1000).toISOString() }],
  }));
}

describe('similar items at scale', () => {
  it('a prepared index gives the same matches', () => {
    const pool = synth(200);
    const ix = prepareIndex(pool);
    for (const t of pool.slice(0, 20)) expect(findSimilar(t, pool, { index: ix })).toEqual(findSimilar(t, pool));
  });
  it('the pool is the most recently closed work items, at most POOL_LIMIT', () => {
    const pool = recentClosed(synth(POOL_LIMIT + 10));
    expect(pool).toHaveLength(POOL_LIMIT);
    expect(pool[0].key).toBe(`S-${POOL_LIMIT + 10}`);
  });
  it('the project cut over 1500 work items takes under 3 s; small projects get none', () => {
    const items = synth(1500);
    const t0 = performance.now();
    const r = riskCut(items);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(r).toMatchObject({ n: 300, closed: 1500 });
    expect(r.cut).toBeGreaterThan(0);
    expect(riskCut(synth(49)).cut).toBeNull();
  });
});

describe('sample project spec', () => {
  it('has reopens with and without comments, a mis-click and open items like the reopened ones', () => {
    const reopens = SAMPLE_ITEMS.flatMap((i) => i.steps.filter((s) => s.reopen !== undefined));
    expect(reopens.length).toBeGreaterThanOrEqual(12);
    expect(reopens.some((r) => r.reopen === null)).toBe(true);
    expect(SAMPLE_ITEMS.some((i) => i.steps.includes('misclick'))).toBe(true);
    for (const r of reopens.filter((x) => x.reopen)) expect(classifyText(r.reopen).cause).not.toBe('unknown');
    const epics = new Set(SAMPLE.epics.map((e) => e.ref));
    for (const i of SAMPLE_ITEMS) if (i.epic) expect(epics.has(i.epic)).toBe(true);
    for (const i of SAMPLE_ITEMS) for (const c of i.components) expect(SAMPLE.components).toContain(c);
  });
  it('picks a free key and batches', () => {
    expect(pickKey(['BOOM'])).toBe('BOOMS');
    expect(pickKey(SAMPLE.keys)).toBeNull();
    expect(batches(10, 4)).toEqual([[0, 4], [4, 8], [8, 10]]);
  });
});

describe('guarded vs not guarded closes', () => {
  const T = (d) => `2026-10-${String(d).padStart(2, '0')}T10:00:00.000Z`;
  const closed = (key, day, back = false) => ({ key, closes: [{ at: T(day), by: 'dev' }], reopens: back ? [{ at: T(day + 1), closedAt: T(day) }] : [] });
  const ticked = (key, day) => ({ issueKey: key, createdAt: T(day), overridden: null, checks: [{ text: 'a', done: true, at: T(day) }] });

  it('no guard: zeros, no rates, not comparable', () => {
    const g = guardOutcomes([closed('P-1', 5, true)], []);
    expect(g).toMatchObject({ since: null, comparable: false, guarded: { closes: 0, back: 0, rate: null }, unguarded: { closes: 0, back: 0, rate: null } });
  });
  it('under 10 closes per group: counts, rate null', () => {
    const g = guardOutcomes([closed('P-1', 5, true), closed('P-2', 6)], [ticked('P-1', 4)]);
    expect(g.guarded).toEqual({ closes: 1, back: 1, rate: null });
    expect(g.unguarded).toEqual({ closes: 1, back: 0, rate: null });
    expect(g.comparable).toBe(false);
  });
  it('10 vs 10: rates 0.1 vs 0.4, comparable', () => {
    const items = []; const guards = [];
    for (let i = 0; i < 10; i++) { items.push(closed(`G-${i}`, 10, i < 1)); guards.push(ticked(`G-${i}`, 9)); }
    for (let i = 0; i < 10; i++) items.push(closed(`U-${i}`, 10, i < 4));
    const g = guardOutcomes(items, guards);
    expect(g.guarded).toEqual({ closes: 10, back: 1, rate: 0.1 });
    expect(g.unguarded).toEqual({ closes: 10, back: 4, rate: 0.4 });
    expect(g.comparable).toBe(true);
    expect(g.since).toBe(T(9));
  });
  it('a close before the guard is not a guarded close', () => {
    const g = guardOutcomes([closed('P-1', 5), closed('P-2', 8)], [ticked('P-1', 6), ticked('P-9', 4)]);
    expect(g.guarded.closes).toBe(0);
    expect(g.unguarded.closes).toBe(2);
  });
  it('unguarded closes before the first guard are left out', () => {
    const g = guardOutcomes([closed('P-1', 2, true), closed('P-2', 3), closed('P-3', 8)], [ticked('P-3', 7)]);
    expect(g.since).toBe(T(7));
    expect(g.unguarded.closes).toBe(0);
    expect(g.guarded.closes).toBe(1);
  });
  it('Close anyway before the close counts as anyway', () => {
    const g = guardOutcomes([closed('P-1', 8, true)], [{ issueKey: 'P-1', createdAt: T(7), checks: [{ text: 'a', done: false, at: null }], overridden: { at: T(7), by: 'x' } }]);
    expect(g.anyway).toEqual({ closes: 1, back: 1, rate: null });
    expect(g.guarded.closes + g.unguarded.closes).toBe(0);
  });
  it('checks open at the close, or a second close after a reopen, are not guarded', () => {
    const late = { issueKey: 'P-1', createdAt: T(7), overridden: null, checks: [{ text: 'a', done: true, at: T(9) }] };
    expect(guardOutcomes([closed('P-1', 8)], [late])).toMatchObject({ guarded: { closes: 0 }, unguarded: { closes: 1 } });
    const twice = { key: 'P-2', closes: [{ at: T(8) }, { at: T(12) }], reopens: [{ at: T(10), closedAt: T(8) }] };
    expect(guardOutcomes([twice], [ticked('P-2', 7)])).toMatchObject({ guarded: { closes: 1, back: 1 }, unguarded: { closes: 1, back: 0 } });
  });
});
