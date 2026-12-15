# Dec14 Sprint Rider: 46-Coin Patient Pump.fun Momentum Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/nimonandang15/pump-sprint-dec14/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/nimonandang15/pump-sprint-dec14/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

A deterministic paper-trading bot for make.fun's `pumpfun-replay/v2`
template: 10 SOL of paper capital over a six-hour pump.fun window,
ranked by net PnL. Paper money only — nothing here trades for real.

## Strategy

Fresh bonding curves are mostly noise, so the bot never bids at birth.
It keeps a ledger on every newborn coin and waits for the tape to prove
demand several ways at once before spending a modest ticket:

- Age 100–200 slots since creation, at least 15 prints, at least 8
  distinct buyers
- Price at least 2.2x the opening curve price (virtual-reserve ratio);
  the bar eases to 1.8x if fewer than 20 coins have filled after
  40,000 slots, so the breadth guardrail is still met
- Net inflow at least 1.0 SOL with sellers at most half of gross flow
- Creator bought at most 1 SOL and has never sold; real SOL reserve
  at most 100 SOL
- Ticket 0.4 SOL, capped by the harness 1%-of-real-reserve order
  limit and skipped when that cap falls below 0.05 SOL
- Candidates ranked by lift, then net inflow, then buyer count; at
  most five open positions, one entry per coin, and no new risk if
  the marked bankroll drops under 5.5 SOL

## Exits (first rule that fires)

- Bank at 3.0x cost, cut at 0.4x cost
- Trailing fade: after peaking at 1.8x or better, sell on a fall to
  60% of that peak while still above 1.05x
- Maximum hold 900 slots, or 120 slots without a trade print

## Dev-window grade (local, kit `grade-local`, process driver)

Swept wide on the dev window (ticket size, entry lift bar, age
window, take-profit/stop, trailing fade, hold and quiet limits, flow
and buyer filters — 20 variants; the shipped settings were the local
optimum, with the stricter flow/buyer filters dev-neutral):

- Net PnL: **+1.865352029 SOL** on 10 SOL paper capital (+18.65%),
  versus 0 for holding cash and −0.019 SOL for the house
  equal-weight baseline on the same window
- 46 distinct mints, 46 round trips, 89 fills, win rate 41.3%
- Max drawdown: 11.98%
- Guardrails met: at least 20 round trips of 0.01 SOL or more,
  drawdown well under the 50% cap, net PnL above holding cash

## Layout

- `main.ts` — the bot (Node 22 TypeScript, no dependencies)
- `vendor/makefun-bot.ts` — the kit SDK shim, vendored byte-identical
- `LICENSE` — MIT
