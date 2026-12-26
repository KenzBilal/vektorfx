import { useState } from 'react';
import { Bell, X } from 'lucide-react';
import type { PairSymbol } from '../types';
import { fmtPrice } from '../api';

interface AlertModalProps {
  symbol: PairSymbol;
  currentPrice: number;
  digits: number;
  onClose: () => void;
  onSubmit: (payload: { symbol: PairSymbol; condition: 'PRICE_ABOVE' | 'PRICE_BELOW'; target_value: number; message: string }) => Promise<void>;
}

export function AlertModal({ symbol, currentPrice, digits, onClose, onSubmit }: AlertModalProps) {
  const [condition, setCondition] = useState<'PRICE_ABOVE' | 'PRICE_BELOW'>('PRICE_ABOVE');
  const step = digits === 2 ? 2.5 : 0.0015;
  const [target, setTarget] = useState((currentPrice + step).toFixed(digits));
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(target);
    if (Number.isNaN(val)) return;
    setBusy(true);
    try {
      await onSubmit({ symbol, condition, target_value: val, message });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="glass-panel rounded-2xl w-full max-w-md p-5 animate-fade-up">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-[var(--ai-soft)] flex items-center justify-center text-[var(--ai-cyan)]">
              <Bell className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold">Create Price Alert</h3>
              <p className="text-[11px] text-[var(--text-muted)]">
                {symbol} · Now <span className="font-mono-num text-[var(--text-secondary)]">{fmtPrice(currentPrice, digits)}</span>
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {(['PRICE_ABOVE', 'PRICE_BELOW'] as const).map((c) => (
              <button
                type="button"
                key={c}
                onClick={() => {
                  setCondition(c);
                  setTarget((currentPrice + (c === 'PRICE_ABOVE' ? step : -step)).toFixed(digits));
                }}
                className={`px-3 py-2 rounded-xl text-xs font-medium border transition cursor-pointer ${
                  condition === c
                    ? 'bg-[var(--ai-soft)] border-indigo-500/40 text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {c === 'PRICE_ABOVE' ? 'Crosses Above ≥' : 'Crosses Below ≤'}
              </button>
            ))}
          </div>

          <div>
            <label className="block text-[11px] text-[var(--text-muted)] mb-1.5">Target Price</label>
            <input
              type="number"
              step="any"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono-num text-sm focus:outline-none focus:border-indigo-500/50"
              required
            />
          </div>

          <div>
            <label className="block text-[11px] text-[var(--text-muted)] mb-1.5">Note (Optional)</label>
            <input
              type="text"
              placeholder="e.g. Breakout above H4 resistance"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs focus:outline-none focus:border-indigo-500/50"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer disabled:opacity-50"
            >
              {busy ? 'Saving…' : 'Set Alert'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
