export type PairSymbol = 'AUDUSD' | 'EURUSD' | 'GBPUSD' | 'NZDUSD' | 'XAUUSD';
export type Timeframe = 'M5' | 'M15' | 'H1' | 'H4' | 'D1';
export type DataMode = 'DEMO' | 'MARKET' | 'MT5';

export interface FreshnessInfo {
  source: string;
  is_synthetic: boolean;
  is_live: boolean;
  is_delayed: boolean;
  is_stale: boolean;
  market_closed: boolean;
  last_quote_at: number | null;
  last_candle_at: number | null;
  last_closed_candle_at: number | null;
  broker_symbol: string | null;
  instrument_note: string | null;
  error: string | null;
}

export interface Quote {
  digits?: number;
  symbol: PairSymbol;
  broker_symbol?: string | null;
  bid: number | null;
  ask: number | null;
  mid: number | null;
  spread_pips: number | null;
  change_pct: number;
  high_24h: number | null;
  low_24h: number | null;
  updated_at: number | null;
  source: string;
  is_synthetic?: boolean;
  is_stale?: boolean;
  market_closed?: boolean;
  status?: string;
  instrument_note?: string | null;
}

export interface PairItem {
  symbol: PairSymbol;
  display_name: string;
  category: string;
  digits: number;
  pip_size: number;
  tick_size?: number;
  contract_size: number;
  volume_min?: number;
  volume_max?: number;
  volume_step?: number;
  accent: string;
  description: string;
  yahoo_proxy_note?: string | null;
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

export interface RiskCalcResult {
  allowed: boolean;
  symbol: PairSymbol;
  account_currency: string;
  quote_currency: string;
  balance: number;
  risk_pct: number;
  risk_budget: number;
  stop_pips: number;
  spread_pips: number;
  slippage_pips: number;
  commission_per_lot_rt: number;
  conversion_rate_quote_to_account: number;
  pip_value_per_lot: number;
  cost_per_lot: number;
  loss_per_lot: number;
  raw_lots: number;
  recommended_lots: number;
  volume_min: number;
  volume_max: number;
  volume_step: number;
  min_lot_estimated_loss: number;
  actual_estimated_loss: number;
  actual_risk_pct: number;
  reason: string | null;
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
  tick_size?: number;
  contract_size: number;
  volume_min?: number;
  volume_max?: number;
  volume_step?: number;
  timeframe: Timeframe;
  source: string;
  is_synthetic?: boolean;
  freshness?: FreshnessInfo;
  updated_at: number;
  price: number;
  change_pips_bar: number;
  quote?: Quote | null;
  prediction: {
    mode?: 'HYBRID_ML' | 'CONFLUENCE_ONLY';
    bias: 'STRONG BUY' | 'BUY' | 'NEUTRAL' | 'SELL' | 'STRONG SELL';
    side: 'BUY' | 'SELL' | null;
    composite_score: number;
    confluence_score?: number;
    confidence: number;
    horizon_bars: number;
    probabilities: {
      up: number;
      flat: number;
      down: number;
    } | null;
    pillars: Pillar[];
    thesis: string[];
    model: {
      type: string;
      ready: boolean;
      status?: 'READY' | 'UNAVAILABLE';
      calibrated?: boolean;
      purge_gap_bars?: number;
      oos_accuracy: number | null;
      baseline_accuracy?: number | null;
      edge_vs_baseline_pct?: number | null;
      brier_score?: number | null;
      sample_size: number;
      test_size?: number;
      feature_importance: FeatureImportance[];
      reason?: string | null;
    };
  };
  trade_plan: TradePlan | null;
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
  unavailable?: boolean;
  error?: string | null;
  freshness?: FreshnessInfo;
  quote: Quote;
  sparkline: number[];
  bias: 'STRONG BUY' | 'BUY' | 'NEUTRAL' | 'SELL' | 'STRONG SELL';
  side: 'BUY' | 'SELL' | null;
  confidence: number;
  probabilities: { up: number; flat: number; down: number } | null;
  atr_pips: number;
  rsi: number;
  structure_trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  nearest_support: SRZone | null;
  nearest_resistance: SRZone | null;
  trade_plan: TradePlan | null;
}

export interface OverviewResponse {
  timeframe: Timeframe;
  source: string;
  is_synthetic?: boolean;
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
      aligned_bars?: number;
      method?: string;
    };
  };
}

export interface MTFRow {
  timeframe: Timeframe;
  source: string;
  unavailable?: boolean;
  error?: string | null;
  bias: string;
  confidence: number;
  composite_score: number;
  rsi: number;
  adx: number;
  structure: string;
  p_up: number | null;
  p_down: number | null;
}

export interface MTFResponse {
  symbol: PairSymbol;
  alignment: string;
  bull_count: number;
  bear_count: number;
  rows: MTFRow[];
}

export interface BacktestResponse {
  digits?: number;
  symbol: PairSymbol;
  timeframe: Timeframe;
  source: string;
  is_synthetic?: boolean;
  rr_target?: number;
  min_confidence?: number;
  error?: string;
  costs?: {
    spread_pips: number;
    slippage_pips: number;
    commission_per_lot_rt: number;
    total_cost_r: number;
  };
  metrics: {
    total_trades?: number;
    win_rate?: number;
    profit_factor?: number | null;
    expected_r?: number;
    total_return_pct?: number;
    max_drawdown_pct?: number;
    baseline_buy_hold_pct?: number;
    ml_oos_accuracy?: number | null;
  };
  folds?: Array<{
    fold: number;
    train_bars: number;
    purge_gap: number;
    test_bars: number;
    ml_used: boolean;
    trades: number;
  }>;
  equity_curve: Array<{ time: number; equity: number }>;
  trades: Array<{
    id: number;
    fold?: number;
    side: 'BUY' | 'SELL';
    entry_time: number;
    exit_time: number;
    entry: number;
    sl: number;
    tp: number;
    exit: number;
    outcome: 'TP' | 'SL' | 'TIME';
    pnl_r: number;
    cost_r?: number;
    confidence: number;
  }>;
  feature_importance: FeatureImportance[];
  limitations?: string[];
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
  market_closed?: boolean;
  last_seen: number | null;
  seconds_ago: number | null;
  stale_after_sec?: number;
  utc_offset_sec?: number | null;
  ticks_received: number;
  bars_received: number;
  broker?: string;
  account?: string;
  client?: string;
  pairs: Record<
    string,
    {
      broker_symbol?: string | null;
      timeframes: string[];
      bars_count: Record<string, number>;
      last_candle_at?: Record<string, number>;
      digits?: number;
      market_closed?: boolean;
      last_bid: number | null;
      last_ask: number | null;
      spread_pips: number | null;
      last_update: number | null;
      is_stale?: boolean;
    }
  >;
  csv_loaded?: Record<string, string[]>;
}

export interface AppSettings {
  data_mode: DataMode;
  webhook_url?: string;
  webhook_enabled: boolean;
  webhook_url_configured?: boolean;
  bridge_key?: string;
  bridge_key_configured?: boolean;
  account_balance: number;
  risk_pct: number;
  account_currency?: string;
  active_source: string;
}
