// Arus Tenang Equities — pure strategy helpers.
// Cash-ballasted diversified basket, tuned for MPPM gamma=10:
// variance is punished hard, so gross exposure stays low and cash is ballast.

export const BASKET = [
  { symbol: "SPY", yahoo: "SPY", weight: 0.05 },
  { symbol: "QQQ", yahoo: "QQQ", weight: 0.03 },
  { symbol: "MSFT", yahoo: "MSFT", weight: 0.03 },
  { symbol: "AAPL", yahoo: "AAPL", weight: 0.025 },
  { symbol: "BRK.B", yahoo: "BRK-B", weight: 0.03 },
  { symbol: "JPM", yahoo: "JPM", weight: 0.025 },
  { symbol: "XOM", yahoo: "XOM", weight: 0.025 },
  { symbol: "UNH", yahoo: "UNH", weight: 0.025 },
  { symbol: "V", yahoo: "V", weight: 0.025 },
  { symbol: "COST", yahoo: "COST", weight: 0.025 },
];

export const DEFENSIVE = new Set(["SPY", "BRK.B", "XOM", "UNH", "COST", "V"]);

export function yahooSymbol(symbol) {
  const row = BASKET.find((b) => b.symbol === symbol);
  return row ? row.yahoo : symbol.replace(".", "-");
}

export function average(values) {
  const clean = values.filter((v) => Number.isFinite(v) && v > 0);
  if (!clean.length) return null;
  return clean.reduce((a, b) => a + b, 0) / clean.length;
}

// Regime from SPY vs previous close and its recent mean close.
export function regimeOf(spyPrice, spyPrevClose, spyCloses) {
  if (!Number.isFinite(spyPrice) || !Number.isFinite(spyPrevClose) || spyPrevClose <= 0) {
    return { name: "neutral", grossScale: 0.55, changePct: 0 };
  }
  const changePct = (spyPrice / spyPrevClose - 1) * 100;
  const mean = average(spyCloses || []);
  if (changePct <= -1) return { name: "defensive", grossScale: 0.3, changePct };
  if (spyPrice > spyPrevClose && (mean === null || spyPrice > mean)) {
    return { name: "risk-on", grossScale: 1, changePct };
  }
  return { name: "neutral", grossScale: 0.55, changePct };
}

// Risk scaling from equity vs starting cash, plus profit lock.
export function riskScale(equity, startingCash) {
  if (!Number.isFinite(equity) || !Number.isFinite(startingCash) || startingCash <= 0) {
    return { scale: 1, halt: false, reason: "unknown-equity" };
  }
  const pnlPct = (equity / startingCash - 1) * 100;
  if (pnlPct <= -2) return { scale: 0, halt: true, reason: "drawdown-flatten", pnlPct };
  if (pnlPct <= -1.2) return { scale: 0.4, halt: false, reason: "drawdown-cut", pnlPct };
  if (pnlPct >= 2.5) return { scale: 0.5, halt: false, reason: "profit-lock", pnlPct };
  return { scale: 1, halt: false, reason: "normal", pnlPct };
}

// Eastern-Time calendar parts for a Date, without any dependency.
export function etParts(date) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

// Calendar overlays: pre-weekend trim on 24 Dec, full flatten late 30 Dec.
export function calendarAction(date) {
  const et = etParts(date);
  if (et.month === 12 && et.day === 30 && et.minutes >= 15 * 60) {
    return { scale: 0, flatten: true, reason: "final-day-flatten", et };
  }
  if (et.month === 12 && et.day === 24 && et.minutes >= 12 * 60 + 30) {
    return { scale: 0.5, flatten: false, reason: "early-close-weekend-trim", et };
  }
  return { scale: 1, flatten: false, reason: "normal-day", et };
}

// Target notional per symbol. Defensive regime keeps only the calm subset,
// rescaled so total gross equals the defensive fraction of the full basket.
export function targetNotionals(equity, regime, extraScale = 1) {
  const targets = new Map();
  const fullGross = BASKET.reduce((a, b) => a + b.weight, 0);
  if (!Number.isFinite(equity) || equity <= 0 || extraScale <= 0) {
    for (const b of BASKET) targets.set(b.symbol, 0);
    return targets;
  }
  if (regime.name === "defensive") {
    const kept = BASKET.filter((b) => DEFENSIVE.has(b.symbol));
    const keptGross = kept.reduce((a, b) => a + b.weight, 0);
    const wanted = fullGross * regime.grossScale;
    for (const b of BASKET) {
      targets.set(b.symbol, DEFENSIVE.has(b.symbol)
        ? equity * wanted * (b.weight / keptGross) * extraScale
        : 0);
    }
    return targets;
  }
  for (const b of BASKET) {
    targets.set(b.symbol, equity * b.weight * regime.grossScale * extraScale);
  }
  return targets;
}

export function grossOf(targets, equity) {
  if (!equity) return 0;
  let sum = 0;
  for (const v of targets.values()) sum += v;
  return sum / equity;
}

// Decide one rebalance order, or null when inside the no-trade band.
export function planOrder({ symbol, target, currentValue, currentQty, price, equity }) {
  const diff = target - currentValue;
  const band = Math.max(250, 0.0035 * equity);
  if (Math.abs(diff) <= band) return null;
  if (target > 0 && Math.abs(diff) <= 0.12 * target) return null;
  if (diff > 0) {
    return { symbol, side: "buy", notional: round2(diff) };
  }
  if (!Number.isFinite(price) || price <= 0 || currentQty <= 0) return null;
  const qty = Math.min(currentQty, Math.abs(diff) / price);
  if (qty <= 0) return null;
  return { symbol, side: "sell", qty: round6(qty) };
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

export function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

export function validCommit8(value) {
  return typeof value === "string" && /^[0-9a-fA-F]{8}$/.test(value);
}

export function clientOrderId(commit8, n) {
  return `mf1.${String(commit8).toLowerCase()}.${n}`;
}
