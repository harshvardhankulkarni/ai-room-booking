// Minimal in-memory stand-in for the Catalyst Data Store + the ZCQL subset this app uses.
// Enforces UNIQUE columns so the double-booking lock can be tested.
const UNIQUE = {
  BookingSlots: ['slot_key'], Rooms: ['name'], OrgUsers: ['email'], Holidays: ['holiday_date'], Settings: ['setting_key'], UserZohoTokens: ['user_email'],
};

// Catalyst refuses these as column names ("Column name cannot contain reserved keywords").
const RESERVED = new Set(['key', 'date']);
function assertColumns(table, cols) {
  const bad = cols.filter((c) => RESERVED.has(String(c).toLowerCase()));
  if (bad.length) throw new Error(`${table}: column name cannot be a reserved keyword: ${bad.join(', ')}`);
}

// Datetime columns accept 'YYYY-MM-DD HH:mm:ss' or null; Catalyst rejects '' with
// "Invalid input value for <col>. datetime value expected".
const DATETIME = {
  Bookings: ['start_time', 'end_time', 'ended_at'],
  BookingParticipants: ['start_time', 'end_time', 'left_at'],
  OrgUsers: ['synced_at'],
  AuditLog: ['at'],
};
function assertValues(table, obj) {
  for (const col of DATETIME[table] || []) {
    if (!(col in obj) || obj[col] === null) continue;
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(obj[col]))) {
      const e = new Error(`Invalid input value for ${col}. datetime value expected`);
      e.code = 'INVALID_INPUT';
      throw e;
    }
  }
}

function parseValue(raw) {
  const v = raw.trim();
  if (/^'.*'$/.test(v)) return v.slice(1, -1);
  if (v === 'true' || v === 'false') return v === 'true';
  if (/^\d{16,}$/.test(v)) return BigInt(v); // bigint IDs compare exactly, like the real Data Store
  return Number(v);
}

function cmp(a, op, b) {
  if (typeof b === 'bigint') {
    if (!/^\d+$/.test(String(a ?? ''))) return false;
    a = BigInt(String(a));
    return op === '=' ? a === b : op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : a <= b;
  }
  const x = typeof b === 'number' ? Number(a) : typeof b === 'boolean' ? (a === true || a === 'true') : String(a);
  switch (op) {
    case '=': return x === b;
    case '>': return x > b;
    case '>=': return x >= b;
    case '<': return x < b;
    case '<=': return x <= b;
    default: throw new Error(`op ${op}`);
  }
}

// Optional: record every table/column the code touches (used by the schema check before deploying).
const fs = require('fs');
function logColumns(table, cols) {
  if (!process.env.SCHEMA_LOG) return;
  fs.appendFileSync(process.env.SCHEMA_LOG, `${table}:${[...cols].join(',')}
`);
}

function createFakeApp() {
  const tables = {};
  // Real Catalyst ROWIDs are 17+ digit numbers beyond JS's safe integer range: odd ones change if passed through Number().
  let seq = 10000000000479001n;
  const rows = (name) => (tables[name] = tables[name] || []);
  const tick = () => new Promise((r) => setImmediate(r));

  const table = (name) => ({
    async insertRow(obj) {
      assertColumns(name, Object.keys(obj));
      assertValues(name, obj);
      logColumns(name, Object.keys(obj));
      await tick();
      for (const col of UNIQUE[name] || []) {
        if (rows(name).some((r) => r[col] === obj[col])) {
          const e = new Error(`Duplicate value for unique column ${col}`);
          e.code = 'DUPLICATE_VALUE';
          throw e;
        }
      }
      const row = { ...obj, ROWID: String((seq += 2n)) };
      rows(name).push(row);
      return { ...row };
    },
    async insertRows(arr) { const out = []; for (const o of arr) out.push(await this.insertRow(o)); return out; },
    async updateRow(obj) {
      assertColumns(name, Object.keys(obj));
      assertValues(name, obj);
      logColumns(name, Object.keys(obj));
      await tick();
      const row = rows(name).find((r) => r.ROWID === String(obj.ROWID));
      if (!row) throw new Error('no row');
      Object.assign(row, obj, { ROWID: row.ROWID });
      return { ...row };
    },
    async updateRows(arr) { return Promise.all(arr.map((o) => this.updateRow(o))); },
    async deleteRow(id) {
      await tick();
      tables[name] = rows(name).filter((r) => r.ROWID !== String(id));
      return true;
    },
  });

  async function executeZCQLQuery(sql) {
    await tick();
    const m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY ROWID)?(?: LIMIT (\d+))?$/.exec(sql.trim());
    if (!m) throw new Error(`Unsupported ZCQL: ${sql}`);
    const [, cols, name, where, limit] = m;
    assertColumns(name, [...(cols === '*' ? [] : cols.split(',').map((c) => c.trim())), ...(where || '').split(/ AND /).map((c) => c.trim().split(' ')[0]).filter(Boolean)]);
    logColumns(name, [...(cols === '*' ? [] : cols.split(',').map((c) => c.trim())), ...((where || '').match(/(w+) (?:>=|<=|=|>|<|IN)/g) || []).map((x) => x.split(' ')[0])]);
    let out = rows(name).slice();
    if (where) {
      for (const cond of where.split(/ AND /)) {
        const inM = /^(\w+) IN \((.*)\)$/.exec(cond.trim());
        if (inM) {
          const vals = inM[2].split(',').map(parseValue).map(String);
          out = out.filter((r) => vals.includes(String(r[inM[1]])));
          continue;
        }
        const c = /^(\w+) (>=|<=|=|>|<) (.+)$/.exec(cond.trim());
        if (!c) throw new Error(`Unsupported condition: ${cond}`);
        const val = parseValue(c[3]);
        out = out.filter((r) => cmp(r[c[1]], c[2], val));
      }
    }
    out.sort((a, b) => Number(a.ROWID) - Number(b.ROWID));
    if (limit) out = out.slice(0, Number(limit));
    return out.map((r) => ({ [name]: { ...r } }));
  }

  return {
    tables,
    datastore: () => ({ table }),
    zcql: () => ({ executeZCQLQuery }),
  };
}

// FAKE_BACKEND=nosql: the same app, but every Data Store call runs through lib/nosqlStore on a fake
// NoSQL table, so the whole suite verifies the NoSQL backend too. `tables` reads rows back by table.
function createNoSqlFakeApp() {
  const { withNoSql, TABLES } = require('../lib/nosqlStore');
  const { createFakeNoSqlTable } = require('./fakeNoSql');
  const nosqlTable = createFakeNoSqlTable();
  const base = { nosql: () => ({ table: () => nosqlTable }) };
  const app = withNoSql(base);
  const decode = (v) => {
    if (!v || typeof v !== 'object') return v;
    if ('S' in v) return v.S;
    if ('N' in v) return Number(v.N);
    if ('BOOL' in v) return v.BOOL;
    if ('NULL' in v) return null;
    return v;
  };
  const tables = new Proxy({}, {
    get(_, name) {
      if (typeof name !== 'string') return undefined;
      const pk = TABLES[name] && TABLES[name].parts ? `${name}#id` : `${name}#all`;
      const p = nosqlTable.parts.get(pk);
      if (!p) return [];
      return [...p.entries()].sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : 1)).map(([, item]) => {
        const row = {};
        for (const [k, v] of Object.entries(item)) if (k !== 'pk' && k !== 'sk') row[k] = decode(v);
        return row;
      });
    },
  });
  return new Proxy(app, {
    get: (t, p) => (p === 'tables' ? tables : p === 'nosqlTable' ? nosqlTable : t[p]),
    set: (t, p, v) => { t[p] = v; return true; },
  });
}

// FAKE_BACKEND=pg: every Data Store call runs through lib/pgStore on a REAL Postgres (Supabase), in a
// throw-away schema per app (PG_TEST_URL = the roombooking_test login). `tables` reads back a copy of
// every row the store wrote, so tests can inspect rows synchronously.
let pgState = null;
// Real clock: tests mock Date.now, and schema names / clean-up age must not follow the mock.
const realNow = Date.now.bind(Date);
function pgTestState() {
  if (pgState) return pgState;
  const { poolFor } = require('../lib/pgStore');
  const pool = poolFor(process.env.PG_TEST_URL);
  const prefix = `rbt_${Math.floor(realNow() / 1000)}_${process.pid}_`;
  const made = [];
  // Old leftovers from crashed runs (older than an hour) are removed once per process.
  const cleanup = pool.query("select nspname from pg_namespace where nspname like 'rbt\\_%'").then(async (r) => {
    const cutoff = Math.floor(realNow() / 1000) - 3600;
    for (const { nspname: n } of r.rows) if (Number(n.split('_')[1]) < cutoff) await pool.query(`drop schema if exists "${n}" cascade`).catch(() => {});
  }).catch(() => {});
  process.once('beforeExit', async () => {
    for (const s of made) await pool.query(`drop schema if exists "${s}" cascade`).catch(() => {});
    await pool.end().catch(() => {});
  });
  pgState = { pool, prefix, made, cleanup, n: 0 };
  return pgState;
}
function createPgFakeApp() {
  const { createPgStore, withPostgres, schemaSql } = require('../lib/pgStore');
  const st = pgTestState();
  st.n += 1;
  const schema = `${st.prefix}${st.n}`;
  st.made.push(schema);
  const ready = st.cleanup.then(() => st.pool.query(schemaSql(schema)));
  const mirror = new Map();
  const store = createPgStore(st.pool, schema, { ready, mirror });
  const app = withPostgres({}, { store });
  const tables = new Proxy({}, {
    get(_, name) {
      if (typeof name !== 'string' || !mirror.has(name)) return [];
      return [...mirror.get(name).values()].sort((a, b) => (BigInt(a.ROWID) < BigInt(b.ROWID) ? -1 : 1)).map((r) => ({ ...r }));
    },
  });
  return new Proxy(app, {
    get: (t, p) => (p === 'tables' ? tables : t[p]),
    set: (t, p, v) => { t[p] = v; return true; },
  });
}

const createDataStoreFakeApp = createFakeApp;
module.exports = {
  createFakeApp: (...a) => {
    if (process.env.FAKE_BACKEND === 'nosql') return createNoSqlFakeApp();
    if (process.env.FAKE_BACKEND === 'pg') return createPgFakeApp();
    return createDataStoreFakeApp(...a);
  },
};
