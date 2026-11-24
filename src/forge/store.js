// Key-value storage over Forge KVS. Keys: item:<PROJECT>:<issueId> (one record per closed work item),
// scan:<PROJECT> (scan progress), settings:<PROJECT>, sample (last sample project).
import kvs, { WhereConditions } from '@forge/kvs';

export const store = {
  get: (key) => kvs.get(key),
  set: (key, value) => kvs.set(key, value),
  delete: (key) => kvs.delete(key),
  /** All values whose key starts with `prefix` (pages of 100). */
  async list(prefix) {
    const out = [];
    let cursor;
    do {
      let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
      if (cursor) q = q.cursor(cursor);
      const page = await q.getMany();
      for (const r of page.results) out.push(r.value);
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  },
};
