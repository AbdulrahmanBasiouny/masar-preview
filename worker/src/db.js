// db.js — thin D1 wrapper. Handlers use these helpers, never raw SQL
// strings scattered through the code, so the SQL surface is small and the
// MockD1 in test/ only has to implement one dialect:
//   prepare(sql).bind(...params).run() | .all() | .first()
// Handlers work unchanged against real D1 or MockD1.
//
// ATOMICITY: multi-row writes that must land together (webhook paid:
// order + payment + enrolment + event; refund: refund + order + enrolment
// + audit) go through dbBatch(). On real D1, db.batch() executes the
// statements as ONE implicit transaction — all commit or none do (no
// BEGIN/COMMIT is exposed by D1). Statements must be fully built BEFORE
// the batch runs: no reads/branches inside a batch. MockD1 implements the
// same all-or-nothing contract via snapshot/restore (see
// test/mock-d1.js batchStatements).

export async function dbRun(db, sql, params = []) {
  return db.prepare(sql).bind(...params).run();
}

export async function dbAll(db, sql, params = []) {
  const res = await db.prepare(sql).bind(...params).all();
  return res.results || [];
}

export async function dbFirst(db, sql, params = []) {
  return db.prepare(sql).bind(...params).first();
}

/** Build (but do not run) an INSERT statement, for use in dbBatch. */
export function insertStatement(table, row) {
  const cols = Object.keys(row);
  const placeholders = cols.map(() => "?").join(", ");
  return {
    sql: `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`,
    params: cols.map((c) => row[c]),
  };
}

/** Build (but do not run) an UPDATE statement, for use in dbBatch. */
export function updateStatement(table, set, whereSql, whereParams = []) {
  const cols = Object.keys(set);
  const assignments = cols.map((c) => `${c} = ?`).join(", ");
  return {
    sql: `UPDATE ${table} SET ${assignments} WHERE ${whereSql}`,
    params: [...cols.map((c) => set[c]), ...whereParams],
  };
}

export async function dbInsert(db, table, row) {
  const { sql, params } = insertStatement(table, row);
  await dbRun(db, sql, params);
  return row;
}

export async function dbUpdate(db, table, set, whereSql, whereParams = []) {
  const { sql, params } = updateStatement(table, set, whereSql, whereParams);
  await dbRun(db, sql, params);
}

export async function dbDelete(db, table, whereSql, whereParams = []) {
  await dbRun(db, `DELETE FROM ${table} WHERE ${whereSql}`, whereParams);
}

/**
 * Run several statements atomically. `statements` is an array of
 * { sql, params } (built with insertStatement/updateStatement).
 * - Real D1: one db.batch() call = one implicit transaction.
 * - MockD1: batchStatements() snapshots the tables and restores them if
 *   any statement fails.
 * - Anything else: sequential runs (NOT atomic — last resort only).
 * Returns the per-statement results. Throws on failure (nothing applied).
 */
export async function dbBatch(db, statements) {
  if (!statements || statements.length === 0) return [];
  if (typeof db.batch === "function") {
    return db.batch(statements.map(({ sql, params }) => db.prepare(sql).bind(...(params || []))));
  }
  if (typeof db.batchStatements === "function") {
    return db.batchStatements(statements);
  }
  const results = [];
  for (const { sql, params } of statements) {
    results.push(await dbRun(db, sql, params || []));
  }
  return results;
}

/** True when an error is a UNIQUE-constraint violation (real D1 or MockD1). */
export function isUniqueViolation(error) {
  if (!error) return false;
  if (error.code === "UNIQUE_VIOLATION") return true;
  return /UNIQUE constraint failed/i.test(String(error.message || ""));
}
