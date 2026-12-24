import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';

import { TradeTape } from '../components/TradeTape';
import i18n, { loadNamespace } from '../i18n';
import { renderWithProviders } from './test-utils';
import { queuePublicMarketRefresh } from '../services/publicMarketSync';

const tradeTapeList = vi.fn();

vi.mock('../services/api', () => ({
  api: {
    tradeTape: {
      list: (...args: unknown[]) => tradeTapeList(...args),
    },
  },
}));

describe('TradeTape status copy', () => {
  beforeEach(async () => {
    await loadNamespace('trading');
    await i18n.changeLanguage('en');
    tradeTapeList.mockReset();
    tradeTapeList.mockResolvedValue({ items: [], total: 0, market_hours: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses 24-hour marketplace history copy instead of market-closed status', async () => {
    renderWithProviders(<TradeTape marketProduct="BIO_METHANOL" region="Singapore" availability="SPOT" />);

    await waitFor(() => {
      expect(screen.getByText(/last 7 days in this region. The market is open 24 hours a day/)).toBeTruthy();
    });

    expect(screen.getByText('No confirmed trades in the last 7 days')).toBeTruthy();
    expect(screen.queryByText('Unavailable')).toBeNull();
    expect(screen.queryByText('Live · 7D history')).toBeNull();
    expect(tradeTapeList).toHaveBeenCalledWith({
      fuel_type: undefined,
      market_product: 'BIO_METHANOL',
      delivery_point_id: undefined,
      region: 'Singapore',
      availability_window: 'SPOT',
      limit: 20,
    });
  });

  it('uses exact delivery point filtering when a catalog delivery point id is available', async () => {
    renderWithProviders(
      <TradeTape
        marketProduct="BIO_METHANOL"
        deliveryPointId="dp-singapore"
        region="Singapore"
        availability="SPOT"
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/last 7 days at this delivery point. The market is open 24 hours a day/)).toBeTruthy();
      expect(tradeTapeList).toHaveBeenCalledWith({
        fuel_type: undefined,
        market_product: 'BIO_METHANOL',
        delivery_point_id: 'dp-singapore',
        region: undefined,
        availability_window: 'SPOT',
        limit: 20,
      });
    });
  });

  it('shows confirmed B100 trades with their exact product filter and no generic grade fallback', async () => {
    tradeTapeList.mockResolvedValue({ items: [{
      id: 'b100-trade', market_product: 'UCOME_B100', fuel_type: 'FAME', fuel_grade: 'UCOME',
      region: 'Singapore', quantity_mt: 450, price_per_mt_usd: 1125.5,
      confirmed_at: new Date().toISOString(), availability_window: 'SPOT', provenance_kind: 'CONFIRMED_TRADE',
    }], total: 1 });
    renderWithProviders(<TradeTape fuelType="FAME" marketProduct="UCOME_B100" deliveryPointId="singapore" availability="SPOT" />);
    expect(await screen.findByText('UCOME B100')).toBeTruthy();
    expect(screen.getByText('450 MT')).toBeTruthy();
    expect(screen.getByText('$1,125.5/MT')).toBeTruthy();
    expect(screen.queryByText('Other grade')).toBeNull();
    expect(tradeTapeList).toHaveBeenCalledWith(expect.objectContaining({ fuel_type: 'FAME', market_product: 'UCOME_B100', delivery_point_id: 'singapore' }));
  });

  it('pauses polling while hidden and refreshes immediately when visible', async () => {
    let poll: (() => void) | undefined;
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    vi.spyOn(window, 'setInterval').mockImplementation(((handler: TimerHandler, timeout?: number) => {
      if (timeout === 30_000 && typeof handler === 'function') poll = handler as () => void;
      return 1;
    }) as typeof window.setInterval);

    renderWithProviders(<TradeTape marketProduct="BIO_METHANOL" region="Singapore" availability="SPOT" />);
    await waitFor(() => expect(tradeTapeList).toHaveBeenCalledTimes(1));
    expect(poll).toBeTypeOf('function');

    hidden.mockReturnValue(true);
    await act(async () => { poll?.(); });
    expect(tradeTapeList).toHaveBeenCalledTimes(1);

    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(tradeTapeList).toHaveBeenCalledTimes(2));
  }, 30_000);

  it('says that a failed first load failed, and keeps the panel while it retries', async () => {
    let finish!: (value: unknown) => void;
    tradeTapeList
      .mockRejectedValueOnce(new Error('Tape unavailable'))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    renderWithProviders(<TradeTape marketProduct="BIO_METHANOL" region="Singapore" availability="SPOT" />);

    expect(await screen.findByText('Recent trades could not be loaded.')).toBeTruthy();
    expect(screen.queryByText(/0 trades|No confirmed trades/)).toBeNull();
    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    act(() => { retry.click(); });
    expect(document.activeElement).toBe(retry);
    expect(retry.textContent).toBe('Loading trade tape...');
    await act(async () => { finish({ items: [], total: 0 }); });
    expect(screen.getByText('No confirmed trades in the last 7 days')).toBeTruthy();
    expect(screen.queryByText('Recent trades could not be loaded.')).toBeNull();
  });

  it('clears the prior scope total when a new scope fails to load', async () => {
    tradeTapeList
      .mockResolvedValueOnce({ items: [], total: 7, market_hours: false })
      .mockRejectedValueOnce(new Error('Tape unavailable'));

    const view = renderWithProviders(
      <TradeTape marketProduct="BIO_METHANOL" region="Singapore" availability="SPOT" />,
    );
    expect(await screen.findByText('7 trades')).toBeTruthy();

    view.rerender(<TradeTape marketProduct="E_METHANOL" region="Singapore" availability="SPOT" />);

    expect(await screen.findByText('Recent trades could not be loaded.')).toBeTruthy();
    expect(screen.queryByText('7 trades')).toBeNull();
  }, 30_000);

  it('keeps demo trade badges visible while ignoring market-hours status', async () => {
    tradeTapeList.mockResolvedValue({
      items: [{
        id: 'demo-trade-1',
        market_product: 'BIO_METHANOL',
        fuel_type: 'Methanol',
        fuel_grade: 'Bio',
        region: 'Singapore',
        quantity_mt: 1200.5,
        price_per_mt_usd: 710.25,
        confirmed_at: new Date().toISOString(),
        availability_window: 'SPOT',
        provenance_kind: 'DEMO_SEED',
      }],
      total: 1,
      market_hours: false,
    });

    renderWithProviders(<TradeTape marketProduct="BIO_METHANOL" region="Singapore" availability="SPOT" />);

    await waitFor(() => {
      expect(screen.getByText(/last 7 days in this region. The market is open 24 hours a day/)).toBeTruthy();
    });

    expect(screen.getByText('Demo')).toBeTruthy();
    expect(screen.getByText('1,200.5 MT')).toBeTruthy();
    expect(screen.getByText('$710.25/MT')).toBeTruthy();
    expect(screen.getByLabelText('Demo activity seeded for platform preview. Not user-posted liquidity.')).toBeTruthy();
    expect(screen.queryByText('Unavailable')).toBeNull();
  });

  it.each(['B30', 'B100'])('shows %s without a redundant Other grade badge', async (product) => {
    tradeTapeList.mockResolvedValue({ items: [{
      id: 'biofuel-trade', market_product: product, fuel_type: 'Biofuel', fuel_grade: product,
      region: 'Singapore', quantity_mt: '1000', price_per_mt_usd: '1105',
      confirmed_at: new Date().toISOString(), availability_window: 'SPOT', provenance_kind: 'DEMO_SEED',
    }], total: 1, market_hours: false });
    renderWithProviders(<TradeTape marketProduct={product} region="Singapore" availability="SPOT" />);
    expect(await screen.findByText(product)).toBeTruthy();
    expect(screen.queryByText('Other grade')).toBeNull();
  });

  it('renders minute, hour, and day relative times naturally in Chinese', async () => {
    await i18n.changeLanguage('zh');
    const now = Date.now();
    const trade = {
      market_product: 'BIO_METHANOL',
      fuel_type: 'Methanol',
      fuel_grade: 'Bio',
      region: 'Singapore',
      quantity_mt: 1000,
      price_per_mt_usd: 710,
      availability_window: 'SPOT',
      provenance_kind: 'CONFIRMED_TRADE' as const,
    };
    tradeTapeList.mockResolvedValue({
      items: [
        { ...trade, id: 'trade-minutes', confirmed_at: new Date(now - (5 * 60_000) - 1_000).toISOString() },
        { ...trade, id: 'trade-hours', confirmed_at: new Date(now - (2 * 60 * 60_000) - 1_000).toISOString() },
        { ...trade, id: 'trade-days', confirmed_at: new Date(now - (3 * 24 * 60 * 60_000) - 1_000).toISOString() },
      ],
      total: 3,
      market_hours: false,
    });

    renderWithProviders(<TradeTape marketProduct="BIO_METHANOL" region="Singapore" availability="SPOT" />);

    expect(await screen.findByText('5分钟前')).toBeTruthy();
    expect(screen.getByText('2小时前')).toBeTruthy();
    expect(screen.getByText('3天前')).toBeTruthy();
    expect(screen.queryByText('5m')).toBeNull();
  });

  it('forces a fresh event read while an ordinary request is pending and ignores the stale result', async () => {
    let resolveStaleRequest!: (value: { items: unknown[]; total: number; market_hours: boolean }) => void;
    const staleRequest = new Promise<{ items: unknown[]; total: number; market_hours: boolean }>(resolve => {
      resolveStaleRequest = resolve;
    });
    const trade = {
      market_product: 'BIO_METHANOL',
      fuel_type: 'Methanol',
      fuel_grade: 'Bio',
      region: 'Singapore',
      quantity_mt: 100,
      confirmed_at: new Date().toISOString(),
      availability_window: 'SPOT',
      provenance_kind: 'CONFIRMED_TRADE',
    };
    tradeTapeList
      .mockImplementationOnce(() => staleRequest)
      .mockResolvedValueOnce({
        items: [{ ...trade, id: 'fresh-trade', price_per_mt_usd: 720 }],
        total: 1,
        market_hours: true,
      });

    renderWithProviders(<TradeTape marketProduct="BIO_METHANOL" region="Singapore" availability="SPOT" />);
    await waitFor(() => expect(tradeTapeList).toHaveBeenCalledTimes(1));

    vi.useFakeTimers();
    try {
      await act(async () => {
        queuePublicMarketRefresh();
        await vi.advanceTimersByTimeAsync(500);
      });
    } finally {
      vi.useRealTimers();
    }

    await waitFor(() => expect(tradeTapeList).toHaveBeenCalledTimes(2));
    expect(tradeTapeList).toHaveBeenLastCalledWith(expect.objectContaining({
      market_product: 'BIO_METHANOL',
    }), { force: true });
    expect(await screen.findByText('$720/MT')).toBeTruthy();

    await act(async () => {
      resolveStaleRequest({
        items: [{ ...trade, id: 'stale-trade', price_per_mt_usd: 600 }],
        total: 1,
        market_hours: true,
      });
      await staleRequest;
    });
    expect(screen.getByText('$720/MT')).toBeTruthy();
    expect(screen.queryByText('$600/MT')).toBeNull();
  });

});
