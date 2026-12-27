import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AnalyzeView } from '../components/AnalyzeView';
import { DecisionView } from '../components/DecisionView';
import { OverviewView } from '../components/OverviewView';
import { MarketView } from '../components/MarketView';
import { PairSelector, Timeframes } from '../components/Selectors';
import { LOCAL_PAIRS, LOCAL_TFS, localEngine } from '../localEngine';
import type { Snapshot } from '../market';
import { deriveMarketStatus } from '../plainLanguage';

const props = {
  symbol: 'XAUUSD', timeframe: 'H1', theme: 'dark', signals: [], analysisError: null,
  analysis: null, loading: false, balance: 10000, riskPct: 1, mtf: null,
  onChangeRisk: vi.fn(), onSelectTimeframe: vi.fn(), onRefresh: vi.fn(),
  onOpenConnections: vi.fn(), onOpenCharts: vi.fn(), onNotify: vi.fn(),
} satisfies React.ComponentProps<typeof AnalyzeView> & { onOpenCharts: () => void };

describe('decision workspace', () => {
  it('shows all markets before prices arrive and marks one selection per group', () => {
    const html = renderToStaticMarkup(<>
      <PairSelector symbol="XAUUSD" select={vi.fn()} quote={() => ({ price: '—' })} />
      <Timeframes value="H1" select={vi.fn()} />
    </>);
    for (const label of [...LOCAL_PAIRS, ...LOCAL_TFS]) expect(html).toContain(`>${label}<`);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(html).toContain('title="1 hour" aria-pressed="true"');
  });

  it('does not announce a disconnected verdict while waiting for the first response', () => {
    const html = renderToStaticMarkup(
      <DecisionView {...props} loading status={deriveMarketStatus({ source: 'UNAVAILABLE' })} />
    ).split('<dialog')[0];
    expect(html).toContain('Checking feed');
    expect(html).toContain('Loading XAUUSD');
    expect(html).not.toMatch(/NO TRADE|Disconnected|No chart data/);
  });

  it.each(['stale', 'closed', 'offline'])('withdraws setup actions on %s data', state => {
    const analysis = localEngine.analyze('XAUUSD', 'H1');
    const status = deriveMarketStatus({
      source: 'MT5', isStale: state === 'stale', marketClosed: state === 'closed', hasError: state === 'offline',
    });
    const html = renderToStaticMarkup(
      <DecisionView {...props} analysis={analysis} status={status} onSaveSignal={vi.fn()} />
    );
    expect(html).toContain(status.label);
    expect(html).toContain('NO TRADE');
    expect(html).not.toMatch(/Copy setup levels|Save setup"|<dt>Entry/);
  });

  it('distinguishes market bias from a usable setup and counts only available layers', () => {
    const analysis = localEngine.analyze('XAUUSD', 'H1');
    analysis.trade_plan = null;
    analysis.prediction.bias = 'BUY';
    const html = renderToStaticMarkup(<AnalyzeView {...props} analysis={analysis} />);
    expect(html).toContain('NO TRADE');
    expect(html).toContain('Indicator bias at last bar · BUY');
    expect(html).toContain('Layers (3)');
    expect(html).toContain('title="No current setup" aria-pressed="false"');
    expect(html.match(/role="tab"[^>]*tabindex="0"/gi)).toHaveLength(1);
  });

  it('retains timeframe controls on loading and failure', () => {
    for (const analysisError of [null, 'No candles available']) {
      const html = renderToStaticMarkup(<AnalyzeView {...props} analysisError={analysisError} />);
      expect(html).toContain('aria-label="Chart timeframe"');
      expect(html).toContain(analysisError ?? 'Loading XAUUSD');
    }
  });

  it('does not present unavailable quotes as price, change or spread', () => {
    const overview = localEngine.getOverview('H1');
    const card = overview.cards[0];
    overview.cards = [{ ...card, unavailable: true,
      quote: { ...card.quote, mid: 99999, change_pct: 1234, spread_pips: 7777 } }];
    const html = renderToStaticMarkup(<OverviewView overview={overview} liveQuotes={{}} timeframe="H1"
      loading={false} onRefresh={vi.fn()} onSelectTimeframe={vi.fn()} onSelectSymbol={vi.fn()} />);
    expect(html).toContain('Unavailable');
    expect(html).not.toMatch(/99999\.|1234\.00%|7777\.0p/);
  });

  it('marks closed reader quotes as closed even when the snapshot is recent', () => {
    const data: Snapshot = {
      source: 'MT5', transport: 'FILE_COMMON', state: 'connected', symbol: 'XAUUSD', timeframe: 'H1',
      as_of: 1800000000, history: { state: 'available', bars: [] },
      quotes: { XAUUSD: { alias: 'GOLD', state: 'fresh', session: 'closed', digits: 3,
        bid: 2500.123, ask: 2500.456, age_seconds: 1, utc_ms: 1800000000000 } },
    };
    const html = renderToStaticMarkup(<MarketView data={data} symbol="XAUUSD" timeframe="H1"
      theme="light" overview onFrame={vi.fn()} onPair={vi.fn()} />);
    expect(html).toContain('Closed');
    expect(html).toContain('2500.123');
    expect(html).not.toContain('>fresh<');
  });
});
