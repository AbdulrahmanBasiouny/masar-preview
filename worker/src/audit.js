// audit.js — append-only audit log (audit_log table, migration 0002).
// Every money/state decision that is not a plain user action writes one
// row: reconciliations, refunds, entitlement reversals. The log is
// write-only from the Worker's side — no endpoint deletes or edits it.

import { dbInsert, insertStatement } from "./db.js";
import { nowIso, randomId } from "./util.js";

function auditRow({ actor, action, orderId = null, registrationId = null, detail = null }) {
  return {
    id: randomId(),
    actor,
    action,
    order_id: orderId,
    registration_id: registrationId,
    detail: detail === null || detail === undefined ? null : typeof detail === "string" ? detail : JSON.stringify(detail),
    created_at: nowIso(),
  };
}

/** Insert one audit row immediately. */
export async function auditLog(env, entry) {
  await dbInsert(env.DB, "audit_log", auditRow(entry));
  return true;
}

/** Build an audit INSERT statement for use inside a dbBatch. */
export function auditStatement(entry) {
  return insertStatement("audit_log", auditRow(entry));
}
