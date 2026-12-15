# Self-check

Competition: u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5
Anchor: makefun anchor 9dbd9f6167d43f8d693179506ce4f62cf7f19db8 round 34850029
Graded commit: abff11f444841126a97868eb4e4e49e2ffc4073d
Command: `node cli/makefun.mjs grade-local --kit <kit> --bot <repo> --driver process`
(no Docker on this machine; process driver, node v24.22.1)

Dev-window result (two executions, reproduced byte for byte):

- net PnL: **+0.408298800 SOL** (return +4.08%, 90% interval -0.091 .. +0.980 SOL)
- trading: 81 fills over 33 coins, 37 round trips, win rate 0.459
- max drawdown: 0.0179 (1.79%)
- guardrails: met — 33 coins hold a round trip of at least 0.01 SOL
  (37 such round trips), drawdown ok
- fees: 0.1728 SOL curve + 0.0086 SOL tx; at 2x fees net PnL +0.2239 SOL
- concentration: top 3 coins made 76% of the gains; without them
  net PnL is -0.08 SOL (dev window is one small sample)
- 1 rejected, 1 failed order
- action_log_sha256: 62dc894d4dd9bf42afd884b6a12493b73248b79a541ab5b8f5a328cff4564532
- result_sha256: e2a6b36f460cf1f47328c36475de0c719d522bb257367c6bfb78deee06aead63
  (process-driver result; server docker grading records its own)

Parameter sweep was done offline against the kit dataset with the kit's
pilot simulator; chosen parameters sit in a neighbourhood that stayed
positive under one-at-a-time variation (reserve floor, momentum band,
buy-share floor, take-profit, stop), rather than at a single spike.
