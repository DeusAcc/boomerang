// causes-sample.mjs — precision check of the cause classifier on real Apache reopens (cache from apache.mjs).
// node scripts/backtest/causes-sample.mjs [N=50] > sample.json   Seeded sample of reopens, half CALCITE half HBASE,
// with the cause the app assigns and the comment it used, to be labelled by hand (docs/backtest.md "Cause precision").
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectReopens, normalizeHistory, categoryLookup } from '../../src/core/reopen.js';
import { reasonFromComments } from '../../src/core/causes.js';

const CACHE = path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache');
const N = Number(process.argv[2] || 50);
const categoryOf = categoryLookup(JSON.parse(fs.readFileSync(path.join(CACHE, 'status.json'), 'utf8')));
let seed = 20261118;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

function reopensOf(project) {
  const out = [];
  for (const f of fs.readdirSync(CACHE).filter((x) => x.startsWith(`${project}-2021-01-01-`)).sort()) {
    for (const iss of JSON.parse(fs.readFileSync(path.join(CACHE, f), 'utf8')).issues) {
      const hs = (iss.changelog?.histories || []).map((h) => normalizeHistory({ ...h, authorAccountId: h.author?.key }));
      const { reopens } = detectReopens(hs, categoryOf);
      const comments = (iss.fields.comment?.comments || []).map((c) => ({ id: c.id, at: c.created, by: c.author?.key, text: c.body || '' }));
      const used = new Set();
      for (const r of reopens) {
        const reason = reasonFromComments(r, comments, { used });
        if (reason?.commentId) used.add(reason.commentId);
        out.push({ key: iss.key, summary: iss.fields.summary, at: r.at, cause: reason?.cause ?? 'no-comment', matched: reason?.matched ?? [], note: reason?.note ?? '' });
      }
    }
  }
  return out;
}
const pick = (xs, n) => { const a = [...xs]; const r = []; while (r.length < n && a.length) r.push(a.splice(Math.floor(rnd() * a.length), 1)[0]); return r; };
const all = { CALCITE: reopensOf('CALCITE'), HBASE: reopensOf('HBASE') };
const dist = Object.fromEntries(Object.entries(all).map(([p, xs]) => [p, xs.reduce((m, x) => ((m[x.cause] = (m[x.cause] || 0) + 1), m), {})]));
console.error(JSON.stringify({ total: Object.fromEntries(Object.entries(all).map(([p, xs]) => [p, xs.length])), dist }));
if (process.env.ALL) { fs.writeFileSync(process.env.ALL, JSON.stringify(all)); }
console.log(JSON.stringify([...pick(all.CALCITE, N / 2), ...pick(all.HBASE, N / 2)].map((x, i) => ({ n: i + 1, ...x, note: x.note.replace(/\s+/g, ' ') })), null, 1));
