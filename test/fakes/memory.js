// In-memory stand-ins for the KVS store and the Jira adapter, with a tiny workflow (To Do / In Progress / Done).
export function memoryStore() {
  const m = new Map();
  return {
    m,
    get: async (k) => structuredClone(m.get(k)),
    set: async (k, v) => void m.set(k, structuredClone(v)),
    delete: async (k) => void m.delete(k),
    list: async (p) => [...m.entries()].filter(([k]) => k.startsWith(p)).sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => structuredClone(v)),
  };
}

const STATUSES = [
  { id: '1', name: 'To Do', statusCategory: { key: 'new' } },
  { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
  { id: '10001', name: 'Done', statusCategory: { key: 'done' } },
];
const CAT_STATUS = { new: STATUSES[0], indeterminate: STATUSES[1], done: STATUSES[2] };

export function fakeJira({ me = 'user-1', app = 'app-1', clock }) {
  const issues = new Map(); // key -> { id, key, fields, histories, comments, property }
  const projects = new Map([['OLD', { key: 'OLD', name: 'Old' }]]);
  const components = [];
  let seq = 10000;
  let hid = 1;
  const actor = (as) => (as === 'app' ? app : me);
  const byKey = (k) => { const i = issues.get(k) || [...issues.values()].find((x) => x.id === String(k)); if (!i) { const e = new Error('404'); e.status = 404; throw e; } return i; };
  const view = (i) => ({ id: i.id, key: i.key, fields: i.fields });
  const j = {
    issues, projects, components, hidden: new Set(), calls: [],
    async statuses() { return STATUSES; },
    async search(jql, token = null, max = 50) {
      const key = jql.match(/project = "([^"]+)"/)[1];
      const all = [...issues.values()].filter((i) => i.fields.project.key === key);
      const start = Number(token || 0);
      const page = all.slice(start, start + max);
      return { issues: page.map(view), nextPageToken: start + max < all.length ? String(start + max) : undefined };
    },
    async statusChangelogs(ids) {
      const out = new Map();
      for (const i of issues.values()) if (ids.includes(i.id)) out.set(i.id, i.histories.map((h) => ({ ...h, created: Date.parse(h.created) })));
      return out;
    },
    async comments(k) { return byKey(k).comments; },
    async issue(k) { return view(byKey(k)); },
    async canSee(k) { return issues.has(k) && !j.hidden.has(k); },
    async canBrowseProject(k) { return projects.has(k); },
    async setProperty(k, v) { byKey(k).property = v; },
    async mergeProperty(k, v) { byKey(k).property = { ...(byKey(k).property || {}), ...v }; },
    async projects() { return [...projects.values()]; },
    async allProjectKeys() { return [...projects.keys()]; },
    async myself() { return { accountId: me }; },
    async isAdmin() { return true; },
    async createProject({ key, name }) { projects.set(key, { key, name }); return { key, id: '1' }; },
    workflowRead: null,
    async projectWorkflows(id) { j.calls.push(['projectWorkflows', id]); return JSON.parse(JSON.stringify(j.workflowRead)); },
    async workflowCapabilities() { return { forgeRules: [{ ruleKey: 'forge:expression-validator', id: 'ari:cloud:ecosystem::extension/app/env/static/boomerang-close-gate' }] }; },
    async updateWorkflows(p) { j.calls.push(['updateWorkflows', p]); },
    async project(k) { return { key: k, id: '1' }; },
    async createComponent(p, name) { components.push({ p, name }); return { name }; },
    async createIssue(f) {
      const id = String(seq++);
      const key = `${f.project.key}-${issues.size + 1}`;
      const parent = f.parent ? byKey(f.parent.key) : null;
      issues.set(key, {
        id, key, histories: [], comments: [], property: null,
        fields: { summary: f.summary, issuetype: { name: f.issuetype.name }, components: (f.components || []).map((c) => ({ name: c.name })), labels: f.labels || [], project: { key: f.project.key }, status: STATUSES[0], parent: parent ? { key: parent.key, fields: { summary: parent.fields.summary, issuetype: { name: 'Epic', hierarchyLevel: 1 } } } : undefined },
      });
      return { id, key };
    },
    async moveTo(k, cat, as = 'user') {
      const i = byKey(k);
      const to = CAT_STATUS[cat];
      const from = i.fields.status;
      i.histories.push({ id: String(hid++), created: clock(), author: { accountId: actor(as) }, items: [{ field: 'status', fieldId: 'status', from: from.id, fromString: from.name, to: to.id, toString: to.name }] });
      i.fields.status = to;
      j.calls.push(['move', k, cat, as]);
      return to.name;
    },
    async addComment(k, text, as = 'app') {
      byKey(k).comments.push({ id: String(hid++), created: clock(), author: { accountId: actor(as) }, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } });
    },
  };
  return j;
}
