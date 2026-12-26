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

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: isDark ? '#94a3b8' : '#475569',
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 10,
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(148,163,184,0.05)' : 'rgba(15,23,42,0.04)' },
        horzLines: { color: isDark ? 'rgba(148,163,184,0.05)' : 'rgba(15,23,42,0.04)' },
      },
      rightPriceScale: {
        borderColor: isDark ? 'rgba(148,163,184,0.1)' : 'rgba(15,23,42,0.08)',
      },
      timeScale: {
        borderColor: isDark ? 'rgba(148,163,184,0.1)' : 'rgba(15,23,42,0.08)',
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        horzLine: { visible: false },
      },
    });

    if (mode === 'RSI') {
      const s = chart.addSeries(LineSeries, {
        color: '#a78bfa',
        lineWidth: 2,
        priceLineVisible: false,
      });
      s.setData(bars.map((b) => ({ time: b.time as Time, value: b.rsi })));
      s.createPriceLine({ price: 70, color: 'rgba(244,63,94,0.45)', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: 'OB 70' });
      s.createPriceLine({ price: 30, color: 'rgba(16,185,129,0.45)', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: 'OS 30' });
    } else {
      const h = chart.addSeries(HistogramSeries, { priceLineVisible: false });
      h.setData(
        bars.map((b) => ({
          time: b.time as Time,
          value: b.macd_hist,
          color: b.macd_hist >= 0 ? 'rgba(16,185,129,0.6)' : 'rgba(244,63,94,0.6)',
        }))
      );
      const m = chart.addSeries(LineSeries, { color: '#38bdf8', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      const sig = chart.addSeries(LineSeries, { color: '#f59e0b', lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
      m.setData(bars.map((b) => ({ time: b.time as Time, value: b.macd })));
      sig.setData(bars.map((b) => ({ time: b.time as Time, value: b.macd_signal })));
    }

    const total = bars.length;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, total - 105), to: total + 2 });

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

  return <div ref={ref} className="w-full h-[145px]" />;
}
