import React from 'react';
import { fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SupplierDemandFeed } from '../components/SupplierDemandFeed';
import { renderWithProviders } from './test-utils';

const listBidsMock = vi.fn();

vi.mock('../services/api', () => ({
  api: {
    orderbook: {
      listBidsPaged: (...args: unknown[]) => listBidsMock(...args),
    },
  },
}));

describe('SupplierDemandFeed', () => {
  beforeEach(() => {
    listBidsMock.mockReset();
    listBidsMock.mockResolvedValue({ items: [
      {
        id: 'bid-1',
        side: 'BID',
        fuel_type: 'Methanol',
        fuel_grade: 'Bio',
        region: 'Singapore',
        quantity_mt: 2500,
        price_per_mt_usd: 720,
        availability_window: 'SPOT',
        status: 'OPEN',
        created_at: '2026-04-13T00:00:00Z',
      },
    ], total: 1, skip: 0, limit: 5 });
  });

  it('renders active buyer bids as supplier demand shortcuts', async () => {
    const onNavigate = vi.fn();

    renderWithProviders(<SupplierDemandFeed onNavigate={onNavigate} />);

    expect(await screen.findByText('1 active bid')).toBeTruthy();
    expect(screen.getByText('Methanol')).toBeTruthy();
    expect(screen.getByText('Bio')).toBeTruthy();
    expect(screen.getByText('2,500 MT')).toBeTruthy();
    expect(screen.getByText('$720/MT')).toBeTruthy();
    expect(screen.getByText('Singapore • Spot')).toBeTruthy();
    expect(listBidsMock).toHaveBeenCalledTimes(1);
    expect(listBidsMock).toHaveBeenCalledWith({ skip: 0, limit: 5 });

    fireEvent.click(screen.getByRole('button', { name: /Methanol/i }));
    expect(onNavigate).toHaveBeenCalledWith('MARKETPLACE');
  });

  it.each(['B30', 'B100'])('shows %s without a redundant Other grade badge', async (product) => {
    listBidsMock.mockResolvedValue({ items: [{
      id: 'biofuel-bid', side: 'BID', market_product: product, fuel_type: 'Biofuel', fuel_grade: product,
      region: 'Singapore', quantity_mt: 2500, price_per_mt_usd: 1105,
      availability_window: 'SPOT', status: 'OPEN', created_at: '2026-09-25T00:00:00Z',
    }], total: 1, skip: 0, limit: 5 });
    renderWithProviders(<SupplierDemandFeed onNavigate={vi.fn()} />);
    expect(await screen.findByText(product)).toBeTruthy();
    expect(screen.queryByText('Other grade')).toBeNull();
  });

  it.each([['DEMO_ONLY', 'Demo'], ['MIXED', 'Mixed'], ['REAL_ONLY', null]])('shows where a %s bid comes from', async (demo_status, label) => {
    listBidsMock.mockResolvedValue({ items: [{
      id: 'bid', side: 'BID', market_product: 'B30', fuel_type: 'Biofuel', fuel_grade: 'B30', demo_status,
      region: 'Singapore', quantity_mt: 2500, price_per_mt_usd: 1105,
      availability_window: 'SPOT', status: 'OPEN', created_at: '2026-09-25T00:00:00Z',
    }], total: 1, skip: 0, limit: 5 });
    renderWithProviders(<SupplierDemandFeed onNavigate={vi.fn()} />);
    await screen.findByText('B30');
    expect(['Demo', 'Mixed'].filter(text => screen.queryByText(text))).toEqual(label ? [label] : []);
  });

  it('shows the empty buyer demand state when no open bids are visible', async () => {
    listBidsMock.mockResolvedValueOnce({ items: [], total: 0, skip: 0, limit: 5 });

    renderWithProviders(<SupplierDemandFeed onNavigate={() => undefined} />);

    expect(await screen.findByText(/No buyer demand matches your profile yet/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View all demand in Orderbook' })).toBeTruthy();
  });

  it('says that demand did not load, and loads it again on request', async () => {
    listBidsMock.mockRejectedValueOnce(new Error('backend unavailable'));

    renderWithProviders(<SupplierDemandFeed onNavigate={() => undefined} />);

    expect((await screen.findByRole('alert')).textContent).toContain('Buyer demand did not load.');
    expect(screen.queryByText(/No buyer demand matches your profile yet/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('1 active bid')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
