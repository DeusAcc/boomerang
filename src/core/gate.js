// Close gate on a workflow: adds the Boomerang Forge validator to every transition that ends in a Done-category
// status. Input/output follow Jira's bulk workflows API (POST /rest/api/3/workflows -> /workflows/update).

export const GATE_SUFFIX = '/static/boomerang-close-gate';
export const GATE_RULE = 'forge:expression-validator';

/** The rule id (extension ARI) of our validator in a workflows/capabilities answer, or null. */
export function gateRuleId(capabilities, appId = null) {
  const r = (capabilities?.forgeRules || []).find((x) => String(x.id || '').endsWith(GATE_SUFFIX) && (!appId || String(x.id).includes(appId)));
  return r ? r.id : null;
}

/**
 * Given the workflows read answer and the rule id, the update payload that adds the validator to the transitions
 * into Done, or null when every such transition already has it. `touched` lists the transitions changed.
 */
export function withGate(read, ruleId) {
  const done = new Set((read?.statuses || []).filter((s) => s.statusCategory === 'DONE').map((s) => s.statusReference || s.id));
  const workflows = [];
  const touched = [];
  for (const w of read?.workflows || []) {
    let changed = false;
    const transitions = (w.transitions || []).map((t) => {
      if (!done.has(t.toStatusReference)) return t;
      if ((t.validators || []).some((v) => v.ruleKey === GATE_RULE && v.parameters?.key === ruleId)) return t;
      changed = true;
      touched.push(`${w.name}: ${t.name}`);
      return { ...t, validators: [...(t.validators || []), { ruleKey: GATE_RULE, parameters: { key: ruleId } }] };
    });
    if (changed) workflows.push({ id: w.id, version: w.version, description: w.description, startPointLayout: w.startPointLayout, statuses: w.statuses, transitions });
  }
  if (!workflows.length) return { payload: null, touched };
  return { payload: { statuses: read.statuses, workflows }, touched };
}

/** True when some transition into Done carries the validator. */
export function hasGate(read, ruleId) {
  return withGate(read, ruleId).payload === null && (read?.workflows || []).length > 0;
}
