export type BadgeTone = 'neutral' | 'bull' | 'bear' | 'warn';

interface StatusBadgeProps {
  label: string;
  tone?: BadgeTone;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
}

const TONE_STYLE: Record<BadgeTone, { cls: string; dot: string }> = {
  neutral: {
    cls: 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-subtle)]',
    dot: 'var(--text-muted)',
  },
  bull: {
    cls: 'bg-[var(--bull-soft)] text-[var(--bull)] border-[var(--bull-border)]',
    dot: 'var(--bull)',
  },
  bear: {
    cls: 'bg-[var(--bear-soft)] text-[var(--bear)] border-[var(--bear-border)]',
    dot: 'var(--bear)',
  },
  warn: {
    cls: 'bg-[var(--gold-soft)] text-[var(--gold)] border-[var(--gold-border)]',
    dot: 'var(--gold)',
  },
};

export function StatusBadge({ label, tone = 'neutral', dot = false, pulse = false, className = '' }: StatusBadgeProps) {
  const t = TONE_STYLE[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[4px] border text-[11px] font-medium whitespace-nowrap ${t.cls} ${className}`}
    >
      {dot && (
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${pulse ? 'animate-pulse-dot' : ''}`}
          style={{ backgroundColor: t.dot }}
        />
      )}
      <span>{label}</span>
    </span>
  );
}
