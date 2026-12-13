// MockD1 — in-memory stand-in for Cloudflare D1, implementing the same
// prepare().bind().run() / .all() / .first() interface over JS Maps.
// Test-only. Supports the SQL shapes db.js generates:
//   INSERT INTO t (cols) VALUES (?, ...)
//   SELECT * FROM t [WHERE col = ? [AND col = ? ...]]
//   UPDATE t SET col = ?, ... WHERE col = ? [AND ...]
//   DELETE FROM t [WHERE col = ? [AND ...]]
// Rows are cloned on read so tests cannot mutate stored state by accident.
//
// UNIQUE enforcement: mirrors the UNIQUE indexes/constraints of
// migrations/0001_init.sql + 0002_refunds_audit.sql, so a test that would
// violate a real-D1 constraint fails here too instead of silently
// overwriting. A violation throws an Error with code "UNIQUE_VIOLATION"
// (real D1 throws "UNIQUE constraint failed: ..."). Handlers treat that
// as the backstop for concurrent double-submits: the pre-checks catch the
// sequential case; the constraint catches the concurrent case.
//
// ATOMICITY: batchStatements([{sql, params}, ...]) runs the statements
// against a snapshot and restores it if any statement fails — the same
// all-or-nothing contract real D1 gives via db.batch(). The per-statement
// execution is synchronous inside the batch (no await between statements),
// so no other handler can interleave mid-batch.

function norm(sql) {
  return sql.trim().replace(/\s+/g, " ");
}

function parseWhere(whereSql, params) {
  if (!whereSql) return [];
  const parts = whereSql.split(/\s+AND\s+/i);
  return parts.map((part, i) => {
    const m = /^\s*([\w.]+)\s*(=|<|>)\s*\?\s*$/.exec(part);
    if (!m) throw new Error(`MockD1: unsupported WHERE condition: ${part}`);
    return { col: m[1].split(".").pop(), op: m[2], value: params[i] };
  });
}

function rowMatches(row, conditions) {
  return conditions.every(({ col, op, value }) => {
    if (op === "<") return row[col] < value;
    if (op === ">") return row[col] > value;
    return row[col] === value;
  });
}

// Single-column UNIQUE constraints from the real schema.
const UNIQUE_COLUMNS = {
  trainees: ["email"],
  registrations: ["reference"],
  leads: ["reference"],
  payments: ["fawaterk_transaction_id"],
  webhook_events: ["event_id"],
  crm_outbox: ["idempotency_key"],
};

function uniqueViolation(table, col, value) {
  const err = new Error(`UNIQUE constraint failed: ${table}.${col}`);
  err.code = "UNIQUE_VIOLATION";
  err.table = table;
  err.column = col;
  err.value = value;
  return err;
}

export class MockD1 {
  constructor() {
    this.tables = new Map(); // table -> Map(id -> row) ; rows without id keyed by insertion order
    this.order = new Map(); // table -> array of keys in insertion order
  }

  _table(name) {
    if (!this.tables.has(name)) {
      this.tables.set(name, new Map());
      this.order.set(name, []);
    }
    return this.tables.get(name);
  }

  _allRows(name) {
    const table = this._table(name);
    return this.order.get(name).map((k) => structuredClone(table.get(k)));
  }

  _checkUnique(table, row) {
    const rows = this._allRows(table);
    for (const col of UNIQUE_COLUMNS[table] || []) {
      if (row[col] === undefined || row[col] === null) continue;
      if (rows.some((r) => r[col] === row[col])) throw uniqueViolation(table, col, row[col]);
    }
    if (table === "registrations") {
      // One registration per trainee+program+mode, or per email+program+mode
      // when anonymous — mirrors 0002's partial unique indexes.
      if (row.trainee_id !== undefined && row.trainee_id !== null) {
        if (rows.some((r) => r.trainee_id === row.trainee_id && r.program_slug === row.program_slug && r.mode === row.mode)) {
          throw uniqueViolation(table, "trainee_id,program_slug,mode", `${row.trainee_id}/${row.program_slug}/${row.mode}`);
        }
      } else if (row.email !== undefined && row.email !== null) {
        if (rows.some((r) => (r.trainee_id === undefined || r.trainee_id === null) && r.email === row.email && r.program_slug === row.program_slug && r.mode === row.mode)) {
          throw uniqueViolation(table, "email,program_slug,mode", `${row.email}/${row.program_slug}/${row.mode}`);
        }
      }
    }
    if (table === "orders" && row.status === "pending") {
      // At most one pending order per registration — mirrors 0002.
      if (rows.some((r) => r.registration_id === row.registration_id && r.status === "pending")) {
        throw uniqueViolation(table, "registration_id (pending)", row.registration_id);
      }
    }
    if (table === "enrolments" && row.status === "active") {
      // At most one active enrolment per trainee+program+mode — mirrors 0002.
      if (rows.some((r) => r.trainee_id === row.trainee_id && r.program_slug === row.program_slug && r.mode === row.mode && r.status === "active")) {
        throw uniqueViolation(table, "trainee_id,program_slug,mode (active)", `${row.trainee_id}/${row.program_slug}/${row.mode}`);
      }
    }
  }

  // Synchronous core for run(): insert/update/delete. Throws on
  // unsupported SQL or UNIQUE violations (async run() turns it into a
  // rejected promise, exactly like real D1).
  _runSync(text, params) {
    // Atomic counter upsert (rate_limits, migration 0005): mirrors the
    // SQLite/D1 statement
    //   INSERT INTO t (cols) VALUES (?, ?, 1)
    //   ON CONFLICT(a, b) DO UPDATE SET count = count + 1 RETURNING count
    // Synchronous here, so concurrent callers cannot interleave inside
    // the increment — the same atomicity the single statement gives on D1.
    const upsert = /^INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\) ON CONFLICT\(([^)]+)\) DO UPDATE SET (\w+) = \5 \+ 1 RETURNING (\w+)$/i.exec(text);
    if (upsert) {
      const [, table, colsSql, valsSql, conflictSql, incCol, retCol] = upsert;
      const cols = colsSql.split(",").map((c) => c.trim());
      const vals = valsSql.split(",").map((v) => v.trim());
      let p = 0;
      const row = {};
      cols.forEach((c, i) => { row[c] = vals[i] === "?" ? params[p++] : Number(vals[i]); });
      const conflictCols = conflictSql.split(",").map((c) => c.trim());
      const t = this._table(table);
      let existing = null;
      for (const r of t.values()) {
        if (conflictCols.every((c) => r[c] === row[c])) { existing = r; break; }
      }
      if (existing) {
        existing[incCol] = (existing[incCol] || 0) + 1;
        return { success: true, meta: { changes: 1 }, _returning: { [retCol]: existing[incCol] } };
      }
      const key = conflictCols.map((c) => row[c]).join("|");
      if (!t.has(key)) this.order.get(table).push(key);
      t.set(key, structuredClone(row));
      return { success: true, meta: { changes: 1 }, _returning: { [retCol]: row[retCol] } };
    }
    const insert = /^INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)$/i.exec(text);
    if (insert) {
      const [, table, colsSql] = insert;
      const cols = colsSql.split(",").map((c) => c.trim());
      const row = {};
      cols.forEach((c, i) => { row[c] = params[i]; });
      this._checkUnique(table, row);
      const key = row.id ?? `${table}:${this.order.get(table)?.length ?? 0}:${JSON.stringify(row)}`;
      const t = this._table(table);
      if (!t.has(key)) this.order.get(table).push(key);
      t.set(key, structuredClone(row));
      return { success: true, meta: { changes: 1 } };
    }
    const update = /^UPDATE (\w+) SET (.+) WHERE (.+)$/i.exec(text);
    if (update) {
      const [, table, setSql, whereSql] = update;
      const setParts = setSql.split(",").map((s) => s.trim());
      const setCols = setParts.map((s) => {
        const m = /^([\w.]+)\s*=\s*\?$/i.exec(s);
        if (!m) throw new Error(`MockD1: unsupported SET: ${s}`);
        return m[1].split(".").pop();
      });
      const setValues = params.slice(0, setCols.length);
      const whereParams = params.slice(setCols.length);
      const conditions = parseWhere(whereSql, whereParams);
      let changes = 0;
      const t = this._table(table);
      for (const row of t.values()) {
        if (!rowMatches(row, conditions)) continue;
        setCols.forEach((c, i) => { row[c] = setValues[i]; });
        changes++;
      }
      return { success: true, meta: { changes } };
    }
    const del = /^DELETE FROM (\w+)(?: WHERE (.+))?$/i.exec(text);
    if (del) {
      const [, table, whereSql] = del;
      const conditions = parseWhere(whereSql || "", params);
      const t = this._table(table);
      let changes = 0;
      for (const [k, row] of [...t.entries()]) {
        if (rowMatches(row, conditions)) {
          t.delete(k);
          this.order.set(table, this.order.get(table).filter((x) => x !== k));
          changes++;
        }
      }
      return { success: true, meta: { changes } };
    }
    throw new Error(`MockD1: unsupported statement for run(): ${text}`);
  }

  /**
   * Atomic batch: all statements run against a snapshot; if any throws,
   * the tables are restored and the error rethrown — nothing is applied.
   * Same contract as real D1's db.batch().
   */
  batchStatements(statements) {
    const tablesSnap = new Map(
      [...this.tables.entries()].map(([name, rows]) => [
        name,
        new Map([...rows.entries()].map(([k, row]) => [k, structuredClone(row)])),
      ]),
    );
    const orderSnap = new Map([...this.order.entries()].map(([name, keys]) => [name, [...keys]]));
    const results = [];
    try {
      for (const { sql, params } of statements) {
        results.push(this._runSync(norm(sql), params || []));
      }
    } catch (e) {
      this.tables = tablesSnap;
      this.order = orderSnap;
      throw e;
    }
    return results;
  }

  prepare(sql) {
    const self = this;
    const text = norm(sql);
    return {
      bind(...params) {
        return {
          async run() {
            return self._runSync(text, params);
          },
          async all() {
            const select = /^SELECT \* FROM (\w+)(?: WHERE (.+))?$/i.exec(text);
            if (!select) throw new Error(`MockD1: unsupported statement for all(): ${text}`);
            const [, table, whereSql] = select;
            const conditions = parseWhere(whereSql || "", params);
            const rows = self._allRows(table).filter((r) => rowMatches(r, conditions));
            return { results: rows };
          },
          async first() {
            if (/ON CONFLICT/i.test(text)) {
              const res = self._runSync(text, params);
              return res._returning ?? null;
            }
            const res = await this.all();
            return res.results[0] ?? null;
          },
        };
      },
      // Allow prepare(...).run() / .all() / .first() with no bind().
      run() { return this.bind().run(); },
      all() { return this.bind().all(); },
      first() { return this.bind().first(); },
    };
  }
}
