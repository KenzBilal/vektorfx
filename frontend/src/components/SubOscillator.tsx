import { useEffect, useRef } from 'react';
import {
  ColorType,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type Time,
} from 'lightweight-charts';
import type { Bar } from '../types';

interface SubOscillatorProps {
  bars: Bar[];
  mode: 'RSI' | 'MACD';
  theme: 'dark' | 'light';
}

export function SubOscillator({ bars, mode, theme }: SubOscillatorProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const isDark = theme === 'dark';

  useEffect(() => {
    const el = ref.current;
    if (!el || !bars.length) return;

    const borderColor = isDark ? '#242830' : '#dfe3e8';
    const chart = createChart(el, {
      handleScroll: { vertTouchDrag: false },
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: isDark ? '#8e96a4' : '#555d6b',
        fontFamily: "'JetBrains Mono', ui-monospace, monospace",
        fontSize: 10,
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(17,19,24,0.04)' },
        horzLines: { color: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(17,19,24,0.04)' },
      },
      rightPriceScale: { borderColor },
      timeScale: { borderColor, timeVisible: true, secondsVisible: false },
      crosshair: { horzLine: { visible: false } },
    });

    if (mode === 'RSI') {
      const s = chart.addSeries(LineSeries, {
        color: isDark ? '#a4abb6' : '#48505e',
        lineWidth: 1,
        priceLineVisible: false,
      });
      s.setData(bars.map((b) => ({ time: b.time as Time, value: b.rsi })));
      s.createPriceLine({
        price: 70,
        color: 'rgba(229,83,101,0.45)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
        title: '70',
      });
      s.createPriceLine({
        price: 30,
        color: 'rgba(43,182,115,0.45)',
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
        title: '30',
      });
    } else {
      const h = chart.addSeries(HistogramSeries, { priceLineVisible: false });
      h.setData(
        bars.map((b) => ({
          time: b.time as Time,
          value: b.macd_hist,
          color:
            b.macd_hist >= 0
              ? isDark ? 'rgba(43,182,115,0.55)' : 'rgba(21,127,82,0.5)'
              : isDark ? 'rgba(229,83,101,0.55)' : 'rgba(196,50,72,0.5)',
        }))
      );
      const m = chart.addSeries(LineSeries, {
        color: isDark ? '#5b8def' : '#2f66d0',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      const sig = chart.addSeries(LineSeries, {
        color: isDark ? '#d49a2a' : '#9e6b09',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      m.setData(bars.map((b) => ({ time: b.time as Time, value: b.macd })));
      sig.setData(bars.map((b) => ({ time: b.time as Time, value: b.macd_signal })));
    }

    const total = bars.length;
    const count = el.clientWidth < 500 ? 60 : 105;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, total - count), to: total + 2 });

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
    };
  }, [bars, mode, isDark]);

  return <div ref={ref} className="w-full h-[156px]" />;
}
