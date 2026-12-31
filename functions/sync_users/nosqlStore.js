// Runs the app's Data Store calls (table().insertRow/updateRow/deleteRow, ZCQL SELECTs) on ONE
// Catalyst NoSQL table (partition key "pk", sort key "sk"), so the services stay unchanged.
//
// Layout (every value is the row's ROWID as sort key, so ORDER BY ROWID is the natural order):
//   <Table>#all            small tables: every row (Rooms, OrgUsers, Holidays, Settings)
//   <Table>#id             bigger tables: every row, for lookups by ROWID and full scans
//   <Table>#m<YYYY-MM>     copy filed by month of a date column (Bookings, participants, audit)
//   <Table>#b<bookingId>   copy filed by booking (participants, slot locks)
//   <Table>#s<status>      copy filed by status (notification outbox)
//   <Table>#u#<column>     one item per unique value (sk = value) -> its ROWID. Claimed with a
//                          conditional insert, which is the double-booking lock.
//   <Table>#parts          the month partitions that exist (for open-ended date ranges)
// Writes report CriteriaMismatch / ConditionMismatch instead of throwing; every write is checked.
// This file is identical in booking_api/lib, notifier, sync_users and scheduled_reports.

const month = (v) => String(v || '').slice(0, 7);
const TABLES = {
  Rooms: { unique: ['name'] },
  OrgUsers: { unique: ['email'] },
  Holidays: { unique: ['holiday_date'] },
  Settings: { unique: ['setting_key'] },
  UserZohoTokens: { unique: ['user_email'] },
  Bookings: { parts: (r) => [`m${month(r.start_time)}`], dateCol: 'start_time' },
  BookingParticipants: { parts: (r) => [`b${r.booking_id}`, `m${month(r.start_time)}`], dateCol: 'start_time', byBooking: true },
  BookingSlots: { parts: (r) => [`b${r.booking_id}`], unique: ['slot_key'], byBooking: true },
  NotificationOutbox: { parts: (r) => [`s${r.status}`], byStatus: true },
  AuditLog: { parts: (r) => [`m${month(r.at)}`], dateCol: 'at' },
};
const cfgOf = (t) => TABLES[t] || {};
const single = (t) => !cfgOf(t).parts;

// ---- values ----
function enc(v) {
  if (v === null || v === undefined) return { NULL: true };
  if (typeof v === 'boolean') return { BOOL: v };
  if (typeof v === 'number') return { N: String(v) };
  if (typeof v === 'bigint') return { S: String(v) };
  if (typeof v === 'object') return { S: JSON.stringify(v) };
  return { S: String(v) };
}
function dec(v) {
  if (!v || typeof v !== 'object') return v;
  if ('S' in v) return v.S;
  if ('N' in v) return Number(v.N);
  if ('BOOL' in v) return v.BOOL === true || v.BOOL === 'true';
  if ('NULL' in v) return null;
  if ('L' in v) return v.L.map(dec);
  if ('M' in v) return Object.fromEntries(Object.entries(v.M).map(([k, x]) => [k, dec(x)]));
  return v;
}
const itemOf = (pk, sk, row) => {
  const out = { pk: { S: pk }, sk: { S: sk } };
  for (const [k, v] of Object.entries(row)) if (k !== 'pk' && k !== 'sk') out[k] = enc(v);
  return out;
};
const rowOf = (item) => {
  const row = {};
  for (const [k, v] of Object.entries(item || {})) if (k !== 'pk' && k !== 'sk') row[k] = dec(v);
  return row;
};
const keyOf = (pk, sk) => ({ pk: { S: pk }, sk: { S: String(sk) } });
const NOT_EXISTS = { function: { function_name: 'attribute_exists', args: [{ attribute_path: ['pk'] }] }, negate: true };

// ---- ZCQL subset: SELECT cols FROM T [WHERE a AND b ...] [ORDER BY ROWID] [LIMIT n] ----
// Splits on a separator only when it is outside a quoted value.
const outsideQuotes = (sep) => new RegExp(`${sep}(?=(?:[^']*'[^']*')*[^']*$)`, 'i');
const AND = outsideQuotes('\\s+AND\\s+');
const COMMA = outsideQuotes(',');
function parseValue(raw) {
  const v = raw.trim();
  if (/^'.*'$/s.test(v)) return v.slice(1, -1);
  if (v === 'true' || v === 'false') return v === 'true';
  if (/^-?\d+$/.test(v)) return v.length > 15 ? v : Number(v);
  const n = Number(v);
  if (!v || Number.isNaN(n)) throw new Error(`Unsupported value: ${v}`);
  return n;
}
function parseSelect(sql) {
  const m = /^SELECT\s+(.+?)\s+FROM\s+(\w+)(?:\s+WHERE\s+(.+?))?(?:\s+ORDER BY ROWID)?(?:\s+LIMIT\s+(\d+))?\s*$/is.exec(sql.trim());
  if (!m) throw new Error(`Unsupported query: ${sql}`);
  const [, cols, table, where, limit] = m;
  const conds = (where ? where.split(AND) : []).map((c) => {
    const inM = /^(\w+)\s+IN\s*\((.*)\)$/is.exec(c.trim());
    if (inM) return { col: inM[1], op: 'IN', value: inM[2].split(COMMA).map((x) => String(parseValue(x))) };
    const cm = /^(\w+)\s*(>=|<=|=|>|<)\s*(.+)$/s.exec(c.trim());
    if (!cm) throw new Error(`Unsupported condition: ${c}`);
    return { col: cm[1], op: cm[2], value: parseValue(cm[3]) };
  });
  return { cols: cols.trim() === '*' ? null : cols.split(',').map((c) => c.trim()), table, conds, limit: limit ? Number(limit) : null };
}
const isInt = (x) => /^-?\d+$/.test(String(x));
function compare(a, b) {
  if (isInt(a) && isInt(b)) { const x = BigInt(String(a)); const y = BigInt(String(b)); return x < y ? -1 : x > y ? 1 : 0; }
  if (typeof b === 'number') { const x = Number(a); return x < b ? -1 : x > b ? 1 : 0; }
  const x = String(a); const y = String(b); return x < y ? -1 : x > y ? 1 : 0;
}
function matches(row, c) {
  const v = row[c.col];
  if (c.op === 'IN') return v !== null && v !== undefined && c.value.includes(String(v));
  if (typeof c.value === 'boolean') {
    const b = v === true || v === 'true';
    return c.op === '=' ? b === c.value : false;
  }
  if (v === null || v === undefined) return false;
  const r = compare(v, c.value);
  return { '=': r === 0, '>': r > 0, '>=': r >= 0, '<': r < 0, '<=': r <= 0 }[c.op];
}

const IST_MS = 330 * 60000;
const stamp = () => new Date(Date.now() + IST_MS).toISOString().slice(0, 19).replace('T', ' ');
// Strictly increasing 18-digit ids (time in ms + 5 digits), so ROWID order is creation order.
// The random start keeps two function instances writing in the same millisecond apart.
let lastId = 0n;
const newId = () => {
  const base = BigInt(Date.now()) * 100000n + BigInt(Math.floor(Math.random() * 1000)) * 100n;
  lastId = base > lastId ? base : lastId + 1n;
  return String(lastId);
};

function duplicateError(col) {
  const e = new Error(`Duplicate value for ${col}. Please give a different value`);
  e.code = 'DUPLICATE_VALUE';
  return e;
}
const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// Under bursts Catalyst answers "Concurrency limit reached" (429) or a 5xx; those are retried with backoff.
const BUSY = /too_many_requests|concurrency limit|\b429\b|internal_server_error|\b50[234]\b|econnreset|etimedout|socket hang up/i;
const isBusy = (e) => BUSY.test(`${e && e.code} ${e && e.statusCode} ${e && e.message}`);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function createStore(rawTable) {
  const knownParts = new Set();
  // Every call is retried while Catalyst is busy. `retried` tells a conditional write that an earlier
  // attempt may have landed without its reply, so a CriteriaMismatch could be its own item.
  async function send(method, ...args) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const res = await rawTable[method](...args);
        return Object.assign(res, { retried: attempt > 0 });
      } catch (e) {
        if (!isBusy(e) || attempt >= 5) throw e;
        await pause(60 * 2 ** attempt + Math.floor(Math.random() * 60));
      }
    }
  }
  const nosqlTable = Object.fromEntries(['insertItems', 'queryTable', 'fetchItem', 'updateItems', 'deleteItems']
    .map((m) => [m, (...args) => send(m, ...args)]));
  const statusesOf = (res) => {
    const d = JSON.parse(res.toString());
    return (d[d.operation] || []).map((x) => x.status);
  };
  const allOk = (res, what) => {
    const bad = statusesOf(res).filter((s) => s !== 'Success');
    if (bad.length) throw new Error(`NoSQL ${what} not applied: ${bad.join(', ')}`);
  };
  async function insertPlain(items) {
    for (const part of chunks(items, 25)) {
      if (part.length) allOk(await nosqlTable.insertItems(...part.map((item) => ({ item }))), 'insert');
    }
  }
  async function remove(keys) {
    for (const part of chunks(keys, 25)) if (part.length) await nosqlTable.deleteItems(...part.map((k) => ({ keys: k })));
  }
  async function queryPart(pk) {
    const rows = [];
    let start;
    for (let i = 0; i < 1000; i += 1) {
      const res = await nosqlTable.queryTable({
        key_condition: { attribute: ['pk'], operator: 'equals', value: { S: pk } },
        consistent_read: true,
        ...(start ? { start_key: start } : {}),
      });
      const d = JSON.parse(res.toString());
      rows.push(...(d.get || []).map((x) => rowOf(x.item)));
      start = d.start_key && Object.keys(d.start_key).length ? d.start_key : null;
      if (!start) break;
    }
    return rows;
  }
  async function fetchOne(pk, sk) {
    const d = JSON.parse((await nosqlTable.fetchItem({ keys: [keyOf(pk, sk)], consistent_read: true })).toString());
    const got = (d.get || [])[0];
    return got ? rowOf(got.item) : null;
  }
  const idPk = (t) => (single(t) ? `${t}#all` : `${t}#id`);
  const getById = (t, id) => fetchOne(idPk(t), String(id));
  const copiesOf = (t, row) => (single(t) ? [`${t}#all`] : [`${t}#id`, ...cfgOf(t).parts(row).map((p) => `${t}#${p}`)]);

  async function register(t, row) {
    if (!cfgOf(t).dateCol) return;
    const parts = cfgOf(t).parts(row).filter((p) => p.startsWith('m'));
    const fresh = parts.filter((p) => !knownParts.has(`${t}#${p}`));
    if (!fresh.length) return;
    await insertPlain(fresh.map((p) => itemOf(`${t}#parts`, p, {})));
    fresh.forEach((p) => knownParts.add(`${t}#${p}`));
  }

  // Claim each unique value; if any is taken, release what was claimed and refuse the write.
  async function claim(t, row, cols, rowid) {
    const claimed = [];
    for (const col of cols) {
      const v = row[col];
      if (v === null || v === undefined || v === '') continue;
      const res = await nosqlTable.insertItems({ item: itemOf(`${t}#u#${col}`, String(v), { rowid: String(rowid) }), condition: NOT_EXISTS });
      const mine = statusesOf(res)[0] === 'Success'
        || (res.retried && String((await fetchOne(`${t}#u#${col}`, String(v)) || {}).rowid) === String(rowid));
      if (!mine) {
        await remove(claimed.map(([c, val]) => keyOf(`${t}#u#${c}`, val)));
        throw duplicateError(col);
      }
      claimed.push([col, String(v)]);
    }
    return claimed;
  }

  async function insertRow(t, data) {
    const now = stamp();
    let row;
    // Claim the id first with a conditional insert of the main copy: another instance that picked
    // the same id in the same millisecond gets CriteriaMismatch and simply tries the next id.
    for (let attempt = 0; ; attempt += 1) {
      const rowid = newId();
      row = { ...data, ROWID: rowid, CREATEDTIME: now, MODIFIEDTIME: now };
      const res = await nosqlTable.insertItems({ item: itemOf(copiesOf(t, row)[0], rowid, row), condition: NOT_EXISTS });
      if (statusesOf(res)[0] === 'Success') break;
      if (res.retried) {
        const there = await fetchOne(copiesOf(t, row)[0], rowid);
        if (there && JSON.stringify(there) === JSON.stringify(rowOf(itemOf(copiesOf(t, row)[0], rowid, row)))) break;
      }
      if (attempt >= 5) throw new Error(`${t}: could not allocate a row id`);
    }
    const rowid = row.ROWID;
    let claimed = [];
    try {
      claimed = await claim(t, row, cfgOf(t).unique || [], rowid);
      await register(t, row);
      await insertPlain(copiesOf(t, row).slice(1).map((pk) => itemOf(pk, rowid, row)));
    } catch (e) {
      await remove([keyOf(copiesOf(t, row)[0], rowid), ...claimed.map(([c, v]) => keyOf(`${t}#u#${c}`, v))]);
      throw e;
    }
    return { ...row };
  }

  async function updateRow(t, patch) {
    const id = String(patch.ROWID || '');
    const old = await getById(t, id);
    if (!old) throw new Error(`${t}: no row ${id}`);
    const changes = { ...patch, ROWID: id, MODIFIEDTIME: stamp() };
    const row = { ...old, ...changes };
    const uniq = (cfgOf(t).unique || []).filter((c) => c in patch && String(old[c]) !== String(row[c]));
    await claim(t, row, uniq, id);
    await register(t, row);
    const before = copiesOf(t, old);
    const after = copiesOf(t, row);
    const stay = after.filter((pk) => before.includes(pk));
    // Unchanged places: update only the changed attributes (keeps concurrent edits of other columns).
    const ops = Object.entries(changes).filter(([k]) => k !== 'ROWID').map(([k, v]) => ({
      operation_type: 'PUT', attribute_path: [k], update_value: enc(v),
    }));
    // Catalyst NoSQL accepts one item per update request (measured live), so update each copy on its own.
    await Promise.all(stay.map(async (pk) => allOk(await nosqlTable.updateItems({ keys: keyOf(pk, id), update_attributes: ops }), 'update')));
    await insertPlain(after.filter((pk) => !before.includes(pk)).map((pk) => itemOf(pk, id, row)));
    await remove(before.filter((pk) => !after.includes(pk)).map((pk) => keyOf(pk, id)));
    await remove(uniq.map((c) => keyOf(`${t}#u#${c}`, String(old[c]))).filter((k) => k.sk.S && k.sk.S !== 'null' && k.sk.S !== 'undefined'));
    return { ...row };
  }

  async function deleteRow(t, id) {
    const old = await getById(t, id);
    if (!old) return true;
    await remove(copiesOf(t, old).map((pk) => keyOf(pk, String(id))));
    await remove((cfgOf(t).unique || []).filter((c) => old[c] !== null && old[c] !== undefined && old[c] !== '')
      .map((c) => keyOf(`${t}#u#${c}`, String(old[c]))));
    return true;
  }

  // Pick the narrowest place to read from, then apply the full WHERE in memory.
  async function candidates(t, conds) {
    const cfg = cfgOf(t);
    const eq = (col) => conds.find((c) => c.col === col && c.op === '=');
    const idEq = eq('ROWID');
    if (idEq) return [await getById(t, idEq.value)].filter(Boolean);
    const idIn = conds.find((c) => c.col === 'ROWID' && c.op === 'IN');
    if (idIn) return (await Promise.all(idIn.value.map((v) => getById(t, v)))).filter(Boolean);
    for (const col of cfg.unique || []) {
      const c = eq(col);
      if (c && !single(t)) {
        const ref = await fetchOne(`${t}#u#${col}`, String(c.value));
        return ref ? [await getById(t, ref.rowid)].filter(Boolean) : [];
      }
    }
    if (single(t)) return queryPart(`${t}#all`);
    if (cfg.byBooking && eq('booking_id')) return queryPart(`${t}#b${eq('booking_id').value}`);
    if (cfg.byStatus && eq('status')) return queryPart(`${t}#s${eq('status').value}`);
    if (cfg.dateCol) {
      const on = conds.filter((c) => c.col === cfg.dateCol && c.op !== 'IN');
      const lo = on.filter((c) => ['>', '>=', '='].includes(c.op)).map((c) => month(c.value)).sort().pop();
      const hi = on.filter((c) => ['<', '<=', '='].includes(c.op)).map((c) => month(c.value)).sort()[0];
      if (lo || hi) {
        let months;
        if (lo && hi) {
          months = [];
          for (let m = lo; m <= hi; m = nextMonth(m)) months.push(m);
        } else {
          months = (await registered(t)).filter((m) => (!lo || m >= lo) && (!hi || m <= hi));
        }
        const lists = await Promise.all(months.map((m) => queryPart(`${t}#m${m}`)));
        return lists.flat();
      }
    }
    return queryPart(`${t}#id`);
  }
  async function registered(t) {
    const res = await nosqlTable.queryTable({ key_condition: { attribute: ['pk'], operator: 'equals', value: { S: `${t}#parts` } }, consistent_read: true });
    const d = JSON.parse(res.toString());
    return (d.get || []).map((x) => String(dec(x.item.sk)).slice(1));
  }

  async function select(sql) {
    const q = parseSelect(sql);
    let rows = (await candidates(q.table, q.conds)).filter((r) => q.conds.every((c) => matches(r, c)));
    rows.sort((a, b) => compare(a.ROWID, b.ROWID));
    if (q.limit) rows = rows.slice(0, q.limit);
    if (q.cols) rows = rows.map((r) => Object.fromEntries(q.cols.map((c) => [c, r[c] === undefined ? null : r[c]])));
    return rows.map((r) => ({ [q.table]: r }));
  }

  return {
    query: select,
    table: (t) => ({
      insertRow: (row) => insertRow(t, row),
      insertRows: async (rows) => { const out = []; for (const r of rows) out.push(await insertRow(t, r)); return out; },
      updateRow: (row) => updateRow(t, row),
      updateRows: async (rows) => { const out = []; for (const r of rows) out.push(await updateRow(t, r)); return out; },
      deleteRow: (id) => deleteRow(t, String(id)),
      getRow: (id) => getById(t, String(id)),
    }),
  };
}
const nextMonth = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};

// Wrap a Catalyst app so datastore()/zcql() run on NoSQL; everything else passes through.
function withNoSql(app, tableName = process.env.NOSQL_TABLE || 'RoomBooking') {
  const store = createStore(app.nosql().table(tableName));
  const overrides = {};
  return new Proxy(app, {
    set(target, prop, value) { overrides[prop] = value; return true; },
    get(target, prop) {
      if (prop in overrides) return overrides[prop];
      if (prop === 'datastore') return () => ({ table: store.table });
      if (prop === 'zcql') return () => ({ executeZCQLQuery: store.query });
      if (prop === '__store') return store;
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}
// Storage choice: DATABASE_URL set = Postgres (Supabase, see pgStore.js); otherwise Catalyst NoSQL.
// DATA_BACKEND=nosql / datastore forces Catalyst NoSQL / the Catalyst Data Store (no code change).
function dataBackend(app) {
  if (!app || app.__store) return app; // not an app, or already wrapped (tests hand in a ready-made store)
  require('./runtimeConfig').applyRuntimeConfig(app); // settings for Development / Production (see runtimeConfig.js)
  const forced = process.env.DATA_BACKEND;
  if (process.env.DATABASE_URL && forced !== 'nosql' && forced !== 'datastore') return require('./pgStore').withPostgres(app);
  if (forced === 'datastore' || typeof app.nosql !== 'function') return app;
  return withNoSql(app);
}

module.exports = {
  withNoSql, dataBackend, createStore, parseSelect, matches, compare, newId, stamp, TABLES,
};
