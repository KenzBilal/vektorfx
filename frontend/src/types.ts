export type PairSymbol = 'AUDUSD' | 'EURUSD' | 'GBPUSD' | 'NZDUSD' | 'XAUUSD';
export type Timeframe = 'M5' | 'M15' | 'H1' | 'H4' | 'D1';
export type DataMode = 'DEMO' | 'MARKET' | 'MT5';

export interface Quote {
  symbol: PairSymbol;
  bid: number;
  ask: number;
  mid: number;
  spread_pips: number;
  change_pct: number;
  high_24h: number;
  low_24h: number;
  updated_at: number;
  source: string;
}

export interface PairItem {
  symbol: PairSymbol;
  display_name: string;
  category: string;
  digits: number;
  pip_size: number;
  contract_size: number;
  accent: string;
  description: string;
  quote: Quote;
}

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ema20: number;
  ema50: number;
  ema200: number;
  bb_upper: number;
  bb_mid: number;
  bb_lower: number;
  rsi: number;
  macd: number;
  macd_signal: number;
  macd_hist: number;
}

export interface Pillar {
  label: string;
  score: number;
  weight: string;
}

export interface FeatureImportance {
  feature: string;
  key: string;
  importance: number;
}

export interface SRZone {
  price: number;
  role: 'SUPPORT' | 'RESISTANCE';
  touches: number;
  strength: number;
  distance_pips: number;
}

export interface FVG {
  type: 'BULLISH_FVG' | 'BEARISH_FVG';
  top: number;
  bottom: number;
  mid: number;
  time: number;
  size_pips: number;
}

export interface OrderBlock {
  type: 'BULLISH_OB' | 'BEARISH_OB';
  top: number;
  bottom: number;
  time: number;
  strength: number;
}

export interface StructureEvent {
  type: 'BOS' | 'CHoCH';
  direction: 'BULLISH' | 'BEARISH';
  price: number;
  time: number;
  index: number;
}

export interface CandlePattern {
  name: string;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
}

export interface TradePlan {
  side: 'BUY' | 'SELL';
  entry: number;
  entry_zone: [number, number];
  sl: number;
  tp1: number;
  tp2: number;
  tp3: number;
  risk_pips: number;
  tp1_pips: number;
  tp2_pips: number;
  tp3_pips: number;
  rr_tp1: number;
  rr_tp2: number;
  rr_tp3: number;
  invalidation: number;
}

export interface ForecastPoint {
  time: number;
  mid: number;
  upper: number;
  lower: number;
}

export interface AnalysisResponse {
  symbol: PairSymbol;
  display_name: string;
  category: string;
  accent: string;
  digits: number;
  pip_size: number;
  contract_size: number;
  timeframe: Timeframe;
  source: string;
  updated_at: number;
  price: number;
  change_pips_bar: number;
  quote?: Quote;
  prediction: {
    bias: 'STRONG BUY' | 'BUY' | 'NEUTRAL' | 'SELL' | 'STRONG SELL';
    side: 'BUY' | 'SELL';
    composite_score: number;
    confidence: number;
    horizon_bars: number;
    probabilities: {
      up: number;
      flat: number;
      down: number;
    };
    pillars: Pillar[];
    thesis: string[];
    model: {
      type: string;
      ready: boolean;
      oos_accuracy: number;
      sample_size: number;
      feature_importance: FeatureImportance[];
    };
  };
  trade_plan: TradePlan;
  indicators: {
    ema20: number;
    ema50: number;
    ema200: number;
    rsi: number;
    macd: number;
    macd_signal: number;
    macd_hist: number;
    adx: number;
    plus_di: number;
    minus_di: number;
    atr: number;
    atr_pips: number;
    bb_pct: number;
    stoch_rsi_k: number;
  };
  smc: {
    structure_trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    structure_events: StructureEvent[];
    fvgs: FVG[];
    order_blocks: OrderBlock[];
    sr_zones: SRZone[];
    nearest_support: SRZone | null;
    nearest_resistance: SRZone | null;
    patterns: CandlePattern[];
    pivots: Record<string, number>;
  };
  forecast_path: ForecastPoint[];
  bars: Bar[];
}

export interface OverviewCard {
  symbol: PairSymbol;
  display_name: string;
  category: string;
  accent: string;
  digits: number;
  source: string;
  quote: Quote;
  sparkline: number[];
  bias: 'STRONG BUY' | 'BUY' | 'NEUTRAL' | 'SELL' | 'STRONG SELL';
  side: 'BUY' | 'SELL';
  confidence: number;
  probabilities: { up: number; flat: number; down: number };
  atr_pips: number;
  rsi: number;
  structure_trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  nearest_support: SRZone | null;
  nearest_resistance: SRZone | null;
  trade_plan: TradePlan;
}

export interface OverviewResponse {
  timeframe: Timeframe;
  source: string;
  updated_at: number;
  cards: OverviewCard[];
  usd_strength: {
    usd_index_score: number;
    usd_bias: string;
    pairs_strength: Array<{
      symbol: PairSymbol;
      base: string;
      score: number;
      change_6: number;
      change_20: number;
      accent: string;
    }>;
    correlation: {
      labels: PairSymbol[];
      matrix: number[][];
    };
  };
}

export interface MTFRow {
  timeframe: Timeframe;
  source: string;
  bias: string;
  confidence: number;
  composite_score: number;
  rsi: number;
  adx: number;
  structure: string;
  p_up: number;
  p_down: number;
}

export interface MTFResponse {
  symbol: PairSymbol;
  alignment: string;
  bull_count: number;
  bear_count: number;
  rows: MTFRow[];
}

export interface BacktestResponse {
  symbol: PairSymbol;
  timeframe: Timeframe;
  source: string;
  rr_target: number;
  min_confidence: number;
  error?: string;
  metrics: {
    total_trades: number;
    win_rate: number;
    profit_factor: number;
    expected_r: number;
    total_return_pct: number;
    max_drawdown_pct: number;
    sharpe_proxy: number;
  };
  equity_curve: Array<{ time: number; equity: number }>;
  trades: Array<{
    id: number;
    side: 'BUY' | 'SELL';
    entry_time: number;
    exit_time: number;
    entry: number;
    sl: number;
    tp: number;
    exit: number;
    outcome: 'TP' | 'SL' | 'TIME';
    pnl_r: number;
    confidence: number;
  }>;
  feature_importance: FeatureImportance[];
}

export interface SignalRecord {
  id: number;
  symbol: PairSymbol;
  timeframe: Timeframe;
  bias: string;
  confidence: number;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  tp3: number;
  rr: number;
  status: string;
  pnl_r: number | null;
  thesis: string[] | string;
  source: string;
  created_at: number;
  updated_at: number;
}

export interface AlertRecord {
  id: number;
  symbol: PairSymbol;
  condition: 'PRICE_ABOVE' | 'PRICE_BELOW';
  target_value: number;
  message: string;
  active: number;
  triggered: number;
  triggered_at: number | null;
  created_at: number;
}

export interface MT5Status {
  connected: boolean;
  data_mode: DataMode;
  last_seen: number | null;
  seconds_ago: number | null;
  ticks_received: number;
  bars_received: number;
  broker: string;
  account: string;
  client: string;
  pairs: Record<
    string,
    {
      timeframes: string[];
      bars_count: Record<string, number>;
      last_bid: number | null;
      last_ask: number | null;
      spread_pips: number | null;
      last_update: number | null;
    }
  >;
  csv_loaded: Record<string, string[]>;
}

export interface AppSettings {
  data_mode: DataMode;
  webhook_url: string;
  webhook_enabled: boolean;
  bridge_key: string;
  account_balance: number;
  risk_pct: number;
  active_source: string;
}
