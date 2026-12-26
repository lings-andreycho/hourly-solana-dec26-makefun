// SPDX-License-Identifier: MIT
// Hourly Solana paper bot: rotate into the strongest confirmed hourly trend.
//
// The replay spans 72 hourly bars across seven Solana-ecosystem tokens and
// ranks by net PnL against buy-and-hold, so the bot's first job is refusing
// bad tape. Each symbol carries a fast and a slow exponential average plus a
// six-hour momentum reading. A symbol becomes buyable only when all three
// agree the move is alive: fast average clearly above slow, six-hour change
// positive, and the latest close still above the fast average. Candidates
// are ranked by momentum and taken strongest first, one clip per symbol,
// sized to the venue weight cap, never short.
//
// Exits run before entries on every bar and are purely mechanical: a hard
// stop under the entry close, a trailing give-back from the best close seen
// since entry, a take-profit that banks a strong run, or the fast average
// rolling back under the slow one. After any exit the symbol rests for a
// few bars so chop cannot bait an instant re-entry, and an order that never
// fills is forgotten after three bars instead of locking the symbol out.
// Standard library only, no network, no randomness: the same replay always
// produces the same orders.

const FAST_SPAN = 5;
const SLOW_SPAN = 18;
const MOMENTUM_BARS = 6;
const LEAD_IN = 1.002; // fast EMA must lead slow EMA by 0.2%
const LEAD_OUT = 0.999; // exit when the lead has rolled over
const HARD_STOP = 0.96; // -4% from entry close
const TRAIL = 0.955; // -4.5% from best close since entry
const BANK_AT = 1.12; // take profit at +12%
const REST_BARS = 3;
const FORGET_BARS = 3;
const SLIPPAGE_BPS = 100;

type Order = Record<string, unknown>;

function toNum(value: unknown, fallback = 0): number {
  const n = typeof value === "string" ? Number(value) : (value as number);
  return Number.isFinite(n) ? n : fallback;
}

interface Held {
  qty: number;
  entry: number;
  best: number;
}

class RotationBot {
  private maxOpen: number;
  private maxOrders: number;
  private weightCapBps: number;
  private cash: number;
  private equity: number;
  private minNotional: number;
  private fast = new Map<string, number>();
  private slow = new Map<string, number>();
  private closes = new Map<string, number[]>();
  private held = new Map<string, Held>();
  private pending = new Map<string, number>(); // symbol -> bar sent
  private restUntil = new Map<string, number>();
  private seq = 0;
  private bar = 0;

  constructor(hello: Record<string, any>) {
    const caps = hello.caps ?? {};
    this.maxOpen = toNum(caps.max_open_positions, 4) || 4;
    this.maxOrders = toNum(caps.max_orders_per_bar, 4) || 4;
    this.weightCapBps = toNum(caps.max_weight_bps, 2500) || 2500;
    this.cash = toNum(hello.capital?.quote_units);
    this.equity = this.cash;
    this.minNotional = toNum(hello.fees?.min_notional_quote_units);
  }

  private foldBars(batch: Record<string, any>): void {
    for (const bar of batch.bars ?? []) {
      if (!bar || typeof bar.symbol !== "string") continue;
      const close = toNum(bar.c);
      if (close <= 0) continue;
      const hist = this.closes.get(bar.symbol) ?? [];
      hist.push(close);
      while (hist.length > 24) hist.shift();
      this.closes.set(bar.symbol, hist);
      for (const [store, span] of [
        [this.fast, FAST_SPAN],
        [this.slow, SLOW_SPAN],
      ] as const) {
        const prev = store.get(bar.symbol);
        const alpha = 2 / (span + 1);
        store.set(bar.symbol, prev === undefined ? close : prev + alpha * (close - prev));
      }
    }
  }

  private foldAccount(batch: Record<string, any>): void {
    const account = batch.account ?? {};
    if ("cash_quote_units" in account) this.cash = toNum(account.cash_quote_units, this.cash);
    if ("equity_quote_units" in account) this.equity = toNum(account.equity_quote_units, this.equity);
    const reported = new Map<string, number>();
    for (const pos of account.positions ?? []) {
      if (pos && typeof pos.symbol === "string") reported.set(pos.symbol, toNum(pos.qty));
    }
    for (const [symbol, qty] of reported) {
      if (qty <= 0) continue;
      const slot = this.held.get(symbol) ?? { qty: 0, entry: 0, best: 0 };
      slot.qty = qty;
      this.held.set(symbol, slot);
      this.pending.delete(symbol);
    }
    for (const fill of batch.fills ?? []) {
      if (fill && typeof fill.symbol === "string") this.pending.delete(fill.symbol);
    }
    for (const symbol of [...this.held.keys()]) {
      if (!reported.has(symbol) && !this.pending.has(symbol)) this.held.delete(symbol);
    }
    // Forget orders that never filled so a phantom clip cannot lock a symbol.
    for (const [symbol, sent] of [...this.pending]) {
      const slot = this.held.get(symbol);
      if (this.bar - sent >= FORGET_BARS && !reported.has(symbol) && !(slot && slot.qty > 0)) {
        this.pending.delete(symbol);
        this.held.delete(symbol);
      }
    }
  }

  onBatch(batch: Record<string, any>): Order[] {
    this.bar += 1;
    this.foldBars(batch);
    this.foldAccount(batch);
    const orders: Order[] = [];

    // Exits first: protect capital before hunting new trends.
    for (const [symbol, slot] of [...this.held]) {
      const hist = this.closes.get(symbol) ?? [];
      const close = hist[hist.length - 1];
      const fast = this.fast.get(symbol);
      const slow = this.slow.get(symbol);
      if (!close || fast === undefined || slow === undefined || slot.qty <= 0) continue;
      const entry = slot.entry || close;
      slot.best = Math.max(slot.best || close, close);
      const rolled = fast < slow * LEAD_OUT;
      // Endgame: in the last bars of the 72-bar window, bank whatever is
      // held rather than donating it to a final reversal.
      const endgame = this.bar >= 69;
      if (endgame || rolled || close < entry * HARD_STOP || close < slot.best * TRAIL || close > entry * BANK_AT) {
        this.seq += 1;
        orders.push({
          side: "sell",
          client_id: `x${this.seq}`,
          symbol,
          qty: String(slot.qty),
          max_slippage_bps: SLIPPAGE_BPS,
        });
        this.pending.set(symbol, this.bar);
        this.restUntil.set(symbol, this.bar + REST_BARS);
        this.held.delete(symbol);
      }
    }

    if (this.bar < SLOW_SPAN || this.bar > 66) return orders.slice(0, this.maxOrders);

    // Entries: rank confirmed trends by six-hour momentum, strongest first.
    const ranked: Array<[number, string]> = [];
    for (const [symbol, hist] of this.closes) {
      if (this.held.has(symbol) || this.pending.has(symbol)) continue;
      if (this.bar < (this.restUntil.get(symbol) ?? 0)) continue;
      if (hist.length <= MOMENTUM_BARS) continue;
      const close = hist[hist.length - 1];
      const fast = this.fast.get(symbol);
      const slow = this.slow.get(symbol);
      if (fast === undefined || slow === undefined) continue;
      const momentum = close / hist[hist.length - 1 - MOMENTUM_BARS] - 1;
      // Momentum must be real but not vertical: chasing a +18% six-hour
      // spike into a 72-bar window usually buys the top of the move.
      if (fast > slow * LEAD_IN && close > fast && momentum > 0.004 && momentum < 0.18) {
        ranked.push([momentum, symbol]);
      }
    }
    ranked.sort((a, b) => b[0] - a[0]);
    for (const [, symbol] of ranked) {
      if (orders.length >= this.maxOrders) break;
      if (this.held.size + this.pending.size >= this.maxOpen) break;
      const notional = Math.min(this.cash, Math.floor((this.equity * this.weightCapBps) / 10000));
      if (notional <= 0 || notional < this.minNotional) continue;
      const hist = this.closes.get(symbol) ?? [];
      const close = hist[hist.length - 1] ?? 0;
      this.seq += 1;
      orders.push({
        side: "buy",
        client_id: `e${this.seq}`,
        symbol,
        notional_quote_units: String(notional),
        max_slippage_bps: SLIPPAGE_BPS,
      });
      this.pending.set(symbol, this.bar);
      this.held.set(symbol, { qty: 0, entry: close, best: close });
      this.cash -= notional;
    }
    return orders.slice(0, this.maxOrders);
  }
}

let bot: RotationBot | null = null;
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let idx = buffer.indexOf("\n");
  while (idx >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    idx = buffer.indexOf("\n");
    if (!line) continue;
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.type === "hello") {
      bot = new RotationBot(msg);
    } else if (msg.type === "batch") {
      if (!bot) bot = new RotationBot({});
      let orders: Order[] = [];
      try {
        orders = bot.onBatch(msg);
      } catch {
        orders = [];
      }
      process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq ?? 0, orders }) + "\n");
    } else if (msg.type === "done") {
      process.exit(0);
    }
  }
});
