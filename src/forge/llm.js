// Forge LLM adapter (runs on Atlassian; no data leaves the platform). One call: checks from reopen comments.
import { chat, list } from '@forge/llm';

let model = null;
async function pickModel() {
  if (model) return model;
  const r = await list();
  const active = (r?.models || []).filter((m) => m.status === 'active').map((m) => m.model);
  model = active.find((m) => /haiku/i.test(m)) || active.find((m) => /sonnet/i.test(m)) || active[0];
  if (!model) throw new Error('No Forge LLM model available');
  return model;
}

export const llm = {
  /** Returns the text of the first choice. */
  async complete(messages, { maxTokens = 600 } = {}) {
    const m = await pickModel();
    const r = await chat({ model: m, messages, temperature: 0.2, max_completion_tokens: maxTokens });
    const c = r?.choices?.[0]?.message?.content;
    const text = Array.isArray(c) ? c.map((p) => p.text || '').join('') : String(c || '');
    return { text, model: m, usage: r?.usage || null };
  },
};
