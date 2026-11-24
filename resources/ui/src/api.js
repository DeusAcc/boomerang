// Resolver calls. Every backend answer is { ok, data } or { ok: false, error, code }.
import { invoke, router } from '@forge/bridge';

export async function call(name, payload = {}) {
  const res = await invoke(name, payload);
  if (res && res.ok === true) return res.data;
  const err = new Error(res?.error || 'Something went wrong');
  err.code = res?.code;
  throw err;
}

/** Opens a work item in the Jira page that hosts the app (not inside the iframe). */
export const openIssue = (key, e) => {
  e?.preventDefault();
  router.navigate(`/browse/${key}`).catch(() => router.open(`/browse/${key}`));
};
export const openProjectPage = (projectKey) => router.navigate(`/jira/software/c/projects/${projectKey}/summary`).catch(() => {});

/** Scans the whole project, one page per resolver call; onProgress gets the scan meta. Then the project's risk cut. */
export async function scanProject(projectKey, onProgress) {
  let r = await call('scanStep', { projectKey });
  onProgress?.(r.meta);
  while (!r.done) {
    r = await call('scanStep', { projectKey, cursor: r.cursor });
    onProgress?.(r.meta);
  }
  await call('riskCut', { projectKey }).catch(() => {}); // without a cut the fixed rule applies
  return r.meta;
}
