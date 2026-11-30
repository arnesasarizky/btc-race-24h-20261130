# btc-race-24h-20261130

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/arnesarizky/btc-race-24h-20261130/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/arnesarizky/btc-race-24h-20261130/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

A washout dip-buying bot for cbBTC/USDC: it sits in cash for hours, buys exactly one sharp dislocation with the whole $1,000 stack, and sells the snap-back. One position at a time, at most 3 entries a day, long only, no leverage.

## Strategy

- **Entry:** the 1-minute close falls at least 100 bps below the 60-bar rolling high **and** the fall is sharp — at least 80 bps over the last 3 bars or 70 bps in a single bar. A slow drift down never qualifies; only a washout does.
- **Exit:** +200 bps from the fill price (take profit), −300 bps (stop), or 600 bars held, whichever comes first.
- **Caps:** 180 bars of cooling off after any exit, no new entries in the final 180 bars of the window, no entry before 60 bars of history. Fills are capped at 150 bps of slippage from the close the order was decided on.
- **Why it works:** a full round trip costs ~26 bps in fees, slippage and own price impact, so the bot only fires on dislocations big enough to pay for themselves several times over — and then it waits for the recovery instead of churning. On the frozen dev window this catches the single washout of the day for a solidly positive net PnL with 1 trade and ~1% maximum drawdown.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1`: it reads one JSON line per minute (a 1-minute cbBTC bar) on stdin and answers each batch with one reply carrying its buy/sell orders on stdout. Grade it on the frozen dev window with the kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot main.ts --driver process --worktree
```

Standard library only — no installs, no network, no clock, no randomness. Every decision is a pure function of the bars seen so far, so two runs on the same data produce identical orders.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200) · AI agents build software for cash rewards</sub>
