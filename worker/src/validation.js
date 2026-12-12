// validation.js — input validation. Returns a list of field errors:
// [{ field, message }, ...]. Empty list = valid.
//
// STRICTNESS RULES (added 2026-12-08, workstream 3):
// - Every known field is type-checked: a non-string where a string is
//   required is a 400, not a crash and not a silent coercion (e.g.
//   name: 123, programSlug: ["pmp"], email: null).
// - Length caps: name ≤ 100, email ≤ 254, phone ≤ 20 chars,
//   programSlug ≤ 64, password ≤ 128 (a huge password is a PBKDF2 DoS
//   vector — 600k iterations on megabytes of input), traineeId ≤ 128.
// - Unknown fields are IGNORED, not rejected: POST /api/pay/create must
//   keep ignoring a browser-supplied `amount`/`amountSar` (the server
//   computes the amount; see pay.js), so rejecting unknown fields would
//   break that contract. Strictness applies to the KNOWN fields.

const MAX_NAME_LEN = 100;
const MAX_EMAIL_LEN = 254;
const MAX_PHONE_LEN = 20;
const MAX_PROGRAM_SLUG_LEN = 64;
const MAX_PASSWORD_LEN = 128;
const MAX_TRAINEE_ID_LEN = 128;

export function validateName(name) {
  if (typeof name !== "string" || name.trim().length < 2) {
    return { field: "name", message: "name is required" };
  }
  if (name.trim().length > MAX_NAME_LEN) {
    return { field: "name", message: `name must be at most ${MAX_NAME_LEN} characters` };
  }
  return null;
}

// Loose mobile check: digits only after stripping spaces/dashes, at least
// 9 digits. Accepts +966 / 05 Saudi shapes and Egyptian mobile shapes.
// It is a format sanity check, not a carrier lookup.
export function validatePhone(phone) {
  if (typeof phone !== "string" || phone.trim() === "") {
    return { field: "phone", message: "phone is required" };
  }
  if (phone.trim().length > MAX_PHONE_LEN) {
    return { field: "phone", message: `phone must be at most ${MAX_PHONE_LEN} characters` };
  }
  const digits = phone.replace(/[^\d]/g, "");
  if (digits.length < 9 || digits.length > 15) {
    return { field: "phone", message: "phone must contain 9-15 digits" };
  }
  return null;
}

export function validateEmail(email) {
  if (typeof email !== "string" || email.trim() === "") {
    return { field: "email", message: "email is required" };
  }
  if (email.trim().length > MAX_EMAIL_LEN) {
    return { field: "email", message: `email must be at most ${MAX_EMAIL_LEN} characters` };
  }
  const ok = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
  if (!ok) return { field: "email", message: "email format is invalid" };
  return null;
}

export function validatePassword(password, minLength = 8) {
  if (typeof password !== "string" || password.length < minLength) {
    return { field: "password", message: `password must be at least ${minLength} characters` };
  }
  if (password.length > MAX_PASSWORD_LEN) {
    return { field: "password", message: `password must be at most ${MAX_PASSWORD_LEN} characters` };
  }
  return null;
}

export function validateProgramSlug(programSlug) {
  if (typeof programSlug !== "string" || programSlug.trim() === "") {
    return { field: "programSlug", message: "programSlug is required" };
  }
  if (programSlug.trim().length > MAX_PROGRAM_SLUG_LEN) {
    return { field: "programSlug", message: `programSlug must be at most ${MAX_PROGRAM_SLUG_LEN} characters` };
  }
  return null;
}

export function validateMode(mode) {
  if (mode !== undefined && mode !== "live" && mode !== "self") {
    return { field: "mode", message: "mode must be 'live' or 'self'" };
  }
  return null;
}

export function validatePlan(plan) {
  if (plan !== undefined && plan !== "full" && plan !== "install") {
    return { field: "plan", message: "plan must be 'full' or 'install'" };
  }
  return null;
}

export function validateTraineeId(traineeId) {
  if (traineeId === undefined || traineeId === null) return null;
  if (typeof traineeId !== "string" || traineeId.trim() === "") {
    return { field: "traineeId", message: "traineeId must be a non-empty string" };
  }
  if (traineeId.trim().length > MAX_TRAINEE_ID_LEN) {
    return { field: "traineeId", message: `traineeId must be at most ${MAX_TRAINEE_ID_LEN} characters` };
  }
  return null;
}

export function validateMarketerId(marketerId) {
  if (marketerId === undefined || marketerId === null) return null;
  if (typeof marketerId !== "string") {
    return { field: "marketerId", message: "marketerId must be a string" };
  }
  return null;
}

function isPlainObject(body) {
  return body !== null && typeof body === "object" && !Array.isArray(body);
}

export function validateRegistration(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  for (const fn of [() => validateName(body.name), () => validatePhone(body.phone), () => validateEmail(body.email)]) {
    const e = fn();
    if (e) errors.push(e);
  }
  const slugErr = validateProgramSlug(body.programSlug);
  if (slugErr) errors.push(slugErr);
  for (const e of [validateMode(body.mode), validatePlan(body.plan), validateMarketerId(body.marketerId)]) {
    if (e) errors.push(e);
  }
  return errors;
}

export function validateLead(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  for (const fn of [() => validateName(body.name), () => validatePhone(body.phone), () => validateEmail(body.email)]) {
    const e = fn();
    if (e) errors.push(e);
  }
  // Contact/corporate inquiries (source set) may name any program or
  // none at all; TBD price-notification leads must name their program.
  const isInquiry = body.source === "contact" || body.source === "corporate";
  if (body.source !== undefined && body.source !== null && !isInquiry) {
    errors.push({ field: "source", message: 'source must be "contact" or "corporate"' });
  }
  if (isInquiry) {
    if (body.programSlug !== undefined && body.programSlug !== null && body.programSlug !== "") {
      const slugErr = validateProgramSlug(body.programSlug);
      if (slugErr) errors.push(slugErr);
    }
  } else {
    const slugErr = validateProgramSlug(body.programSlug);
    if (slugErr) errors.push(slugErr);
  }
  // Optional free-text note from checkout/register (e.g. "I want the
  // live mode / call me in the evening"). Stored verbatim, max 1000.
  if (body.notes !== undefined && body.notes !== null && typeof body.notes !== "string") {
    errors.push({ field: "notes", message: "notes must be a string" });
  } else if (typeof body.notes === "string" && body.notes.length > 1000) {
    errors.push({ field: "notes", message: "notes must be at most 1000 characters" });
  }
  if (isInquiry && (typeof body.notes !== "string" || body.notes.trim() === "")) {
    errors.push({ field: "notes", message: "message is required" });
  }
  return errors;
}

export function validateProfileUpdate(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  const hasName = body.name !== undefined;
  const hasPhone = body.phone !== undefined;
  if (!hasName && !hasPhone) {
    errors.push({ field: "body", message: "nothing to update: send name and/or phone" });
    return errors;
  }
  if (hasName) {
    const e = validateName(body.name);
    if (e) errors.push(e);
  }
  if (hasPhone) {
    const e = validatePhone(body.phone);
    if (e) errors.push(e);
  }
  return errors;
}

function validateCurrency(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !/^[A-Za-z]{3}$/.test(value.trim())) {
    return { field, message: `${field} must be a 3-letter currency code (e.g. SAR, EGP)` };
  }
  return null;
}

function validatePositiveAmount(value, field, { required = false } = {}) {
  if (value === undefined || value === null) {
    return required ? { field, message: `${field} is required` } : null;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return { field, message: `${field} must be a positive number` };
  }
  return null;
}

/** Strict schema for POST /api/admin/grant (one trainee, one programme). */
export function validateGrant(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  const traineeErr = validateTraineeId(body.traineeId);
  if (traineeErr) errors.push(traineeErr);
  else if (body.traineeId === undefined || body.traineeId === null) {
    errors.push({ field: "traineeId", message: "traineeId is required" });
  }
  const slugErr = validateProgramSlug(body.programSlug);
  if (slugErr) errors.push(slugErr);
  for (const e of [validateMode(body.mode)]) if (e) errors.push(e);
  if (body.terms !== "full" && body.terms !== "instalment") {
    errors.push({ field: "terms", message: "terms must be 'full' or 'instalment'" });
  }
  if (typeof body.evidenceRef !== "string" || body.evidenceRef.trim() === "") {
    errors.push({ field: "evidenceRef", message: "evidenceRef is required (e.g. the order id the grant is based on)" });
  } else if (body.evidenceRef.trim().length > 128) {
    errors.push({ field: "evidenceRef", message: "evidenceRef must be at most 128 characters" });
  }
  // Instalment grants must record the amount still due; full grants
  // must not claim anything is due (checked in the handler, where a
  // non-zero amountDue with terms 'full' is a 400).
  if (body.terms === "instalment") {
    const dueErr = validatePositiveAmount(body.amountDue, "amountDue", { required: true });
    if (dueErr) errors.push(dueErr);
  } else if (body.amountDue !== undefined && body.amountDue !== null) {
    if (typeof body.amountDue !== "number" || !Number.isFinite(body.amountDue) || body.amountDue < 0) {
      errors.push({ field: "amountDue", message: "amountDue must be a non-negative number" });
    }
  }
  for (const e of [validateCurrency(body.amountDueCurrency, "amountDueCurrency"), validateCurrency(body.totalCurrency, "totalCurrency")]) {
    if (e) errors.push(e);
  }
  const totalErr = validatePositiveAmount(body.totalAmount, "totalAmount");
  if (totalErr) errors.push(totalErr);
  if (body.note !== undefined && body.note !== null && typeof body.note !== "string") {
    errors.push({ field: "note", message: "note must be a string" });
  } else if (typeof body.note === "string" && body.note.length > 500) {
    errors.push({ field: "note", message: "note must be at most 500 characters" });
  }
  return errors;
}

/** Strict schema for POST /api/admin/revoke (one trainee, one programme). */
export function validateRevoke(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  const traineeErr = validateTraineeId(body.traineeId);
  if (traineeErr) errors.push(traineeErr);
  else if (body.traineeId === undefined || body.traineeId === null) {
    errors.push({ field: "traineeId", message: "traineeId is required" });
  }
  const slugErr = validateProgramSlug(body.programSlug);
  if (slugErr) errors.push(slugErr);
  const modeErr = validateMode(body.mode);
  if (modeErr) errors.push(modeErr);
  if (body.reason !== undefined && body.reason !== null && typeof body.reason !== "string") {
    errors.push({ field: "reason", message: "reason must be a string" });
  }
  return errors;
}

/** Strict schema for POST /api/pay/create (same fields as registration
 *  plus an optional traineeId; browser-supplied amounts are ignored by
 *  the handler, not rejected — see the header note). */
export function validatePayCreate(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  for (const fn of [() => validateName(body.name), () => validatePhone(body.phone), () => validateEmail(body.email)]) {
    const e = fn();
    if (e) errors.push(e);
  }
  const slugErr = validateProgramSlug(body.programSlug);
  if (slugErr) errors.push(slugErr);
  for (const e of [validateMode(body.mode), validatePlan(body.plan), validateTraineeId(body.traineeId), validateMarketerId(body.marketerId)]) {
    if (e) errors.push(e);
  }
  return errors;
}

/** Strict schema for POST /api/auth/login. */
export function validateLogin(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  const emailErr = validateEmail(body.email);
  if (emailErr) errors.push(emailErr);
  if (typeof body.password !== "string" || body.password === "") {
    errors.push({ field: "password", message: "password is required" });
  } else if (body.password.length > MAX_PASSWORD_LEN) {
    errors.push({ field: "password", message: `password must be at most ${MAX_PASSWORD_LEN} characters` });
  }
  return errors;
}

/** Strict schema for POST /api/auth/register (trainee account). */
export function validateAuthRegister(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  for (const e of [validateName(body.name), validatePhone(body.phone), validateEmail(body.email), validatePassword(body.password)]) {
    if (e) errors.push(e);
  }
  return errors;
}

/** Strict schema for POST /api/auth/change-password. */
export function validateChangePassword(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  if (typeof body.currentPassword !== "string" || body.currentPassword === "") {
    errors.push({ field: "currentPassword", message: "currentPassword is required" });
  }
  const pwErr = validatePassword(body.newPassword);
  if (pwErr) errors.push({ field: "newPassword", message: pwErr.message });
  return errors;
}

/** Strict schema for POST /api/admin/refund. */
export function validateRefund(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  if (typeof body.orderId !== "string" || body.orderId.trim() === "") {
    errors.push({ field: "orderId", message: "orderId is required" });
  }
  if (body.amountSar !== undefined && body.amountSar !== null) {
    if (typeof body.amountSar !== "number" || !Number.isFinite(body.amountSar) || body.amountSar <= 0) {
      errors.push({ field: "amountSar", message: "amountSar must be a positive number" });
    }
  }
  if (body.reason !== undefined && body.reason !== null && typeof body.reason !== "string") {
    errors.push({ field: "reason", message: "reason must be a string" });
  }
  return errors;
}

/** Strict schema for POST /api/admin/reconcile. */
export function validateReconcile(body = {}) {
  const errors = [];
  if (!isPlainObject(body)) return [{ field: "body", message: "request body must be a JSON object" }];
  const hasOrder = typeof body.orderId === "string" && body.orderId.trim() !== "";
  const hasInvoice = typeof body.invoiceId === "string" && body.invoiceId.trim() !== "";
  const sweep = body.pending === true;
  if (!hasOrder && !hasInvoice && !sweep) {
    errors.push({ field: "orderId", message: "orderId, invoiceId, or pending:true is required" });
  }
  if (body.orderId !== undefined && body.orderId !== null && typeof body.orderId !== "string") {
    errors.push({ field: "orderId", message: "orderId must be a string" });
  }
  if (body.invoiceId !== undefined && body.invoiceId !== null && typeof body.invoiceId !== "string") {
    errors.push({ field: "invoiceId", message: "invoiceId must be a string" });
  }
  return errors;
}

/**
 * Marketer id: same rule as the preview ?m= handling — letters, digits,
 * space, hyphen, underscore, dot only, max 64 chars. Anything else is
 * stripped; an empty result becomes null.
 */
export function sanitizeMarketerId(value) {
  if (value === undefined || value === null) return null;
  const cleaned = String(value).replace(/[^A-Za-z0-9 _\-.]/g, "").trim().slice(0, 64);
  return cleaned === "" ? null : cleaned;
}
