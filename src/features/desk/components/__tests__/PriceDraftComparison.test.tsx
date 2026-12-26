import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, deskActions, deskEvent, orderProposal, proposalRow } from '../../__tests__/fixtures';
import { createDeskApi } from '../../api/deskApi';
import type { AlertPriceCheck, DeskEvent, DeskRole, OrderProposalArtifact, ProactiveOpportunityArtifact } from '../../api/deskTypes';
import { deskLiveStore } from '../../liveUpdates';
import { DeskActionsProvider } from '../DeskActionsContext';
import { DeskFeed } from '../DeskFeed';
import { DeskSession } from '../DeskSession';
import { priceDraft } from '../PriceDraftComparison';

const card = orderProposal({ availability_window: 'SPOT', source_text: 'Draft a bid for Singapore.' });
const order = deskEvent({ id: 'draft', seq: 2, artifacts: [card], content: { reply_to: 'request', text: 'Your draft.' } });
const quote: AlertPriceCheck = {
  event_id: 'alert', artifact_id: 'offer', checked_at: '2026-12-11T12:00:00Z',
  price_alert: { side: 'ASK', market_product: 'B30', delivery_point: 'Singapore', availability_window: 'SPOT',
    price_usd_per_mt: '750.00', threshold_usd_per_mt: '750.005', quantity_mt: '500' },
  current: { price_usd_per_mt: '749.25', quantity_mt: '625.75', meets_threshold: true },
};
const source = { events: [order], threadId: order.thread_id, role: 'BUYER' as const, view: vi.fn() };
const row = { ...proposalRow(card.proposal_id), event_id: order.id, availability_window: 'SPOT', total_value_usd: card.total_value_usd };
const snapshot = deskLiveStore.getSnapshot;

beforeAll(async () => { await loadNamespace('desk'); });
afterEach(() => { cleanup(); deskLiveStore.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it.each([
  { delivery_point: 'Rotterdam' }, { availability_window: '2027-01' }, { side: 'ASK' }, { market_product: 'B100' },
  { status: 'confirmed' }, { status: 'unknown' }, { order_id: 'receipt' }, { order_recovery_required: true },
  { expires_at: quote.checked_at }, { expires_at: '2026-02-30T23:00:00Z' }, { quantity_mt: '0' },
  { proposal_id: '' }, { limit_price_usd: null }, { limit_price_usd: '-12' }, { limit_price_usd: '1'.repeat(50) },
] as Partial<OrderProposalArtifact>[])('does not compare a draft with %o', change => {
  const event = { ...order, artifacts: [{ ...card, ...change }] };
  expect(priceDraft({ ...source, events: [event] }, quote, snapshot())).toBeUndefined();
});

it('requires an exact, unambiguous draft in this chat, saved by the time of the check', () => {
  const compare = (...events: DeskEvent[]) => priceDraft({ ...source, events }, quote, snapshot());
  const other = { ...order, id: 'second', artifacts: [{ ...card, artifact_id: 'a', proposal_id: 'p' }] };
  expect(compare(order, other)).toBeUndefined();
  const conflict = { proposal_ids: ['other'], ...order.content };
  for (const event of [
    deskEvent({ ...order, mode: 'call' }), { ...order, thread_id: 'other' }, { ...order, content: conflict },
    deskEvent({ ...order, kind: 'proactive_card' }), { ...order, created_at: '2026-12-11T12:00:01Z' },
  ]) expect(compare(event)).toBeUndefined();
  expect(priceDraft(source, { ...quote, current: null }, snapshot())).toBeUndefined();
  expect(priceDraft({ ...source, role: 'SUPPLIER' }, quote, snapshot())).toBeUndefined();
  expect(priceDraft(source, quote, snapshot(), new Set([card.proposal_id]))).toBeUndefined();
  const fine = { ...quote, current: { ...quote.current!, price_usd_per_mt: '748.000000000000000001' } };
  expect(priceDraft(source, fine, snapshot())?.difference).toBe('0.000000000000000001');
  deskLiveStore.applyProposal({ ...row, event_id: 'different' });
  expect(compare(order)).toBeUndefined();
});

const spoken = { ...card, proposal_id: 'spoken-order', artifact_id: 'spoken-card',
  limit_price_usd: '750.00', total_value_usd: '1875000.00' };

it.each(['dictate', 'call'] as const)('does not choose an older typed bid over a second bid from %s', mode => {
  const voice = deskEvent({ id: 'spoken', seq: 4, mode, artifacts: [spoken], created_at: '2026-12-10T10:00:00Z' });
  const compare = (...events: DeskEvent[]) => priceDraft({ ...source, events }, quote, snapshot());
  expect(compare(order, voice)).toBeUndefined();
  expect(compare(voice, order)).toBeUndefined();
  expect(compare(voice)).toBeUndefined();
  expect(compare(order, { ...voice, artifacts: [{ ...spoken, status: 'rejected' }] })?.card).toBe(card);
  expect(compare(order, { ...voice, artifacts: [{ ...spoken, delivery_point: 'Rotterdam' }] })?.card).toBe(card);
});

function priceEvent(price_alert: AlertPriceCheck['price_alert']) {
  const buyer = price_alert.side === 'ASK';
  const artifact: ProactiveOpportunityArtifact = {
    artifact_type: 'proactive_opportunity', artifact_id: quote.artifact_id, price_alert, provenance: 'LIVE',
    trigger_kind: buyer ? 'price_below' : 'price_above', headline: 'Singapore', summary: 'Compare to $1.',
  };
  return deskEvent({ kind: 'proactive_card', mode: 'proactive', thread_id: 'feed',
    id: quote.event_id, artifacts: [artifact], created_at: '2026-12-10T12:00:00Z' });
}

it('hides a checked shortcut while a competing call draft awaits its saved event', async () => {
  await i18n.changeLanguage('en');
  const checkAlertPrice = vi.fn().mockResolvedValue(quote);
  const events = [order, priceEvent(quote.price_alert)];
  const show = (liveArtifacts: OrderProposalArtifact[]) => (
    <DeskActionsProvider value={deskActions({ checkAlertPrice })}>
      <DeskFeed sending={false} threadId={source.threadId} role="BUYER" events={events} liveArtifacts={liveArtifacts} />
    </DeskActionsProvider>
  );
  const { rerender } = render(show([]));
  const check = screen.getByRole('button', { name: 'Check latest price' });
  await act(async () => { fireEvent.click(check); });
  const link = screen.getByRole('button', { name: 'View draft bid' });
  const review = screen.getByRole('button', { name: 'Review and confirm' });
  review.focus();
  rerender(show([spoken]));
  expect(link.isConnected).toBe(false);
  expect(document.activeElement).toBe(review);
  expect(checkAlertPrice).toHaveBeenCalledTimes(1);
});

it('never switches the checked link to a different draft, including after an earlier page arrives', async () => {
  await i18n.changeLanguage('en');
  const checkAlertPrice = vi.fn().mockResolvedValue(quote);
  const saved = priceEvent(quote.price_alert);
  const show = (...events: DeskEvent[]) => (
    <DeskActionsProvider value={deskActions({ checkAlertPrice })}>
      <DeskFeed sending={false} threadId={source.threadId} role="BUYER" events={[...events, saved]} />
    </DeskActionsProvider>
  );
  const { rerender } = render(show(order));
  const check = screen.getByRole('button', { name: 'Check latest price' });
  const link = () => screen.queryByRole('button', { name: 'View draft bid' });
  await act(async () => { fireEvent.click(check); });
  expect(link()).toBeTruthy();
  const other = { ...order, id: 'another', artifacts: [{ ...card, artifact_id: 'a', proposal_id: 'p' }] };
  rerender(show(other, order));
  expect(link()).toBeNull();
  rerender(show(other, { ...order, artifacts: [{ ...card, status: 'rejected' }] }));
  expect(link()).toBeNull();
  expect(checkAlertPrice).toHaveBeenCalledTimes(1);
  vi.useFakeTimers();
  rerender(show({ ...other, artifacts: [{ ...other.artifacts[0], expires_at: '2026-12-11T12:00:01Z' }] }));
  await act(async () => { fireEvent.click(check); });
  expect(link()).toBeTruthy();
  link()!.focus();
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(link()).toBeNull();
  expect(document.activeElement).toBe(check);
  expect(checkAlertPrice).toHaveBeenCalledTimes(2);
});

async function open(role: DeskRole, price: string) {
  const buyer = role === 'BUYER';
  await i18n.changeLanguage(buyer ? 'en' : 'zh');
  const side = buyer ? 'BID' : 'ASK';
  const thread = { id: source.threadId, status: 'open' };
  const request = deskEvent({ kind: 'user_text', id: 'request', content: { text: 'Draft this.' } });
  const events = [request, { ...order, artifacts: [{ ...card, side }] }];
  const price_alert = buyer ? quote.price_alert : { ...quote.price_alert, side: 'BID' as const, threshold_usd_per_mt: '745.00' };
  deskLiveStore.addFeedEvents([priceEvent(price_alert)]);
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
    .mockResolvedValueOnce({ thread, events, has_more: false })
    .mockResolvedValueOnce({ ...quote, price_alert, current: { ...quote.current, price_usd_per_mt: price } });
  render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities({ role, proactive_enabled: true })} />);
  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'Include freight.' } });
  const alert = within(screen.getByTestId('desk-proactive-card'));
  const check = alert.getByRole('button');
  fireEvent.click(check);
  const jump = await alert.findByRole('button', { name: buyer ? 'View draft bid' : '查看卖单草稿' });
  return { check, input, jump, transport };
}

it('frames the card on a phone, keeping its focused status visible through keyboard resizes', async () => {
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: (entries: Pick<ResizeObserverEntry, 'target'>[]) => void) {}
    observe(target: Element) {
      if (target.querySelector(':scope > [role=log]')) resize = () => this.callback([{ target }]);
    }
    disconnect() {}
  });
  const { jump } = await open('BUYER', '749.25');
  const viewport = screen.getByRole('log').parentElement!;
  const frame = screen.getByTestId('artifact-order-proposal');
  const badge = frame.querySelector<HTMLElement>('[data-desk-order-badge]')!;
  let height = 308;
  viewport.scrollTop = 1_500;
  Object.defineProperty(viewport, 'clientHeight', { get: () => height });
  Object.defineProperty(viewport, 'scrollHeight', { value: 3_000 });
  vi.spyOn(viewport, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 60, 320, height));
  const position = (row: Element, y: number, size: number) => vi.spyOn(row, 'getBoundingClientRect')
    .mockImplementation(() => new DOMRect(0, 60 + y - viewport.scrollTop, 288, size));
  position(frame, 240, 520);
  position(badge, 280, 24);
  position(jump.closest('.desk-update')!, 1_500, 360);
  position(jump, 1_800, 44);
  fireEvent.click(jump);
  expect(document.activeElement).toBe(badge);
  expect(frame.getBoundingClientRect().top).toBe(68);
  height = 46;
  act(() => resize());
  expect(badge.getBoundingClientRect().bottom).toBeLessThan(viewport.getBoundingClientRect().bottom);
  expect(badge.getBoundingClientRect().top).toBeGreaterThan(60);
  height = 308;
  act(() => resize());
  expect(frame.getBoundingClientRect().top).toBe(68);
  fireEvent.keyDown(badge, { key: 'Escape' });
  expect(document.activeElement).toBe(jump);
  expect(jump.getBoundingClientRect().bottom).toBe(360);
  viewport.scrollTop -= 32;
  fireEvent.scroll(viewport);
  const manual = viewport.scrollTop;
  height = 200;
  act(() => resize());
  expect(viewport.scrollTop).toBe(manual);
});

it('shows only the matching draft action, then the editable question when that draft settles', async () => {
  const { input, jump, check, transport } = await open('BUYER', '749.25');
  fireEvent.change(input, { target: { value: '' } });
  expect(screen.queryByRole('button', { name: 'Ask Vela' })).toBeNull();
  jump.focus();
  act(() => { deskLiveStore.applyProposal({ ...row, status: 'confirmed', order_id: 'receipt' }); });
  expect(jump.isConnected).toBe(false);
  expect(document.activeElement).toBe(check);
  fireEvent.click(screen.getByRole('button', { name: 'Ask Vela' }));
  expect(document.activeElement).toBe(input);
  expect((input as HTMLTextAreaElement).value).toContain('$749.25/MT');
  expect(transport).toHaveBeenCalledTimes(3);
});

it.each([
  ['BUYER', '749.25', '$1.25/MT above your draft bid.'],
  ['BUYER', '748.00', 'Same price as your draft bid.'],
  ['SUPPLIER', '746.75', '每公吨比卖单草稿低 $1.25。'],
] as const)('returns from the exact %s draft at %s and preserves the source after settlement', async (role, price, text) => {
  const { check, input, jump, transport } = await open(role, price);
  expect(screen.getByText(text)).toBeTruthy();
  fireEvent.click(jump);
  expect(document.activeElement?.hasAttribute('data-desk-order-badge')).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: role === 'BUYER' ? 'Back to price' : '返回报价' }));
  expect(document.activeElement).toBe(jump);
  fireEvent.click(jump);
  act(() => { deskLiveStore.applyProposal({ ...row, side: role === 'BUYER' ? 'BID' : 'ASK', status: 'confirmed', order_id: 'receipt' }); });
  expect(screen.queryByText(text)).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(document.activeElement).toBe(check);
  expect(input).toHaveProperty('value', 'Include freight.');
  expect(transport).toHaveBeenCalledTimes(3);
  expect(transport.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
});
