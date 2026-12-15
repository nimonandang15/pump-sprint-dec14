// Dec14 Sprint Rider: a patient momentum bot for the pump.fun 6h paper replay.
// The harness says hello once, then sends one batch per slot; every reply is a
// list of orders decided from that batch alone, so the run is deterministic.
// Paper money only: 10 SOL of pretend capital, ranked by net PnL.
//
// Idea: a newborn bonding curve is mostly noise, so this bot never bids at
// birth. It keeps a small ledger on every fresh coin and only spends when the
// tape has proved demand several ways at once: the coin is 100-200 slots old,
// at least fifteen trades printed from at least eight distinct buyers, the curve
// price has lifted well above its opening print, net SOL inflow is real, and
// sellers are not dominating the flow. The creator must not have loaded up
// or dumped. One ticket per coin, at most five coins held at once.
//
// Exits are patient on purpose. Winners on pump.fun run far, so the bot banks
// at 3x cost, cuts at 0.4x, trails a fade after a strong peak, and otherwise
// lets a position ride up to 900 slots or until the tape goes quiet.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;
const TICKET_LAMPORTS = 400_000_000n;
const SMALLEST_TICKET = 50_000_000n;
const AGE_MIN_SLOTS = 100;
const AGE_MAX_SLOTS = 200;
const MIN_TRADES = 15;
const MIN_BUYERS = 8;
const LIFT_BAR = 2.2;
const LIFT_BAR_LATE = 1.8;
const LATE_AFTER_SLOTS = 40_000;
const BREADTH_TARGET = 20;
const MIN_NET_FLOW = 1.0;
const MAX_SELL_SHARE = 0.5;
const MAX_CREATOR_BUY = 1.0;
const MAX_REAL_RESERVE = 100;
const BANKROLL_FLOOR = 5.5;
const TAKE_PROFIT_X = 3.0;
const STOP_LOSS_X = 0.4;
const TRAIL_ARM_X = 1.8;
const TRAIL_KEEP = 0.6;
const TRAIL_FLOOR_X = 1.05;
const MAX_HOLD_SLOTS = 900;
const QUIET_SLOTS = 120;
const BUY_SLIPPAGE_BPS = 2500;
const SELL_SLIPPAGE_BPS = 10_000;

interface Ledger {
  bornSlot: number;
  openPrice: number;
  creator: string;
  trades: number;
  buyers: Set<string>;
  buyFlow: number;
  sellFlow: number;
  creatorBought: number;
  creatorSold: boolean;
  lastTradeSlot: number;
}

interface Held {
  entrySlot: number;
  peakX: number;
}

const ledgers = new Map<string, Ledger>();
const attempted = new Set<string>();
const heldInfo = new Map<string, Held>();
let firstSlot = -1;
let filledBuys = 0;

function curvePrice(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function solOf(lamports: bigint): number {
  return Number(lamports) / LAMPORTS;
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const orders: OrderInput[] = [];
    const caps = state.hello.caps;

    for (const fill of batch.fills) {
      if (fill.side === 'buy' && fill.status === 'filled') {
        filledBuys += 1;
        if (!heldInfo.has(fill.mint)) {
          heldInfo.set(fill.mint, { entrySlot: fill.slot, peakX: 1 });
        }
      }
      if (fill.side === 'buy' && fill.status !== 'filled') {
        attempted.delete(fill.mint);
      }
      if (fill.side === 'sell' && fill.status === 'filled') {
        heldInfo.delete(fill.mint);
      }
    }

    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        ledgers.set(event.mint, {
          bornSlot: event.slot,
          openPrice: curvePrice(
            BigInt(event.virtual_quote_reserves),
            BigInt(event.virtual_token_reserves),
          ),
          creator: event.creator,
          trades: 0,
          buyers: new Set<string>(),
          buyFlow: 0,
          sellFlow: 0,
          creatorBought: 0,
          creatorSold: false,
          lastTradeSlot: event.slot,
        });
      } else if (event.event === 'TradeEvent') {
        const book = ledgers.get(event.mint);
        if (book === undefined) continue;
        const size = Number(BigInt(event.quote_amount)) / LAMPORTS;
        book.trades += 1;
        book.lastTradeSlot = event.slot;
        if (event.is_buy) {
          book.buyers.add(event.user);
          book.buyFlow += size;
          if (event.user === book.creator) book.creatorBought += size;
        } else {
          book.sellFlow += size;
          if (event.user === book.creator) book.creatorSold = true;
        }
      }
    }

    const selling = new Set<string>();
    for (const pending of state.pending.values()) {
      if (pending.order.side === 'sell') selling.add(pending.order.mint);
    }

    let markedBankroll = solOf(state.cash);
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined) continue;
      const price = curvePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      markedBankroll += (Number(holding.token_amount) * price) / LAMPORTS;
    }

    for (const [mint, holding] of state.positions) {
      if (orders.length >= caps.max_orders_per_batch) break;
      if (selling.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const info = heldInfo.get(mint) ?? { entrySlot: slot, peakX: 1 };
      heldInfo.set(mint, info);
      const price = curvePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const value = (Number(holding.token_amount) * price) / LAMPORTS;
      const cost = solOf(holding.cost_lamports);
      const multiple = cost > 0 ? value / cost : 1;
      if (multiple > info.peakX) info.peakX = multiple;
      const book = ledgers.get(mint);
      const quietFor = book === undefined ? 0 : slot - book.lastTradeSlot;
      const trailed =
        info.peakX >= TRAIL_ARM_X &&
        multiple <= info.peakX * TRAIL_KEEP &&
        multiple > TRAIL_FLOOR_X;
      const shouldExit =
        multiple >= TAKE_PROFIT_X ||
        multiple <= STOP_LOSS_X ||
        trailed ||
        slot - info.entrySlot >= MAX_HOLD_SLOTS ||
        quietFor >= QUIET_SLOTS;
      if (!shouldExit) continue;
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
      selling.add(mint);
    }

    let freeSlots = caps.max_open_positions - state.committedPositionCount();
    let freeCash = state.freeCashLamports();
    const txFee = state.txFeeLamports();
    const elapsed = slot - firstSlot;
    const liftBar =
      elapsed >= LATE_AFTER_SLOTS && filledBuys < BREADTH_TARGET
        ? LIFT_BAR_LATE
        : LIFT_BAR;

    interface Candidate {
      mint: string;
      lift: number;
      netFlow: number;
      buyers: number;
    }
    const candidates: Candidate[] = [];

    if (markedBankroll >= BANKROLL_FLOOR && freeSlots > 0) {
      for (const [mint, book] of ledgers) {
        const age = slot - book.bornSlot;
        if (age < AGE_MIN_SLOTS || age > AGE_MAX_SLOTS) continue;
        if (attempted.has(mint) || state.positions.has(mint)) continue;
        if (book.trades < MIN_TRADES || book.buyers.size < MIN_BUYERS) continue;
        if (book.creatorSold || book.creatorBought > MAX_CREATOR_BUY) continue;
        const netFlow = book.buyFlow - book.sellFlow;
        if (netFlow < MIN_NET_FLOW) continue;
        const gross = book.buyFlow + book.sellFlow;
        if (gross <= 0 || book.sellFlow / gross > MAX_SELL_SHARE) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (solOf(curve.real_quote_reserves) > MAX_REAL_RESERVE) continue;
        if (book.openPrice <= 0) continue;
        const price = curvePrice(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const lift = price / book.openPrice;
        if (lift < liftBar) continue;
        candidates.push({ mint, lift, netFlow, buyers: book.buyers.size });
      }
    }

    candidates.sort(
      (a, b) => b.lift - a.lift || b.netFlow - a.netFlow || b.buyers - a.buyers,
    );

    for (const candidate of candidates) {
      if (freeSlots <= 0) break;
      if (orders.length >= caps.max_orders_per_batch) break;
      const cap = state.maxBuyLamports(candidate.mint);
      if (cap < SMALLEST_TICKET) continue;
      const amount = cap < TICKET_LAMPORTS ? cap : TICKET_LAMPORTS;
      if (freeCash < amount + txFee) continue;
      orders.push({
        side: 'buy',
        mint: candidate.mint,
        quote_lamports: amount,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      attempted.add(candidate.mint);
      freeCash -= amount + txFee;
      freeSlots -= 1;
    }

    if (slot % 500 === 0) {
      for (const [mint, book] of ledgers) {
        const stale = slot - book.bornSlot > AGE_MAX_SLOTS + MAX_HOLD_SLOTS;
        if (stale && !state.positions.has(mint)) ledgers.delete(mint);
      }
    }

    return orders;
  },
});
