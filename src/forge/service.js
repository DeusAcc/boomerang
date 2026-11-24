// Boomerang service: history scan, live events, panel, project page, quick reason, Rovo actions, sample project.
// Everything Jira or storage goes through `d` ({ jira, store, now }), so the tests run it on fakes.

import { detectReopens, categoryLookup, normalizeHistory, eventReopen } from '../core/reopen.js';
import { reasonFromComments, adfToText, causeById, CAUSE_IDS, UNKNOWN } from '../core/causes.js';
import { projectStats, issueRisk, riskCut, guardOutcomes, ALL_CAUSES } from '../core/stats.js';
import { SAMPLE, SAMPLE_ITEMS, SAMPLE_NOTE, pickKey } from '../core/sample.js';
import { gateRuleId, withGate } from '../core/gate.js';
import { checksPrompt, parseChecks, fallbackChecks, casesForPrompt } from '../core/checks.js';

export class CoreError extends Error {
  constructor(message, code = 'BAD_REQUEST') {
    super(message);
    this.code = code;
  }
}

const PAGE = 30;
const PARALLEL = 10; // scan step must stay well under the 25 s function limit
const KEY_RE = /^[A-Z][A-Z0-9_]{1,9}$/;
const ISSUE_RE = /^[A-Z][A-Z0-9_]{1,9}-\d+$/;
const itemKey = (projectKey, issueId) => `item:${projectKey}:${issueId}`;

function projectKeyOf(p) {
  const k = String(p || '').trim().toUpperCase();
  if (!KEY_RE.test(k)) throw new CoreError('Give a project key, like PLAT.');
  return k;
}
function issueKeyOf(p) {
  const k = String(p || '').trim().toUpperCase();
  if (!ISSUE_RE.test(k)) throw new CoreError('Give a work item key, like PLAT-12.');
  return k;
}

async function categories(d) {
  return categoryLookup(await d.jira.statuses());
}

/** Work item fields -> the shape the core logic compares. */
export function features(issue) {
  const f = issue.fields || {};
  const parent = f.parent;
  const isEpic = parent && (parent.fields?.issuetype?.hierarchyLevel === 1 || parent.fields?.issuetype?.name === 'Epic');
  return {
    id: String(issue.id),
    key: issue.key,
    project: f.project?.key,
    summary: f.summary || '',
    type: f.issuetype?.name || null,
    status: f.status?.name || null,
    statusCategory: f.status?.statusCategory?.key || null,
    components: (f.components || []).map((c) => c.name),
    labels: f.labels || [],
    epic: isEpic ? { key: parent.key, summary: parent.fields?.summary || '' } : null,
  };
}

const commentsOf = (raw) => raw.map((c) => ({ id: String(c.id), at: new Date(c.created).toISOString(), by: c.author?.accountId || null, text: adfToText(c.body).trim() }));

/**
 * Builds (or refreshes) the record of one work item from its status history. Reasons already recorded (quick pick,
 * earlier comments) are kept; reopens without one look at the comments around the reopen.
 */
async function buildRecord(d, issue, histories, cat, prev) {
  const f = features(issue);
  const det = detectReopens(histories.map((h) => normalizeHistory(h)), cat);
  if (!det.closes.length && !det.reopens.length) return { record: null, ignored: det.ignored.length };
  const old = new Map((prev?.reopens || []).map((r) => [r.id, r]));
  let comments = null;
  const reopens = [];
  const used = new Set(det.reopens.map((r) => old.get(r.id)?.reason?.commentId).filter(Boolean));
  for (const r of det.reopens) {
    let reason = old.get(r.id)?.reason || null;
    if (!reason || reason.cause === UNKNOWN.id) {
      comments ||= commentsOf(await d.jira.comments(f.key).catch(() => []));
      if (reason?.commentId) used.delete(reason.commentId);
      const found = reasonFromComments(r, comments, { used });
      if (found && (found.cause !== UNKNOWN.id || !reason)) reason = { ...found, at: d.now() };
    }
    if (reason?.commentId) used.add(reason.commentId);
    reopens.push({ ...r, reason });
  }
  return { record: { ...f, closes: det.closes, reopens, scannedAt: d.now(), scanId: prev?.scanId || null }, ignored: det.ignored.length };
}

async function saveRecord(d, record) {
  await d.store.set(itemKey(record.project, record.id), record);
  if (record.reopens.length) {
    const last = record.reopens[record.reopens.length - 1];
    await d.jira
      .mergeProperty(record.key, { reopens: record.reopens.length, lastCause: last.reason?.cause || UNKNOWN.id, lastReopenedAt: last.at, causes: [...new Set(record.reopens.map((r) => r.reason?.cause || UNKNOWN.id))] })
      .catch((e) => console.warn('[boomerang] property', record.key, e.message));
  }
}

// ---------------- scan ----------------

/** One page of the history scan of a project. Call again with the returned cursor until `done`. */
export async function scanStep(d, { projectKey, cursor = null }) {
  const key = projectKeyOf(projectKey);
  if (!(await d.jira.canBrowseProject(key))) throw new CoreError(`You cannot browse project ${key}.`, 'FORBIDDEN');
  const cat = await categories(d);
  const meta = (cursor && (await d.store.get(`scan:${key}`))) || { projectKey: key, scanId: `${d.now()}-${Math.random().toString(36).slice(2, 8)}`, startedAt: d.now(), scanned: 0, closed: 0, reopened: 0, reopens: 0, ignored: 0 };
  const page = await d.jira.search(`project = "${key}" ORDER BY created ASC`, cursor, PAGE);
  const issues = page?.issues || [];
  const logs = issues.length ? await d.jira.statusChangelogs(issues.map((i) => i.id)) : new Map();
  const built = [];
  for (let i = 0; i < issues.length; i += PARALLEL) {
    built.push(...(await Promise.all(issues.slice(i, i + PARALLEL).map(async (issue) => {
      const prev = await d.store.get(itemKey(key, issue.id));
      const r = await buildRecord(d, issue, logs.get(String(issue.id)) || [], cat, prev);
      if (r.record) await saveRecord(d, { ...r.record, scanId: meta.scanId });
      return r;
    }))));
  }
  for (const { record, ignored } of built) {
    meta.scanned += 1;
    meta.ignored += ignored;
    if (!record) continue;
    meta.closed += record.closes.length ? 1 : 0;
    meta.reopened += record.reopens.length ? 1 : 0;
    meta.reopens += record.reopens.length;
  }
  const done = !page?.nextPageToken;
  // A full scan replaces the project's records: drop those of work items it did not see (deleted, moved, or left
  // over from a deleted project that had the same key).
  if (done) {
    const stale = (await projectItems(d, key)).filter((r) => r.scanId !== meta.scanId);
    await Promise.all(stale.map((r) => d.store.delete(itemKey(key, r.id))));
    meta.dropped = stale.length;
  }
  Object.assign(meta, { cursor: page?.nextPageToken || null, status: done ? 'done' : 'running', updatedAt: d.now(), ...(done ? { finishedAt: d.now() } : {}) });
  await d.store.set(`scan:${key}`, meta);
  return { done, cursor: meta.cursor, meta };
}

/**
 * After a scan is done (separate call, its own time budget): the project's high-risk cut, from the scores of its
 * last closes. Saved as risk:<PROJECT> { cut, n, closed, at }; cut is null for small projects (fixed rule).
 */
export async function riskCutStep(d, { projectKey }) {
  const key = projectKeyOf(projectKey);
  if (!(await d.jira.canBrowseProject(key))) throw new CoreError(`You cannot browse project ${key}.`, 'FORBIDDEN');
  const r = riskCut(await projectItems(d, key));
  const saved = { cut: r.cut, n: r.n, closed: r.closed, at: d.now() };
  await d.store.set(`risk:${key}`, saved);
  return saved;
}
const cutOf = async (d, projectKey) => (await d.store.get(`risk:${projectKey}`))?.cut ?? null;

/** Rebuilds the record of one work item (live events, quick refresh). */
export async function refreshIssue(d, issueKeyOrId, cat = null) {
  const issue = await d.jira.issue(issueKeyOrId);
  const f = features(issue);
  const logs = await d.jira.statusChangelogs([issue.id]);
  const prev = await d.store.get(itemKey(f.project, f.id));
  const { record } = await buildRecord(d, issue, logs.get(String(issue.id)) || [], cat || (await categories(d)), prev);
  if (record) await saveRecord(d, record);
  return record;
}

// ---------------- live events ----------------

/** avi:jira:updated:issue — a status change refreshes the record; a reopen is logged as such. */
export async function onIssueUpdated(d, event) {
  const items = event?.changelog?.items || [];
  if (!items.some((i) => (i.fieldId || i.field) === 'status')) return { skipped: 'no status change' };
  const cat = await categories(d);
  const reopen = eventReopen(event.changelog, cat);
  const record = await refreshIssue(d, event.issue.id, cat);
  if (reopen) console.log('[boomerang] reopen detected', event.issue.key, 'reopens:', record?.reopens.length, 'reason:', record?.reopens.at(-1)?.reason?.cause || 'none yet');
  return { reopen, key: event.issue.key, reopens: record?.reopens.length || 0 };
}

/** avi:jira:commented:issue — a comment right after a reopen may carry its reason. */
export async function onIssueCommented(d, event) {
  const projectKey = event?.issue?.fields?.project?.key;
  if (!projectKey) return { skipped: 'no project' };
  const prev = await d.store.get(itemKey(projectKey, String(event.issue.id)));
  const waiting = (prev?.reopens || []).some((r) => (!r.reason || r.reason.cause === UNKNOWN.id) && Date.parse(d.now()) - Date.parse(r.at) < 24 * 3600000);
  if (!waiting) return { skipped: 'no reopen waiting for a reason' };
  const record = await refreshIssue(d, event.issue.id);
  const cause = record?.reopens.at(-1)?.reason?.cause;
  console.log('[boomerang] reopen reason from comment', event.issue.key, cause);
  return { key: event.issue.key, cause };
}

// ---------------- panel and project page ----------------

async function projectItems(d, projectKey) {
  return d.store.list(`item:${projectKey}:`);
}
/**
 * Project settings. autoGuard: the close gate also refuses Done on a high-risk work item nobody has guarded yet.
 * Only the sample project has it (pre-armed, can be switched off), so a refusal shows without setup. On real
 * projects the gate refuses only work items a person guarded: a stored autoGuard:true there is ignored.
 */
async function settingsOf(d, key) {
  const s = (await d.store.get(`settings:${key}`)) || {};
  const sample = (await d.store.get('sample'))?.projectKey === key;
  return { daysPerReopen: s.daysPerReopen ?? null, autoGuard: sample && s.autoGuard !== false, sample };
}

/** Panel on a work item: its own reopens (and whether a reason is missing) and the risk from similar items. */
export async function getIssueRisk(d, { issueKey }) {
  const key = issueKeyOf(issueKey);
  if (!(await d.jira.canSee(key))) throw new CoreError('You cannot see this work item.', 'FORBIDDEN');
  const issue = await d.jira.issue(key);
  const target = features(issue);
  const scan = await d.store.get(`scan:${target.project}`);
  const items = await projectItems(d, target.project);
  const own = items.find((i) => i.key === key);
  const risk = issueRisk({ ...target, reopens: own?.reopens || [] }, items, { cut: await cutOf(d, target.project) });
  return {
    issue: { key, summary: target.summary, status: target.status, statusCategory: target.statusCategory, project: target.project, components: target.components },
    scanned: !!scan,
    scan: scan ? { status: scan.status, finishedAt: scan.finishedAt || null, scanned: scan.scanned } : null,
    risk,
    needsReason: risk.own.filter((r) => r.cause === UNKNOWN.id).map((r) => r.id),
    causes: ALL_CAUSES,
    guard: await d.store.get(guardKey(key)),
    autoGuard: (await settingsOf(d, target.project)).autoGuard,
  };
}

/** Quick pick on the panel: the person records why the work item came back. */
export async function setReason(d, { issueKey, reopenId, cause, note }, actor) {
  const key = issueKeyOf(issueKey);
  if (!CAUSE_IDS.includes(cause)) throw new CoreError('Pick one of the listed reasons.');
  if (!(await d.jira.canSee(key))) throw new CoreError('You cannot see this work item.', 'FORBIDDEN');
  const issue = await d.jira.issue(key);
  const f = features(issue);
  const rec = await d.store.get(itemKey(f.project, f.id));
  const r = rec?.reopens.find((x) => x.id === String(reopenId));
  if (!r) throw new CoreError('This reopen is not in Boomerang yet. Scan the project first.', 'NOT_FOUND');
  r.reason = { cause, source: 'quick-pick', confidence: 1, matched: [], note: note ? String(note).slice(0, 280) : r.reason?.note || null, by: actor, at: d.now() };
  await saveRecord(d, rec);
  return { ok: true, cause, label: causeById(cause).label };
}

export async function getProjectStats(d, { projectKey }) {
  const key = projectKeyOf(projectKey);
  if (!(await d.jira.canBrowseProject(key))) throw new CoreError(`You cannot browse project ${key}.`, 'FORBIDDEN');
  const scan = await d.store.get(`scan:${key}`);
  const settings = await settingsOf(d, key);
  const [items, gate, sample] = await Promise.all([projectItems(d, key), d.store.get(`gate:${key}`), d.store.get('sample')]);
  // guard keys are guard:<ISSUE-KEY>; the dash keeps BOOM from matching BOOMS
  const guards = await d.store.list(`guard:${key}-`);
  return { projectKey: key, scan: scan || null, settings, gate: gate || (sample?.gate?.projectKey === key ? sample.gate : null), sample: sample?.projectKey === key, stats: projectStats(items, { daysPerReopen: settings.daysPerReopen }), guards: guardOutcomes(items, guards) };
}

/** Saves the given settings of a project (the others stay as they are). */
export async function saveSettings(d, { projectKey, daysPerReopen, autoGuard }) {
  const key = projectKeyOf(projectKey);
  if (!(await d.jira.canBrowseProject(key))) throw new CoreError(`You cannot browse project ${key}.`, 'FORBIDDEN');
  const { sample, ...next } = await settingsOf(d, key);
  if (daysPerReopen !== undefined) {
    const v = daysPerReopen === null || daysPerReopen === '' ? null : Number(daysPerReopen);
    if (v !== null && !(v > 0 && v <= 30)) throw new CoreError('Days per reopen must be between 0.1 and 30, or empty for automatic.');
    next.daysPerReopen = v;
  }
  if (autoGuard !== undefined) {
    if (typeof autoGuard !== 'boolean') throw new CoreError('Auto-guard is on or off.');
    if (autoGuard && !sample) throw new CoreError('Auto-guard is only on the sample project. Here Done is refused on work items someone guarded.', 'UNSUPPORTED');
    if (!(await d.jira.isAdmin())) throw new CoreError('Only a Jira administrator can change the close gate.', 'FORBIDDEN');
    next.autoGuard = autoGuard;
  }
  await d.store.set(`settings:${key}`, next);
  return { ...next, sample };
}

export async function home(d) {
  const projects = await d.jira.projects();
  const scans = await Promise.all(projects.map((p) => d.store.get(`scan:${p.key}`)));
  return { projects: projects.map((p, i) => ({ ...p, scan: scans[i] ? { status: scans[i].status, reopened: scans[i].reopened, reopens: scans[i].reopens, closed: scans[i].closed, finishedAt: scans[i].finishedAt || null } : null })), sample: (await d.store.get('sample')) || null };
}

// ---------------- Rovo actions ----------------

const pct = (x) => `${Math.round(x * 100)}%`;

/** "Reopen risk of this work item": the panel's answer, as data plus one sentence. */
export async function actionReopenRisk(d, { issueKey }) {
  const r = await getIssueRisk(d, { issueKey });
  const k = r.risk;
  const summary = !r.scanned
    ? `Project ${r.issue.project} has not been scanned by Boomerang yet; open Boomerang on the project page and run the scan.`
    : k.level === 'none'
      ? `No closed work items like ${r.issue.key} yet, so there is no history to compare with.`
      : `${r.issue.key}: ${k.similarReopened} of ${k.similarCount} similar closed work items came back (${k.comebacks} reopens, ${pct(k.localRate)} vs ${pct(k.baseRate)} for the project): ${k.level} for this project.` +
        (k.causes.length ? ` Reasons: ${k.causes.map((c) => `${c.label} (${c.count})`).join(', ')}.` : '') +
        (k.checklist.length ? ` Before closing: ${k.checklist.map((c) => c.text).join(' ')}` : '');
  const proposal = r.scanned && k.level !== 'none' && !r.guard ? await proposeChecks(d, { key: r.issue.key, summary: r.issue.summary, components: r.issue.components }, k) : null;
  return { summary, guard: r.guard ? { open: r.guard.checks.filter((c) => !c.done).map((c) => c.text), cases: r.guard.cases } : null, proposedChecks: proposal ? proposal.checks.map((c) => `${c.text} (from ${c.cases.join(', ') || 'the cause list'})`) : [], proposedBy: proposal?.source || null, issue: r.issue, level: k.level, similarClosed: k.similarCount, similarReopened: k.similarReopened, projectRate: k.baseRate, similarRate: k.localRate, causes: k.causes, checklist: k.checklist.map((c) => c.text), pastCases: k.cases.map((c) => ({ key: c.key, summary: c.summary, reopens: c.reopens, whySimilar: c.why, reasons: c.reasons.map((x) => x.label + (x.note ? `: ${x.note}` : '')) })), ownReopens: k.own.length };
}

const backOf = (g) => `${g.back} of ${g.closes} came back${g.rate !== null ? ` (${pct(g.rate)})` : ''}`;
/** The guarded vs not guarded counts in one sentence; rates only from MIN_COMPARE closes per group. */
function guardSentence(g) {
  if (!g?.since) return ' No work item has been closed through a guard yet.';
  return ` Since the first guard: guarded closes with checks ticked ${backOf(g.guarded)}, closed anyway ${backOf(g.anyway)}, not guarded ${backOf(g.unguarded)}.` +
    (g.comparable ? ' A description of what happened, not proof that guards caused it.' : ' Too few closes to compare.');
}

/** "Why does this project reopen": rate, cost, top causes with examples, worst components. */
export async function actionProjectReopens(d, { projectKey }) {
  const r = await getProjectStats(d, { projectKey });
  const s = r.stats;
  if (!r.scan) return { summary: `Project ${r.projectKey} has not been scanned by Boomerang yet; open Boomerang on the project page and run the scan.` };
  const comps = s.byComponent.filter((c) => c.key !== '(none)' && c.reopened).slice(0, 3);
  const summary =
    `${r.projectKey}: ${s.totals.reopenedItems} of ${s.totals.closed} closed work items came back (${pct(s.totals.rate)}), ${s.totals.reopens} reopens, about ${s.cost.days} days of rework (${s.cost.daysPerReopen} d per reopen, ${s.cost.source}).` +
    (s.top3.length ? ` Top causes: ${s.top3.map((c) => `${c.label} ${c.count}`).join(', ')}.` : '') +
    (comps.length ? ` Most reopened components: ${comps.map((c) => `${c.key} ${pct(c.rate)}`).join(', ')}.` : '') +
    (s.totals.withoutReason ? ` ${s.totals.withoutReason} reopens have no reason recorded yet.` : '') +
    guardSentence(r.guards);
  return {
    summary,
    guards: r.guards,
    totals: s.totals,
    cost: s.cost,
    topCauses: s.top3.map((c) => ({ cause: c.label, count: c.count, examples: c.examples.map((e) => `${e.key} ${e.summary}${e.note ? ` - "${e.note}"` : ''}`) })),
    components: s.byComponent.slice(0, 5),
    types: s.byType.slice(0, 5),
    epics: s.byEpic.slice(0, 5),
    trend: s.trend,
  };
}

// ---------------- sample project ----------------

/** Creates the sample project, its components and epics (as the person who clicked). */
export async function sampleStart(d, _p, actor) {
  if (!(await d.jira.isAdmin())) throw new CoreError('Only a Jira administrator can create the sample project.', 'FORBIDDEN');
  const key = pickKey(await d.jira.allProjectKeys());
  if (!key) throw new CoreError('All sample project keys are taken; delete an old sample project first.', 'CONFLICT');
  const me = actor || (await d.jira.myself()).accountId;
  const created = await d.jira.createProject({ key, name: `${SAMPLE.name} (${key})`, leadAccountId: me });
  await Promise.all(SAMPLE.components.map((c) => d.jira.createComponent(key, c)));
  const epics = {};
  await Promise.all(SAMPLE.epics.map(async (e) => {
    const r = await d.jira.createIssue({ project: { key }, issuetype: { name: 'Epic' }, summary: e.summary, components: e.components.map((name) => ({ name })), description: SAMPLE_NOTE });
    epics[e.ref] = r.key;
  }));
  const state = { projectKey: key, projectId: created?.id || null, epics, total: SAMPLE_ITEMS.length, created: 0, startedAt: d.now(), done: false, gate: null };
  await d.store.set('sample', state);
  return state;
}

/**
 * Creates sample items [from, to) in parallel and plays their history: closes as the user, reopens (with comment) as
 * the app. The UI runs several steps at once, so a step does not write the shared sample state; it returns its count.
 */
export async function sampleStep(d, { from, to }) {
  const state = await d.store.get('sample');
  if (!state) throw new CoreError('Start the sample project first.', 'NOT_FOUND');
  const slice = SAMPLE_ITEMS.slice(Number(from), Math.min(Number(to), SAMPLE_ITEMS.length));
  await Promise.all(slice.map(async (it) => {
    const r = await d.jira.createIssue({
      project: { key: state.projectKey },
      issuetype: { name: it.type },
      summary: it.summary,
      components: it.components.map((name) => ({ name })),
      labels: [...it.labels, 'boomerang-sample'],
      description: SAMPLE_NOTE,
      ...(it.epic ? { parent: { key: state.epics[it.epic] } } : {}),
    });
    for (const s of it.steps) {
      if (s === 'todo') continue;
      if (s === 'progress') await d.jira.moveTo(r.key, 'indeterminate', 'user');
      else if (s === 'done') await d.jira.moveTo(r.key, 'done', 'user');
      else if (s === 'misclick') {
        await d.jira.moveTo(r.key, 'done', 'user');
        await d.jira.moveTo(r.key, 'indeterminate', 'user');
      } else if (s.reopen !== undefined) {
        await d.jira.moveTo(r.key, 'indeterminate', 'app');
        if (s.reopen) await d.jira.addComment(r.key, s.reopen, 'app');
      }
    }
  }));
  return { projectKey: state.projectKey, total: state.total, created: slice.length };
}

// ---------------- close gate ----------------
// A guard is the list of checks someone accepted before closing (from the panel or the Rovo action).
// The workflow validator refuses Done while a guard has open checks, unless someone chose "Close anyway".
const guardKey = (issueKey) => `guard:${issueKey}`;
const MAX_CHECKS = 5; // checks given by hand; proposals stop at 3

export async function getGuard(d, { issueKey }) {
  return (await d.store.get(guardKey(issueKeyOf(issueKey)))) || null;
}

/**
 * Checks to propose before closing: Forge LLM rewrites the reopen comments of similar work items into specific
 * checks citing their keys; invented keys are dropped; without a usable answer, the cause checklist is used.
 * Cached per work item until the past cases change.
 */
export async function proposeChecks(d, target, risk) {
  const cases = casesForPrompt(risk);
  const sig = JSON.stringify(cases.map((c) => [c.key, c.reasons.map((r) => r.note || r.cause)]));
  const cached = await d.store.get(`proposal:${target.key}`);
  if (cached?.sig === sig) return cached;
  let out = { checks: fallbackChecks(risk), source: 'rules', model: null, dropped: [] };
  if (cases.length && d.llm) {
    try {
      const a = await d.llm.complete(checksPrompt(target, cases));
      const p = parseChecks(a.text, cases.map((c) => c.key));
      console.log('[boomerang] forge-llm checks', target.key, a.model, 'kept', p.checks.length, 'dropped', JSON.stringify(p.dropped));
      if (p.checks.length) out = { checks: p.checks, source: 'forge-llm', model: a.model, dropped: p.dropped };
    } catch (e) {
      console.warn('[boomerang] forge-llm failed, using the cause checklist', target.key, e?.message);
    }
  }
  const saved = { ...out, sig, at: d.now() };
  await d.store.set(`proposal:${target.key}`, saved);
  return saved;
}

async function guardProperty(d, g) {
  const open = g.checks.filter((c) => !c.done).length;
  await d.jira.mergeProperty(g.issueKey, { guardOpen: g.overridden ? 0 : open, guard: { checks: g.checks.length, open, cases: g.cases, source: g.source, overridden: !!g.overridden } })
    .catch((e) => console.warn('[boomerang] guard property', g.issueKey, e.message));
}

/** Creates (or replaces) the guard of a work item; `checks` (texts) default to the proposed checks. */
export async function guardCreate(d, { issueKey, checks, source = 'panel' }, actor) {
  const r = await getIssueRisk(d, { issueKey });
  const k = r.risk;
  const given = Array.isArray(checks) && checks.length ? checks.map((text) => ({ text, cases: [] })) : null;
  const proposal = given ? null : await proposeChecks(d, { key: r.issue.key, summary: r.issue.summary, components: r.issue.components || [] }, k);
  const list = (given || proposal.checks)
    .map((c) => ({ text: String(c.text || '').trim().slice(0, 200), cases: c.cases || [] })).filter((c) => c.text).slice(0, MAX_CHECKS);
  if (!list.length) throw new CoreError('There is nothing to check for this work item yet.', 'NOT_FOUND');
  const cited = [...new Set(list.flatMap((c) => c.cases))];
  const cases = (cited.length ? cited : k.cases.map((c) => c.key)).slice(0, 3);
  const guard = {
    issueKey: r.issue.key, checks: list.map((c) => ({ text: c.text, cases: c.cases, done: false, by: null, at: null })), cases,
    similarClosed: k.similarCount || 0, similarReopened: k.similarReopened || 0,
    source, checksFrom: proposal?.source || 'given', createdBy: actor, createdAt: d.now(), overridden: null,
  };
  await d.store.set(guardKey(r.issue.key), guard);
  await guardProperty(d, guard);
  const head = guard.similarReopened ? `${guard.similarReopened} of ${guard.similarClosed} work items like this came back${cases.length ? ` (${cases.join(', ')})` : ''}.` : 'Guarded before closing.';
  await d.jira.addComment(r.issue.key, `Boomerang guard${source === 'rovo' ? ' (confirmed in Rovo)' : ''}: ${head} Done is blocked until these are checked in the Boomerang panel:\n${list.map((c) => `- ${c.text}${c.cases.length ? ` (${c.cases.join(', ')})` : ''}`).join('\n')}`, 'app')
    .catch((e) => console.warn('[boomerang] guard comment', r.issue.key, e.message));
  return guard;
}

export async function guardToggle(d, { issueKey, index, done }, actor) {
  const key = issueKeyOf(issueKey);
  if (!(await d.jira.canSee(key))) throw new CoreError('You cannot see this work item.', 'FORBIDDEN');
  const g = await d.store.get(guardKey(key));
  const c = g?.checks?.[Number(index)];
  if (!c) throw new CoreError('This check is not there any more. Reload the panel.', 'NOT_FOUND');
  Object.assign(c, done ? { done: true, by: actor, at: d.now() } : { done: false, by: null, at: null });
  await d.store.set(guardKey(key), g);
  await guardProperty(d, g);
  return g;
}

/** "Close anyway": lets Done through and leaves a trace on the work item. */
export async function guardOverride(d, { issueKey, reason }, actor) {
  const key = issueKeyOf(issueKey);
  if (!(await d.jira.canSee(key))) throw new CoreError('You cannot see this work item.', 'FORBIDDEN');
  let g = await d.store.get(guardKey(key));
  if (!g) {
    // Auto-guard refused Done on a high-risk item nobody guarded: closing anyway is recorded the same way.
    const k = (await getIssueRisk(d, { issueKey: key })).risk;
    g = { issueKey: key, checks: [], cases: k.cases.map((c) => c.key).slice(0, 3), similarClosed: k.similarCount || 0, similarReopened: k.similarReopened || 0,
      source: 'auto', checksFrom: null, createdBy: actor, createdAt: d.now(), overridden: null };
  }
  const open = g.checks.filter((c) => !c.done).map((c) => c.text);
  g.overridden = { by: actor, at: d.now(), reason: String(reason || '').slice(0, 300), open };
  await d.store.set(guardKey(key), g);
  await guardProperty(d, g);
  await d.jira.addComment(key, `Boomerang: closed anyway with ${g.checks.length ? `${open.length} check(s) open` : `high reopen risk and no checks`}${g.overridden.reason ? ` ("${g.overridden.reason}")` : ''}.`, 'app').catch(() => {});
  return g;
}

const cite = (n, of, cases) => (n ? ` ${n} of ${of} like this came back${cases.length ? ` (${cases.join(', ')})` : ''}.` : '');

/**
 * Workflow validator verdict: { result, errorMessage }. Never blocks on its own failure.
 * Refuses Done while a guard has open checks; with auto-guard on, also refuses a high-risk work item nobody guarded.
 * Jira's flag shows about 4 lines: the action comes first, then the keys; nothing else.
 */
export async function gateVerdict(d, issueKey) {
  if (!issueKey) return { result: true };
  const key = String(issueKey).toUpperCase();
  const g = await d.store.get(guardKey(key));
  if (g) {
    const open = g.checks.filter((c) => !c.done);
    if (g.overridden || !open.length) return { result: true };
    return { result: false, errorMessage: `Boomerang: tick the ${open.length} open check${open.length > 1 ? 's' : ''} in the Boomerang panel, or Close anyway.${cite(g.similarReopened, g.similarClosed, g.cases)}` };
  }
  if (!(await settingsOf(d, key.split('-')[0])).autoGuard) return { result: true };
  const target = features(await d.jira.issue(key));
  const items = await projectItems(d, target.project);
  const own = items.find((i) => i.key === key);
  const k = issueRisk({ ...target, reopens: own?.reopens || [] }, items, { cut: await cutOf(d, target.project) });
  if (k.level !== 'high') return { result: true };
  const cases = k.cases.map((c) => c.key).slice(0, 3);
  return { result: false, errorMessage: `Boomerang:${cite(k.similarReopened, k.similarCount, cases)} Guard it in the Boomerang panel, or Close anyway.` };
}

/**
 * Puts the close gate on the workflow(s) of a project: the Boomerang validator on every transition into Done.
 * Runs as the Jira admin who asked (manage:jira-configuration). Idempotent.
 */
export async function attachGate(d, { projectKey, projectId }) {
  const key = projectKeyOf(projectKey);
  if (!(await d.jira.isAdmin())) throw new CoreError('Only a Jira administrator can turn on the close gate.', 'FORBIDDEN');
  const sample = await d.store.get('sample');
  const id = projectId || (sample?.projectKey === key && sample.projectId) || (await d.jira.project(key))?.id;
  const read = await d.jira.projectWorkflows(id);
  const wf = read?.workflows?.[0];
  if (!wf) throw new CoreError(`No workflow found for ${key}.`, 'NOT_FOUND');
  const ruleId = gateRuleId(await d.jira.workflowCapabilities(wf.id));
  if (!ruleId) throw new CoreError('Jira does not offer the Boomerang close gate on this workflow (team-managed projects do not support app validators).', 'UNSUPPORTED');
  const { payload, touched } = withGate(read, ruleId);
  if (payload) await d.jira.updateWorkflows(payload);
  console.log('[boomerang] close gate on', key, payload ? `added to ${touched.join(', ')}` : 'already there');
  const res = { on: true, projectKey: key, added: touched, at: d.now() };
  await d.store.set(`gate:${key}`, res);
  if (sample?.projectKey === key) await d.store.set('sample', { ...sample, gate: res });
  return res;
}

/** Rovo action guard-work-item (UPDATE, confirmed by the person in chat): writes the guard and a comment. */
export async function actionGuard(d, { issueKey }, actor) {
  const g = await guardCreate(d, { issueKey, source: 'rovo' }, actor);
  return {
    summary: `Guarded ${g.issueKey}: Done is blocked until ${g.checks.length} check${g.checks.length > 1 ? 's are' : ' is'} ticked in the Boomerang panel (or someone uses Close anyway).`,
    issueKey: g.issueKey, checks: g.checks.map((c) => `${c.text}${c.cases.length ? ` (${c.cases.join(', ')})` : ''}`), pastCases: g.cases, checksFrom: g.checksFrom,
  };
}
