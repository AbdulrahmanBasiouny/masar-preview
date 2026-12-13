// pay.js — POST /api/pay/create + POST /api/pay/webhook.
//
// AMOUNT INTEGRITY (Qwen): the amount is ALWAYS computed server-side from
// programs.json; any browser-supplied amount is ignored. The approved
// amount charged now (order.amount_sar = first instalment for "install",
// full total for "full") is stored in D1 with the order, and the webhook
// must match it EXACTLY — a mismatched payment is rejected, the order is
// unchanged, and no enrolment is created.
//
// ONE REGISTRATION / ONE PENDING ORDER (workstream 3, 2026-12-08):
// pay/create REUSES the existing registration for the same trainee (or
// same email while anonymous) + program + mode instead of creating a
// second one — previously a register -> pay/create journey showed TWO
// registrations on the dashboard. It also reuses the pending order for
// that registration (same plan+mode): a double-click / retry returns the
// SAME order and payment URL and does NOT call Fawaterk again. A paid
// order -> 409 already_paid; a pending order with a different plan/mode
// -> 409 pending_order_exists (use the existing checkout or wait for it
// to fail). A failed order does not block a fresh attempt.
// The backstop for truly concurrent double-submits is the partial UNIQUE
// indexes in migration 0002 (one registration per trainee/email+program+
// mode; one pending order per registration): the loser's insert fails
// and the handler returns the winner's row.
//
// ATOMICITY: the paid webhook writes order + payment + enrolment +
// webhook_event in ONE dbBatch() (real D1: one implicit transaction;
// MockD1: snapshot/restore). A duplicate delivery can therefore never
// land half a payment or a second enrolment — and the UNIQUE constraints
// on payments.fawaterk_transaction_id / webhook_events.event_id /
// enrolments(active) are the second layer: a concurrent duplicate's
// batch fails and the handler answers duplicate/409 from the stored row.
//
// WEBHOOK HARDENING: the HMAC signature is verified STRICTLY BEFORE any
// DB write (and before any processing). Then timestamp freshness (5 min,
// only if a timestamp is carried — the exact Fawaterk timestamp field must
// be confirmed in staging) and replay protection (webhook_events table;
// duplicate event ID -> 409). Payment status is NEVER trusted from the
// browser — only from a verified webhook.
//
// IDOR / OWNERSHIP: if a traineeId is supplied it must match the
// authenticated session's trainee id (403 otherwise; 401 if unauthenticated).
// Without auth, the order is tied to the registration reference/email, not
// to an existing trainee account. The webhook updates orders by invoice id
// (server-side), never by a client-supplied trainee id.

import { dbAll, dbBatch, dbFirst, dbInsert, insertStatement, isUniqueViolation, updateStatement } from "./db.js";
import { computeAmount, getProgram, isFree, isTBD } from "./prices.js";
import { createFawaterkClient, extractWebhookTimestamp, getBaseUrl, isWebhookTimestampFresh, verifyWebhookSignature } from "./fawaterk.js";
import { authenticate } from "./auth.js";
import { errorResponse, generateReference, jsonResponse, nowIso, randomId, splitName } from "./util.js";
import { sanitizeMarketerId, validatePayCreate } from "./validation.js";
import { buildRegistration, ensureEnrolment, findRegistration, linkRegistrationToTrainee } from "./registrations.js";
import { formatPaymentForCRM, formatRegistrationForCRM } from "./crm.js";
import { enqueueCrmForward } from "./crm-outbox.js";

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function extractAmount(payload) {
  const raw =
    payload.amount ?? payload.Amount ?? payload.cartTotal ?? payload.total ??
    payload.paidAmount ?? payload.AmountPaid ?? payload.invoiceAmount ?? null;
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function extractStatus(payload) {
  const raw = payload.status ?? payload.Status ?? payload.paymentStatus ?? payload.TransactionStatus ?? payload.invoiceStatus ?? "";
  return String(raw).toLowerCase();
}

/** The pay/create success body for a paid order (fresh or reused). */
function paidOrderResponse(order, registration, amount, reused = false) {
  return {
    paymentUrl: order.payment_url,
    orderId: order.id,
    amountSar: order.amount_sar,
    totalSar: amount.total,
    firstPaymentSar: order.amount_sar,
    remainingSar: amount.total - order.amount_sar,
    plan: order.plan,
    reference: registration.reference,
    ...(reused ? { reused: true } : {}),
  };
}

export async function handlePayCreate(request, env, programs) {
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validatePayCreate(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);

  const mode = body.mode || "live";
  const plan = body.plan || "install";
  const program = getProgram(programs, body.programSlug);
  if (!program) return errorResponse(404, "program_not_found", `unknown program: ${body.programSlug}`);
  if (isTBD(programs, body.programSlug, mode)) {
    return errorResponse(400, "price_not_determined", "price to be determined before payment");
  }
  let amount;
  try {
    amount = computeAmount(programs, body.programSlug, mode, plan);
  } catch (e) {
    if (e.code === "TBD") return errorResponse(400, "price_not_determined", "price to be determined before payment");
    return errorResponse(400, "invalid_plan");
  }

  // ---- Ownership (IDOR): a supplied traineeId must belong to the caller.
  let trainee = null;
  const suppliedTraineeId = typeof body.traineeId === "string" && body.traineeId.trim() !== "" ? body.traineeId.trim() : null;
  const hasAuthHeader = Boolean(request.headers.get("authorization"));
  if (suppliedTraineeId) {
    if (!hasAuthHeader) return errorResponse(401, "unauthorized", "traineeId requires an authenticated session");
    trainee = await authenticate(request, env);
    if (!trainee) return errorResponse(401, "unauthorized");
    if (trainee.id !== suppliedTraineeId) return errorResponse(403, "forbidden", "traineeId does not belong to the authenticated trainee");
  } else if (hasAuthHeader) {
    trainee = await authenticate(request, env);
    if (!trainee) return errorResponse(401, "unauthorized");
  }

  const now = nowIso();
  const free = isFree(programs, body.programSlug, mode);
  const email = body.email.trim().toLowerCase();

  // ---- REUSE the registration for this trainee/email + program + mode.
  let registration = await findRegistration(env, {
    traineeId: trainee ? trainee.id : null,
    email,
    programSlug: body.programSlug,
    mode,
  });
  if (registration) {
    registration = await linkRegistrationToTrainee(env, registration, trainee ? trainee.id : null);
  } else {
    registration = buildRegistration({
      reference: generateReference("REG"),
      traineeId: trainee ? trainee.id : null,
      name: body.name,
      phone: body.phone,
      email,
      programSlug: body.programSlug,
      mode,
      marketerId: sanitizeMarketerId(body.marketerId),
      amountSar: amount.total,
      plan,
      status: free ? "free" : "pending",
    });
    try {
      await dbInsert(env.DB, "registrations", registration);
    } catch (e) {
      if (isUniqueViolation(e)) {
        // Concurrent double-submit: the other call won the insert.
        const existing = await findRegistration(env, {
          traineeId: trainee ? trainee.id : null,
          email,
          programSlug: body.programSlug,
          mode,
        });
        if (existing) registration = await linkRegistrationToTrainee(env, existing, trainee ? trainee.id : null);
        else throw e;
      } else {
        throw e;
      }
    }
  }

  // Queue the registration for the CRM (durable outbox; idempotent, so a
  // checkout-first journey and register->checkout both land exactly one
  // queue row). Never blocks payment creation.
  await enqueueCrmForward(env, formatRegistrationForCRM(registration));

  // ---- Free program: no Fawaterk call at all.
  if (free) {
    const existingFreeOrder = await dbFirst(
      env.DB,
      "SELECT * FROM orders WHERE registration_id = ? AND status = ?",
      [registration.id, "free"],
    );
    if (existingFreeOrder) {
      if (trainee) {
        await ensureEnrolment(env, { traineeId: trainee.id, programSlug: body.programSlug, mode, source: "free" });
      }
      return jsonResponse({ status: "free", amountSar: 0, totalSar: 0, orderId: existingFreeOrder.id, reference: registration.reference, reused: true });
    }
    const order = {
      id: randomId(),
      registration_id: registration.id,
      program_slug: body.programSlug,
      mode,
      plan,
      amount_sar: 0,
      currency: "SAR",
      fawaterk_invoice_id: null,
      fawaterk_invoice_key: null,
      payment_url: null,
      status: "free",
      created_at: now,
      updated_at: now,
    };
    // Order + enrolment land in ONE batch (no external call in between).
    const statements = [insertStatement("orders", order)];
    if (trainee) {
      const existingEnrol = await dbFirst(
        env.DB,
        "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND mode = ? AND status = ?",
        [trainee.id, body.programSlug, mode, "active"],
      );
      if (!existingEnrol) {
        statements.push(insertStatement("enrolments", {
          id: randomId(),
          trainee_id: trainee.id,
          program_slug: body.programSlug,
          mode,
          source: "free",
          status: "active",
          created_at: now,
        }));
      }
    }
    await dbBatch(env.DB, statements);
    return jsonResponse({ status: "free", amountSar: 0, totalSar: 0, orderId: order.id, reference: registration.reference });
  }

  // ---- Paid: reuse / guard the existing orders for this registration.
  const existingOrders = await dbAll(env.DB, "SELECT * FROM orders WHERE registration_id = ?", [registration.id]);
  const paidOrder = existingOrders.find((o) => o.status === "paid");
  if (paidOrder) {
    return jsonResponse({ error: "already_paid", orderId: paidOrder.id, detail: "this registration already has a paid order" }, 409);
  }
  const pendingOrder = existingOrders.find((o) => o.status === "pending");
  if (pendingOrder) {
    if (pendingOrder.plan === plan && pendingOrder.mode === mode) {
      // Double-click / retry: same order, same payment URL, no new
      // Fawaterk transaction.
      return jsonResponse(paidOrderResponse(pendingOrder, registration, amount, true));
    }
    return jsonResponse(
      { error: "pending_order_exists", orderId: pendingOrder.id, amountSar: pendingOrder.amount_sar, plan: pendingOrder.plan, detail: "a pending order already exists for this registration — use its payment URL" },
      409,
    );
  }

  // ---- Paid: create the Fawaterk transaction for the amount due NOW.
  let invoiceId = null;
  let invoiceKey = null;
  let paymentUrl = null;
  const mockMode = env.FAWATERK_MOCK === "1" || env.FAWATERK_MOCK === "true";
  if (mockMode) {
    // LOCAL-DEV ONLY, clearly marked. Never in production: returns a fake
    // payment URL without any network call.
    invoiceId = `MOCK-INV-${randomId().slice(0, 8).toUpperCase()}`;
    invoiceKey = "mock-key";
    paymentUrl = `${getBaseUrl(env)}/mock-checkout/${invoiceId}`;
  } else {
    const client = createFawaterkClient(env, env.__fetch || globalThis.fetch);
    const origin = new URL(request.url).origin;
    const customer = splitName(body.name);
    const tx = await client.createTransaction({
      customer: {
        first_name: customer.first_name,
        last_name: customer.last_name,
        email: body.email.trim().toLowerCase(),
        phone: body.phone.trim(),
      },
      cartItems: [{ name: program.name, price: amount.now, quantity: 1 }],
      cartTotal: amount.now,
      redirectionUrls: {
        successUrl: `${origin}/checkout.html?status=success`,
        failUrl: `${origin}/checkout.html?status=fail`,
        pendingUrl: `${origin}/checkout.html?status=pending`,
      },
      webhookUrl: `${origin}/api/pay/webhook`,
      payLoad: {
        programSlug: body.programSlug,
        mode,
        plan,
        traineeId: trainee ? trainee.id : null,
        registrationReference: registration.reference,
        registrationId: registration.id,
      },
    });
    invoiceId = tx.invoiceId;
    invoiceKey = tx.invoiceKey;
    paymentUrl = tx.paymentUrl;
  }

  const order = {
    id: randomId(),
    registration_id: registration.id,
    program_slug: body.programSlug,
    mode,
    plan,
    amount_sar: amount.now, // approved amount due now — webhook must match this exactly
    currency: "SAR",
    fawaterk_invoice_id: invoiceId,
    fawaterk_invoice_key: invoiceKey,
    payment_url: paymentUrl,
    status: "pending",
    created_at: now,
    updated_at: now,
  };
  try {
    await dbInsert(env.DB, "orders", order);
  } catch (e) {
    if (isUniqueViolation(e)) {
      // Concurrent double-submit: the other call's pending order won.
      // Return it instead of a second order / second charge.
      const winner = await dbFirst(
        env.DB,
        "SELECT * FROM orders WHERE registration_id = ? AND status = ?",
        [registration.id, "pending"],
      );
      if (winner) return jsonResponse(paidOrderResponse(winner, registration, amount, true));
    }
    throw e;
  }
  return jsonResponse(paidOrderResponse(order, registration, amount, false));
}

export async function handlePayWebhook(request, env, _programs, options = {}) {
  const rawBody = options.rawBody ?? (await request.text());
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return errorResponse(400, "invalid_json");
  }
  if (!payload || typeof payload !== "object") return errorResponse(400, "invalid_json");

  // ---- 1. STRICT signature verification BEFORE any DB write or processing.
  const signature =
    payload.hashKey ?? payload.transactionHashKey ?? payload.signature ??
    request.headers.get("x-fawaterk-signature") ?? request.headers.get("x-signature") ?? null;
  const secret = env.FAWATERK_WEBHOOK_SECRET;
  const valid = await verifyWebhookSignature(payload, signature, secret);
  if (!valid) return errorResponse(401, "invalid_signature", "webhook signature verification failed");

  // ---- 2. Timestamp freshness (only if a timestamp is carried).
  const tsMs = extractWebhookTimestamp(payload, request.headers);
  if (tsMs !== null && !isWebhookTimestampFresh(tsMs)) {
    return errorResponse(401, "stale_webhook", "webhook timestamp is older than 5 minutes");
  }

  // ---- 3. Locate the order server-side, by invoice id (never by a client id).
  const invoiceId = payload.InvoiceId ?? payload.invoiceId ?? payload.invoice_id ?? null;
  const transactionId = payload.TransactionId ?? payload.transactionId ?? payload.transaction_id ?? payload.fawaterk_transaction_id ?? null;
  let order = null;
  if (invoiceId) order = await dbFirst(env.DB, "SELECT * FROM orders WHERE fawaterk_invoice_id = ?", [String(invoiceId)]);
  if (!order && transactionId) {
    const paid = await dbFirst(env.DB, "SELECT * FROM payments WHERE fawaterk_transaction_id = ?", [String(transactionId)]);
    if (paid) order = await dbFirst(env.DB, "SELECT * FROM orders WHERE id = ?", [paid.order_id]);
  }
  if (!order) return errorResponse(404, "order_not_found");

  // ---- 4. AMOUNT INTEGRITY: exact match against the approved D1 amount.
  const paidAmount = extractAmount(payload);
  if (paidAmount !== null && paidAmount !== order.amount_sar) {
    return errorResponse(400, "amount_mismatch", "payment amount does not match the approved order amount");
  }

  // ---- 5. Replay protection: duplicate Fawaterk event ID.
  const eventId = payload.eventId ?? payload.event_id ?? payload.EventId ?? null;
  if (eventId) {
    const seen = await dbFirst(env.DB, "SELECT * FROM webhook_events WHERE event_id = ?", [String(eventId)]);
    if (seen) return errorResponse(409, "duplicate_event", "this webhook event was already processed");
  }

  const status = extractStatus(payload);
  const isPaid = ["paid", "success", "successful", "completed"].includes(status);
  const isFailed = ["failed", "failure", "cancelled", "canceled", "declined", "rejected"].includes(status);
  if (!isPaid && !isFailed) return errorResponse(400, "unknown_status", `unrecognised payment status: ${status || "(missing)"}`);

  const method = payload.PaymentMethod ?? payload.paymentMethod ?? payload.method ?? null;
  const now = nowIso();

  if (isFailed) {
    const statements = [updateStatement("orders", { status: "failed", updated_at: now }, "id = ?", [order.id])];
    if (eventId) {
      statements.push(insertStatement("webhook_events", { event_id: String(eventId), order_id: order.id, received_at: now, status: "failed" }));
    }
    try {
      await dbBatch(env.DB, statements);
    } catch (e) {
      if (isUniqueViolation(e) && eventId) {
        const seen = await dbFirst(env.DB, "SELECT * FROM webhook_events WHERE event_id = ?", [String(eventId)]);
        if (seen) return errorResponse(409, "duplicate_event", "this webhook event was already processed");
      }
      throw e;
    }
    return jsonResponse({ status: "failed", orderId: order.id });
  }

  // Paid: idempotency on the transaction id (no event id? still idempotent).
  const txId = transactionId ? String(transactionId) : invoiceId ? String(invoiceId) : null;
  if (txId) {
    const existingPaid = await dbFirst(env.DB, "SELECT * FROM payments WHERE fawaterk_transaction_id = ? AND status = ?", [txId, "paid"]);
    if (existingPaid) return jsonResponse({ status: "duplicate", orderId: order.id, message: "payment already processed" });
  }

  // ---- 6. Decide every write BEFORE the batch (no reads inside it).
  const registration = await dbFirst(env.DB, "SELECT * FROM registrations WHERE id = ?", [order.registration_id]);
  let enrolmentRow = null;
  if (registration && registration.trainee_id) {
    const existing = await dbFirst(
      env.DB,
      "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND mode = ? AND status = ?",
      [registration.trainee_id, order.program_slug, order.mode, "active"],
    );
    if (!existing) {
      enrolmentRow = {
        id: randomId(),
        trainee_id: registration.trainee_id,
        program_slug: order.program_slug,
        mode: order.mode,
        source: "payment",
        status: "active",
        created_at: now,
      };
    }
  }
  const payment = {
    id: randomId(),
    order_id: order.id,
    fawaterk_transaction_id: txId,
    method,
    amount_sar: order.amount_sar, // approved amount, not the payload amount
    currency: "SAR",
    status: "paid",
    raw_payload: rawBody,
    created_at: now,
  };
  // Order + payment + enrolment + event land in ONE atomic batch.
  const statements = [
    updateStatement("orders", { status: "paid", updated_at: now }, "id = ?", [order.id]),
    insertStatement("payments", payment),
  ];
  if (enrolmentRow) statements.push(insertStatement("enrolments", enrolmentRow));
  if (eventId) {
    statements.push(insertStatement("webhook_events", { event_id: String(eventId), order_id: order.id, received_at: now, status: "paid" }));
  }
  try {
    await dbBatch(env.DB, statements);
  } catch (e) {
    if (isUniqueViolation(e)) {
      // Concurrent duplicate delivery: the other delivery's batch won.
      if (txId) {
        const winner = await dbFirst(env.DB, "SELECT * FROM payments WHERE fawaterk_transaction_id = ? AND status = ?", [txId, "paid"]);
        if (winner) return jsonResponse({ status: "duplicate", orderId: order.id, message: "payment already processed" });
      }
      if (eventId) {
        const seen = await dbFirst(env.DB, "SELECT * FROM webhook_events WHERE event_id = ?", [String(eventId)]);
        if (seen) return errorResponse(409, "duplicate_event", "this webhook event was already processed");
      }
    }
    throw e;
  }
  // Queue the verified payment for the CRM (durable outbox, one attempt).
  // A CRM failure never un-pays the order or fails the webhook: the row
  // stays queued for /api/admin/crm-retry, and the CRM settles at most
  // one matching instalment (default-deny) when it does arrive.
  const crm = await enqueueCrmForward(env, formatPaymentForCRM({ ...order, status: "paid" }, payment));
  return jsonResponse({ status: "paid", orderId: order.id, crmForward: crm.status });
}
