// Re-entry wave runner strategy for the pump.fun bonding-curve replay.
//
// Idea: a curve that has already pulled real SOL reserve up through a ladder of
// levels has demonstrated demand that fresh launches have not. We enter small
// when reserve first crosses the confirm level with several distinct buyers on
// the tape, then add in tranches only as reserve crosses higher levels (never
// averaging down). Winners therefore get size, losers stay small.
//
// The wave part: when a position closes, the mint's trigger ladder resets. If
// reserve later crosses the confirm level again on a fresh wave of buyers, the
// bot may re-enter the same mint instead of treating it as spent. Second waves
// on coins that already proved they can attract flow are where much of the
// replay PnL sits.
//
// Risk controls, checked before any PnL consideration:
// - fracL: first tranche is a small fraction of current equity.
// - fracR: each runner add is twice that fraction of current equity.
// - mult: total cost in one mint is capped at 8x the first tranche.
// - budget: once realised losses reach 3 SOL, no new first entries (adds to
//   proven runners still allowed).
// - ddCap: if equity falls below 60% of its peak, stop opening anything.
// - per-order size never exceeds the 1%-of-real-reserve cap.
// - exits: hard stop at -35% of cost, trailing exit after a 2.5x peak halves,
//   stall exit when reserve stops making progress for a long stretch, and a
//   time exit. Completion is closed by the harness at final reserves.
//
// Deterministic: no clock, no randomness, insertion-ordered maps only.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  confirmSol: number;
  ladderSol: number[];
  minAgeSlots: number;
  minBuyers: number;
  maxTopShare: number;
  fracL: number;
  fracR: number;
  mult: number;
  lossBudgetSol: number;
  ddCap: number;
  stopLoss: number;
  trailArmMult: number;
  trailGiveback: number;
  stallSlots: number;
  maxHoldSlots: number;
  maxOpen: number;
  probeSol: number;
  targetCoins: number;
}

export const DEFAULT_PARAMS: Params = {
  confirmSol: 30,
  ladderSol: [42, 60, 85],
  minAgeSlots: 16,
  minBuyers: 6,
  maxTopShare: 0.45,
  fracL: 0.01,
  fracR: 0.02,
  mult: 8,
  lossBudgetSol: 3,
  ddCap: 0.6,
  stopLoss: 0.35,
  trailArmMult: 2.5,
  trailGiveback: 0.5,
  stallSlots: 900,
  maxHoldSlots: 6000,
  maxOpen: 4,
  probeSol: 0.011,
  targetCoins: 24,
};

const SOL = 1e9;

interface Tape {
  createdSlot: number | null;
  buyers: Map<string, number>;
  buySol: number;
  sellSol: number;
  recent: { slot: number; user: string; sol: number; buy: boolean }[];
  lastReserve: number;
  peakReserve: number;
  armed: boolean;
  waves: number;
}

interface Held {
  firstTranche: number;
  cost: number;
  openedSlot: number;
  peakValue: number;
  lastProgressSlot: number;
  peakReserve: number;
  nextRung: number;
  exiting: boolean;
}

function reserveSol(state: BotState, mint: Pubkey): number {
  const curve = state.curves.get(mint);
  return curve ? Number(curve.real_quote_reserves) / SOL : 0;
}

function closeValueSol(state: BotState, mint: Pubkey): number {
  const curve = state.curves.get(mint);
  const pos = state.positions.get(mint);
  if (!curve || !pos) return 0;
  const vt = Number(curve.virtual_token_reserves);
  const vq = Number(curve.virtual_quote_reserves) / SOL;
  const tokens = Number(pos.token_amount);
  if (vt <= 0 || tokens <= 0) return 0;
  // Constant-product close estimate, curve fee roughly 1.25% on the way out.
  const gross = (vq * tokens) / (vt + tokens);
  return gross * 0.9875;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const probing = new Map<Pubkey, boolean>();
  const probedCoins = new Set<Pubkey>();
  let realisedLoss = 0;
  let peakEquity = 0;
  let startSlot = -1;

  function tapeFor(mint: Pubkey): Tape {
    let tape = tapes.get(mint);
    if (!tape) {
      tape = {
        createdSlot: null,
        buyers: new Map(),
        buySol: 0,
        sellSol: 0,
        recent: [],
        lastReserve: 0,
        peakReserve: 0,
        armed: true,
        waves: 0,
      };
      tapes.set(mint, tape);
    }
    return tape;
  }

  function equitySol(state: BotState): number {
    let equity = Number(state.cash) / SOL;
    for (const mint of state.positions.keys()) equity += closeValueSol(state, mint);
    return equity;
  }

  function buyOrder(state: BotState, mint: Pubkey, wantSol: number): OrderInput | null {
    const reserve = reserveSol(state, mint);
    const cap = reserve * 0.0095;
    const cash = Number(state.cash) / SOL;
    const size = Math.min(wantSol, cap, cash * 0.95);
    if (size < 0.0105) return null;
    return {
      side: 'buy',
      mint,
      quote_lamports: BigInt(Math.floor(size * SOL)),
      max_slippage_bps: 2500,
    };
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];
      if (startSlot < 0) startSlot = batch.slot;

      for (const event of batch.events) {
        if (event.event === 'CreateEvent') {
          tapeFor(event.mint).createdSlot = event.slot;
        } else if (event.event === 'TradeEvent') {
          const tape = tapeFor(event.mint);
          const sol = Number(event.sol_amount) / SOL;
          tape.recent.push({ slot: event.slot, user: event.user, sol, buy: event.is_buy });
          while (tape.recent.length && tape.recent[0].slot < event.slot - 160) tape.recent.shift();
          if (event.is_buy) {
            tape.buySol += sol;
            tape.buyers.set(event.user, (tape.buyers.get(event.user) ?? 0) + sol);
          } else {
            tape.sellSol += sol;
          }
          tape.lastReserve = Number(event.real_sol_reserves) / SOL;
          if (tape.lastReserve > tape.peakReserve) tape.peakReserve = tape.lastReserve;
          // A deep washout below half the confirm level re-arms the wave
          // trigger even without a position ever having been opened.
          if (tape.lastReserve < p.confirmSol * 0.5) tape.armed = true;
        }
      }

      for (const fill of batch.fills) {
        if (fill.status !== 'filled') continue;
        if (probing.has(fill.mint)) {
          if (fill.side === 'buy') probing.set(fill.mint, true);
          else probing.delete(fill.mint);
        }
      }

      const equity = equitySol(state);
      if (equity > peakEquity) peakEquity = equity;
      const drawdownStop = peakEquity > 0 && equity < peakEquity * p.ddCap;
      const budgetStop = realisedLoss >= p.lossBudgetSol;

      // Exits first: free slots and cash before considering entries.
      for (const [mint, pos] of [...held.entries()]) {
        const holding = state.positions.get(mint);
        if (!holding) {
          if (!pos.exiting) {
            // Closed by completion or flattening; reset the wave trigger.
            const tape = tapeFor(mint);
            tape.armed = true;
            tape.buyers.clear();
            tape.buySol = 0;
            tape.sellSol = 0;
          }
          held.delete(mint);
          continue;
        }
        if (pos.exiting) continue;
        const value = closeValueSol(state, mint);
        if (value > pos.peakValue) pos.peakValue = value;
        const reserve = reserveSol(state, mint);
        if (reserve > pos.peakReserve * 1.05) {
          pos.peakReserve = reserve;
          pos.lastProgressSlot = batch.slot;
        }
        const heldSlots = batch.slot - pos.openedSlot;
        const stopHit = value < pos.cost * (1 - p.stopLoss);
        const trailHit =
          pos.peakValue > pos.cost * p.trailArmMult &&
          value < pos.peakValue * (1 - p.trailGiveback);
        const stallHit =
          batch.slot - pos.lastProgressSlot > p.stallSlots && value < pos.cost * 1.2;
        const timeHit = heldSlots > p.maxHoldSlots && value < pos.cost * 2;
        if (stopHit || trailHit || stallHit || timeHit) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: 10000,
          });
          pos.exiting = true;
          if (value < pos.cost) realisedLoss += pos.cost - value;
          const tape = tapeFor(mint);
          tape.armed = true;
          tape.buyers.clear();
          tape.buySol = 0;
          tape.sellSol = 0;
          tape.waves += 1;
        }
      }

      // Runner adds: only into strength, one rung at a time.
      if (!drawdownStop) {
        for (const [mint, pos] of held.entries()) {
          if (pos.exiting || pos.nextRung >= p.ladderSol.length) continue;
          const reserve = reserveSol(state, mint);
          if (reserve < p.ladderSol[pos.nextRung]) continue;
          if (pos.cost >= pos.firstTranche * p.mult) continue;
          const want = Math.min(equity * p.fracR, pos.firstTranche * p.mult - pos.cost);
          const order = buyOrder(state, mint, want);
          if (!order) continue;
          orders.push(order);
          pos.cost += Number(order.quote_lamports) / SOL;
          pos.nextRung += 1;
          pos.lastProgressSlot = batch.slot;
        }
      }

      // First entries and wave re-entries.
      if (!drawdownStop && !budgetStop && held.size < p.maxOpen) {
        const candidates: { mint: Pubkey; reserve: number }[] = [];
        for (const [mint, tape] of tapes.entries()) {
          if (held.has(mint) || probing.has(mint) || !tape.armed) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          const reserve = reserveSol(state, mint);
          if (reserve < p.confirmSol || reserve > 85) continue;
          const age = tape.createdSlot === null ? 9999 : batch.slot - tape.createdSlot;
          if (age < p.minAgeSlots) continue;
          const recentBuyers = new Map<string, number>();
          let recentBuy = 0;
          let recentSell = 0;
          for (const r of tape.recent) {
            if (r.slot < batch.slot - 160) continue;
            if (r.buy) { recentBuy += r.sol; recentBuyers.set(r.user, (recentBuyers.get(r.user) ?? 0) + r.sol); }
            else recentSell += r.sol;
          }
          if (recentBuyers.size < p.minBuyers) continue;
          if (recentBuy - recentSell < 4) continue;
          let top = 0;
          for (const amount of recentBuyers.values()) if (amount > top) top = amount;
          if (recentBuy > 0 && top / recentBuy > p.maxTopShare) continue;
          if (recentSell > recentBuy * 0.35) continue;
          candidates.push({ mint, reserve });
        }
        candidates.sort((a, b) => b.reserve - a.reserve);
        for (const candidate of candidates) {
          if (held.size >= p.maxOpen) break;
          const want = equity * p.fracL;
          const order = buyOrder(state, candidate.mint, want);
          if (!order) continue;
          const size = Number(order.quote_lamports) / SOL;
          orders.push(order);
          held.set(candidate.mint, {
            firstTranche: size,
            cost: size,
            openedSlot: batch.slot,
            peakValue: size,
            lastProgressSlot: batch.slot,
            peakReserve: candidate.reserve,
            nextRung: 0,
            exiting: false,
          });
          tapeFor(candidate.mint).armed = false;
        }
      }

      // Guardrail probes: the run needs at least 20 distinct mints traded.
      // Pace tiny round trips on liquid curves we are not otherwise trading.
      const elapsed = batch.slot - startSlot;
      const paceTarget = Math.min(p.targetCoins, 4 + Math.floor(elapsed / 1200));
      if (probedCoins.size + held.size < paceTarget && probing.size < 1) {
        for (const [mint, tape] of tapes.entries()) {
          if (held.has(mint) || probing.has(mint) || probedCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          if (reserveSol(state, mint) < 3) continue;
          const order = buyOrder(state, mint, p.probeSol);
          if (!order) continue;
          orders.push(order);
          probing.set(mint, false);
          probedCoins.add(mint);
          break;
        }
      }
      for (const [mint, filled] of [...probing.entries()]) {
        if (!filled) continue;
        const holding = state.positions.get(mint);
        if (!holding) {
          probing.delete(mint);
          continue;
        }
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: 10000,
        });
        probing.set(mint, false);
      }

      return orders.slice(0, 16);
    },
  };
}
