// Local-preview stand-in for @forge/bridge (only with BOOMERANG_LOCAL=1); never in the deployed bundle.
export const invoke = async () => ({ ok: false, error: 'no bridge' });
export const router = { navigate: async () => {}, open: async () => {} };
export const view = { getContext: async () => ({ moduleKey: 'boomerang-home', extension: {} }), theme: { enable: async () => {} } };
