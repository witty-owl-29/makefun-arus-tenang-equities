#!/usr/bin/env node
// Arus Tenang Equities — live paper-trading bot for predicted.gg.
// Dry-run by default: orders are only planned and logged. Pass --live to POST.
// Env: CT_API_KEY (bearer, never logged), COMMIT8 (8 hex chars of the bound
// commit), BOT_STATE (state file path), MOCK=1 for an offline self-check.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  BASKET, yahooSymbol, regimeOf, riskScale, calendarAction,
  targetNotionals, planOrder, validCommit8, clientOrderId, etParts,
} from "./strategy.mjs";

const API = "https://api.predicted.gg";
const args = new Set(process.argv.slice(2));
const LIVE = args.has("--live");
const ONCE = args.has("--once");
const MOCK = process.env.MOCK === "1";
const POLL_MS = Math.max(60, Number(process.env.POLL_SECONDS || 300)) * 1000;
const STATE_PATH = process.env.BOT_STATE || "./bot-state.json";
const COMMIT8 = process.env.COMMIT8 || "";
const MAX_ORDERS = 12;

const MOCK_PRICES = {
  SPY: 690, QQQ: 610, MSFT: 480, AAPL: 270, "BRK.B": 500,
  JPM: 300, XOM: 120, UNH: 340, V: 340, COST: 920,
};

function log(event, fields = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadState() {
  try {
    if (existsSync(STATE_PATH)) return JSON.parse(readFileSync(STATE_PATH, "utf8"));
  } catch { /* a corrupt state file must not crash the loop */ }
  return { counter: 0, haltedDate: null };
}

function saveState(state) {
  try { writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + "\n"); }
  catch (err) { log("state-save-failed", { error: String(err.message || err) }); }
}

async function apiGet(path) {
  const res = await fetch(API + path, {
    headers: { Authorization: `Bearer ${process.env.CT_API_KEY}` },
  });
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`);
  return res.json();
}

async function apiPostOrder(body) {
  const res = await fetch(API + "/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.CT_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* keep raw status only */ }
  return { status: res.status, ok: res.ok, body: parsed };
}

// Yahoo chart feed: predicted.gg serves no quotes, so prices come from here.
async function yahooQuote(symbol) {
  if (MOCK) {
    const price = MOCK_PRICES[symbol] || 100;
    return { price, prevClose: price * 0.998, closes: [price * 0.995, price * 0.997, price] };
  }
  const yahoo = yahooSymbol(symbol);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahoo)}?range=5d&interval=15m`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`yahoo ${yahoo} -> ${res.status}`);
  const data = await res.json();
  const result = data?.chart?.result?.[0];
  const meta = result?.meta || {};
  const closes = result?.indicators?.quote?.[0]?.close || [];
  return {
    price: Number(meta.regularMarketPrice),
    prevClose: Number(meta.previousClose),
    closes: closes.filter((c) => Number.isFinite(c)),
  };
}

// Trading window: stock class open, regular session, from 10 minutes after
// the open until 15 minutes before the close. next_close carries the early
// close on 24 Dec automatically, so no hardcoded close time is needed.
function windowOpen(clock, now) {
  const stock = (clock?.classes || []).find((c) => c.asset_class === "stock");
  if (!stock) return { open: false, reason: "no-stock-clock" };
  if (!stock.open || stock.session !== "regular") {
    return { open: false, reason: `closed:${stock.session || "unknown"}` };
  }
  const et = etParts(now);
  if (et.minutes < 9 * 60 + 40) return { open: false, reason: "before-0940-et" };
  const closeMs = Date.parse(stock.next_close || "");
  if (Number.isFinite(closeMs) && now.getTime() > closeMs - 15 * 60 * 1000) {
    return { open: false, reason: "within-15m-of-close" };
  }
  return { open: true, reason: "regular-session", nextClose: stock.next_close };
}

async function fetchAccount() {
  if (MOCK) return { equity: "100000.00", cash: "100000.00", starting_cash: "100000.00" };
  return apiGet("/v1/account");
}

async function fetchPositions() {
  if (MOCK) return { items: [] };
  return apiGet("/v1/positions");
}

async function fetchClock(now) {
  if (MOCK) {
    const close = new Date(now.getTime() + 3 * 3600 * 1000).toISOString();
    return { classes: [{ asset_class: "stock", open: true, session: "regular", next_close: close }] };
  }
  return apiGet("/v1/clock");
}

function positionValue(pos, price) {
  const mv = Number(pos.market_value);
  if (Number.isFinite(mv) && mv !== 0) return mv;
  const qty = Number(pos.qty) || 0;
  const mark = Number(pos.mark_price);
  if (Number.isFinite(mark) && mark > 0) return qty * mark;
  if (Number.isFinite(price) && price > 0) return qty * price;
  return qty * (Number(pos.avg_cost) || 0);
}

async function runCycle(state) {
  const now = new Date();
  const et = etParts(now);
  if (!MOCK && !process.env.CT_API_KEY) {
    log("refused", { reason: "CT_API_KEY missing; use MOCK=1 for offline dry-run" });
    return;
  }
  if (LIVE && !validCommit8(COMMIT8)) {
    log("refused", { reason: "COMMIT8 must be 8 hex chars before any live order" });
    return;
  }
  const clock = await fetchClock(now);
  const win = MOCK ? { open: true, reason: "mock" } : windowOpen(clock, now);
  if (!win.open) {
    log("skip", { reason: win.reason, etDate: et.dateKey });
    return;
  }
  const account = await fetchAccount();
  const equity = Number(account.equity);
  const startingCash = Number(account.starting_cash);
  const positions = (await fetchPositions()).items || [];
  const bySymbol = new Map(positions.map((p) => [p.symbol, p]));

  const spy = await yahooQuote("SPY");
  const regime = regimeOf(spy.price, spy.prevClose, spy.closes);
  const risk = riskScale(equity, startingCash);
  const cal = calendarAction(now);
  const flatten = risk.halt || cal.flatten || state.haltedDate === et.dateKey;
  if (risk.halt) state.haltedDate = et.dateKey;

  const extra = flatten ? 0 : risk.scale * cal.scale;
  const targets = targetNotionals(equity, regime, extra);
  log("cycle", {
    mode: LIVE ? "live" : "dry-run", equity, regime: regime.name,
    spyChangePct: Number(regime.changePct.toFixed(3)),
    risk: risk.reason, calendar: cal.reason, flatten,
    positions: positions.length,
  });

  const plans = [];
  for (const row of BASKET) {
    const pos = bySymbol.get(row.symbol);
    const qty = pos ? Number(pos.qty) || 0 : 0;
    let price = row.symbol === "SPY" ? spy.price : null;
    if (price === null && (qty > 0 || targets.get(row.symbol) > 0)) {
      try { price = (await yahooQuote(row.symbol)).price; }
      catch (err) { log("quote-failed", { symbol: row.symbol, error: String(err.message || err) }); }
    }
    const currentValue = pos ? positionValue(pos, price) : 0;
    if (flatten && qty > 0) {
      plans.push({ symbol: row.symbol, side: "sell", qty: Math.round(qty * 1e6) / 1e6 });
      continue;
    }
    const plan = planOrder({
      symbol: row.symbol, target: targets.get(row.symbol),
      currentValue, currentQty: qty, price, equity,
    });
    if (plan) plans.push(plan);
  }
  if (flatten) {
    for (const pos of positions) {
      const qty = Number(pos.qty) || 0;
      if (qty > 0 && !BASKET.some((b) => b.symbol === pos.symbol)) {
        plans.push({ symbol: pos.symbol, side: "sell", qty: Math.round(qty * 1e6) / 1e6 });
      }
    }
  }
  // Sells first so cash is freed before buys in the same cycle.
  plans.sort((a, b) => (a.side === b.side ? 0 : a.side === "sell" ? -1 : 1));

  let sent = 0;
  for (const plan of plans.slice(0, MAX_ORDERS)) {
    state.counter += 1;
    const body = {
      client_order_id: clientOrderId(validCommit8(COMMIT8) ? COMMIT8 : "00000000", state.counter),
      symbol: plan.symbol,
      asset_class: "stock",
      side: plan.side,
      type: "market",
      time_in_force: "day",
    };
    if (plan.side === "buy") body.notional = plan.notional.toFixed(2);
    else body.qty = String(plan.qty);
    if (!LIVE) {
      log("planned-order", { ...body });
      continue;
    }
    const result = await apiPostOrder(body);
    sent += 1;
    log("order-result", {
      client_order_id: body.client_order_id, symbol: body.symbol,
      side: body.side, status: result.status, ok: result.ok,
    });
    if (sent < Math.min(plans.length, MAX_ORDERS)) await sleep(2000);
  }
  saveState(state);
  log("cycle-done", { planned: plans.length, sent });
}

async function main() {
  const state = loadState();
  log("start", { mode: LIVE ? "live" : "dry-run", once: ONCE, mock: MOCK, pollMs: POLL_MS });
  if (ONCE) {
    await runCycle(state);
    return;
  }
  for (;;) {
    try { await runCycle(state); }
    catch (err) { log("cycle-error", { error: String(err.message || err) }); }
    await sleep(POLL_MS);
  }
}

main().catch((err) => {
  log("fatal", { error: String(err.message || err) });
  process.exitCode = 1;
});
