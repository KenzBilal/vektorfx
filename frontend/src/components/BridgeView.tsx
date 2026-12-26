import { useState } from 'react';
import { Bell, Cable, Check, Copy, Download, Link2, Radio, Send, Trash2 } from 'lucide-react';
import type { AlertRecord, AppSettings, DataMode, MT5Status } from '../types';
import { api, hasLiveBackend, fmtPrice, getAdminToken, getBackendUrl, getBridgeDownloadUrl, getReadToken, setAdminToken, setBackendUrl, setReadToken } from '../api';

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
  const [webhookUrl, setWebhookUrl] = useState(settings?.webhook_url ?? '');
  const [readTokInput, setReadTokInput] = useState(getReadToken());
  const [adminTokInput, setAdminTokInput] = useState(getAdminToken());
  const [apiBaseInput, setApiBaseInput] = useState(getBackendUrl());
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [testingHook, setTestingHook] = useState(false);

  const backendTarget = apiBaseInput.trim().replace(/\/$/, '') || (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8000');
  const pyCmd = `python mt5_windows_connector.py --url ${backendTarget}`;

  const handleSaveBackendUrl = () => {
    try {
      setBackendUrl(apiBaseInput);
    } catch {
      onNotify('Use an HTTPS backend or a loopback URL without credentials, query or fragment.');
      return;
    }
    setReadToken(readTokInput);
    setAdminToken(adminTokInput);
    onNotify(apiBaseInput.trim() ? 'Backend URL & session tokens saved — reloading…' : 'Switched to standalone browser mode — reloading…');
    setTimeout(() => window.location.reload(), 650);
  };

  const copyText = (txt: string, key: string) => {
    navigator.clipboard.writeText(txt).catch(() => {});
    setCopiedCmd(key);
    onNotify('Copied to clipboard');
    setTimeout(() => setCopiedCmd(null), 1600);
  };

  const handleMode = async (mode: DataMode) => {
    if (mode !== 'DEMO' && !(await hasLiveBackend())) {
      onNotify('Connect a backend or open the Arch reader first.');
      return;
    }
    await onUpdateSettings({ data_mode: mode });
    onRefreshStatus();
    onNotify(`Switched data mode to ${mode}`);
  };

  const handleSaveWebhook = async () => {
    await onUpdateSettings({
      webhook_url: webhookUrl,
      webhook_enabled: Boolean(webhookUrl.trim()),
    });
    onNotify('Webhook settings saved');
  };

  const handleTestHook = async () => {
    setTestingHook(true);
    try {
      await onUpdateSettings({ webhook_url: webhookUrl, webhook_enabled: true });
      await api.testWebhook();
      onNotify('Webhook test delivered!');
    } catch (e) {
      onNotify(`Webhook failed: ${(e as Error).message}`);
    } finally {
      setTestingHook(false);
    }
  };

  return (
    <div className="space-y-4 animate-fade-up">
      <a href="#mt5" className="block glass-panel rounded-2xl p-5 text-sm text-[var(--ai-cyan)]">
        Open Arch MT5 reader · quotes and closed candles only →
      </a>
      {/* Live FastAPI Backend Connector (for connecting Vercel UI to your live MT5 server) */}
      <div className="glass-panel rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2">
            <Link2 className="w-4 h-4 text-[var(--ai-cyan)]" />
            <h2 className="text-sm font-semibold">Live MT5 Backend URL (Optional)</h2>
          </div>
          <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/25">
            {getBackendUrl() ? 'Custom Backend Active' : 'Standalone Cloud Mode'}
          </span>
        </div>
        <p className="text-[11px] text-[var(--text-muted)] mb-3">
          When hosted on Vercel without a backend URL, VektorFX runs live in standalone browser mode (synthetic demo stream + CSV backtesting + local journal). Paste your authenticated HTTPS FastAPI server URL below (never expose an unauthenticated tunnel) to connect your live MetaTrader 5 terminal & scikit-learn engine.
        </p>
        <div className="space-y-2.5">
          <div className="flex flex-wrap gap-2">
            <input
              type="url"
              aria-label="Backend API URL"
              value={apiBaseInput}
              onChange={(e) => {
                setApiBaseInput(e.target.value);
                setReadTokInput('');
                setAdminTokInput('');
              }}
              placeholder="https://your-authenticated-backend.example.com"
              className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono-num text-xs focus:outline-none focus:border-indigo-500/40"
            />
            <button
              onClick={handleSaveBackendUrl}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
            >
              Connect & Reload
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              type="password"
              aria-label="Read-only bearer token"
              value={readTokInput}
              onChange={(e) => setReadTokInput(e.target.value)}
              placeholder="Read token for market stream"
              className="w-full min-w-0 px-3 py-1.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono-num text-[11px] focus:outline-none focus:border-indigo-500/40"
            />
            <input
              type="password"
              aria-label="Admin bearer token"
              value={adminTokInput}
              onChange={(e) => setAdminTokInput(e.target.value)}
              placeholder="Admin token (for signals/alerts/settings)"
              className="w-full min-w-0 px-3 py-1.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono-num text-[11px] focus:outline-none focus:border-indigo-500/40"
            />
          </div>
        </div>
      </div>

      {/* Data Source Mode Selector */}
      <div className="glass-panel rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-[var(--ai-cyan)]" />
            <h2 className="text-sm font-semibold">Live Data Source</h2>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border ${
              status?.connected
                ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                : 'bg-slate-500/10 text-[var(--text-secondary)] border-[var(--border-subtle)]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${status?.connected ? 'bg-emerald-400 animate-pulse-dot' : 'bg-slate-500'}`}
            />
            {status?.connected
              ? 'MT5 connected'
              : 'Waiting for MT5 Bridge'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {(
            [
              {
                mode: 'DEMO' as DataMode,
                title: 'High-Fidelity Demo Stream',
                desc: 'Coherent live tick simulation for all 5 pairs — ideal for UI exploration & instant testing.',
              },
              {
                mode: 'MARKET' as DataMode,
                title: 'Public Market Feed',
                desc: 'Fetches recent FX & Gold futures candles via Yahoo Finance (requires FastAPI backend).',
              },
              {
                mode: 'MT5' as DataMode,
                title: 'Live MetaTrader 5 Bridge',
                desc: 'Zero-execution read-only feed streamed straight from your MT5 terminal (EA or Python).',
              },
            ] as const
          ).map((item) => {
            const active = settings?.data_mode === item.mode;
            return (
              <button
                key={item.mode}
                onClick={() => handleMode(item.mode)}
                className={`text-left p-4 rounded-xl border transition cursor-pointer ${
                  active
                    ? 'bg-[var(--ai-soft)] border-indigo-500/50'
                    : 'elevated-card hover:bg-[var(--bg-hover)]'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold">{item.title}</span>
                  {active && <span className="w-2 h-2 rounded-full bg-indigo-400" />}
                </div>
                <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">{item.desc}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Two-Option MT5 Setup Guide */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Option A: MQL5 Expert Advisor */}
        <div className="glass-panel rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <Cable className="w-4 h-4 text-[var(--bull)]" />
                <h3 className="text-sm font-semibold">Option A · MQL5 Expert Advisor</h3>
              </div>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400">
                Recommended
              </span>
            </div>
            <p className="text-xs text-[var(--text-muted)] mb-4">
              Read-only EA that runs inside MetaTrader 5 and pushes live quotes & bars for AUDUSD, EURUSD, GBPUSD, NZDUSD & XAUUSD.
            </p>
            <ol className="text-[11px] text-[var(--text-secondary)] space-y-2 list-decimal list-inside mb-4">
              <li>Download <code>VektorFX_Bridge.mq5</code> into <code>MQL5/Experts/</code> and compile in MetaEditor.</li>
              <li>In MT5: <strong>Tools → Options → Expert Advisors</strong> → enable <em>Allow WebRequest</em>.</li>
              <li>Whitelist URL: <code className="text-[var(--ai-cyan)]">{backendTarget}</code></li>
              <li>Attach the EA to any single chart — it syncs all 5 pairs automatically.</li>
            </ol>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href={getBridgeDownloadUrl('VektorFX_Bridge.mq5')}
              download="VektorFX_Bridge.mq5"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition"
            >
              <Download className="w-3.5 h-3.5" />
              Download VektorFX_Bridge.mq5
            </a>
            <button
              onClick={() => copyText(`${backendTarget}/api/mt5/ingest`, 'ingest')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs elevated-card hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              {copiedCmd === 'ingest' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              Copy Ingest URL
            </button>
          </div>
        </div>

        {/* Option B: Windows Python Connector */}
        <div className="glass-panel rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold">Option B · Windows Python Connector</h3>
              <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-500/15 text-[var(--text-secondary)]">
                MetaTrader5 SDK
              </span>
            </div>
            <p className="text-xs text-[var(--text-muted)] mb-4">
              Uses the official Windows-native <code>MetaTrader5</code> Python package to push live ticks and history without touching MQL5 WebRequest settings.
            </p>
            <div className="space-y-2 mb-4 min-w-0">
              <div className="p-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono-num text-[11px] flex items-center justify-between gap-2 min-w-0">
                <code className="truncate min-w-0">pip install MetaTrader5 httpx</code>
                <button onClick={() => copyText('pip install MetaTrader5 httpx', 'pip')} className="shrink-0 text-[var(--text-muted)] hover:text-white cursor-pointer">
                  {copiedCmd === 'pip' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
              <div className="p-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-mono-num text-[11px] flex items-center justify-between gap-2 min-w-0">
                <code className="truncate min-w-0">{pyCmd}</code>
                <button onClick={() => copyText(pyCmd, 'py')} className="shrink-0 text-[var(--text-muted)] hover:text-white cursor-pointer">
                  {copiedCmd === 'py' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
              <p className="text-[10px] text-[var(--text-muted)]">
                Set <code>VEKTORFX_BRIDGE_KEY</code> in the environment before running against a remote backend (required for non-loopback URLs).
              </p>
            </div>
          </div>
          <a
            href={getBridgeDownloadUrl('mt5_windows_connector.py')}
            download="mt5_windows_connector.py"
            className="inline-flex w-fit items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition"
          >
            <Download className="w-3.5 h-3.5" />
            Download mt5_windows_connector.py
          </a>
        </div>
      </div>

      {/* Live Pair Telemetry + Webhook Settings */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-4">
        <div className="glass-panel rounded-2xl p-5 overflow-x-auto">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold">MT5 Bridge Telemetry</h3>
            <span className="text-[11px] font-mono-num text-[var(--text-muted)]">
              Ticks: {status?.ticks_received ?? 0} · Bars: {status?.bars_received ?? 0}
            </span>
          </div>
          <table className="w-full text-[11px] font-mono-num">
            <thead>
              <tr className="text-left text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                <th className="py-2 pr-3 font-medium">Pair</th>
                <th className="py-2 pr-3 font-medium">Bid</th>
                <th className="py-2 pr-3 font-medium">Ask</th>
                <th className="py-2 pr-3 font-medium">Spread</th>
                <th className="py-2 font-medium">Synced TFs</th>
              </tr>
            </thead>
            <tbody>
              {status &&
                Object.entries(status.pairs).map(([sym, info]) => {
                  const d = sym === 'XAUUSD' ? 2 : 5;
                  return (
                    <tr key={sym} className="border-b border-[var(--border-subtle)]/50">
                      <td className="py-2 pr-3 font-semibold">{sym} · {info.broker_symbol ?? '—'} {info.is_stale ? 'STALE' : ''}</td>
                      <td className="py-2 pr-3">{fmtPrice(info.last_bid, d)}</td>
                      <td className="py-2 pr-3">{fmtPrice(info.last_ask, d)}</td>
                      <td className="py-2 pr-3">{info.spread_pips !== null ? `${info.spread_pips}p` : '—'}</td>
                      <td className="py-2 text-[var(--text-secondary)]">
                        {info.timeframes.length ? info.timeframes.join(', ') : 'None yet'}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>

        {/* Security & Alert Webhook */}
        <div className="glass-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-[var(--ai-cyan)]" />
            <h3 className="text-sm font-semibold">Alerts & Bridge Security</h3>
          </div>
          <div className="text-[11px] text-[var(--text-muted)] p-2.5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
            Bridge key status:{' '}
            <strong className="text-[var(--text-primary)]">
              {settings?.bridge_key_configured ? 'Configured via VEKTORFX_BRIDGE_KEY env' : 'Not set (loopback dev only)'}
            </strong>
            . Secrets are never returned to the browser.
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-[var(--text-muted)] mb-1">
              Allowlisted HTTPS Webhook URL (Discord / Telegram)
            </label>
            <input
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder={settings?.webhook_url_configured ? 'Configured (enter new URL to replace)' : 'https://discord.com/api/webhooks/...'}
              className="w-full px-3 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs focus:outline-none focus:border-indigo-500/40"
            />
          </div>
          <div className="flex gap-2">
            <button
              onClick={handleSaveWebhook}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition cursor-pointer"
            >
              Save Settings
            </button>
            <button
              onClick={handleTestHook}
              disabled={testingHook || !webhookUrl}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs elevated-card hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-45"
            >
              <Send className="w-3.5 h-3.5" />
              Test
            </button>
          </div>

          {alerts.length > 0 && (
            <div className="pt-3 border-t border-[var(--border-subtle)] space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">Active Alerts ({alerts.length})</div>
              {alerts.slice(0, 5).map((a) => (
                <div key={a.id} className="flex items-center justify-between text-[11px] font-mono-num py-1">
                  <span>
                    <strong>{a.symbol}</strong> {a.condition === 'PRICE_ABOVE' ? '≥' : '≤'}{' '}
                    {fmtPrice(a.target_value, a.symbol === 'XAUUSD' ? 2 : 5)}{' '}
                    {a.triggered ? <span className="text-emerald-400">(Hit)</span> : null}
                  </span>
                  <button onClick={() => onDeleteAlert(a.id)} className="text-[var(--text-muted)] hover:text-rose-400 cursor-pointer">
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
