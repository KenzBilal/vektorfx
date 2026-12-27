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

  // Strictly suppress live demo ticks on real/reader/historical charts
  if (!('source' in analysis) || analysis.source !== 'DEMO') livePrice = null;
  const isDark = theme === 'dark';

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    setHoverBar(null);
    const bullColor = isDark ? '#2bb673' : '#157f52';
    const bearColor = isDark ? '#e55365' : '#c43248';
    const gridColor = isDark ? 'rgba(255,255,255,0.045)' : 'rgba(17,19,24,0.055)';
    const borderColor = isDark ? '#242830' : '#dfe3e8';
    const textColor = isDark ? '#8e96a4' : '#555d6b';
    const labelBg = isDark ? '#22262d' : '#1e222a';

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor,
        fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, monospace",
        fontSize: 10.5,
      },
      grid: {
        vertLines: { color: gridColor },
        horzLines: { color: gridColor },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: isDark ? 'rgba(236,238,241,0.28)' : 'rgba(17,19,24,0.25)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: labelBg,
        },
        horzLine: {
          color: isDark ? 'rgba(236,238,241,0.28)' : 'rgba(17,19,24,0.25)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: labelBg,
        },
      },
      rightPriceScale: {
        borderColor,
        scaleMargins: {
          top: 0.08,
          bottom: overlays.volume ? 0.22 : 0.08,
        },
      },
      timeScale: {
        borderColor,
        timeVisible: analysis.timeframe !== 'D1',
        secondsVisible: false,
        rightOffset: overlays.forecast ? 8 : 4,
        minBarSpacing: 2,
      },
      handleScroll: true,
      handleScale: true,
    });

    chartRef.current = chart;

    const minMove = 10 ** -analysis.digits;
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: bullColor,
      downColor: bearColor,
      borderVisible: false,
      wickUpColor: bullColor,
      wickDownColor: bearColor,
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

    if (overlays.volume) {
      const volSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'vol',
        lastValueVisible: false,
        priceLineVisible: false,
      });
      chart.priceScale('vol').applyOptions({
        scaleMargins: { top: 0.84, bottom: 0 },
      });
      volSeries.setData(
        bars.map((b) => ({
          time: b.time as Time,
          value: b.volume,
          color:
            b.close >= b.open
              ? isDark ? 'rgba(43,182,115,0.22)' : 'rgba(21,127,82,0.18)'
              : isDark ? 'rgba(229,83,101,0.22)' : 'rgba(196,50,72,0.18)',
        }))
      );
    }

    if (overlays.emas) {
      const e20 = chart.addSeries(LineSeries, {
        color: isDark ? '#5b8def' : '#2f66d0',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      e20.setData(bars.map((b) => ({ time: b.time as Time, value: b.ema20 })));

      const e50 = chart.addSeries(LineSeries, {
        color: isDark ? '#a4abb6' : '#636b78',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      e50.setData(bars.map((b) => ({ time: b.time as Time, value: b.ema50 })));

      const e200 = chart.addSeries(LineSeries, {
        color: isDark ? '#d49a2a' : '#9e6b09',
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      e200.setData(bars.map((b) => ({ time: b.time as Time, value: b.ema200 })));
    }

    if (overlays.bb) {
      const bandColor = isDark ? 'rgba(142,150,164,0.45)' : 'rgba(85,93,107,0.40)';
      const up = chart.addSeries(LineSeries, {
        color: bandColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      const lo = chart.addSeries(LineSeries, {
        color: bandColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      up.setData(bars.map((b) => ({ time: b.time as Time, value: b.bb_upper })));
      lo.setData(bars.map((b) => ({ time: b.time as Time, value: b.bb_lower })));
    }

    if ('smc' in analysis && overlays.sr) {
      analysis.smc.sr_zones.forEach((z) => {
        candleSeries.createPriceLine({
          price: z.price,
          color: z.role === 'SUPPORT' ? 'rgba(43,182,115,0.45)' : 'rgba(229,83,101,0.45)',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: false,
          title: `${z.role === 'SUPPORT' ? 'S' : 'R'} ${z.touches}x`,
        });
      });
    }

    if ('smc' in analysis && overlays.smc) {
      const barTimes = new Set(bars.map((b) => b.time));
      const markers: SeriesMarker<Time>[] = [];
      analysis.smc.structure_events.forEach((ev) => {
        if (!barTimes.has(ev.time)) return;
        const isBull = ev.direction === 'BULLISH';
        markers.push({
          time: ev.time as Time,
          position: isBull ? 'belowBar' : 'aboveBar',
          color: isBull ? bullColor : bearColor,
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
          color: isDark ? 'rgba(91,141,239,0.5)' : 'rgba(47,102,208,0.45)',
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
          color: lastOb.type === 'BULLISH_OB' ? 'rgba(43,182,115,0.55)' : 'rgba(229,83,101,0.55)',
          lineWidth: 1,
          lineStyle: LineStyle.SparseDotted,
          axisLabelVisible: false,
          title: lastOb.type === 'BULLISH_OB' ? 'Bull OB' : 'Bear OB',
        });
      }
    }

    if ('trade_plan' in analysis && overlays.signal && analysis.trade_plan) {
      const tp = analysis.trade_plan;
      candleSeries.createPriceLine({
        price: tp.entry,
        color: isDark ? '#eceef1' : '#14161a',
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: 'Entry',
      });
      candleSeries.createPriceLine({
        price: tp.sl,
        color: bearColor,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'SL',
      });
      candleSeries.createPriceLine({
        price: tp.tp1,
        color: isDark ? 'rgba(43,182,115,0.7)' : 'rgba(21,127,82,0.7)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'TP1',
      });
      candleSeries.createPriceLine({
        price: tp.tp2,
        color: bullColor,
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: 'TP2',
      });
    }

    if ('forecast_path' in analysis && overlays.forecast && analysis.forecast_path.length > 1) {
      const lineCol = isDark ? '#5b8def' : '#2f66d0';
      const coneCol = isDark ? 'rgba(91,141,239,0.4)' : 'rgba(47,102,208,0.35)';
      const midLine = chart.addSeries(LineSeries, {
        color: lineCol,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      midLine.setData(analysis.forecast_path.map((p) => ({ time: p.time as Time, value: p.mid })));
      const upCone = chart.addSeries(LineSeries, {
        color: coneCol,
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      upCone.setData(analysis.forecast_path.map((p) => ({ time: p.time as Time, value: p.upper })));
      const dnCone = chart.addSeries(LineSeries, {
        color: coneCol,
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      dnCone.setData(analysis.forecast_path.map((p) => ({ time: p.time as Time, value: p.lower })));
    }

    const totalBars = bars.length;
    const rangeKey = `${analysis.symbol}:${analysis.timeframe}`;
    if (rangeKeyRef.current === rangeKey && savedRangeRef.current) {
      chart.timeScale().setVisibleLogicalRange(savedRangeRef.current);
    } else if (totalBars > 10) {
      const visibleCount = el.clientWidth < 500 ? 60 : 105;
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, totalBars - visibleCount),
        to: totalBars + (overlays.forecast ? 8 : 3),
      });
    }
    rangeKeyRef.current = rangeKey;

    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range) savedRangeRef.current = { from: range.from, to: range.to };
    });

    const barByTime = new Map<number, Bar>(bars.map((b) => [b.time, b]));
    chart.subscribeCrosshairMove((param) => {
      if (!param.time) {
        setHoverBar(null);
        return;
      }
      setHoverBar(barByTime.get(Number(param.time)) ?? null);
    });

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) chart.applyOptions({ width, height });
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

  useEffect(() => {
    if (!livePrice || !candleRef.current || !lastBarRef.current) return;
    const prev = lastBarRef.current;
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
  const closeDisplay = livePrice && !hoverBar ? livePrice : activeBar?.close;
  const showForecastLegend =
    overlays.forecast && 'forecast_path' in analysis && analysis.forecast_path.length > 1;

  return (
    <div className="flex flex-col w-full h-full min-h-[280px]">
      {/* Dedicated non-overlapping OHLC readout bar */}
      {activeBar && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] font-mono-num">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <span className="text-[var(--text-secondary)]">
              <span className="text-[var(--text-muted)] mr-1">O</span>
              {fmtPrice(activeBar.open, analysis.digits)}
            </span>
            <span className="text-[var(--text-secondary)]">
              <span className="text-[var(--text-muted)] mr-1">H</span>
              {fmtPrice(activeBar.high, analysis.digits)}
            </span>
            <span className="text-[var(--text-secondary)]">
              <span className="text-[var(--text-muted)] mr-1">L</span>
              {fmtPrice(activeBar.low, analysis.digits)}
            </span>
            <span className={barUp ? 'text-[var(--bull)] font-medium' : 'text-[var(--bear)] font-medium'}>
              <span className="text-[var(--text-muted)] font-normal mr-1">C</span>
              {fmtPrice(closeDisplay, analysis.digits)}
            </span>
          </div>
          <div className="hidden md:flex items-center gap-3 text-[10px]">
            {overlays.emas && (
              <>
                <span className="text-[var(--accent-line)]">EMA20 {fmtPrice(activeBar.ema20, analysis.digits)}</span>
                <span className="text-[var(--text-secondary)]">EMA50 {fmtPrice(activeBar.ema50, analysis.digits)}</span>
                <span className="text-[var(--gold)]">EMA200 {fmtPrice(activeBar.ema200, analysis.digits)}</span>
              </>
            )}
            {showForecastLegend && (
              <span className="text-[var(--accent-line)] border-l border-[var(--border-subtle)] pl-2.5">
                Illustrative model band
              </span>
            )}
          </div>
        </div>
      )}
      <div ref={containerRef} className="w-full flex-1 min-h-0" />
    </div>
  );
}
