// Project statistics and per-item risk (pure). Input: item records built by the scan
// ({ key, summary, type, components, labels, epic, closes: [{at, by}], reopens: [{at, by, closedAt, closedBy, reworkDays, reason}] }).

import { CAUSES, OTHER, UNKNOWN, causeById } from './causes.js';
import { findSimilar, prepareIndex } from './similarity.js';

export const DEFAULT_DAYS_PER_REOPEN = 1;
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const causeOf = (r) => r.reason?.cause || UNKNOWN.id;

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Days of rework per reopen: the team's setting if given, else the measured median time from reopen to done again
 * (when there are at least 5 measured reopens and it is at least a quarter day), else 1 day.
 */
export function costBasis(items, setting = null) {
  const measured = items.flatMap((i) => i.reopens || []).map((r) => r.reworkDays).filter((x) => typeof x === 'number' && x >= 0);
  const med = median(measured);
  if (typeof setting === 'number' && setting > 0) return { daysPerReopen: setting, source: 'setting', measuredMedian: med, measuredCount: measured.length };
  if (measured.length >= 5 && med >= 0.25) return { daysPerReopen: round(med, 1), source: 'measured', measuredMedian: med, measuredCount: measured.length };
  return { daysPerReopen: DEFAULT_DAYS_PER_REOPEN, source: 'default', measuredMedian: med, measuredCount: measured.length };
}

/** Groups closed items by a dimension; rate = share of closed items that came back at least once. */
export function groupRates(items, keysOf, { minClosed = 1 } = {}) {
  const g = new Map();
  for (const it of items) {
    if (!it.closes?.length) continue;
    const keys = keysOf(it);
    for (const k of keys.length ? keys : ['(none)']) {
      const row = g.get(k) || { key: k, closed: 0, reopened: 0, reopens: 0 };
      row.closed += 1;
      if (it.reopens?.length) { row.reopened += 1; row.reopens += it.reopens.length; }
      g.set(k, row);
    }
  }
  return [...g.values()]
    .filter((r) => r.closed >= minClosed)
    .map((r) => ({ ...r, rate: round(r.reopened / r.closed) }))
    .sort((a, b) => b.rate - a.rate || b.reopens - a.reopens || String(a.key).localeCompare(String(b.key)));
}

/** Per person who closed: share of their closes that were reopened afterwards. */
export function closerRates(items) {
  const g = new Map();
  const row = (k) => g.get(k) || g.set(k, { key: k, closed: 0, reopened: 0, reopens: 0 }).get(k);
  for (const it of items) {
    for (const c of it.closes || []) row(c.by || '(unknown)').closed += 1;
    for (const r of it.reopens || []) { const x = row(r.closedBy || '(unknown)'); x.reopens += 1; x.reopened += 1; }
  }
  return [...g.values()].filter((r) => r.closed > 0).map((r) => ({ ...r, rate: round(Math.min(1, r.reopened / r.closed)) })).sort((a, b) => b.rate - a.rate);
}

/** Bucket size that gives a readable trend for the time span of the data. */
export function bucketFor(spanMs) {
  const d = spanMs / 86400000;
  if (d > 120) return 'month';
  if (d > 21) return 'week';
  if (d > 2) return 'day';
  if (d * 24 > 3) return 'hour';
  return 'minute';
}

function bucketKey(iso, unit) {
  const d = new Date(iso);
  if (unit === 'month') return iso.slice(0, 7);
  if (unit === 'week') {
    const day = (d.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
  }
  if (unit === 'day') return iso.slice(0, 10);
  if (unit === 'hour') return iso.slice(0, 13) + ':00';
  return iso.slice(0, 15) + '0'; // 10-minute buckets
}

/** Trend: for each period, closes and how many of those closes were later reopened (bounce rate). */
export function trend(items) {
  const closes = [];
  for (const it of items) {
    const bounced = new Set((it.reopens || []).map((r) => r.closedAt));
    for (const c of it.closes || []) closes.push({ at: c.at, bounced: bounced.has(c.at) });
  }
  if (!closes.length) return { unit: 'month', points: [] };
  const ts = closes.map((c) => Date.parse(c.at));
  const unit = bucketFor(Math.max(...ts) - Math.min(...ts));
  const g = new Map();
  for (const c of closes) {
    const k = bucketKey(c.at, unit);
    const p = g.get(k) || { period: k, closes: 0, bounced: 0 };
    p.closes += 1;
    if (c.bounced) p.bounced += 1;
    g.set(k, p);
  }
  const points = [...g.values()].sort((a, b) => a.period.localeCompare(b.period)).map((p) => ({ ...p, rate: round(p.bounced / p.closes) }));
  return { unit, points };
}

/** Reopen causes, most frequent first, each with up to 3 example reopens (key, summary, note). */
export function topCauses(items, limit = 6) {
  const g = new Map();
  for (const it of items) {
    for (const r of it.reopens || []) {
      const id = causeOf(r);
      const row = g.get(id) || { cause: id, label: causeById(id).label, count: 0, examples: [] };
      row.count += 1;
      if (row.examples.length < 3) row.examples.push({ key: it.key, summary: it.summary, note: r.reason?.note || null, at: r.at });
      g.set(id, row);
    }
  }
  const rows = [...g.values()].sort((a, b) => (a.cause === UNKNOWN.id) - (b.cause === UNKNOWN.id) || b.count - a.count);
  return rows.slice(0, limit);
}

/** Everything the project page and the "why does this project reopen" action show. */
export function projectStats(items, { daysPerReopen = null } = {}) {
  const closed = items.filter((i) => i.closes?.length);
  const reopenedItems = closed.filter((i) => i.reopens?.length);
  const reopens = reopenedItems.reduce((s, i) => s + i.reopens.length, 0);
  const basis = costBasis(items, daysPerReopen);
  const causes = topCauses(items, 8);
  const known = causes.filter((c) => c.cause !== UNKNOWN.id);
  return {
    totals: {
      items: items.length,
      closed: closed.length,
      reopenedItems: reopenedItems.length,
      reopens,
      rate: closed.length ? round(reopenedItems.length / closed.length) : 0,
      withoutReason: items.reduce((n, i) => n + (i.reopens || []).filter((r) => causeOf(r) === UNKNOWN.id).length, 0),
    },
    cost: { days: round(reopens * basis.daysPerReopen, 1), ...basis },
    byComponent: groupRates(items, (i) => i.components || []),
    byType: groupRates(items, (i) => (i.type ? [i.type] : [])),
    byEpic: groupRates(items, (i) => (i.epic?.key ? [`${i.epic.key} ${i.epic.summary || ''}`.trim()] : [])),
    byCloser: closerRates(items),
    causes,
    top3: known.slice(0, 3),
    trend: trend(items),
  };
}

/** Below this many closes in a group, guardOutcomes gives counts but no rate. */
export const MIN_COMPARE = 10;
const ms = (x) => Date.parse(x);

/**
 * Guarded vs not guarded closes, from the first guard of the project on: a description of what happened, not a test
 * that guards cause anything. guarded: the first close after the guard was created, with every check ticked before it;
 * anyway: that close came after "Close anyway"; unguarded: every other close from `since` on (including a guarded
 * item closed with checks still open, or closed again after a reopen). back: that close was later reopened (as in
 * trend()). Each group: { closes, back, rate }, rate null under `min` closes. guardCreate replaces the guard of a work
 * item, so an item guarded twice keeps only the second guard here and loses the history of the first.
 */
export function guardOutcomes(items, guards, { min = MIN_COMPARE } = {}) {
  const group = () => ({ closes: 0, back: 0, rate: null });
  const out = { since: null, guarded: group(), anyway: group(), unguarded: group(), comparable: false };
  const byKey = new Map((guards || []).filter((g) => g?.issueKey && g.createdAt).map((g) => [g.issueKey, g]));
  if (!byKey.size) return out;
  const since = Math.min(...[...byKey.values()].map((g) => ms(g.createdAt)));
  out.since = new Date(since).toISOString();
  const add = (row, back) => { row.closes += 1; if (back) row.back += 1; };
  for (const it of items) {
    const bounced = new Set((it.reopens || []).map((r) => ms(r.closedAt)));
    const g = byKey.get(it.key);
    const closes = [...(it.closes || [])].sort((a, b) => ms(a.at) - ms(b.at));
    const first = g ? closes.find((c) => ms(c.at) >= ms(g.createdAt)) : null;
    for (const c of closes) {
      const at = ms(c.at);
      if (at < since) continue;
      const back = bounced.has(at);
      if (c === first && g.overridden && ms(g.overridden.at) <= at) add(out.anyway, back);
      else if (c === first && g.checks?.length && g.checks.every((x) => x.done && x.at && ms(x.at) <= at)) add(out.guarded, back);
      else add(out.unguarded, back);
    }
  }
  for (const k of ['guarded', 'anyway', 'unguarded']) {
    const row = out[k];
    if (row.closes >= min) row.rate = round(row.back / row.closes);
  }
  out.comparable = out.guarded.rate !== null && out.unguarded.rate !== null;
  return out;
}

export const HIGH = { minBack: 2, minLocal: 0.4 };
/** Shrinks the local rate toward the project base: a neighbourhood of 2 counts less than one of 40. */
export const SMOOTH = 5;
/** A project needs this many closed work items before it gets its own cut; below it, the fixed rule applies. */
export const MIN_CLOSED_FOR_CUT = 50;
/** The cut is this quantile of the scores of the project's last CUT_RECENT closes: about the top 10% is high. */
export const CUT_QUANTILE = 0.9;
export const CUT_RECENT = 300;

/** Smoothed share of similar items that came back: (back + A*base) / (similar + A). */
export function riskScore({ similar, back, base }) {
  return (back + SMOOTH * base) / (similar + SMOOTH);
}

/** q-quantile (nearest rank, lower) of a list of numbers; null on an empty list. */
export function quantile(xs, q) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(q * (s.length - 1))];
}

/**
 * Level from the neighbourhood counts; shared with the backtest so the rule measured is the rule shipped.
 * With a project cut (projects with enough history): high = at least 2 similar came back, the smoothed score is above
 * the project base and in the project's top 10%. Without one (small projects, sample): at least 2 came back, local
 * rate at least 40% and above the base.
 */
export function riskLevel({ similar, back, base }, { cut = null } = {}, high = HIGH) {
  if (!similar) return 'none';
  if (back >= high.minBack) {
    if (typeof cut === 'number') {
      const s = riskScore({ similar, back, base });
      if (s > base && s >= cut) return 'high';
    } else {
      const local = back / similar;
      if (local >= high.minLocal && local > base) return 'high';
    }
  }
  if (back >= 1) return 'medium';
  return 'low';
}

/** Similar items are looked for among the project's most recently closed work items, at most this many. */
export const POOL_LIMIT = 1500;
const lastClose = (i) => (i.closes || []).reduce((m, c) => (c.at > m ? c.at : m), '');

/** Closed work items of a project, most recently closed first, capped at POOL_LIMIT. */
export function recentClosed(items, limit = POOL_LIMIT) {
  return items.filter((i) => i.closes?.length).sort((a, b) => lastClose(b).localeCompare(lastClose(a))).slice(0, limit);
}

/** Share of closed work items that came back at least once. */
const baseRate = (closed) => (closed.length ? closed.filter((i) => i.reopens?.length).length / closed.length : 0);

/**
 * The project's high-risk cut: the CUT_QUANTILE of the scores of its last CUT_RECENT closes, each scored against the
 * rest of the pool. Null below MIN_CLOSED_FOR_CUT closed items (the fixed rule applies). Run after a scan.
 */
export function riskCut(items, { recent = CUT_RECENT, q = CUT_QUANTILE } = {}) {
  const pool = recentClosed(items);
  if (pool.length < MIN_CLOSED_FOR_CUT) return { cut: null, n: 0, closed: pool.length };
  const index = prepareIndex(pool);
  const reopened = pool.filter((i) => i.reopens?.length).length;
  const scores = pool.slice(0, recent).map((t) => {
    const base = (reopened - (t.reopens?.length ? 1 : 0)) / (pool.length - 1);
    const similar = findSimilar(t, pool, { index });
    return riskScore({ similar: similar.length, back: similar.filter((m) => m.item.reopens?.length).length, base });
  });
  return { cut: quantile(scores, q), n: scores.length, closed: pool.length };
}

/**
 * Risk that `target` comes back, from how items like it fared. high: at least 2 similar items came back and, with a
 * project cut, the smoothed score is above the project base and in its top 10%; without one, they came back more
 * often than the project as a whole and at least 40% of the time. medium: at least one similar item came back;
 * low: similar items exist and all stayed closed; none: nothing similar has been closed yet.
 */
export function issueRisk(target, pool, { limit = 5, cut = null } = {}) {
  const closed = recentClosed(pool.filter((i) => i.key !== target.key));
  const base = baseRate(closed);
  const similar = findSimilar(target, closed);
  const back = similar.filter((m) => m.item.reopens?.length);
  const comebacks = back.reduce((s, m) => s + m.item.reopens.length, 0);
  const local = similar.length ? back.length / similar.length : 0;
  const score = riskScore({ similar: similar.length, back: back.length, base });
  const level = riskLevel({ similar: similar.length, back: back.length, base }, { cut });
  const counts = new Map();
  for (const m of back) for (const r of m.item.reopens) counts.set(causeOf(r), (counts.get(causeOf(r)) || 0) + 1);
  const causes = [...counts.entries()]
    .map(([cause, count]) => ({ cause, label: causeById(cause).label, count }))
    .sort((a, b) => (a.cause === UNKNOWN.id) - (b.cause === UNKNOWN.id) || b.count - a.count);
  const checklist = causes
    .filter((c) => c.cause !== UNKNOWN.id)
    .slice(0, 2)
    .flatMap((c) => causeById(c.cause).check.map((text) => ({ cause: c.cause, text })));
  return {
    level,
    similarCount: similar.length,
    similarReopened: back.length,
    comebacks,
    localRate: round(local),
    score: round(score, 3),
    cut: typeof cut === 'number' ? round(cut, 3) : null,
    top: typeof cut === 'number' && score >= cut,
    baseRate: round(base),
    causes,
    checklist,
    cases: back.slice(0, limit).map((m) => ({
      key: m.item.key,
      summary: m.item.summary,
      reopens: m.item.reopens.length,
      score: m.score,
      why: m.reasons.map((r) => r.text),
      reasons: m.item.reopens.map((r) => ({ cause: causeOf(r), label: causeById(causeOf(r)).label, note: r.reason?.note || null })),
    })),
    own: (target.reopens || []).map((r) => ({ id: r.id, at: r.at, by: r.by, cause: causeOf(r), label: causeById(causeOf(r)).label, note: r.reason?.note || null })),
  };
}

export const ALL_CAUSES = [...CAUSES, OTHER].map(({ id, label, short }) => ({ id, label, short }));
