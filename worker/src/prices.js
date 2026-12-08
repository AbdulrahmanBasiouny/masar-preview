// prices.js — the ONLY place price logic lives.
// Pure functions. They take the parsed programs.json data as a parameter
// and NEVER hardcode a price. The single source of truth is
// assets/data/programs.json (priceSar null = TBD "يحدد قبل الدفع",
// priceSar 0 = confirmed free).
//
// Amount semantics (documented, locked by tests):
// - total = programs.json priceSar for the mode.
// - plan "full":  now = total, later = 0.
// - plan "install" (default): now = firstPaymentSar (20%), later = remainingSar (80%).
// - A registration stores amount_sar = total; an order stores
//   amount_sar = now (the amount actually charged via Fawaterk).
// - The webhook amount must match the ORDER amount (now), exactly.

export function getProgram(programsData, slug) {
  if (!programsData || !Array.isArray(programsData.programs)) return null;
  return programsData.programs.find((p) => p.slug === slug) || null;
}

export function getPrice(programsData, slug, mode) {
  const program = getProgram(programsData, slug);
  if (!program || !program.modes || !program.modes[mode]) return null;
  return program.modes[mode];
}

export function isConfirmed(programsData, slug, mode) {
  const price = getPrice(programsData, slug, mode);
  return price !== null && price.priceSar !== null && price.priceSar !== undefined;
}

export function isTBD(programsData, slug, mode) {
  const program = getProgram(programsData, slug);
  if (!program) return false;
  const price = getPrice(programsData, slug, mode);
  return price === null || price.priceSar === null || price.priceSar === undefined;
}

export function isFree(programsData, slug, mode) {
  const price = getPrice(programsData, slug, mode);
  return price !== null && price.priceSar === 0;
}

/**
 * computeAmount(programsData, slug, mode, plan)
 * plan: "full" | "install" (default "install").
 * Returns { total, now, later } in SAR, or null if the program/mode is
 * missing. Throws an Error with code "TBD" if the price is null.
 * Throws an Error with code "BAD_PLAN" for an unknown plan.
 */
export function computeAmount(programsData, slug, mode, plan = "install") {
  const program = getProgram(programsData, slug);
  if (!program) return null;
  const price = getPrice(programsData, slug, mode);
  if (!price) return null;
  if (price.priceSar === null || price.priceSar === undefined) {
    const err = new Error("price to be determined before payment");
    err.code = "TBD";
    throw err;
  }
  const total = price.priceSar;
  if (plan === "full") return { total, now: total, later: 0 };
  if (plan === "install") {
    // Use the file's own firstPaymentSar/remainingSar (20%/80%) when
    // present; fall back to arithmetic so a file without them still works.
    const now = price.firstPaymentSar ?? Math.round(total * 0.2);
    const later = price.remainingSar ?? total - now;
    return { total, now, later };
  }
  const err = new Error(`unknown plan: ${plan}`);
  err.code = "BAD_PLAN";
  throw err;
}
