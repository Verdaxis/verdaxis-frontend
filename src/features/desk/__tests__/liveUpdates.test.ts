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

  it('orders the events of different threads by time', () => {
    const older = deskEvent({ id: 'older', thread_id: 'thread-a', seq: 50, created_at: '2026-12-03T11:00:00Z' });
    const newer = deskEvent({ id: 'newer', thread_id: 'thread-b', seq: 1, created_at: '2026-12-03T12:00:00Z' });

    expect(compareEvents(older, newer)).toBeLessThan(0);
    expect(compareEvents(newer, older)).toBeGreaterThan(0);
  });
});

describe('mergeFeedEvents', () => {
  it('keeps a late commit of the feed thread after the events with a lower seq', () => {
    const held = [deskEvent({ id: 'held', seq: 1, created_at: '2026-12-03T12:00:00Z' })];
    const late = deskEvent({ id: 'late', seq: 2, created_at: '2026-12-03T11:00:00Z' });

    expect(mergeFeedEvents(held, [late]).map((event) => event.id)).toEqual(['held', 'late']);
  });
});
