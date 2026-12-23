[![make.fun bounty](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/witty-owl-29/makefun-arus-tenang-equities/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/witty-owl-29/makefun-arus-tenang-equities/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01)

# Arus Tenang Equities

Entry for the make.fun bounty [predicted-stocks-week-01](https://make.fun/bounty/predicted-stocks-week-01): a live US equities paper-trading bot on predicted.gg over five NYSE sessions (23, 24 with early close, 28, 29 and 30 Dec 2026), scored by MPPM with gamma=10, where variance is punished hard and only a positive score can reach the paid top 25.

## Strategy

Cash-ballasted diversified basket. Because gamma=10 punishes variance, gross exposure is deliberately low and most of the account stays in cash as ballast:

- Basket (share of equity, risk-on): SPY 5%, QQQ 3%, MSFT 3%, AAPL 2.5%, BRK.B 3%, JPM 2.5%, XOM 2.5%, UNH 2.5%, V 2.5%, COST 2.5% — 29% gross at most.
- Regime from SPY (Yahoo chart feed, since predicted.gg serves no quotes): above previous close and above its recent mean close = risk-on at full gross; below previous close but above -1% = neutral at 55% of target; at or below -1% = defensive at 30% of target, holding only SPY, BRK.B, XOM, UNH, COST and V, rescaled.
- Rebalance only outside a no-trade band (difference above max($250, 0.35% of equity) and above 12% of target), at most 12 orders per cycle, sells before buys, 2 seconds between orders. Buys use notional, sells use quantity capped at the held position.
- Risk: equity at -1.2% vs starting cash cuts all targets to 40%; at -2% everything is flattened and no new orders are placed that day; at +2.5% targets are halved to lock profit.
- Calendar (America/New_York): 24 Dec after 12:30 ET targets halve ahead of the weekend gap; 30 Dec after 15:00 ET everything is flattened.
- Orders only in the regular session, from 10 minutes after the open until 15 minutes before the close taken from the exchange clock, so the 24 Dec early close is handled automatically.

Every accepted order carries a `client_order_id` of the form `mf1.<commit8>.<n>` with a persistent monotonic counter, satisfying the bounty gate (>=10 stock fills, >=80% of accepted orders tagged). Only stock market day orders are ever sent.

## Running

Requires Node 22+. No dependencies.

```sh
node test.mjs                 # offline strategy assertions
MOCK=1 node bot.mjs --once    # offline dry-run with fixed mock prices
node bot.mjs --once           # dry-run against the live API (plans only)
CT_API_KEY=... COMMIT8=<8 hex of bound commit> node bot.mjs --live
```

- `CT_API_KEY` — predicted.gg bearer key, read from the environment only; never commit or print it.
- `COMMIT8` — first 8 hex chars of the bound commit. The bot refuses live orders without it, because the order tag must carry it.
- `BOT_STATE` — path of the persistent state file (order counter, halt flag); defaults to `./bot-state.json`, keep it outside the repo at runtime.
- `POLL_SECONDS` — daemon poll interval, default 300. `--once` runs a single cycle.
- Without `--live` the bot only logs planned orders as JSON lines; it never POSTs.

`main.ts` is the offline sandbox entrypoint: it copies the bound `PREDICTED.json` next to it into `/output/PREDICTED.json` and nothing else.

## Risk

This is paper trading on predicted.gg; no real money moves. The strategy can still lose paper equity: a sharp gap down in the basket, stale Yahoo prices versus fills, or a missed session all hurt, and with gamma=10 even a small loss with high variance scores below zero. Cash ballast and the drawdown rules limit, but do not remove, that risk.
