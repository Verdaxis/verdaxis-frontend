import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi } from '../../api/deskApi';
import { deskLiveStore, mergeFeedEvents } from '../../liveUpdates';
import { DeskFeed } from '../DeskFeed';
import { DeskTabContent } from '../DeskTabContent';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => {
  cleanup();
  deskLiveStore.clear();
  vi.restoreAllMocks();
});

const update = (seq: number, minute = seq) => deskEvent({
  id: 'update-' + seq, seq, thread_id: 'feed', kind: 'proactive_card', mode: 'proactive',
  content: { text: 'Update ' + seq }, created_at: new Date(Date.UTC(2026, 11, 3, 10, minute)).toISOString(),
});
const page = (seq: number) => ({
  anchorId: 'update-' + seq, loading: false, error: false, load: vi.fn(async () => {}),
});
const earlier = () => screen.getByRole('button', { name: 'Earlier updates' });
const row = (seq: number) => document.querySelector<HTMLElement>(`[data-desk-event-id="update-${seq}"]`)!;
const expectBoundary = (seq: number) => expect(earlier().parentElement?.nextElementSibling).toBe(row(seq));

it('uses feed sequence across reversed timestamps and skips an already linked update on overlap', () => {
  // #3 committed after #2, even though its clock is earlier. The new page
  // inserts #1 on the other side of a chat message and repeats #2.
  const linked = update(2, 55);
  const current = update(3, 5);
  const chat = deskEvent({ seq: 20, created_at: '2026-12-03T10:45:00Z' });
  const messages = { threadId: chat.thread_id, before: 20, loading: false, error: false, load: vi.fn() };
  const feed = page(3);
  const events = mergeFeedEvents([chat], [current, linked]);
  const props = { linkedId: linked.id, earlier: messages, sending: false };
  const { rerender } = render(<DeskFeed {...props} events={events} earlierFeed={feed} />);
  expectBoundary(3);
  expect(row(2).dataset.linked).toBe('true');
  expect(feed.load).not.toHaveBeenCalled();
  earlier().focus();
  fireEvent.click(earlier());
  const all = mergeFeedEvents(events, [linked, update(1, 30)]);
  expect(all.map(event => event.id)).toEqual(['update-1', chat.id, 'update-2', 'update-3']);
  rerender(<DeskFeed {...props} events={all} />);
  expect(document.activeElement).toBe(row(1));
  expect(row(1).getAttribute('aria-live')).toBe('off');
  expect(screen.queryByRole('button', { name: 'Earlier updates' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Show earlier messages' })).toBeTruthy();
  expect(feed.load).toHaveBeenCalledOnce();
  expect(messages.load).not.toHaveBeenCalled();
});

it('shows cached updates before reading more without expanding a separate long chat', () => {
  const cached = Array.from({ length: 150 }, (_, i) => update(i + 2));
  const chat = Array.from({ length: 101 }, (_, i) => deskEvent({
    id: 'chat-' + i, seq: i + 10, created_at: '2026-12-04T10:00:00Z',
  }));
  const messages = { threadId: chat[0].thread_id, before: 10, loading: false, error: false, load: vi.fn() };
  const feed = page(2);
  render(<DeskFeed events={[...cached, ...chat]} earlierFeed={feed} earlier={messages}
    linkedId={cached[0].id} sending={false} />);
  // The pinned link is mounted outside the visible 100-update suffix.
  expect(row(2).dataset.linked).toBe('true');
  expect(row(51)).toBeNull();
  expectBoundary(52);
  earlier().focus();
  fireEvent.click(earlier());
  expect(document.activeElement).toBe(row(51));
  expectBoundary(2);
  expect(feed.load).not.toHaveBeenCalled();
  expect(document.querySelector('[data-desk-event-id="chat-0"]')).toBeNull();
  fireEvent.click(earlier());
  expect(feed.load).toHaveBeenCalledOnce();
  expect(messages.load).not.toHaveBeenCalled();
});

it('keeps the original boundary focused when the last page contains only the mounted link', () => {
  const events = [update(1), update(2), update(3)];
  const props = { events, linkedId: events[0].id, sending: false };
  const { rerender } = render(<DeskFeed {...props} earlierFeed={page(2)} />);
  const anchor = row(2);
  earlier().focus();
  fireEvent.click(earlier());
  rerender(<DeskFeed {...props} />);
  expect(document.activeElement).toBe(anchor);
  expect(screen.queryByRole('button', { name: 'Earlier updates' })).toBeNull();
});

it('reveals cached updates by keyboard after paging to the end and returning from Orders', async () => {
  const updates = Array.from({ length: 150 }, (_, i) => update(i + 1));
  const chat = Array.from({ length: 100 }, (_, i) => deskEvent({
    id: 'chat-' + i, seq: i + 1, created_at: '2026-12-04T10:00:00Z',
  }));
  const thread = { id: chat[0].thread_id, status: 'open' };
  const transport = vi.fn().mockImplementation(async (path: string) => {
    if (path === '/desk/threads') return { threads: [thread] };
    if (path === '/desk/threads/thread-1/events?limit=200') return { thread, events: chat, has_more: false };
    if (path === '/desk/proposals') return { proposals: [] };
    if (path === '/desk/mandates') return { mandates: [] };
    if (path === '/desk/feed?before=before-101&limit=50') {
      return { items: updates.slice(50, 100).reverse(), next_cursor: 'before-51' };
    }
    if (path === '/desk/feed?before=before-51&limit=50') return { items: updates.slice(0, 50).reverse(), next_cursor: null };
    throw new Error('Unexpected read ' + path);
  });
  const api = createDeskApi(transport);
  const props = { api, capabilities: capabilities({ proactive_enabled: true }), onCapabilitiesChanged: vi.fn() };
  deskLiveStore.addFeedEvents(updates.slice(100));
  deskLiveStore.setFeedCheckpoint(updates[149].id, { anchor: updates[100], before: 'before-101', error: false });
  const { rerender } = render(<DeskTabContent {...props} tab="desk" />);
  await screen.findByLabelText('Message');
  expectBoundary(101);
  fireEvent.click(earlier());
  await waitFor(() => expect(row(51)).toBeTruthy());
  expectBoundary(51);
  fireEvent.click(earlier());
  await waitFor(() => expect(row(1)).toBeTruthy());
  expect(deskLiveStore.getSnapshot().earlierFeed).toBeUndefined();
  expect(screen.queryByRole('button', { name: 'Earlier updates' })).toBeNull();

  rerender(<DeskTabContent {...props} tab="orders" />);
  expect(row(51)).toBeNull();
  rerender(<DeskTabContent {...props} tab="desk" />);
  await screen.findByLabelText('Message');
  expect(row(50)).toBeNull();
  expectBoundary(51);
  expect(screen.queryByRole('button', { name: 'Show earlier messages' })).toBeNull();
  const calls = transport.mock.calls.length;
  const button = earlier();
  button.focus();
  // Native Enter activation dispatches a click with detail zero.
  fireEvent.click(button, { detail: 0 });
  expect(document.activeElement).toBe(row(50));
  expect(document.querySelectorAll('[data-desk-older-update]')).toHaveLength(50);
  expect(document.querySelectorAll('[data-desk-event-id]')).toHaveLength(250);
  expect(screen.queryByRole('button', { name: 'Earlier updates' })).toBeNull();
  expect(transport).toHaveBeenCalledTimes(calls);
  expect(deskLiveStore.getFeedCheckpoint()).toBe(updates[149].id);
});

it('does not hide the prior update again when a late cursor reaches the end behind a full chat page', () => {
  const chat = Array.from({ length: 100 }, (_, i) => deskEvent({
    id: 'chat-' + i, seq: i + 1, created_at: '2026-12-04T10:00:00Z',
  }));
  const cached = [update(2), update(3), ...chat];
  const { rerender } = render(<DeskFeed events={cached} sending={false} />);
  expect(row(2)).toBeNull();
  rerender(<DeskFeed events={cached} sending={false} earlierFeed={page(2)} />);
  expectBoundary(2);
  const original = row(2);
  earlier().focus();
  fireEvent.click(earlier());
  rerender(<DeskFeed events={[update(1), ...cached]} sending={false} />);
  expect(row(2)).toBe(original);
  expect(document.activeElement).toBe(row(1));
  expect(screen.queryByRole('button', { name: 'Earlier updates' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Show earlier messages' })).toBeNull();
});

it('reveals the beginning of a tall keyboard target in a short reading pane and advances the cursor', () => {
  const recent = [update(4), update(5)];
  const { rerender } = render(<DeskFeed events={recent} earlierFeed={page(4)} sending={false} />);
  const viewport = screen.getByRole('log').parentElement!;
  Object.defineProperties(viewport, { clientHeight: { value: 120 }, scrollHeight: { value: 2000 } });
  viewport.scrollTop = 200;
  fireEvent.scroll(viewport);
  const button = earlier();
  const anchor = row(4);
  let prepended = 0;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === viewport) return new DOMRect(0, 40, 320, 120);
    if (this === button) return new DOMRect(0, 45, 320, 44);
    const start = this === anchor ? 300 + prepended : 365;
    return new DOMRect(0, start - viewport.scrollTop, 320, 220);
  });
  button.focus();
  fireEvent.click(button, { detail: 0 });
  prepended = 300;
  rerender(<DeskFeed events={[update(2), update(3), ...recent]} earlierFeed={page(2)} sending={false} />);
  expectBoundary(2);
  expect(document.activeElement).toBe(row(3));
  expect(row(3).getBoundingClientRect().top).toBe(viewport.getBoundingClientRect().top);
  expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy();
});

it('preserves the touch reading position and draft focus while a live update arrives during paging', () => {
  const feed = page(3);
  const events = [update(3), update(4)];
  const view = (rows: typeof events, cursor?: typeof feed) => (
    <><DeskFeed events={rows} earlierFeed={cursor} sending={false} /><textarea aria-label="Draft" /></>
  );
  const { rerender } = render(view(events, feed));
  const viewport = screen.getByRole('log').parentElement!;
  viewport.scrollTop = 20;
  vi.spyOn(row(3), 'getBoundingClientRect')
    .mockReturnValueOnce(new DOMRect(0, 100, 320, 50))
    .mockReturnValue(new DOMRect(0, 310, 320, 50));
  earlier().focus();
  fireEvent.click(earlier(), { detail: 1 });
  const current = [...events, update(5)];
  rerender(view(current, { ...feed, loading: true }));
  expect(earlier().getAttribute('aria-busy')).toBe('true');
  expect(earlier().getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(earlier());
  expect(feed.load).toHaveBeenCalledOnce();
  const draft = screen.getByRole('textbox');
  draft.focus();
  fireEvent.change(draft, { target: { value: 'Add freight' } });
  rerender(view([update(1), update(2), ...current]));
  expect(viewport.scrollTop).toBe(230);
  expect(document.activeElement).toBe(draft);
  expect(draft).toHaveProperty('value', 'Add freight');
  expect(row(2).getAttribute('aria-live')).toBe('off');
  expect(row(5).hasAttribute('aria-live')).toBe(false);
});

it('keeps a failed boundary available for one explicit retry and removes it at exhaustion', () => {
  const feed = page(2);
  const events = [update(2)];
  const { rerender } = render(<DeskFeed events={events} earlierFeed={feed} sending={false} />);
  const button = earlier();
  button.focus();
  fireEvent.click(button);
  rerender(<DeskFeed events={events} earlierFeed={{ ...feed, error: true }} sending={false} />);
  const error = screen.getByRole('alert');
  expect(error.textContent).toContain('Couldn’t load earlier updates');
  expect(document.activeElement).toBe(button);
  expectBoundary(2);
  expect(feed.load).toHaveBeenCalledOnce();
  fireEvent.click(button);
  rerender(<DeskFeed events={events} earlierFeed={{ ...feed, loading: true }} sending={false} />);
  expect(error.classList.contains('invisible')).toBe(true);
  expect(document.activeElement).toBe(button);
  rerender(<DeskFeed events={[update(1), ...events]} sending={false} />);
  expect(document.activeElement).toBe(row(1));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Earlier updates' })).toBeNull();
  expect(feed.load).toHaveBeenCalledTimes(2);
});
