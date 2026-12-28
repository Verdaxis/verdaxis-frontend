import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSSE } from '../hooks/useSSE';
import { cachedRead, invalidateReadCache } from '../services/readCache';
import { deriveConnectionState, deriveServerStatus, getStreamHealthSnapshot, resetStreamHealth } from '../services/streamHealth';

const authTokenMocks = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
  refreshAccessToken: vi.fn(),
  getAuthGeneration: vi.fn(() => 1),
}));

vi.mock('../services/authToken', () => authTokenMocks);
const acceptedScope = vi.hoisted(() => ({ user: { id: 'user-1', organization_id: 'org-1' } }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: acceptedScope.user }) }));
vi.mock('../context/MarketSupportContext', () => ({ useMarketSupport: () => ({ context: null }) }));

type FakeEvent = {
  data?: string;
  lastEventId?: string;
};

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  readonly listeners = new Map<string, EventListener[]>();
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventListener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close() {
    this.closed = true;
  }

  emit(type: string, event: FakeEvent = {}) {
    if (type === 'open') this.onopen?.(new Event('open'));
    if (type === 'error') this.onerror?.(new Event('error'));
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event as MessageEvent);
    }
  }
}

const Harness: React.FC<{
  channel: 'prices' | 'orderbook' | 'trades';
  enabled?: boolean;
  scopeKey?: string;
  onEvent?: (event: string, data: unknown) => void;
  onResult?: (result: ReturnType<typeof useSSE>) => void;
}> = ({ channel, enabled = true, scopeKey = '', onEvent = vi.fn(), onResult }) => {
  const result = useSSE(channel, onEvent, enabled, scopeKey);
  onResult?.(result);
  return null;
};

describe('useSSE', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    invalidateReadCache();
    resetStreamHealth();
    acceptedScope.user = { id: 'user-1', organization_id: 'org-1' };
    fetchMock.mockReset();
    authTokenMocks.getAccessToken.mockReset();
    authTokenMocks.refreshAccessToken.mockReset();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal('fetch', fetchMock);
    authTokenMocks.getAccessToken.mockReturnValue('access-token');
    authTokenMocks.refreshAccessToken.mockResolvedValue('refreshed-access-token');
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ stream_token: 'stream-token' }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    resetStreamHealth();
    invalidateReadCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function advance(ms: number) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  }

  async function startTimedStream(channel: 'trades' | 'orderbook', onEvent = vi.fn()) {
    vi.useFakeTimers();
    render(<Harness channel={channel} onEvent={onEvent} />);
    await advance(0); // Settle the private token request before emitting events.
    expect(FakeEventSource.instances).toHaveLength(1);
    return FakeEventSource.instances[0];
  }

  // Math.random is fixed at zero. Check that recovery is neither early nor late.
  async function reconnect(previous: number, delay = 1_000) {
    await advance(delay - 1);
    expect(FakeEventSource.instances).toHaveLength(previous);
    await advance(1);
    expect(FakeEventSource.instances).toHaveLength(previous + 1);
    return FakeEventSource.instances[previous];
  }

  it('keeps snapshot reads available without a stream token or offline alarm when SSE is missing', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('EventSource', undefined);
    const result = vi.fn();
    render(<><Harness channel="trades" onResult={result} /><Harness channel="orderbook" /></>);
    const load = vi.fn().mockResolvedValueOnce('previous').mockResolvedValueOnce('current');
    const read = () => cachedRead('orderbook:snapshot:test', 'public', 1_000, load);
    await expect(read()).resolves.toBe('previous');
    await advance(60_000);
    await expect(read()).resolves.toBe('current');
    expect(result).toHaveBeenLastCalledWith({ isConnected: false, heartbeat: null });
    expect(deriveConnectionState(getStreamHealthSnapshot(), Date.now())).toBe('none');
    expect(authTokenMocks.refreshAccessToken).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('backs off after a rejected constructor and refreshes the snapshot on recovery', async () => {
    vi.useFakeTimers();
    const onEvent = vi.fn();
    vi.stubGlobal('EventSource', class {
      constructor() { throw new DOMException('Blocked', 'SecurityError'); }
    });
    const view = render(<Harness channel="trades" onEvent={onEvent} />);
    await advance(999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.stubGlobal('EventSource', FakeEventSource);
    const recovered = await reconnect(0, 2_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    act(() => recovered.emit('open'));
    expect(onEvent).toHaveBeenCalledWith('reconnect', { reason: 'transport_reconnected' });
    act(() => recovered.emit('error'));
    view.unmount();
    await advance(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('requests a stream token before opening private trade streams', async () => {
    render(<Harness channel="trades" />);

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/stream-token',
      { headers: { Authorization: 'Bearer access-token' }, signal: expect.any(AbortSignal) },
    );
    expect(FakeEventSource.instances[0].url).toContain('stream_token=stream-token');
    expect(FakeEventSource.instances[0].url).not.toContain('access-token');
  });

  it('refreshes once after a rejected stream-token request', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ stream_token: 'refreshed-stream-token' }),
      });
    authTokenMocks.refreshAccessToken.mockResolvedValue('refreshed-access-token');

    render(<Harness channel="trades" />);

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/auth/stream-token',
      { headers: { Authorization: 'Bearer refreshed-access-token' }, signal: expect.any(AbortSignal) },
    );
  });

  it('reconnects private streams with the latest durable event cursor', async () => {
    const first = await startTimedStream('trades');
    act(() => {
      first.emit('trade_confirmed', { data: '{"trade_id":"trade-1"}', lastEventId: '42' });
      first.emit('error');
    });

    const second = await reconnect(1);
    expect(second.url).toContain('last_event_id=42');
    expect(second.url).toContain('stream_token=stream-token');

    // A failed attempt before open doubles the delay without losing the cursor.
    act(() => second.emit('error'));
    const third = await reconnect(2, 2_000);
    expect(third.url).toContain('last_event_id=42');
  });

  it('hands the durable event id to the handler, and omits it when the frame has none', async () => {
    const onEvent = vi.fn();
    render(<Harness channel="trades" onEvent={onEvent} />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    act(() => {
      FakeEventSource.instances[0].emit('trade_confirmed', { data: '{"id":"trade-1"}', lastEventId: '42' });
      FakeEventSource.instances[0].emit('trade_declined', { data: '{"id":"trade-2"}' });
    });

    expect(onEvent).toHaveBeenNthCalledWith(1, 'trade_confirmed', { id: 'trade-1' }, '42');
    expect(onEvent).toHaveBeenNthCalledWith(2, 'trade_declined', { id: 'trade-2' });
  });

  it('invalidates trade reads before delivering a declined-trade event', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce('before-event')
      .mockResolvedValueOnce('after-event');
    await cachedRead('trades:test', 'public', 1_000, load);
    const onEvent = vi.fn();
    render(<Harness channel="trades" onEvent={onEvent} />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    act(() => {
      FakeEventSource.instances[0].emit('trade_declined', { data: '{"trade_id":"trade-1"}' });
    });

    expect(onEvent).toHaveBeenCalledWith('trade_declined', { trade_id: 'trade-1' });
    await expect(cachedRead('trades:test', 'public', 1_000, load)).resolves.toBe('after-event');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('delivers a triggered price alert without invalidating market reads', async () => {
    const load = vi.fn().mockResolvedValue('cached');
    await cachedRead('orderbook:test', 'public', 1_000, load);
    await cachedRead('trades:test', 'public', 1_000, load);
    const onEvent = vi.fn();
    render(<Harness channel="trades" onEvent={onEvent} />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    act(() => {
      FakeEventSource.instances[0].emit('price_alert_triggered', {
        data: '{"alert_id":"alert-1","price":"725.5"}',
        lastEventId: '51',
      });
    });

    expect(onEvent).toHaveBeenCalledWith('price_alert_triggered', { alert_id: 'alert-1', price: 725.5 }, '51');
    await cachedRead('orderbook:test', 'public', 1_000, load);
    await cachedRead('trades:test', 'public', 1_000, load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['order_created', { id: 'order-1', side: 'BID', price: '700', quantity: '100' }],
    ['order_updated', { id: 'order-1', side: 'BID' }],
    ['order_cancelled', { id: 'order-1', side: 'ASK' }],
    ['orders_matched', { order_id: 'order-1', matches: 2 }],
    ['order_expired', { id: 'order-1', status: 'EXPIRED' }],
  ])('delivers %s on the private trades stream and refreshes only the My Orders read', async (event, payload) => {
    const load = vi.fn().mockResolvedValue('cached');
    await cachedRead('orderbook:my', 'public', 1_000, load);
    await cachedRead('orderbook:/orderbook/bids?skip=0', 'public', 1_000, load);
    await cachedRead('trades:my', 'public', 1_000, load);
    await cachedRead('watchlists:list', 'public', 1_000, load);
    expect(load).toHaveBeenCalledTimes(4);
    const onEvent = vi.fn();
    render(<Harness channel="trades" onEvent={onEvent} />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    act(() => {
      FakeEventSource.instances[0].emit(event, { data: JSON.stringify(payload), lastEventId: '61' });
    });

    expect(onEvent).toHaveBeenCalledWith(event, payload, '61');
    // Public book, trade and watchlist reads stay cached; My Orders is read again.
    await cachedRead('orderbook:/orderbook/bids?skip=0', 'public', 1_000, load);
    await cachedRead('trades:my', 'public', 1_000, load);
    await cachedRead('watchlists:list', 'public', 1_000, load);
    expect(load).toHaveBeenCalledTimes(4);
    await cachedRead('orderbook:my', 'public', 1_000, load);
    expect(load).toHaveBeenCalledTimes(5);
  });

  it('keeps the order events off the public streams', async () => {
    render(<Harness channel="orderbook" />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect([...FakeEventSource.instances[0].listeners.keys()]).not.toContain('order_created');
  });

  it('does not open a source when a pending token request finishes after disable', async () => {
    let resolveToken: (value: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => {
      resolveToken = resolve;
    }));
    const { rerender } = render(<Harness channel="trades" />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    rerender(<Harness channel="trades" enabled={false} />);
    await act(async () => {
      resolveToken(new Response(JSON.stringify({ stream_token: 'late-stream-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
      await Promise.resolve();
    });

    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('clears cached reads when the stream reports revoked authorization', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce('before-revocation')
      .mockResolvedValueOnce('after-revocation');
    await cachedRead('catalog:test', 'public', 1_000, load);
    render(<Harness channel="trades" />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    act(() => FakeEventSource.instances[0].emit('auth_revoked', { data: '{}' }));

    await expect(cachedRead('catalog:test', 'public', 1_000, load)).resolves.toBe('after-revocation');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      label: 'JSON',
      resetData: '{"reason":"cursor_expired"}',
      expectedData: { reason: 'cursor_expired' },
    },
    {
      label: 'plain-text',
      resetData: 'cursor_expired',
      expectedData: 'cursor_expired',
    },
  ])('resets the cursor on a $label server reset and renews it after token expiry', async ({
    resetData,
    expectedData,
  }) => {
    const onEvent = vi.fn();
    const first = await startTimedStream('trades', onEvent);
    act(() => {
      first.emit('trade_confirmed', { data: '{}', lastEventId: '42' });
    });
    const load = vi.fn()
      .mockResolvedValueOnce('before-reset')
      .mockResolvedValueOnce('after-reset');
    await cachedRead('trades:test', 'public', 1_000, load);
    act(() => first.emit('reset', { data: resetData }));
    expect(onEvent).toHaveBeenLastCalledWith('reset', expectedData);
    await expect(cachedRead('trades:test', 'public', 1_000, load)).resolves.toBe('after-reset');
    expect(load).toHaveBeenCalledTimes(2);
    const second = await reconnect(1);
    expect(second.url).not.toContain('last_event_id');

    fetchMock.mockResolvedValueOnce({
      ok: true, status: 200, json: async () => ({ stream_token: 'renewed-token' }),
    });
    act(() => {
      // A successful open restores the initial delay. Expiry renews only the token.
      second.emit('open');
      second.emit('trade_confirmed', { data: '{}', lastEventId: '43' });
      second.emit('auth_expired');
    });
    const third = await reconnect(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(third.url).toContain('stream_token=renewed-token');
    expect(third.url).toContain('last_event_id=43');
  });

  it('preserves the private cursor after an overflow reset', async () => {
    const onEvent = vi.fn();
    const first = await startTimedStream('trades', onEvent);
    act(() => {
      first.emit('trade_confirmed', { data: '{}', lastEventId: '42' });
      first.emit('reset', {
        data: '{"schema_version":1,"reason":"subscriber_overflow","resync_required":true}',
      });
    });

    expect(onEvent).toHaveBeenLastCalledWith('reset', {
      schema_version: 1,
      reason: 'subscriber_overflow',
      resync_required: true,
    });
    const second = await reconnect(1);
    expect(second.url).toContain('last_event_id=42');
  });

  it('drops a pending source when the account scope changes', async () => {
    let resolveToken: (value: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => {
      resolveToken = resolve;
    }));
    const { rerender } = render(<Harness channel="trades" scopeKey="user-1:org-1" />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    acceptedScope.user = { id: 'user-2', organization_id: 'org-2' };
    rerender(<Harness channel="trades" scopeKey="user-2:org-2" />);
    await act(async () => {
      resolveToken(new Response(JSON.stringify({ stream_token: 'old-stream-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
      await Promise.resolve();
    });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(FakeEventSource.instances[0].url).toContain('stream_token=stream-token');
    expect(FakeEventSource.instances[0].url).not.toContain('old-stream-token');
  });

  it('keeps public streams token-free', async () => {
    render(<Harness channel="prices" />);

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(FakeEventSource.instances[0].url).toBe('/api/stream/prices');
  });

  it('invalidates every public market cache before delivering a committed refresh signal', async () => {
    const prefixes = [
      'orderbook:', 'prices:', 'curves:', 'trade-tape:',
      'availability:', 'demand:', 'watchlists:',
    ];
    const loads = prefixes.map((prefix) => vi.fn()
      .mockResolvedValueOnce('before-event')
      .mockResolvedValueOnce('after-event'));
    await Promise.all(prefixes.map((prefix, index) => (
      cachedRead(`${prefix}test`, 'public', 60_000, loads[index])
    )));
    const onEvent = vi.fn();
    render(<Harness channel="orderbook" onEvent={onEvent} />);
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    act(() => FakeEventSource.instances[0].emit('market_invalidated', {
      data: '{"schema_version":1,"resync_required":true}',
    }));

    expect(onEvent).toHaveBeenCalledWith('market_invalidated', {
      schema_version: 1,
      resync_required: true,
    });
    await Promise.all(prefixes.map((prefix, index) => (
      expect(cachedRead(`${prefix}test`, 'public', 60_000, loads[index]))
        .resolves.toBe('after-event')
    )));
    loads.forEach((load) => expect(load).toHaveBeenCalledTimes(2));
  });

  it('invalidates and refreshes the public snapshot when its stream reopens', async () => {
    const load = vi.fn()
      .mockResolvedValueOnce('before-disconnect')
      .mockResolvedValueOnce('after-reconnect');
    await cachedRead('orderbook:snapshot:test', 'public', 60_000, load);
    const onEvent = vi.fn();
    const first = await startTimedStream('orderbook', onEvent);
    act(() => {
      first.emit('open');
      first.emit('error');
    });
    const second = await reconnect(1);
    act(() => second.emit('open'));

    expect(onEvent).toHaveBeenCalledWith('reconnect', {
      reason: 'transport_reconnected',
    });
    await expect(
      cachedRead('orderbook:snapshot:test', 'public', 60_000, load),
    ).resolves.toBe('after-reconnect');
    expect(load).toHaveBeenCalledTimes(2);
  });
  describe('heartbeat', () => {
    const heartbeatData = (status: string, message: string | null = null) => JSON.stringify({
      status,
      message,
      server_time: '2026-10-28T10:00:00Z',
    });

    it('exposes the latest heartbeat without calling the consumer handler', async () => {
      const onEvent = vi.fn();
      let latest: ReturnType<typeof useSSE> | undefined;
      render(<Harness channel="orderbook" onEvent={onEvent} onResult={(result) => { latest = result; }} />);
      await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
      expect(latest?.heartbeat).toBeNull();

      act(() => {
        FakeEventSource.instances[0].emit('open');
        FakeEventSource.instances[0].emit('heartbeat', { data: heartbeatData('degraded', 'Slow matching') });
      });

      expect(latest?.heartbeat).toMatchObject({
        status: 'degraded',
        message: 'Slow matching',
        serverTime: '2026-10-28T10:00:00Z',
      });
      expect(latest?.heartbeat?.receivedAt).toEqual(expect.any(Number));
      expect(onEvent).not.toHaveBeenCalled();
    });

    it('does not move the replay cursor', async () => {
      const first = await startTimedStream('trades');

      act(() => {
        first.emit('trade_confirmed', { data: '{}', lastEventId: '42' });
        // A browser reports the stream's previous id on an id-less event.
        first.emit('heartbeat', { data: heartbeatData('operational'), lastEventId: '99' });
        first.emit('error');
      });
      const second = await reconnect(1);
      expect(second.url).toContain('last_event_id=42');
    });

    it('does not invalidate cached reads', async () => {
      const load = vi.fn().mockResolvedValue('cached');
      await cachedRead('orderbook:snapshot:heartbeat', 'public', 60_000, load);
      render(<Harness channel="orderbook" />);
      await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

      act(() => FakeEventSource.instances[0].emit('heartbeat', { data: heartbeatData('maintenance', 'Soon') }));

      await cachedRead('orderbook:snapshot:heartbeat', 'public', 60_000, load);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('ignores a malformed heartbeat', async () => {
      const onEvent = vi.fn();
      let latest: ReturnType<typeof useSSE> | undefined;
      render(<Harness channel="orderbook" onEvent={onEvent} onResult={(result) => { latest = result; }} />);
      await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
      const source = FakeEventSource.instances[0];

      act(() => {
        source.emit('open');
        source.emit('heartbeat', { data: 'not json' });
        source.emit('heartbeat', { data: '{"status":"outage","server_time":"2026-10-28T10:00:00Z"}' });
        source.emit('heartbeat', { data: '{"status":"degraded"}' });
      });

      expect(latest?.heartbeat).toBeNull();
      expect(latest?.isConnected).toBe(true);
      expect(onEvent).not.toHaveBeenCalled();
      expect(deriveServerStatus(getStreamHealthSnapshot(), Date.now())).toBeNull();
    });

    it('reports connection and heartbeat into the app-wide stream health', async () => {
      const { rerender } = render(<Harness channel="orderbook" />);
      await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
      // No stream has been open yet on this page, so it is still connecting.
      expect(deriveConnectionState(getStreamHealthSnapshot(), Date.now())).toBe('connecting');

      act(() => {
        FakeEventSource.instances[0].emit('open');
        FakeEventSource.instances[0].emit('heartbeat', { data: heartbeatData('degraded', 'Slow') });
      });
      expect(deriveConnectionState(getStreamHealthSnapshot(), Date.now())).toBe('live');
      expect(deriveServerStatus(getStreamHealthSnapshot(), Date.now())).toEqual({ status: 'degraded', message: 'Slow' });

      rerender(<Harness channel="orderbook" enabled={false} />);
      expect(getStreamHealthSnapshot().streams).toHaveLength(0);
    });
  });
});
