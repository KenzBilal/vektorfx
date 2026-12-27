import { useState } from 'react';
import type { PairSymbol } from '../types';
import { fmtPrice } from '../api';
import { Sheet } from './Sheet';

interface AlertModalProps {
  symbol: PairSymbol;
  currentPrice: number;
  digits: number;
  onClose: () => void;
  onSubmit: (payload: {
    symbol: PairSymbol;
    condition: 'PRICE_ABOVE' | 'PRICE_BELOW';
    target_value: number;
    message: string;
  }) => Promise<void>;
}

export function AlertModal({ symbol, currentPrice, digits, onClose, onSubmit }: AlertModalProps) {
  const [condition, setCondition] = useState<'PRICE_ABOVE' | 'PRICE_BELOW'>('PRICE_ABOVE');
  const step = symbol === 'XAUUSD' ? 2.5 : 0.0015;
  const [target, setTarget] = useState((currentPrice + step).toFixed(digits));
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(target);
    if (!Number.isFinite(val) || val <= 0) {
      setError('Enter a valid positive target price.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSubmit({ symbol, condition, target_value: val, message });
      onClose();
    } catch (err) {
      setError((err as Error).message || 'Could not save alert.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      title={`Price alert · ${symbol}`}
      subtitle={`Reference price ${fmtPrice(currentPrice, digits)}`}
      onClose={onClose}
    >
      <form onSubmit={handleSave} className="space-y-4">
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
          {(['PRICE_ABOVE', 'PRICE_BELOW'] as const).map((c) => (
            <button
              type="button"
              key={c}
              aria-pressed={condition === c}
              onClick={() => {
                setCondition(c);
                setTarget((currentPrice + (c === 'PRICE_ABOVE' ? step : -step)).toFixed(digits));
              }}
              className={`min-h-[36px] rounded-[4px] text-xs font-medium transition cursor-pointer ${
                condition === c
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-strong)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-transparent'
              }`}
            >
              {c === 'PRICE_ABOVE' ? 'Crosses above ≥' : 'Crosses below ≤'}
            </button>
          ))}
        </div>

        <div>
          <label htmlFor="alert-target" className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
            Target price
          </label>
          <input
            id="alert-target"
            type="number"
            step="any"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="field-input font-mono-num min-h-[40px]"
            required
          />
        </div>

        <div>
          <label htmlFor="alert-note" className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
            Note (optional)
          </label>
          <input
            id="alert-note"
            type="text"
            placeholder="e.g. H4 resistance"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="field-input min-h-[40px]"
          />
        </div>

        {error && (
          <p role="alert" className="text-[11px] text-[var(--bear)]">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="btn-secondary min-h-[38px]">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn-primary min-h-[38px]">
            {busy ? 'Saving…' : 'Create alert'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
