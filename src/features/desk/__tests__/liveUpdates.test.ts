import { describe, expect, it } from 'vitest';
import { setDeskLiveOwner } from '../liveOwner';
import { compareEvents, createDeskLiveStore, deskLiveStore, mergeFeedEvents, prepareChatTimeline, publishProposalUpdate } from '../liveUpdates';
import { createLadderStatusStore } from '../ladderStatus';
import { deskEvent, ladderProposal, proposalRow } from './fixtures';

it('keeps the feed across drawer remounts but drops it and its watches on a role change', () => {
  const live = deskLiveStore;
  setDeskLiveOwner('user-org-buyer');
  live.addFeedEvents([deskEvent()]);
  live.applyProposal(proposalRow('p'));
  live.setUnavailableLinkedId('alert');
  live.setFeedCheckpoint('event-1');
  live.invalidate('mandates');
  const oldCleanup = live.watchProposal('p');
  const snapshot = live.getSnapshot();
  setDeskLiveOwner('user-org-buyer');
  expect(live.getSnapshot()).toBe(snapshot);
  expect(live.getFeedCheckpoint()).toBe('event-1');

  setDeskLiveOwner('user-org-supplier');
  expect(live.getSnapshot()).toEqual(createDeskLiveStore().getSnapshot());
  expect(live.isFeedInitialized()).toBe(false);
  expect(live.getFeedCheckpoint()).toBeNull();
  expect(live.watchedProposalIds()).toEqual([]);
  // Cleanup of a previously mounted card must not remove a later watch.
  live.recordFeedGapBeforeFirstRead();
  setDeskLiveOwner('user-org-buyer');
  expect(live.getFeedGapBeforeFirstRead()).toBeNull();
  const stop = live.watchProposal('p');
  oldCleanup();
  expect(live.watchedProposalIds()).toEqual(['p']);
  stop();
});

describe('compareEvents', () => {
  it('orders the events of one thread by seq before time', () => {
    // The later event committed last but its transaction started first, so its time is older.
    const committedFirst = deskEvent({ id: 'first', seq: 7, created_at: '2026-12-03T12:00:00Z' });
    const committedLate = deskEvent({ id: 'late', seq: 8, created_at: '2026-12-03T11:59:59Z' });

    expect(compareEvents(committedLate, committedFirst)).toBeGreaterThan(0);
    expect(compareEvents(committedFirst, committedLate)).toBeLessThan(0);
  });

  it('orders the events of different threads by thread, so a sort sees no cycle', () => {
    const later = deskEvent({ id: 'later', thread_id: 'thread-a', seq: 50, created_at: '2026-12-03T13:00:00Z' });
    const earlier = deskEvent({ id: 'earlier', thread_id: 'thread-b', seq: 1, created_at: '2026-12-03T12:00:00Z' });

    expect(compareEvents(later, earlier)).toBeLessThan(0);
    expect(compareEvents(earlier, later)).toBeGreaterThan(0);
  });
});

/** Every order of `items`. */
const permutations = <T,>(items: readonly T[]): T[][] => (
  items.length <= 1
    ? [[...items]]
    : items.flatMap((item, index) => (
      permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])
    ))
);

describe('mergeFeedEvents', () => {
  it('keeps a late commit of the feed thread after the events with a lower seq', () => {
    const held = [deskEvent({ id: 'held', seq: 1, created_at: '2026-12-03T12:00:00Z' })];
    const late = deskEvent({ id: 'late', seq: 2, created_at: '2026-12-03T11:00:00Z' });

    expect(mergeFeedEvents(held, [late]).map((event) => event.id)).toEqual(['held', 'late']);
  });

  it('interleaves the events of different threads by time', () => {
    const conversation = [
      deskEvent({ id: 'turn-1', thread_id: 'conversation', seq: 1, created_at: '2026-12-03T11:00:00Z' }),
      deskEvent({ id: 'turn-2', thread_id: 'conversation', seq: 2, created_at: '2026-12-03T13:00:00Z' }),
    ];
    const card = deskEvent({ id: 'card', thread_id: 'feed', seq: 9, created_at: '2026-12-03T12:00:00Z' });

    expect(mergeFeedEvents(conversation, [card]).map((event) => event.id)).toEqual(['turn-1', 'card', 'turn-2']);
  });

  it('gives one order for a late commit mixed with another thread, whatever the input order', () => {
    // Comparing by seq within a thread and by time across threads makes the cycle A < B < C < A.
    const a = deskEvent({ id: 'A', thread_id: 'conversation', seq: 1, created_at: '2026-12-03T12:02:00Z' });
    const b = deskEvent({ id: 'B', thread_id: 'conversation', seq: 2, created_at: '2026-12-03T12:00:00Z' });
    const c = deskEvent({ id: 'C', thread_id: 'feed', seq: 1, created_at: '2026-12-03T12:01:00Z' });

    for (const order of permutations([a, b, c])) {
      const [first, ...rest] = order;
      expect(mergeFeedEvents([first], rest).map((event) => event.id)).toEqual(['C', 'A', 'B']);
      expect(mergeFeedEvents([], order).map((event) => event.id)).toEqual(['C', 'A', 'B']);
    }
  });

  it('puts a thread first on a tie in time by its thread ID', () => {
    const fromB = deskEvent({ id: 'from-b', thread_id: 'thread-b', seq: 1, created_at: '2026-12-03T12:00:00Z' });
    const fromA = deskEvent({ id: 'from-a', thread_id: 'thread-a', seq: 1, created_at: '2026-12-03T12:00:00Z' });

    expect(mergeFeedEvents([fromB], [fromA]).map((event) => event.id)).toEqual(['from-a', 'from-b']);
  });

  it('keeps the first copy of a repeated event and returns the same list when nothing is new', () => {
    const held = [deskEvent({ id: 'same', content: { text: 'held' } })];

    expect(mergeFeedEvents(held, [deskEvent({ id: 'same', content: { text: 'repeat' } })])).toBe(held);
  });
});

describe('prepareChatTimeline', () => {
  it('agrees with a fresh merge for all three-by-three timestamp patterns and both tie orders', () => {
    // Transaction start and commit order can disagree. Include clock ties and
    // missing dates (time zero), even in the middle of an ordered thread.
    const dates = ['', '1969-12-31T23:59:59Z', '1970-01-01T00:00:00Z', '2026-12-12T12:00:00Z'];
    function variants(thread_id: string) {
      return Array.from({ length: dates.length ** 3 }, (_, pattern) =>
        Array.from({ length: 3 }, (_, i) => deskEvent({
          thread_id, id: thread_id + i, seq: i + 1, created_at: dates[Math.floor(pattern / dates.length ** i) % dates.length],
        })));
    }
    const feeds = [...variants('a'), ...variants('z')];
    for (const chat of variants('c')) {
      const merge = prepareChatTimeline(chat);
      for (const feed of feeds) {
        const expected = mergeFeedEvents(chat, feed);
        const actual = merge(feed);
        expect(actual).toEqual(expected);
      }
    }
  });

  it('matches a fresh merge as earlier and later alerts arrive, including late commits and tied timestamps', () => {
    const event = (thread_id: string, seq: number, minute: number) => deskEvent({
      id: thread_id + seq, thread_id, seq, created_at: new Date(Date.UTC(2026, 11, 3, 12, minute)).toISOString(),
    });
    const chat = [event('chat', 1, 2), event('chat', 2, 0), event('chat', 3, 5)];
    const merge = prepareChatTimeline(chat);
    expect(merge([])).toBe(chat);
    for (const thread of ['alerts', 'updates']) {
      const feed = [event(thread, 1, 1), event(thread, 2, 2), event(thread, 3, 0), event(thread, 4, 6)];
      for (const page of [feed.slice(1, 3), feed.slice(1), feed, feed.slice().reverse(), [...feed, ...chat]]) {
        expect(merge(page)).toEqual(mergeFeedEvents(chat, page));
      }
    }
    expect(merge([event('chat', 4, 1)])).toEqual([...chat, event('chat', 4, 1)]);
  });

  it('preserves the original objects on repeated IDs, including across threads', () => {
    const chat = [deskEvent({ id: 'turn' })];
    const merge = prepareChatTimeline(chat);
    const duplicate = deskEvent({ id: 'turn', thread_id: 'feed', seq: 1 });
    const alert = deskEvent({ id: 'alert', thread_id: 'feed', seq: 2 });
    expect(merge([duplicate])).toBe(chat);
    const timeline = merge([duplicate, alert, { ...alert, seq: 3, content: { text: 'repeat' } }]);
    expect(timeline).toHaveLength(2);
    expect(timeline.find(event => event.id === 'turn')).toBe(chat[0]);
    expect(timeline.find(event => event.id === 'alert')).toBe(alert);
  });
});

it.each(['confirmed', 'auto_executed', 'rejected'] as const)('keeps a %s outcome over stale pending or expired updates', status => {
  const live = createDeskLiveStore();
  const draft = proposalRow('p');
  const settled = { ...draft, status, order_id: status === 'rejected' ? null : 'placed' };
  live.applyProposal(settled);
  live.applyProposal(draft);
  live.applyProposals([{ ...draft, status: 'expired' }]);
  expect(live.getSnapshot().proposals.get('p')).toEqual(settled);
});

it('lets a current update correct a derived expiry and retains the resulting order ID', () => {
  const live = createDeskLiveStore();
  const draft = proposalRow('p');
  live.applyProposals([{ ...draft, status: 'expired' }]);
  live.applyProposal(draft);
  expect(live.getSnapshot().proposals.get('p')).toEqual(draft);
  const confirmed = { ...draft, status: 'confirmed' as const };
  live.applyProposal(confirmed);
  live.applyProposal({ ...confirmed, order_id: 'placed' });
  live.applyProposals([confirmed, { ...draft, status: 'rejected' }]);
  expect(live.getSnapshot().proposals.get('p')).toEqual({ ...confirmed, order_id: 'placed' });
});

it('merges repeated IDs within a single response using the latest accepted status', () => {
  for (const status of ['confirmed', 'rejected'] as const) {
    const draft = proposalRow('p');
    const terminal = { ...draft, status, order_id: status === 'confirmed' ? 'ord' : null };
    for (const batch of [[terminal, draft], [draft, terminal]]) {
      const live = createDeskLiveStore();
      live.applyProposals(batch);
      expect(live.getSnapshot().proposals.get('p')).toEqual(terminal);
    }
  }
});

it('checks changed terms from a pending stream update even when its status is unchanged', () => {
  const live = createDeskLiveStore();
  const ladders = createLadderStatusStore();
  const artifact = ladderProposal();
  const { rows, ladder_group_id: group } = artifact;
  const row = rows[0];
  const leg = {
    ...proposalRow(row.proposal_id), kind: 'order_ladder' as const, ladder_group_id: group, ladder_row_index: 0,
    side: artifact.side, market_product: artifact.market_product, delivery_point: artifact.delivery_point,
    availability_window: row.availability_window, quantity_mt: row.quantity_mt,
    limit_price_usd: row.limit_price_usd, total_value_usd: row.value_usd,
    compliance_profile_label: artifact.compliance_profile_label,
  };
  ladders.track(group, rows, artifact);
  publishProposalUpdate(leg, live, ladders);
  expect(ladders.get(group)?.statusUnknown).toBe(false);
  publishProposalUpdate({ ...leg, quantity_mt: '1000.00000000000001' }, live, ladders);
  expect(ladders.get(group)?.statusUnknown).toBe(true);
  expect(ladders.get(group)?.rows[0].quantity_mt).toBe(row.quantity_mt);
  expect(ladders.beginConfirm(group, rows)).toBeNull();
  expect(live.getSnapshot().revisions.proposals).toBe(1);
});

it('claims overlapping proposal actions atomically, releasing only its own rows', () => {
  const live = createDeskLiveStore();
  const first = live.beginOrderAction(['p', 'q'], 'confirm')!;
  expect(live.beginOrderAction(['r', 'q'], 'discard')).toBeNull();
  const other = live.beginOrderAction(['r'], 'discard')!;
  expect(live.getSnapshot().orderActions.get('q')?.action).toBe('confirm');
  first();
  expect([...live.getSnapshot().orderActions.keys()]).toEqual(['r']);
  live.clear();
  const next = live.beginOrderAction(['r'], 'confirm')!;
  other();
  expect(live.getSnapshot().orderActions.get('r')?.action).toBe('confirm');
  next();
  expect(live.getSnapshot().orderActions.size).toBe(0);
});
