import React from 'react';
import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { renderWithProviders } from './test-utils';
import { TradeHistoryPage } from '../components/TradeHistoryPage';
import { announcePriceAlertTriggered } from '../services/priceAlertEvents';

const apiMock = vi.hoisted(() => ({
  ApiError: class extends Error {},
  addToast: vi.fn(),
  alertsCreate: vi.fn(),
  alertsList: vi.fn(),
  alertsDelete: vi.fn(),
  products: vi.fn(),
  deliveryPoints: vi.fn(),
}));
vi.mock('../services/api', () => ({ ApiError: apiMock.ApiError, api: {
  alerts: { list: apiMock.alertsList, create: apiMock.alertsCreate, delete: apiMock.alertsDelete },
  catalog: { products: apiMock.products, deliveryPoints: apiMock.deliveryPoints },
  trades: { myTrades: vi.fn() },
  prices: { getReference: vi.fn() },
} }));
vi.mock('../components/MyTrades', () => ({ MyTrades: () => null }));
vi.mock('../components/Toast', () => ({ useToast: () => ({ addToast: apiMock.addToast }) }));

const alert = (overrides: Record<string, unknown>) => ({
  id: 'alert-1', product_id: 'methanol', product_name: 'Bio-Methanol', direction: 'above',
  threshold_usd: 700, is_active: true, ...overrides,
});

describe('trade history price alerts', () => {
  beforeEach(() => vi.resetAllMocks());
  it('preserves the last alert on refresh failure and shows a retry', async () => {
    apiMock.products.mockResolvedValue([]);
    apiMock.deliveryPoints.mockResolvedValue([]);
    apiMock.alertsList.mockResolvedValueOnce([alert({ delivery_point_id: 'port-a' })])
      .mockRejectedValueOnce(new Error('Service unavailable')).mockResolvedValueOnce([]);

    renderWithProviders(<TradeHistoryPage />, { route: '/app/trades?tab=alerts', path: '/app/trades' });
    await screen.findByText('Bio-Methanol');
    expect(screen.getByText('port-a')).toBeTruthy();
    act(() => announcePriceAlertTriggered());
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Bio-Methanol')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('No Alerts Set')).toBeTruthy();
  });

  it('shows the alert list when a catalog request fails', async () => {
    apiMock.products.mockRejectedValueOnce(new Error('Catalog unavailable'));
    apiMock.deliveryPoints.mockResolvedValue([]);
    apiMock.alertsList.mockResolvedValueOnce([alert({})]);
    renderWithProviders(<TradeHistoryPage />, { route: '/app/trades?tab=alerts', path: '/app/trades' });
    expect(await screen.findByText('Bio-Methanol')).toBeTruthy();
    expect(screen.queryByText('No Alerts Set')).toBeNull();
  });

  it('reloads the alert list when an alert fires while the tab is open', async () => {
    apiMock.products.mockResolvedValue([]);
    apiMock.deliveryPoints.mockResolvedValue([]);
    apiMock.alertsList
      .mockResolvedValueOnce([alert({})])
      .mockResolvedValue([alert({ is_active: false, triggered_at: '2026-10-28T09:00:00Z' })]);

    renderWithProviders(<TradeHistoryPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Alerts' }));
    expect(await screen.findByText('Active')).toBeTruthy();

    act(() => announcePriceAlertTriggered());

    expect(await screen.findByText('Triggered')).toBeTruthy();
    expect(apiMock.alertsList).toHaveBeenCalledTimes(2);
  });

  it('drops a deleted alert at once, and keeps one whose deletion failed', async () => {
    apiMock.products.mockResolvedValue([]);
    apiMock.deliveryPoints.mockResolvedValue([]);
    apiMock.alertsList
      .mockResolvedValueOnce([alert({}), alert({ id: 'alert-2', product_name: 'E-Methanol' })])
      .mockRejectedValue(new Error('Service unavailable'));
    apiMock.alertsDelete.mockRejectedValueOnce(new Error('Refused')).mockResolvedValue(undefined);
    renderWithProviders(<TradeHistoryPage />, { route: '/app/trades?tab=alerts', path: '/app/trades' });
    await screen.findByText('Bio-Methanol');

    const [first] = screen.getAllByRole('button', { name: 'Delete alert' }) as HTMLButtonElement[];
    fireEvent.click(first);
    await waitFor(() => expect(first.disabled).toBe(false));
    expect(screen.getByText('Bio-Methanol')).toBeTruthy();

    fireEvent.click(first);
    await waitFor(() => expect(screen.queryByText('Bio-Methanol')).toBeNull());
    expect(screen.getByText('E-Methanol')).toBeTruthy();
  });

  const openForm = async () => {
    apiMock.products.mockResolvedValue([{ id: 'methanol', name: 'Bio-Methanol', is_active: true }]);
    apiMock.deliveryPoints.mockResolvedValue([]);
    apiMock.alertsList.mockResolvedValue([]);
    renderWithProviders(<TradeHistoryPage />, { route: '/app/trades?tab=alerts', path: '/app/trades' });
    await screen.findByText('No Alerts Set');
    const [create] = screen.getAllByRole('button', { name: 'Create Alert' }) as HTMLButtonElement[];
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
  };

  it('names the missing field and moves focus to it', async () => {
    await openForm();
    const fuel = screen.getByLabelText('Fuel Type');
    const price = screen.getByLabelText('Target Price (USD/MT)');
    expect(document.activeElement).toBe(fuel);
    expect(screen.queryByRole('button', { name: 'Create Alert' })).toBeNull();

    const set = screen.getByRole('button', { name: 'Set alert' });
    set.focus();
    fireEvent.click(set);
    expect(document.activeElement).toBe(fuel);
    expect(document.getElementById(fuel.getAttribute('aria-describedby')!)?.textContent).toBe('Choose a fuel.');
    expect(document.getElementById(price.getAttribute('aria-describedby')!)?.textContent).toBe('Enter a price above 0.');

    fireEvent.change(fuel, { target: { value: 'methanol' } });
    expect(fuel.getAttribute('aria-invalid')).toBeNull();
    fireEvent.click(set);
    expect(document.activeElement).toBe(price);
    expect(apiMock.alertsCreate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(screen.getAllByRole('button', { name: 'Create Alert' })[0]);
  });

  it.each([
    ['a refusal', () => new apiMock.ApiError('Raw server text'), 'Alert not saved', 1],
    ['a lost answer', () => new Error('Failed to fetch'), 'Alert not confirmed', 2],
  ])('keeps the entries after %s and says only what is known', async (_case, error, title, reads) => {
    await openForm();
    apiMock.alertsCreate.mockRejectedValueOnce(error());
    fireEvent.change(screen.getByLabelText('Fuel Type'), { target: { value: 'methanol' } });
    const price = screen.getByLabelText('Target Price (USD/MT)') as HTMLInputElement;
    fireEvent.change(price, { target: { value: '700' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set alert' }));
    await waitFor(() => expect(apiMock.addToast).toHaveBeenCalledWith(expect.objectContaining({ title })));
    expect(apiMock.addToast.mock.calls[0][0].message).not.toContain(error().message);
    expect(price.value).toBe('700');
    await waitFor(() => expect(apiMock.alertsList).toHaveBeenCalledTimes(reads));
  });

  it('says why Create Alert waits while the catalog loads', async () => {
    apiMock.products.mockReturnValue(new Promise(() => undefined));
    apiMock.deliveryPoints.mockResolvedValue([]);
    apiMock.alertsList.mockResolvedValue([alert({})]);
    renderWithProviders(<TradeHistoryPage />, { route: '/app/trades?tab=alerts', path: '/app/trades' });
    const create = await screen.findByRole('button', { name: 'Create Alert' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(document.getElementById(create.getAttribute('aria-describedby')!)?.textContent).toBe('Loading fuels and ports…');
  });

  it('keeps the tab in the address', async () => {
    apiMock.products.mockResolvedValue([]);
    apiMock.deliveryPoints.mockResolvedValue([]);
    apiMock.alertsList.mockResolvedValue([]);
    const Address = () => <output>{useLocation().search}</output>;
    renderWithProviders(<><TradeHistoryPage /><Address /></>, { route: '/app/trades', path: '/app/trades' });
    fireEvent.click(await screen.findByRole('button', { name: 'Alerts' }));
    expect(screen.getByText('?tab=alerts')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Alerts' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Blotter' }));
    expect(screen.getByText('?tab=blotter')).toBeTruthy();
  });

  it('opens on the alerts tab when the address asks for it', async () => {
    apiMock.products.mockResolvedValue([]);
    apiMock.deliveryPoints.mockResolvedValue([]);
    apiMock.alertsList.mockResolvedValue([alert({})]);

    renderWithProviders(<TradeHistoryPage />, { route: '/app/trades?tab=alerts', path: '/app/trades' });

    await waitFor(() => expect(apiMock.alertsList).toHaveBeenCalled());
    expect(await screen.findByText('Bio-Methanol')).toBeTruthy();
  });
});
