// Thin adapter over Jira REST. Reads for the history scan run as the app (the scan must see the whole project,
// whoever starts it); what a person sees in the panel is checked as that person first (`canSee`). The sample
// project is created as the person who clicked, so the closes in its history are theirs.

import api, { route } from '@forge/api';

async function json(res, what) {
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`${what} failed (${res.status}): ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}
const send = (method, body) => ({ method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const adf = (text) => ({ type: 'doc', version: 1, content: String(text).split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })) });
// Jira answers 429 when the sample project is built in parallel: wait as told (or a little) and retry.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function retrying(client) {
  return {
    async requestJira(path, opts) {
      for (let i = 0; ; i++) {
        const res = await client.requestJira(path, opts);
        if (res.status !== 429 || i >= 4) return res;
        await sleep(Math.min(8000, (Number(res.headers?.get?.('Retry-After')) || 0) * 1000 || 500 * 2 ** i));
      }
    },
  };
}
const who = (as) => retrying(as === 'user' ? api.asUser() : api.asApp());

export const ISSUE_FIELDS = ['summary', 'issuetype', 'components', 'labels', 'parent', 'status', 'project', 'assignee', 'created'];

export const jira = {
  async statuses() {
    return json(await who('app').requestJira(route`/rest/api/3/status`), 'List statuses');
  },
  /** One page of a JQL search (enhanced search, token paging). */
  async search(jql, nextPageToken = null, maxResults = 50, as = 'app') {
    const body = { jql, maxResults, fields: ISSUE_FIELDS, ...(nextPageToken ? { nextPageToken } : {}) };
    return json(await who(as).requestJira(route`/rest/api/3/search/jql`, send('POST', body)), 'Search work items');
  },
  /** Status changes of many work items at once: issueId -> raw change histories. */
  async statusChangelogs(issueIds) {
    const out = new Map();
    let nextPageToken;
    do {
      const body = { issueIdsOrKeys: issueIds.map(String), fieldIds: ['status'], maxResults: 1000, ...(nextPageToken ? { nextPageToken } : {}) };
      const data = await json(await who('app').requestJira(route`/rest/api/3/changelog/bulkfetch`, send('POST', body)), 'Bulk changelog');
      for (const l of data?.issueChangeLogs || []) out.set(String(l.issueId), [...(out.get(String(l.issueId)) || []), ...(l.changeHistories || [])]);
      nextPageToken = data?.nextPageToken;
    } while (nextPageToken);
    return out;
  },
  async comments(issueKey) {
    const data = await json(await who('app').requestJira(route`/rest/api/3/issue/${issueKey}/comment?maxResults=100&orderBy=created`), `Comments of ${issueKey}`);
    return data?.comments || [];
  },
  async issue(issueKey, as = 'app') {
    return json(await who(as).requestJira(route`/rest/api/3/issue/${issueKey}?fields=${ISSUE_FIELDS.join(',')}`), `Read ${issueKey}`);
  },
  /** True when the current user can browse the work item (the panel and actions answer only what the person may see). */
  async canSee(issueKey) {
    const res = await who('user').requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`);
    return res.ok;
  },
  async canBrowseProject(projectKey) {
    const res = await who('user').requestJira(route`/rest/api/3/project/${projectKey}`);
    return res.ok;
  },
  async setProperty(issueKey, value) {
    return json(await who('app').requestJira(route`/rest/api/3/issue/${issueKey}/properties/boomerang`, send('PUT', value)), `Property on ${issueKey}`);
  },
  /** Read-modify-write of the `boomerang` property, so reopen fields and guard fields do not erase each other. */
  async mergeProperty(issueKey, patch) {
    const res = await who('app').requestJira(route`/rest/api/3/issue/${issueKey}/properties/boomerang`);
    const old = res.ok ? (await res.json())?.value || {} : {};
    return this.setProperty(issueKey, { ...old, ...patch });
  },
  async projects() {
    const data = await json(await who('user').requestJira(route`/rest/api/3/project/search?maxResults=100&orderBy=name`), 'List projects');
    return (data?.values || []).map((p) => ({ key: p.key, name: p.name, type: p.projectTypeKey, avatar: p.avatarUrls?.['24x24'] || null }));
  },
  async allProjectKeys() {
    const data = await json(await who('app').requestJira(route`/rest/api/3/project/search?maxResults=100`), 'List projects');
    return (data?.values || []).map((p) => p.key);
  },
  async myself() {
    return json(await who('user').requestJira(route`/rest/api/3/myself`), 'Myself');
  },
  async isAdmin() {
    const data = await json(await who('user').requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`), 'Permissions');
    return !!data?.permissions?.ADMINISTER?.havePermission;
  },
  // ---- sample project (as the person who clicked) ----
  async createProject({ key, name, leadAccountId }) {
    const body = { key, name, leadAccountId, projectTypeKey: 'software', projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-scrum-classic', description: 'Sample data created by Boomerang.' };
    return json(await who('user').requestJira(route`/rest/api/3/project`, send('POST', body)), 'Create project');
  },
  async createComponent(projectKey, name) {
    return json(await who('user').requestJira(route`/rest/api/3/component`, send('POST', { project: projectKey, name })), `Component ${name}`);
  },
  async createIssue(fields) {
    return json(await who('user').requestJira(route`/rest/api/3/issue`, send('POST', { fields: { ...fields, description: fields.description ? adf(fields.description) : undefined } })), 'Create work item');
  },
  /** Moves a work item to the first status of the given category; `as` = 'user' or 'app'. */
  async moveTo(issueKey, category, as = 'user') {
    const data = await json(await who(as).requestJira(route`/rest/api/3/issue/${issueKey}/transitions`), `Transitions of ${issueKey}`);
    const t = (data?.transitions || []).find((x) => x.to?.statusCategory?.key === category);
    if (!t) throw new Error(`No transition to a ${category} status on ${issueKey}`);
    await json(await who(as).requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, send('POST', { transition: { id: t.id } })), `Transition ${issueKey}`);
    return t.to.name;
  },
  // ---- close gate on the project workflow (as the admin who asked) ----
  async projectWorkflows(projectId) {
    const sch = await json(await who('user').requestJira(route`/rest/api/3/workflowscheme/project?projectId=${projectId}`), 'Workflow scheme');
    const ws = sch?.values?.[0]?.workflowScheme;
    if (!ws) return null;
    const names = [...new Set([ws.defaultWorkflow, ...Object.values(ws.issueTypeMappings || {})].filter(Boolean))];
    return json(await who('user').requestJira(route`/rest/api/3/workflows`, send('POST', { workflowNames: names })), 'Read workflows');
  },
  async workflowCapabilities(workflowId) {
    return json(await who('user').requestJira(route`/rest/api/3/workflows/capabilities?workflowId=${workflowId}`), 'Workflow capabilities');
  },
  async updateWorkflows(payload) {
    return json(await who('user').requestJira(route`/rest/api/3/workflows/update`, send('POST', payload)), 'Update workflows');
  },
  async project(projectKey) {
    return json(await who('user').requestJira(route`/rest/api/3/project/${projectKey}`), `Project ${projectKey}`);
  },
  async addComment(issueKey, text, as = 'app') {
    return json(await who(as).requestJira(route`/rest/api/3/issue/${issueKey}/comment`, send('POST', { body: adf(text) })), `Comment on ${issueKey}`);
  },
};
