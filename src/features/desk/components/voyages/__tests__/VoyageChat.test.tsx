import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { capabilities, deskEvent } from '../../../__tests__/fixtures';
import type { DeskApi } from '../../../api/deskApi';
import type { BookingReminderArtifact, VoyageDraftArtifact } from '../../../api/deskTypes';
import { voyagesApi, type VoyageWatch } from '../../../api/voyages';
import { DeskSession } from '../../DeskSession';

const draft: VoyageDraftArtifact = {
  artifact_type: 'voyage_draft', artifact_id: crypto.randomUUID(),
  terms: {
    vessel: 'Aurora', port: 'Rotterdam', product: 'Biomethanol', quantity_mt: '500', delivery_window: '11–12 Jan',
    entry_usd_per_mt: '2000', hedge_period: 'Jan 2042', matched_long: true, target_usd_per_mt: '35',
    comparator: 'lt', timezone: 'Europe/Amsterdam', cutoff_at: '2042-01-08T14:00:00Z',
  },
};
const watch: VoyageWatch = {
  ...draft.terms, watch_id: crypto.randomUUID(), revision: 1, status: 'active',
  remind_at: '2042-01-08T13:30:00Z', reminded_at: null,
};
const reminder: BookingReminderArtifact = {
  artifact_type: 'booking_reminder', artifact_id: crypto.randomUUID(), watch_id: watch.watch_id,
  revision: watch.revision, vessel: watch.vessel, port: watch.port, cutoff_at: watch.cutoff_at, timezone: watch.timezone,
};

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function session(artifact: BookingReminderArtifact | VoyageDraftArtifact, text = '') {
  vi.stubGlobal('IntersectionObserver', undefined);
  const event = deskEvent({
    ...(artifact.artifact_type === 'booking_reminder' ? { kind: 'proactive_card' as const, mode: 'proactive' as const } : {}),
    content: { text }, artifacts: [artifact],
  });
  const sendTurn = vi.fn();
  const api = { threads: {
    list: async () => [{ id: event.thread_id, status: 'open' }], events: async () => [event], sendTurn,
  } } as unknown as DeskApi;
  await act(async () => {
    render(<DeskSession api={api} capabilities={capabilities({ watch_mode: 'manual' })} />);
  });
  return sendTurn;
}

it('goes from a chat reminder to its current terms and back to an editable question without sending', async () => {
  vi.spyOn(voyagesApi, 'recap').mockResolvedValue({
    watch_id: watch.watch_id, revision: 1, comparator: 'lt', target_usd_per_mt: '35', last_check: null,
  });
  const list = vi.spyOn(voyagesApi, 'list');
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue(watch);
  const send = await session(reminder);
  fireEvent.click(await screen.findByTestId('voyage-reminder-details'));
  const ask = await screen.findByTestId('voyage-ask');
  expect(get).toHaveBeenCalledWith(watch.watch_id, expect.any(AbortSignal));
  expect(list).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog').textContent).toContain('Aurora');
  const deadline = screen.getByRole('dialog').querySelector('time')!;
  expect(deadline.dateTime).toBe(watch.cutoff_at);
  expect(deadline.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(ask);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Check quotes for Aurora in Rotterdam. ');
  expect(send).not.toHaveBeenCalled();
});

it('opens a saved reply at its latest revision and preserves an unfinished chat message', async () => {
  vi.spyOn(voyagesApi, 'get').mockResolvedValue({ ...watch, revision: 2, status: 'stopped' });
  const create = vi.spyOn(voyagesApi, 'create');
  const send = await session({ ...draft, saved_watch: watch });
  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'My unfinished question' } });
  fireEvent.click(await screen.findByTestId('voyage-open-saved'));
  await screen.findByText(i18n.t('desk:voyages.stopped'));
  expect(screen.queryByTestId('voyage-check')).toBeNull();
  expect(screen.queryByTestId('voyage-ask')).toBeNull();
  fireEvent.click(screen.getByTestId('voyage-close'));
  expect(input).toHaveProperty('value', 'My unfinished question');
  expect(send).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it.each(['en', 'zh'])('keeps the original %s invitation in the saved terms and refreshes only the selected voyage', async lang => {
  await i18n.changeLanguage(lang);
  await loadNamespace('desk');
  const invitation = lang === 'en' ? 'Does this timing work?' : '这个时间可以吗？';
  const terms = { ...draft.terms, heads_up_hours: 24 };
  const saved = { ...watch, ...terms };
  const create = vi.spyOn(voyagesApi, 'create');
  const get = vi.spyOn(voyagesApi, 'get').mockResolvedValue({ ...saved, revision: 2, status: 'stopped' });
  const send = await session({ ...draft, terms, saved_watch: saved }, invitation);
  const summary = await screen.findByTestId('voyage-saved-terms');
  const disclosure = summary.closest('details')!;
  expect(disclosure.open).toBe(false);
  expect(screen.getByText(invitation).closest('details')).toBe(disclosure);
  expect(summary.closest('[data-desk-event-id]')?.getAttribute('data-desk-event-id')).toBe('event-1');
  fireEvent.click(summary);
  expect(disclosure.open).toBe(true);
  expect(disclosure.textContent).toContain('14:30');
  expect(get).not.toHaveBeenCalled();
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Keep this question.' } });
  fireEvent.click(screen.getByTestId('voyage-open-saved'));
  await screen.findByText(i18n.t('desk:voyages.stopped'));
  expect(get).toHaveBeenCalledExactlyOnceWith(saved.watch_id, expect.any(AbortSignal));
  fireEvent.click(screen.getByTestId('voyage-close'));
  expect(input).toHaveProperty('value', 'Keep this question.');
  expect(disclosure.open).toBe(true);
  expect(screen.queryByTestId('voyage-save-draft')).toBeNull();
  expect(create).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
