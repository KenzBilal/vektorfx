import { useState } from 'react';
import { ArrowRight, Check, ChevronDown, Copy, Download, Send, Trash2 } from 'lucide-react';
import type { AlertRecord, AppSettings, DataMode, MT5Status } from '../types';
import {
  api,
  fmtPrice,
  getAdminToken,
  getBackendUrl,
  getBridgeDownloadUrl,
  getReadToken,
  hasLiveBackend,
  isStandaloneMode,
  savedDigits,
  setAdminToken,
  setBackendUrl,
  setReadToken,
} from '../api';
import { StatusBadge } from './StatusBadge';

interface BridgeViewProps {
  status: MT5Status | null;
  settings: AppSettings | null;
  alerts: AlertRecord[];
  onRefreshStatus: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onDeleteAlert: (id: number) => Promise<void>;
  onNotify: (msg: string) => void;
}

export function BridgeView({
  status,
  settings,
  alerts,
  onRefreshStatus,
  onUpdateSettings,
  onDeleteAlert,
  onNotify,
}: BridgeViewProps) {
  const [webhookUrl, setWebhookUrl] = useState('');
  const [readTokInput, setReadTokInput] = useState(getReadToken());
  const [adminTokInput, setAdminTokInput] = useState(getAdminToken());
  const [apiBaseInput, setApiBaseInput] = useState(getBackendUrl());
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [testingHook, setTestingHook] = useState(false);

  const backendTarget =
    apiBaseInput.trim().replace(/\/$/, '') ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8000');
  const pyCmd = `python mt5_windows_connector.py --url ${backendTarget}`;

  const handleSaveBackendUrl = () => {
    if (readTokInput.trim() && readTokInput.trim() === adminTokInput.trim()) {
      onNotify('Use distinct read and admin tokens.');
      return;
    }
    try {
      setBackendUrl(apiBaseInput);
    } catch {
      onNotify('Use an HTTPS backend or a loopback URL without credentials, query or fragment.');
      return;
    }
    setReadToken(readTokInput);
    setAdminToken(adminTokInput);
    onNotify(
      apiBaseInput.trim()
        ? 'Backend URL and session tokens saved — reloading…'
        : 'Cleared backend URL — reloading…'
    );
    setTimeout(() => window.location.reload(), 650);
  };

  const copyText = async (txt: string, key: string) => {
    try {
      await navigator.clipboard.writeText(txt);
    } catch {
      onNotify('Clipboard unavailable. Select and copy the text manually.');
      return;
    }
    setCopiedCmd(key);
    onNotify('Copied to clipboard.');
    setTimeout(() => setCopiedCmd(null), 1600);
  };

  const handleMode = async (mode: DataMode) => {
    if (mode !== 'DEMO' && !(await hasLiveBackend())) {
      onNotify('Connect a backend or open the Arch MT5 reader first.');
      return;
    }
    try {
      await onUpdateSettings({ data_mode: mode });
      onRefreshStatus();
      onNotify(`Data mode switched to ${mode}.`);
    } catch {
      onNotify('Could not switch data mode. Check admin access and provider availability.');
    }
  };

  const handleSaveWebhook = async () => {
    if (!webhookUrl.trim()) return;
    try {
      if (!(await hasLiveBackend())) throw new Error('Connect an authenticated backend first.');
      await onUpdateSettings({ webhook_url: webhookUrl.trim(), webhook_enabled: true });
      setWebhookUrl('');
      onNotify('Webhook settings saved.');
    } catch {
      onNotify('Could not save webhook. Check your connection and URL.');
    }
  };

  const handleTestHook = async () => {
    setTestingHook(true);
    try {
      if (!webhookUrl.trim() || !(await hasLiveBackend())) throw new Error('Connect a backend and enter a URL.');
      await onUpdateSettings({ webhook_url: webhookUrl.trim(), webhook_enabled: true });
      setWebhookUrl('');
      await api.testWebhook();
      onNotify('Webhook test delivered.');
    } catch (e) {
      onNotify(`Webhook failed: ${(e as Error).message}`);
    } finally {
      setTestingHook(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">Connections</h1>
          <p className="text-[12px] text-[var(--text-muted)]">
            {status?.connected
              ? 'Your MetaTrader 5 bridge is connected in read-only mode.'
              : !isStandaloneMode()
              ? 'Waiting for fresh MT5 quotes.'
              : 'Currently showing demo data. Connect MT5 below for live prices.'}
          </p>
        </div>
        <StatusBadge
          label={status?.connected ? 'MT5 connected' : 'Bridge waiting'}
          tone={status?.connected ? 'bull' : 'neutral'}
          dot
        />
      </div>

      {/* Arch Linux MT5 read-only reader entry */}
      <a
        href="#mt5"
        className="panel p-4 flex items-center justify-between gap-3 hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] transition"
      >
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-[var(--text-primary)]">Arch Linux MT5 reader</div>
          <p className="text-[11.5px] text-[var(--text-muted)] mt-0.5">
            Direct read-only view for quotes and closed bars via <code className="font-mono-num">VektorFX_Spool.mq5</code> (FILE_COMMON).
          </p>
        </div>
        <ArrowRight className="w-4 h-4 text-[var(--text-secondary)] shrink-0" aria-hidden="true" />
      </a>

      {/* FastAPI backend connection + data mode */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.25fr_1fr] gap-3">
        <section className="panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Backend API</h2>
            <StatusBadge
              label={isStandaloneMode() ? 'Standalone demo' : getBackendUrl() ? 'Custom backend' : 'Backend API'}
              tone={isStandaloneMode() ? 'warn' : 'neutral'}
            />
          </div>
          <p className="text-[11.5px] text-[var(--text-muted)] leading-relaxed">
            Provide an authenticated HTTPS origin (or loopback URL for local dev). Tokens live in <code className="font-mono-num">sessionStorage</code> only. Never expose an unauthenticated tunnel.
          </p>
          <div className="space-y-2">
            <div>
              <label htmlFor="api-base" className="block text-[10.5px] text-[var(--text-muted)] mb-1">
                Backend origin URL
              </label>
              <input
                id="api-base"
                type="url"
                value={apiBaseInput}
                onChange={(e) => {
                  setApiBaseInput(e.target.value);
                  setReadTokInput('');
                  setAdminTokInput('');
                }}
                placeholder="https://api.example"
                className="field-input font-mono-num"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label htmlFor="read-tok" className="block text-[10.5px] text-[var(--text-muted)] mb-1">
                  Read token
                </label>
                <input
                  id="read-tok"
                  type="password"
                  autoComplete="off"
                  value={readTokInput}
                  onChange={(e) => setReadTokInput(e.target.value)}
                  placeholder="Market stream"
                  className="field-input font-mono-num"
                />
              </div>
              <div>
                <label htmlFor="admin-tok" className="block text-[10.5px] text-[var(--text-muted)] mb-1">
                  Admin token · Signals, alerts, CSV and settings
                </label>
                <input
                  id="admin-tok"
                  type="password"
                  autoComplete="off"
                  value={adminTokInput}
                  onChange={(e) => setAdminTokInput(e.target.value)}
                  placeholder="Admin access"
                  className="field-input font-mono-num"
                />
              </div>
            </div>
            <div className="pt-1">
              <button type="button" onClick={handleSaveBackendUrl} className="btn-primary min-h-[36px]">
                Save & reload
              </button>
            </div>
          </div>
        </section>

        <section className="panel p-4 space-y-2.5">
          <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Data mode</h2>
          <div className="space-y-2">
            {(
              [
                {
                  mode: 'DEMO' as DataMode,
                  title: 'Synthetic demo',
                  desc: 'Generated quotes for UI exploration. Not real-market data.',
                },
                {
                  mode: 'MARKET' as DataMode,
                  title: 'Delayed public feed',
                  desc: 'Yahoo Finance proxy (requires backend). XAUUSD uses GC=F futures.',
                },
                {
                  mode: 'MT5' as DataMode,
                  title: 'Live MT5 bridge',
                  desc: 'Read-only quotes and closed bars from MetaTrader 5.',
                },
              ] as const
            ).map((item) => {
              const active = settings?.data_mode === item.mode;
              return (
                <button
                  key={item.mode}
                  type="button"
                  onClick={() => handleMode(item.mode)}
                  aria-pressed={active}
                  className={`w-full text-left p-3 rounded-md border transition cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-elevated)] border-[var(--border-strong)]'
                      : 'bg-[var(--bg-canvas)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-medium text-[var(--text-primary)]">{item.title}</span>
                    {active && <StatusBadge label="Active" tone="neutral" />}
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] mt-0.5 leading-snug">{item.desc}</p>
                </button>
              );
            })}
          </div>
        </section>
      </div>

      {/* Collapsible setup guides */}
      <section className="panel divide-y divide-[var(--border-subtle)]">
        <details className="group">
          <summary className="flex items-center justify-between gap-2 p-4 cursor-pointer list-none text-[13px] font-semibold text-[var(--text-primary)]">
            <span>Setup · Option A: MQL5 Expert Advisor</span>
            <ChevronDown className="w-4 h-4 text-[var(--text-muted)] transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="px-4 pb-4 space-y-3 text-[12px] text-[var(--text-secondary)]">
            <ol className="list-decimal list-inside space-y-1.5 leading-relaxed">
              <li>Place <code className="font-mono-num">VektorFX_Bridge.mq5</code> in <code className="font-mono-num">MQL5/Experts/</code> and compile in MetaEditor.</li>
              <li>Enable <em>Allow WebRequest</em> in MT5 Options → Expert Advisors.</li>
              <li>Allow URL <code className="font-mono-num text-[var(--text-primary)]">{backendTarget}</code> and attach to any chart.</li>
            </ol>
            <div className="flex flex-wrap gap-2">
              <a
                href={getBridgeDownloadUrl('VektorFX_Bridge.mq5')}
                download="VektorFX_Bridge.mq5"
                className="btn-primary min-h-[36px]"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Download EA
              </a>
              <button
                type="button"
                onClick={() => copyText(`${backendTarget}/api/mt5/ingest`, 'ingest')}
                className="btn-secondary min-h-[36px]"
              >
                {copiedCmd === 'ingest' ? <Check className="w-3.5 h-3.5 text-[var(--bull)]" /> : <Copy className="w-3.5 h-3.5" />}
                Copy ingest URL
              </button>
            </div>
          </div>
        </details>

        <details className="group">
          <summary className="flex items-center justify-between gap-2 p-4 cursor-pointer list-none text-[13px] font-semibold text-[var(--text-primary)]">
            <span>Setup · Option B: Windows Python connector</span>
            <ChevronDown className="w-4 h-4 text-[var(--text-muted)] transition-transform group-open:rotate-180" aria-hidden="true" />
          </summary>
          <div className="px-4 pb-4 space-y-2.5 text-[12px] text-[var(--text-secondary)]">
            <div className="flex items-center justify-between gap-2 p-2.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono-num text-[11px] min-w-0">
              <code className="break-all min-w-0">pip install MetaTrader5 httpx</code>
              <button
                type="button"
                aria-label="Copy pip install command"
                onClick={() => copyText('pip install MetaTrader5 httpx', 'pip')}
                className="btn-ghost w-7 h-7 p-0 shrink-0"
              >
                {copiedCmd === 'pip' ? <Check className="w-3.5 h-3.5 text-[var(--bull)]" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 p-2.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono-num text-[11px] min-w-0">
              <code className="break-all min-w-0">{pyCmd}</code>
              <button
                type="button"
                aria-label="Copy connector command"
                onClick={() => copyText(pyCmd, 'py')}
                className="btn-ghost w-7 h-7 p-0 shrink-0"
              >
                {copiedCmd === 'py' ? <Check className="w-3.5 h-3.5 text-[var(--bull)]" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              Set <code className="font-mono-num">VEKTORFX_BRIDGE_KEY</code> in the environment before running against a remote backend.
            </p>
            <a
              href={getBridgeDownloadUrl('mt5_windows_connector.py')}
              download="mt5_windows_connector.py"
              className="btn-secondary min-h-[36px] w-fit"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Download Python connector
            </a>
          </div>
        </details>
      </section>

      {/* Telemetry + Alerts / Webhook */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-3">
        <section className="panel p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Bridge telemetry</h2>
            <span className="text-[11px] font-mono-num text-[var(--text-muted)]">
              Ticks {status?.ticks_received ?? 0} · Bars {status?.bars_received ?? 0}
            </span>
          </div>

          {status?.pairs && Object.keys(status.pairs).length > 0 ? (
            <>
              {/* Mobile cards */}
              <div className="sm:hidden space-y-2">
                {Object.entries(status.pairs).map(([sym, info]) => {
                  const d = info.digits ?? (sym === 'XAUUSD' ? 2 : 5);
                  return (
                    <div key={sym} className="p-3 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-1 text-[11px] font-mono-num">
                      <div className="flex items-center justify-between font-sans">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {sym} · {info.broker_symbol ?? '—'}
                        </span>
                        {info.market_closed ? <StatusBadge label="Closed" /> : info.is_stale ? <StatusBadge label="Stale" tone="bear" /> : null}
                      </div>
                      <div className="flex justify-between text-[var(--text-secondary)]">
                        <span>Bid {fmtPrice(info.last_bid, d)}</span>
                        <span>Ask {fmtPrice(info.last_ask, d)}</span>
                        <span>{info.spread_pips !== null ? `${info.spread_pips}p` : '—'}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop table */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-[11.5px] font-mono-num">
                  <thead>
                    <tr className="text-left text-[var(--text-muted)] border-b border-[var(--border-subtle)] font-sans">
                      <th className="py-2 pr-3 font-medium">Pair / Alias</th>
                      <th className="py-2 pr-3 font-medium">Bid</th>
                      <th className="py-2 pr-3 font-medium">Ask</th>
                      <th className="py-2 pr-3 font-medium">Spread</th>
                      <th className="py-2 font-medium">Timeframes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(status.pairs).map(([sym, info]) => {
                      const d = info.digits ?? (sym === 'XAUUSD' ? 2 : 5);
                      return (
                        <tr key={sym} className="border-b border-[var(--border-subtle)] last:border-0">
                          <td className="py-2 pr-3 font-sans font-medium">
                            {sym} <span className="text-[var(--text-muted)]">· {info.broker_symbol ?? '—'}</span>{' '}
                            {info.market_closed ? <StatusBadge label="Closed" /> : info.is_stale ? <StatusBadge label="Stale" tone="bear" className="ml-1" /> : null}
                          </td>
                          <td className="py-2 pr-3">{fmtPrice(info.last_bid, d)}</td>
                          <td className="py-2 pr-3">{fmtPrice(info.last_ask, d)}</td>
                          <td className="py-2 pr-3">{info.spread_pips !== null ? `${info.spread_pips}p` : '—'}</td>
                          <td className="py-2 font-sans text-[var(--text-secondary)]">
                            {info.timeframes.length ? info.timeframes.join(', ') : 'None'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <p className="text-[12px] text-[var(--text-muted)]">{status ? 'Waiting for the first bridge quotes.' : 'No bridge status loaded.'}</p>
          )}
        </section>

        <section className="panel p-4 space-y-3">
          <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">Alerts & webhook</h2>
          <div className="flex items-center justify-between text-[11.5px] p-2.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
            <span className="text-[var(--text-muted)]">Bridge key</span>
            <span className="text-[var(--text-primary)] font-medium">
              {!settings ? 'Unknown' : settings.bridge_key_configured ? 'Configured (env)' : 'Not set'}
            </span>
          </div>
          <div>
            <label htmlFor="webhook-url" className="block text-[10.5px] text-[var(--text-muted)] mb-1">
              HTTPS webhook URL (Discord / Telegram)
            </label>
            <input
              id="webhook-url"
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder={settings?.webhook_url_configured ? 'Set · Enter new URL' : 'https://…'}
              className="field-input"
            />
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={testingHook || !webhookUrl.trim()} onClick={handleSaveWebhook} className="btn-primary min-h-[36px]">
              Save
            </button>
            <button
              type="button"
              onClick={handleTestHook}
              disabled={testingHook || !webhookUrl.trim()}
              className="btn-secondary min-h-[36px]"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              Test
            </button>
          </div>

          {alerts.length > 0 && (
            <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1">
              <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                Price alerts ({alerts.length})
              </div>
              {alerts.map((a) => (
                <div key={a.id} className="flex items-center justify-between text-[11.5px] font-mono-num py-1">
                  <span>
                    <strong className="font-sans">{a.symbol}</strong> {a.condition === 'PRICE_ABOVE' ? '≥' : '≤'}{' '}
                    {fmtPrice(a.target_value, savedDigits(a.symbol, a.target_value))}{' '}
                    {a.triggered ? <span className="text-[var(--bull)] font-sans">(Hit)</span> : null}
                  </span>
                  <button
                    type="button"
                    aria-label={`Delete alert for ${a.symbol}`}
                    onClick={() => onDeleteAlert(a.id)}
                    className="btn-ghost w-7 h-7 p-0 hover:text-[var(--bear)]"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
