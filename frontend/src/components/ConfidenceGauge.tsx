interface ConfidenceGaugeProps {
  value: number; // 0..100
  bias: string;
  size?: number;
}

export function ConfidenceGauge({ value, bias, size = 112 }: ConfidenceGaugeProps) {
  const clamped = Math.max(0, Math.min(100, value));
  const stroke = 9;
  const r = (size - stroke) / 2;
  const cx = size / 2;
  const cy = size / 2;
  // 240-degree sweep arc from 150deg to 390deg
  const startAngle = 150;
  const sweep = 240;
  const circumference = 2 * Math.PI * r;
  const arcLen = (sweep / 360) * circumference;
  const filledLen = (clamped / 100) * arcLen;

  const isBuy = bias.includes('BUY');
  const isSell = bias.includes('SELL');
  const gradId = `gauge-grad-${isBuy ? 'bull' : isSell ? 'bear' : 'neut'}`;
  const c1 = isBuy ? '#34d399' : isSell ? '#fb7185' : '#fbbf24';
  const c2 = isBuy ? '#059669' : isSell ? '#e11d48' : '#d97706';

  return (
    <div className="relative flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="overflow-visible">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={c1} />
            <stop offset="100%" stopColor={c2} />
          </linearGradient>
        </defs>
        <g transform={`rotate(${startAngle} ${cx} ${cy})`}>
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke="rgba(148,163,184,0.16)"
            strokeWidth={stroke}
            strokeDasharray={`${arcLen} ${circumference}`}
            strokeLinecap="round"
          />
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke={`url(#${gradId})`}
            strokeWidth={stroke}
            strokeDasharray={`${filledLen} ${circumference}`}
            strokeLinecap="round"
            style={{
              transition: 'stroke-dasharray 0.65s cubic-bezier(0.22, 1, 0.36, 1)',
              filter: `drop-shadow(0 0 6px ${c1}55)`,
            }}
          />
        </g>
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center pt-1">
        <span className="font-mono-num text-[22px] font-bold tracking-tight leading-none" style={{ color: c1 }}>
          {clamped.toFixed(0)}
          <span className="text-[11px] font-medium opacity-75">%</span>
        </span>
        <span className="text-[9px] uppercase tracking-[0.14em] text-[var(--text-muted)] mt-1">
          Confidence
        </span>
      </div>
    </div>
  );
}
