import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';

import { renderWithProviders } from './test-utils';
import { WatchlistPage } from '../components/WatchlistPage';
import i18n, { loadNamespace } from '../i18n';

const removeTarget = vi.hoisted(() => vi.fn());

vi.mock('../hooks/useWatchlist', () => ({
  useWatchlist: () => ({
    radar: {
      id: 'radar-1',
      name: 'Watchlist',
      kind: 'RADAR_DEFAULT',
      unread_event_count: 2,
      latest_event_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      slices: [
        {
          id: 'slice-1',
          target_type: 'SLICE',
          market_product_code: 'BIO_METHANOL',
          delivery_point_id: 'dp-1',
          delivery_point_name: 'Singapore',
          availability_window_code: 'SPOT',
          active_order_count: 3,
          unread_event_count: 2,
          latest_event_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
          pins: [
            {
              id: 'pin-1',
              target_type: 'PIN',
              market_product_code: 'BIO_METHANOL',
              delivery_point_id: 'dp-1',
              delivery_point_name: 'Singapore',
              availability_window_code: 'SPOT',
              order_id: 'ask-1',
              snapshot_price_per_mt_usd: 1080,
              snapshot_quantity_mt: 1000,
              snapshot_remaining_quantity_mt: 600,
              snapshot_status: 'PARTIALLY_FILLED',
              snapshot_side: 'ASK',
              snapshot_market_product: 'Bio Methanol',
              snapshot_delivery_point_name: 'Singapore',
              snapshot_availability_window: 'SPOT',
              snapshot_counterparty_label: null,
              active_order_count: 0,
              unread_event_count: 1,
              latest_event_at: new Date().toISOString(),
              created_at: new Date().toISOString(),
            },
          ],
        },
      ],
    },
    events: [
      {
        id: 'event-1',
        watchlist_id: 'radar-1',
        watchlist_target_id: 'slice-1',
        target_type: 'SLICE',
        event_type: 'SLICE_NEW_ORDER',
        // The backend builds numeric payloads with float(), so the value
        // arrives as a JSON number.
        event_payload: { side: 'ASK', price_per_mt_usd: 1080.25 },
        is_read: false,
        created_at: '2026-04-13T12:00:00Z',
      },
      {
        id: 'event-2',
        watchlist_id: 'radar-1',
        watchlist_target_id: 'pin-1',
        target_type: 'PIN',
        event_type: 'PIN_PARTIALLY_FILLED',
        event_payload: { new_remaining_quantity_mt: 600.5 },
        is_read: false,
        created_at: '2026-04-13T12:05:00Z',
      },
    ],
    loading: false,
    error: null,
    trackedSliceKeys: new Set(['BIO_METHANOL::dp-1::SPOT']),
    pinnedOrderIds: new Set(['ask-1']),
    nextCursor: null,
    refresh: vi.fn(),
    loadMoreEvents: vi.fn(),
    toggleSlice: vi.fn(),
    togglePin: vi.fn(),
    removeTarget,
    markEventRead: vi.fn(),
  }),
}));

describe('WatchlistPage', () => {
  beforeEach(async () => {
    await loadNamespace('trading');
    await i18n.changeLanguage('en');
  });

  it('renders market slices, pinned orders, and event feed', () => {
    renderWithProviders(<WatchlistPage />);

    expect(screen.getByRole('heading', { name: /Everything you are watching, in one place\./i })).toBeTruthy();
    expect(screen.getAllByText(/Bio Methanol · Singapore · Spot/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/No Watchlist activity yet/i)).toBeNull();
    expect(screen.getAllByText(/New ask entered the slice at \$1,080.25/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Pinned order partially filled.*600.5 MT/i).length).toBeGreaterThan(0);
    expect(screen.queryByText('Unknown')).toBeNull();
    expect(screen.getAllByRole('button', { name: /mark read/i }).length).toBeGreaterThan(0);
  });

  it('keeps each control disabled until its own removal ends', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const ends: Array<() => void> = [];
    removeTarget.mockImplementation(() => new Promise<void>((resolve) => { ends.push(resolve); }));
    renderWithProviders(<WatchlistPage />);

    const unpin = screen.getByRole('button', { name: 'Unpin' }) as HTMLButtonElement;
    const untrack = screen.getByRole('button', { name: 'Untrack' }) as HTMLButtonElement;
    fireEvent.click(unpin);
    fireEvent.click(untrack);
    expect(removeTarget.mock.calls.map(([id]) => id)).toEqual(['pin-1', 'slice-1']);
    expect([unpin.disabled, untrack.disabled]).toEqual([true, true]);
    await act(async () => ends[1]());
    expect([unpin.disabled, untrack.disabled]).toEqual([true, false]);
    await act(async () => ends[0]());
    expect(unpin.disabled).toBe(false);
  });

  it('renders the watchlist workflow and event descriptions in Chinese', async () => {
    await i18n.changeLanguage('zh');

    renderWithProviders(<WatchlistPage />);

    expect(screen.getByRole('heading', { name: '所有关注内容，尽在一处。' })).toBeTruthy();
    expect(screen.getAllByText(/Bio Methanol · Singapore · 现货/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/此市场组合新增卖单，价格为 \$1,080\.25。/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/New ask entered/i)).toBeNull();
  });
});
