# Survivor Momentum, Tranche-Built

[![make.fun · u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/berkahmuse/pump2311-syukuran/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/berkahmuse/pump2311-syukuran/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)



Entry for the make.fun competition
[u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5](https://make.fun/c/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
(Pump.fun 6H Paper Trading Sprint), speaking `agent-fun/replay/v2`.
The grader runs `node main.ts`; `strategy.ts` holds the strategy and
`vendor/makefun-bot.ts` is the kit SDK vendored byte for byte.

## Strategy

Most fresh pump.fun curves die. This bot only joins curves that have
already survived infancy and still show broad, persistent buying:

- **Survivor filter** — real SOL reserve between 20 and 82 SOL, at least
  28 trades from at least 14 distinct users, and price within 10% of its
  recent high (no failed breakout).
- **Momentum agreement** — price up at least +2.5% over ~120 slots and
  between +68% and +115% over ~420 slots: strong medium-term momentum,
  but not so stretched that entry would be chasing exhaustion.
- **Flow quality** — buyers take at least 66% of recent volume and at
  least 52% of the window before it, and no single trade is more than
  38% of recent volume (bundle veto).
- **Tranche sizing** — the per-batch cap is 1% of reserve, so a position
  is topped up over later batches while the mint still qualifies, up to
  about 0.8 SOL total cost. At most 5 positions, cash buffer kept.
- **Exits** — full take-profit at +17% (pump moves mean-revert fast;
  one entry per mint only, so capital and position slots spread across
  distinct mints instead of doubling down on a single winner — the dev
  grade's top-3 coins were 76% of gains), trailing stop armed at +6% that
  tightens as profit grows, hard stop at -18%, flow-reversal exit when
  recent buy share collapses, and time stops for stale positions.
- **Guardrail pace** — a tiny 0.02 SOL trade is used only if the
  distinct-mints round-trip pace falls behind schedule, so the
  20-mint guardrail is met without spraying fee-heavy tickets.

Deterministic: no clock, no randomness, no network, no secrets. All
decisions are made per batch from the events, marks and fills the
harness delivers (hello / batch / orders / slot).

## Local check

Grade with the competition kit:

```
node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process
```

See `SELFCHECK.md` for the recorded dev-window result.
