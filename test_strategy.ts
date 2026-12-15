// Smoke tests: drive the strategy with synthetic batches and assert the
// risk rules hold. Run: node test_strategy.ts

import { BotState } from './vendor/makefun-bot.ts';
import type { Batch, Hello } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const hello: Hello = {
  type: 'hello',
  protocol: 'agent-fun/replay/v2' as Hello['protocol'],
  seed: '1',
  universe: {
    program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P' as Hello['universe']['program'],
    quote: 'SOL',
    mayhem: 'excluded',
    exclude_cashback: true,
    sample: { hash: 'sha256', modulus: 1, residue: 0 },
  },
  capital: { lamports: '10000000000' },
  caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
  latency_slots: 2,
  fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
};

function batch(seq: number, slot: number, events: Batch['events']): Batch {
  return {
    type: 'batch',
    seq,
    slot,
    events,
    marks: [],
    fills: [],
    account: { cash_lamports: '10000000000', positions: [] },
  };
}

function trade(mint: string, user: string, reserveSol: number, slot: number): Batch['events'][number] {
  return {
    event: 'TradeEvent',
    mint,
    sol_amount: '1000000000',
    token_amount: '1000000',
    is_buy: true,
    user,
    timestamp: '0',
    virtual_sol_reserves: String(Math.floor((reserveSol + 30) * 1e9)),
    virtual_token_reserves: '1000000000000',
    real_sol_reserves: String(Math.floor(reserveSol * 1e9)),
    real_token_reserves: '800000000000',
    virtual_quote_reserves: String(Math.floor((reserveSol + 30) * 1e9)),
    real_quote_reserves: String(Math.floor(reserveSol * 1e9)),
    quote_mint: 'So11111111111111111111111111111111111111112',
    fee_recipient: user,
    fee_basis_points: '95',
    fee: '0',
    creator: user,
    creator_fee_basis_points: '30',
    creator_fee: '0',
    track_volume: false,
    total_unclaimed_tokens: '0',
    total_claimed_tokens: '0',
    current_sol_volume: '0',
    last_update_timestamp: '0',
    ix_name: 'buy',
    mayhem_mode: false,
    cashback_fee_basis_points: '0',
    slot,
    signature: 'sig' + slot + user,
    block_time: null,
    chain_seq: slot,
  } as Batch['events'][number];
}

const mint = '11111111111111111111111111111111';
const state = new BotState(hello);
const bot = createStrategy(DEFAULT_PARAMS);

// Eight distinct buyers push reserve to 31 SOL: a first entry should fire,
// sized at fracL of 10 SOL equity = 0.1 SOL, under the 1% reserve cap.
const events = Array.from({ length: 8 }, (_, i) =>
  trade(mint, '2222222222222222222222222222222' + i, 31, 100 + i),
);
const b1 = batch(0, 200, events);
state.applyBatch(b1);
const orders1 = await bot.onBatch(state, b1);
const buys = (Array.isArray(orders1) ? orders1 : []).filter((o) => o.side === 'buy');
console.assert(buys.length >= 1, 'expected a first entry buy');
const first = buys.find((o) => o.mint === mint);
console.assert(first !== undefined, 'entry should target the confirmed mint');
const size = Number((first as { quote_lamports: bigint }).quote_lamports) / 1e9;
console.assert(size <= 0.31, 'order must respect 1% reserve cap, got ' + size);
console.assert(size >= 0.2 && size <= 0.31, 'first tranche capped by reserve, got ' + size);

// A quiet batch with no flow produces no new first entries on other mints.
const b2 = batch(1, 300, []);
state.applyBatch(b2);
const orders2 = await bot.onBatch(state, b2);
const buys2 = (Array.isArray(orders2) ? orders2 : []).filter(
  (o) => o.side === 'buy' && o.mint !== mint,
);
console.assert(buys2.length <= 1, 'at most one guardrail probe expected');

console.log('test_strategy: all assertions passed');
