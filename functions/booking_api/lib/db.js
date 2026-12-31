// Thin helpers over Catalyst Data Store + ZCQL.

// ZCQL has no bind parameters; strip characters that could break out of a string literal.
const esc = (v) => String(v).replace(/['"\\;]/g, '');

const unwrap = (result, table) => (result || []).map((r) => r[table]);

async function query(app, table, sql) {
  return unwrap(await app.zcql().executeZCQLQuery(sql), table);
}

// Keyset-paged SELECT * (ZCQL returns at most 300 rows per query).
async function selectAll(app, table, where = '') {
  const out = [];
  let last = '0';
  for (;;) {
    const rows = await query(
      app, table,
      `SELECT * FROM ${table} WHERE ROWID > ${last}${where ? ` AND ${where}` : ''} ORDER BY ROWID LIMIT 300`,
    );
    out.push(...rows);
    if (rows.length < 300) return out;
    last = rows[rows.length - 1].ROWID;
  }
}

const table = (app, name) => app.datastore().table(name);

function isDuplicateError(err) {
  const text = `${err && err.code} ${err && err.message} ${JSON.stringify((err && err.value) || '')}`;
  return /duplicate|unique/i.test(text);
}

// Catalyst row IDs are 64-bit: keep them as digit strings (Number() rounds IDs above 2^53).
const sqlId = (v) => { const s = String(v ?? '').trim(); return /^\d{1,19}$/.test(s) ? s : '0'; };

module.exports = { esc, query, selectAll, table, isDuplicateError, sqlId };
