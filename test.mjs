// Offline assertions for the pure strategy helpers. Run: node test.mjs
import assert from "node:assert/strict";
import {
  BASKET, regimeOf, riskScale, calendarAction, targetNotionals,
  grossOf, planOrder, validCommit8, clientOrderId, yahooSymbol,
} from "./strategy.mjs";

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

check("basket has 10 names and 29% full gross", () => {
  assert.equal(BASKET.length, 10);
  const gross = BASKET.reduce((a, b) => a + b.weight, 0);
  assert.ok(Math.abs(gross - 0.29) < 1e-9, `gross=${gross}`);
});

check("yahoo symbol mapping for BRK.B", () => {
  assert.equal(yahooSymbol("BRK.B"), "BRK-B");
  assert.equal(yahooSymbol("SPY"), "SPY");
});

check("risk-on regime at full gross", () => {
  const r = regimeOf(692, 690, [685, 688, 690]);
  assert.equal(r.name, "risk-on");
  assert.equal(r.grossScale, 1);
  const targets = targetNotionals(100000, r, 1);
  assert.ok(Math.abs(grossOf(targets, 100000) - 0.29) < 1e-9);
  assert.equal(targets.get("SPY"), 5000);
});

check("neutral regime scales gross to 55%", () => {
  const r = regimeOf(687, 690, [685, 688, 690]);
  assert.equal(r.name, "neutral");
  const targets = targetNotionals(100000, r, 1);
  assert.ok(Math.abs(grossOf(targets, 100000) - 0.29 * 0.55) < 1e-9);
});

check("defensive regime keeps only calm names at 30% gross", () => {
  const r = regimeOf(680, 690, [690, 688, 685]);
  assert.equal(r.name, "defensive");
  const targets = targetNotionals(100000, r, 1);
  assert.ok(Math.abs(grossOf(targets, 100000) - 0.29 * 0.3) < 1e-9);
  assert.equal(targets.get("QQQ"), 0);
  assert.equal(targets.get("MSFT"), 0);
  assert.ok(targets.get("SPY") > 0);
  assert.ok(targets.get("BRK.B") > 0);
});

check("drawdown cuts and halts", () => {
  assert.equal(riskScale(99500, 100000).scale, 1);
  assert.equal(riskScale(98700, 100000).scale, 0.4);
  const halt = riskScale(97900, 100000);
  assert.equal(halt.halt, true);
  assert.equal(halt.scale, 0);
  assert.equal(riskScale(103000, 100000).scale, 0.5);
});

check("24 Dec afternoon trims, 30 Dec late flattens (ET)", () => {
  // 2026-12-24T18:00Z is 13:00 in New York (EST, UTC-5).
  const trim = calendarAction(new Date("2026-12-24T18:00:00Z"));
  assert.equal(trim.scale, 0.5);
  assert.equal(trim.flatten, false);
  // 2026-12-30T20:30Z is 15:30 in New York.
  const flat = calendarAction(new Date("2026-12-30T20:30:00Z"));
  assert.equal(flat.flatten, true);
  assert.equal(flat.scale, 0);
  const normal = calendarAction(new Date("2026-12-28T16:00:00Z"));
  assert.equal(normal.scale, 1);
});

check("no-trade band blocks small rebalances", () => {
  const small = planOrder({
    symbol: "SPY", target: 5000, currentValue: 4900,
    currentQty: 7.1, price: 690, equity: 100000,
  });
  assert.equal(small, null);
  const buy = planOrder({
    symbol: "SPY", target: 5000, currentValue: 0,
    currentQty: 0, price: 690, equity: 100000,
  });
  assert.deepEqual(buy, { symbol: "SPY", side: "buy", notional: 5000 });
  const sell = planOrder({
    symbol: "SPY", target: 0, currentValue: 6900,
    currentQty: 10, price: 690, equity: 100000,
  });
  assert.equal(sell.side, "sell");
  assert.equal(sell.qty, 10);
});

check("client order id tag format", () => {
  assert.equal(validCommit8("a1b2c3d4"), true);
  assert.equal(validCommit8("xyz"), false);
  assert.equal(validCommit8(""), false);
  assert.equal(clientOrderId("A1B2C3D4", 7), "mf1.a1b2c3d4.7");
  assert.match(clientOrderId("0123abcd", 42), /^mf1\.[0-9a-f]{8}\.\d+$/);
});

console.log(`all ${passed} checks passed`);
