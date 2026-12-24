import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { renderWithProviders } from './test-utils';
import { WatchlistPage } from '../components/WatchlistPage';
import { ToastProvider } from '../components/Toast';
import i18n, { loadNamespace } from '../i18n';

const removeTarget = vi.hoisted(() => vi.fn());
const markEventRead = vi.hoisted(() => vi.fn());
const loadMoreEvents = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
const feed = vi.hoisted(() => ({ error: false, nextCursor: null as string | null }));
const renderPage = () => renderWithProviders(<ToastProvider><WatchlistPage /></ToastProvider>);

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
    error: feed.error,
    trackedSliceKeys: new Set(['BIO_METHANOL::dp-1::SPOT']),
    pinnedOrderIds: new Set(['ask-1']),
    nextCursor: feed.nextCursor,
    refresh,
    loadMoreEvents,
    toggleSlice: vi.fn(),
    togglePin: vi.fn(),
    removeTarget,
    markEventRead,
  }),
}));

describe('WatchlistPage', () => {
  beforeEach(async () => {
    [removeTarget, markEventRead, loadMoreEvents, refresh].forEach((mock) => mock.mockReset());
    Object.assign(feed, { error: false, nextCursor: null });
    await loadNamespace('trading');
    await i18n.changeLanguage('en');
  });

  it('renders market slices, pinned orders, and event feed', () => {
    renderPage();

    expect(screen.getByRole('heading', { name: /Everything you are watching, in one place\./i })).toBeTruthy();
    expect(screen.getAllByText(/Bio Methanol · Singapore · Spot/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/No Watchlist activity yet/i)).toBeNull();
    expect(screen.getAllByText(/New ask entered the slice at \$1,080.25/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Pinned order partially filled.*600.5 MT/i).length).toBeGreaterThan(0);
    expect(screen.queryByText('Unknown')).toBeNull();
    expect(screen.getAllByRole('button', { name: /mark read/i }).length).toBeGreaterThan(0);
  });

  it('asks before a removal and sends nothing when the user goes back', () => {
    renderPage();
    const untrack = screen.getByRole('button', { name: 'Untrack' });
    untrack.focus();
    fireEvent.click(untrack);
    const dialog = screen.getByRole('dialog', { name: 'Remove Bio Methanol · Singapore · Spot from Watchlist?' });
    expect(dialog.textContent).toContain('Its pinned orders are removed from this page too.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(removeTarget).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(untrack);
  });

  it('keeps the dialog busy until the server accepts, then moves focus to the market', async () => {
    let accept!: () => void;
    let end!: () => void;
    removeTarget.mockImplementation(async (_id: string, leave: (drop: () => void) => Promise<void>) => {
      await new Promise<void>((resolve) => { accept = resolve; });
      await leave(() => undefined);
      await new Promise<void>((resolve) => { end = resolve; });
    });
    renderPage();
    const unpin = screen.getByRole('button', { name: 'Unpin' }) as HTMLButtonElement;
    unpin.focus();
    fireEvent.click(unpin);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(removeTarget.mock.calls.map(([id]) => id)).toEqual(['pin-1']);
    expect((screen.getByRole('button', { name: /processing/i }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => accept());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(unpin.disabled).toBe(true);
    expect(document.activeElement?.tagName).toBe('H2');
    await act(async () => end());
    expect(unpin.disabled).toBe(false);
  });

  it('does not claim an outcome when a removal fails, and reads the list again', async () => {
    removeTarget.mockRejectedValue(new Error('Failed to fetch'));
    renderPage();
    const unpin = screen.getByRole('button', { name: 'Unpin' });
    unpin.focus();
    fireEvent.click(unpin);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect((await screen.findAllByText(/If Bio Methanol is still on your Watchlist, try again\./)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(unpin);
  });

  it('offers a retry when the Watchlist did not load', () => {
    feed.error = true;
    renderPage();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Your Watchlist did not load.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try Again' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('shows that more events load, and says when they did not', async () => {
    feed.nextCursor = 'cursor-2';
    let fail!: () => void;
    loadMoreEvents.mockImplementation(() => new Promise((_, reject) => { fail = () => reject(new Error('Offline')); }));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Load more events' }));
    expect((screen.getByRole('button', { name: 'Loading more…' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fail());
    expect(screen.getByRole('alert').textContent).toBe('More events did not load. Try again.');
    expect((screen.getByRole('button', { name: 'Load more events' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('holds a Mark read button while its request runs, and reports a failure', async () => {
    let fail!: () => void;
    markEventRead.mockImplementation(() => new Promise((_, reject) => { fail = () => reject(new Error('Offline')); }));
    renderPage();
    const [first, second] = screen.getAllByRole('button', { name: 'Mark read' }) as HTMLButtonElement[];
    fireEvent.click(first);
    expect([first.disabled, second.disabled]).toEqual([true, false]);
    await act(async () => fail());
    await waitFor(() => expect(first.disabled).toBe(false));
    expect(screen.getAllByText('Event may still be unread').length).toBeGreaterThan(0);
  });

  it('renders the watchlist workflow and event descriptions in Chinese', async () => {
    await i18n.changeLanguage('zh');

    renderPage();

    expect(screen.getByRole('heading', { name: '所有关注内容，尽在一处。' })).toBeTruthy();
    expect(screen.getAllByText(/Bio Methanol · Singapore · 现货/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/此市场组合新增卖单，价格为 \$1,080\.25。/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/New ask entered/i)).toBeNull();
  });
});
