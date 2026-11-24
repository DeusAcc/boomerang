import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { withGate, gateRuleId, hasGate } from '../src/core/gate.js';
import * as svc from '../src/forge/service.js';
import { memoryStore, fakeJira } from './fakes/memory.js';

// Real answer of POST /rest/api/3/workflows for the sample project (company-managed, simplified workflow).
const READ = JSON.parse(readFileSync(new URL('./fakes/workflows-booms.json', import.meta.url)));
const RULE = 'ari:cloud:ecosystem::extension/app/env/static/boomerang-close-gate';

describe('close gate on the workflow', () => {
  it('adds the validator only to the transitions into Done, once', () => {
    const { payload, touched } = withGate(READ, RULE);
    expect(touched).toEqual(['Software Simplified Workflow for Project BOOMS: Done']);
    const t = payload.workflows[0].transitions;
    expect(t.find((x) => x.name === 'Done').validators).toContainEqual({ ruleKey: 'forge:expression-validator', parameters: { key: RULE } });
    expect(t.find((x) => x.name === 'In Progress').validators).toEqual([]);
    expect(payload.workflows[0].version).toEqual(READ.workflows[0].version);
    const after = { ...READ, workflows: [{ ...READ.workflows[0], transitions: t }] };
    expect(withGate(after, RULE).payload).toBeNull();
    expect(hasGate(after, RULE)).toBe(true);
  });
  it('finds its rule among the Forge rules of the workflow', () => {
    expect(gateRuleId({ forgeRules: [{ id: 'ari:x/other/static/foo' }, { id: RULE }] })).toBe(RULE);
    expect(gateRuleId({ forgeRules: [] })).toBeNull();
  });
  it('the sample project gets the gate at creation', async () => {
    const d = { jira: fakeJira({ clock: () => new Date().toISOString() }), store: memoryStore(), now: () => new Date().toISOString() };
    d.jira.workflowRead = READ;
    const s = await svc.sampleStart(d, {}, 'u');
    const g = await svc.attachGate(d, { projectKey: s.projectKey });
    expect(g).toMatchObject({ on: true, added: ['Software Simplified Workflow for Project BOOMS: Done'] });
    expect((await d.store.get('sample')).gate.on).toBe(true);
    expect(d.jira.calls.filter((c) => c[0] === 'updateWorkflows')).toHaveLength(1);
    expect((await svc.getProjectStats(d, { projectKey: s.projectKey })).gate.on).toBe(true);
  });
  it('a project without the gate says so (the project view offers "Turn on close gate")', async () => {
    const d = { jira: fakeJira({ clock: () => new Date().toISOString() }), store: memoryStore(), now: () => new Date().toISOString() };
    expect((await svc.getProjectStats(d, { projectKey: 'OLD' })).gate).toBeNull();
  });
  it('"Turn on close gate" on another project reads that project\'s workflow, not the sample\'s', async () => {
    const d = { jira: fakeJira({ clock: () => new Date().toISOString() }), store: memoryStore(), now: () => new Date().toISOString() };
    d.jira.workflowRead = READ;
    await svc.sampleStart(d, {}, 'u');
    await d.store.set('sample', { ...(await d.store.get('sample')), projectId: '777' });
    await svc.attachGate(d, { projectKey: 'OLD' });
    expect(d.jira.calls.filter((c) => c[0] === 'projectWorkflows').map((c) => c[1])).toEqual(['1']);
    expect((await svc.getProjectStats(d, { projectKey: 'OLD' })).gate.on).toBe(true);
  });
});

import { parseChecks, fallbackChecks, checksPrompt } from '../src/core/checks.js';

describe('checks from Forge LLM', () => {
  const allowed = ['BOOMS-4', 'BOOMS-5'];
  it('keeps checks citing given keys and drops invented ones', () => {
    const answer = 'Sure: {"checks":[{"text":"Test refunds of 1000 KRW end to end, like BOOMS-4","cases":["BOOMS-4"]},' +
      '{"text":"Check the invoice PDF too","cases":["BOOMS-99"]},{"text":"Verify with QA as in BOOMS-77","cases":["BOOMS-5"]},{"text":"Do a check","cases":[]}]}';
    const r = parseChecks(answer, allowed);
    expect(r.checks).toEqual([{ text: 'Test refunds of 1000 KRW end to end, like BOOMS-4', cases: ['BOOMS-4'] }]);
    expect(r.dropped).toEqual(['invented BOOMS-99', 'invented BOOMS-77', 'no case']);
  });
  it('not JSON -> nothing kept (the caller falls back to the cause list)', () => {
    expect(parseChecks('I cannot help', allowed).checks).toEqual([]);
  });
  it('fallback checks cite the cases with the same cause', () => {
    const risk = { checklist: [{ cause: 'test', text: 'Add a test.' }], cases: [{ key: 'BOOMS-4', reasons: [{ cause: 'test' }] }, { key: 'BOOMS-5', reasons: [{ cause: 'partial' }] }] };
    expect(fallbackChecks(risk)).toEqual([{ text: 'Add a test.', cases: ['BOOMS-4'] }]);
  });
  it('the prompt carries only the given cases', () => {
    const m = checksPrompt({ key: 'BOOMS-40', summary: 'Refund rounding', components: ['Payments'] }, [{ key: 'BOOMS-4', summary: 'JPY', reopens: 1, reasons: [{ label: 'Missing test', note: 'no test with zero-decimal' }] }]);
    expect(m[1].content).toContain('BOOMS-4');
    expect(m[1].content).toContain('no test with zero-decimal');
  });
});
