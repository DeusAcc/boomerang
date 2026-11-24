// Sample project (pure data, declared as sample everywhere it shows). The service creates these work items in a
// new Jira project and moves them through real workflow transitions, so the history Boomerang reads is the real
// changelog, not invented fields. Closes run as the person who clicked; reopens run as the app ("sample QA"),
// with the comment a tester would write. One item is closed and reopened at once by the same person: a mis-click,
// which the scan must ignore.

export const SAMPLE = {
  name: 'Boomerang sample - Checkout team',
  keys: ['BOOM', 'BOOMS', 'BMRG', 'BMRS', 'BOOMX', 'BMRX', 'BOOMR', 'BMRNG'],
  components: ['Payments', 'Cart', 'Search', 'Accounts', 'Notifications'],
  epics: [
    { ref: 'E1', summary: 'Multi-currency checkout', components: ['Payments'] },
    { ref: 'E2', summary: 'Single sign-on for business customers', components: ['Accounts'] },
    { ref: 'E3', summary: 'Search relevance', components: ['Search'] },
  ],
};

// step: 'done' (close as the user), { reopen: 'comment' | null } (reopen as the app), 'misclick' (user reopens at once),
// 'progress' (leave in progress), 'todo' (leave as is).
const D = 'done';
const R = (comment = null) => ({ reopen: comment });
const item = (summary, components, steps, extra = {}) => ({ summary, components, steps, type: extra.type || 'Story', epic: extra.epic || null, labels: extra.labels || [] });

export const SAMPLE_ITEMS = [
  // Payments - the component that keeps coming back
  item('Refund amount rounding wrong for JPY', ['Payments'], [D, R('QA: a refund of 1000 JPY shows 999. There is no test with zero-decimal currencies, only EUR was tested.'), D], { epic: 'E1', labels: ['currency'], type: 'Bug' }),
  item('Currency symbol missing on invoice PDF', ['Payments'], [D, R('Only fixed on the checkout page, the invoice PDF still shows USD for every order.'), D], { epic: 'E1', labels: ['currency'], type: 'Bug' }),
  item('Tax total off by one cent for CHF', ['Payments'], [D, R('Rounding edge case not tested: 0.005 is rounded the wrong way.'), D, R('Still wrong on legacy records created before the migration: old orders have a null tax rate.'), D], { epic: 'E1', labels: ['currency'], type: 'Bug' }),
  item('Show converted price in cart summary', ['Payments', 'Cart'], [D], { epic: 'E1', labels: ['currency'] }),
  item('Partial refund for multi-currency orders', ['Payments'], [D, R(null), D], { epic: 'E1', labels: ['currency'] }),
  item('Stripe webhook retries create duplicate payments', ['Payments'], [D, R('Works on staging, but production still has the webhook secret of the old account. The config change is missing from the deploy notes.'), D], { type: 'Bug' }),
  item('Apple Pay button on Safari', ['Payments'], [D, R('Only tested on Chrome. Fails on Safari 17 and was never verified on iOS.'), D]),
  item('Payment method icons in footer', ['Payments'], [D]),
  item('Store payment provider reference on order', ['Payments'], [D]),
  item('Retry failed card payment once', ['Payments'], [D]),
  // Cart
  item('Cart badge count not updated after removing an item', ['Cart'], [D], { type: 'Bug' }),
  item('Promo code field accepts expired codes', ['Cart'], [D, R('Not what we asked: expired codes must show the expiry date, see acceptance criteria 3.'), D], { type: 'Bug' }),
  item('Save cart for later', ['Cart'], [D]),
  item('Cart page slow with 50+ items', ['Cart'], [D], { type: 'Bug' }),
  item('Address autocomplete at checkout', ['Cart'], [D]),
  item('Gift message on order', ['Cart'], [D]),
  item('Empty cart illustration', ['Cart'], [D]),
  // Search - environment drift between staging and production
  item('Search ignores accents (cafe vs café)', ['Search'], [D, R('Deployed, but the production index settings were not updated. Works on staging only.'), D], { epic: 'E3', type: 'Bug' }),
  item('Synonyms for tee and t-shirt in search', ['Search'], [D, R('The synonym file is not loaded on the prod cluster; the config was changed on staging only.'), D], { epic: 'E3' }),
  item('Search results pagination off by one', ['Search'], [D, R('Regression: since the fix, the last page is empty again for filtered results.'), D], { epic: 'E3', type: 'Bug' }),
  item('Typo tolerance for brand names in search', ['Search'], [D], { epic: 'E3' }),
  item('Search filters keep state on back button', ['Search'], [D]),
  item('Highlight matched words in search results', ['Search'], [D], { epic: 'E3' }),
  // Accounts - the SSO epic was specified loosely
  item('SSO login with Okta', ['Accounts'], [D, R('Misunderstood requirement: we need SP-initiated login too, the spec asks for both flows.'), D], { epic: 'E2', labels: ['sso'] }),
  item('Just-in-time user provisioning on first SSO login', ['Accounts'], [D, R('Product owner: new users should land in the Viewer group. Acceptance criteria not met.'), D], { epic: 'E2', labels: ['sso'] }),
  item('Session timeout setting', ['Accounts'], [D, R('Broke remember-me: users are logged out after 15 minutes since the change. It used to work.'), D]),
  item('Password reset link expires too fast', ['Accounts'], [D], { type: 'Bug' }),
  item('Show last login time on profile', ['Accounts'], [D]),
  item('Two-step verification by app', ['Accounts'], [D]),
  // Notifications
  item('Order shipped email', ['Notifications'], [D]),
  item('SMS opt-out keyword', ['Notifications'], [D, R('Fails for phone numbers with spaces and special characters coming from the imported CSV data.'), D]),
  item('Back-in-stock push notification', ['Notifications'], [D]),
  item('Email template footer links', ['Notifications'], ['misclick', D]),
  item('Unsubscribe page copy', ['Notifications'], [D]),
  item('Order confirmation email shows delivery window', ['Notifications'], [D]),
  item('Notification preferences page', ['Notifications', 'Accounts'], [D]),
  // Open work: what the panel is for
  item('Refund rounding for KRW and other zero-decimal currencies', ['Payments'], ['progress'], { epic: 'E1', labels: ['currency'], type: 'Bug' }),
  item('Search: index product tags', ['Search'], ['progress'], { epic: 'E3' }),
  item('SSO: SCIM deprovisioning of users', ['Accounts'], ['todo'], { epic: 'E2', labels: ['sso'] }),
  item('Cart: show delivery estimate', ['Cart'], ['todo']),
];

/** Description shown on every sample item, so nobody mistakes it for real work. */
export const SAMPLE_NOTE = 'Sample data created by Boomerang to demonstrate reopen analysis. The status history was produced by real workflow transitions; reopen comments were written by the sample QA (the app).';

/** First project key of the list that is not taken. */
export function pickKey(taken, keys = SAMPLE.keys) {
  const t = new Set((taken || []).map((k) => String(k).toUpperCase()));
  return keys.find((k) => !t.has(k)) || null;
}

/** Splits work into batches the UI can run one resolver call at a time. */
export function batches(n, size) {
  const out = [];
  for (let i = 0; i < n; i += size) out.push([i, Math.min(n, i + size)]);
  return out;
}
