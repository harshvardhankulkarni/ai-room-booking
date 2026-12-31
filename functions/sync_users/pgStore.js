// Postgres (Supabase) backend with the same interface as the Catalyst Data Store calls this app uses:
// app.datastore().table(T).insertRow/updateRow/deleteRow/... and app.zcql().executeZCQLQuery(sql).
// Every record is a row of <schema>.records (t = table name, id = ROWID, data = jsonb).
// Unique rules are unique indexes, so a second identical slot_key is refused by the database itself.
// The same file is copied next to nosqlStore.js in every function (a test checks the copies match).
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const SUPABASE_CA = fs.readFileSync(path.join(__dirname, 'supabase-ca.crt'), 'utf8');
const {
  parseSelect, matches, compare, newId, stamp,
} = require('./nosqlStore');

const UNIQUE = {
  Rooms: ['name'], OrgUsers: ['email'], Holidays: ['holiday_date'], Settings: ['setting_key'], UserZohoTokens: ['user_email'], BookingSlots: ['slot_key'],
};
const LOOKUPS = ['booking_id', 'start_time', 'status', 'user_email', 'at'];

/** DDL for one schema (production schema is created by a Supabase migration with the same shape). */
function schemaSql(schema) {
  const s = `"${schema}"`;
  return [
    `create schema if not exists ${s}`,
    `create table if not exists ${s}.records (t text not null, id bigint not null, data jsonb not null default '{}'::jsonb, primary key (t, id))`,
    ...Object.entries(UNIQUE).flatMap(([t, cols]) => cols.map((c) => `create unique index if not exists "uq_${t.toLowerCase()}_${c}" on ${s}.records ((data->>'${c}')) where t = '${t}' and coalesce(data->>'${c}', '') <> ''`)),
    ...LOOKUPS.map((c) => `create index if not exists "ix_records_${c}" on ${s}.records (t, (data->>'${c}'))`),
  ].join(';\n');
}

function duplicateError(col) {
  const e = new Error(`Duplicate value for ${col}. Please give a different value`);
  e.code = 'DUPLICATE_VALUE';
  return e;
}
// Network / server-side trouble: retried a few times, then reported as STORE_UNAVAILABLE (HTTP 503).
const TRANSIENT = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', '57P01', '57P03', '08000', '08001', '08003', '08006', '53300', '40001', '40P01']);
const isTransient = (e) => TRANSIENT.has(e && e.code) || /timeout|terminat|connection/i.test(String(e && e.message));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function unavailable(e) {
  const err = new Error("Can't reach the booking database right now. Please try again in a minute.");
  err.code = 'STORE_UNAVAILABLE';
  err.cause = e;
  return err;
}

function createPgStore(pool, schema = 'roombooking', { ready = Promise.resolve(), mirror = null } = {}) {
  const T = `"${schema}".records`;
  async function run(sql, params) {
    await ready;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await pool.query(sql, params);
      } catch (e) {
        if (e && e.code === '23505') throw e; // unique violation: a real answer, not a glitch
        if (!isTransient(e)) throw e;
        if (attempt >= 3) throw unavailable(e);
        await pause(150 * 2 ** attempt);
      }
    }
  }
  const out = (r) => ({ ...r.data, ROWID: String(r.id) });
  const keep = (t, row) => { if (mirror) { if (!mirror.has(t)) mirror.set(t, new Map()); mirror.get(t).set(row.ROWID, { ...row }); } };
  const forget = (t, id) => { if (mirror && mirror.has(t)) mirror.get(t).delete(String(id)); };
  const dupCol = (e) => String(e.constraint || '').replace(/^uq_[a-z]+_/, '') || 'value';

  async function insertRow(t, data) {
    const now = stamp();
    const row = { ...data, CREATEDTIME: now, MODIFIEDTIME: now };
    delete row.ROWID;
    for (let attempt = 0; ; attempt += 1) {
      const id = newId();
      try {
        await run(`insert into ${T} (t, id, data) values ($1, $2, $3::jsonb)`, [t, id, JSON.stringify(row)]);
        const saved = { ...row, ROWID: id };
        keep(t, saved);
        return { ...saved };
      } catch (e) {
        if (e && e.code === '23505' && /pkey/.test(String(e.constraint)) && attempt < 5) continue; // same id from another instance
        if (e && e.code === '23505') throw duplicateError(dupCol(e));
        throw e;
      }
    }
  }

  async function updateRow(t, patch) {
    const id = String(patch.ROWID || '');
    const changes = { ...patch, MODIFIEDTIME: stamp() };
    delete changes.ROWID;
    let res;
    try {
      res = await run(`update ${T} set data = data || $3::jsonb where t = $1 and id = $2 returning id, data`, [t, id, JSON.stringify(changes)]);
    } catch (e) {
      if (e && e.code === '23505') throw duplicateError(dupCol(e));
      throw e;
    }
    if (!res.rows.length) throw new Error(`${t}: no row ${id}`);
    const row = out(res.rows[0]);
    keep(t, row);
    return { ...row };
  }

  async function deleteRow(t, id) {
    await run(`delete from ${T} where t = $1 and id = $2`, [t, String(id)]);
    forget(t, id);
    return true;
  }

  async function getRow(t, id) {
    const res = await run(`select id, data from ${T} where t = $1 and id = $2`, [t, String(id)]);
    return res.rows.length ? out(res.rows[0]) : null;
  }

  // Push the WHERE parts Postgres can answer exactly; the full WHERE is always re-checked in memory.
  function plan(q) {
    const params = [q.table];
    const where = ['t = $1'];
    let exact = true;
    const p = (v) => { params.push(v); return `$${params.length}`; };
    for (const c of q.conds) {
      if (c.col === 'ROWID') {
        if (c.op === 'IN') where.push(`id = any(${p(c.value.map(String))}::bigint[])`);
        else where.push(`id ${c.op} ${p(String(c.value))}::bigint`);
        continue;
      }
      const f = `(data->>'${c.col.replace(/[^\w]/g, '')}')`;
      if (c.op === 'IN') where.push(`${f} = any(${p(c.value.map(String))}::text[])`);
      else if (typeof c.value === 'boolean') where.push(c.value ? `${f} = 'true'` : `coalesce(${f}, 'false') <> 'true'`);
      else if (typeof c.value === 'string' && c.op === '=') where.push(`${f} = ${p(c.value)}`);
      else if (typeof c.value === 'string' && !/^-?\d+$/.test(c.value)) where.push(`${f} collate "C" ${c.op} ${p(c.value)}`);
      else exact = false; // numbers: compared in memory
    }
    return { sql: `select id, data from ${T} where ${where.join(' and ')} order by id${exact && q.limit ? ` limit ${Number(q.limit)}` : ''}`, params };
  }

  async function select(sql) {
    const q = parseSelect(sql);
    const { sql: text, params } = plan(q);
    let rows = (await run(text, params)).rows.map(out).filter((r) => q.conds.every((c) => matches(r, c)));
    rows.sort((a, b) => compare(a.ROWID, b.ROWID));
    if (q.limit) rows = rows.slice(0, q.limit);
    if (q.cols) rows = rows.map((r) => Object.fromEntries(q.cols.map((c) => [c, r[c] === undefined ? null : r[c]])));
    return rows.map((r) => ({ [q.table]: r }));
  }

  // Every record, grouped by table (nightly backup).
  async function dump() {
    const all = {};
    for (const r of (await run(`select t, id, data from ${T} order by t, id`)).rows) (all[r.t] = all[r.t] || []).push(out(r));
    return all;
  }

  return {
    query: select,
    dump,
    table: (t) => ({
      insertRow: (row) => insertRow(t, row),
      insertRows: async (rows) => { const res = []; for (const r of rows) res.push(await insertRow(t, r)); return res; },
      updateRow: (row) => updateRow(t, row),
      updateRows: async (rows) => { const res = []; for (const r of rows) res.push(await updateRow(t, r)); return res; },
      deleteRow: (id) => deleteRow(t, id),
      getRow: (id) => getRow(t, id),
    }),
  };
}

// One small pool per function instance; Supabase's transaction pooler (port 6543) multiplexes them.
const pools = new Map();
function poolFor(url) {
  if (!pools.has(url)) {
    const u = new URL(url);
    u.searchParams.delete('sslmode');
    const pool = new Pool({
      connectionString: u.toString(),
      // Supabase signs its database certificates with its own root CA (bundled, from Supabase's download page).
      ssl: { ca: SUPABASE_CA, rejectUnauthorized: true },
      max: Number(process.env.PG_POOL_MAX || 3),
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
    });
    pool.on('error', () => {}); // a dropped idle connection is replaced on next use
    pools.set(url, pool);
  }
  return pools.get(url);
}

// Wrap a Catalyst app so datastore()/zcql() run on Postgres; everything else passes through.
function withPostgres(app, { url = process.env.DATABASE_URL, schema = process.env.PG_SCHEMA || 'roombooking', store } = {}) {
  const s = store || createPgStore(poolFor(url), schema);
  const overrides = {};
  return new Proxy(app, {
    set(target, prop, value) { overrides[prop] = value; return true; },
    get(target, prop) {
      if (prop in overrides) return overrides[prop];
      if (prop === 'datastore') return () => ({ table: s.table });
      if (prop === 'zcql') return () => ({ executeZCQLQuery: s.query });
      if (prop === '__store') return s;
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

module.exports = {
  withPostgres, createPgStore, poolFor, schemaSql, UNIQUE,
};
