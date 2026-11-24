// Reopen causes (pure): the taxonomy, a transparent keyword classifier for free-text comments, and the
// "check this before you close" list for each cause. Every classification says which words decided it.

export const CAUSES = [
  {
    id: 'requirement',
    label: 'Misunderstood requirement',
    short: 'Requirement',
    check: [
      'Re-read the acceptance criteria with the reporter before closing.',
      'Write down the expected behaviour you implemented in a comment.',
    ],
    terms: [
      ['requirement', 3], ['requirements', 3], ['acceptance criteria', 4], ['acceptance', 2], ['spec', 2], ['specification', 2],
      ['misunderstood', 4], ['misunderstanding', 4], ['not what', 3], ['not what we asked', 4], ['expected', 1.5], ['product owner', 2],
      ['should have', 1.5], ['intended', 1.5], ['clarify', 2], ['clarified', 2], ['wrong behaviour', 2],
      ['wrong behavior', 2], ['asked for', 2], ['scope', 1.5], ['design says', 2], ['mockup', 2], ['ux', 1],
    ],
  },
  {
    id: 'test',
    label: 'Missing or weak test',
    short: 'Testing',
    check: [
      'Add a test for the exact case in the description, including the edge values.',
      'Ask QA (or a second person) to verify on the real flow, not only the happy path.',
    ],
    terms: [
      ['not tested', 4], ['untested', 4], ['no test', 4], ['missing test', 4], ['unit test', 3], ['test case', 3], ['tests', 2], ['test', 2],
      ['qa', 2], ['coverage', 3], ['edge case', 3], ['corner case', 3], ['happy path', 3], ['did not check', 3], ["didn't check", 3],
      ['not verified', 3], ['never verified', 3], ['only tested', 3], ['fails on', 1.5], ['safari', 1], ['mobile', 1], ['verify', 1],
    ],
  },
  {
    id: 'environment',
    label: 'Environment or configuration',
    short: 'Environment',
    check: [
      'Check the change on staging with production-like configuration and feature flags.',
      'List the config, migration or deploy steps the change needs, in the work item.',
    ],
    terms: [
      ['environment', 3], ['staging', 3], ['production', 2], ['prod', 2], ['config', 3], ['configuration', 3], ['deploy', 2],
      ['deployed', 2], ['deployment', 2], ['works on my machine', 4], ['feature flag', 3], ['flag', 1], ['env var', 3], ['cache', 2],
      ['infra', 2], ['certificate', 2], ['dns', 2], ['index settings', 3], ['cluster', 2], ['secret', 2], ['permissions on', 2],
    ],
  },
  {
    id: 'regression',
    label: 'Regression',
    short: 'Regression',
    check: [
      'Run the regression suite of the component, not only the new test.',
      'Look at what else calls the code you changed.',
    ],
    terms: [
      ['regression', 4], ['regressed', 4], ['broke', 3], ['broken again', 4], ['used to work', 4], ['side effect', 3], ['since the fix', 3],
      ['after the fix', 3], ['after the change', 2], ['caused by', 2], ['now fails', 2], ['another screen', 1.5], ['stopped working', 3],
    ],
  },
  {
    id: 'data',
    label: 'Data or edge input',
    short: 'Data',
    check: [
      'Try it with real customer-shaped data: empty, very large, non-ASCII, other currencies and time zones.',
      'Check the old records, not only the new ones (migrations, nulls).',
    ],
    terms: [
      ['data', 2], ['null', 3], ['empty', 2], ['encoding', 3], ['unicode', 3], ['utf', 3], ['emoji', 3], ['timezone', 3], ['time zone', 3],
      ['currency', 2], ['rounding', 2], ['decimal', 2], ['large file', 3], ['csv', 2], ['import', 1.5], ['legacy records', 3],
      ['old records', 3], ['customer data', 3], ['duplicate', 2], ['special characters', 3], ['accents', 2],
    ],
  },
  {
    id: 'incomplete',
    label: 'Fix only partly done',
    short: 'Incomplete',
    check: [
      'Check every place the reported problem shows up (other screens, API, emails, exports).',
      'Compare the change with each point of the description, one by one.',
    ],
    terms: [
      ['partial', 3], ['partially', 3], ['incomplete', 4], ['only fixed', 4], ['still', 2], ['half', 2], ['not all', 3], ['other page', 2],
      ['other screen', 2], ['also happens', 3], ['same problem', 2], ['missed', 2], ['forgot', 3], ['part of', 1.5], ['remaining', 2],
    ],
  },
];

export const OTHER = { id: 'other', label: 'Other', short: 'Other', check: ['Write in the work item what "done" means here before closing.'] };
export const UNKNOWN = { id: 'unknown', label: 'No reason given', short: 'Unknown', check: [] };

const BY_ID = new Map([...CAUSES, OTHER, UNKNOWN].map((c) => [c.id, c]));
export const causeById = (id) => BY_ID.get(id) || UNKNOWN;
export const CAUSE_IDS = [...CAUSES.map((c) => c.id), OTHER.id];

const norm = (s) => ` ${String(s || '').toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9']+/g, ' ')} `;

/** Explicit tag in a comment: "#reopen:test", "reason: environment", "cause=data". Wins over keywords. */
export function explicitCause(text) {
  const m = String(text || '').toLowerCase().match(/(?:#reopen|reopen reason|reason|cause)\s*[:=]\s*([a-z]+)/);
  if (!m) return null;
  const id = m[1];
  if (BY_ID.has(id) && id !== 'unknown') return id;
  const hit = CAUSES.find((c) => c.short.toLowerCase().startsWith(id) || c.label.toLowerCase().startsWith(id));
  return hit ? hit.id : null;
}

/**
 * Classifies a free-text reopen comment. Returns { cause, confidence 0..1, matched: [terms], source: 'tag'|'keywords' }
 * or { cause: 'unknown', confidence: 0 } when no term matches. Whole-word matching; the score of a cause is the sum
 * of the weights of its terms found in the text.
 */
export function classifyText(text) {
  const tag = explicitCause(text);
  if (tag) return { cause: tag, confidence: 1, matched: [], source: 'tag' };
  const t = norm(text);
  const scores = [];
  for (const c of CAUSES) {
    let score = 0;
    const matched = [];
    for (const [term, w] of c.terms) {
      if (t.includes(` ${term} `)) {
        score += w;
        matched.push(term);
      }
    }
    if (score > 0) scores.push({ cause: c.id, score, matched });
  }
  if (!scores.length) return { cause: UNKNOWN.id, confidence: 0, matched: [], source: 'keywords' };
  scores.sort((a, b) => b.score - a.score);
  const total = scores.reduce((s, x) => s + x.score, 0);
  const top = scores[0];
  return { cause: top.cause, confidence: Math.round((top.score / total) * 100) / 100, matched: top.matched, source: 'keywords' };
}

/**
 * Picks the reopen reason from comments: closest classifiable comment from the reopener, then anyone, in the window.
 * A comment written before the close that was undone cannot explain this reopen (it belongs to an earlier one), and
 * comments in `used` already explain another reopen.
 */
// Release and CI-bot bookkeeping (Apache Jira): not a reason, and its words ("test", "branch") would decide a cause.
const PROCESS_NOISE = /^\s*(Results for branch|Resolved in release|Fixed in release|Closed in release)/i;

export function reasonFromComments(reopen, comments, { beforeMin = 15, afterHours = 24, used = new Set() } = {}) {
  const at = Date.parse(reopen.at);
  const from = Math.max(at - beforeMin * 60000, reopen.closedAt ? Date.parse(reopen.closedAt) : -Infinity);
  const inWindow = comments
    .filter((c) => {
      const t = Date.parse(c.at);
      return !used.has(c.id) && t >= from && t <= at + afterHours * 3600000 && !PROCESS_NOISE.test(c.text || '');
    })
    .sort((a, b) => Math.abs(Date.parse(a.at) - at) - Math.abs(Date.parse(b.at) - at));
  const ordered = [...inWindow.filter((c) => c.by && c.by === reopen.by), ...inWindow.filter((c) => !c.by || c.by !== reopen.by)];
  for (const c of ordered) {
    const r = classifyText(c.text);
    if (r.cause !== UNKNOWN.id) return { ...r, note: c.text.slice(0, 280), commentId: c.id };
  }
  const first = ordered[0];
  return first ? { cause: UNKNOWN.id, confidence: 0, matched: [], source: 'keywords', note: first.text.slice(0, 280), commentId: first.id } : null;
}

/** Flattens Atlassian Document Format (comment bodies) to plain text. */
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  if (node.type === 'mention') return node.attrs?.text || '';
  const inner = (node.content || []).map(adfToText).join(node.type === 'doc' ? '\n' : '');
  return ['paragraph', 'heading', 'listItem'].includes(node.type) ? inner + '\n' : inner;
}
