import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, getWsUrl, setBackendUrl } from '../api';
import { connection, LOCAL_ORIGIN, LOCAL_READER, readMarket } from '../market';

const token = 'x'.repeat(43);
const origin = 'https://reader.invalid';
const page = 'https://fixture.vercel.app';
const session = connection(origin, token, page);
const payload = {
  source: 'MT5', transport: 'FILE_COMMON', symbol: 'AUDUSD', timeframe: 'M5',
  as_of: Math.floor(Date.now() / 1000), state: 'waiting', quotes: {}, history: { state: 'waiting', bars: [] },
};

afterEach(() => vi.unstubAllGlobals());

describe('MT5 read-only reader', () => {
  it('accepts only the local reader or a trusted HTTPS origin and an explicit session', () => {
    expect(LOCAL_READER).toBe('http://127.0.0.1:8767');
    expect(connection(LOCAL_READER, token, LOCAL_ORIGIN)).toEqual({ origin: LOCAL_READER, token });
    for (const url of [LOCAL_READER, 'http://reader.invalid', origin + '/path', origin + '?token=x',
      'https://name@reader.invalid', origin + '#x']) {
      expect(() => connection(url, token, page)).toThrow();
    }
    expect(() => connection(origin, '', page)).toThrow();
  });

  it('only sends a bearer header on the approved GET path', async () => {
    const fetchMock = vi.fn(async () => Response.json(payload));
    vi.stubGlobal('fetch', fetchMock);
    expect(await readMarket(session, 'AUDUSD', 'M5')).toEqual(payload);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(origin + '/v1/market/AUDUSD/M5', expect.objectContaining({
      headers: { Authorization: 'Bearer ' + token }, credentials: 'omit', redirect: 'error', cache: 'no-store',
    }));
  });

  it('adds the browser warning header only for a single free ngrok HTTPS label', async () => {
    const fetch = vi.fn(async () => Response.json(payload));
    vi.stubGlobal('fetch', fetch);
    for (const suffix of ['app', 'dev']) {
      const url = 'https://reader-42.ngrok-free.' + suffix;
      await readMarket(connection(url + '/', token, page), 'AUDUSD', 'M5');
      expect(fetch).toHaveBeenLastCalledWith(url + '/v1/market/AUDUSD/M5', expect.objectContaining({
        headers: { Authorization: 'Bearer ' + token, 'ngrok-skip-browser-warning': '1' },
        credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      }));
    }
    for (const host of ['ngrok-free.app', 'otherngrok-free.dev', 'x.ngrok-free.app.evil.invalid',
      'x.y.ngrok-free.dev', '-x.ngrok-free.app', 'x-.ngrok-free.app', 'x_y.ngrok-free.dev',
      'x.ngrok-free.dev:8443', 'x.ngrok-free.app.', 'x'.repeat(64) + '.ngrok-free.dev']) {
      const url = 'https://' + host;
      await readMarket(connection(url, token, page), 'AUDUSD', 'M5');
      expect(fetch).toHaveBeenLastCalledWith(url + '/v1/market/AUDUSD/M5', expect.objectContaining({
        headers: { Authorization: 'Bearer ' + token },
      }));
    }
    await readMarket(connection(LOCAL_READER, token, LOCAL_ORIGIN), 'AUDUSD', 'M5');
    expect(fetch).toHaveBeenLastCalledWith(LOCAL_READER + '/v1/market/AUDUSD/M5', expect.objectContaining({
      headers: { Authorization: 'Bearer ' + token },
    }));
    expect(() => connection('http://x.ngrok-free.app', token, page)).toThrow();
  });

  it('rejects expired, synthetic, delayed, mismatched and forming data', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const read = () => readMarket(session, 'AUDUSD', 'M5');
    await expect(read()).rejects.toThrow(/Session rejected/);
    for (const patch of [{ source: 'DEMO' }, { transport: 'OTHER' }, { symbol: 'GBPUSD' },
      { timeframe: 'M15' }, { as_of: 0 }, { history: { bars: [{ time: payload.as_of }] } }]) {
      fetchMock.mockImplementation(async () => Response.json({ ...payload, ...patch }));
      await expect(read()).rejects.toThrow(/Invalid/);
    }
  });

  it('never uses URL tokens or silently falls back from a configured backend', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: store.get.bind(store), setItem: store.set.bind(store) });
    vi.stubGlobal('sessionStorage', { getItem: () => token });
    expect(() => setBackendUrl(origin + '?token=x')).toThrow();
    setBackendUrl(origin);
    expect(getWsUrl()).toBe('wss://reader.invalid/ws/stream');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(api.analyze('XAUUSD', 'H1')).rejects.toThrow('offline');
  });
});

it('never substitutes an admin secret for a market read and keeps CSV private', async () => {
  vi.stubGlobal('localStorage', { getItem: () => origin });
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => key.includes('admin') ? 'admin-fixture' : null });
  const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({})));
  vi.stubGlobal('fetch', fetch);
  await api.analyze('XAUUSD', 'H1');
  await api.analyze('XAUUSD', 'H1', true);
  await api.getSettings();
  expect(fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
  expect(fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer admin-fixture');
  expect(fetch.mock.calls[2][1].headers.Authorization).toBe('Bearer admin-fixture');
});
