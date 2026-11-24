// Reopen detection from a work item's status history (pure). A reopen is a status change from a status in the
// "done" category to one that is not done. Changes inside the done category (Done -> Closed) are not reopens.
// A bounce by the same person within a few minutes of closing (a mis-click undone) is not a real reopen.

export const DEFAULT_MISCLICK_MINUTES = 5;

const toIso = (v) => {
  if (v === null || v === undefined) return null;
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/**
 * Normalizes a changelog history from any Jira source to { id, at, by, items: [{ field, from, to, fromString, toString }] }.
 * Sources: GET /issue/{key}/changelog (values), POST /changelog/bulkfetch (changeHistories, created as epoch ms),
 * the avi:jira:updated:issue event (changelog: { id, items }, with the time taken from the event).
 */
export function normalizeHistory(h, fallbackAt = null) {
  return {
    id: String(h.id ?? ''),
    at: toIso(h.created ?? fallbackAt),
    by: h.author?.accountId || h.authorAccountId || null,
    items: (h.items || []).map((i) => ({
      field: i.fieldId || i.field,
      from: i.from ?? null,
      to: i.to ?? null,
      fromString: i.fromString ?? null,
      toString: i.toString ?? null,
    })),
  };
}

/** Status-category lookup built from GET /rest/api/3/status: id -> 'new' | 'indeterminate' | 'done'. Names are a fallback. */
export function categoryLookup(statuses) {
  const byId = new Map();
  const byName = new Map();
  for (const s of statuses || []) {
    const cat = s.statusCategory?.key || s.category || null;
    if (!cat) continue;
    if (s.id !== undefined) byId.set(String(s.id), cat);
    if (s.name) byName.set(String(s.name).toLowerCase(), cat);
  }
  return (id, name) => byId.get(String(id)) || (name ? byName.get(String(name).toLowerCase()) : undefined);
}

const DAY = 86400000;
const days = (a, b) => Math.round(((Date.parse(b) - Date.parse(a)) / DAY) * 100) / 100;

/**
 * Walks the status history in time order and returns:
 *   closes:  [{ at, by, status }]                       every move into the done category
 *   reopens: [{ id, at, by, from, to, closedAt, closedBy, daysClosed, reclosedAt, reworkDays }]
 *   ignored: [{ ...reopen, why: 'misclick' }]           bounces undone by the closer within `misclickMinutes`
 */
export function detectReopens(histories, categoryOf, { misclickMinutes = DEFAULT_MISCLICK_MINUTES } = {}) {
  const hs = histories.map((h) => (h.items && h.at !== undefined ? h : normalizeHistory(h))).filter((h) => h.at);
  hs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
  const closes = [];
  const reopens = [];
  const ignored = [];
  let lastClose = null;
  let open = null; // the reopen waiting for the next close
  for (const h of hs) {
    for (const it of h.items) {
      if (it.field !== 'status') continue;
      const from = categoryOf(it.from, it.fromString);
      const to = categoryOf(it.to, it.toString);
      if (!from || !to) continue;
      if (to === 'done' && from !== 'done') {
        lastClose = { at: h.at, by: h.by, status: it.toString };
        closes.push(lastClose);
        if (open) {
          open.reclosedAt = h.at;
          open.reworkDays = days(open.at, h.at);
          open = null;
        }
      } else if (from === 'done' && to !== 'done') {
        const r = {
          id: h.id,
          at: h.at,
          by: h.by,
          from: it.fromString,
          to: it.toString,
          closedAt: lastClose?.at || null,
          closedBy: lastClose?.by || null,
          daysClosed: lastClose ? days(lastClose.at, h.at) : null,
          reclosedAt: null,
          reworkDays: null,
        };
        const quick = lastClose && Date.parse(h.at) - Date.parse(lastClose.at) <= misclickMinutes * 60000;
        if (quick && r.by && r.by === r.closedBy) {
          ignored.push({ ...r, why: 'misclick' });
          closes.pop(); // the close that was undone does not count as a close either
          lastClose = closes[closes.length - 1] || null;
          continue;
        }
        reopens.push(r);
        open = r;
      }
    }
  }
  return { closes, reopens, ignored };
}

/** True when an issue-updated event's changelog contains a done -> not-done status change. */
export function eventReopen(changelog, categoryOf) {
  for (const it of changelog?.items || []) {
    if ((it.fieldId || it.field) !== 'status') continue;
    if (categoryOf(it.from, it.fromString) === 'done' && categoryOf(it.to, it.toString) !== 'done' && categoryOf(it.to, it.toString)) return true;
  }
  return false;
}
