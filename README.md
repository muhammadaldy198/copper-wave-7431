# Copper Wave

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/muhammadaldy198/copper-wave-7431/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/muhammadaldy198/copper-wave-7431/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

Bounty: https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750

A paper-trading bot for the pump.fun bonding-curve replay. It enters small
when a curve's real SOL reserve crosses a confirm level on broad buyer flow,
adds tranches only as reserve crosses higher ladder levels, and resets the
trigger after a position closes so a second wave on the same coin can be
traded again. Position size is a fraction of current equity, total cost per
coin is capped at a multiple of the first tranche, and realised-loss plus
drawdown budgets stop new entries when the window turns hostile.

Run with Node 22.18 or later: `node main.ts`. The protocol shim in
`vendor/` is the competition kit SDK, vendored unchanged. Paper money only;
no real funds are traded.
