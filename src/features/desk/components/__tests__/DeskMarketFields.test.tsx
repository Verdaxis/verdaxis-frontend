import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { invalidateReadCache } from '../../../../services/readCache';
import type { DeskApi } from '../../api/deskApi';
import type { DeskTrigger } from '../../api/deskTypes';
import { capabilities } from '../../__tests__/fixtures';
import { MandatesPanel } from '../MandatesPanel';
import { TriggersSection } from '../TriggersSection';

// Exercise the application's actual cached catalog reads, including the
// wire-format lane IDs. The Desk writes remain local spies.
const products = [
  { market_product: 'B30', available_delivery_point_ids: ['sg', 'rtm'] },
  { market_product: 'BIO_LNG', available_delivery_point_ids: ['rtm'] },
  { market_product: 'UCOME_B100', available_delivery_point_ids: ['sg'] },
  { market_product: 'BIO_METHANOL', available_delivery_point_ids: ['rtm'] },
  { market_product: 'E_METHANOL', available_delivery_point_ids: ['sg'] },
  { market_product: 'B100', available_delivery_point_ids: ['sg'], is_active: false },
  { market_product: 'BIO_ETHANOL', execution_mode: 'RFQ_ONLY', available_delivery_point_ids: ['rtm'] },
].map((item) => ({ is_active: true, execution_mode: 'ORDERBOOK', min_lot_size: '1.00', ...item }));
const points = [
  { id: 'sg', name: 'Singapore', is_active: true },
  { id: 'rtm', name: 'Rotterdam', is_active: true },
  { id: 'retired', name: 'Retired Port', is_active: false },
];

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
const fetchCatalog = vi.fn(async (url: string) => {
  if (url.endsWith('/catalog/products')) return json(products);
  if (url.endsWith('/catalog/delivery-points')) return json(points);
  throw new Error('Unexpected request');
});

function fakeDesk(triggers: DeskTrigger[] = []) {
  const create = vi.fn(async (input) => ({ id: 'new', ...input }));
  const update = vi.fn(async (id, input) => ({ id, kind: 'price_below', ...input }));
  const list = vi.fn(async () => triggers);
  const api = { mandates: { list, create }, triggers: { list, create, update } } as unknown as DeskApi;
  return { api, create, update, list };
}

const label = (key: string) => i18n.t(`desk:${key}`);
const choose = (field: string, value: string) => fireEvent.change(screen.getByLabelText(label(field)), { target: { value } });
const optionValues = (picker: HTMLElement) => Array.from((picker as HTMLSelectElement).options).map((option) => option.value);

beforeEach(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
  invalidateReadCache();
  vi.stubGlobal('fetch', fetchCatalog);
});
afterEach(() => {
  invalidateReadCache();
  vi.unstubAllGlobals();
  fetchCatalog.mockClear();
});

describe('Desk market fields', () => {
  it.each([
    ['BUYER', 'en', 'BIO_METHANOL', 'Rotterdam', 'mandates.newBuyer'],
    ['SUPPLIER', 'zh', 'E_METHANOL', 'Singapore', 'mandates.newSupplier'],
  ] as const)('shows only active catalog lanes and reviews exact %s terms in %s', async (role, lang, product, port, title) => {
    await loadNamespace('desk', lang);
    await i18n.changeLanguage(lang);
    const { api, create } = fakeDesk();
    render(<MandatesPanel api={api} capabilities={capabilities({ role, proactive_enabled: true })} />);
    const add = await screen.findByRole('button', { name: label(title) });
    expect(fetchCatalog).not.toHaveBeenCalled();
    fireEvent.click(add);
    const delivery = await screen.findByRole('combobox', { name: label('mandates.fields.hub') });
    const fuel = screen.getByLabelText(label('mandates.fields.product'));
    expect(optionValues(fuel)).toEqual(['', 'B30', 'BIO_METHANOL', 'E_METHANOL']);
    choose('mandates.fields.product', product);
    expect(optionValues(delivery)).toEqual(['', port]);
    expect((delivery as HTMLSelectElement).value).toBe('');
    choose('mandates.fields.hub', port);
    choose('mandates.fields.label', 'SG / RTM');
    choose('mandates.fields.maxOrder', '100');
    choose('mandates.fields.maxDaily', '200');
    choose(role === 'BUYER' ? 'mandates.fields.maxPrice' : 'mandates.fields.spread', '0.125');
    fireEvent.click(screen.getByRole('button', { name: label('mandates.review') }));
    const review = within(await screen.findByRole('dialog'));
    expect(review.getByText(label('terms.deliveryPoint')).nextSibling?.textContent).toBe(port);
    expect(Boolean(review.queryByText(label('mandates.supplyProfileNote')))).toBe(role === 'SUPPLIER');
    expect(create).not.toHaveBeenCalled();
    expect(fetchCatalog).toHaveBeenCalledTimes(2);
  });

  it('advises on the current lot without changing the cap or preventing review', async () => {
    const { api } = fakeDesk();
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New buyer mandate' }));
    await screen.findByRole('combobox', { name: 'Delivery point' });
    choose('mandates.fields.label', 'Top-up');
    choose('mandates.fields.product', 'B30');
    choose('mandates.fields.hub', 'Singapore');
    choose('mandates.fields.maxOrder', '0.999999999999999999');
    choose('mandates.fields.maxDaily', '1');
    choose('mandates.fields.maxPrice', '0.01');
    const advisory = i18n.t('desk:mandates.belowLot', { minimum: '1' });
    expect(screen.getByText(advisory)).toBeTruthy();
    choose('mandates.fields.maxOrder', '1.00');
    expect(screen.queryByText(advisory)).toBeNull();
    choose('mandates.fields.maxOrder', '0.01');
    fireEvent.click(screen.getByRole('button', { name: 'Review and activate' }));
    const review = within(await screen.findByRole('dialog'));
    expect(review.getByText(advisory)).toBeTruthy();
    expect(review.getByText('0.01 MT')).toBeTruthy();
    expect((review.getByRole('button', { name: 'Activate mandate' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps an incompatible selection in view until the user chooses a different port', async () => {
    const { api, create } = fakeDesk();
    render(<TriggersSection api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add alert' }));
    const delivery = await screen.findByRole('combobox', { name: 'Delivery point' }) as HTMLSelectElement;
    expect(optionValues(screen.getByLabelText('Product'))).toEqual(expect.arrayContaining(['BIO_LNG', 'UCOME_B100']));
    choose('triggers.fields.product', 'B30');
    choose('triggers.fields.hub', 'Singapore');
    choose('triggers.thresholds.threshold_usd_per_mt', '674.00');
    choose('triggers.fields.product', 'BIO_LNG');
    expect(delivery.value).toBe('Singapore');
    expect(delivery.selectedOptions[0].disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByText(label('mandates.errors.unavailableMarket'))).toBeTruthy();
    choose('triggers.fields.hub', 'Rotterdam');
    fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      config: { market_product: 'BIO_LNG', delivery_point: 'Rotterdam', threshold_usd_per_mt: '674.00' },
    })));
  });

  it('reuses the market cache across alert and mandate forms', async () => {
    const { api } = fakeDesk();
    const view = render(<TriggersSection api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add alert' }));
    await screen.findByRole('combobox', { name: 'Delivery point' });
    view.unmount();
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New buyer mandate' }));
    await screen.findByRole('combobox', { name: 'Delivery point' });
    expect(fetchCatalog).toHaveBeenCalledTimes(2);
  });

  it('keeps the original product visible when editing an alert for a retired market', async () => {
    const { api, update } = fakeDesk([{
      id: 'alert-1', kind: 'price_below', enabled: true, cooldown_seconds: 1800,
      config: { market_product: 'B100', delivery_point: 'Singapore', threshold_usd_per_mt: '700' },
      created_at: '2026-12-01T00:00:00Z', last_fired_at: null,
    }]);
    render(<TriggersSection api={api} />);
    const kind = label('triggers.kinds.price_below');
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:triggers.edit', { kind }) }));
    await screen.findByRole('combobox', { name: 'Delivery point' });
    const fuel = screen.getByLabelText('Product') as HTMLSelectElement;
    expect(fuel.value).toBe('B100');
    expect(fuel.selectedOptions[0].disabled).toBe(true);
    expect(screen.getByText(label('mandates.errors.unavailableProduct'))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));
    expect(update).not.toHaveBeenCalled();
    choose('triggers.fields.product', 'B30');
    fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('alert-1', {
      config: { market_product: 'B30', delivery_point: 'Singapore', threshold_usd_per_mt: '700' },
      cooldown_seconds: 1800,
    }));
  });

  it('omits a restricted product if coverage is missing or its only port is inactive', async () => {
    fetchCatalog.mockResolvedValueOnce(json([
      products[0],
      { ...products[1], available_delivery_point_ids: undefined },
      { ...products[2], available_delivery_point_ids: ['retired'] },
    ]));
    const { api } = fakeDesk();
    render(<TriggersSection api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add alert' }));
    await screen.findByRole('combobox', { name: 'Delivery point' });
    expect(optionValues(screen.getByLabelText('Product'))).toEqual(['', 'B30']);
  });

  it('closes a stale review if late catalog data excludes the requested lane', async () => {
    let complete!: (value: Response) => void;
    fetchCatalog.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
    const { api, create } = fakeDesk();
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New buyer mandate' }));
    choose('mandates.fields.label', 'Top-up');
    const fallback = optionValues(screen.getByLabelText('Product'));
    expect(fallback).not.toContain('BIO_LNG');
    expect(fallback).not.toContain('UCOME_B100');
    expect(fallback).toContain('B100');
    choose('mandates.fields.product', 'BIO_METHANOL');
    choose('mandates.fields.hub', 'Singapore');
    choose('mandates.fields.maxOrder', '100');
    choose('mandates.fields.maxDaily', '200');
    choose('mandates.fields.maxPrice', '700');
    fireEvent.click(screen.getByRole('button', { name: 'Review and activate' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await act(async () => { complete(json(products)); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(label('mandates.errors.unavailableMarket'))).toBeTruthy();
    choose('mandates.fields.hub', 'Rotterdam');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review and activate' }));
    expect(within(screen.getByRole('dialog')).getByText('Rotterdam')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  it('preserves price, saving and quantity drafts independently when the user changes alert type', async () => {
    const { api, create } = fakeDesk();
    render(<TriggersSection api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add alert' }));
    await screen.findByRole('combobox', { name: 'Delivery point' });
    const threshold = (field: string) => (screen.getByLabelText(label(`triggers.thresholds.${field}`)) as HTMLInputElement).value;
    choose('triggers.fields.product', 'B30');
    choose('triggers.fields.hub', 'Singapore');
    choose('triggers.thresholds.threshold_usd_per_mt', '701.25');
    choose('triggers.fields.kind', 'bid_demand');
    expect(threshold('min_quantity_mt')).toBe('');
    choose('triggers.thresholds.min_quantity_mt', '500');
    choose('triggers.fields.kind', 'compliant_savings');
    expect(threshold('min_savings_usd_per_mt')).toBe('');
    choose('triggers.thresholds.min_savings_usd_per_mt', '7.25');
    choose('triggers.fields.kind', 'morning_brief');
    choose('triggers.fields.kind', 'price_above');
    expect(threshold('threshold_usd_per_mt')).toBe('701.25');
    choose('triggers.fields.kind', 'compliant_savings');
    expect(threshold('min_savings_usd_per_mt')).toBe('7.25');
    choose('triggers.fields.kind', 'bid_demand');
    expect(threshold('min_quantity_mt')).toBe('500');
    fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      config: { market_product: 'B30', delivery_point: 'Singapore', min_quantity_mt: '500' },
    })));
  });

  it('shows exact non-minute intervals in the list and editing form', async () => {
    const { api, update } = fakeDesk([{
      id: 'alert-1', kind: 'price_below', enabled: true, cooldown_seconds: 89,
      config: { market_product: 'B30', delivery_point: 'Singapore', threshold_usd_per_mt: '700' },
      created_at: '2026-12-01T00:00:00Z', last_fired_at: null,
    }]);
    render(<TriggersSection api={api} />);
    const row = await screen.findByTestId('desk-trigger');
    const interval = i18n.t('desk:triggers.cooldownSeconds', { seconds: 89 });
    expect(row.textContent).toContain(interval);
    fireEvent.click(within(row).getByRole('button', { name: /Change/ }));
    const wait = within(row).getByLabelText(label('triggers.fields.cooldown')) as HTMLSelectElement;
    expect(wait.selectedOptions[0].textContent).toBe(interval);
    expect(update).not.toHaveBeenCalled();
  });

  it('retains a saved alert if the initial list arrives late and never submits twice', async () => {
    const { api, create, list } = fakeDesk();
    let finishRead!: (alerts: DeskTrigger[]) => void;
    let finishSave!: (alert: DeskTrigger) => void;
    const created: DeskTrigger = {
      id: 'new', kind: 'morning_brief', enabled: true, cooldown_seconds: 1800,
      config: {}, created_at: '2026-12-01T00:00:00Z', last_fired_at: null,
    };
    list.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve; })).mockResolvedValue([created]);
    create.mockReturnValueOnce(new Promise((resolve) => { finishSave = resolve; }));
    render(<TriggersSection api={api} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add alert' }));
    choose('triggers.fields.kind', 'morning_brief');
    const form = screen.getByRole('form', { name: 'New alert' });
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(create).toHaveBeenCalledTimes(1);
    expect((within(form).getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { finishSave(created); });
    await act(async () => { finishRead([]); });
    expect(screen.getAllByTestId('desk-trigger')).toHaveLength(1);
  });

  it('retains typed values when the catalog is offline', async () => {
    fetchCatalog.mockRejectedValueOnce(new TypeError('Offline'));
    const { api, create } = fakeDesk();
    render(<TriggersSection api={api} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add alert' })); });
    choose('triggers.fields.product', 'B30');
    choose('triggers.fields.hub', 'Singapore');
    choose('triggers.thresholds.threshold_usd_per_mt', '720');
    fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({
      config: { market_product: 'B30', delivery_point: 'Singapore', threshold_usd_per_mt: '720' },
    })));
  });
});
