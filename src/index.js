// Boomerang entry points: UI resolver, Jira event trigger (reopens and comments), Rovo actions.
import Resolver from '@forge/resolver';
import { jira } from './forge/jira.js';
import { store } from './forge/store.js';
import { llm } from './forge/llm.js';
import * as svc from './forge/service.js';

const deps = () => ({ jira, store, llm, now: () => new Date().toISOString() });

const ok = (data) => ({ ok: true, data });
function fail(e) {
  if (e instanceof svc.CoreError) return { ok: false, error: e.message, code: e.code };
  console.error('[boomerang]', e?.stack || e);
  if (e?.status === 401 || e?.status === 403) return { ok: false, error: 'Jira says you do not have permission for this.', code: 'FORBIDDEN' };
  return { ok: false, error: 'Something went wrong. Try again, or check the app logs.', code: 'INTERNAL' };
}
const handle = (fn) => async (req) => {
  try {
    return ok(await fn(deps(), req.payload || {}, req.context?.accountId || null));
  } catch (e) {
    return fail(e);
  }
};

const resolver = new Resolver();
resolver.define('home', handle((d) => svc.home(d)));
resolver.define('getIssueRisk', handle((d, p) => svc.getIssueRisk(d, p)));
resolver.define('setReason', handle((d, p, actor) => svc.setReason(d, p, actor)));
resolver.define('getProjectStats', handle((d, p) => svc.getProjectStats(d, p)));
resolver.define('saveSettings', handle((d, p) => svc.saveSettings(d, p)));
resolver.define('scanStep', handle((d, p) => svc.scanStep(d, p)));
resolver.define('riskCut', handle((d, p) => svc.riskCutStep(d, p)));
resolver.define('sampleStart', handle((d, p, actor) => svc.sampleStart(d, p, actor)));
resolver.define('sampleStep', handle((d, p) => svc.sampleStep(d, p)));

/** avi:jira:updated:issue and avi:jira:commented:issue. */
export async function onIssueEvent(event) {
  try {
    const d = deps();
    const r = event.eventType === 'avi:jira:commented:issue' ? await svc.onIssueCommented(d, event) : await svc.onIssueUpdated(d, event);
    if (!r.skipped) console.log('[boomerang] event', event.eventType, JSON.stringify(r));
  } catch (e) {
    console.error('[boomerang] event failed', event?.eventType, event?.issue?.key, e?.message);
  }
}

// Rovo actions: the inputs arrive in the payload; the answer is data plus a one-sentence summary.
const action = (name, fn) => async (payload, context) => {
  console.log(`[boomerang] rovo action ${name} called`, JSON.stringify({ ...payload, context: undefined, contextToken: undefined }));
  try {
    const r = await fn(deps(), payload || {}, context?.principal?.accountId || payload?.context?.accountId || null);
    console.log(`[boomerang] rovo action ${name} answered`, r.summary);
    return r;
  } catch (e) {
    const f = fail(e);
    return { error: f.error };
  }
};
// When the agent runs on a work item, Rovo passes it in the context; an explicit input wins.
const ctxIssue = (p) => p.issueKey || p.context?.jira?.issueKey || null;
export const actionReopenRisk = action('get-reopen-risk', (d, p) => svc.actionReopenRisk(d, { issueKey: ctxIssue(p) }));
export const actionProjectReopens = action('explain-project-reopens', (d, p) =>
  svc.actionProjectReopens(d, { projectKey: p.projectKey || p.context?.jira?.projectKey || String(ctxIssue(p) || '').split('-')[0] }),
);
export const actionGuardWorkItem = action('guard-work-item', (d, p, actor) => svc.actionGuard(d, { issueKey: ctxIssue(p) }, actor));

// Workflow validator on transitions to Done: blocks while the Boomerang guard has open checks.
export async function closeGate(args) {
  const key = args?.issue?.key;
  try {
    const v = await svc.gateVerdict(deps(), key);
    console.log('[boomerang] close-gate', key, v.result);
    return v;
  } catch (e) {
    console.error('[boomerang] close-gate failed, letting it through', key, e?.message);
    return { result: true };
  }
}
resolver.define('guardCreate', handle((d, p, actor) => svc.guardCreate(d, p, actor)));
resolver.define('guardToggle', handle((d, p, actor) => svc.guardToggle(d, p, actor)));
resolver.define('gateAttach', handle((d, p) => svc.attachGate(d, p)));
resolver.define('guardOverride', handle((d, p, actor) => svc.guardOverride(d, p, actor)));
export const handler = resolver.getDefinitions();
