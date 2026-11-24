// Predictive backtest of Boomerang's reopen risk on a public Apache Jira (read-only, anonymous REST).
// Every close is scored using only what was known at that moment; knobs are tuned on the first half in time, reported on the second.
// Usage: node scripts/backtest/apache.mjs [PROJECT=KAFKA] [--since 2021-01-01] [--days 30] [--refresh]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectReopens, normalizeHistory, categoryLookup } from '../../src/core/reopen.js';
import { reasonFromComments } from '../../src/core/causes.js';
import { tokens, WEIGHTS, MIN_SCORE } from '../../src/core/similarity.js';
import { riskLevel, riskScore, quantile, HIGH, SMOOTH, CUT_QUANTILE, CUT_RECENT, MIN_CLOSED_FOR_CUT } from '../../src/core/stats.js';

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
const PROJECT = argv.find((a) => /^[A-Z][A-Z0-9]+$/.test(a)) || 'KAFKA';
const SINCE = opt('since', '2021-01-01');
const HORIZON_DAYS = Number(opt('days', 30));
const BASE = 'https://issues.apache.org/jira/rest/api/2';
const CACHE = path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache');
fs.mkdirSync(CACHE, { recursive: true });

async function get(url, file) {
  const f = path.join(CACHE, file);
  if (fs.existsSync(f) && !argv.includes('--refresh')) return JSON.parse(fs.readFileSync(f, 'utf8'));
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (res.ok) {
      const j = await res.json();
      fs.writeFileSync(f, JSON.stringify(j));
      await new Promise((r) => setTimeout(r, 400));
      return j;
    }
    if (attempt >= 5 || ![429, 500, 502, 503, 504].includes(res.status)) throw new Error(`${res.status} ${url}`);
    await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
  }
}

const categoryOf = categoryLookup(await get(`${BASE}/status`, 'status.json'));
const jql = encodeURIComponent(`project = ${PROJECT} AND created >= "${SINCE}" ORDER BY created ASC`);
const raw = [];
for (let start = 0; ; start += 100) {
  const page = await get(`${BASE}/search?jql=${jql}&startAt=${start}&maxResults=100&expand=changelog&fields=summary,components,labels,issuetype,comment`, `${PROJECT}-${SINCE}-${start}.json`);
  raw.push(...page.issues);
  process.stderr.write(`\rfetched ${raw.length}/${page.total}`);
  if (start + 100 >= page.total) break;
}
process.stderr.write('\n');

// Jira Server has no accountId: the user key plays that role (misclick check, reopener's own comment first).
const items = raw.map((iss) => {
  const hs = (iss.changelog?.histories || []).map((h) => normalizeHistory({ ...h, authorAccountId: h.author?.key }));
  const { closes, reopens } = detectReopens(hs, categoryOf);
  const comments = (iss.fields.comment?.comments || []).map((c) => ({ id: c.id, at: c.created, by: c.author?.key, text: c.body || '' }));
  const used = new Set();
  for (const r of reopens) {
    const reason = reasonFromComments(r, comments, { used });
    if (reason?.commentId) used.add(reason.commentId);
  }
  const lower = (xs) => xs.map((x) => String(x).toLowerCase());
  return {
    key: iss.key,
    toks: tokens(iss.fields.summary),
    comps: lower((iss.fields.components || []).map((c) => c.name)),
    labels: lower(iss.fields.labels || []),
    type: iss.fields.issuetype?.name,
    closeT: closes.map((c) => Date.parse(c.at)),
    reopens: reopens.map((r) => ({ t: Date.parse(r.at), closedT: Date.parse(r.closedAt) })),
  };
});

// Summary vectors computed once, idf over the whole project (word rarity is the only thing borrowed from the future).
const df = new Map();
for (const it of items) for (const w of new Set(it.toks)) df.set(w, (df.get(w) || 0) + 1);
const idf = (w) => Math.log(1 + items.length / (df.get(w) || 0.5));
for (const it of items) {
  const v = new Map();
  for (const w of it.toks) v.set(w, (v.get(w) || 0) + idf(w));
  const norm = Math.sqrt([...v.values()].reduce((s, x) => s + x * x, 0)) || 1;
  for (const [w, x] of v) v.set(w, x / norm);
  it.vec = v;
  it.firstClose = it.closeT.length ? Math.min(...it.closeT) : Infinity;
}

// Every close in time order; outcome = that close reopened within the horizon.
const now = Date.now();
const H = HORIZON_DAYS * 86400000;
const events = [];
for (const [idx, it] of items.entries())
  for (const t of it.closeT) {
    if (t > now - H) continue; // outcome not observable yet
    const r = it.reopens.find((x) => x.closedT === t);
    events.push({ idx, t, back: !!r && r.t - t <= H, own: it.reopens.filter((x) => x.t < t).length });
  }
events.sort((a, b) => a.t - b.t);

// Candidate features per close, computed once: shared components/labels, same type, summary cosine, came back before t.
const byKey = (field) => {
  const m = new Map();
  for (const [i, it] of items.entries()) for (const x of field(it)) (m.get(x) || m.set(x, []).get(x)).push(i);
  return m;
};
const byTok = byKey((it) => it.vec.keys());
const byComp = byKey((it) => it.comps);
const byLabel = byKey((it) => it.labels);
let pairs = 0;
for (const [n, e] of events.entries()) {
  const me = items[e.idx];
  const cand = new Set();
  for (const w of me.vec.keys()) for (const j of byTok.get(w)) cand.add(j);
  for (const c of me.comps) for (const j of byComp.get(c)) cand.add(j);
  for (const l of me.labels) for (const j of byLabel.get(l)) cand.add(j);
  const cos = [], bits = [];
  for (const j of cand) {
    const o = items[j];
    if (j === e.idx || o.firstClose >= e.t) continue;
    let c = 0;
    for (const [w, x] of me.vec) if (o.vec.has(w)) c += x * o.vec.get(w);
    const comp = Math.min(2, me.comps.filter((x) => o.comps.includes(x)).length);
    const label = Math.min(3, me.labels.filter((l) => o.labels.includes(l)).length);
    const type = me.type && o.type === me.type ? 1 : 0;
    const back = o.reopens.some((r) => r.t < e.t) ? 1 : 0;
    cos.push(c);
    bits.push(comp | (label << 2) | (type << 4) | (back << 5));
  }
  // Packed: thousands of candidates per close, millions overall.
  e.cos = Float32Array.from(cos);
  e.bits = Uint8Array.from(bits);
  pairs += cos.length;
  if (n % 500 === 0) process.stderr.write(`\rfeatures ${n}/${events.length}`);
}
process.stderr.write(`\rfeatures ${events.length} closes, ${pairs} candidate pairs\n`);

// Project base rate at each close: share of items closed before t that had come back before t.
{
  const closed = items.filter((it) => it.firstClose < Infinity).map((it) => it.firstClose).sort((a, b) => a - b);
  const backs = items.flatMap((it) => (it.reopens.length ? [Math.min(...it.reopens.map((r) => r.t))] : [])).sort((a, b) => a - b);
  let i = 0, k = 0;
  for (const e of events) {
    while (i < closed.length && closed[i] < e.t) i++;
    while (k < backs.length && backs[k] < e.t) k++;
    e.base = i ? k / i : 0;
    e.closedBefore = i;
  }
}

/** Neighbourhood of a close under weights w: similar count and how many came back (production findSimilar semantics). */
function neighbours(e, w, min, limit) {
  const s = [];
  for (let i = 0; i < e.cos.length; i++) {
    const b = e.bits[i], comp = b & 3, label = (b >> 2) & 3;
    const words = e.cos[i] > 0.05 ? w.words * e.cos[i] : 0;
    const score = w.component * comp + w.label * label + w.type * ((b >> 4) & 1) + words;
    if (score >= min && (comp || label || words)) s.push([score, (b >> 5) & 1]);
  }
  s.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const top = s.slice(0, limit);
  return { n: top.length, back: top.reduce((x, y) => x + y[1], 0) };
}

const rate = (xs) => (xs.length ? xs.filter((x) => x.back).length / xs.length : 0);
const pct = (x) => `${(100 * x).toFixed(1)}%`;
/** AUC (ties count half) and the top-20% slice of a scored set. */
function metrics(xs) {
  const pos = xs.filter((x) => x.back).length, neg = xs.length - pos;
  const sorted = [...xs].sort((a, b) => a.s - b.s);
  let rankSum = 0;
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j < sorted.length && sorted[j].s === sorted[i].s) j++;
    const r = (i + j + 1) / 2;
    for (let q = i; q < j; q++) if (sorted[q].back) rankSum += r;
    i = j;
  }
  const auc = pos && neg ? (rankSum - (pos * (pos + 1)) / 2) / (pos * neg) : 0.5;
  const base = rate(xs);
  const top = [...xs].sort((a, b) => b.s - a.s).slice(0, Math.round(xs.length * 0.2));
  return { n: xs.length, back: pos, base, auc, lift20: base ? rate(top) / base : 0, capture20: pos ? top.filter((x) => x.back).length / pos : 0 };
}

/** Ranking score: smoothed local rate (shrunk to the project base with strength a), plus the item's own past comebacks. */
const score = (nb, e, a, ownW) => (nb.n + a ? (nb.back + a * e.base) / (nb.n + a) : 0) + ownW * Math.min(1, e.own);

const half = Math.floor(events.length / 2);
const train = events.slice(0, half), test = events.slice(half);
const run = (set, cfg) => set.map((e) => {
  const nb = neighbours(e, cfg.w, cfg.min, cfg.limit);
  return { e, nb, back: e.back, s: score(nb, e, cfg.a, cfg.ownW) };
});

const prod = { w: WEIGHTS, min: MIN_SCORE, limit: 50, a: 0, ownW: 0 };
const grid = [];
for (const words of [2, 4, 8])
  for (const component of [0, 1, 2.5])
    for (const label of [0, 1.25, 3])
      for (const min of [1.5, 2.5, 4])
        for (const limit of [10, 25, 50])
          for (const a of [2, 10])
            for (const ownW of [0, 0.05])
              grid.push({ w: { ...WEIGHTS, words, component, label }, min, limit, a, ownW });
let best = null;
for (const [n, cfg] of grid.entries()) {
  const m = metrics(run(train, cfg));
  if (!best || m.auc > best.m.auc) best = { cfg, m };
  if (n % 50 === 0) process.stderr.write(`\rgrid ${n}/${grid.length}`);
}
process.stderr.write('\n');

// Production levels (riskLevel from the app) on both halves, under production and tuned similarity.
const levels = (scoredSet) => {
  const base = rate(scoredSet);
  return ['none', 'low', 'medium', 'high'].map((level) => {
    const xs = scoredSet.filter((x) => riskLevel({ similar: x.nb.n, back: x.nb.back, base: x.e.base }) === level);
    return { level, n: xs.length, share: xs.length / scoredSet.length, back: xs.filter((x) => x.back).length, rate: rate(xs), lift: base ? rate(xs) / base : 0 };
  });
};
const report = {};
for (const [name, cfg] of [['production-before', prod], ['tuned', best.cfg]]) {
  const tr = run(train, cfg), te = run(test, cfg);
  report[name] = { cfg, train: metrics(tr), test: metrics(te), levelsTest: levels(te), levelsAll: levels([...tr, ...te]) };
}
const out = {
  project: PROJECT, since: SINCE, issues: items.length, closes: events.length, horizonDays: HORIZON_DAYS,
  split: { trainTo: new Date(train.at(-1).t).toISOString().slice(0, 10), testFrom: new Date(test[0].t).toISOString().slice(0, 10) },
  high: HIGH, gridSize: grid.length, ...report,
};
console.log(JSON.stringify(out, null, 2));
for (const name of Object.keys(report)) {
  const r = report[name];
  console.log(`\n${PROJECT} ${name}: train auc ${r.train.auc.toFixed(3)} lift20 ${r.train.lift20.toFixed(2)} | TEST n=${r.test.n} back=${r.test.back} base ${pct(r.test.base)} auc ${r.test.auc.toFixed(3)} lift20 ${r.test.lift20.toFixed(2)} capture ${pct(r.test.capture20)}`);
  for (const l of r.levelsTest) console.log(`  ${l.level.padEnd(6)} n=${String(l.n).padStart(5)} (${pct(l.share).padStart(6)})  back=${String(l.back).padStart(3)}  rate=${pct(l.rate).padStart(6)}  lift=${l.lift.toFixed(2)}`);
}

// Where a high rule could sit on the test half: own past comebacks alone, and the top slices of the tuned score.
{
  const te = run(test, best.cfg), base = rate(te);
  const own = te.filter((x) => x.e.own > 0);
  console.log(`\n${PROJECT} test: own past comeback n=${own.length} (${pct(own.length / te.length)}) rate ${pct(rate(own))} lift ${(rate(own) / base).toFixed(2)}`);
  const sorted = [...te].sort((a, b) => b.s - a.s);
  for (const q of [0.02, 0.05, 0.1]) {
    const xs = sorted.slice(0, Math.round(te.length * q));
    console.log(`  top ${pct(q)} tuned: rate ${pct(rate(xs))} lift ${(rate(xs) / base).toFixed(2)} min back ${Math.min(...xs.map((x) => x.nb.back))} min local ${Math.min(...xs.map((x) => x.nb.back / (x.nb.n || 1))).toFixed(2)}`);
  }
}

// The rule the app ships: production weights, smoothed score, cut = quantile of the scores of the previous
// CUT_RECENT closes (each scored at its own close time), only once the project has MIN_CLOSED_FOR_CUT closed items.
// In the app the cut is recomputed at every scan; here it moves close by close. Reported on the second half.
{
  const scored = events.map((e) => {
    const nb = neighbours(e, WEIGHTS, MIN_SCORE, 50);
    return { e, nb, back: e.back, s: riskScore({ similar: nb.n, back: nb.back, base: e.base }) };
  });
  for (const [i, x] of scored.entries()) {
    const prev = scored.slice(Math.max(0, i - CUT_RECENT), i).map((y) => y.s);
    x.cut = x.e.closedBefore >= MIN_CLOSED_FOR_CUT && prev.length >= MIN_CLOSED_FOR_CUT ? quantile(prev, CUT_QUANTILE) : null;
    x.level = riskLevel({ similar: x.nb.n, back: x.nb.back, base: x.e.base }, { cut: x.cut });
  }
  const te = scored.slice(half), base = rate(te), m = metrics(te);
  const high = te.filter((x) => x.level === 'high');
  const shipped = { project: PROJECT, smooth: SMOOTH, quantile: CUT_QUANTILE, recent: CUT_RECENT, n: te.length, back: m.back, base, auc: m.auc,
    high: high.length, highBack: high.filter((x) => x.back).length, share: high.length / te.length, highRate: rate(high), lift: base ? rate(high) / base : 0,
    noCut: te.filter((x) => x.cut === null).length, scores: te.map((x) => [Math.round(x.s * 1e6) / 1e6, x.back ? 1 : 0]) };
  fs.writeFileSync(path.join(CACHE, `shipped-${PROJECT}.json`), JSON.stringify(shipped));
  console.log(`\n${PROJECT} SHIPPED (A=${SMOOTH}, q=${CUT_QUANTILE}, last ${CUT_RECENT}, back>=2): test n=${te.length} back=${m.back} base ${pct(base)} auc ${m.auc.toFixed(3)} | high ${high.length} (${pct(shipped.share)}) back ${shipped.highBack} rate ${pct(shipped.highRate)} lift ${shipped.lift.toFixed(2)} | stayed closed ${pct(1 - shipped.highRate)}`);
}
