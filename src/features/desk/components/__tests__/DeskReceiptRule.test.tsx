import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import * as auth from '../../../../services/authToken';
import * as support from '../../../../services/marketSupportContextStore';
import { capabilities, deskEvent, mandate } from '../../__tests__/fixtures';
import { deskApi, DeskApiError } from '../../api/deskApi';
import type { DeskEvent, DeskMandate, ExecutionReceiptArtifact } from '../../api/deskTypes';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { deskLiveStore } from '../../liveUpdates';
import { DeskDraftScope } from '../DeskDraftScope';
import { DesktopSideDesk } from '../DesktopSideDesk';
import { MobileDeskShell } from '../MobileDeskShell';
import { ReceiptRuleContext } from '../artifacts/ExecutionReceiptCard';
import { ArtifactRenderer } from '../artifacts/ArtifactRenderer';

vi.mock('../../hooks/useDeskFeedStream', async load => ({
  ...await load<typeof import('../../hooks/useDeskFeedStream')>(), useDeskFeedStream: vi.fn(),
}));

const id = 'fb57421e-9b67-40b4-9bda-bb889ca0f747';
const unsupported = new DeskApiError('Old server', 422, 'INVALID_DESK_REQUEST');
const receipt: ExecutionReceiptArtifact = {
  artifact_type: 'execution_receipt', artifact_id: 'receipt', order_id: 'order', executed_via: 'buyer_mandate',
  mandate_id: id, side: 'BID', availability_window: 'SPOT', market_product: 'B30', delivery_point: 'Singapore',
  quantity_mt: '500', price_usd_per_mt: '740.00',
};
const event = deskEvent({
  thread_id: 'updates', kind: 'system_event', mode: 'proactive', content: {}, artifacts: [receipt],
});

function Address() {
  const { pathname, search, hash, state } = useLocation();
  return <span data-testid="address">{JSON.stringify([pathname, search, hash, state])}</span>;
}

afterEach(() => {
  cleanup();
  deskLiveStore.clear();
  vi.restoreAllMocks();
});

async function setup(mobile = false, paused = false) {
  await i18n.changeLanguage(mobile ? 'zh' : 'en');
  await loadNamespace('desk');
  const owner = { id: 'user', active: true };
  const cap = capabilities({ paused, proactive_enabled: true, role: mobile ? 'SUPPLIER' : 'BUYER' });
  const rule = mandate({ id, max_order_qty_mt: '685',
    ...(mobile ? { kind: 'supplier_quote_rule', max_price_usd: null, spread_over_index_usd: '12' } : {}) });
  const alternative = { ...rule, id: 'different', max_order_qty_mt: '510' };
  deskLiveStore.addFeedEvents([mobile ? { ...event, artifacts: [{ ...receipt, executed_via: 'supplier_quote_rule', side: 'ASK' }] } : event]);
  vi.spyOn(deskApi, 'capabilities').mockResolvedValue(cap);
  const latest = { id: 'latest', status: 'open' as const, title: 'B30', created_at: event.created_at, updated_at: event.created_at };
  vi.spyOn(deskApi.threads, 'list').mockResolvedValue([latest, { ...latest, id: 'chosen', title: 'Freight' }]);
  vi.spyOn(deskApi.threads, 'events').mockImplementation(async thread_id => [
    deskEvent({ id: 'chat', thread_id, content: { text: thread_id === 'chosen' ? 'Freight?' : 'Latest' } }),
  ]);
  const proposals = vi.spyOn(deskApi.proposals, 'list').mockResolvedValue([]);
  const list = vi.spyOn(deskApi.mandates, 'list').mockImplementation(async query =>
    query?.mandate_id === id ? [rule] : [alternative, rule]);
  const change = vi.spyOn(deskApi.mandates, 'setStatus').mockResolvedValue({ ...rule, status: 'paused' });
  const view = (account = owner) => (
    <DeskReloadOwner.Provider value={account}>
      {mobile ? (
        <MemoryRouter initialEntries={['/m/desk']}>
          <Address />
          <Routes><Route path="/m/*" element={<MobileDeskShell />} /></Routes>
        </MemoryRouter>
      ) : (
        <DeskDraftScope>
          <DesktopSideDesk onNavigate={vi.fn()} onOpenMarket={vi.fn()} capabilities={cap} onClose={vi.fn()} onCapabilitiesChanged={vi.fn()} />
        </DeskDraftScope>
      )}
    </DeskReloadOwner.Provider>
  );
  const { rerender } = render(view());
  await screen.findByTestId('artifact-execution-receipt');
  const open = () => fireEvent.click(screen.getByRole('button', { name: mobile ? '查看报价规则' : 'View buyer mandate' }));
  return { owner, open, list, proposals, change, rule, alternative, switchOwner: () => rerender(view({ id: 'other', active: true })) };
}

it.each([false, true])('inspects only the exact rule, then returns to the draft (mobile=%s)', async mobile => {
  const { open, list, proposals, change } = await setup(mobile);
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:session.history') }));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'chosen' } });
  await screen.findByText('Freight?');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Draft still here' } });
  expect(list).not.toHaveBeenCalled();
  open();
  const item = await screen.findByTestId('desk-mandate');
  expect(document.activeElement).toBe(screen.getByRole('heading', {
    name: mobile ? '本订单使用的报价规则' : 'Buyer mandate for this order',
  }));
  expect(item.textContent).toContain('685');
  expect(item.textContent).not.toContain('510');
  expect(list).toHaveBeenCalledExactlyOnceWith({ mandate_id: id }, expect.any(AbortSignal));
  expect(change).not.toHaveBeenCalled();
  expect(proposals).not.toHaveBeenCalled();
  if (mobile) expect(screen.getByTestId('address').textContent).toBe('["/m/orders","","",null]');
  fireEvent.click(within(item).getByRole('button', { name: i18n.t('desk:mandates.pause') }));
  await within(item).findByText(i18n.t('desk:status.paused'));
  expect(change).toHaveBeenCalledExactlyOnceWith(id, { status: 'paused' });
  const visit = (tab: 'desk' | 'orders') => {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:shell.tabsLabel') }));
    fireEvent.click(screen.getByRole(mobile ? 'link' : 'button', { name: i18n.t(`desk:tabs.${tab}`) }));
  };
  scroll.mockClear();
  visit('desk');
  expect(await screen.findByDisplayValue('Draft still here')).toBeTruthy();
  expect(screen.getByText('Freight?')).toBeTruthy();
  expect(document.querySelector('[data-linked=true]')?.getAttribute('data-desk-event-id')).toBe(event.id);
  expect(scroll).toHaveBeenCalledWith({ block: 'center' });
  expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  expect(list.mock.calls[0][1]?.aborted).toBe(true);
  expect(proposals).not.toHaveBeenCalled();
  expect(list).toHaveBeenCalledOnce();
  visit('orders');
  expect(await screen.findAllByTestId('desk-mandate')).toHaveLength(2);
  expect(proposals).toHaveBeenCalledOnce();
  expect(list).toHaveBeenLastCalledWith();
  visit('desk');
  await screen.findByText('Freight?');
  expect(document.querySelector('[data-linked=true]')).toBeNull();
});

it.each(['missing', 'duplicate', 'product', 'point', 'kind'])('does not substitute a lookalike rule on %s', async reason => {
  const { list, open, rule, alternative } = await setup();
  const rows: DeskMandate[] = [alternative];
  if (reason === 'duplicate') rows.push(rule, rule);
  if (reason === 'product') rows.push({ ...rule, rules: { ...rule.rules, market_product: 'B24' } });
  if (reason === 'point') rows.push({ ...rule, rules: { ...rule.rules, delivery_point: 'Rotterdam' } });
  if (reason === 'kind') rows.push({ ...rule, kind: 'supplier_quote_rule' });
  list.mockRejectedValueOnce(unsupported).mockResolvedValueOnce(rows);
  open();
  expect(await screen.findByText('This mandate isn’t in the current list.')).toBeTruthy();
  expect(screen.queryByTestId('desk-mandate')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'All orders & mandates' }));
  expect(await screen.findAllByTestId('desk-mandate')).toHaveLength(2);
});

it('keeps manual, Last Look, old, inconsistent and out-of-context receipts read-only', async () => {
  await loadNamespace('desk');
  const open = vi.fn();
  const renderCard = (card: ExecutionReceiptArtifact, row: DeskEvent = { ...event, artifacts: [card] }) => (
    <ReceiptRuleContext.Provider value={open}>
      <ArtifactRenderer artifact={card} event={row} />
    </ReceiptRuleContext.Provider>
  );
  const { rerender } = render(renderCard(receipt));
  expect(screen.getByRole('button')).toBeTruthy();
  for (const overrides of [
    { mandate_id: undefined }, { mandate_id: 'bad' }, { availability_window: '2027-04' }, { executed_via: 'human_confirm' },
    { executed_via: 'passkey_confirm' }, { reconciled: true }, { side: 'ASK' },
  ] as const) {
    rerender(renderCard({ ...receipt, ...overrides }));
    expect(screen.queryByRole('button')).toBeNull();
  }
  for (const row of [
    { ...event, kind: 'proactive_card' as const }, { ...event, mode: 'type' as const },
    { ...event, artifacts: [receipt, receipt] }, { ...event, artifacts: [{ ...receipt }] },
  ]) {
    rerender(renderCard(receipt, row));
    expect(screen.queryByRole('button')).toBeNull();
  }
});

it('does not offer a rule view while paused', async () => {
  const { list } = await setup(false, true);
  expect(screen.queryByRole('button', { name: 'View buyer mandate' })).toBeNull();
  expect(list).not.toHaveBeenCalled();
});

it.each(['owner', 'generation', 'support'])('drops a late list on a change of %s', async reason => {
  const { owner, list, rule, open } = await setup();
  let resolve!: (rules: DeskMandate[]) => void;
  list.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  open();
  expect(list).toHaveBeenCalledOnce();
  if (reason === 'owner') owner.active = false;
  if (reason === 'generation') vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(auth.getAuthGeneration() + 1);
  if (reason === 'support') vi.spyOn(support, 'getMarketSupportContextId').mockReturnValue('assisted');
  await act(async () => resolve([rule]));
  expect(screen.queryByTestId('desk-mandate')).toBeNull();
});

it('keeps a previous receipt out of the next account’s Orders view', async () => {
  const { open, switchOwner, list } = await setup();
  open();
  await screen.findByTestId('desk-mandate');
  list.mockResolvedValue([]);
  await act(async () => switchOwner());
  expect(screen.getByText(i18n.t('desk:orders.mandatesEmpty'))).toBeTruthy();
  expect(screen.queryByText('Buyer mandate for this order')).toBeNull();
  expect(screen.queryByTestId('desk-mandate')).toBeNull();
});

it('refreshes only the exact paused rule and does not re-enable a revoked one', async () => {
  const { open, rule, list } = await setup();
  list.mockResolvedValueOnce([{ ...rule, status: 'paused' }]);
  open();
  await screen.findByRole('button', { name: 'Resume' });
  list.mockResolvedValueOnce([{ ...rule, status: 'revoked' }]);
  act(() => deskLiveStore.invalidate('mandates'));
  await screen.findByText(i18n.t('desk:status.revoked'));
  expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  expect(screen.getAllByTestId('desk-mandate')).toHaveLength(1);
  expect(list.mock.calls.map(([query]) => query)).toEqual([{ mandate_id: id }, { mandate_id: id }]);
});

it('opens an expired rule beyond the recent list without offering actions', async () => {
  const { open, list, rule } = await setup();
  list.mockResolvedValueOnce([{ ...rule, status: 'expired' }]);
  open();
  const item = await screen.findByTestId('desk-mandate');
  expect(within(item).getByText(i18n.t('desk:status.expired'))).toBeTruthy();
  expect(within(item).queryByRole('button')).toBeNull();
  expect(list).toHaveBeenCalledExactlyOnceWith({ mandate_id: id }, expect.any(AbortSignal));
});

it('only an older server rejecting the query can trigger an ordinary list read', async () => {
  const { open, list } = await setup();
  list.mockRejectedValueOnce(unsupported);
  open();
  expect((await screen.findByTestId('desk-mandate')).textContent).toContain('685');
  const signal = list.mock.calls[0][1];
  expect(list.mock.calls).toEqual([[{ mandate_id: id }, signal], [{}, signal]]);
});

it.each(['missing', 'denied', 'timeout', 'other validation'])('does not widen the lookup on %s', async reason => {
  const { open, list } = await setup();
  if (reason === 'missing') list.mockResolvedValueOnce([]);
  else {
    const status = reason === 'denied' ? 403 : reason === 'timeout' ? 408 : 422;
    list.mockRejectedValueOnce(new DeskApiError('Failed', status, status === 422 ? 'OTHER' : 'INVALID_DESK_REQUEST'));
  }
  open();
  if (reason === 'missing') await screen.findByText('This mandate isn’t in the current list.');
  else await screen.findByRole('button', { name: i18n.t('desk:actions.retry') });
  expect(list).toHaveBeenCalledOnce();
  expect(screen.queryByTestId('desk-mandate')).toBeNull();
});

it.each(['leaving Orders', 'an account change'])('skips a legacy retry after %s', async reason => {
  const { owner, open, list } = await setup();
  let reject!: (error: Error) => void;
  list.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  open();
  if (reason === 'leaving Orders') {
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:shell.tabsLabel') }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:tabs.desk') }));
  }
  else owner.active = false;
  await act(async () => reject(unsupported));
  expect(list).toHaveBeenCalledOnce();
});

it('returns to an older receipt once without forcing a full chat replay', async () => {
  const { open } = await setup();
  open();
  await screen.findByTestId('desk-mandate');
  const thread = {
    id: 'latest', status: 'open' as const, title: 'B30', created_at: event.created_at, updated_at: event.created_at,
    recent_history: true,
  };
  vi.mocked(deskApi.threads.list).mockResolvedValue([thread]);
  vi.mocked(deskApi.threads.events).mockClear();
  const recent = vi.spyOn(deskApi.threads, 'recent').mockResolvedValue({
    thread, hasEarlier: true, earlierOrder: undefined, events: [deskEvent({ id: 'tail', thread_id: thread.id, seq: 200 })],
  });
  act(() => deskLiveStore.addFeedEvents(Array.from({ length: 5 }, (_, i) => ({
    ...event, id: 'more-' + i, seq: i + 2, artifacts: [], content: { text: 'Newer update' },
  }))));
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:shell.tabsLabel') }));
  fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:tabs.desk') }));
  const trigger = await screen.findByRole('button', { name: 'View buyer mandate' });
  expect(document.activeElement).toBe(trigger);
  expect(trigger.closest('[data-linked=true]')?.getAttribute('data-desk-event-id')).toBe(event.id);
  expect(recent).toHaveBeenCalledExactlyOnceWith('latest', expect.any(AbortSignal), true);
  expect(deskApi.threads.events).not.toHaveBeenCalled();
});
