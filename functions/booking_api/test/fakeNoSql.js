// In-memory stand-in for ONE Catalyst NoSQL table, behaving like the live service as measured with a
// temporary probe function: per-item statuses (Success / CriteriaMismatch / ConditionMismatch) instead of errors,
// a plain insert overwrites, a missing item reads back as an empty response, queries page by sk.
const tick = () => new Promise((r) => setImmediate(r));

function createFakeNoSqlTable({ pageSize = 7 } = {}) {
  const parts = new Map(); // pk -> Map(sk -> typed item)
  const part = (pk) => { if (!parts.has(pk)) parts.set(pk, new Map()); return parts.get(pk); };
  const S = (v) => (v && typeof v === 'object' && 'S' in v ? v.S : v);
  const plain = (x) => (x && typeof x.toJSON === 'function' ? x.toJSON() : x);
  const resp = (data) => ({ ...data, toString: () => JSON.stringify(data) });
  let requests = 0;

  return {
    get requests() { return requests; },
    parts,
    async insertItems(...values) {
      requests += 1;
      await tick();
      const create = values.map(({ item, condition }) => {
        const it = plain(item);
        const p = part(S(it.pk));
        const sk = S(it.sk);
        const notExists = condition && condition.negate && condition.function && condition.function.function_name === 'attribute_exists';
        if (notExists && p.has(sk)) return { status: 'CriteriaMismatch' };
        p.set(sk, JSON.parse(JSON.stringify(it)));
        return { status: 'Success' };
      });
      return resp({ operation: 'create', create });
    },
    async fetchItem({ keys }) {
      requests += 1;
      await tick();
      const got = (Array.isArray(keys) ? keys : [keys]).map(plain)
        .map((k) => parts.get(S(k.pk)) && parts.get(S(k.pk)).get(S(k.sk)))
        .filter(Boolean).map((item) => ({ item: JSON.parse(JSON.stringify(item)) }));
      return resp(got.length ? { operation: 'read', get: got } : { size: 0, operation: 'read' });
    },
    async queryTable({ key_condition: kc, start_key: startKey }) {
      requests += 1;
      await tick();
      const pk = S(kc.value);
      const sorted = [...(parts.get(pk) || new Map()).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const from = startKey ? sorted.findIndex(([sk]) => sk > S(plain(startKey).sk)) : 0;
      const slice = from < 0 ? [] : sorted.slice(from, from + pageSize);
      const more = from >= 0 && from + pageSize < sorted.length;
      const last = slice[slice.length - 1];
      return resp({
        operation: 'read',
        get: slice.map(([, item]) => ({ item: JSON.parse(JSON.stringify(item)) })),
        ...(more && last ? { start_key: { pk: { S: pk }, sk: { S: last[0] } } } : {}),
      });
    },
    async updateItems(...values) {
      requests += 1;
      await tick();
      // Live limit (measured): one item per update request.
      if (values.length > 1) {
        const e = new Error(`The give input size ${values.length} has exceeded the maximum allowed limit of 1 for the operation UPDATE`);
        e.code = "LIMIT_REACHED";
        throw e;
      }
      const update = values.map(({ keys, update_attributes: ops }) => {
        const k = plain(keys);
        const p = parts.get(S(k.pk));
        const item = p && p.get(S(k.sk));
        if (!item) return { status: 'ConditionMismatch' };
        for (const op of ops) item[op.attribute_path[0]] = JSON.parse(JSON.stringify(op.update_value));
        return { status: 'Success' };
      });
      return resp({ operation: 'update', update });
    },
    async deleteItems(...values) {
      requests += 1;
      await tick();
      const del = values.map(({ keys }) => {
        const k = plain(keys);
        const p = parts.get(S(k.pk));
        return { status: p && p.delete(S(k.sk)) ? 'Success' : 'Success' };
      });
      return resp({ operation: 'delete', delete: del });
    },
  };
}

module.exports = { createFakeNoSqlTable };
