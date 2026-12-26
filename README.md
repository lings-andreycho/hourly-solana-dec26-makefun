# hourly-solana-dec26-makefun

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2) [![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/lings-andreycho/hourly-solana-dec26-makefun/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard) [![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/lings-andreycho/hourly-solana-dec26-makefun/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Entry for the make.fun bounty [Hourly Solana Trading Bot Sprint (Dec 26): Free Entry, Top 10 Paid](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2).

## Strategy

Deterministic TypeScript paper-trading bot for make.fun's hourly Solana bars (`solana-bars-1h`, forward 72h, ranked by net PnL, top 10 beating buy-and-hold). It rotates into the strongest confirmed trend across the seven symbols: a symbol is buyable only when its 5-bar EMA leads its 18-bar EMA by at least 0.2%, six-hour momentum is positive but not vertical (under +18%), and the latest close still holds above the fast average. Candidates are ranked by momentum, one clip per symbol, sized to the venue weight cap, no shorts.

Exits are mechanical and checked before entries every bar: trend rollover, a 4% hard stop, a 4.5% trailing give-back from the best close since entry, banking a +12% move, or flattening in the last bars of the window. A three-bar rest after each exit keeps chop from being re-bought immediately, no new entries open after bar 66, and an order that never fills is forgotten after three bars. Sitting in cash through a flat or falling tape is deliberate — the ranking bar is buy-and-hold.

## Run

```bash
node main.ts
```

Reads the replay protocol as JSON lines on stdin (`hello`, `batch`, `done`) and writes `reply` JSON lines with orders on stdout. Standard library only, no network, no randomness.

## License

MIT
