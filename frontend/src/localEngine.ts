import type {
  AlertRecord,
  AnalysisResponse,
  AppSettings,
  BacktestResponse,
  Bar,
  CandlePattern,
  FVG,
  MT5Status,
  MTFResponse,
  OrderBlock,
  OverviewCard,
  OverviewResponse,
  PairItem,
  PairSymbol,
  Quote,
  SignalRecord,
  SRZone,
  StructureEvent,
  Timeframe,
} from './types';

interface PairSpec {
  symbol: PairSymbol;
  display_name: string;
  category: string;
  digits: number;
  pip_size: number;
  contract_size: number;
  base_price: number;
  base_spread_pips: number;
  default_slippage_pips: number;
  commission_per_lot_rt: number;
  point_size: number;
  base_volatility_h1: number;
  accent: string;
  description: string;
}

export const LOCAL_PAIRS: PairSymbol[] = ['AUDUSD', 'EURUSD', 'GBPUSD', 'NZDUSD', 'XAUUSD'];
export const LOCAL_TFS: Timeframe[] = ['M5', 'M15', 'H1', 'H4', 'D1'];

const TF_SEC: Record<Timeframe, number> = {
  M5: 300,
  M15: 900,
  H1: 3600,
  H4: 14400,
  D1: 86400,
};

const SPECS: Record<PairSymbol, PairSpec> = {
  AUDUSD: {
    symbol: 'AUDUSD',
    display_name: 'AUD / USD',
    category: 'Major FX',
    digits: 5,
    pip_size: 0.0001,
    contract_size: 100000,
    base_price: 0.6642,
    base_spread_pips: 0.9,
    default_slippage_pips: 0.2,
    commission_per_lot_rt: 0,
    point_size: 0.00001,
    base_volatility_h1: 0.00145,
    accent: '#38BDF8',
    description: 'Australian Dollar vs US Dollar',
  },
  EURUSD: {
    symbol: 'EURUSD',
    display_name: 'EUR / USD',
    category: 'Major FX',
    digits: 5,
    pip_size: 0.0001,
    contract_size: 100000,
    base_price: 1.0845,
    base_spread_pips: 0.6,
    default_slippage_pips: 0.2,
    commission_per_lot_rt: 0,
    point_size: 0.00001,
    base_volatility_h1: 0.0013,
    accent: '#6366F1',
    description: 'Euro vs US Dollar',
  },
  GBPUSD: {
    symbol: 'GBPUSD',
    display_name: 'GBP / USD',
    category: 'Major FX',
    digits: 5,
    pip_size: 0.0001,
    contract_size: 100000,
    base_price: 1.2738,
    base_spread_pips: 0.9,
    default_slippage_pips: 0.2,
    commission_per_lot_rt: 0,
    point_size: 0.00001,
    base_volatility_h1: 0.00175,
    accent: '#10B981',
    description: 'British Pound vs US Dollar',
  },
  NZDUSD: {
    symbol: 'NZDUSD',
    display_name: 'NZD / USD',
    category: 'Major FX',
    digits: 5,
    pip_size: 0.0001,
    contract_size: 100000,
    base_price: 0.6084,
    base_spread_pips: 1.1,
    default_slippage_pips: 0.2,
    commission_per_lot_rt: 0,
    point_size: 0.00001,
    base_volatility_h1: 0.0015,
    accent: '#A78BFA',
    description: 'New Zealand Dollar vs US Dollar',
  },
  XAUUSD: {
    symbol: 'XAUUSD',
    display_name: 'XAU / USD',
    category: 'Spot Gold',
    digits: 2,
    pip_size: 0.1,
    contract_size: 100,
    base_price: 2648.5,
    base_spread_pips: 1.8,
    default_slippage_pips: 0.5,
    commission_per_lot_rt: 0,
    point_size: 0.01,
    base_volatility_h1: 0.0032,
    accent: '#F59E0B',
    description: 'Gold Spot vs US Dollar',
  },
};

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
}

const LS_SIGNALS = 'vektorfx_signals_v1';
const LS_ALERTS = 'vektorfx_alerts_v1';
const LS_SETTINGS = 'vektorfx_settings_v1';
let _localSeq = 0;
function nextLocalId(): number {
  _localSeq = (_localSeq + 1) % 1000;
  return Date.now() * 1000 + _localSeq;
}

interface RawBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

class LocalEngine {
  private bars: Record<PairSymbol, Record<Timeframe, RawBar[]>> = {} as Record<PairSymbol, Record<Timeframe, RawBar[]>>;
  private csvBars: Partial<Record<PairSymbol, Partial<Record<Timeframe, RawBar[]>>>> = {};
  private quotes: Record<PairSymbol, Quote> = {} as Record<PairSymbol, Quote>;
  private trendBias: Record<PairSymbol, number> = {
    AUDUSD: 0.00018,
    EURUSD: -0.00012,
    GBPUSD: 0.00022,
    NZDUSD: -0.00008,
    XAUUSD: 0.00034,
  };
  private tickCount = 0;

  constructor() {
    const now = Math.floor(Date.now() / 1000);
    for (const sym of LOCAL_PAIRS) {
      this.bars[sym] = {} as Record<Timeframe, RawBar[]>;
      for (const tf of LOCAL_TFS) {
        this.bars[sym][tf] = this.generateSeries(sym, tf, 260, now);
      }
      const anchor = this.bars[sym].M5[this.bars[sym].M5.length - 1].close;
      const d = SPECS[sym].digits;
      for (const tf of ['M15', 'H1', 'H4', 'D1'] as Timeframe[]) {
        const arr = this.bars[sym][tf];
        const ratio = anchor / arr[arr.length - 1].close;
        this.bars[sym][tf] = arr.map((b) => ({
          ...b,
          open: round(b.open * ratio, d),
          high: round(b.high * ratio, d),
          low: round(b.low * ratio, d),
          close: round(b.close * ratio, d),
        }));
      }
      const h1 = this.bars[sym].H1;
      const d1 = this.bars[sym].D1;
      const prevClose = d1.length >= 2 ? d1[d1.length - 2].close : anchor;
      const spec = SPECS[sym];
      const half = (spec.base_spread_pips * spec.pip_size) / 2;
      this.quotes[sym] = {
        symbol: sym,
        bid: round(anchor - half, d),
        ask: round(anchor + half, d),
        mid: round(anchor, d),
        spread_pips: spec.base_spread_pips,
        change_pct: round(((anchor - prevClose) / Math.max(prevClose, 1e-9)) * 100, 3),
        high_24h: round(Math.max(...h1.slice(-24).map((b) => b.high)), d),
        low_24h: round(Math.min(...h1.slice(-24).map((b) => b.low)), d),
        updated_at: now,
        source: 'DEMO',
      };
    }
  }

  private generateSeries(sym: PairSymbol, tf: Timeframe, count: number, endTs: number): RawBar[] {
    const spec = SPECS[sym];
    const sec = TF_SEC[tf];
    const alignedEnd = Math.floor(endTs / sec) * sec;
    const startTs = alignedEnd - (count - 1) * sec;
    const sigma = spec.base_volatility_h1 * Math.sqrt(sec / 3600);
    // Distinct synthetic entropy per load (never replays identical fake history across sessions)
    const randBase = typeof crypto !== 'undefined' && crypto.getRandomValues
      ? crypto.getRandomValues(new Uint32Array(1))[0]
      : Math.floor(Math.random() * 0xffffffff);
    const seed = (randBase ^ (sym.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0) * 997 + Math.floor(sec / 60) * 13)) >>> 0;
    const rng = mulberry32(seed);

    const prices: number[] = [spec.base_price * (1 + gauss(rng) * sigma * 4)];
    let drift = 0;
    for (let i = 1; i < count; i++) {
      if (i % 38 === 0) {
        const dir = rng() < 0.36 ? -1 : rng() < 0.72 ? 1 : 0;
        drift = dir * sigma * (0.18 + rng() * 0.27);
      }
      let shock = gauss(rng) * sigma;
      if (rng() < 0.045) shock *= 1.8 + rng() * 0.9;
      let next = prices[i - 1] * Math.exp(drift + shock);
      next *= Math.exp(Math.log(spec.base_price / next) * 0.012);
      prices.push(next);
    }

    const out: RawBar[] = [];
    for (let i = 0; i < count; i++) {
      const ts = startTs + i * sec;
      const o = i > 0 ? prices[i - 1] : prices[0] * (1 + gauss(rng) * sigma * 0.3);
      const c = prices[i];
      const body = Math.abs(c - o);
      const wUp = Math.abs(gauss(rng) * sigma * 0.42) * c + body * (0.05 + rng() * 0.4);
      const wDn = Math.abs(gauss(rng) * sigma * 0.42) * c + body * (0.05 + rng() * 0.4);
      const h = Math.max(o, c) + wUp;
      const l = Math.min(o, c) - wDn;
      const hour = Math.floor((ts % 86400) / 3600);
      const sess = hour >= 12 && hour <= 16 ? 1.65 : hour >= 7 && hour <= 20 ? 1.25 : 0.7;
      const vol = Math.max(40, Math.round((80 + rng() * 140) * (1 + body / Math.max(c * sigma, 1e-9)) * sess));
      out.push({
        time: ts,
        open: round(o, spec.digits),
        high: round(h, spec.digits),
        low: round(l, spec.digits),
        close: round(c, spec.digits),
        volume: vol,
      });
    }
    return out;
  }

  tick(): { quotes: Quote[]; alertsTriggered: Array<{ alert_id: number; symbol: PairSymbol; message: string; price: number }> } {
    this.tickCount += 1;
    const now = Math.floor(Date.now() / 1000);
    if (this.tickCount % 45 === 0) {
      for (const sym of LOCAL_PAIRS) {
        this.trendBias[sym] = (Math.random() * 2 - 1) * SPECS[sym].base_volatility_h1 * 0.08;
      }
    }
    const usdFactor = (Math.random() - 0.5) * 1.1;

    for (const sym of LOCAL_PAIRS) {
      const spec = SPECS[sym];
      const lastMid = this.quotes[sym].mid ?? spec.base_price;
      const idio = (Math.random() - 0.5) * 1.7;
      const corr = sym === 'XAUUSD' ? 0.35 : 0.6;
      const ret =
        this.trendBias[sym] * 0.14 +
        (usdFactor * corr + idio * (1 - corr * 0.4)) * spec.base_volatility_h1 * 0.085;
      let nextMid = Math.max(spec.pip_size * 10, lastMid * Math.exp(ret));
      const dev = (nextMid - spec.base_price) / spec.base_price;
      if (Math.abs(dev) > 0.12) nextMid *= Math.exp(-dev * 0.02);

      const spr = Math.max(0.3, round(spec.base_spread_pips + (Math.random() * 0.4 - 0.15), 1));
      const half = (spr * spec.pip_size) / 2;

      for (const tf of LOCAL_TFS) {
        const arr = this.bars[sym][tf];
        const bucket = Math.floor(now / TF_SEC[tf]) * TF_SEC[tf];
        const last = arr[arr.length - 1];
        if (bucket > last.time) {
          arr.push({
            time: bucket,
            open: round(lastMid, spec.digits),
            high: round(Math.max(lastMid, nextMid), spec.digits),
            low: round(Math.min(lastMid, nextMid), spec.digits),
            close: round(nextMid, spec.digits),
            volume: 10 + Math.floor(Math.random() * 20),
          });
          if (arr.length > 320) arr.shift();
        } else {
          last.close = round(nextMid, spec.digits);
          last.high = round(Math.max(last.high, nextMid), spec.digits);
          last.low = round(Math.min(last.low, nextMid), spec.digits);
          last.volume += 1 + Math.floor(Math.random() * 4);
        }
      }

      const d1 = this.bars[sym].D1;
      const h1 = this.bars[sym].H1;
      const prevClose = d1.length >= 2 ? d1[d1.length - 2].close : nextMid;
      this.quotes[sym] = {
        symbol: sym,
        bid: round(nextMid - half, spec.digits),
        ask: round(nextMid + half, spec.digits),
        mid: round(nextMid, spec.digits),
        spread_pips: spr,
        change_pct: round(((nextMid - prevClose) / Math.max(prevClose, 1e-9)) * 100, 3),
        high_24h: round(Math.max(...h1.slice(-24).map((b) => b.high)), spec.digits),
        low_24h: round(Math.min(...h1.slice(-24).map((b) => b.low)), spec.digits),
        updated_at: now,
        source: 'DEMO',
      };
    }

    // Check price alerts stored in localStorage
    const alerts = this.getAlerts();
    const hit: Array<{ alert_id: number; symbol: PairSymbol; message: string; price: number }> = [];
    let changed = false;
    for (const a of alerts) {
      if (!a.active) continue;
      const q = this.quotes[a.symbol];
      if (!q || q.mid === null) continue;
      const mid = q.mid;
      const isHit =
        (a.condition === 'PRICE_ABOVE' && mid >= a.target_value) ||
        (a.condition === 'PRICE_BELOW' && mid <= a.target_value);
      if (isHit) {
        a.active = 0;
        a.triggered = 1;
        a.triggered_at = now;
        changed = true;
        const d = SPECS[a.symbol].digits;
        hit.push({
          alert_id: a.id,
          symbol: a.symbol,
          price: mid,
          message: `VektorFX Alert: ${a.symbol} hit ${mid.toFixed(d)} (${a.condition === 'PRICE_ABOVE' ? '≥' : '≤'} ${a.target_value.toFixed(d)})`,
        });
      }
    }
    if (changed) localStorage.setItem(LS_ALERTS, JSON.stringify(alerts));

    return { quotes: LOCAL_PAIRS.map((s) => ({ ...this.quotes[s] })), alertsTriggered: hit };
  }

  getPairs(): { pairs: PairItem[]; timeframes: Timeframe[]; source: string } {
    return {
      pairs: LOCAL_PAIRS.map((sym) => {
        const s = SPECS[sym];
        return {
          symbol: s.symbol,
          display_name: s.display_name,
          category: s.category,
          digits: s.digits,
          pip_size: s.pip_size,
          contract_size: s.contract_size,
          accent: s.accent,
          description: s.description,
          quote: { ...this.quotes[sym] },
        };
      }),
      timeframes: LOCAL_TFS,
      source: 'DEMO',
    };
  }

  private enrichBars(raw: RawBar[], digits: number): { bars: Bar[]; adx: number; plusDi: number; minusDi: number; atr: number; bbPct: number; stochK: number } {
    const n = raw.length;
    const k20 = 2 / 21;
    const k50 = 2 / 51;
    const k200 = 2 / 201;
    const k12 = 2 / 13;
    const k26 = 2 / 27;
    const k9 = 2 / 10;

    let ema20 = raw[0].close;
    let ema50 = raw[0].close;
    let ema200 = raw[0].close;
    let ema12 = raw[0].close;
    let ema26 = raw[0].close;
    let macdSig = 0;

    let avgGain = 0;
    let avgLoss = 0;
    let atr = Math.max(raw[0].high - raw[0].low, 0);
    let smoothPlusDm = 0;
    let smoothMinusDm = 0;
    let adx = 0;
    let plusDi = 0;
    let minusDi = 0;

    const rsiHistory: number[] = [];
    const kHistory: number[] = [];
    const bars: Bar[] = [];
    let lastBbPct = 0.5;
    let lastStochK = 50;

    for (let i = 0; i < n; i++) {
      const b = raw[i];
      if (i > 0) {
        ema20 = b.close * k20 + ema20 * (1 - k20);
        ema50 = b.close * k50 + ema50 * (1 - k50);
        ema200 = b.close * k200 + ema200 * (1 - k200);
        ema12 = b.close * k12 + ema12 * (1 - k12);
        ema26 = b.close * k26 + ema26 * (1 - k26);
        const diff = b.close - raw[i - 1].close;
        const g = Math.max(0, diff);
        const l = Math.max(0, -diff);
        avgGain = (avgGain * 13 + g) / 14;
        avgLoss = (avgLoss * 13 + l) / 14;

        const tr = Math.max(
          b.high - b.low,
          Math.abs(b.high - raw[i - 1].close),
          Math.abs(b.low - raw[i - 1].close)
        );
        atr = (atr * 13 + tr) / 14;
        const upMove = b.high - raw[i - 1].high;
        const dnMove = raw[i - 1].low - b.low;
        const pDm = upMove > dnMove && upMove > 0 ? upMove : 0;
        const mDm = dnMove > upMove && dnMove > 0 ? dnMove : 0;
        smoothPlusDm = (smoothPlusDm * 13 + pDm) / 14;
        smoothMinusDm = (smoothMinusDm * 13 + mDm) / 14;
        plusDi = atr > 0 ? (100 * smoothPlusDm) / atr : 0;
        minusDi = atr > 0 ? (100 * smoothMinusDm) / atr : 0;
        const dx = plusDi + minusDi > 0 ? (100 * Math.abs(plusDi - minusDi)) / (plusDi + minusDi) : 0;
        adx = (adx * 13 + dx) / 14;
      }

      const macd = ema12 - ema26;
      macdSig = i === 0 ? macd : macd * k9 + macdSig * (1 - k9);
      const macdHist = macd - macdSig;
      let rsi = 50;
      if (avgGain <= 1e-12 && avgLoss <= 1e-12) rsi = 50;
      else if (avgLoss <= 1e-12) rsi = 100;
      else if (avgGain <= 1e-12) rsi = 0;
      else rsi = 100 - 100 / (1 + avgGain / avgLoss);
      rsiHistory.push(rsi);

      const start = Math.max(0, i - 19);
      const slice = raw.slice(start, i + 1);
      const bbMid = slice.reduce((a, x) => a + x.close, 0) / slice.length;
      const bbStd = Math.sqrt(
        slice.reduce((a, x) => a + (x.close - bbMid) ** 2, 0) / Math.max(1, slice.length)
      );
      const bbUpper = bbMid + 2 * bbStd;
      const bbLower = bbMid - 2 * bbStd;
      lastBbPct = bbUpper - bbLower > 0 ? (b.close - bbLower) / (bbUpper - bbLower) : 0.5;

      const rSlice = rsiHistory.slice(Math.max(0, i - 13), i + 1);
      const rMin = Math.min(...rSlice);
      const rMax = Math.max(...rSlice);
      const sRsi = rMax - rMin > 0 ? ((rsi - rMin) / (rMax - rMin)) * 100 : 50;
      kHistory.push(sRsi);
      const kSlice = kHistory.slice(-3);
      lastStochK = kSlice.reduce((a, x) => a + x, 0) / kSlice.length;

      bars.push({
        ...b,
        ema20: round(ema20, digits),
        ema50: round(ema50, digits),
        ema200: round(ema200, digits),
        bb_upper: round(bbUpper, digits),
        bb_mid: round(bbMid, digits),
        bb_lower: round(bbLower, digits),
        rsi: round(rsi, 2),
        macd: round(macd, digits + 2),
        macd_signal: round(macdSig, digits + 2),
        macd_hist: round(macdHist, digits + 2),
      });
    }

    return { bars, adx, plusDi, minusDi, atr, bbPct: lastBbPct, stochK: lastStochK };
  }

  private detectSMC(bars: Bar[], sym: PairSymbol, atr: number) {
    const spec = SPECS[sym];
    const n = bars.length;
    const w = 3;
    const swingHighs: Array<{ index: number; time: number; price: number }> = [];
    const swingLows: Array<{ index: number; time: number; price: number }> = [];

    for (let i = w; i < n - w; i++) {
      let isH = true;
      let isL = true;
      for (let j = i - w; j <= i + w; j++) {
        if (bars[j].high > bars[i].high) isH = false;
        if (bars[j].low < bars[i].low) isL = false;
      }
      if (isH) swingHighs.push({ index: i, time: bars[i].time, price: bars[i].high });
      if (isL) swingLows.push({ index: i, time: bars[i].time, price: bars[i].low });
    }

    let trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
    if (swingHighs.length >= 2 && swingLows.length >= 2) {
      const pH = swingHighs[swingHighs.length - 2].price;
      const lH = swingHighs[swingHighs.length - 1].price;
      const pL = swingLows[swingLows.length - 2].price;
      const lL = swingLows[swingLows.length - 1].price;
      if (lH > pH && lL > pL) trend = 'BULLISH';
      else if (lH < pH && lL < pL) trend = 'BEARISH';
    }

    const events: StructureEvent[] = [];
    let state = 0;
    let hi = 0;
    let li = 0;
    let actH: { price: number } | null = null;
    let actL: { price: number } | null = null;
    for (let i = Math.max(w, n - 80); i < n; i++) {
      while (hi < swingHighs.length && swingHighs[hi].index < i - 1) actH = swingHighs[hi++];
      while (li < swingLows.length && swingLows[li].index < i - 1) actL = swingLows[li++];
      if (actH && bars[i].close > actH.price && bars[i - 1].close <= actH.price) {
        events.push({ type: state === -1 ? 'CHoCH' : 'BOS', direction: 'BULLISH', price: actH.price, time: bars[i].time, index: i });
        state = 1;
        actH = null;
      } else if (actL && bars[i].close < actL.price && bars[i - 1].close >= actL.price) {
        events.push({ type: state === 1 ? 'CHoCH' : 'BOS', direction: 'BEARISH', price: actL.price, time: bars[i].time, index: i });
        state = -1;
        actL = null;
      }
    }

    const fvgs: FVG[] = [];
    const minGap = atr * 0.18;
    for (let i = Math.max(2, n - 90); i < n; i++) {
      if (bars[i].low > bars[i - 2].high + minGap) {
        const bottom = bars[i - 2].high;
        const top = bars[i].low;
        const mitigated = bars.slice(i + 1).some((x) => x.low <= bottom);
        if (!mitigated) {
          fvgs.push({
            type: 'BULLISH_FVG',
            top: round(top, spec.digits),
            bottom: round(bottom, spec.digits),
            mid: round((top + bottom) / 2, spec.digits),
            time: bars[i - 1].time,
            size_pips: round((top - bottom) / spec.pip_size, 1),
          });
        }
      } else if (bars[i].high < bars[i - 2].low - minGap) {
        const top = bars[i - 2].low;
        const bottom = bars[i].high;
        const mitigated = bars.slice(i + 1).some((x) => x.high >= top);
        if (!mitigated) {
          fvgs.push({
            type: 'BEARISH_FVG',
            top: round(top, spec.digits),
            bottom: round(bottom, spec.digits),
            mid: round((top + bottom) / 2, spec.digits),
            time: bars[i - 1].time,
            size_pips: round((top - bottom) / spec.pip_size, 1),
          });
        }
      }
    }

    const orderBlocks: OrderBlock[] = [];
    for (let i = Math.max(2, n - 80); i < n - 1; i++) {
      const move = bars[i + 1].close - bars[i + 1].open;
      if (Math.abs(move) >= atr * 1.25) {
        if (move > 0 && bars[i].close < bars[i].open) {
          const broken = bars.slice(i + 2).some((x) => x.close < bars[i].low);
          if (!broken) {
            orderBlocks.push({
              type: 'BULLISH_OB',
              top: bars[i].high,
              bottom: bars[i].low,
              time: bars[i].time,
              strength: Math.min(100, Math.round((Math.abs(move) / Math.max(atr, 1e-9)) * 45)),
            });
          }
        } else if (move < 0 && bars[i].close > bars[i].open) {
          const broken = bars.slice(i + 2).some((x) => x.close > bars[i].high);
          if (!broken) {
            orderBlocks.push({
              type: 'BEARISH_OB',
              top: bars[i].high,
              bottom: bars[i].low,
              time: bars[i].time,
              strength: Math.min(100, Math.round((Math.abs(move) / Math.max(atr, 1e-9)) * 45)),
            });
          }
        }
      }
    }

    const lastClose = bars[n - 1].close;
    const rawLvls = [...swingHighs.slice(-18), ...swingLows.slice(-18)].map((s) => s.price).sort((a, b) => a - b);
    const tol = atr * 0.75;
    const clusters: number[][] = [];
    for (const lvl of rawLvls) {
      const prev = clusters[clusters.length - 1];
      if (prev && Math.abs(lvl - prev.reduce((a, b) => a + b, 0) / prev.length) <= tol) prev.push(lvl);
      else clusters.push([lvl]);
    }
    const zones: SRZone[] = clusters.map((cl) => {
      const mean = cl.reduce((a, b) => a + b, 0) / cl.length;
      return {
        price: round(mean, spec.digits),
        role: mean > lastClose ? 'RESISTANCE' : 'SUPPORT',
        touches: cl.length,
        strength: Math.min(100, cl.length * 28 + 20),
        distance_pips: round((mean - lastClose) / spec.pip_size, 1),
      };
    });
    const supports = zones.filter((z) => z.role === 'SUPPORT').sort((a, b) => b.price - a.price).slice(0, 3);
    const resistances = zones.filter((z) => z.role === 'RESISTANCE').sort((a, b) => a.price - b.price).slice(0, 3);

    const patterns: CandlePattern[] = [];
    if (n >= 3) {
      const b1 = bars[n - 1];
      const b2 = bars[n - 2];
      const body1 = Math.abs(b1.close - b1.open);
      const rng1 = Math.max(b1.high - b1.low, spec.pip_size * 0.1);
      const uw = b1.high - Math.max(b1.open, b1.close);
      const lw = Math.min(b1.open, b1.close) - b1.low;
      if (body1 / rng1 < 0.14) patterns.push({ name: 'Doji Indecision', bias: 'NEUTRAL' });
      if (lw >= body1 * 2.1 && uw <= rng1 * 0.28) patterns.push({ name: 'Bullish Pin Bar / Hammer', bias: 'BULLISH' });
      if (uw >= body1 * 2.1 && lw <= rng1 * 0.28) patterns.push({ name: 'Bearish Shooting Star', bias: 'BEARISH' });
      if (b2.close < b2.open && b1.close > b1.open && b1.open <= b2.close && b1.close >= b2.open)
        patterns.push({ name: 'Bullish Engulfing', bias: 'BULLISH' });
      if (b2.close > b2.open && b1.close < b1.open && b1.open >= b2.close && b1.close <= b2.open)
        patterns.push({ name: 'Bearish Engulfing', bias: 'BEARISH' });
    }

    const pivWin = bars.slice(-24);
    const ph = Math.max(...pivWin.map((x) => x.high));
    const pl = Math.min(...pivWin.map((x) => x.low));
    const pc = pivWin[pivWin.length - 1].close;
    const pp = (ph + pl + pc) / 3;

    return {
      structure_trend: trend,
      structure_events: events.slice(-6),
      fvgs: fvgs.slice(-5),
      order_blocks: orderBlocks.slice(-4),
      sr_zones: [...supports, ...resistances],
      nearest_support: supports[0] ?? null,
      nearest_resistance: resistances[0] ?? null,
      patterns,
      pivots: {
        P: round(pp, spec.digits),
        R1: round(2 * pp - pl, spec.digits),
        R2: round(pp + (ph - pl), spec.digits),
        S1: round(2 * pp - ph, spec.digits),
        S2: round(pp - (ph - pl), spec.digits),
      },
    };
  }

  analyze(sym: PairSymbol, tf: Timeframe, useCsv = false): AnalysisResponse {
    const spec = SPECS[sym];
    const csv = useCsv ? this.csvBars[sym]?.[tf] : undefined;
    if (useCsv && (!csv || csv.length < 50)) {
      throw new Error(`No validated CSV uploaded for ${sym} ${tf}.`);
    }
    const source = useCsv ? 'CSV' : 'DEMO';
    const raw = (useCsv ? csv! : this.bars[sym][tf]).slice(-260);
    const isFlat = Math.max(...raw.map((b) => b.high)) - Math.min(...raw.map((b) => b.low)) <= 1e-12;

    const { bars, adx, plusDi, minusDi, atr, bbPct, stochK } = this.enrichBars(raw, spec.digits);
    const smc = this.detectSMC(bars, sym, Math.max(atr, spec.point_size));
    const last = bars[bars.length - 1];
    const prev = bars[bars.length - 2] ?? last;
    const safeAtr = isFlat ? 0 : Math.max(atr, spec.pip_size * 4);

    // Pure indicator confluence only — browser standalone mode NEVER fabricates ML accuracy or probabilities
    let tPts = 0;
    tPts += last.close > last.ema20 ? 30 : -30;
    tPts += last.ema20 > last.ema50 ? 30 : -30;
    tPts += last.ema50 > last.ema200 ? 25 : -25;
    tPts += last.ema20 > bars[Math.max(0, bars.length - 4)].ema20 ? 15 : -15;
    const trendScore = isFlat ? 50 : Math.max(0, Math.min(100, round(50 + tPts * 0.48, 1)));

    let mPts = (last.rsi - 50) * 1.15;
    if (last.rsi > 74) mPts -= 18;
    else if (last.rsi < 26) mPts += 18;
    mPts += last.macd > last.macd_signal ? 22 : -22;
    mPts += last.macd_hist > prev.macd_hist ? 18 : -18;
    mPts += (stochK - 50) * 0.35;
    const momScore = isFlat ? 50 : Math.max(0, Math.min(100, round(50 + mPts * 0.48, 1)));

    let sPts = smc.structure_trend === 'BULLISH' ? 38 : smc.structure_trend === 'BEARISH' ? -38 : 0;
    if (smc.structure_events.length) {
      const ev = smc.structure_events[smc.structure_events.length - 1];
      sPts += (ev.type === 'CHoCH' ? 32 : 24) * (ev.direction === 'BULLISH' ? 1 : -1);
    }
    for (const fg of smc.fvgs.slice(-3)) sPts += fg.type === 'BULLISH_FVG' ? 10 : -10;
    for (const pt of smc.patterns) sPts += pt.bias === 'BULLISH' ? 14 : pt.bias === 'BEARISH' ? -14 : 0;
    const smcScore = isFlat ? 50 : Math.max(0, Math.min(100, round(50 + sPts * 0.46, 1)));

    const volScore = isFlat ? 0 : Math.max(10, Math.min(98, round(30 + adx * 1.5 - Math.abs(bbPct - 0.5) * 18, 1)));
    const dirComposite = isFlat
      ? 0
      : ((trendScore - 50) * 0.35 + (momScore - 50) * 0.3 + (smcScore - 50) * 0.35) * 2;

    const signs: number[] = [trendScore, momScore, smcScore].map((s) => (s >= 52 ? 1 : s <= 48 ? -1 : 0));
    const agree = Math.abs(signs.reduce((a, b) => a + b, 0)) / 3;
    const confidence = isFlat
      ? 0
      : Math.max(0, Math.min(95, round(40 + Math.abs(dirComposite) * 0.42 + agree * 16 + Math.max(0, adx - 18) * 0.25, 1)));

    const bias: AnalysisResponse['prediction']['bias'] =
      isFlat
        ? 'NEUTRAL'
        : dirComposite >= 28
        ? 'STRONG BUY'
        : dirComposite >= 12
        ? 'BUY'
        : dirComposite <= -28
        ? 'STRONG SELL'
        : dirComposite <= -12
        ? 'SELL'
        : 'NEUTRAL';
    const side: 'BUY' | 'SELL' | null = bias === 'NEUTRAL' ? null : dirComposite >= 0 ? 'BUY' : 'SELL';

    let tradePlan: AnalysisResponse['trade_plan'] = null;
    if (side !== null && safeAtr > 0) {
      let slPrice: number;
      if (side === 'BUY') {
        const slAtr = last.close - safeAtr * 1.45;
        slPrice =
          smc.nearest_support && last.close - smc.nearest_support.price < safeAtr * 2.2
            ? Math.min(slAtr, smc.nearest_support.price - safeAtr * 0.35)
            : slAtr;
      } else {
        const slAtr = last.close + safeAtr * 1.45;
        slPrice =
          smc.nearest_resistance && smc.nearest_resistance.price - last.close < safeAtr * 2.2
            ? Math.max(slAtr, smc.nearest_resistance.price + safeAtr * 0.35)
            : slAtr;
      }
      const risk = Math.max(safeAtr * 0.85, Math.abs(last.close - slPrice));
      slPrice = side === 'BUY' ? last.close - risk : last.close + risk;
      const tp1 = side === 'BUY' ? last.close + risk * 1.5 : last.close - risk * 1.5;
      const tp2 = side === 'BUY' ? last.close + risk * 2.5 : last.close - risk * 2.5;
      const tp3 = side === 'BUY' ? last.close + risk * 3.5 : last.close - risk * 3.5;
      tradePlan = {
        side,
        entry: last.close,
        entry_zone: [round(last.close - safeAtr * 0.15, spec.digits), round(last.close + safeAtr * 0.15, spec.digits)],
        sl: round(slPrice, spec.digits),
        tp1: round(tp1, spec.digits),
        tp2: round(tp2, spec.digits),
        tp3: round(tp3, spec.digits),
        risk_pips: round(risk / spec.pip_size, 1),
        tp1_pips: round(Math.abs(tp1 - last.close) / spec.pip_size, 1),
        tp2_pips: round(Math.abs(tp2 - last.close) / spec.pip_size, 1),
        tp3_pips: round(Math.abs(tp3 - last.close) / spec.pip_size, 1),
        rr_tp1: 1.5,
        rr_tp2: 2.5,
        rr_tp3: 3.5,
        invalidation: round(slPrice, spec.digits),
      };
    }

    const thesis: string[] = [];
    if (isFlat) {
      thesis.push('Flat price series detected — no trade plan or forecast generated.');
    } else if (last.ema20 > last.ema50 && last.ema50 > last.ema200) {
      thesis.push('Full bullish EMA ribbon (20 > 50 > 200) supports uptrend.');
    } else if (last.ema20 < last.ema50 && last.ema50 < last.ema200) {
      thesis.push('Full bearish EMA ribbon (20 < 50 < 200) supports downtrend.');
    } else {
      thesis.push(`Mixed EMA alignment; price is ${last.close > last.ema20 ? 'above' : 'below'} EMA 20 (ADX ${adx.toFixed(1)}).`);
    }
    if (smc.structure_events.length) {
      const ev = smc.structure_events[smc.structure_events.length - 1];
      thesis.push(`Recent ${ev.direction === 'BULLISH' ? 'Bullish' : 'Bearish'} ${ev.type} at ${ev.price.toFixed(spec.digits)}.`);
    }
    thesis.push('Standalone browser mode: indicator confluence only (connect Python backend for trained ML).');
    if (bias === 'NEUTRAL') thesis.push('Signal is NEUTRAL — no trade setup generated.');

    return {
      symbol: sym,
      display_name: spec.display_name,
      category: spec.category,
      accent: spec.accent,
      digits: spec.digits,
      pip_size: spec.pip_size,
      contract_size: spec.contract_size,
      timeframe: tf,
      source,
      is_synthetic: source === 'DEMO',
      updated_at: Math.floor(Date.now() / 1000),
      price: last.close,
      change_pips_bar: round((last.close - prev.close) / spec.pip_size, 1),
      quote: source === 'DEMO' ? { ...this.quotes[sym], is_synthetic: true } : null,
      prediction: {
        mode: 'CONFLUENCE_ONLY',
        bias,
        side,
        composite_score: round(dirComposite, 1),
        confluence_score: round(Math.max(0, Math.min(100, 50 + dirComposite * 0.5)), 1),
        confidence,
        horizon_bars: 5,
        probabilities: null,
        pillars: [
          { label: 'Trend', score: trendScore, weight: '35%' },
          { label: 'Momentum', score: momScore, weight: '30%' },
          { label: 'SMC Structure', score: smcScore, weight: '35%' },
          { label: 'Regime Clarity', score: volScore, weight: 'Context' },
        ],
        thesis,
        model: {
          type: 'Unavailable in browser mode (Indicator Confluence Only)',
          ready: false,
          status: 'UNAVAILABLE',
          calibrated: false,
          oos_accuracy: null,
          sample_size: raw.length,
          feature_importance: [],
          reason: 'Connect authenticated Python backend with >=220 real bars for purged ML training.',
        },
      },
      trade_plan: tradePlan,
      indicators: {
        ema20: last.ema20,
        ema50: last.ema50,
        ema200: last.ema200,
        rsi: last.rsi,
        macd: last.macd,
        macd_signal: last.macd_signal,
        macd_hist: last.macd_hist,
        adx: round(adx, 1),
        plus_di: round(plusDi, 1),
        minus_di: round(minusDi, 1),
        atr: round(atr, spec.digits + 1),
        atr_pips: round(atr / spec.pip_size, 1),
        bb_pct: round(bbPct * 100, 1),
        stoch_rsi_k: round(stochK, 1),
      },
      smc,
      forecast_path: [],
      bars,
    };
  }

  getMTF(sym: PairSymbol): MTFResponse {
    let bull = 0;
    let bear = 0;
    const rows = LOCAL_TFS.map((tf) => {
      const a = this.analyze(sym, tf);
      if (a.prediction.bias.includes('BUY')) bull++;
      else if (a.prediction.bias.includes('SELL')) bear++;
      return {
        timeframe: tf,
        source: a.source,
        bias: a.prediction.bias,
        confidence: a.prediction.confidence,
        composite_score: a.prediction.composite_score,
        rsi: a.indicators.rsi,
        adx: a.indicators.adx,
        structure: a.smc.structure_trend,
        p_up: a.prediction.probabilities?.up ?? null,
        p_down: a.prediction.probabilities?.down ?? null,
      };
    });
    const alignment =
      bull >= 4 ? 'STRONG BULLISH' : bear >= 4 ? 'STRONG BEARISH' : bull > bear ? 'LEANING BULLISH' : bear > bull ? 'LEANING BEARISH' : 'MIXED';
    return { symbol: sym, alignment, bull_count: bull, bear_count: bear, rows };
  }

  getOverview(tf: Timeframe): OverviewResponse {
    const cards: OverviewCard[] = [];
    const returnsMap: Record<PairSymbol, number[]> = {} as Record<PairSymbol, number[]>;
    const strengthItems = [];

    for (const sym of LOCAL_PAIRS) {
      const a = this.analyze(sym, tf);
      const closes = a.bars.map((b) => b.close);
      const rets: number[] = [];
      for (let i = 1; i < closes.length; i++) rets.push((closes[i] - closes[i - 1]) / Math.max(closes[i - 1], 1e-9));
      returnsMap[sym] = rets.slice(-60);

      const r6 = closes.length >= 7 ? ((closes[closes.length - 1] / closes[closes.length - 7] - 1) * 100) : 0;
      const r20 = closes.length >= 21 ? ((closes[closes.length - 1] / closes[closes.length - 21] - 1) * 100) : 0;
      const std =
        Math.sqrt(rets.slice(-30).reduce((acc, v) => acc + v * v, 0) / Math.max(1, Math.min(30, rets.length))) * 100;
      const z = (0.55 * r6 + 0.45 * r20) / Math.max(std * 2.2, 0.05);
      const score = Math.max(0, Math.min(100, round(50 + z * 22, 1)));
      strengthItems.push({
        symbol: sym,
        base: sym.slice(0, 3),
        score,
        change_6: round(r6, 3),
        change_20: round(r20, 3),
        accent: SPECS[sym].accent,
      });

      cards.push({
        symbol: sym,
        display_name: a.display_name,
        category: a.category,
        accent: a.accent,
        digits: a.digits,
        source: a.source,
        quote: { ...this.quotes[sym] },
        sparkline: closes.slice(-28),
        bias: a.prediction.bias,
        side: a.prediction.side,
        confidence: a.prediction.confidence,
        probabilities: a.prediction.probabilities,
        atr_pips: a.indicators.atr_pips,
        rsi: a.indicators.rsi,
        structure_trend: a.smc.structure_trend,
        nearest_support: a.smc.nearest_support,
        nearest_resistance: a.smc.nearest_resistance,
        trade_plan: a.trade_plan,
      });
    }

    const avgBase = strengthItems.reduce((acc, x) => acc + x.score, 0) / strengthItems.length;
    const usdScore = round(Math.max(0, Math.min(100, 100 - avgBase)), 1);

    const matrix = LOCAL_PAIRS.map((rSym) =>
      LOCAL_PAIRS.map((cSym) => {
        if (rSym === cSym) return 1.0;
        const a = returnsMap[rSym];
        const b = returnsMap[cSym];
        const m = Math.min(a.length, b.length);
        if (m < 5) return 0;
        const ma = a.slice(-m).reduce((x, y) => x + y, 0) / m;
        const mb = b.slice(-m).reduce((x, y) => x + y, 0) / m;
        let num = 0;
        let da = 0;
        let db = 0;
        for (let i = 0; i < m; i++) {
          const xa = a[a.length - m + i] - ma;
          const xb = b[b.length - m + i] - mb;
          num += xa * xb;
          da += xa * xa;
          db += xb * xb;
        }
        const den = Math.sqrt(da * db);
        return den > 0 ? round(num / den, 2) : 0;
      })
    );

    return {
      timeframe: tf,
      source: 'DEMO',
      updated_at: Math.floor(Date.now() / 1000),
      cards,
      usd_strength: {
        usd_index_score: usdScore,
        usd_bias: usdScore >= 58 ? 'STRONG USD' : usdScore <= 42 ? 'WEAK USD' : 'BALANCED USD',
        pairs_strength: strengthItems.sort((a, b) => b.score - a.score),
        correlation: { labels: [...LOCAL_PAIRS], matrix },
      },
    };
  }

  runBacktest(sym: PairSymbol, tf: Timeframe, rr = 2.0, minConf = 55, useCsv = false): BacktestResponse {
    const spec = SPECS[sym];
    const csv = useCsv ? this.csvBars[sym]?.[tf] : undefined;
    if (useCsv && (!csv || csv.length < 120)) {
      return {
        symbol: sym,
        timeframe: tf,
        source: 'CSV',
        is_synthetic: false,
        error: `No CSV with >=120 valid bars uploaded for ${sym} ${tf}. Never falls back to demo.`,
        metrics: {},
        equity_curve: [],
        trades: [],
        feature_importance: [],
        limitations: ['CSV backtest requires >=120 valid uploaded rows.'],
      };
    }
    const source = useCsv ? 'CSV' : 'DEMO';
    const raw = (useCsv ? csv! : this.bars[sym][tf]).slice(-260);
    const { bars } = this.enrichBars(raw, spec.digits);
    const rtCost = (spec.base_spread_pips + spec.default_slippage_pips) * spec.pip_size;
    const halfCost = rtCost * 0.5;
    const limitations = [
      'Browser simulation-only rule backtest (no trained ML model).',
      'Conservative intrabar tie-break: SL checked before TP.',
    ];
    if (source === 'DEMO') limitations.unshift('SYNTHETIC DEMO DATA — NOT real-market evidence.');

    const trades: BacktestResponse['trades'] = [];
    let equity = 100;
    let peak = 100;
    let maxDd = 0;
    const startIdx = Math.min(80, Math.floor(bars.length * 0.4));
    const curve = [{ time: bars[startIdx].time, equity: 100 }];

    let i = startIdx;
    while (i < bars.length - 12) {
      const b = bars[i];
      const prev = bars[i - 1];
      const bull = b.ema20 > b.ema50 && b.close > b.ema20 && b.macd_hist > prev.macd_hist && b.rsi > 48 && b.rsi < 72;
      const bear = b.ema20 < b.ema50 && b.close < b.ema20 && b.macd_hist < prev.macd_hist && b.rsi < 52 && b.rsi > 28;
      if (!bull && !bear) {
        i++;
        continue;
      }
      const conf = Math.min(92, round(52 + Math.abs(b.rsi - 50) * 0.8 + (Math.abs(b.ema20 - b.ema50) / Math.max(b.close * 0.001, 1e-6)) * 4, 1));
      if (conf < minConf) {
        i++;
        continue;
      }
      const side: 'BUY' | 'SELL' = bull ? 'BUY' : 'SELL';
      // Enter at NEXT bar open + half round-trip cost
      const entryIdx = i + 1;
      const entry = bars[entryIdx].open + (side === 'BUY' ? halfCost : -halfCost);
      const localAtr = Math.max(
        bars.slice(i - 13, i + 1).reduce((acc, x) => acc + (x.high - x.low), 0) / 14,
        spec.pip_size * 5
      );
      const risk = localAtr * 1.4;
      const sl = side === 'BUY' ? entry - risk : entry + risk;
      const tp = side === 'BUY' ? entry + risk * rr : entry - risk * rr;

      let outcome: 'TP' | 'SL' | 'TIME' = 'TIME';
      let rawExit = bars[entryIdx + 9].close;
      let exitIdx = entryIdx + 9;
      for (let j = entryIdx; j <= Math.min(bars.length - 1, entryIdx + 9); j++) {
        if (side === 'BUY') {
          if (bars[j].open <= sl) { outcome = 'SL'; rawExit = bars[j].open; exitIdx = j; break; }
          if (bars[j].open >= tp) { outcome = 'TP'; rawExit = bars[j].open; exitIdx = j; break; }
          if (bars[j].low <= sl) { outcome = 'SL'; rawExit = sl; exitIdx = j; break; }
          if (bars[j].high >= tp) { outcome = 'TP'; rawExit = tp; exitIdx = j; break; }
        } else {
          if (bars[j].open >= sl) { outcome = 'SL'; rawExit = bars[j].open; exitIdx = j; break; }
          if (bars[j].open <= tp) { outcome = 'TP'; rawExit = bars[j].open; exitIdx = j; break; }
          if (bars[j].high >= sl) { outcome = 'SL'; rawExit = sl; exitIdx = j; break; }
          if (bars[j].low <= tp) { outcome = 'TP'; rawExit = tp; exitIdx = j; break; }
        }
      }
      const exitPrice = side === 'BUY' ? rawExit - halfCost : rawExit + halfCost;
      const pnlR = round((side === 'BUY' ? exitPrice - entry : entry - exitPrice) / Math.max(risk, 1e-9), 2);
      equity = round(equity * (1 + pnlR * 0.01), 2);
      peak = Math.max(peak, equity);
      maxDd = Math.max(maxDd, ((peak - equity) / peak) * 100);
      curve.push({ time: bars[exitIdx].time, equity });
      trades.push({
        id: trades.length + 1,
        side,
        entry_time: bars[entryIdx].time,
        exit_time: bars[exitIdx].time,
        entry: round(entry, spec.digits),
        sl: round(sl, spec.digits),
        tp: round(tp, spec.digits),
        exit: round(exitPrice, spec.digits),
        outcome,
        pnl_r: pnlR,
        cost_r: round(rtCost / Math.max(risk, 1e-9), 3),
        confidence: conf,
      });
      i = exitIdx + 1;
    }

    const total = trades.length;
    const wins = trades.filter((t) => t.pnl_r > 0);
    const losses = trades.filter((t) => t.pnl_r <= 0);
    const gw = wins.reduce((a, t) => a + t.pnl_r, 0);
    const gl = Math.abs(losses.reduce((a, t) => a + t.pnl_r, 0));
    const avgR = total ? trades.reduce((a, t) => a + t.pnl_r, 0) / total : 0;

    return {
      symbol: sym,
      timeframe: tf,
      source,
      is_synthetic: source === 'DEMO',
      rr_target: rr,
      min_confidence: minConf,
      costs: {
        spread_pips: spec.base_spread_pips,
        slippage_pips: spec.default_slippage_pips,
        commission_per_lot_rt: spec.commission_per_lot_rt,
        total_cost_r: round(trades.reduce((a, t) => a + (t.cost_r ?? 0), 0), 2),
      },
      metrics: {
        total_trades: total,
        win_rate: total ? round((wins.length / total) * 100, 1) : 0,
        profit_factor: gl > 0 ? round(gw / gl, 2) : round(gw, 2),
        expected_r: round(avgR, 2),
        total_return_pct: round(equity - 100, 2),
        max_drawdown_pct: round(maxDd, 2),
      },
      equity_curve: curve,
      trades: trades.slice(-30).reverse(),
      feature_importance: [],
      limitations,
    };
  }

  async uploadCSV(sym: PairSymbol, tf: Timeframe, file: File) {
    const text = await file.text();
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length < 52) throw new Error('Need at least 50 OHLC rows in CSV.');
    const sep = lines[0].includes('\t') ? '\t' : ',';
    const headers = lines[0].split(sep).map((h) => h.trim().replace(/[<>]/g, '').toLowerCase());
    const idx = (name: string) => headers.indexOf(name);
    const iOpen = idx('open');
    const iHigh = idx('high');
    const iLow = idx('low');
    const iClose = idx('close');
    const iVol = idx('tickvol') >= 0 ? idx('tickvol') : idx('volume');
    const iDate = idx('date');
    const iTime = idx('time');
    const iDt = idx('datetime');
    if (iOpen < 0 || iHigh < 0 || iLow < 0 || iClose < 0) {
      throw new Error('CSV missing Open/High/Low/Close columns.');
    }
    const spec = SPECS[sym];
    const parsed: RawBar[] = [];
    for (let r = 1; r < lines.length; r++) {
      const cols = lines[r].split(sep);
      const dtStr = (
        iDt >= 0 ? cols[iDt] : iDate >= 0 && iTime >= 0 ? `${cols[iDate]} ${cols[iTime]}` : cols[iTime >= 0 ? iTime : iDate]
      )?.trim();
      if (!dtStr) continue;
      let ts = NaN;
      if (/^\d{9,13}(\.\d+)?$/.test(dtStr)) {
        const num = Number(dtStr);
        ts = num > 10_000_000_000 ? Math.floor(num / 1000) : Math.floor(num);
      } else {
        const normalized = dtStr.replace(/^(\d{4})\.(\d{2})\.(\d{2})/, '$1-$2-$3').replace(' ', 'T');
        const withTz = /[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`;
        ts = Math.floor(Date.parse(withTz) / 1000);
      }
      const o = Number(cols[iOpen]);
      const h = Number(cols[iHigh]);
      const l = Number(cols[iLow]);
      const c = Number(cols[iClose]);
      if (!Number.isFinite(ts) || ts <= 1_000_000_000 || ts >= 4_102_444_800) continue;
      if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
      if (o <= 0 || h <= 0 || l <= 0 || c <= 0) continue;
      if (h < l || h < Math.max(o, c) - spec.pip_size * 0.1 || l > Math.min(o, c) + spec.pip_size * 0.1) continue;
      parsed.push({
        time: ts,
        open: round(o, spec.digits),
        high: round(Math.max(h, o, c), spec.digits),
        low: round(Math.min(l, o, c), spec.digits),
        close: round(c, spec.digits),
        volume: iVol >= 0 ? Math.max(0, Math.round(Number(cols[iVol]) || 0)) : 0,
      });
    }
    if (parsed.length < 50) throw new Error('Could not parse enough valid OHLC rows (min 50).');
    parsed.sort((a, b) => a.time - b.time);
    const dedup: RawBar[] = [];
    for (const bar of parsed) {
      if (dedup.length && dedup[dedup.length - 1].time === bar.time) dedup[dedup.length - 1] = bar;
      else dedup.push(bar);
    }
    this.csvBars[sym] = { ...(this.csvBars[sym] ?? {}), [tf]: dedup.slice(-1000) };
    return {
      ok: true,
      symbol: sym,
      timeframe: tf,
      rows: dedup.length,
      last_close: dedup[dedup.length - 1].close,
    };
  }

  getSignals(sym?: PairSymbol): SignalRecord[] {
    try {
      const all = JSON.parse(localStorage.getItem(LS_SIGNALS) || '[]') as SignalRecord[];
      return sym ? all.filter((s) => s.symbol === sym) : all;
    } catch {
      return [];
    }
  }

  saveSignal(payload: Record<string, unknown>): SignalRecord {
    const all = this.getSignals();
    const now = Math.floor(Date.now() / 1000);
    const rec: SignalRecord = {
      id: nextLocalId(),
      symbol: payload.symbol as PairSymbol,
      timeframe: payload.timeframe as Timeframe,
      bias: String(payload.bias),
      confidence: Number(payload.confidence),
      entry: Number(payload.entry),
      sl: Number(payload.sl),
      tp1: Number(payload.tp1),
      tp2: Number(payload.tp2),
      tp3: Number(payload.tp3),
      rr: Number(payload.rr),
      status: 'OPEN',
      pnl_r: null,
      thesis: (payload.thesis as string[]) ?? [],
      source: String(payload.source || 'DEMO'),
      created_at: now,
      updated_at: now,
    };
    localStorage.setItem(LS_SIGNALS, JSON.stringify([rec, ...all].slice(0, 100)));
    return rec;
  }

  updateSignal(id: number, status: string, pnl_r?: number): SignalRecord | null {
    const all = this.getSignals();
    const target = all.find((s) => s.id === id);
    if (!target) return null;
    target.status = status;
    target.pnl_r = pnl_r ?? null;
    target.updated_at = Math.floor(Date.now() / 1000);
    localStorage.setItem(LS_SIGNALS, JSON.stringify(all));
    return target;
  }

  deleteSignal(id: number): boolean {
    const all = this.getSignals().filter((s) => s.id !== id);
    localStorage.setItem(LS_SIGNALS, JSON.stringify(all));
    return true;
  }

  getAlerts(): AlertRecord[] {
    try {
      return JSON.parse(localStorage.getItem(LS_ALERTS) || '[]') as AlertRecord[];
    } catch {
      return [];
    }
  }

  createAlert(p: { symbol: PairSymbol; condition: 'PRICE_ABOVE' | 'PRICE_BELOW'; target_value: number; message?: string }): AlertRecord {
    const all = this.getAlerts();
    const rec: AlertRecord = {
      id: nextLocalId(),
      symbol: p.symbol,
      condition: p.condition,
      target_value: p.target_value,
      message: p.message || '',
      active: 1,
      triggered: 0,
      triggered_at: null,
      created_at: Math.floor(Date.now() / 1000),
    };
    localStorage.setItem(LS_ALERTS, JSON.stringify([rec, ...all]));
    return rec;
  }

  deleteAlert(id: number): boolean {
    localStorage.setItem(LS_ALERTS, JSON.stringify(this.getAlerts().filter((a) => a.id !== id)));
    return true;
  }

  getSettings(): AppSettings {
    try {
      const saved = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}');
      return {
        data_mode: saved.data_mode ?? 'DEMO',
        webhook_url: saved.webhook_url ?? '',
        webhook_enabled: Boolean(saved.webhook_enabled),
        bridge_key: saved.bridge_key ?? '',
        account_balance: Number(saved.account_balance ?? 10000),
        risk_pct: Number(saved.risk_pct ?? 1.0),
        active_source: 'DEMO',
      };
    } catch {
      return {
        data_mode: 'DEMO',
        webhook_url: '',
        webhook_enabled: false,
        bridge_key: '',
        account_balance: 10000,
        risk_pct: 1.0,
        active_source: 'DEMO',
      };
    }
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const merged = { ...this.getSettings(), ...patch, active_source: 'DEMO' };
    localStorage.setItem(LS_SETTINGS, JSON.stringify(merged));
    return merged;
  }

  getMT5Status(): MT5Status {
    const pairs: MT5Status['pairs'] = {};
    for (const sym of LOCAL_PAIRS) {
      pairs[sym] = {
        timeframes: [],
        bars_count: {},
        last_bid: null,
        last_ask: null,
        spread_pips: null,
        last_update: null,
      };
    }
    const csvLoaded: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(this.csvBars)) {
      if (v) csvLoaded[k] = Object.keys(v);
    }
    return {
      connected: false,
      data_mode: this.getSettings().data_mode,
      last_seen: null,
      seconds_ago: null,
      ticks_received: 0,
      bars_received: 0,
      broker: '',
      account: '',
      client: '',
      pairs,
      csv_loaded: csvLoaded,
    };
  }
}

export const localEngine = new LocalEngine();
