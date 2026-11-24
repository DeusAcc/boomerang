// Checks before closing, written from the reopen comments of similar work items that came back.
// The model only rewrites what the input says: every check must cite at least one past case key, and every key it
// cites must be one of the cases it was given. Anything else is dropped; with nothing left, the deterministic list
// from causes.js is used.
import { causeById, UNKNOWN } from './causes.js';

export const MAX_CHECKS = 3;
const KEY_IN_TEXT = /\b[A-Z][A-Z0-9_]{1,9}-\d+\b/g;

/** Chat messages for Forge LLM: the target and the past cases with their reopen reasons and comments. */
export function checksPrompt(target, cases) {
  const lines = cases.map((c) => `${c.key} "${c.summary}" came back ${c.reopens}x: ` + c.reasons.map((r) => `[${r.label}]${r.note ? ` "${r.note}"` : ''}`).join(' '));
  return [
    {
      role: 'system',
      content:
        'You write a short pre-close checklist for a Jira work item, using ONLY the reopen history given. ' +
        `Return JSON only: {"checks":[{"text":"...","cases":["KEY-1"]}]} with 1 to ${MAX_CHECKS} checks. ` +
        'Each text is one imperative sentence under 140 characters, specific to the new work item, and says what to verify. ' +
        'Each check must cite in "cases" the past work item keys whose reopen it comes from; cite only keys from the list. No other text.',
    },
    { role: 'user', content: `New work item: ${target.key} "${target.summary}"${target.components?.length ? ` (components: ${target.components.join(', ')})` : ''}.\nPast similar work items that came back:\n${lines.join('\n')}` },
  ];
}

/** Model answer -> validated checks. Drops checks with no case, invented keys, or empty text. */
export function parseChecks(answer, allowedKeys) {
  const allowed = new Set(allowedKeys);
  let data;
  try {
    const s = String(answer || '');
    data = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
  } catch {
    return { checks: [], dropped: ['not JSON'] };
  }
  const checks = [];
  const dropped = [];
  for (const c of Array.isArray(data?.checks) ? data.checks : []) {
    const text = String(c?.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const cited = [...new Set([...(Array.isArray(c?.cases) ? c.cases.map(String) : []), ...(text.match(KEY_IN_TEXT) || [])])];
    const bad = cited.filter((k) => !allowed.has(k));
    if (!text || !cited.length || bad.length) { dropped.push(bad.length ? `invented ${bad.join(',')}` : 'no case'); continue; }
    checks.push({ text, cases: cited });
    if (checks.length === MAX_CHECKS) break;
  }
  return { checks, dropped };
}

/** Deterministic checks: the cause checklist, each with the past cases that had that cause. */
export function fallbackChecks(risk) {
  return (risk.checklist || []).slice(0, MAX_CHECKS).map((c) => ({
    text: c.text,
    cases: (risk.cases || []).filter((x) => x.reasons.some((r) => r.cause === c.cause)).slice(0, 2).map((x) => x.key),
  }));
}

/** Cases worth showing to the model: those with a known reason. */
export function casesForPrompt(risk, limit = 6) {
  return (risk.cases || []).filter((c) => c.reasons.some((r) => r.cause !== UNKNOWN.id || r.note)).slice(0, limit).map((c) => ({
    ...c,
    reasons: c.reasons.map((r) => ({ ...r, label: r.label || causeById(r.cause).label, note: r.note ? String(r.note).slice(0, 300) : null })),
  }));
}
