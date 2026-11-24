// "Work items like this one" (pure): a weighted, explainable score over the fields a team already fills in.
// Shared component, same epic, shared labels, same type, and summary words weighted by rarity (TF-IDF cosine).
// Every match carries the reasons that produced it, so the panel can say *why* two items are alike.

const STOP = new Set(
  'the a an and or of to in on for with from by at is are was were be been it its this that these those as not no but if then than when while into onto over under up down out off can cannot should would could will just only also very more most some any all each per via vs fix fixed fixes bug issue issues error errors problem add added update updated new make made use used using page work item task story'.split(' '),
);

/** Lower-case words of 3+ letters, stop-words removed, light English stemming (plural and -ing/-ed). */
export function tokens(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
    .map((w) => w.replace(/(ies)$/, 'y').replace(/(ing|ed)$/, '').replace(/(?<!s)s$/, ''))
    .filter((w) => w.length >= 3 && !STOP.has(w));
}

/** Inverse document frequency of summary tokens across the pool. */
export function idfOf(pool) {
  const df = new Map();
  for (const it of pool) for (const w of new Set(tokens(it.summary))) df.set(w, (df.get(w) || 0) + 1);
  const n = pool.length || 1;
  return (w) => Math.log(1 + n / (df.get(w) || 0.5));
}

function vector(text, idf) {
  const v = new Map();
  for (const w of tokens(text)) v.set(w, (v.get(w) || 0) + idf(w));
  return v;
}
const normOf = (v) => Math.sqrt([...v.values()].reduce((s, x) => s + x * x, 0));

function cosine(a, b, na = normOf(a), nb = normOf(b)) {
  let dot = 0;
  const shared = [];
  for (const [w, x] of a) if (b.has(w)) { dot += x * b.get(w); shared.push(w); }
  return { value: na && nb ? dot / (na * nb) : 0, shared };
}

/**
 * Summary vectors of a pool, computed once: findSimilar over many targets against the same pool (the project cut)
 * reuses it. Scores are the same as without it.
 */
export function prepareIndex(pool) {
  const idf = idfOf(pool);
  const vecs = new Map();
  for (const it of pool) {
    const v = vector(it.summary, idf);
    vecs.set(it, { v, n: normOf(v), comps: lower(it.components), labels: lower(it.labels) });
  }
  return { pool, idf, vecs };
}

export const WEIGHTS = { component: 2.5, epic: 3, label: 1.25, type: 0.75, words: 4 };
export const MIN_SCORE = 2.5;

const lower = (xs) => (xs || []).map((x) => String(x).toLowerCase());

/** Score of `cand` against `target`, with the human-readable reasons. `vt`/`vc`: prepared summary vectors. */
export function similarity(target, cand, idf, w = WEIGHTS, vt = null, vc = null) {
  let score = 0;
  const reasons = [];
  const comps = vc?.comps || lower(cand.components);
  const sharedComps = (target.components || []).filter((c) => comps.includes(String(c).toLowerCase()));
  if (sharedComps.length) {
    score += w.component * Math.min(2, sharedComps.length);
    reasons.push({ kind: 'component', text: `same component ${sharedComps.join(', ')}` });
  }
  if (target.epic?.key && cand.epic?.key === target.epic.key) {
    score += w.epic;
    reasons.push({ kind: 'epic', text: `same epic ${target.epic.key}` });
  }
  const labels = vc?.labels || lower(cand.labels);
  const sharedLabels = (target.labels || []).filter((l) => labels.includes(String(l).toLowerCase()));
  if (sharedLabels.length) {
    score += w.label * Math.min(3, sharedLabels.length);
    reasons.push({ kind: 'label', text: `label ${sharedLabels.join(', ')}` });
  }
  if (target.type && cand.type === target.type) {
    score += w.type;
    reasons.push({ kind: 'type', text: `also a ${target.type}` });
  }
  const a = vt || (() => { const v = vector(target.summary, idf); return { v, n: normOf(v) }; })();
  const b = vc || (() => { const v = vector(cand.summary, idf); return { v, n: normOf(v) }; })();
  const cos = cosine(a.v, b.v, a.n, b.n);
  if (cos.value > 0.05) {
    score += w.words * cos.value;
    reasons.push({ kind: 'words', text: `similar words: ${cos.shared.slice(0, 4).join(', ')}` });
  }
  return { score: Math.round(score * 100) / 100, reasons };
}

/**
 * Items of the pool similar to the target (itself excluded), best first. Type alone never makes a match.
 * `index`: prepareIndex(pool), to score many targets against the same pool without recomputing the vectors.
 */
export function findSimilar(target, pool, { min = MIN_SCORE, limit = 50, index = null } = {}) {
  const ix = index && index.pool === pool ? index : prepareIndex(pool);
  const tv = ix.vecs.get(target) || (() => { const v = vector(target.summary, ix.idf); return { v, n: normOf(v) }; })();
  const out = [];
  for (const c of pool) {
    if (c.key === target.key) continue;
    const m = similarity(target, c, ix.idf, WEIGHTS, tv, ix.vecs.get(c));
    if (m.score >= min && m.reasons.some((r) => r.kind !== 'type')) out.push({ item: c, ...m });
  }
  return out
    .sort((a, b) => b.score - a.score || (b.item.reopens?.length || 0) - (a.item.reopens?.length || 0))
    .slice(0, limit);
}
