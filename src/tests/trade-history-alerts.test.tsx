import React from 'react';
import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from './test-utils';
import { TradeHistoryPage } from '../components/TradeHistoryPage';
import { announcePriceAlertTriggered } from '../services/priceAlertEvents';

const apiMock = vi.hoisted(() => ({
  alertsList: vi.fn(),
  alertsDelete: vi.fn(),
  products: vi.fn(),
  deliveryPoints: vi.fn(),
}));
vi.mock('../services/api', () => ({ api: {
  alerts: { list: apiMock.alertsList, create: vi.fn(), delete: apiMock.alertsDelete },
  catalog: { products: apiMock.products, deliveryPoints: apiMock.deliveryPoints },
  trades: { myTrades: vi.fn() },
  prices: { getReference: vi.fn() },
} }));
vi.mock('../components/MyTrades', () => ({ MyTrades: () => null }));
vi.mock('../components/Toast', () => ({ useToast: () => ({ addToast: vi.fn() }) }));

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

  it('opens on the alerts tab when the address asks for it', async () => {
    apiMock.products.mockResolvedValue([]);
    apiMock.deliveryPoints.mockResolvedValue([]);
    apiMock.alertsList.mockResolvedValue([alert({})]);

    renderWithProviders(<TradeHistoryPage />, { route: '/app/trades?tab=alerts', path: '/app/trades' });

    await waitFor(() => expect(apiMock.alertsList).toHaveBeenCalled());
    expect(await screen.findByText('Bio-Methanol')).toBeTruthy();
  });
});
