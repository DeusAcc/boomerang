// Table of the shipped rule over the projects already run with apache.mjs (reads .cache/shipped-<P>.json).
// Usage: node scripts/backtest/summary.mjs KAFKA HIVE SOLR
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CACHE = path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache');
const projects = process.argv.slice(2).length ? process.argv.slice(2) : ['KAFKA', 'HIVE', 'SOLR'];
const rows = projects.map((p) => JSON.parse(fs.readFileSync(path.join(CACHE, `shipped-${p}.json`), 'utf8')));
function auc(xs) {
  const pos = xs.filter((x) => x[1]).length, neg = xs.length - pos;
  const s = [...xs].sort((a, b) => a[0] - b[0]);
  let rankSum = 0;
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j < s.length && s[j][0] === s[i][0]) j++;
    for (let q = i; q < j; q++) if (s[q][1]) rankSum += (i + j + 1) / 2;
    i = j;
  }
  return pos && neg ? (rankSum - (pos * (pos + 1)) / 2) / (pos * neg) : 0.5;
}
const all = { project: 'together', n: 0, back: 0, high: 0, highBack: 0, scores: [] };
for (const r of rows) for (const k of ['n', 'back', 'high', 'highBack']) all[k] += r[k];
all.scores = rows.flatMap((r) => r.scores);
all.base = all.back / all.n;
all.highRate = all.highBack / all.high;
all.share = all.high / all.n;
all.lift = all.highRate / all.base;
all.auc = auc(all.scores); // pooled ranks: scores of different projects compared as they are
const pct = (x) => `${(100 * x).toFixed(1).replace('.', ',')}%`;
const num = (x, d = 2) => x.toFixed(d).replace('.', ',');
console.log('| Progetto | Chiusure | Tornate | Base | AUC | high | high tornate | Quota high | Tasso high | Lift | Rimasti chiusi |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of [...rows, all]) console.log(`| ${r.project} | ${r.n.toLocaleString('it-IT')} | ${r.back} | ${pct(r.base)} | ${num(r.auc)} | ${r.high} | ${r.highBack} | ${pct(r.share)} | ${pct(r.highRate)} | ${num(r.lift)} | ${pct(1 - r.highRate)} |`);
const bad = rows.filter((r) => r.lift < 1);
console.log(`\nSTOP check: together lift ${num(all.lift)} (stop if < 1,3); projects below 1,0: ${bad.map((r) => r.project).join(', ') || 'none'}`);
