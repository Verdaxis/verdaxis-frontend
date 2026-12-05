import { describe, expect, it } from 'vitest';
import { compareEvents, mergeFeedEvents } from '../liveUpdates';
import { deskEvent } from './fixtures';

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
