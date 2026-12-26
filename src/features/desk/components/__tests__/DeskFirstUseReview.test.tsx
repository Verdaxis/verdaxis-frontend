import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import type { AlertPriceCheck, DeskThread, DeskTurnInput } from '../../api/deskTypes';
import { deskLiveStore } from '../../liveUpdates';
import { DeskHistorySlot } from '../DeskConversations';
import { DeskDraftScope } from '../DeskDraftScope';
import { DeskSession } from '../DeskSession';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => { deskLiveStore.clear(); vi.restoreAllMocks(); });

const winner: DeskThread = { id: 'first', status: 'open', title: 'First tab', created_at: '', updated_at: '' };
const earlier = 'Reply from the other tab';
const original = 'Check this price.';
const quote = '500 MT of B30.';
const next = 'Compare this too.';
const nextQuote = '300 MT of B24.';
const saved = 'Draft in the existing conversation';
const savedQuote = '700 MT of B100.';
const turnId = 'edd1cc98-5870-40b0-a03e-c227197a645f';
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const write = (value: string) => fireEvent.change(screen.getByLabelText('Message'), { target: { value } });
const forward = (text: string, source: string) => {
  const toggle = screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded') });
  if (toggle.getAttribute('aria-pressed') !== 'true') fireEvent.click(toggle);
  fireEvent.change(screen.getByLabelText('Your request (optional)'), { target: { value: text } });
  fireEvent.change(screen.getByLabelText('Paste the forwarded message'), { target: { value: source } });
};
const history = () => {
  const toggle = screen.getByRole('button', { name: /^History/ });
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
  return toggle;
};
const choose = async (name: string) => {
  history();
  await act(async () => { click(name); });
};

async function open(existing = false, price?: AlertPriceCheck) {
  const creates: Array<{ client_thread_id: string; only_if_empty?: boolean }> = [];
  const turns: Array<{ id: string; input: DeskTurnInput }> = [];
  const lists: boolean[] = [];
  let refuse!: (error: Error) => void;
  const pending = new Promise<never>((_, reject) => { refuse = reject; });
  const rows = [
    deskEvent({ thread_id: winner.id, id: 'user', kind: 'user_text', content: { text: 'Earlier question' } }),
    deskEvent({ thread_id: winner.id, id: 'answer', seq: 2, content: { text: earlier, reply_to: 'user' } }),
  ];
  const transport = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (price && path === `/desk/feed/${price.event_id}/price`) return price;
    if (path === '/desk/threads') {
      if (init?.method !== 'POST') {
        lists.push(existing);
        return { threads: existing ? [winner] : [] };
      }
      const body = JSON.parse(String(init.body));
      creates.push(body);
      if (!existing) return pending;
      return { ...winner, id: body.client_thread_id };
    }
    if (path.startsWith('/desk/threads/first/events?')) {
      return { thread: winner, events: rows, has_more: false, has_earlier: false };
    }
    if (!path.endsWith('/turns')) throw new Error(path);
    const id = path.split('/')[3];
    const input: DeskTurnInput = JSON.parse(String(init?.body));
    turns.push({ id, input });
    const seq = id === winner.id ? rows.length + 1 : 1;
    const user = deskEvent({
      id: 'sent', seq, thread_id: id, kind: input.mode === 'forwarded' ? 'user_forwarded' : 'user_text',
      client_turn_id: input.client_turn_id, content: { text: input.text, attached_untrusted_text: input.attached_untrusted_text },
    });
    const answer = deskEvent({ id: 'reply', thread_id: id, seq: seq + 1, content: { text: 'New answer', reply_to: 'sent' } });
    if (id === winner.id) rows.push(user, answer);
    return { user_event: user, assistant_event: answer, artifacts: [], proposals: [] };
  });
  const api = createDeskApi(transport);
  const features = capabilities({ idempotent_thread_creation: true, first_thread_guard: true, proactive_enabled: !!price });
  function Shell({ visible = true }) {
    const [slot, setSlot] = useState<HTMLSpanElement | null>(null);
    return (
      <DeskDraftScope>
        <span ref={setSlot} />
        <DeskHistorySlot.Provider value={slot}>
          {visible && <DeskSession api={api} capabilities={features} />}
        </DeskHistorySlot.Provider>
      </DeskDraftScope>
    );
  }
  const { rerender } = render(<Shell />);
  await screen.findByLabelText('Message');
  return {
    creates, turns, lists,
    start: () => {
      vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(turnId);
      click('Send');
      expect(creates).toEqual([{ client_thread_id: expect.any(String), only_if_empty: true }]);
    },
    reject: async () => {
      existing = true;
      await act(async () => refuse(new DeskApiError('Already started', 409, 'DESK_ALREADY_STARTED')));
    },
    reopen: async () => {
      rerender(<Shell visible={false} />);
      await act(async () => rerender(<Shell />));
    },
  };
}

it('re-reads an empty list fetched while reopening a still-pending first send', async () => {
  const desk = await open();
  forward(original, quote);
  desk.start();
  forward(next, nextQuote);
  await desk.reopen();
  await desk.reject();
  expect(desk.lists.at(-1)).toBe(true);
  expect(screen.getByText(earlier)).toBeTruthy();
  expect(screen.getByDisplayValue(next)).toBeTruthy();
  expect(screen.getByDisplayValue(nextQuote)).toBeTruthy();
  fireEvent.click(document.querySelector('[data-desk-unsent]')!);
  expect(screen.getByRole('dialog').textContent).toContain(original);
  expect(screen.getByRole('dialog').textContent).toContain(quote);
  click('Cancel');
  expect(desk.turns).toHaveLength(0);
  expect(desk.creates).toHaveLength(1);
});

it('offers a checked price question once the first message is reviewed and sent', async () => {
  const price: AlertPriceCheck = {
    event_id: 'price', artifact_id: 'alert', checked_at: '2026-12-03T01:00:00Z',
    price_alert: {
      market_product: 'B30', delivery_point: 'Singapore', availability_window: 'SPOT', side: 'ASK',
      price_usd_per_mt: '750.00', quantity_mt: '500', threshold_usd_per_mt: '750.00',
    },
    current: { price_usd_per_mt: '749.25', quantity_mt: '625', meets_threshold: true },
  };
  deskLiveStore.addFeedEvents([deskEvent({
    id: price.event_id, thread_id: 'feed', kind: 'proactive_card', mode: 'proactive', content: {},
    artifacts: [{
      artifact_type: 'proactive_opportunity', artifact_id: price.artifact_id, trigger_kind: 'price_below',
      provenance: 'LIVE', headline: 'Singapore B30', summary: '500 MT at $750.00/MT', price_alert: price.price_alert,
    }],
  })]);
  const desk = await open(false, price);
  const ask = i18n.t('desk:priceCheck.ask');
  const check = async () => {
    await act(async () => { click(i18n.t('desk:priceCheck.check')); });
    expect(screen.getByText('Best offer')).toBeTruthy();
    expect(screen.queryByRole('button', { name: ask })).toBeNull();
  };
  write(original);
  desk.start();
  await check();
  await desk.reject();
  await check();
  expect(screen.getByDisplayValue(original)).toBeTruthy();
  expect(desk.turns).toHaveLength(0);
  await act(async () => { click('Send'); });
  expect(screen.getByText('New answer')).toBeTruthy();
  await act(async () => { click(ask); });
  const input = screen.getByLabelText<HTMLTextAreaElement>('Message');
  expect(document.activeElement).toBe(input);
  expect(input.value).toContain('749.25');
  expect(input.value).toContain('625');
  expect(desk.turns).toEqual([{ id: winner.id, input: { client_turn_id: turnId, mode: 'type', text: original } }]);
  expect(desk.creates).toHaveLength(1);
});

it('keeps a parked destination draft reachable after the last reviewed words are sent', async () => {
  const desk = await open();
  write(original);
  desk.start();
  await desk.reject();
  expect(screen.getByText(earlier)).toBeTruthy();
  await choose('Set draft aside');
  forward(saved, savedQuote);
  await choose('Resume draft');
  expect(screen.getByDisplayValue(original)).toBeTruthy();
  expect(desk.turns).toHaveLength(0);
  await act(async () => { click('Send'); });
  expect(screen.getByText('New answer')).toBeTruthy();
  expect(desk.turns).toEqual([{ id: winner.id, input: { client_turn_id: turnId, mode: 'type', text: original } }]);
  expect(history().textContent).toContain('Draft');
  await choose('Use saved draft');
  expect(screen.getByDisplayValue(saved)).toBeTruthy();
  expect(screen.getByDisplayValue(savedQuote)).toBeTruthy();
  expect(desk.creates).toHaveLength(1);
});

it('keeps the unsent source, new editor and destination pair independent through a deliberate retry', async () => {
  const desk = await open();
  forward(original, quote);
  desk.start();
  forward(next, nextQuote);
  await desk.reject();
  await choose('Set draft aside');
  forward(saved, savedQuote);
  await choose('Resume draft');
  fireEvent.click(document.querySelector('[data-desk-unsent]')!);
  expect(screen.getByRole('dialog').textContent).toContain(quote);
  expect(desk.turns).toHaveLength(0);
  await act(async () => { fireEvent.click(document.querySelector('[data-desk-retry]')!); });
  expect(desk.turns).toEqual([{ id: winner.id, input: {
    client_turn_id: turnId, mode: 'forwarded', text: original, attached_untrusted_text: quote,
  } }]);
  expect(screen.getByDisplayValue(next)).toBeTruthy();
  expect(screen.getByDisplayValue(nextQuote)).toBeTruthy();
  expect(document.querySelector('[data-desk-unsent]')).toBeNull();
  await choose('Set draft aside');
  expect(screen.getByDisplayValue(saved)).toBeTruthy();
  expect(screen.getByDisplayValue(savedQuote)).toBeTruthy();
  expect(desk.creates).toHaveLength(1);
});

it('resumes an intentional Start fresh without turning it into guarded first use', async () => {
  const desk = await open(true);
  await choose('Start fresh');
  write(original);
  history();
  await act(async () => { fireEvent.change(screen.getByRole('combobox'), { target: { value: winner.id } }); });
  expect(screen.getByText(earlier)).toBeTruthy();
  await choose('Resume draft');
  expect(screen.getByDisplayValue(original)).toBeTruthy();
  expect(desk.creates).toHaveLength(0);
  await act(async () => { click('Send'); });
  expect(desk.creates).toEqual([{ client_thread_id: expect.any(String) }]);
  expect(desk.turns).toEqual([{ id: desk.creates[0].client_thread_id, input: expect.objectContaining({ text: original }) }]);
});
