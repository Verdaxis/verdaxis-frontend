import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { deskEvent } from '../../__tests__/fixtures';
import { DeskFeed } from '../DeskFeed';

beforeAll(() => loadNamespace('desk'));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const message = (seq: number, date: Date) => deskEvent({
  id: 'm' + seq, seq, created_at: date.toISOString(), content: { text: 'Message ' + seq },
});
const before = new Date(2026, 11, 31, 23, 59);
const after = new Date(2027, 0, 1, 0, 1);
const days = () => Array.from(document.querySelectorAll<HTMLTimeElement>('.desk-history-day'));

it.each(['en', 'zh'])('shows one %s date per local day at midnight, including the year', async language => {
  await i18n.changeLanguage(language);
  const events = [message(1, before), message(2, before), message(3, after)];
  const { rerender } = render(<DeskFeed events={events.slice(0, 2)} sending={false} />);
  expect(days()).toHaveLength(0);
  rerender(<DeskFeed events={events} sending={false} />);
  expect(days().map(day => day.dateTime)).toEqual(['2026-12-31', '2027-01-01']);
  expect(days().map(day => day.textContent)).toEqual([before, after].map(date =>
    date.toLocaleDateString(language, { dateStyle: 'medium' })));
  expect(days().map(day => day.parentElement?.dataset.deskEventId)).toEqual(['m1', 'm3']);
});

it('lets an alert on the next day supply its own date for the unified conversation', () => {
  const update = deskEvent({
    ...message(2, after), kind: 'proactive_card', mode: 'proactive', thread_id: 'alerts',
  });
  render(<DeskFeed events={[message(1, before), update, message(3, after)]} sending={false} />);
  expect(days().map(day => day.dateTime)).toEqual(['2026-12-31']);
  expect(screen.getByTestId('desk-proactive-card').querySelector('time')?.dateTime).toBe(after.toISOString());
});

it('keeps a single visible day quiet until a different date is actually revealed', async () => {
  await i18n.changeLanguage('en');
  const events = [message(1, before), ...Array.from({ length: 100 }, (_, i) => message(i + 2, after))];
  render(<DeskFeed events={events} sending={false} />);
  expect(days()).toHaveLength(0);
  const first = screen.getByText('Message 2');
  fireEvent.click(screen.getByRole('button', { name: 'Show earlier messages' }));
  expect(days().map(day => day.dateTime)).toEqual(['2026-12-31', '2027-01-01']);
  expect(first.isConnected).toBe(true);
});

it('never derives a day from missing or unknown timestamps', () => {
  const invalid = ['', 'not a date', '0'].map((created_at, i) => ({ ...message(i, after), created_at }));
  const missing = message(3, after);
  Reflect.deleteProperty(missing, 'created_at');
  invalid.push(missing);
  const events = [...invalid, message(4, before)];
  const { rerender } = render(<DeskFeed events={events} sending={false} />);
  expect(days()).toHaveLength(0);
  rerender(<DeskFeed events={[...events, message(5, after)]} sending={false} />);
  expect(days().map(day => day.parentElement?.dataset.deskEventId)).toEqual(['m4', 'm5']);
});

it('anchors the actual message when a prepend moves the first date to an earlier row', async () => {
  await i18n.changeLanguage('en');
  const events = [message(1, before), message(2, before), message(3, after)];
  const page = { threadId: events[0].thread_id, before: 2, load: vi.fn(), loading: false, error: false };
  const { rerender } = render(<DeskFeed earlier={page} events={events.slice(1)} sending={false} />);
  const viewport = screen.getByRole('log').parentElement!;
  const row = document.querySelector<HTMLElement>('[data-desk-event-id="m2"]')!;
  const text = row.lastElementChild!;
  expect(days()[0].parentElement).toBe(row);
  vi.spyOn(text, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 90, 300, 50));
  vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() =>
    row.querySelector('time') ? new DOMRect(0, 60, 300, 80) : new DOMRect(0, 200, 300, 50));
  const button = screen.getByRole('button', { name: 'Show earlier messages' });
  button.focus();
  fireEvent.click(button);
  rerender(<DeskFeed events={events} sending={false} />);
  expect(days()[0].parentElement?.dataset.deskEventId).toBe('m1');
  expect(row.lastElementChild).toBe(text);
  expect(viewport.scrollTop).toBe(110);
  expect(document.activeElement).toBe(days()[0].parentElement);
});
