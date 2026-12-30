import { feedStreamAllowed } from '../../api/capabilities';
import React from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { AUTH_IDENTITY_CHANGED_EVENT } from '../../../../services/authToken';
import type { DeskApi, FeedQuery } from '../../api/deskApi';
import { createDeskApi, DeskApiError, MARKET_SUPPORT_ACTIVE_CODE } from '../../api/deskApi';
import type { DeskEvent, DeskFeedPage, DeskProposal } from '../../api/deskTypes';
import { subscribeMonitorChanges } from '../../api/spreadMonitor';
import {
  capabilities,
  deskActions,
  deskEvent,
  executionReceipt,
  ladderProposal,
  mandateProposal,
  orderProposal,
  proposalRow,
} from '../../__tests__/fixtures';
import { createLadderStatusStore } from '../../ladderStatus';
import { setDeskLiveOwner } from '../../liveOwner';
import { createDeskLiveStore, deskLiveStore, type DeskLiveStore } from '../../liveUpdates';
import { DeskActionsProvider } from '../../components/DeskActionsContext';
import { DeskFeed } from '../../components/DeskFeed';
import { DeskSession, deepLinkedEventId } from '../../components/DeskSession';
import type { DeskVisit } from '../useDeskNotification';
import {
  FEED_RECONNECT_MAX_MS,
  FEED_SYNC_CONTINUE_MS,
  FEED_SYNC_MAX_PAGES,
  FEED_SYNC_MAX_RETRIES,
  FEED_SYNC_RETRY_MS,
  PROPOSAL_LOOKUP_LIMIT,
  monitorFeedAllowed,
  feedStreamUrl,
  parseFeedMessage,
  reconnectDelay,
  useDeskFeedStream,
  useEarlierFeed,
} from '../useDeskFeedStream';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

/** An EventSource that the test opens, fails and feeds by hand. */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  closed = false;
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private readonly listeners = new Map<string, Array<(event: Event) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  static latest(): FakeEventSource {
    const latest = FakeEventSource.instances.at(-1);
    if (!latest) throw new Error('No stream was opened.');
    return latest;
  }

  addEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close() {
    this.closed = true;
  }

  open() {
    this.onopen?.(new Event('open'));
  }

  fail() {
    this.onerror?.(new Event('error'));
  }

  emit(type: string, data: unknown) {
    const message = new MessageEvent(type, { data: typeof data === 'string' ? data : JSON.stringify(data) });
    for (const listener of this.listeners.get(type) ?? []) listener(message);
  }
}

/** Moves the fake clock inside `act`, so the state updates of the stream reach the hook result. */
const advance = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});

/** Wait for the token, open this connection, then flush the first reads. */
async function openStream(delay = 0) {
  await advance(delay);
  const source = FakeEventSource.latest();
  act(() => source.open());
  await advance(0);
  return source;
}

function reconnectStream() {
  act(() => FakeEventSource.latest().fail());
  return openStream(reconnectDelay(0));
}

const createEventSource = (url: string) => new FakeEventSource(url) as unknown as EventSource;

function fakeApi() {
  let tokenCount = 0;
  const streamToken = vi.fn(async (_signal?: AbortSignal) => {
    tokenCount += 1;
    return `token-${tokenCount}`;
  });
  const feed = vi.fn(async (_query?: FeedQuery, _signal?: AbortSignal): Promise<DeskFeedPage> => (
    { items: [], next_cursor: null }
  ));
  const listProposals = vi.fn(async (_query?: { ladder_group_id?: string; limit?: number }): Promise<DeskProposal[]> => []);
  const getProposal = vi.fn(async (id: string): Promise<DeskProposal> => proposalRow(id));
  return {
    api: { streamToken, feed, proposals: { list: listProposals, get: getProposal } } as unknown as DeskApi,
    streamToken,
    feed,
    listProposals,
    getProposal,
  };
}

/** A promise that the test settles by hand. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** `count` proactive events, newest first as a feed page lists them, with IDs `<prefix>-<n>`. */
const feedEvents = (prefix: string, count: number, minuteOffset = 0) => Array.from({ length: count }, (_, index) => (
  deskEvent({
    id: `${prefix}-${index}`,
    thread_id: 'proactive-thread',
    seq: 1000 - minuteOffset - index,
    kind: 'proactive_card',
    mode: 'proactive',
    created_at: new Date(Date.UTC(2026, 11, 3, 12, 0) - (minuteOffset + index) * 60_000).toISOString(),
  })
));

/**
 * The pages of a gap with a late commit, newest first. `anchor` (seq 900) is
 * the newest event before the gap. During the gap, 19 events (seq 932-950),
 * then a late event (seq 951) and then 49 events (seq 952-1000) are stored.
 * The late event's transaction started before the anchor's, so its
 * `created_at` is older than the anchor's, but it took its `seq` when it
 * committed. The feed is in `seq` order, so the late event is on the newest
 * page and the anchor on the page after it.
 */
const lateCommitGap = () => {
  const anchor = feedEvents('anchor', 1, 100)[0];
  const newer = feedEvents('newer', 49, 0);
  const late = { ...feedEvents('late', 1, 49)[0], created_at: '2026-12-03T08:00:00.000Z' };
  const between = feedEvents('between', 19, 50);
  const newestPage: DeskFeedPage = { items: [...newer, late], next_cursor: 'cursor-1' };
  const olderPage: DeskFeedPage = { items: [...between, anchor], next_cursor: 'cursor-2' };
  return { anchor, late, newestPage, olderPage };
};

function renderStream(
  enabled = true,
  configure?: (mocks: ReturnType<typeof fakeApi>) => void,
  live: DeskLiveStore = createDeskLiveStore(),
  monitoring = false,
) {
  const mocks = fakeApi();
  configure?.(mocks);
  const { api, streamToken, feed, listProposals, getProposal } = mocks;
  const ladderStatus = createLadderStatusStore();
  const hook = renderHook<ReturnType<typeof useDeskFeedStream>, { enabled: boolean; visit?: DeskVisit; monitoring?: boolean }>(
    (props) => useDeskFeedStream({
      api,
      enabled: props.enabled,
      monitoring: props.monitoring,
      visit: props.visit,
      live,
      ladderStatus,
      createEventSource,
    }),
    { initialProps: { enabled, monitoring } },
  );
  return { hook, api, streamToken, feed, listProposals, getProposal, live, ladderStatus };
}

const setVisibility = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

const proactiveEvent = (overrides: Partial<DeskEvent> = {}) => deskEvent({
  id: 'proactive-1',
  thread_id: 'proactive-thread',
  kind: 'proactive_card',
  mode: 'proactive',
  content: { text: 'B30 in Singapore fell below your alert price.' },
  ...overrides,
});

describe('useDeskFeedStream', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    // A test that clears the shared store while its stream is mounted can let a late read refill it.
    deskLiveStore.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  it('checks manual watches for visible buyers, without restarting the stream on capability changes', async () => {
    const caps = capabilities({ watch_mode: 'manual', spread_monitoring: true });
    expect(monitorFeedAllowed(caps)).toBe(true);
    expect(monitorFeedAllowed({ ...caps, spread_monitoring: false, book_monitoring: true })).toBe(true);
    expect(monitorFeedAllowed({ ...caps, paused: true })).toBe(false);
    expect(monitorFeedAllowed({ ...caps, role: 'SUPPLIER', proactive_enabled: true })).toBe(false);
    expect(monitorFeedAllowed({ ...caps, spread_monitoring: false })).toBe(true);
    expect(monitorFeedAllowed({ ...caps, watch_mode: 'off', proactive_enabled: true })).toBe(false);
    expect(monitorFeedAllowed(undefined)).toBe(false);
    const { hook, feed, streamToken } = renderStream();
    await openStream();
    await advance(30_000);
    window.dispatchEvent(new Event('focus'));
    expect(feed).toHaveBeenCalledTimes(1);
    hook.rerender({ enabled: true, monitoring: true });
    await advance(30_000);
    expect(feed).toHaveBeenCalledTimes(2);
    hook.rerender({ enabled: true, monitoring: false });
    await advance(30_000);
    expect(feed).toHaveBeenCalledTimes(2);
    expect(streamToken).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('recovers a booking reminder for a manual watch without price monitoring, stream = %s', async streaming => {
    const monitoring = monitorFeedAllowed(capabilities({ watch_mode: 'manual' }));
    const event = proactiveEvent({ artifacts: [{
      artifact_type: 'booking_reminder', artifact_id: crypto.randomUUID(), watch_id: crypto.randomUUID(), revision: 2,
      vessel: 'Aurora', port: 'Singapore', cutoff_at: '2042-01-08T14:00:00Z', timezone: 'Asia/Singapore',
    }] });
    const { api, feed, streamToken } = fakeApi();
    const live = createDeskLiveStore();
    if (!streaming) vi.stubGlobal('EventSource', undefined);
    try {
      renderHook(() => useDeskFeedStream({
        api, enabled: true, monitoring, live, createEventSource: streaming ? createEventSource : undefined,
      }));
      if (streaming) await openStream();
      else await advance(0);
      feed.mockResolvedValueOnce({ items: [event], next_cursor: null });
      await advance(30_000);
      expect(feed.mock.calls.map(([query]) => query)).toEqual([{ limit: 50 }, { limit: 10 }]);
      expect(live.getSnapshot().feedEvents).toEqual([event]);
      expect(streamToken).toHaveBeenCalledTimes(streaming ? 1 : 0);
      act(() => window.dispatchEvent(new Event('offline')));
      await advance(90_000);
      expect(feed).toHaveBeenCalledTimes(2);
      act(() => setVisibility('hidden'));
      act(() => window.dispatchEvent(new Event('online')));
      expect(streamToken).toHaveBeenCalledTimes(streaming ? 1 : 0);
      expect(feed).toHaveBeenCalledTimes(2);
      act(() => setVisibility('visible'));
      if (streaming) await openStream();
      else await advance(0);
      expect(feed).toHaveBeenCalledTimes(3);
      expect(streamToken).toHaveBeenCalledTimes(streaming ? 2 : 0);
    } finally {
      if (!streaming) vi.unstubAllGlobals();
    }
  });

  it('reconnects once on return to the network without waiting for a failed token backoff', async () => {
    const { feed, streamToken } = renderStream(true, ({ streamToken }) => {
      streamToken.mockRejectedValueOnce(new TypeError('offline'));
    });
    await advance(0);
    expect(feed).toHaveBeenCalledOnce();
    act(() => {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('online'));
    });
    await openStream();
    await advance(FEED_RECONNECT_MAX_MS);
    expect(streamToken).toHaveBeenCalledTimes(2);
    expect(feed).toHaveBeenCalledTimes(2);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('rechecks a feed without EventSource after exhausting its rapid startup retries', async () => {
    vi.stubGlobal('EventSource', undefined);
    try {
      const { api, feed } = fakeApi();
      const event = proactiveEvent();
      feed.mockRejectedValue(new TypeError('offline'));
      const live = createDeskLiveStore();
      renderHook(() => useDeskFeedStream({ api, enabled: true, live }));
      await advance(29_999);
      expect(feed).toHaveBeenCalledTimes(1 + FEED_SYNC_MAX_RETRIES);
      feed.mockResolvedValueOnce({ items: [event], next_cursor: null });
      await advance(1);
      expect(feed).toHaveBeenCalledTimes(2 + FEED_SYNC_MAX_RETRIES);
      expect(live.getSnapshot().feedEvents).toEqual([event]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([['spread_unavailable', 'unavailable'], ['spread_changed', 'changed']] as const)(
    'passes a private %s signal to mounted watches outside the durable feed', async (type, cause) => {
      const { feed, live } = renderStream(true, undefined, undefined, true);
      const source = await openStream();
      const watch_id = crypto.randomUUID();
      const changed = vi.fn();
      const off = subscribeMonitorChanges(changed);
      try {
        for (const data of [null, {}, 'invalid', { watch_id: 'no' }, { watch_id, spread_usd_per_mt: '28' }]) {
          act(() => source.emit(type, data));
        }
        expect(changed).not.toHaveBeenCalled();
        act(() => source.emit(type, { watch_id }));
        expect(changed).toHaveBeenCalledWith(watch_id, cause);
        expect(live.getSnapshot().feedEvents).toEqual([]);
        expect(feed).toHaveBeenCalledTimes(1);
        act(() => source.fail());
        act(() => source.emit(type, { watch_id }));
        expect(changed).toHaveBeenCalledTimes(1);
      } finally {
        off();
      }
    });

  it('refreshes a visible firm watch once for a new crossing and ignores a replay', async () => {
    const { live } = renderStream(true, undefined, undefined, true);
    const source = await openStream();
    const watch_id = crypto.randomUUID();
    const event = proactiveEvent({ artifacts: [{
      artifact_type: 'spread_monitor', kind: 'crossing', artifact_id: crypto.randomUUID(),
      watch_id, revision: 3, vessel: 'Aurora', port: 'Singapore',
      timezone: 'Asia/Singapore', cutoff_at: '2042-01-08T13:30:00Z',
    }] });
    const changed = vi.fn();
    const off = subscribeMonitorChanges(changed);
    try {
      act(() => source.emit('proactive_card', { event }));
      act(() => source.emit('proactive_card', { event }));
      expect(changed.mock.calls).toEqual([[watch_id, 'changed']]);
      expect(live.getSnapshot().feedEvents.map(item => item.id)).toEqual([event.id]);
    } finally {
      off();
    }
  });

  it('recovers a missed crossing at 30 seconds, deduplicating a late stream event without refetching', async () => {
    const { feed, live, listProposals, streamToken } = renderStream(true, undefined, undefined, true);
    const source = await openStream();
    const crossing = proactiveEvent({ artifacts: [{
      artifact_type: 'spread_monitor', kind: 'book_crossing', artifact_id: crypto.randomUUID(),
      watch_id: crypto.randomUUID(), revision: 3, vessel: 'Aurora', port: 'Singapore',
      timezone: 'Asia/Singapore', cutoff_at: '2042-01-08T13:30:00Z',
    }] });
    feed.mockResolvedValueOnce({ items: [crossing], next_cursor: null });
    await advance(29_999);
    expect(feed).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(feed).toHaveBeenLastCalledWith({ limit: 10 }, expect.any(AbortSignal));
    expect(live.getSnapshot().feedEvents).toEqual([crossing]);
    act(() => source.emit('proactive_card', { event: crossing }));
    expect(live.getSnapshot().feedEvents).toEqual([crossing]);
    expect(live.getFeedCheckpoint()).toBe(crossing.id);
    expect(feed).toHaveBeenCalledTimes(2);
    expect(listProposals).toHaveBeenCalledTimes(1);
    expect(streamToken).toHaveBeenCalledTimes(1);
  });

  it('coalesces focus bursts and leaves a pending reader, hidden tab or signed-out session alone', async () => {
    const { feed, streamToken } = renderStream(true, undefined, undefined, true);
    const focus = () => window.dispatchEvent(new Event('focus'));
    await openStream();
    focus();
    expect(feed).toHaveBeenCalledTimes(1);
    await advance(2_001);
    const pending = deferred<DeskFeedPage>();
    feed.mockImplementationOnce(() => pending.promise);
    focus();
    focus();
    await advance(4_000);
    focus();
    expect(feed).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve({ items: [], next_cursor: null }));
    expect(feed).toHaveBeenCalledTimes(2);
    act(() => setVisibility('hidden'));
    focus();
    await advance(90_000);
    expect(feed).toHaveBeenCalledTimes(2);
    act(() => setVisibility('visible'));
    focus();
    await openStream();
    focus();
    expect(feed).toHaveBeenCalledTimes(3);
    expect(streamToken).toHaveBeenCalledTimes(2);
    act(() => window.dispatchEvent(new Event(AUTH_IDENTITY_CHANGED_EVENT)));
    await advance(60_000);
    focus();
    expect(feed).toHaveBeenCalledTimes(3);
  });

  it('does not race a slow handshake or lose a reconnect while a monitor check is in flight', async () => {
    const { feed, live } = renderStream(true, undefined, undefined, true);
    await advance(5_000);
    window.dispatchEvent(new Event('focus'));
    expect(feed).not.toHaveBeenCalled();
    const source = await openStream();
    const pending = deferred<DeskFeedPage>();
    const crossing = proactiveEvent();
    feed.mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce({ items: [crossing], next_cursor: null });
    await advance(30_000);
    expect(feed).toHaveBeenCalledTimes(2);
    act(() => source.fail());
    const reopened = await openStream(reconnectDelay(0));
    act(() => reopened.emit('proactive_card', { event: crossing }));
    expect(feed).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve({ items: [], next_cursor: null }));
    expect(feed).toHaveBeenCalledTimes(3);
    expect(feed).toHaveBeenLastCalledWith({ limit: 50 }, expect.any(AbortSignal));
    expect(live.getSnapshot().feedEvents).toEqual([crossing]);
  });

  it('does not suppress a genuine focus just after a periodic check', async () => {
    const { feed, live } = renderStream(true, undefined, undefined, true);
    await openStream();
    await advance(30_000);
    expect(feed).toHaveBeenCalledTimes(2);
    const missed = proactiveEvent();
    feed.mockResolvedValueOnce({ items: [missed], next_cursor: null });
    window.dispatchEvent(new Event('focus'));
    await advance(100);
    window.dispatchEvent(new Event('focus'));
    expect(feed).toHaveBeenCalledTimes(3);
    expect(live.getSnapshot().feedEvents).toEqual([missed]);
  });

  it('defers a reconnect queued behind a pending check if the tab has since gone to the background', async () => {
    const { feed } = renderStream(true, undefined, undefined, true);
    const source = await openStream();
    const pending = deferred<DeskFeedPage>();
    feed.mockImplementationOnce(() => pending.promise);
    await advance(30_000);
    act(() => source.fail());
    await openStream(reconnectDelay(0));
    act(() => setVisibility('hidden'));
    await act(async () => pending.resolve({ items: [], next_cursor: null }));
    await advance(30_000);
    expect(feed).toHaveBeenCalledTimes(2);
    act(() => setVisibility('visible'));
    await openStream();
    await advance(1_500);
    expect(feed).toHaveBeenCalledTimes(3);
  });

  it('leaves the checkpoint in place on a failed check and catches up across pages on the next tick', async () => {
    const { feed, live } = renderStream(true, undefined, undefined, true);
    const anchor = feedEvents('anchor', 1, 12)[0];
    feed.mockResolvedValueOnce({ items: [anchor], next_cursor: 'old-history' });
    await openStream();
    const earlier = live.getSnapshot().earlierFeed;
    feed.mockRejectedValueOnce(new Error('offline'));
    await advance(59_999);
    expect(feed).toHaveBeenCalledTimes(2);
    expect(live.getFeedCheckpoint()).toBe(anchor.id);
    const newest = feedEvents('new', 10);
    feed.mockResolvedValueOnce({ items: newest, next_cursor: 'gap' })
      .mockResolvedValueOnce({ items: [...feedEvents('mid', 2, 10), anchor], next_cursor: 'old-history' });
    await advance(1);
    expect(feed).toHaveBeenCalledTimes(4);
    expect(feed).toHaveBeenLastCalledWith({ limit: 50, before: 'gap' }, expect.any(AbortSignal));
    expect(live.getSnapshot().earlierFeed).toBe(earlier);
    expect(live.getSnapshot().feedEvents).toHaveLength(13);
    expect(live.getFeedCheckpoint()).toBe(newest[0].id);
  });

  it('opens the stream with a short-lived token and then reads the newest feed page', async () => {
    const { hook, streamToken, feed } = renderStream();
    await advance(0);

    expect(streamToken).toHaveBeenCalledTimes(1);
    const source = FakeEventSource.latest();
    expect(source.url).toBe('http://localhost:3000/api/desk/feed/stream?stream_token=token-1');
    expect(hook.result.current).toBe('connecting');
    // The snapshot waits for the stream, so no event can fall between them.
    expect(feed).not.toHaveBeenCalled();

    act(() => source.open());
    expect(hook.result.current).toBe('open');
    expect(feed).toHaveBeenCalledTimes(1);
    expect(feed).toHaveBeenCalledWith({ limit: 50 }, expect.any(AbortSignal));
  });

  it('keeps an event that arrives on the stream while the snapshot is on its way', async () => {
    const snapshot = deferred<DeskFeedPage>();
    const { live, feed } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementationOnce(() => snapshot.promise);
    });
    await advance(0);
    const source = FakeEventSource.latest();
    act(() => source.open());
    expect(feed).toHaveBeenCalledTimes(1);

    // The event happens after the server read the snapshot, but before the snapshot arrives.
    act(() => source.emit('proactive_card', { event: proactiveEvent({ id: 'live-1', seq: 2, created_at: '2026-12-03T12:05:00Z' }) }));
    await act(async () => {
      snapshot.resolve({ items: [proactiveEvent({ id: 'snapshot-1', seq: 1, created_at: '2026-12-03T12:00:00Z' })], next_cursor: null });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(live.getSnapshot().feedEvents.map((event) => event.id)).toEqual(['snapshot-1', 'live-1']);
  });

  it('reads one page when it knows no events yet, even when older pages exist', async () => {
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockResolvedValue({ items: feedEvents('new', 50), next_cursor: 'cursor-1' });
    });
    await openStream();

    expect(feed).toHaveBeenCalledTimes(1);
    expect(live.getSnapshot().feedEvents).toHaveLength(50);
  });

  it('keeps a cold notification separate from the snapshot, then fills its gap once on request', async () => {
    const linked = proactiveEvent({ id: 'linked', seq: 2 });
    const older = deferred<DeskFeedPage>();
    const { api, hook, live, feed } = renderStream(true, mocks => {
      mocks.feed.mockImplementation(async query => {
        if (query?.event_id) return { items: [linked], next_cursor: null };
        if (query?.before) return older.promise;
        return { items: feedEvents('recent', 50, 948), next_cursor: 'before-3' };
      });
    });
    const { result } = renderHook(() => useEarlierFeed(api, true, live));
    // A second visit can beat the opening stream and reach an isolated row.
    hook.rerender({ enabled: true, visit: { id: linked.id, key: 'notification' } });
    await advance(0);
    expect(live.getSnapshot().feedEvents).toEqual([linked]);
    expect(result.current).toBeUndefined();
    const stream = await openStream();
    expect(feed).toHaveBeenCalledTimes(2);
    expect(result.current?.anchorId).toBe('recent-49');
    const load = result.current!.load;
    act(() => { void load(); void load(); });
    expect(result.current?.loading).toBe(true);
    expect(feed).toHaveBeenCalledTimes(3);
    expect(feed).toHaveBeenLastCalledWith({ limit: 50, before: 'before-3' }, expect.any(AbortSignal));
    const latest = proactiveEvent({ id: 'late', seq: 53, created_at: '2026-11-01T00:00:00Z' });
    act(() => stream.emit('proactive_card', { event: latest }));
    const receipt = proactiveEvent({ id: 'receipt', seq: 1, kind: 'system_event' });
    await act(async () => older.resolve({ items: [linked, receipt], next_cursor: null }));
    expect(result.current).toBeUndefined();
    expect(live.getSnapshot().feedEvents.map(event => event.seq)).toEqual(
      Array.from({ length: 53 }, (_, i) => i + 1),
    );
    expect(live.getFeedCheckpoint()).toBe('recent-0');
  });

  it('rejects a sequence alias and reconciles only the outcomes of overlapping linked orders on retry', async () => {
    const pending = orderProposal();
    const confirmed = orderProposal({ proposal_id: 'p2', artifact_id: 'card2', status: 'confirmed', order_id: 'o2' });
    const first = proactiveEvent({ id: 'target', seq: 2, artifacts: [pending] });
    const second = proactiveEvent({ id: 'other', seq: 1, artifacts: [confirmed] });
    const extra = proactiveEvent({ id: 'new', seq: 3 });
    const { api, live, feed } = renderStream(true, mocks => {
      mocks.feed.mockResolvedValueOnce({ items: feedEvents('tail', 50, 947), next_cursor: 'before-4' })
        .mockResolvedValueOnce({ items: [extra, { ...first, id: 'alias' }], next_cursor: null })
        .mockResolvedValueOnce({ items: [
          extra,
          { ...first, artifacts: [orderProposal({ status: 'confirmed', order_id: 'o1', quantity_mt: '99' })] },
          { ...second, artifacts: [orderProposal({ proposal_id: 'p2', artifact_id: 'card2' })] },
        ], next_cursor: null });
    });
    const { result } = renderHook(() => useEarlierFeed(api, true, live));
    await openStream();
    act(() => live.addFeedEvents([first, second], 'link'));
    const before = live.getSnapshot().feedEvents;
    await act(() => result.current!.load());
    expect(live.getSnapshot().feedEvents).toBe(before);
    expect(result.current).toMatchObject({ error: true, loading: false, anchorId: 'tail-49' });
    await act(() => result.current!.load());
    expect(feed.mock.calls.map(([query]) => query?.before)).toEqual([undefined, 'before-4', 'before-4']);
    const events = live.getSnapshot().feedEvents;
    expect(events).toHaveLength(53);
    expect(events[0]).toBe(second);
    expect(events[1].artifacts).toEqual([{ ...pending, status: 'confirmed', order_id: 'o1' }]);
    expect(events[2]).toEqual(extra);
    expect(result.current).toBeUndefined();
  });

  it('aborts a stalled read and keeps the cursor available to a reopened conversation', async () => {
    const slow = deferred<DeskFeedPage>();
    const { api, live, feed } = renderStream(true, mocks => {
      mocks.feed.mockResolvedValueOnce({ items: feedEvents('new', 50), next_cursor: 'older' })
        .mockReturnValueOnce(slow.promise)
        .mockResolvedValueOnce({ items: feedEvents('prior', 1, 50), next_cursor: null });
    });
    const first = renderHook(() => useEarlierFeed(api, true, live));
    await openStream();
    act(() => { void first.result.current!.load(); });
    first.unmount();
    const { result } = renderHook(() => useEarlierFeed(api, true, live));
    expect(result.current?.loading).toBe(true);
    await advance(10_000);
    expect(feed.mock.calls[1][1]?.aborted).toBe(true);
    expect(result.current).toMatchObject({ loading: false, error: true });
    await act(() => result.current!.load());
    await act(async () => slow.resolve({ items: feedEvents('late', 1, 50), next_cursor: 'stale' }));
    expect(live.getSnapshot().feedEvents[0].id).toBe('prior-0');
    expect(result.current).toBeUndefined();
  });

  it('retries a failed or non-progressing page at the same cursor and keeps progress on reconnect', async () => {
    const recent = feedEvents('new', 50);
    const older = feedEvents('prior', 50, 50);
    const { api, live, feed } = renderStream(true, mocks => {
      mocks.feed.mockResolvedValueOnce({ items: recent, next_cursor: 'one' })
        .mockRejectedValueOnce(new TypeError('offline'))
        .mockResolvedValueOnce({ items: recent, next_cursor: 'ignored-before' })
        .mockResolvedValueOnce({ items: older, next_cursor: 'two' })
        .mockResolvedValueOnce({ items: recent, next_cursor: 'one' })
        .mockResolvedValueOnce({ items: feedEvents('last', 1, 100), next_cursor: null });
    });
    const { result } = renderHook(() => useEarlierFeed(api, true, live));
    await openStream();
    for (let i = 0; i < 2; i++) {
      await act(() => result.current!.load());
      expect(result.current).toMatchObject({ loading: false, error: true, anchorId: 'new-49' });
      expect(live.getSnapshot().feedEvents).toHaveLength(50);
    }
    await act(() => result.current!.load());
    await reconnectStream();
    expect(result.current).toMatchObject({ loading: false, error: false, anchorId: 'prior-49' });
    await act(() => result.current!.load());
    expect(feed.mock.calls.map(([query]) => query?.before)).toEqual([undefined, 'one', 'one', 'one', undefined, 'two']);
    expect(live.getSnapshot().feedEvents).toHaveLength(101);
    expect(result.current).toBeUndefined();
  });

  it('discards an older read after an organization switch even if both feeds use the same cursor', async () => {
    setDeskLiveOwner('old-feed');
    const page = deferred<DeskFeedPage>();
    const first = renderStream(true, ({ feed }) => {
      feed.mockResolvedValueOnce({ items: feedEvents('old', 50), next_cursor: 'cursor' })
        .mockReturnValueOnce(page.promise);
    }, deskLiveStore);
    const { result } = renderHook(() => useEarlierFeed(first.api, true));
    await openStream();
    act(() => { void result.current!.load(); });
    act(() => setDeskLiveOwner('new-feed'));
    expect(first.feed.mock.calls[1][1]?.aborted).toBe(true);
    expect(result.current).toBeUndefined();
    first.hook.unmount();
    const current = feedEvents('current', 50);
    renderStream(true, ({ feed }) => {
      feed.mockResolvedValueOnce({ items: current, next_cursor: 'cursor' });
    }, deskLiveStore);
    await openStream();
    await act(async () => page.resolve({ items: feedEvents('old', 1, 50), next_cursor: null }));
    expect(deskLiveStore.getSnapshot().feedEvents).toEqual([...current].reverse());
    expect(result.current).toMatchObject({ loading: false, error: false, anchorId: 'current-49' });
  });

  describe('opening a notification', () => {
    const eventId = 'd0c07f21-1806-440f-b3f8-8af1c302f44e';
    const alert = proactiveEvent({ id: eventId, seq: 1 });
    const recent = { items: feedEvents('new', 50), next_cursor: 'older' };
    beforeEach(() => window.history.replaceState(null, '', `/m/desk?event=${eventId}`));
    afterEach(() => window.history.replaceState(null, '', '/'));

    it('recovers a stalled opening read once and ignores its late page after the link opens', async () => {
      const stalled = deferred<DeskFeedPage>();
      const { feed, live } = renderStream(true, mocks => {
        mocks.feed.mockReturnValueOnce(stalled.promise).mockResolvedValueOnce(recent)
          .mockResolvedValueOnce({ items: [alert], next_cursor: null });
      });
      await openStream();
      await advance(10_000 + FEED_SYNC_RETRY_MS);
      expect(feed.mock.calls.map(([query]) => query)).toEqual([{ limit: 50 }, { limit: 50 }, { event_id: eventId }]);
      expect(feed.mock.calls[0][1]?.aborted).toBe(true);
      stalled.resolve({ items: [], next_cursor: null });
      await advance(FEED_SYNC_RETRY_MS);
      expect(live.getFeedCheckpoint()).toBe('new-0');
      expect(live.getSnapshot().earlierFeed?.before).toBe('older');
      expect(live.getSnapshot().feedEvents[0]).toEqual(alert);
      expect(feed).toHaveBeenCalledTimes(3);
    });

    it('ends a stalled targeted read and lets the stream supply the missing alert', async () => {
      const { feed, live } = renderStream(true, mocks => {
        mocks.feed.mockResolvedValueOnce(recent).mockReturnValueOnce(deferred<DeskFeedPage>().promise);
      });
      const source = await openStream();
      await advance(10_000);
      expect(live.getSnapshot().unavailableLinkedId).toBe(eventId);
      expect(feed.mock.calls[1][1]?.aborted).toBe(true);
      act(() => source.emit('proactive_card', { event: alert }));
      expect(live.getSnapshot().unavailableLinkedId).toBeNull();
      expect(feed).toHaveBeenCalledTimes(2);
    });

    it('loads just the linked event beyond the first page and keeps the newest checkpoint', async () => {
      const { feed, live } = renderStream(true, (mocks) => {
        mocks.feed.mockResolvedValueOnce(recent).mockResolvedValueOnce({ items: [alert], next_cursor: null });
      });
      await openStream();

      expect(feed.mock.calls.map(([query]) => query)).toEqual([{ limit: 50 }, { event_id: eventId }]);
      expect(live.getSnapshot().feedEvents).toHaveLength(51);
      expect(live.getSnapshot().feedEvents[0]).toEqual(alert);
      expect(live.getFeedCheckpoint()).toBe('new-0');
    });

    it('skips the lookup when the snapshot already contains the linked event', async () => {
      const { feed, live } = renderStream(true, (mocks) => {
        mocks.feed.mockResolvedValueOnce({ items: [alert], next_cursor: 'older' });
      });
      await openStream();

      expect(feed).toHaveBeenCalledTimes(1);
      expect(live.getSnapshot().unavailableLinkedId).toBeNull();
    });

    it('targets new visits without restarting the stream or accepting an obsolete lookup', async () => {
      const slow = deferred<DeskFeedPage>();
      const next = proactiveEvent({ id: 'next' });
      const { hook, feed, live, streamToken } = renderStream(true, (mocks) => {
        mocks.feed.mockResolvedValueOnce({ items: [alert], next_cursor: null })
          .mockImplementationOnce(() => slow.promise)
          .mockResolvedValueOnce({ items: [next], next_cursor: null });
      });
      await openStream();
      const visit = (id: string, key: string) => hook.rerender({ enabled: true, visit: { id, key } });
      visit('slow', 'first');
      visit('next', 'second');
      await advance(0);
      slow.resolve({ items: [], next_cursor: null });
      await advance(0);
      expect(live.getSnapshot().unavailableLinkedId).toBeNull();
      visit('next', 'repeated');
      expect(feed.mock.calls.map(([query]) => query)).toEqual([
        { limit: 50 }, { event_id: 'slow' }, { event_id: 'next' },
      ]);
      expect(live.getSnapshot().feedEvents.map(row => row.id)).toContain('next');
      expect(live.getFeedCheckpoint()).toBe(eventId);
      expect(streamToken).toHaveBeenCalledTimes(1);
    });

    it('reports a missing event once, then clears the notice if the stream delivers it', async () => {
      const { feed, live } = renderStream(true, (mocks) => {
        mocks.feed.mockResolvedValueOnce(recent).mockResolvedValueOnce({ items: [], next_cursor: null })
          .mockResolvedValue(recent);
      });
      await openStream();
      expect(live.getSnapshot().unavailableLinkedId).toBe(eventId);

      act(() => FakeEventSource.latest().fail());
      await advance(reconnectDelay(0));
      await openStream();
      expect(feed).toHaveBeenCalledTimes(3);
      act(() => FakeEventSource.latest().emit('proactive_card', { event: alert }));
      expect(live.getSnapshot().unavailableLinkedId).toBeNull();
    });

    it('keeps the stream current when the linked event request fails', async () => {
      const { feed, live } = renderStream(true, (mocks) => {
        mocks.feed.mockResolvedValueOnce(recent).mockRejectedValueOnce(new TypeError('offline'));
      });
      await openStream();
      await advance(FEED_SYNC_RETRY_MS);

      expect(feed).toHaveBeenCalledTimes(2);
      expect(live.getSnapshot().unavailableLinkedId).toBe(eventId);
      expect(live.getFeedCheckpoint()).toBe('new-0');
    });

    it.each(['online', 'reconnect', 'probe'])('recovers an older notification on %s after transient lookup failure', async trigger => {
      const { feed, live } = renderStream(true, mocks => {
        mocks.feed.mockResolvedValueOnce(recent).mockRejectedValueOnce(new TypeError('offline'))
          .mockImplementation(async query => query?.event_id ? { items: [alert], next_cursor: null } : recent);
      }, undefined, true);
      await openStream();
      expect(live.getSnapshot().unavailableLinkedId).toBe(eventId);
      if (trigger === 'online') {
        act(() => {
          window.dispatchEvent(new Event('online'));
          window.dispatchEvent(new Event('online'));
        });
        await advance(0);
      } else if (trigger === 'probe') await advance(30_000);
      else await reconnectStream();
      expect(live.getSnapshot().unavailableLinkedId).toBeNull();
      expect(live.getSnapshot().feedEvents[0]).toEqual(alert);
      expect(live.getFeedCheckpoint()).toBe('new-0');
      await reconnectStream();
      expect(feed.mock.calls.filter(([query]) => query?.event_id === eventId)).toHaveLength(2);
    });

    it.each(['failed', 'missing'])('handles network return before a %s notification lookup settles', async outcome => {
      const pending = deferred<DeskFeedPage>();
      const { feed, live } = renderStream(true, mocks => {
        mocks.feed.mockResolvedValueOnce(recent)
          .mockImplementationOnce(async () => {
            const page = await pending.promise;
            if (outcome === 'failed') throw new TypeError('previous connection ended');
            return page;
          })
          .mockResolvedValueOnce({ items: [alert], next_cursor: null });
      });
      await openStream();
      act(() => {
        window.dispatchEvent(new Event('online'));
        window.dispatchEvent(new Event('online'));
      });
      expect(feed).toHaveBeenCalledTimes(2);
      await act(async () => pending.resolve({ items: [], next_cursor: null }));
      expect(feed).toHaveBeenCalledTimes(outcome === 'failed' ? 3 : 2);
      expect(live.getSnapshot().unavailableLinkedId).toBe(outcome === 'failed' ? null : eventId);
      if (outcome === 'failed') expect(live.getSnapshot().feedEvents[0]).toEqual(alert);
    });

    it('never restarts an obsolete or forbidden link on reconnect', async () => {
      const { hook, feed } = renderStream(true, mocks => {
        mocks.feed.mockResolvedValueOnce(recent).mockRejectedValueOnce(new DeskApiError('Gateway', 503, null))
          .mockRejectedValueOnce(new DeskApiError('Forbidden', 403, null)).mockResolvedValue(recent);
      });
      await openStream();
      hook.rerender({ enabled: true, visit: { id: 'new', key: 'next' } });
      await advance(0);
      await reconnectStream();
      act(() => window.dispatchEvent(new Event('online')));
      expect(feed.mock.calls.flatMap(([query]) => query?.event_id ?? [])).toEqual([eventId, 'new']);
    });

    it('cannot revive a failed notification after an identity change', async () => {
      const { feed } = renderStream(true, mocks => {
        mocks.feed.mockResolvedValueOnce(recent).mockRejectedValueOnce(new TypeError('offline'));
      });
      await openStream();
      act(() => {
        window.dispatchEvent(new Event(AUTH_IDENTITY_CHANGED_EVENT));
        window.dispatchEvent(new Event('online'));
        setVisibility('visible');
      });
      await advance(FEED_RECONNECT_MAX_MS);
      expect(feed).toHaveBeenCalledTimes(2);
    });

    it('discards a late lookup after an account switch', async () => {
      const request = deferred<DeskFeedPage>();
      const { feed, live } = renderStream(true, (mocks) => {
        mocks.feed.mockResolvedValueOnce(recent).mockImplementationOnce(() => request.promise);
      }, deskLiveStore);
      await openStream();
      expect(feed).toHaveBeenCalledTimes(2);

      act(() => { window.dispatchEvent(new Event(AUTH_IDENTITY_CHANGED_EVENT)); });
      request.resolve({ items: [alert], next_cursor: null });
      await advance(0);
      expect(live.getSnapshot().feedEvents).toEqual([]);
      expect(live.getSnapshot().unavailableLinkedId).toBeNull();
    });
  });

  it('reads every page that a gap missed, back to the newest event it already holds', async () => {
    const known = feedEvents('known', 1, 200);
    const pages: DeskFeedPage[] = [
      { items: feedEvents('a', 50, 0), next_cursor: 'cursor-1' },
      { items: feedEvents('b', 50, 50), next_cursor: 'cursor-2' },
      { items: [...feedEvents('c', 10, 100), ...known], next_cursor: 'cursor-3' },
    ];
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (!query?.before) return pages[0];
        return query.before === 'cursor-1' ? pages[1] : pages[2];
      });
    });
    act(() => {
      live.addFeedEvents(known);
      live.setFeedCheckpoint('known-0');
    });
    await openStream();

    expect(feed.mock.calls.map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
      { limit: 50, before: 'cursor-2' },
    ]);
    expect(live.getSnapshot().feedEvents).toHaveLength(111);
  });

  it('reads back to the streamed events after a failed first snapshot, so a gap longer than a page is kept', async () => {
    const streamed = feedEvents('streamed', 1, 200);
    const newestPage: DeskFeedPage = { items: feedEvents('a', 50, 0), next_cursor: 'cursor-1' };
    const olderPage: DeskFeedPage = { items: [...feedEvents('b', 20, 50), ...streamed], next_cursor: 'cursor-2' };
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (mocks.feed.mock.calls.length === 1) throw new TypeError('offline');
        return query?.before === 'cursor-1' ? olderPage : newestPage;
      });
    });
    await openStream();
    expect(live.isFeedInitialized()).toBe(false);

    // The stream delivers an event and drops before the snapshot runs again;
    // 70 events then happen before it opens again.
    act(() => FakeEventSource.latest().emit('proactive_card', { event: streamed[0] }));
    await reconnectStream();

    expect(feed.mock.calls.map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);
    expect(live.getSnapshot().feedEvents).toHaveLength(71);
    expect(live.getFeedCheckpoint()).toBe('a-0');
  });

  it('reads to the last page after a failed first snapshot when the stream closed before it delivered an event', async () => {
    // 70 events happen while the stream is down. Newest first, events 1 to 50
    // are on the newest page and events 51 to 70 on the page before it.
    const missed = feedEvents('missed', 70);
    const newestPage: DeskFeedPage = { items: missed.slice(0, 50), next_cursor: 'cursor-1' };
    const olderPage: DeskFeedPage = { items: missed.slice(50), next_cursor: null };
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (mocks.feed.mock.calls.length === 1) throw new TypeError('offline');
        return query?.before === 'cursor-1' ? olderPage : newestPage;
      });
    });
    await openStream();
    expect(live.isFeedInitialized()).toBe(false);

    // The stream drops before it delivers an event, so nothing marks where the gap starts.
    await reconnectStream();

    expect(feed.mock.calls.map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);
    expect(live.getSnapshot().feedEvents.map((event) => event.id)).toEqual(missed.map((event) => event.id).reverse());
    expect(live.getFeedCheckpoint()).toBe('missed-0');
  });

  it('does not let an event streamed after an unmarked gap end the read before the last page', async () => {
    const afterGap = feedEvents('after-gap', 1, 0);
    const missed = feedEvents('missed', 70, 10);
    const newestPage: DeskFeedPage = { items: [...afterGap, ...missed.slice(0, 49)], next_cursor: 'cursor-1' };
    const olderPage: DeskFeedPage = { items: missed.slice(49), next_cursor: null };
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        // The first snapshot fails, and so does the first read after the gap.
        if (mocks.feed.mock.calls.length <= 2) throw new TypeError('offline');
        return query?.before === 'cursor-1' ? olderPage : newestPage;
      });
    });
    await openStream();
    await reconnectStream();
    expect(feed).toHaveBeenCalledTimes(2);

    // This event is newer than the gap, so the read after the delay still goes to the last page.
    act(() => FakeEventSource.latest().emit('proactive_card', { event: afterGap[0] }));
    await advance(FEED_SYNC_RETRY_MS);

    expect(feed.mock.calls.slice(2).map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);
    expect(live.getSnapshot().feedEvents).toHaveLength(71);
    expect(live.getFeedCheckpoint()).toBe('after-gap-0');
  });

  it('reads to the last page when the drawer closed after a failed first snapshot and before the stream delivered an event', async () => {
    // 70 events happen while the drawer is closed. Newest first, events 1 to
    // 50 are on the newest page and events 51 to 70 on the page before it.
    const missed = feedEvents('missed', 70);
    const newestPage: DeskFeedPage = { items: missed.slice(0, 50), next_cursor: 'cursor-1' };
    const olderPage: DeskFeedPage = { items: missed.slice(50), next_cursor: null };
    const mocks = fakeApi();
    mocks.feed.mockImplementation(async (query) => {
      if (mocks.feed.mock.calls.length === 1) throw new TypeError('offline');
      return query?.before === 'cursor-1' ? olderPage : newestPage;
    });
    const live = createDeskLiveStore();
    const ladderStatus = createLadderStatusStore();
    const mountStream = () => renderHook(() => useDeskFeedStream({
      api: mocks.api,
      enabled: true,
      live,
      ladderStatus,
      createEventSource,
    }));

    const drawer = mountStream();
    await openStream();
    expect(live.isFeedInitialized()).toBe(false);

    // The drawer closes before the stream delivers an event, and opens again later.
    drawer.unmount();
    mountStream();
    await openStream();

    expect(mocks.feed.mock.calls.map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);
    expect(live.getSnapshot().feedEvents.map((event) => event.id)).toEqual(missed.map((event) => event.id).reverse());
    expect(live.getFeedCheckpoint()).toBe('missed-0');
  });

  it('reads to the last page when the drawer closed after the token request and the read without a stream failed', async () => {
    // 70 events happen while the drawer is closed. Newest first, events 1 to
    // 50 are on the newest page and events 51 to 70 on the page before it.
    const missed = feedEvents('missed', 70);
    const newestPage: DeskFeedPage = { items: missed.slice(0, 50), next_cursor: 'cursor-1' };
    const olderPage: DeskFeedPage = { items: missed.slice(50), next_cursor: null };
    const mocks = fakeApi();
    mocks.streamToken.mockRejectedValueOnce(new TypeError('offline'));
    mocks.feed.mockImplementation(async (query) => {
      if (mocks.feed.mock.calls.length === 1) throw new TypeError('offline');
      return query?.before === 'cursor-1' ? olderPage : newestPage;
    });
    const live = createDeskLiveStore();
    const ladderStatus = createLadderStatusStore();
    const mountStream = () => renderHook(() => useDeskFeedStream({
      api: mocks.api,
      enabled: true,
      live,
      ladderStatus,
      createEventSource,
    }));

    const drawer = mountStream();
    await advance(0);
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(mocks.feed).toHaveBeenCalledTimes(1);
    expect(live.isFeedInitialized()).toBe(false);

    // The drawer closes before the stream ever opened, and opens again later.
    drawer.unmount();
    expect(live.getFeedGapBeforeFirstRead()).toEqual({ oldestStreamed: undefined });
    mountStream();
    await openStream();

    expect(mocks.feed.mock.calls.map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);
    expect(live.getSnapshot().feedEvents.map((event) => event.id)).toEqual(missed.map((event) => event.id).reverse());
    expect(live.getFeedCheckpoint()).toBe('missed-0');
  });

  it('does not end a first snapshot at the newest page when the stream drops while it is on its way', async () => {
    // Newest first, events 1 to 50 are on the newest page and events 51 to 70 on the page before it.
    const missed = feedEvents('missed', 70);
    const newestPage = deferred<DeskFeedPage>();
    const olderPage = deferred<DeskFeedPage>();
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation((query) => (
        query?.before === 'cursor-1' ? olderPage.promise : newestPage.promise
      ));
    });
    await openStream();
    expect(feed).toHaveBeenCalledTimes(1);
    expect(live.getFeedGapBeforeFirstRead()).toBeNull();

    // The stream drops before it delivers a card, while the first snapshot is on its way.
    act(() => FakeEventSource.latest().fail());
    expect(live.getFeedGapBeforeFirstRead()).toEqual({ oldestStreamed: undefined });
    await act(async () => newestPage.resolve({ items: missed.slice(0, 50), next_cursor: 'cursor-1' }));

    // The newest page does not complete the read, so the gap mark stays until the last page.
    expect(live.isFeedInitialized()).toBe(false);
    expect(live.getFeedGapBeforeFirstRead()).toEqual({ oldestStreamed: undefined });
    expect(live.getSnapshot().earlierFeed).toBeUndefined();
    expect(feed.mock.calls.map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);

    await act(async () => olderPage.resolve({ items: missed.slice(50), next_cursor: null }));

    expect(live.getSnapshot().feedEvents.map((event) => event.id)).toEqual(missed.map((event) => event.id).reverse());
    expect(live.getFeedCheckpoint()).toBe('missed-0');
    expect(live.getFeedGapBeforeFirstRead()).toBeNull();
  });

  it('marks no feed gap in the store when the user signs out before the first complete snapshot', async () => {
    const { live } = renderStream(true, (mocks) => {
      mocks.feed.mockRejectedValue(new TypeError('offline'));
    });
    await openStream();

    // The store forgets this user's feed on sign-out, so the next user starts without a gap.
    act(() => {
      window.dispatchEvent(new Event('verdaxis:auth-logout'));
    });

    expect(live.getFeedGapBeforeFirstRead()).toBeNull();
  });

  it('stops reading pages at the last page of the feed', async () => {
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed
        .mockResolvedValueOnce({ items: feedEvents('a', 50), next_cursor: 'cursor-1' })
        .mockResolvedValueOnce({ items: feedEvents('b', 7, 50), next_cursor: null });
    });
    act(() => {
      live.addFeedEvents(feedEvents('unlisted', 1, 900));
      live.setFeedCheckpoint('unlisted-0');
    });
    await openStream();

    expect(feed).toHaveBeenCalledTimes(2);
    expect(live.getSnapshot().feedEvents).toHaveLength(58);
  });

  it('refreshes the proposals, the mandates and the shown ladders after a gap', async () => {
    const { live, ladderStatus, listProposals } = renderStream();
    ladderStatus.track('ladder-1', ladderProposal().rows);
    await openStream();
    // The first open also reads them: the Desk was closed, so the stream did not report their changes.
    expect(live.getSnapshot().revisions).toEqual({ proposals: 1, mandates: 1 });
    listProposals.mockClear();
    listProposals.mockResolvedValue([
      { ...proposalRow('ladder-row-2'), ladder_group_id: 'ladder-1', status: 'confirmed' },
    ]);

    await reconnectStream();

    expect(live.getSnapshot().revisions).toEqual({ proposals: 2, mandates: 2 });
    // The newest page misses the ladder's other pending rows, so the ladder is also read by its group.
    expect(listProposals.mock.calls.map(([query]) => query)).toEqual([
      { limit: 200 },
      { ladder_group_id: 'ladder-1', limit: 200 },
    ]);
    expect(ladderStatus.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['pending', 'confirmed', 'pending']);
    expect(live.getSnapshot().proposals.get('ladder-row-2')?.status).toBe('confirmed');
  });

  it('refreshes the proposals and the mandates when a hidden tab is visible again', async () => {
    const { live, listProposals } = renderStream();
    await advance(0);
    act(() => FakeEventSource.latest().open());

    act(() => setVisibility('hidden'));
    act(() => setVisibility('visible'));
    await openStream();

    // One refresh for each open: the first and the one after the hidden tab.
    expect(live.getSnapshot().revisions).toEqual({ proposals: 2, mandates: 2 });
    expect(listProposals).toHaveBeenCalledTimes(2);
  });

  it('reads the shown ladders again when an order receipt arrives', async () => {
    const { ladderStatus, listProposals } = renderStream(true, (mocks) => {
      mocks.listProposals.mockResolvedValue([
        { ...proposalRow('ladder-row-1'), ladder_group_id: 'ladder-1', status: 'confirmed' },
        { ...proposalRow('ladder-row-2'), ladder_group_id: 'ladder-1' },
        { ...proposalRow('ladder-row-3'), ladder_group_id: 'ladder-1' },
      ]);
    });
    ladderStatus.track('ladder-1', ladderProposal().rows);
    await advance(0);
    const source = FakeEventSource.latest();
    act(() => source.open());

    await advance(0);
    listProposals.mockClear();
    act(() => source.emit('execution_receipt', { event: deskEvent({ id: 'receipt-1', kind: 'system_event' }) }));
    await advance(0);

    expect(listProposals).toHaveBeenCalledTimes(1);
    expect(ladderStatus.get('ladder-1')?.rows[0].status).toBe('confirmed');
  });

  it('records the newest event of a complete snapshot as the recovery checkpoint', async () => {
    const { live } = renderStream(true, (mocks) => {
      mocks.feed.mockResolvedValue({ items: feedEvents('new', 3), next_cursor: 'cursor-1' });
    });
    await openStream();

    expect(live.getFeedCheckpoint()).toBe('new-0');
  });

  it('records the event with the highest seq as the checkpoint, also when a late commit has an older time', async () => {
    // The late event committed last, so it has the highest seq, but its transaction started first.
    const late = { ...feedEvents('late', 1, -1)[0], created_at: '2026-12-03T11:00:00.000Z' };
    const { live } = renderStream(true, (mocks) => {
      mocks.feed.mockResolvedValue({ items: [late, ...feedEvents('new', 2)], next_cursor: null });
    });
    await openStream();

    expect(live.getFeedCheckpoint()).toBe('late-0');
  });

  it('reads past a late commit whose time is older than the checkpoint, back to the checkpoint', async () => {
    const { anchor, newestPage, olderPage } = lateCommitGap();
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (mocks.feed.mock.calls.length === 1) return { items: [anchor], next_cursor: null };
        return query?.before === 'cursor-1' ? olderPage : newestPage;
      });
    });
    await openStream();
    expect(live.getFeedCheckpoint()).toBe('anchor-0');

    await reconnectStream();

    expect(feed.mock.calls.slice(1).map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);
    expect(live.getSnapshot().feedEvents).toHaveLength(70);
    expect(live.getFeedCheckpoint()).toBe('newer-0');
  });

  it('does not let a late commit with an older time than the streamed event end the read early', async () => {
    const { anchor, newestPage, olderPage } = lateCommitGap();
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (mocks.feed.mock.calls.length === 1) throw new TypeError('offline');
        return query?.before === 'cursor-1' ? olderPage : newestPage;
      });
    });
    await openStream();
    expect(live.isFeedInitialized()).toBe(false);

    // The stream delivers the anchor and drops before the snapshot runs again.
    act(() => FakeEventSource.latest().emit('proactive_card', { event: anchor }));
    await reconnectStream();

    // The late event is newer than the anchor in the feed thread, so the
    // newest page does not reach the anchor and the 19 events before it are read.
    expect(feed.mock.calls.map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);
    const eventIds = live.getSnapshot().feedEvents.map((event) => event.id);
    expect(eventIds).toHaveLength(70);
    // Oldest first in the thread's seq order: the anchor, the 19 events between, then the late event.
    expect(eventIds.indexOf('late-0')).toBe(20);
    expect(live.getFeedCheckpoint()).toBe('newer-0');
    expect(live.getSnapshot().earlierFeed?.before).toBe('cursor-2');
  });

  it('keeps the checkpoint when a recovery fails part way, so the next one reads every missed event', async () => {
    const known = feedEvents('known', 1, 200);
    // 80 events happened during the gap: 50 on the first page, 30 on the second.
    const missedFirst = feedEvents('missed', 50, 0);
    const missedSecond = feedEvents('older-missed', 30, 50);
    let recoveryPageTwoFails = true;
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (mocks.feed.mock.calls.length === 1) return { items: known, next_cursor: null };
        if (!query?.before) return { items: missedFirst, next_cursor: 'cursor-1' };
        if (recoveryPageTwoFails) throw new TypeError('offline');
        return { items: [...missedSecond, ...known], next_cursor: 'cursor-2' };
      });
    });
    await openStream();
    expect(live.getFeedCheckpoint()).toBe('known-0');

    // The first recovery reads page 1, then page 2 fails.
    await reconnectStream();
    expect(live.getSnapshot().feedEvents).toHaveLength(51);
    expect(live.getFeedCheckpoint()).toBe('known-0');

    // The next recovery goes past page 1, although the store already holds its events.
    recoveryPageTwoFails = false;
    await reconnectStream();

    expect(feed.mock.calls.slice(-2).map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);
    expect(live.getSnapshot().feedEvents).toHaveLength(81);
    expect(live.getFeedCheckpoint()).toBe('missed-0');
  });

  it('reads every page after an empty first snapshot, because the empty feed is the checkpoint', async () => {
    const missedFirst = feedEvents('missed', 50, 0);
    const missedSecond = feedEvents('older-missed', 1, 50);
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (mocks.feed.mock.calls.length === 1) return { items: [], next_cursor: null };
        if (!query?.before) return { items: missedFirst, next_cursor: 'cursor-1' };
        return { items: missedSecond, next_cursor: null };
      });
    });
    await openStream();
    expect(live.getSnapshot().feedEvents).toHaveLength(0);

    // 51 events happen while the stream is down.
    await reconnectStream();

    expect(feed.mock.calls.slice(1).map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);
    expect(live.getSnapshot().feedEvents).toHaveLength(51);
    expect(live.getFeedCheckpoint()).toBe('missed-0');
  });

  it('keeps the checkpoint when the page limit ends a recovery that has not reached it', async () => {
    const known = feedEvents('known', 1, 2000);
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (mocks.feed.mock.calls.length === 1) return { items: known, next_cursor: null };
        // Every page is full and has an older page after it: the gap is longer than the limit.
        const page = query?.before ? Number(query.before.replace('cursor-', '')) : 0;
        return { items: feedEvents(`page-${page}`, 50, page * 50), next_cursor: `cursor-${page + 1}` };
      });
    });
    await openStream();
    expect(live.getFeedCheckpoint()).toBe('known-0');

    await reconnectStream();

    expect(feed).toHaveBeenCalledTimes(1 + FEED_SYNC_MAX_PAGES);
    expect(live.getFeedCheckpoint()).toBe('known-0');
  });

  it('continues a recovery that the page limit ended until it reaches the checkpoint', async () => {
    const known = feedEvents('known', 1, 2000);
    // 501 events happened during the gap: ten full pages, then one event and the checkpoint on page 11.
    const pageAt = (page: number): DeskFeedPage => (page < FEED_SYNC_MAX_PAGES
      ? { items: feedEvents(`page-${page}`, 50, page * 50), next_cursor: `cursor-${page + 1}` }
      : { items: [...feedEvents(`page-${page}`, 1, page * 50), ...known], next_cursor: `cursor-${page + 1}` });
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (mocks.feed.mock.calls.length === 1) return { items: known, next_cursor: null };
        return pageAt(query?.before ? Number(query.before.replace('cursor-', '')) : 0);
      });
    });
    await openStream();

    await reconnectStream();
    expect(feed).toHaveBeenCalledTimes(1 + FEED_SYNC_MAX_PAGES);
    const eventIds = () => live.getSnapshot().feedEvents.map((event) => event.id);
    expect(eventIds()).not.toContain('page-10-0');
    expect(live.getFeedCheckpoint()).toBe('known-0');

    // The next pass starts from the cursor where the page limit stopped, not from the newest page.
    await advance(FEED_SYNC_CONTINUE_MS);

    expect(feed.mock.calls.at(-1)?.[0]).toEqual({ limit: 50, before: `cursor-${FEED_SYNC_MAX_PAGES}` });
    expect(feed).toHaveBeenCalledTimes(2 + FEED_SYNC_MAX_PAGES);
    expect(eventIds()).toContain('page-10-0');
    expect(live.getSnapshot().feedEvents).toHaveLength(502);
    // The whole gap is read, so the checkpoint moves to the newest event of the first pass.
    expect(live.getFeedCheckpoint()).toBe('page-0-0');
  });

  it('runs one feed read at a time, so a late empty snapshot does not cut a recovery to one page', async () => {
    const snapshot = deferred<DeskFeedPage>();
    const missedFirst = feedEvents('missed', 50, 0);
    const missedSecond = feedEvents('older-missed', 1, 50);
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (mocks.feed.mock.calls.length === 1) return snapshot.promise;
        if (!query?.before) return { items: missedFirst, next_cursor: 'cursor-1' };
        return { items: missedSecond, next_cursor: null };
      });
    });
    await openStream();
    expect(feed).toHaveBeenCalledTimes(1);

    // The stream drops and opens again while the first snapshot is still on its way.
    await reconnectStream();
    expect(feed).toHaveBeenCalledTimes(1);

    // The server read an empty feed for the first snapshot; 51 events came after it.
    await act(async () => {
      snapshot.resolve({ items: [], next_cursor: null });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(feed.mock.calls.map(([query]) => query)).toEqual([
      { limit: 50 },
      { limit: 50 },
      { limit: 50, before: 'cursor-1' },
    ]);
    expect(live.getSnapshot().feedEvents).toHaveLength(51);
    expect(live.getFeedCheckpoint()).toBe('missed-0');
  });

  it('reads a failed recovery again after a short delay while the stream stays open', async () => {
    const known = feedEvents('known', 1, 200);
    const missedFirst = feedEvents('missed', 50, 0);
    const missedSecond = feedEvents('older-missed', 30, 50);
    let pageTwoFails = true;
    const { feed, live } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async (query) => {
        if (mocks.feed.mock.calls.length === 1) return { items: known, next_cursor: null };
        if (!query?.before) return { items: missedFirst, next_cursor: 'cursor-1' };
        if (pageTwoFails) {
          pageTwoFails = false;
          throw new TypeError('offline');
        }
        return { items: [...missedSecond, ...known], next_cursor: 'cursor-2' };
      });
    });
    await openStream();

    await reconnectStream();
    expect(feed).toHaveBeenCalledTimes(3);
    expect(live.getFeedCheckpoint()).toBe('known-0');

    // The stream stays open; the recovery runs again on its own.
    await advance(FEED_SYNC_RETRY_MS - 1);
    expect(feed).toHaveBeenCalledTimes(3);
    await advance(1);

    expect(feed).toHaveBeenCalledTimes(5);
    expect(live.getSnapshot().feedEvents).toHaveLength(81);
    expect(live.getFeedCheckpoint()).toBe('missed-0');
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('does not run a delayed recovery after the stream unmounts', async () => {
    const { feed, hook } = renderStream(true, (mocks) => {
      mocks.feed.mockImplementation(async () => {
        if (mocks.feed.mock.calls.length === 1) return { items: feedEvents('known', 1), next_cursor: null };
        throw new TypeError('offline');
      });
    });
    await openStream();
    await reconnectStream();
    expect(feed).toHaveBeenCalledTimes(2);

    hook.unmount();
    await advance(FEED_SYNC_RETRY_MS * 10);

    expect(feed).toHaveBeenCalledTimes(2);
  });

  it('updates a single-order card when the drawer closes and opens again after a confirmation elsewhere', async () => {
    const card = orderProposal({ proposal_id: 'proposal-1', artifact_id: 'artifact-single' });
    const thread = [deskEvent({ id: 'event-1', artifacts: [card] })];
    const mocks = fakeApi();
    const ladderStatus = createLadderStatusStore();
    const mountStream = () => renderHook(() => useDeskFeedStream({
      api: mocks.api,
      enabled: true,
      live: deskLiveStore,
      ladderStatus,
      createEventSource,
    }));
    try {
      const drawer = mountStream();
      const view = render(
        <DeskActionsProvider value={deskActions()}>
          <DeskFeed events={thread} sending={false} />
        </DeskActionsProvider>,
      );
      await openStream();
      const badge = () => view.getByTestId('artifact-order-proposal').textContent;
      expect(badge()).toContain('Awaiting review');

      // The drawer closes; the user confirms the proposal on another device.
      drawer.unmount();
      mocks.listProposals.mockResolvedValue([{ ...proposalRow('proposal-1'), status: 'confirmed', order_id: 'order-7' }]);

      // The drawer opens again.
      mountStream();
      await openStream();

      expect(badge()).toContain('Confirmed');
    } finally {
      deskLiveStore.clear();
    }
  });

  it('reads a shown single order by its ID when the newest page of proposals misses it', async () => {
    const card = orderProposal({ proposal_id: 'proposal-old', artifact_id: 'artifact-old' });
    const thread = [deskEvent({ id: 'event-1', artifacts: [card] })];
    const lookup = deferred<DeskProposal>();
    const { getProposal } = renderStream(true, (mocks) => {
      // The newest page holds 200 newer proposals and not this one.
      mocks.listProposals.mockResolvedValue(Array.from({ length: 200 }, (_, index) => proposalRow(`newer-${index}`)));
      mocks.getProposal.mockImplementation(() => lookup.promise);
    }, deskLiveStore);
    try {
      const view = render(
        <DeskActionsProvider value={deskActions()}>
          <DeskFeed events={thread} sending={false} />
        </DeskActionsProvider>,
      );
      const source = await openStream();
      // A receipt reads the proposals again while the lookup is on its way: one lookup is enough.
      act(() => source.emit('execution_receipt', { event: deskEvent({ id: 'receipt-1', kind: 'system_event' }) }));
      await advance(0);
      expect(getProposal.mock.calls).toEqual([['proposal-old']]);

      await act(async () => {
        lookup.resolve({ ...proposalRow('proposal-old'), status: 'confirmed', order_id: 'order-9' });
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(view.getByTestId('artifact-order-proposal').textContent).toContain('Confirmed');
    } finally {
      deskLiveStore.clear();
    }
  });

  it('reads an older single order by its ID when its card mounts after the proposals were read', async () => {
    const card = orderProposal({ proposal_id: 'proposal-old', artifact_id: 'artifact-old' });
    const thread = [deskEvent({ id: 'event-1', artifacts: [card] })];
    const { getProposal } = renderStream(true, (mocks) => {
      // The newest page holds 200 newer proposals and not this one.
      mocks.listProposals.mockResolvedValue(Array.from({ length: 200 }, (_, index) => proposalRow(`newer-${index}`)));
      mocks.getProposal.mockResolvedValue({ ...proposalRow('proposal-old'), status: 'confirmed', order_id: 'order-3' });
    }, deskLiveStore);
    try {
      // The drawer opens again and reads the proposals before the thread shows the card.
      await openStream();
      expect(getProposal).not.toHaveBeenCalled();

      const view = render(
        <DeskActionsProvider value={deskActions()}>
          <DeskFeed events={thread} sending={false} />
        </DeskActionsProvider>,
      );
      await advance(0);

      expect(getProposal.mock.calls).toEqual([['proposal-old']]);
      expect(view.getByTestId('artifact-order-proposal').textContent).toContain('Confirmed');
    } finally {
      deskLiveStore.clear();
    }
  });

  it('does not read a newly shown single order by its ID when the newest page listed it', async () => {
    const { live, getProposal } = renderStream(true, (mocks) => {
      mocks.listProposals.mockResolvedValue([proposalRow('proposal-1')]);
    });
    await openStream();

    act(() => {
      live.watchProposal('proposal-1');
    });
    await advance(0);

    expect(getProposal).not.toHaveBeenCalled();
  });

  it('reads every shown older single order in turn when there are more than the lookup limit', async () => {
    const live = createDeskLiveStore();
    const watched = Array.from({ length: PROPOSAL_LOOKUP_LIMIT + 1 }, (_, index) => `old-${index}`);
    for (const proposalId of watched) live.watchProposal(proposalId);
    const { getProposal } = renderStream(true, undefined, live);
    const source = await openStream();
    expect(getProposal).toHaveBeenCalledTimes(PROPOSAL_LOOKUP_LIMIT);
    expect(getProposal).not.toHaveBeenCalledWith(`old-${PROPOSAL_LOOKUP_LIMIT}`);

    // The next refresh reads first the order that the limit left out.
    act(() => source.emit('execution_receipt', { event: deskEvent({ id: 'receipt-1', kind: 'system_event' }) }));
    await advance(0);

    expect(getProposal).toHaveBeenCalledWith(`old-${PROPOSAL_LOOKUP_LIMIT}`);
    expect(getProposal).toHaveBeenCalledTimes(PROPOSAL_LOOKUP_LIMIT * 2);
  });

  it('uses the page of the newest refresh for a card that mounts later, also when an older refresh answers last', async () => {
    const firstList = deferred<DeskProposal[]>();
    const secondList = deferred<DeskProposal[]>();
    const { live, getProposal } = renderStream(true, (mocks) => {
      mocks.listProposals
        .mockImplementationOnce(() => firstList.promise)
        .mockImplementationOnce(() => secondList.promise);
    });
    await advance(0);
    const source = FakeEventSource.latest();
    act(() => source.open());
    act(() => source.emit('execution_receipt', { event: deskEvent({ id: 'receipt-1', kind: 'system_event' }) }));
    // The newest page no longer lists the order; the older page still does.
    await act(async () => {
      secondList.resolve([]);
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      firstList.resolve([proposalRow('proposal-old')]);
      await vi.advanceTimersByTimeAsync(0);
    });

    act(() => {
      live.watchProposal('proposal-old');
    });
    await advance(0);

    expect(getProposal.mock.calls).toEqual([['proposal-old']]);
  });

  it('reads by ID the cards that mount while the read of the proposals fails, and the cards after it', async () => {
    let failList: (error: Error) => void = () => {};
    const { live, getProposal } = renderStream(true, (mocks) => {
      mocks.listProposals.mockImplementationOnce(() => new Promise<DeskProposal[]>((_, reject) => {
        failList = reject;
      }));
    });
    await openStream();
    act(() => {
      live.watchProposal('proposal-during');
    });
    await advance(0);
    expect(getProposal).not.toHaveBeenCalled();

    await act(async () => {
      failList(new TypeError('offline'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getProposal.mock.calls).toEqual([['proposal-during']]);

    // The newest page is not known, so a card that mounts later is read by its ID too.
    act(() => {
      live.watchProposal('proposal-after');
    });
    await advance(0);
    expect(getProposal.mock.calls).toEqual([['proposal-during'], ['proposal-after']]);
  });

  it('reads the shown pending single orders by their ID, in turn, when the read of the proposals fails after the tab returns', async () => {
    const shown = Array.from({ length: PROPOSAL_LOOKUP_LIMIT + 5 }, (_, index) => `shown-${index}`);
    const { live, getProposal } = renderStream(true, (mocks) => {
      mocks.listProposals
        .mockResolvedValueOnce(shown.map(proposalRow))
        .mockRejectedValue(new TypeError('offline'));
    });
    act(() => {
      for (const proposalId of shown) live.watchProposal(proposalId);
    });
    await openStream();
    // The newest page lists every shown order, so none is read by its ID.
    expect(getProposal).not.toHaveBeenCalled();

    // The read of the page fails after the tab returns: the mounted cards are read by their ID.
    act(() => setVisibility('hidden'));
    act(() => setVisibility('visible'));
    await openStream();
    const firstRound = getProposal.mock.calls.map(([proposalId]) => proposalId);
    expect(firstRound).toEqual(shown.slice(0, PROPOSAL_LOOKUP_LIMIT));

    // The next failed read starts with the orders that the first one left out.
    act(() => setVisibility('hidden'));
    act(() => setVisibility('visible'));
    await openStream();
    const secondRound = getProposal.mock.calls.slice(PROPOSAL_LOOKUP_LIMIT).map(([proposalId]) => proposalId);
    expect(secondRound).toHaveLength(PROPOSAL_LOOKUP_LIMIT);
    expect(secondRound.slice(0, 5)).toEqual(shown.slice(PROPOSAL_LOOKUP_LIMIT));
  });

  it('keeps at most the lookup limit of reads by ID on their way when many cards mount at once', async () => {
    const settle = new Map<string, (proposal: DeskProposal) => void>();
    const { live, getProposal } = renderStream(true, (mocks) => {
      mocks.getProposal.mockImplementation((id: string) => new Promise<DeskProposal>((resolve) => {
        settle.set(id, resolve);
      }));
    });
    await openStream();

    const shown = Array.from({ length: PROPOSAL_LOOKUP_LIMIT + 5 }, (_, index) => `old-${index}`);
    act(() => {
      for (const proposalId of shown) live.watchProposal(proposalId);
    });
    await advance(0);
    expect(getProposal).toHaveBeenCalledTimes(PROPOSAL_LOOKUP_LIMIT);

    // Each read that ends lets one waiting read start.
    await act(async () => {
      settle.get('old-0')?.({ ...proposalRow('old-0'), status: 'confirmed' });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(getProposal).toHaveBeenCalledTimes(PROPOSAL_LOOKUP_LIMIT + 1);
    expect(getProposal).toHaveBeenLastCalledWith(`old-${PROPOSAL_LOOKUP_LIMIT}`);

    for (let round = 0; round < 2; round += 1) {
      await act(async () => {
        for (const [proposalId, resolve] of settle) resolve({ ...proposalRow(proposalId), status: 'confirmed' });
        await vi.advanceTimersByTimeAsync(0);
      });
    }
    expect(getProposal.mock.calls.map(([proposalId]) => proposalId).sort()).toEqual([...shown].sort());
  });

  it('reads a single order again when a receipt arrives while its read by ID is on its way', async () => {
    const live = createDeskLiveStore();
    live.watchProposal('proposal-old');
    const firstLookup = deferred<DeskProposal>();
    const { getProposal } = renderStream(true, (mocks) => {
      mocks.listProposals.mockResolvedValue([]);
      mocks.getProposal
        .mockImplementationOnce(() => firstLookup.promise)
        .mockResolvedValueOnce({ ...proposalRow('proposal-old'), status: 'confirmed', order_id: 'order-5' });
    }, live);
    const source = await openStream();
    expect(getProposal).toHaveBeenCalledTimes(1);

    // The order is placed after the server read the first lookup, but before that lookup arrives.
    act(() => source.emit('execution_receipt', { event: deskEvent({ id: 'receipt-1', kind: 'system_event' }) }));
    await advance(0);
    expect(getProposal).toHaveBeenCalledTimes(1);
    await act(async () => {
      firstLookup.resolve(proposalRow('proposal-old'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(getProposal.mock.calls).toEqual([['proposal-old'], ['proposal-old']]);
    expect(live.getSnapshot().proposals.get('proposal-old')?.status).toBe('confirmed');
  });

  it('does not read a single order by its ID when the newest page includes it', async () => {
    const card = orderProposal({ proposal_id: 'proposal-1', artifact_id: 'artifact-single' });
    const { getProposal } = renderStream(true, (mocks) => {
      mocks.listProposals.mockResolvedValue([proposalRow('proposal-1')]);
    }, deskLiveStore);
    try {
      render(
        <DeskActionsProvider value={deskActions()}>
          <DeskFeed events={[deskEvent({ id: 'event-1', artifacts: [card] })]} sending={false} />
        </DeskActionsProvider>,
      );
      await openStream();

      expect(getProposal).not.toHaveBeenCalled();
    } finally {
      deskLiveStore.clear();
    }
  });

  it('updates a single-order card in the thread when a hidden-tab gap hid its confirmation', async () => {
    const card = orderProposal({ proposal_id: 'proposal-1', artifact_id: 'artifact-single' });
    const thread = [deskEvent({ id: 'event-1', artifacts: [card] })];
    const { listProposals } = renderStream(true, (mocks) => {
      mocks.listProposals.mockResolvedValue([]);
    }, deskLiveStore);
    try {
      const view = render(
        <DeskActionsProvider value={deskActions()}>
          <DeskFeed events={thread} sending={false} />
        </DeskActionsProvider>,
      );
      await openStream();
      const badge = () => view.getByTestId('artifact-order-proposal').textContent;
      expect(badge()).toContain('Awaiting review');

      // The user confirms the proposal on another device while this tab is hidden.
      act(() => setVisibility('hidden'));
      listProposals.mockResolvedValue([{ ...proposalRow('proposal-1'), status: 'confirmed', order_id: 'order-7' }]);
      act(() => setVisibility('visible'));
      await openStream();

      expect(badge()).toContain('Confirmed');
      expect(badge()).not.toContain('Awaiting review');

      // A card mounted again, for example after the drawer closed and opened, keeps the status.
      view.unmount();
      const remounted = render(
        <DeskActionsProvider value={deskActions()}>
          <DeskFeed events={thread} sending={false} />
        </DeskActionsProvider>,
      );
      expect(remounted.getByTestId('artifact-order-proposal').textContent).toContain('Confirmed');
    } finally {
      deskLiveStore.clear();
    }
  });

  it('does not put a confirmed single order back to pending from a stale list', async () => {
    const { live, listProposals } = renderStream();
    await advance(0);
    const source = FakeEventSource.latest();
    act(() => source.open());
    act(() => source.emit('proposal_updated', { proposal: { ...proposalRow('proposal-1'), status: 'confirmed' } }));

    listProposals.mockResolvedValue([proposalRow('proposal-1')]);
    act(() => source.emit('execution_receipt', { event: deskEvent({ id: 'receipt-1', kind: 'system_event' }) }));
    await advance(0);

    expect(live.getSnapshot().proposals.get('proposal-1')?.status).toBe('confirmed');
  });

  it('reads an older shown ladder by its group when the newest page of proposals misses it', async () => {
    const { ladderStatus, listProposals } = renderStream(true, (mocks) => {
      mocks.listProposals.mockImplementation(async (query) => {
        // The newest page holds 200 newer proposals and none of this ladder's rows.
        if (!query?.ladder_group_id) {
          return Array.from({ length: 200 }, (_, index) => proposalRow(`newer-${index}`));
        }
        return ladderProposal().rows.map((row, index) => ({
          ...proposalRow(row.proposal_id),
          ladder_group_id: query.ladder_group_id,
          status: index === 1 ? 'confirmed' as const : 'pending' as const,
        }));
      });
    });
    ladderStatus.track('ladder-1', ladderProposal().rows);
    await openStream();
    listProposals.mockClear();

    act(() => setVisibility('hidden'));
    act(() => setVisibility('visible'));
    await openStream();

    expect(listProposals.mock.calls.map(([query]) => query)).toEqual([
      { limit: 200 },
      { ladder_group_id: 'ladder-1', limit: 200 },
    ]);
    expect(ladderStatus.get('ladder-1')?.rows.map((row) => row.status)).toEqual(['pending', 'confirmed', 'pending']);
  });

  it('does not read a shown ladder again when the newest page includes its pending rows', async () => {
    const { ladderStatus, listProposals } = renderStream(true, (mocks) => {
      mocks.listProposals.mockResolvedValue(ladderProposal().rows.map((row) => ({
        ...proposalRow(row.proposal_id),
        ladder_group_id: 'ladder-1',
      })));
    });
    ladderStatus.track('ladder-1', ladderProposal().rows);
    const source = await openStream();
    listProposals.mockClear();

    act(() => source.emit('execution_receipt', { event: deskEvent({ id: 'receipt-1', kind: 'system_event' }) }));
    await advance(0);

    expect(listProposals).toHaveBeenCalledTimes(1);
  });

  it('still reads the feed when the stream cannot open', async () => {
    const { feed } = renderStream(true, (mocks) => {
      mocks.streamToken.mockRejectedValue(new TypeError('offline'));
    });
    await advance(0);

    expect(FakeEventSource.instances).toHaveLength(0);
    expect(feed).toHaveBeenCalledTimes(1);
    await advance(3000);
    expect(feed).toHaveBeenCalledTimes(1);
  });

  it.each(['token', 'open'])('falls back to one snapshot when the stream stalls at %s', async stage => {
    const { feed, live, streamToken } = renderStream(true, mocks => {
      if (stage === 'token') mocks.streamToken.mockReturnValueOnce(deferred<string>().promise);
      mocks.feed.mockResolvedValue({ items: feedEvents('recent', 1), next_cursor: 'more' });
    });
    await advance(10_000);
    expect(feed).toHaveBeenCalledTimes(1);
    expect(live.getSnapshot().earlierFeed?.before).toBe('more');
    if (stage === 'token') expect(streamToken.mock.calls[0][0]?.aborted).toBe(true);
    else expect(FakeEventSource.latest().closed).toBe(true);
    await openStream(reconnectDelay(0));
    expect(feed).toHaveBeenCalledTimes(2);
    expect(live.getSnapshot().feedEvents).toHaveLength(1);
  });

  it.each([false, true])('finishes a limited HTTP recovery without a stream, hidden mid-read = %s', async hide => {
    const live = createDeskLiveStore();
    live.recordFeedGapBeforeFirstRead();
    const { feed } = renderStream(true, mocks => {
      mocks.streamToken.mockRejectedValue(new TypeError('stream unavailable'));
      mocks.feed.mockImplementation(async query => {
        const page = Number(query?.before ?? 0);
        return page < FEED_SYNC_MAX_PAGES
          ? { items: feedEvents('p' + page, 50, page * 50), next_cursor: String(page + 1) }
          : { items: feedEvents('old', 1, page * 50), next_cursor: null };
      });
    }, live);
    await advance(0);
    expect(feed).toHaveBeenCalledTimes(FEED_SYNC_MAX_PAGES);
    if (hide) {
      act(() => setVisibility('hidden'));
      await advance(2 * FEED_SYNC_CONTINUE_MS);
      expect(feed).toHaveBeenCalledTimes(FEED_SYNC_MAX_PAGES);
      act(() => setVisibility('visible'));
    }
    await advance(FEED_SYNC_CONTINUE_MS);
    expect(live.getSnapshot().feedEvents).toHaveLength(501);
    expect(live.getFeedCheckpoint()).toBe('p0-0');
    expect(feed).toHaveBeenCalledTimes(FEED_SYNC_MAX_PAGES + 1);
  });

  it('parks an in-flight HTTP recovery at the next page until the tab is visible', async () => {
    const live = createDeskLiveStore();
    live.recordFeedGapBeforeFirstRead();
    const first = deferred<DeskFeedPage>();
    const { feed } = renderStream(true, mocks => {
      mocks.streamToken.mockRejectedValue(new TypeError('unavailable'));
      mocks.feed.mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce({ items: feedEvents('last', 1, 50), next_cursor: null });
    }, live);
    await advance(0);
    act(() => setVisibility('hidden'));
    first.resolve({ items: feedEvents('first', 50), next_cursor: 'next' });
    await advance(10_000);
    expect(feed).toHaveBeenCalledTimes(1);
    act(() => setVisibility('visible'));
    await advance(FEED_SYNC_CONTINUE_MS);
    expect(feed.mock.calls[1][0]).toEqual({ limit: 50, before: 'next' });
    expect(live.getSnapshot().feedEvents).toHaveLength(51);
  });

  it('caps the HTTP retry count independently of failed stream attempts', async () => {
    const { feed } = renderStream(true, mocks => {
      mocks.streamToken.mockRejectedValue(new TypeError('offline'));
      mocks.feed.mockRejectedValue(new TypeError('offline'));
    });
    await advance(2 * FEED_RECONNECT_MAX_MS);
    expect(feed).toHaveBeenCalledTimes(1 + FEED_SYNC_MAX_RETRIES);
  });

  it('applies live proactive cards, receipts and proposal updates', async () => {
    const { live, ladderStatus } = renderStream();
    await advance(0);
    const source = FakeEventSource.latest();
    act(() => source.open());
    ladderStatus.beginConfirm('ladder-1', ladderProposal().rows)?.finish({
      rows: ladderProposal().rows,
      statusUnknown: false,
    });

    act(() => source.emit('proactive_card', {
      event: proactiveEvent({ artifacts: [orderProposal(), mandateProposal()] }),
    }));
    expect(live.getSnapshot().feedEvents.map((event) => event.id)).toEqual(['proactive-1']);
    // The open counts once, the card once more.
    expect(live.getSnapshot().revisions).toEqual({ proposals: 2, mandates: 2 });

    const receipt = deskEvent({ id: 'receipt-1', kind: 'system_event', created_at: '2026-12-03T01:00:00Z' });
    act(() => source.emit('execution_receipt', { event: receipt }));
    expect(live.getSnapshot().feedEvents.map((event) => event.id)).toEqual(['proactive-1', 'receipt-1']);
    expect(live.getSnapshot().revisions).toEqual({ proposals: 3, mandates: 3 });

    const row = ladderProposal().rows[0];
    const updated = { ...proposalRow(row.proposal_id), ladder_group_id: 'ladder-1', status: 'confirmed' as const };
    act(() => source.emit('proposal_updated', { proposal: updated }));
    expect(live.getSnapshot().proposals.get(row.proposal_id)?.status).toBe('confirmed');
    expect(ladderStatus.get('ladder-1')?.rows[0].status).toBe('confirmed');
    expect(live.getSnapshot().revisions.proposals).toBe(4);
  });

  it('drops artifacts without the documented shape from streamed events and feed pages', async () => {
    const valid = orderProposal({ artifact_id: 'artifact-ok' });
    const malformedLadder = { ...ladderProposal(), artifact_id: 'artifact-bad', rows: [{ proposal_id: 'x' }] };
    const noId = { artifact_type: 'order_proposal', proposal_id: 'p-2' };
    const numericQuantity = { ...orderProposal({ artifact_id: 'artifact-number' }), quantity_mt: 500 };
    const { live } = renderStream(true, (mocks) => {
      mocks.feed.mockResolvedValue({
        items: [proactiveEvent({ id: 'snapshot-1', artifacts: [valid, malformedLadder] as never })],
        next_cursor: null,
      });
    });
    const source = await openStream();

    act(() => source.emit('proactive_card', {
      event: proactiveEvent({ id: 'live-1', created_at: '2026-12-03T02:00:00Z', artifacts: [noId, valid, numericQuantity] as never }),
    }));

    const events = live.getSnapshot().feedEvents;
    expect(events.map((event) => event.id)).toEqual(['snapshot-1', 'live-1']);
    expect(events.map((event) => event.artifacts.map((artifact) => artifact.artifact_id)))
      .toEqual([['artifact-ok'], ['artifact-ok']]);
  });

  it('drops a streamed receipt artifact whose card would show an object', async () => {
    const receipt = executionReceipt();
    const malformed = { ...executionReceipt({ artifact_id: 'artifact-bad' }), delivery_point: { name: 'Singapore' } };
    const { live } = renderStream();
    const source = await openStream();

    act(() => source.emit('execution_receipt', {
      event: deskEvent({ id: 'receipt-1', kind: 'system_event', artifacts: [malformed, receipt] as never }),
    }));

    expect(live.getSnapshot().feedEvents.map((event) => event.artifacts)).toEqual([[receipt]]);
  });

  it('drops a message without the documented shape', async () => {
    const { live } = renderStream();
    await advance(0);
    const source = FakeEventSource.latest();

    act(() => {
      source.emit('proactive_card', 'not json');
      source.emit('proactive_card', { event: { id: 'no-artifacts' } });
      source.emit('proposal_updated', { proposal: { status: 'confirmed' } });
    });

    expect(live.getSnapshot().feedEvents).toEqual([]);
    expect(live.getSnapshot().proposals.size).toBe(0);
  });

  it('reconnects with a new token after a delay that doubles, and resets after an open', async () => {
    const { hook, streamToken } = renderStream();
    await advance(0);

    act(() => FakeEventSource.latest().fail());
    expect(FakeEventSource.latest().closed).toBe(true);
    expect(hook.result.current).toBe('retrying');
    await advance(999);
    expect(FakeEventSource.instances).toHaveLength(1);
    await advance(1);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.latest().url).toContain('stream_token=token-2');

    act(() => FakeEventSource.latest().fail());
    await advance(1999);
    expect(FakeEventSource.instances).toHaveLength(2);
    await advance(1);
    expect(FakeEventSource.instances).toHaveLength(3);

    act(() => FakeEventSource.latest().open());
    act(() => FakeEventSource.latest().fail());
    await advance(1000);
    expect(FakeEventSource.instances).toHaveLength(4);
    expect(streamToken).toHaveBeenCalledTimes(4);
  });

  it('retries a failed token request with the same backoff', async () => {
    const { hook } = renderStream(true, (mocks) => {
      mocks.streamToken
        .mockRejectedValueOnce(new TypeError('offline'))
        .mockRejectedValueOnce(new TypeError('offline'));
    });
    await advance(0);
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(hook.result.current).toBe('retrying');

    await advance(1000);
    expect(FakeEventSource.instances).toHaveLength(0);
    await advance(2000);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('reads the feed again after a gap in an open stream', async () => {
    const { feed } = renderStream();
    await advance(0);
    act(() => FakeEventSource.latest().open());
    expect(feed).toHaveBeenCalledTimes(1);

    act(() => FakeEventSource.latest().fail());
    await advance(1000);
    act(() => FakeEventSource.latest().open());

    expect(feed).toHaveBeenCalledTimes(2);
  });

  it('reconnects after the server ends the stream authorization', async () => {
    renderStream();
    await advance(0);
    const first = FakeEventSource.latest();
    act(() => first.open());

    act(() => first.emit('auth_expired', {}));
    expect(first.closed).toBe(true);
    await advance(1000);

    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('closes on unmount and does not reconnect', async () => {
    const { hook } = renderStream();
    await advance(0);
    const source = FakeEventSource.latest();
    act(() => source.fail());

    hook.unmount();
    await advance(FEED_RECONNECT_MAX_MS);

    expect(source.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('closes when the Desk is paused and opens again when it resumes', async () => {
    const { hook } = renderStream();
    await advance(0);
    const source = FakeEventSource.latest();

    hook.rerender({ enabled: false });
    expect(source.closed).toBe(true);
    expect(hook.result.current).toBe('off');

    hook.rerender({ enabled: true });
    await advance(0);
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('never opens while disabled', async () => {
    const { streamToken, feed } = renderStream(false);
    await advance(FEED_RECONNECT_MAX_MS);

    expect(streamToken).not.toHaveBeenCalled();
    expect(feed).not.toHaveBeenCalled();
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('closes while the tab is hidden and reconnects when it is visible again', async () => {
    const { hook, feed } = renderStream();
    await advance(0);
    const source = FakeEventSource.latest();
    act(() => source.open());

    act(() => setVisibility('hidden'));
    expect(source.closed).toBe(true);
    expect(hook.result.current).toBe('off');
    await advance(FEED_RECONNECT_MAX_MS);
    expect(FakeEventSource.instances).toHaveLength(1);

    act(() => setVisibility('visible'));
    await advance(0);
    expect(FakeEventSource.instances).toHaveLength(2);
    act(() => FakeEventSource.latest().open());
    expect(feed).toHaveBeenCalledTimes(2);
  });

  it('closes the old organization stream and ignores its pending reads without signing out', async () => {
    setDeskLiveOwner('user-first');
    const page = deferred<DeskFeedPage>();
    const proposals = deferred<DeskProposal[]>();
    const old = renderStream(true, ({ feed, listProposals }) => {
      feed.mockReturnValueOnce(page.promise);
      listProposals.mockReturnValueOnce(proposals.promise);
    }, deskLiveStore);
    await advance(0);
    const source = FakeEventSource.latest();
    act(() => {
      source.open();
      source.emit('proactive_card', { event: proactiveEvent() });
      setDeskLiveOwner('user-first');
    });
    expect(source.closed).toBe(false);
    expect(deskLiveStore.getSnapshot().feedEvents).toHaveLength(1);
    act(() => setDeskLiveOwner('user-second'));
    expect(source.closed).toBe(true);
    old.hook.unmount();
    expect(deskLiveStore.getFeedGapBeforeFirstRead()).toBeNull();

    const current = feedEvents('current', 1);
    renderStream(true, ({ feed }) => {
      feed.mockResolvedValueOnce({ items: current, next_cursor: null });
    }, deskLiveStore);
    await openStream();
    page.resolve({ items: feedEvents('old', 1), next_cursor: null });
    proposals.resolve([proposalRow('old')]);
    source.emit('execution_receipt', { event: proactiveEvent() });
    await advance(FEED_RECONNECT_MAX_MS);
    expect(deskLiveStore.getSnapshot().feedEvents).toEqual(current);
    expect(deskLiveStore.getSnapshot().proposals.size).toBe(0);
    expect(deskLiveStore.getFeedCheckpoint()).toBe('current-0');
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('closes for good when the user signs out or changes identity', async () => {
    renderStream();
    await advance(0);
    const source = FakeEventSource.latest();

    act(() => {
      window.dispatchEvent(new CustomEvent(AUTH_IDENTITY_CHANGED_EVENT));
    });
    await advance(FEED_RECONNECT_MAX_MS);

    expect(source.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('stops without retrying inside an assisted workspace', async () => {
    const { hook, streamToken } = renderStream(true, (mocks) => {
      mocks.streamToken.mockRejectedValueOnce(new DeskApiError('assisted', 403, MARKET_SUPPORT_ACTIVE_CODE));
    });
    await advance(0);

    expect(FakeEventSource.instances).toHaveLength(0);
    expect(hook.result.current).toBe('off');
    await advance(FEED_RECONNECT_MAX_MS);
    expect(streamToken).toHaveBeenCalledTimes(1);
  });
});

it('keeps stored drafts read-only while the feed handshake stalls, checking older ones as they scroll into view', async () => {
  FakeEventSource.instances = [];
  deskLiveStore.clear();
  const visible = new Map<Element, () => void>();
  vi.stubGlobal('IntersectionObserver', class {
    private target?: Element;
    constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(target: Element) {
      this.target = target;
      visible.set(target, () => this.callback([{ isIntersecting: true }]));
    }
    disconnect() { if (this.target) visible.delete(this.target); }
  });
  try {
    const thread = { id: 'thread-1', status: 'open' };
    const events = [1, 2, 3, 4, 5].map(seq => deskEvent({
      id: 'e-' + seq, seq, artifacts: [orderProposal({ artifact_id: 'a-' + seq, proposal_id: 'p-' + seq })],
    }));
    const oldest = deferred<void>();
    const transport = vi.fn().mockImplementation(async (path: string) => {
      if (path === '/desk/threads') return { threads: [thread] };
      if (path === '/desk/threads/thread-1/events?limit=200') return { thread, events };
      const order = events.find(event => path === '/desk/proposals/p-' + event.seq);
      if (!order) throw new Error(path);
      if (order.seq === 1) await oldest.promise;
      return { proposal: { ...proposalRow('p-' + order.seq), status: 'rejected', event_id: order.id } };
    });
    const { hook, api, listProposals } = renderStream(true, undefined, deskLiveStore);
    const session = createDeskApi(transport);
    // Flush all four immediately-resolved mock reads as one render.
    // The fifth stays deliberately unresolved until scrolled into view.
    await act(async () => {
      render(<DeskSession api={{ ...session, streamToken: api.streamToken }} capabilities={capabilities({ proactive_enabled: true })} />);
    });
    await waitFor(() => expect(screen.getAllByText('Discarded')).toHaveLength(4));
    expect(hook.result.current).toBe('connecting');
    expect(listProposals).not.toHaveBeenCalled();
    expect(transport.mock.calls.slice(2).map(([path]) => path)).toEqual(
      [2, 3, 4, 5].map(i => '/desk/proposals/p-' + i));
    expect(screen.queryByText('Pending')).toBeNull();
    const older = screen.getByText('Status unavailable').closest('section')!;
    act(() => visible.get(older)!());
    await screen.findByText('Checking order status…');
    expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    await act(async () => oldest.resolve());
    await waitFor(() => expect(screen.getAllByText('Discarded')).toHaveLength(5));
    expect(transport.mock.calls.slice(6).map(([path]) => path)).toEqual(['/desk/proposals/p-1']);
    expect(visible.size).toBe(0);
    expect(hook.result.current).toBe('connecting');
  } finally {
    vi.unstubAllGlobals();
    deskLiveStore.clear();
  }
});

describe('feed stream helpers', () => {
  it('caps the reconnect delay at 30 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 10].map(reconnectDelay)).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000,
    ]);
  });

  it('builds an absolute URL for a relative or an absolute API base', () => {
    expect(feedStreamUrl('/api', 'https://app.example/m/desk', 't 1'))
      .toBe('https://app.example/api/desk/feed/stream?stream_token=t+1');
    expect(feedStreamUrl('https://api.example/api', 'https://app.example/m', 'abc'))
      .toBe('https://api.example/api/desk/feed/stream?stream_token=abc');
  });

  it('runs only for an enabled, unpaused Desk with proactive features', () => {
    expect(feedStreamAllowed(capabilities({ proactive_enabled: true }))).toBe(true);
    expect(feedStreamAllowed(capabilities({ proactive_enabled: true, paused: true }))).toBe(false);
    expect(feedStreamAllowed(capabilities({ proactive_enabled: false }))).toBe(false);
    expect(feedStreamAllowed(capabilities({ enabled: false, proactive_enabled: true }))).toBe(false);
    expect(feedStreamAllowed(null)).toBe(false);
  });

  it('parses each message type', () => {
    const event = proactiveEvent();
    expect(parseFeedMessage('proactive_card', JSON.stringify({ event }))).toEqual({ type: 'proactive_card', event });
    expect(parseFeedMessage('execution_receipt', JSON.stringify({ proposal: proposalRow('p') }))).toBeNull();
  });
});

describe('deep link to a proactive card', () => {
  let scrollIntoView: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    scrollIntoView = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined);
  });

  afterEach(() => {
    scrollIntoView.mockRestore();
    deskLiveStore.clear();
  });

  const renderFeed = (events: DeskEvent[], linkedId: string) => render(
    <DeskActionsProvider value={deskActions()}>
      <DeskFeed events={events} sending={false} linkedId={linkedId} />
    </DeskActionsProvider>,
  );

  it('reads the event ID from the page URL', () => {
    expect(deepLinkedEventId('?event=proactive-1')).toBe('proactive-1');
    expect(deepLinkedEventId('?event=')).toBeNull();
    expect(deepLinkedEventId('')).toBeNull();
  });

  it('scrolls to and highlights the linked event once', () => {
    const events = [deskEvent({ id: 'event-1' }), proactiveEvent({ created_at: '2026-12-03T00:01:00Z' })];
    const { rerender, container } = renderFeed(events, 'proactive-1');

    const linked = container.querySelector('[data-linked="true"]') as HTMLElement;
    expect(linked.getAttribute('data-desk-event-id')).toBe('proactive-1');
    expect(linked.className).toContain('ring-emerald-500');
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toBe(linked);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });

    const later = [...events, deskEvent({ id: 'event-3', seq: 3, created_at: '2026-12-03T00:02:00Z' })];
    rerender(
      <DeskActionsProvider value={deskActions()}>
        <DeskFeed events={later} sending={false} linkedId="proactive-1" />
      </DeskActionsProvider>,
    );
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'end' });
  });

  it('matches a link to an artifact inside an event', () => {
    const event = proactiveEvent({ artifacts: [orderProposal({ artifact_id: 'artifact-9' })] });
    const { container } = renderFeed([event], 'artifact-9');

    expect(container.querySelector('[data-linked="true"]')?.getAttribute('data-desk-event-id')).toBe('proactive-1');
  });

  it('scrolls to the target when a reload replaces the same number of events', () => {
    const { rerender } = renderFeed([deskEvent({ id: 'event-1' })], 'proactive-1');
    rerender(
      <DeskActionsProvider value={deskActions()}>
        <DeskFeed events={[proactiveEvent()]} sending={false} linkedId="proactive-1" />
      </DeskActionsProvider>,
    );
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'center' });
  });

  it('shows a missing notification in the session until its card arrives', async () => {
    const id = 'd0c07f21-1806-440f-b3f8-8af1c302f44e';
    window.history.replaceState(null, '', `/m/desk?event=${id}`);
    FakeEventSource.instances = [];
    try {
      const { api } = renderStream(true, undefined, deskLiveStore);
      const sessionApi = { ...api, threads: { list: async () => [] } } as unknown as DeskApi;
      render(<DeskSession api={sessionApi} capabilities={capabilities({ proactive_enabled: true })} />);
      await screen.findByRole('textbox');
      act(() => FakeEventSource.latest().open());

      const status = await screen.findByRole('status');
      expect(status.textContent).toBe(i18n.t('desk:session.alertUnavailable'));
      act(() => FakeEventSource.latest().emit('proactive_card', { event: proactiveEvent({ id }) }));
      expect(screen.queryByRole('status')).toBeNull();
      expect(document.querySelector('[data-linked="true"]')?.getAttribute('data-desk-event-id')).toBe(id);
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('shows live proactive cards in the Desk thread and highlights the linked one', async () => {
    window.history.replaceState(null, '', '/m/desk?event=proactive-1');
    const api = {
      threads: {
        list: vi.fn(async () => [{ id: 'thread-1', title: 'Desk', status: 'open', created_at: '', updated_at: '' }]),
        events: vi.fn(async () => [deskEvent({ id: 'event-1', content: { text: 'Earlier answer' } })]),
      },
    } as unknown as DeskApi;
    act(() => deskLiveStore.addFeedEvents([proactiveEvent({ created_at: '2026-12-03T00:05:00Z' })]));

    try {
      render(<DeskSession api={api} capabilities={capabilities({ proactive_enabled: true })} />);

      expect(await screen.findByText('B30 in Singapore fell below your alert price.')).toBeTruthy();
      expect(screen.getByText('Earlier answer')).toBeTruthy();
      await waitFor(() => {
        const linked = document.querySelector('[data-linked="true"]');
        expect(linked?.getAttribute('data-desk-event-id')).toBe('proactive-1');
      });
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });
});
