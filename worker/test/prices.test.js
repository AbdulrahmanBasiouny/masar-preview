import test from "node:test";
import assert from "node:assert/strict";
import { computeAmount, getProgram, getPrice, isConfirmed, isFree, isTBD } from "../src/prices.js";
import { programs } from "./helpers.js";

test("prices: confirmed programs resolve from programs.json (no hardcoded prices)", () => {
  assert.equal(getProgram(programs, "pmp").name, "محترف إدارة المشاريع");
  assert.equal(getPrice(programs, "pmp", "live").priceSar, 1150);
  assert.equal(getPrice(programs, "pmp", "self").priceSar, 600);
  assert.equal(getPrice(programs, "mba", "live").priceSar, 5000);
  assert.equal(getPrice(programs, "aphri", "self").priceSar, 1700);
  assert.equal(getPrice(programs, "rmp", "live").priceSar, 3000);
  assert.equal(getProgram(programs, "nope"), null);
});

test("prices: install plan is 20% now / 80% later from the file", () => {
  assert.deepEqual(computeAmount(programs, "pmp", "live", "install"), { total: 1150, now: 230, later: 920 });
  assert.deepEqual(computeAmount(programs, "pmp", "self", "install"), { total: 600, now: 120, later: 480 });
  assert.deepEqual(computeAmount(programs, "mba", "live", "install"), { total: 5000, now: 1000, later: 4000 });
  assert.deepEqual(computeAmount(programs, "aphri", "self", "install"), { total: 1700, now: 340, later: 1360 });
  assert.deepEqual(computeAmount(programs, "rmp", "live", "install"), { total: 3000, now: 600, later: 2400 });
});

test("prices: full plan charges 100% now", () => {
  assert.deepEqual(computeAmount(programs, "pmp", "live", "full"), { total: 1150, now: 1150, later: 0 });
});

test("prices: free program is 0/0/0", () => {
  assert.equal(isFree(programs, "risk-management-workshop", "live"), true);
  assert.deepEqual(computeAmount(programs, "risk-management-workshop", "live", "install"), { total: 0, now: 0, later: 0 });
  assert.equal(isFree(programs, "pmp", "live"), false);
});

test("prices: TBD programs throw with code TBD", () => {
  assert.equal(isTBD(programs, "grcp", "live"), true);
  assert.equal(isTBD(programs, "dba", "self"), true);
  assert.equal(isConfirmed(programs, "grcp", "live"), false);
  assert.equal(isConfirmed(programs, "pmp", "live"), true);
  assert.throws(() => computeAmount(programs, "grcp", "live", "install"), (e) => e.code === "TBD");
});

test("prices: unknown program returns null; unknown plan throws BAD_PLAN", () => {
  assert.equal(computeAmount(programs, "nope", "live", "install"), null);
  assert.throws(() => computeAmount(programs, "pmp", "live", "weekly"), (e) => e.code === "BAD_PLAN");
});
