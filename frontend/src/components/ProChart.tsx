import { useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesApi,
  type SeriesMarker,
  type Time,
} from 'lightweight-charts';
import type { AnalysisResponse, Bar } from '../types';
import { fmtPrice } from '../api';

export interface ChartOverlays {
  emas: boolean;
  bb: boolean;
  sr: boolean;
  smc: boolean;
  signal: boolean;
  forecast: boolean;
  volume: boolean;
}

interface ProChartProps {
  analysis: AnalysisResponse | Pick<AnalysisResponse, 'symbol' | 'timeframe' | 'digits' | 'bars'>;
  overlays: ChartOverlays;
  theme: 'dark' | 'light';
  livePrice?: number | null;
}

export function ProChart({ analysis, overlays, theme, livePrice }: ProChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const lastBarRef = useRef<Bar | null>(null);
  const rangeKeyRef = useRef<string | null>(null);
  const savedRangeRef = useRef<{ from: number; to: number } | null>(null);
  const [hoverBar, setHoverBar] = useState<Bar | null>(null);

  if (!('source' in analysis) || analysis.source !== 'DEMO') livePrice = null;
  const isDark = theme === 'dark';

  // Rebuild chart whenever symbol, timeframe, theme, or overlays change
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: isDark ? '#94a3b8' : '#475569',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(148,163,184,0.06)' : 'rgba(15,23,42,0.05)' },
        horzLines: { color: isDark ? 'rgba(148,163,184,0.06)' : 'rgba(15,23,42,0.05)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: isDark ? 'rgba(148,163,184,0.35)' : 'rgba(15,23,42,0.28)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: isDark ? '#1e293b' : '#0f172a',
        },
        horzLine: {
          color: isDark ? 'rgba(148,163,184,0.35)' : 'rgba(15,23,42,0.28)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: isDark ? '#1e293b' : '#0f172a',
        },
      },
      rightPriceScale: {
        borderColor: isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.1)',
        scaleMargins: {
          top: 0.1,
          bottom: overlays.volume ? 0.22 : 0.1,
        },
      },
      timeScale: {
        borderColor: isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.1)',
        timeVisible: analysis.timeframe !== 'D1',
        secondsVisible: false,
        rightOffset: overlays.forecast ? 9 : 4,
      },
      handleScroll: true,
      handleScale: true,
    });

    chartRef.current = chart;

    const minMove = 10 ** -analysis.digits;
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10b981',
      downColor: '#f43f5e',
      borderVisible: false,
      wickUpColor: '#10b981',
      wickDownColor: '#f43f5e',
      priceFormat: {
        type: 'price',
        precision: analysis.digits,
        minMove,
      },
    });
    candleRef.current = candleSeries;

    const bars = analysis.bars;
    candleSeries.setData(
      bars.map((b) => ({
        time: b.time as Time,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      }))
    );
    lastBarRef.current = bars[bars.length - 1] ?? null;

    // Optional Volume histogram
    if (overlays.volume) {
      const volSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'vol',
      });
      chart.priceScale('vol').applyOptions({
        scaleMargins: { top: 0.84, bottom: 0 },
      });
      volSeries.setData(
        bars.map((b) => ({
          time: b.time as Time,
          value: b.volume,
          color: b.close >= b.open ? 'rgba(16,185,129,0.22)' : 'rgba(244,63,94,0.22)',
        }))
      );
    }

    // EMAs
    if (overlays.emas) {
      const e20 = chart.addSeries(LineSeries, {
        color: '#38bdf8',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      e20.setData(bars.map((b) => ({ time: b.time as Time, value: b.ema20 })));

      const e50 = chart.addSeries(LineSeries, {
        color: '#a78bfa',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      e50.setData(bars.map((b) => ({ time: b.time as Time, value: b.ema50 })));

      const e200 = chart.addSeries(LineSeries, {
        color: '#f59e0b',
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      e200.setData(bars.map((b) => ({ time: b.time as Time, value: b.ema200 })));
    }

    // Bollinger Bands
    if (overlays.bb) {
      const up = chart.addSeries(LineSeries, {
        color: 'rgba(99,102,241,0.55)',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      const lo = chart.addSeries(LineSeries, {
        color: 'rgba(99,102,241,0.55)',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      up.setData(bars.map((b) => ({ time: b.time as Time, value: b.bb_upper })));
      lo.setData(bars.map((b) => ({ time: b.time as Time, value: b.bb_lower })));
    }

    // Support & Resistance horizontal lines
    if ('smc' in analysis && overlays.sr) {
      analysis.smc.sr_zones.forEach((z) => {
        candleSeries.createPriceLine({
          price: z.price,
          color: z.role === 'SUPPORT' ? 'rgba(16,185,129,0.5)' : 'rgba(244,63,94,0.5)',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
          title: `${z.role === 'SUPPORT' ? 'S' : 'R'} (${z.touches}x)`,
        });
      });
    }

    // SMC BOS/CHoCH markers + latest Order Block / FVG reference lines
    if ('smc' in analysis && overlays.smc) {
      const barTimes = new Set(bars.map((b) => b.time));
      const markers: SeriesMarker<Time>[] = [];
      analysis.smc.structure_events.forEach((ev) => {
        if (!barTimes.has(ev.time)) return;
        const isBull = ev.direction === 'BULLISH';
        markers.push({
          time: ev.time as Time,
          position: isBull ? 'belowBar' : 'aboveBar',
          color: isBull ? '#10b981' : '#f43f5e',
          shape: isBull ? 'arrowUp' : 'arrowDown',
          text: ev.type,
        });
      });
      if (markers.length) {
        markers.sort((a, b) => Number(a.time) - Number(b.time));
        createSeriesMarkers(candleSeries, markers);
      }

      const lastFvg = analysis.smc.fvgs[analysis.smc.fvgs.length - 1];
      if (lastFvg) {
        candleSeries.createPriceLine({
          price: lastFvg.mid,
          color: lastFvg.type === 'BULLISH_FVG' ? 'rgba(56,189,248,0.55)' : 'rgba(251,146,60,0.55)',
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: false,
          title: lastFvg.type === 'BULLISH_FVG' ? 'Bull FVG' : 'Bear FVG',
        });
      }

      const lastOb = analysis.smc.order_blocks[analysis.smc.order_blocks.length - 1];
      if (lastOb) {
        const edge = lastOb.type === 'BULLISH_OB' ? lastOb.top : lastOb.bottom;
        candleSeries.createPriceLine({
          price: edge,
          color: lastOb.type === 'BULLISH_OB' ? 'rgba(16,185,129,0.65)' : 'rgba(244,63,94,0.65)',
          lineWidth: 1,
          lineStyle: LineStyle.SparseDotted,
          axisLabelVisible: false,
          title: lastOb.type === 'BULLISH_OB' ? 'Bull OB' : 'Bear OB',
        });
      }
    }

    // Signal Plan Lines (ONLY when trade_plan exists — never for NEUTRAL!)
    if ('trade_plan' in analysis && overlays.signal && analysis.trade_plan) {
      const tp = analysis.trade_plan;
      candleSeries.createPriceLine({
        price: tp.entry,
        color: '#6366f1',
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: `Entry`,
      });
      candleSeries.createPriceLine({
        price: tp.sl,
        color: '#f43f5e',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `SL`,
      });
      candleSeries.createPriceLine({
        price: tp.tp1,
        color: '#34d399',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `TP1`,
      });
      candleSeries.createPriceLine({
        price: tp.tp2,
        color: '#10b981',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: `TP2`,
      });
    }

    // Projected AI Forecast Cone
    if ('forecast_path' in analysis && overlays.forecast && analysis.forecast_path.length > 1) {
      const midLine = chart.addSeries(LineSeries, {
        color: '#38bdf8',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      midLine.setData(analysis.forecast_path.map((p) => ({ time: p.time as Time, value: p.mid })));

      const upCone = chart.addSeries(LineSeries, {
        color: 'rgba(56,189,248,0.38)',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      upCone.setData(analysis.forecast_path.map((p) => ({ time: p.time as Time, value: p.upper })));

      const dnCone = chart.addSeries(LineSeries, {
        color: 'rgba(56,189,248,0.38)',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      dnCone.setData(analysis.forecast_path.map((p) => ({ time: p.time as Time, value: p.lower })));
    }

    // Preserve user zoom/scroll when refreshing the same symbol & timeframe; fit only on symbol/timeframe change
    const totalBars = bars.length;
    const rangeKey = `${analysis.symbol}:${analysis.timeframe}`;
    if (rangeKeyRef.current === rangeKey && savedRangeRef.current) {
      chart.timeScale().setVisibleLogicalRange(savedRangeRef.current);
    } else if (totalBars > 10) {
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, totalBars - 105),
        to: totalBars + (overlays.forecast ? 8 : 3),
      });
    }
    rangeKeyRef.current = rangeKey;

    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range) savedRangeRef.current = { from: range.from, to: range.to };
    });

    // Crosshair HUD readout
    const barByTime = new Map<number, Bar>(bars.map((b) => [b.time, b]));
    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHoverBar(null);
        return;
      }
      const match = barByTime.get(Number(param.time));
      setHoverBar(match ?? null);
    });

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          chart.applyOptions({ width, height });
        }
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
    };
  }, [analysis, overlays, isDark]);

  // Smoothly update active candle on live ticks without resetting chart zoom!
  useEffect(() => {
    if (!livePrice || !candleRef.current || !lastBarRef.current) return;
    const prev = lastBarRef.current;
    // Sanity guard: never allow a mismatched pair tick to corrupt the active scale
    if (prev.close > 0 && Math.abs(livePrice - prev.close) / prev.close > 0.08) return;
    const updated: Bar = {
      ...prev,
      close: livePrice,
      high: Math.max(prev.high, livePrice),
      low: Math.min(prev.low, livePrice),
    };
    lastBarRef.current = updated;
    try {
      candleRef.current.update({
        time: updated.time as Time,
        open: updated.open,
        high: updated.high,
        low: updated.low,
        close: updated.close,
      });
    } catch {
      // ignore if chart unmounted mid-tick
    }
  }, [livePrice]);

  const activeBar = hoverBar ?? analysis.bars[analysis.bars.length - 1];
  const barUp = activeBar ? activeBar.close >= activeBar.open : true;

  return (
    <div className="relative w-full h-full min-h-[340px]">
      {/* Floating clean OHLC HUD */}
      {activeBar && (
        <div className="pointer-events-none absolute top-3 left-3 z-10 max-w-[calc(100%-70px)] sm:max-w-[calc(100%-190px)] flex flex-wrap items-center gap-x-2.5 sm:gap-x-3 gap-y-0.5 sm:gap-y-1 text-[10px] sm:text-[11px] font-mono-num px-2 sm:px-2.5 py-1 sm:py-1.5 rounded-lg bg-[var(--bg-surface)]/80 backdrop-blur-md border border-[var(--border-subtle)]">
          <span className="font-semibold text-[var(--text-primary)]">{analysis.symbol}</span>
          <span className="text-[var(--text-muted)]">{analysis.timeframe}</span>
          <span>
            <span className="text-[var(--text-muted)] mr-1">O</span>
            {fmtPrice(activeBar.open, analysis.digits)}
          </span>
          <span>
            <span className="text-[var(--text-muted)] mr-1">H</span>
            {fmtPrice(activeBar.high, analysis.digits)}
          </span>
          <span>
            <span className="text-[var(--text-muted)] mr-1">L</span>
            {fmtPrice(activeBar.low, analysis.digits)}
          </span>
          <span className={barUp ? 'text-[var(--bull)] font-medium' : 'text-[var(--bear)] font-medium'}>
            <span className="text-[var(--text-muted)] mr-1 font-normal">C</span>
            {fmtPrice(livePrice && !hoverBar ? livePrice : activeBar.close, analysis.digits)}
          </span>
          {overlays.emas && (
            <span className="hidden md:inline-flex items-center gap-2 ml-1 text-[10px]">
              <span className="text-sky-400">E20 {fmtPrice(activeBar.ema20, analysis.digits)}</span>
              <span className="text-violet-400">E50 {fmtPrice(activeBar.ema50, analysis.digits)}</span>
              <span className="text-amber-400">E200 {fmtPrice(activeBar.ema200, analysis.digits)}</span>
            </span>
          )}
        </div>
      )}

      {/* Compact forecast legend placed cleanly at top-right away from volume bars */}
      {overlays.forecast && (
        <div className="pointer-events-none absolute top-3 right-[76px] z-10 hidden sm:flex items-center gap-1.5 text-[10px] text-sky-400 px-2 py-1 rounded-md bg-[var(--bg-surface)]/80 backdrop-blur border border-sky-500/20">
          <span className="w-3 border-t-2 border-dashed border-sky-400 inline-block" />
          AI Forecast Cone
        </div>
      )}

      <div ref={containerRef} className="w-full h-full" />
    </div>
  );
}
