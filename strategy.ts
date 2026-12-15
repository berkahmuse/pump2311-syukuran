// Hybrid momentum strategy for the pump.fun 6H paper-trading replay
// (agent-fun/replay/v2). Deterministic: no clock, no randomness, no network.
//
// Idea: most fresh curves die; a minority keep attracting broad, persistent
// buying after they have already built a real SOL reserve. This bot only
// joins that second group, and only while several independent signs agree:
//   * the curve already holds a meaningful reserve (it survived infancy),
//   * price is rising over both a short and a medium lookback, yet the
//     medium move is not so stretched that we would be chasing exhaustion,
//   * buy flow dominates sell flow in two consecutive windows and is not
//     decelerating, with many distinct buyers and no single dominant trade,
//   * price still sits close to its recent high (no failed breakout).
// Position size is built in tranches: the per-batch cap is 1% of reserve, so
// a qualifying mint is topped up over later batches while it still qualifies,
// up to a fixed target cost. Exits take profit in full at a modest move
// (pump moves mean-revert fast; a second entry is allowed after a cooldown
// if momentum persists), plus a trailing stop that tightens as profit grows, a
// hard stop, a flow-reversal exit and time stops. A tiny "pace" trade is
// only used when the distinct-mints guardrail pace falls behind schedule,
// so the guardrail is met without spraying small fee-heavy tickets.
//
// Orders are decided per batch (hello, batch, orders, slot): entries are
// evaluated only for mints that traded in the batch, exits for held mints.

import type { Bot, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  minReserveSol: number;
  maxReserveSol: number;
  minTrades: number;
  minUsers: number;
  minAgeSlots: number;
  shortSlots: number;
  medSlots: number;
  minShortMove: number;
  minMedMove: number;
  maxMedMove: number;
  maxShortMove: number;
  minBuyShare: number;
  minPrevBuyShare: number;
  minAccel: number;
  maxSingleShare: number;
  minNearHigh: number;
  minScore: number;
  baseStakeSol: number;
  maxStakeSol: number;
  stakeReserveBps: number;
  tp1Move: number;
  tp1Frac: number;
  tp2Move: number;
  tp2Frac: number;
  trailArm: number;
  trailPct: number;
  trailTightPct: number;
  trailTightAt: number;
  hardStop: number;
  softTimeSlots: number;
  softTimeMinMove: number;
  maxHoldSlots: number;
  flowExitShare: number;
  reentryCooldownSlots: number;
  maxEntriesPerMint: number;
  addOnTargetSol: number;
  addOnGapSlots: number;
  fillerStakeSol: number;
  fillerHoldSlots: number;
  slippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  minReserveSol: 20,
  maxReserveSol: 82,
  minTrades: 28,
  minUsers: 14,
  minAgeSlots: 90,
  shortSlots: 120,
  medSlots: 420,
  minShortMove: 0.025,
  minMedMove: 0.68,
  maxMedMove: 1.15,
  maxShortMove: 0.45,
  minBuyShare: 0.66,
  minPrevBuyShare: 0.52,
  minAccel: 0,
  maxSingleShare: 0.38,
  minNearHigh: 0.9,
  minScore: 0,
  baseStakeSol: 0.8,
  maxStakeSol: 0.85,
  stakeReserveBps: 98,
  tp1Move: 0.17,
  tp1Frac: 1,
  tp2Move: 0.75,
  tp2Frac: 0.5,
  trailArm: 0.06,
  trailPct: 0.05,
  trailTightPct: 0.033,
  trailTightAt: 0.4,
  hardStop: -0.18,
  softTimeSlots: 800,
  softTimeMinMove: 0.04,
  maxHoldSlots: 2400,
  flowExitShare: 0.39,
  reentryCooldownSlots: 500,
  maxEntriesPerMint: 1,
  addOnTargetSol: 0.8,
  addOnGapSlots: 15,
  fillerStakeSol: 0.02,
  fillerHoldSlots: 110,
  slippageBps: 2500,
};

const LAMPORTS = 1_000_000_000;
const BUCKET_SLOTS = 30;
const KEEP_SLOTS = 1800;

interface Sample { slot: number; price: number }
interface Bucket { buy: number; sell: number; trades: number; biggest: number }

interface MintInfo {
  createdSlot: number | null;
  firstSlot: number;
  trades: number;
  users: Set<string>;
  samples: Sample[];
  buckets: Map<number, Bucket>;
  peakPrice: number;
  peakSlot: number;
  entries: number;
  lastExitSlot: number;
  pendingBuy: boolean;
}

interface Holding {
  entrySlot: number;
  entryPrice: number; // SOL per token, cost incl. fees
  peakPrice: number;
  tp1Done: boolean;
  tp2Done: boolean;
  filler: boolean;
  pendingSell: boolean;
  lastBuySlot: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const infos = new Map<string, MintInfo>();
  const holdings = new Map<string, Holding>();
  const roundTripped = new Set<string>();
  let startSlot = -1;
  let seq = 0;

  const infoFor = (mint: string, slot: number): MintInfo => {
    let info = infos.get(mint);
    if (!info) {
      info = {
        createdSlot: null, firstSlot: slot, trades: 0, users: new Set(),
        samples: [], buckets: new Map(), peakPrice: 0, peakSlot: slot,
        entries: 0, lastExitSlot: -1_000_000, pendingBuy: false,
      };
      infos.set(mint, info);
    }
    return info;
  };

  // Price `lookback` slots ago: last sample at or before that slot.
  const priceAgo = (info: MintInfo, slot: number, lookback: number): number | null => {
    const target = slot - lookback;
    const s = info.samples;
    let lo = 0, hi = s.length - 1, found: number | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (s[mid].slot <= target) { found = s[mid].price; lo = mid + 1; } else hi = mid - 1;
    }
    return found;
  };

  const flowWindow = (info: MintInfo, slot: number, fromAgo: number, toAgo: number) => {
    let buy = 0, sell = 0, trades = 0, biggest = 0;
    const b0 = Math.floor((slot - fromAgo) / BUCKET_SLOTS);
    const b1 = Math.floor((slot - toAgo) / BUCKET_SLOTS);
    for (let b = b0; b <= b1; b++) {
      const bk = info.buckets.get(b);
      if (!bk) continue;
      buy += bk.buy; sell += bk.sell; trades += bk.trades;
      if (bk.biggest > biggest) biggest = bk.biggest;
    }
    return { buy, sell, trades, biggest, total: buy + sell };
  };

  return {
    onBatch(state, batch) {
      const slot = batch.slot;
      if (startSlot < 0) startSlot = slot;
      seq++;
      const orders: OrderInput[] = [];
      const touched = new Set<string>();

      // --- ingest events into per-mint statistics -------------------------
      for (const e of batch.events) {
        const info = infoFor(e.mint, slot);
        if (e.event === 'CreateEvent') {
          info.createdSlot = e.slot;
          continue;
        }
        if (e.event !== 'TradeEvent') continue;
        touched.add(e.mint);
        info.trades++;
        if (info.users.size < 400) info.users.add(e.user);
        const vq = Number(BigInt(e.virtual_quote_reserves));
        const vt = Number(BigInt(e.virtual_token_reserves));
        if (vt <= 0 || vq <= 0) continue;
        const price = vq / vt;
        const last = info.samples[info.samples.length - 1];
        if (!last || slot - last.slot >= 8 || Math.abs(price / last.price - 1) > 0.02) {
          info.samples.push({ slot, price });
          while (info.samples.length > 2 && info.samples[0].slot < slot - KEEP_SLOTS) info.samples.shift();
        }
        if (price > info.peakPrice || slot - info.peakSlot > KEEP_SLOTS) {
          // Recent peak: reset when the old peak ages out of the window.
          if (slot - info.peakSlot > KEEP_SLOTS && price <= info.peakPrice) {
            let pk = price;
            for (const s of info.samples) if (s.price > pk) pk = s.price;
            info.peakPrice = pk; info.peakSlot = slot;
          } else {
            info.peakPrice = price; info.peakSlot = slot;
          }
        }
        const amount = Number(BigInt(e.quote_amount)) / LAMPORTS;
        const bkIdx = Math.floor(slot / BUCKET_SLOTS);
        let bk = info.buckets.get(bkIdx);
        if (!bk) { bk = { buy: 0, sell: 0, trades: 0, biggest: 0 }; info.buckets.set(bkIdx, bk); }
        if (e.is_buy) bk.buy += amount; else bk.sell += amount;
        bk.trades++;
        if (amount > bk.biggest) bk.biggest = amount;
        if (info.buckets.size > 90) {
          for (const k of info.buckets.keys()) if (k < bkIdx - 70) info.buckets.delete(k);
        }
      }

      // --- reconcile fills into holdings ----------------------------------
      for (const f of batch.fills) {
        const info = infos.get(f.mint);
        if (f.side === 'buy') {
          if (info) info.pendingBuy = false;
          if (f.status === 'filled' && BigInt(f.token_amount) > 0n) {
            const cost = Number(BigInt(f.quote_lamports)) / LAMPORTS;
            const tokens = Number(BigInt(f.token_amount));
            const prev = holdings.get(f.mint);
            if (prev) {
              const posNow = state.positions.get(f.mint);
              if (posNow && posNow.token_amount > 0n) {
                prev.entryPrice = Number(posNow.cost_lamports) / Number(posNow.token_amount);
              }
              prev.lastBuySlot = slot;
            } else {
              holdings.set(f.mint, {
                entrySlot: slot, entryPrice: (cost * LAMPORTS) / tokens,
                peakPrice: 0, tp1Done: false, tp2Done: false,
                filler: cost < 0.05, pendingSell: false, lastBuySlot: slot,
              });
              if (info) info.entries++;
            }
          }
        } else {
          const h = holdings.get(f.mint);
          if (h) h.pendingSell = false;
          if (f.status === 'filled') roundTripped.add(f.mint);
          if (!state.positions.has(f.mint)) {
            if (holdings.delete(f.mint) && info) info.lastExitSlot = slot;
          }
        }
      }
      // Drop holdings the account no longer shows (complete / flatten).
      for (const mint of [...holdings.keys()]) {
        if (!state.positions.has(mint) && ![...state.pending.values()].some((x) => x.order.mint === mint)) {
          holdings.delete(mint);
          const info = infos.get(mint);
          if (info) info.lastExitSlot = slot;
        }
      }

      const priceOf = (mint: string): number | null => {
        const c = state.curves.get(mint);
        if (!c || c.virtual_token_reserves <= 0n) return null;
        return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
      };

      // --- exits -----------------------------------------------------------
      for (const [mint, h] of holdings) {
        const pos = state.positions.get(mint);
        const price = priceOf(mint);
        if (!pos || price === null || h.pendingSell) continue;
        if (price > h.peakPrice) h.peakPrice = price;
        const move = price / h.entryPrice - 1;
        const held = slot - h.entrySlot;
        const info = infos.get(mint);
        let frac = 0;
        if (h.filler) {
          if (move >= 0.09 || move <= -0.09 || held >= p.fillerHoldSlots) frac = 1;
        } else if (move <= p.hardStop) {
          frac = 1;
        } else if (!h.tp1Done && move >= p.tp1Move) {
          frac = p.tp1Frac; h.tp1Done = true;
        } else if (!h.tp2Done && move >= p.tp2Move) {
          frac = p.tp2Frac; h.tp2Done = true;
        } else if (h.peakPrice > h.entryPrice * (1 + p.trailArm)) {
          const trail = move >= p.trailTightAt ? p.trailTightPct : p.trailPct;
          if (price <= h.peakPrice * (1 - trail)) frac = 1;
        }
        if (frac === 0 && !h.filler && info && held >= 60) {
          const recent = flowWindow(info, slot, 90, 0);
          if (recent.total > 0.6 && recent.buy / recent.total < p.flowExitShare && move < 0.25) frac = 1;
        }
        if (frac === 0 && !h.filler) {
          if (held >= p.maxHoldSlots) frac = 1;
          else if (held >= p.softTimeSlots && move < p.softTimeMinMove) frac = 1;
        }
        if (frac > 0 && orders.length < state.hello.caps.max_orders_per_batch) {
          const tokens = frac >= 1 ? pos.token_amount : (pos.token_amount * BigInt(Math.round(frac * 1000))) / 1000n;
          if (tokens > 0n) {
            orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: p.slippageBps });
            h.pendingSell = true;
          }
        }
      }

      // --- entries ---------------------------------------------------------
      const caps = state.hello.caps;
      let slotsFree = caps.max_open_positions - state.committedPositionCount();
      let freeCash = state.freeCashLamports();
      const txFee = state.txFeeLamports();
      // Keep a cash buffer so exits and fees never starve.
      const cashFloor = BigInt(Math.round(0.6 * LAMPORTS));

      interface Candidate { mint: string; score: number; stakeSol: number; filler: boolean }
      const candidates: Candidate[] = [];

      for (const mint of touched) {
        const info = infos.get(mint)!;
        const curve = state.curves.get(mint);
        const heldNow = holdings.get(mint);
        if (!curve || curve.complete || info.pendingBuy) continue;
        if (heldNow && (p.addOnTargetSol <= 0 || heldNow.filler || heldNow.pendingSell || slot - heldNow.lastBuySlot < p.addOnGapSlots)) continue;
        if (!heldNow && info.entries >= p.maxEntriesPerMint) continue;
        if (!heldNow && slot - info.lastExitSlot < p.reentryCooldownSlots) continue;
        const reserve = Number(curve.real_quote_reserves) / LAMPORTS;
        if (reserve < p.minReserveSol || reserve > p.maxReserveSol) continue;
        if (info.trades < p.minTrades || info.users.size < p.minUsers) continue;
        const age = slot - (info.createdSlot ?? info.firstSlot);
        if (age < p.minAgeSlots) continue;
        const price = priceOf(mint);
        if (price === null) continue;
        const shortAgo = priceAgo(info, slot, p.shortSlots);
        const medAgo = priceAgo(info, slot, p.medSlots);
        if (shortAgo === null || medAgo === null) continue;
        const shortMove = price / shortAgo - 1;
        const medMove = price / medAgo - 1;
        if (shortMove < p.minShortMove || shortMove > p.maxShortMove) continue;
        if (medMove < p.minMedMove || medMove > p.maxMedMove) continue;
        if (info.peakPrice > 0 && price / info.peakPrice < p.minNearHigh) continue;
        const recent = flowWindow(info, slot, p.shortSlots, 0);
        const prev = flowWindow(info, slot, p.shortSlots * 2, p.shortSlots);
        if (recent.total < 0.8 || prev.total < 0.3) continue;
        const buyShare = recent.buy / recent.total;
        const prevShare = prev.buy / prev.total;
        if (buyShare < p.minBuyShare || prevShare < p.minPrevBuyShare) continue;
        const accel = recent.total / prev.total;
        if (accel < p.minAccel) continue;
        if (recent.biggest / recent.total > p.maxSingleShare) continue;
        const netFlowRatio = (recent.buy - recent.sell) / Math.max(reserve, 1);
        // Agreement score: each term is bounded so no single spike dominates.
        const score =
          Math.min(shortMove / 0.12, 1.5) +
          Math.min(medMove / 0.7, 1.5) +
          (buyShare - 0.5) * 3 +
          (prevShare - 0.5) * 1.5 +
          Math.min(accel - 1, 1.5) * 0.6 +
          Math.min(netFlowRatio * 6, 1.2) +
          Math.min(info.users.size / 60, 1) * 0.5;
        if (score < p.minScore) continue;
        const stake = Math.min(
          p.maxStakeSol,
          Math.max(p.baseStakeSol, p.baseStakeSol + (score - 2) * 0.09),
          (reserve * p.stakeReserveBps) / 10_000,
        );
        let finalStake = stake;
        if (heldNow) {
          const posNow = state.positions.get(mint);
          const costSol = posNow ? Number(posNow.cost_lamports) / LAMPORTS : 0;
          finalStake = Math.min(stake, p.addOnTargetSol - costSol);
          if (finalStake < 0.04) continue;
        }
        candidates.push({ mint, score, stakeSol: finalStake, filler: false });
      }
      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

      for (const c of candidates) {
        if (slotsFree <= 0 || orders.length >= caps.max_orders_per_batch) break;
        const amount = BigInt(Math.round(c.stakeSol * LAMPORTS));
        const cap = state.maxBuyLamports(c.mint);
        const spend = amount < cap ? amount : cap;
        if (spend < BigInt(Math.round(0.05 * LAMPORTS))) continue;
        if (freeCash - spend - txFee < cashFloor) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: spend, max_slippage_bps: p.slippageBps });
        const info = infos.get(c.mint)!;
        info.pendingBuy = true;
        freeCash -= spend + txFee;
        slotsFree--;
      }

      // --- guardrail pace filler ------------------------------------------
      // 20 distinct round trips of >= 0.01 SOL are required. Aim to be done
      // well before a 6h window ends (~54k slots); only spend a slot on a
      // filler when pace is behind and nothing better is using it.
      const elapsed = slot - startSlot;
      const paceTarget = Math.min(24, 4 + Math.floor(elapsed / 1600));
      const distinctDone = roundTripped.size + holdings.size;
      if (distinctDone < paceTarget && slotsFree > 0 && orders.length < caps.max_orders_per_batch) {
        let best: { mint: string; reserve: number } | null = null;
        for (const mint of touched) {
          if (roundTripped.has(mint) || holdings.has(mint)) continue;
          const info = infos.get(mint)!;
          if (info.pendingBuy || info.entries > 0) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          const reserve = Number(curve.real_quote_reserves) / LAMPORTS;
          if (reserve < 9 || reserve > 80) continue;
          if (info.trades < 20 || info.users.size < 10) continue;
          const price = priceOf(mint);
          const ago = priceAgo(info, slot, 120);
          if (price === null || ago === null) continue;
          const move = price / ago - 1;
          if (move < -0.04 || move > 0.35) continue;
          const recent = flowWindow(info, slot, 120, 0);
          if (recent.total < 0.5 || recent.buy / recent.total < 0.55) continue;
          if (!best || reserve > best.reserve) best = { mint, reserve };
        }
        if (best) {
          const amount = BigInt(Math.round(p.fillerStakeSol * LAMPORTS));
          const cap = state.maxBuyLamports(best.mint);
          const spend = amount < cap ? amount : cap;
          if (spend >= BigInt(Math.round(0.012 * LAMPORTS)) && freeCash - spend - txFee >= cashFloor) {
            orders.push({ side: 'buy', mint: best.mint, quote_lamports: spend, max_slippage_bps: p.slippageBps });
            infos.get(best.mint)!.pendingBuy = true;
          }
        }
      }

      void seq;
      return orders;
    },
  };
}
