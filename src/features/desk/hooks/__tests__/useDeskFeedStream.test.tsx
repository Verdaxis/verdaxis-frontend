import React from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { AUTH_IDENTITY_CHANGED_EVENT } from '../../../../services/authToken';
import type { DeskApi } from '../../api/deskApi';
import { DeskApiError, MARKET_SUPPORT_ACTIVE_CODE } from '../../api/deskApi';
import type { DeskEvent } from '../../api/deskTypes';
import {
  capabilities,
  deskActions,
  deskEvent,
  ladderProposal,
  mandateProposal,
  orderProposal,
  proposalRow,
} from '../../__tests__/fixtures';
import { createLadderStatusStore } from '../../ladderStatus';
import { createDeskLiveStore, deskLiveStore } from '../../liveUpdates';
import { DeskActionsProvider } from '../../components/DeskActionsContext';
import { DeskFeed } from '../../components/DeskFeed';
import { DeskSession, deepLinkedEventId } from '../../components/DeskSession';
import {
  FEED_RECONNECT_MAX_MS,
  feedStreamAllowed,
  feedStreamUrl,
  parseFeedMessage,
  reconnectDelay,
  useDeskFeedStream,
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

const createEventSource = (url: string) => new FakeEventSource(url) as unknown as EventSource;

function fakeApi() {
  let tokenCount = 0;
  const streamToken = vi.fn(async () => {
    tokenCount += 1;
    return `token-${tokenCount}`;
  });
  const feed = vi.fn(async () => ({ items: [] as DeskEvent[], next_cursor: null }));
  return { api: { streamToken, feed } as unknown as DeskApi, streamToken, feed };
}

function renderStream(enabled = true, configure?: (mocks: ReturnType<typeof fakeApi>) => void) {
  const mocks = fakeApi();
  configure?.(mocks);
  const { api, streamToken, feed } = mocks;
  const live = createDeskLiveStore();
  const ladderStatus = createLadderStatusStore();
  const hook = renderHook(
    (props: { enabled: boolean }) => useDeskFeedStream({
      api,
      enabled: props.enabled,
      live,
      ladderStatus,
      createEventSource,
    }),
    { initialProps: { enabled } },
  );
  return { hook, api, streamToken, feed, live, ladderStatus };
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
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  it('opens the stream with a short-lived token and reads the newest feed page', async () => {
    const { hook, streamToken, feed } = renderStream();
    await advance(0);

    expect(streamToken).toHaveBeenCalledTimes(1);
    expect(feed).toHaveBeenCalledWith({ limit: 50 });
    const source = FakeEventSource.latest();
    expect(source.url).toBe('http://localhost:3000/api/desk/feed/stream?stream_token=token-1');
    expect(hook.result.current).toBe('connecting');

    act(() => source.open());
    expect(hook.result.current).toBe('open');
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
    expect(live.getSnapshot().revisions).toEqual({ proposals: 1, mandates: 1 });

    const receipt = deskEvent({ id: 'receipt-1', kind: 'system_event', created_at: '2026-12-03T01:00:00Z' });
    act(() => source.emit('execution_receipt', { event: receipt }));
    expect(live.getSnapshot().feedEvents.map((event) => event.id)).toEqual(['proactive-1', 'receipt-1']);
    expect(live.getSnapshot().revisions).toEqual({ proposals: 2, mandates: 2 });

    const row = ladderProposal().rows[0];
    const updated = { ...proposalRow(row.proposal_id), ladder_group_id: 'ladder-1', status: 'confirmed' as const };
    act(() => source.emit('proposal_updated', { proposal: updated }));
    expect(live.getSnapshot().proposals.get(row.proposal_id)?.status).toBe('confirmed');
    expect(ladderStatus.get('ladder-1')?.rows[0].status).toBe('confirmed');
    expect(live.getSnapshot().revisions.proposals).toBe(3);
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
