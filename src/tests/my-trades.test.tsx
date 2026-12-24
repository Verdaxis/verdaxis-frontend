import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router-dom';

import { renderWithProviders as renderAt } from './test-utils';
import { MyTrades } from '../components/MyTrades';
import i18n from '../i18n';
import { setAccessToken } from '../services/authToken';
import { clearOwnTradeActions, isOwnTradeAction } from '../services/ownTradeActions';

const { myTradesPagedMock, confirmMock, declineMock, addToastMock, TestApiOutcomeUnknownError } = vi.hoisted(() => ({
  myTradesPagedMock: vi.fn(),
  confirmMock: vi.fn(),
  declineMock: vi.fn(),
  addToastMock: vi.fn(),
  TestApiOutcomeUnknownError: class extends Error {},
}));
const makeTradePage = (id: string, buyerName: string, status: string, isAnonymous = false) => ({
  items: [{
    id,
    buyer_id: 'buyer-org',
    seller_id: 'seller-org',
    buyer_name: buyerName,
    seller_name: `${buyerName} seller`,
    initiated_by: 'BUYER',
    is_anonymous: isAnonymous,
    quantity_mt: 100,
    price_per_mt_usd: 700,
    status,
    commission_rate_pct: 0,
    created_at: '2026-04-12T00:00:00Z',
    fuel_type: 'Methanol',
    region: 'Asia',
  }],
  total: 1,
  skip: 0,
  limit: 20,
});
const namespaceControl = vi.hoisted(() => ({
  ready: true,
  fuelTermsReady: true,
  t: (key: string) => {
    if (key === 'myTrades.note.offPlatform') return 'Off-platform after confirmation';
    if (key === 'myTrades.error.message') return '无法加载交易，请重试。';
    return key;
  },
}));
const sseControl = vi.hoisted(() => ({
  handler: null as ((event?: string) => void) | null,
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'user-1', role: 'SUPPLIER', organization_id: 'seller-org' },
    isAuthenticated: true,
  }),
}));

vi.mock('../hooks/useSSE', () => ({
  useSSE: (_topic: string, handler: (event?: string) => void) => {
    sseControl.handler = handler;
  },
}));

vi.mock('../components/Toast', () => ({
  useToast: () => ({ addToast: addToastMock }),
}));

vi.mock('../hooks/useNamespace', () => ({
  useNamespace: (namespace: string) => namespace === 'rfq'
    ? { ...namespaceControl, ready: namespaceControl.fuelTermsReady } : namespaceControl,
}));

vi.mock('../services/api', async importOriginal => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ApiError: actual.ApiError,
    isKycRequiredError: actual.isKycRequiredError,
    ApiOutcomeUnknownError: TestApiOutcomeUnknownError,
    api: {
      trades: {
        myTradesPaged: (...args: unknown[]) => myTradesPagedMock(...args),
        confirm: confirmMock,
        decline: declineMock,
        deliver: vi.fn(),
        pay: vi.fn(),
      },
    },
  };
});

// Every test has its own address, so none finds the filter or page another one left.
let visit = 0;
const renderWithProviders = (ui: React.ReactElement) => renderAt(ui, { route: `/trades-${visit += 1}` });
const decline = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'myTrades.btn.decline' }));
  fireEvent.click(screen.getByRole('button', { name: 'myTrades.decline.confirm' }));
};

describe('MyTrades lifecycle', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    setAccessToken('my-trades-session-a');
    confirmMock.mockReset().mockResolvedValue(undefined);
    declineMock.mockReset().mockResolvedValue(undefined);
    sseControl.handler = null;
    namespaceControl.ready = true;
    namespaceControl.fuelTermsReady = true;
    await i18n.changeLanguage('en');
    myTradesPagedMock.mockReset().mockResolvedValue({
      items: [{
        id: 'trade-1',
        bid_order_id: 'bid-1',
        ask_order_id: 'ask-1',
        buyer_id: 'buyer-org',
        seller_id: 'seller-org',
        buyer_name: 'Buy Corp',
        seller_name: 'Sell Corp',
        initiated_by: 'BUYER',
        is_anonymous: false,
        quantity_mt: 1000,
        price_per_mt_usd: 1050,
        status: 'PAID',
        commission_rate_pct: 0.5,
        commission_amount_usd: 5250,
        created_at: '2026-04-12T00:00:00Z',
        confirmed_at: '2026-04-12T01:00:00Z',
        product_name: 'Bio Methanol',
        market_product: 'BIO_METHANOL',
        delivery_point_name: 'Singapore',
        delivery_point_id: 'dp-singapore',
        availability_window: 'SPOT',
        fuel_type: 'Methanol',
        region: 'Asia',
      }],
      total: 1,
      skip: 0,
      limit: 20,
    });
  });

  it('shows the UTC trade date even when the local date is in the previous month', async () => {
    const page = makeTradePage('month-boundary', 'Boundary buyer', 'CONFIRMED');
    myTradesPagedMock.mockResolvedValue({ ...page, items: [{
      ...page.items[0], created_at: '2026-11-01T00:15:00Z', confirmed_at: '2026-11-01T00:15:00Z',
    }] });
    const toLocaleDateString = Date.prototype.toLocaleDateString;
    const localDate = vi.spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(function (this: Date, locales, options) {
      return toLocaleDateString.call(this, locales, { timeZone: 'America/Los_Angeles', ...options });
    });

    try {
      renderWithProviders(<MyTrades />);
      expect(await screen.findByRole('cell', { name: '11/1/2026' })).toBeTruthy();
    } finally {
      localDate.mockRestore();
    }
  });

  it.each(['PENDING_CONFIRMATION', 'CONFIRMED'])('shows frozen B100 requirements and declarations for %s trades', async (status) => {
    const page = makeTradePage('b100-trade', 'Frozen buyer', status);
    myTradesPagedMock.mockResolvedValue({ ...page, items: [{
      ...page.items[0], market_product: 'UCOME_B100', product_name: 'UCOME B100', fuel_type: 'FAME',
      fame_terms_snapshot: {
        schema_version: 1,
        bid: { side: 'BID', schema_version: 1, neat_fame: true, standard: 'EN_14214', standard_edition: 'Frozen buyer edition', max_ci_gco2e_mj: 0, sustainability_scheme: 'ISCC_EU', require_quality_evidence: true, require_sustainability_evidence: false, evidence_due: 'BEFORE_LOADING' },
        ask: { side: 'ASK', schema_version: 1, neat_fame: true, nomination_status: 'PENDING', uco_mass_pct: 100, standard: 'EN_14214', standard_edition: 'Frozen supplier edition', sustainability_scheme: 'ISCC_EU', certificate_valid_until: '2027-12-31', evidence_status: 'DECLARED', evidence_due: 'BEFORE_LOADING', ci_gco2e_mj: 0 },
      },
    }] });
    const view = renderWithProviders(<MyTrades />);
    const summary = await screen.findByText('myTrades.fameTerms.title');
    const details = summary.closest('details')!;
    expect(details.open).toBe(status === 'PENDING_CONFIRMATION');
    if (status === 'CONFIRMED') fireEvent.click(summary);
    expect(screen.getByText(/Frozen buyer edition/)).toBeTruthy();
    expect(screen.getByText(/Frozen supplier edition/)).toBeTruthy();
    expect(screen.getAllByText('0 gCO₂e/MJ')).toHaveLength(2);
    expect(screen.getByText('myTrades.fameTerms.notice')).toBeTruthy();
    if (status === 'PENDING_CONFIRMATION') {
      namespaceControl.fuelTermsReady = false;
      view.rerender(<MyTrades />);
      expect(screen.getByRole('button', { name: 'myTrades.btn.confirm' })).toHaveProperty('disabled', true);
      namespaceControl.fuelTermsReady = true;
      view.rerender(<MyTrades />);
      expect(screen.getByRole('button', { name: 'myTrades.btn.confirm' })).toHaveProperty('disabled', false);
    }
  });

  it('treats post-confirmation trades as off-platform and reveals counterparties', async () => {
    renderWithProviders(<MyTrades />);

    await waitFor(() => {
      expect(screen.getByText('Buy Corp')).toBeTruthy();
    });

    expect(screen.getByText('myTrades.status.confirmed')).toBeTruthy();
    expect(screen.getByText(/Off-platform after confirmation/i)).toBeTruthy();
    expect(screen.queryByText(/Revealed after payment/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Confirm Delivery/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Mark as Paid/i })).toBeNull();

    myTradesPagedMock.mockResolvedValue({ items: [], total: 0, skip: 0, limit: 20 });
    fireEvent.click(screen.getByRole('button', { name: 'myTrades.tab.active' }));
    await waitFor(() => {
      expect(myTradesPagedMock).toHaveBeenLastCalledWith({ skip: 0, limit: 20, status_group: 'active' });
    });
  });

  it('keeps legacy pending trades private and actionable', async () => {
    myTradesPagedMock.mockResolvedValue(makeTradePage('legacy-pending', 'Legacy buyer', 'PENDING', true));

    renderWithProviders(<MyTrades />);

    expect(await screen.findByText('myTrades.status.pending')).toBeTruthy();
    expect(screen.getByText('myTrades.anonymous')).toBeTruthy();
    expect(screen.queryByText('Legacy buyer')).toBeNull();
    expect(screen.getByRole('button', { name: 'myTrades.btn.confirm' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'myTrades.btn.decline' })).toBeTruthy();
  });

  it('retries a confirmation with the same key after an unknown outcome', async () => {
    const page = makeTradePage('retry-confirm', 'Retry buyer', 'PENDING_CONFIRMATION');
    page.items.push({ ...page.items[0], id: 'blocked-confirm', buyer_name: 'Blocked buyer' });
    page.total = 2;
    myTradesPagedMock.mockResolvedValue(page);
    confirmMock.mockRejectedValueOnce(new TestApiOutcomeUnknownError('Outcome unknown')).mockResolvedValueOnce(undefined);
    renderWithProviders(<MyTrades />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'myTrades.btn.confirm' }))[0]);
    const retry = await screen.findByRole('button', { name: 'myTrades.btn.retrySafely' });
    expect(screen.queryByRole('button', { name: 'myTrades.btn.confirm' })).toBeNull();
    expect(screen.getAllByText('myTrades.retryPending')).toHaveLength(2);
    fireEvent.click(retry);
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(2));
    expect(confirmMock.mock.calls[1]).toEqual(confirmMock.mock.calls[0]);
    expect(confirmMock.mock.calls[0][1]).toEqual(expect.any(String));
  });

  it('reloads trades for trade events but not for private order events', async () => {
    renderWithProviders(<MyTrades />);
    await screen.findByText('Buy Corp');
    myTradesPagedMock.mockClear();

    act(() => {
      for (const event of ['order_created', 'order_updated', 'order_cancelled', 'orders_matched', 'order_expired']) {
        sseControl.handler?.(event);
      }
    });
    await act(async () => { await Promise.resolve(); });
    expect(myTradesPagedMock).not.toHaveBeenCalled();

    act(() => sseControl.handler?.('trade_confirmed'));
    await waitFor(() => expect(myTradesPagedMock).toHaveBeenCalledTimes(1));
  });

  describe('own confirm and decline', () => {
    beforeEach(() => clearOwnTradeActions());

    it.each([
      ['confirm', confirmMock, 'trade_confirmed'],
      ['decline', declineMock, 'trade_declined'],
    ] as const)('records the %s event before the request is answered', async (operation, command, expectedEvent) => {
      myTradesPagedMock.mockResolvedValue(makeTradePage('own-trade', 'Own buyer', 'PENDING_CONFIRMATION'));
      let answer!: (value: undefined) => void;
      command.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
      renderWithProviders(<MyTrades />);

      if (operation === 'decline') await decline();
      else fireEvent.click(await screen.findByRole('button', { name: 'myTrades.btn.confirm' }));

      await waitFor(() => expect(command).toHaveBeenCalledTimes(1));
      // The stream event may arrive before the response: the record must exist already.
      expect(isOwnTradeAction('own-trade', expectedEvent)).toBe(true);
      expect(isOwnTradeAction('own-trade', expectedEvent === 'trade_confirmed' ? 'trade_declined' : 'trade_confirmed')).toBe(false);
      await act(async () => { answer(undefined); });
      expect(isOwnTradeAction('own-trade', expectedEvent)).toBe(true);
    });

    it('withdraws the record when the command fails, so another actor\'s event still alerts', async () => {
      myTradesPagedMock.mockResolvedValue(makeTradePage('own-trade', 'Own buyer', 'PENDING_CONFIRMATION'));
      confirmMock.mockRejectedValueOnce(new Error('Trade is no longer pending'));
      renderWithProviders(<MyTrades />);

      fireEvent.click(await screen.findByRole('button', { name: 'myTrades.btn.confirm' }));

      await waitFor(() => expect(addToastMock).toHaveBeenCalledWith(expect.objectContaining({
        title: 'myTrades.toast.confirmFailed.title',
      })));
      expect(isOwnTradeAction('own-trade', 'trade_confirmed')).toBe(false);
    });

    it('keeps the record while the outcome is unknown', async () => {
      myTradesPagedMock.mockResolvedValue(makeTradePage('own-trade', 'Own buyer', 'PENDING_CONFIRMATION'));
      confirmMock.mockRejectedValueOnce(new TestApiOutcomeUnknownError('Outcome unknown'));
      renderWithProviders(<MyTrades />);

      fireEvent.click(await screen.findByRole('button', { name: 'myTrades.btn.confirm' }));
      await screen.findByRole('button', { name: 'myTrades.btn.retrySafely' });

      expect(isOwnTradeAction('own-trade', 'trade_confirmed')).toBe(true);
    });
  });

  it('keeps confirmation retry visible after SSE refresh shows the committed trade', async () => {
    myTradesPagedMock.mockResolvedValue(makeTradePage('confirmed-after-loss', 'Retry buyer', 'PENDING_CONFIRMATION'));
    confirmMock.mockRejectedValueOnce(new TestApiOutcomeUnknownError('Outcome unknown')).mockResolvedValueOnce(undefined);
    renderWithProviders(<MyTrades />);
    fireEvent.click(await screen.findByRole('button', { name: 'myTrades.btn.confirm' }));
    const firstRequest = confirmMock.mock.calls[0];
    await screen.findByRole('button', { name: 'myTrades.btn.retrySafely' });
    myTradesPagedMock.mockResolvedValue(makeTradePage('confirmed-after-loss', 'Retry buyer', 'CONFIRMED'));
    act(() => sseControl.handler?.());
    await screen.findByText('myTrades.status.confirmed');
    expect(screen.getByText(/Off-platform after confirmation/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'myTrades.btn.retrySafely' }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(2));
    expect(confirmMock.mock.calls[1]).toEqual(firstRequest);
  });

  it('keeps decline retry visible after SSE refresh removes the target row', async () => {
    myTradesPagedMock.mockResolvedValue(makeTradePage('declined-after-loss', 'Retry buyer', 'PENDING_CONFIRMATION'));
    declineMock.mockRejectedValueOnce(new TestApiOutcomeUnknownError('Outcome unknown')).mockResolvedValueOnce(undefined);
    renderWithProviders(<MyTrades />);
    await decline();
    const firstRequest = declineMock.mock.calls[0];
    await screen.findByRole('button', { name: 'myTrades.btn.retrySafely' });
    myTradesPagedMock.mockResolvedValue({ items: [], total: 0, skip: 0, limit: 20 });
    act(() => sseControl.handler?.());
    await screen.findByText('myTrades.empty.title');
    fireEvent.click(screen.getByRole('button', { name: 'myTrades.btn.retrySafely' }));
    await waitFor(() => expect(declineMock).toHaveBeenCalledTimes(2));
    expect(declineMock.mock.calls[1]).toEqual(firstRequest);
  });

  it('discards a decline retry after the auth generation changes', async () => {
    myTradesPagedMock.mockResolvedValue(makeTradePage('retry-decline', 'Retry buyer', 'PENDING_CONFIRMATION'));
    declineMock.mockRejectedValueOnce(new TestApiOutcomeUnknownError('Outcome unknown'));
    renderWithProviders(<MyTrades />);
    await decline();
    const retry = await screen.findByRole('button', { name: 'myTrades.btn.retrySafely' });
    setAccessToken('my-trades-session-b');
    fireEvent.click(retry);
    expect(declineMock).toHaveBeenCalledTimes(1);
    expect(addToastMock).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'myTrades.toast.contextChanged.title' }));
  });

  it('does not start another trade command while one is in flight', async () => {
    const page = makeTradePage('pending-a', 'Buyer A', 'PENDING_CONFIRMATION');
    page.items.push({ ...page.items[0], id: 'pending-b', buyer_name: 'Buyer B' });
    page.total = 2;
    myTradesPagedMock.mockResolvedValue(page);
    let resolveConfirmation!: (value: unknown) => void;
    confirmMock.mockReturnValueOnce(new Promise(resolve => { resolveConfirmation = resolve; }));
    renderWithProviders(<MyTrades />);
    const confirmButtons = await screen.findAllByRole('button', { name: 'myTrades.btn.confirm' });
    fireEvent.click(confirmButtons[0]);
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect((confirmButtons[1] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirmButtons[1]);
    expect(confirmMock).toHaveBeenCalledTimes(1);
    await act(async () => resolveConfirmation(undefined));
  });

  it('leaves the page heading to its parent when embedded and keeps the trade window visible', async () => {
    renderWithProviders(<MyTrades embedded />);
    await screen.findByText('Buy Corp');
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByText('Spot')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'myTrades.btn.refresh' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'myTrades.tab.all' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('uses server totals to paginate beyond the first twenty trades', async () => {
    myTradesPagedMock.mockResolvedValue({
      items: [{
        id: 'trade-page-1',
        buyer_id: 'buyer-org',
        seller_id: 'seller-org',
        buyer_name: 'Buy Corp',
        seller_name: 'Sell Corp',
        initiated_by: 'BUYER',
        is_anonymous: false,
        quantity_mt: 100,
        price_per_mt_usd: 700,
        status: 'PAID',
        commission_rate_pct: 0,
        created_at: '2026-04-12T00:00:00Z',
        fuel_type: 'Methanol',
        region: 'Asia',
      }],
      total: 41,
      skip: 0,
      limit: 20,
    });
    renderWithProviders(<MyTrades />);

    expect(await screen.findByRole('button', { name: 'Next page' })).toBeTruthy();
    expect(myTradesPagedMock).toHaveBeenCalledWith({ skip: 0, limit: 20, status_group: 'all' });
  });

  it('ignores a late response from an earlier refresh request', async () => {
    renderWithProviders(<MyTrades />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(myTradesPagedMock).toHaveBeenCalledWith({ skip: 0, limit: 20, status_group: 'all' });

    // The initial request is already resolved by the default mock. Wait for
    // the component to leave its loading state before firing refresh events.
    await waitFor(() => expect(screen.getByRole('button', { name: 'myTrades.tab.active' })).toBeTruthy());

    let resolveStale!: (value: ReturnType<typeof makeTradePage>) => void;
    let resolveFresh!: (value: ReturnType<typeof makeTradePage>) => void;
    const staleRequest = new Promise<ReturnType<typeof makeTradePage>>((resolve) => {
      resolveStale = resolve;
    });
    const freshRequest = new Promise<ReturnType<typeof makeTradePage>>((resolve) => {
      resolveFresh = resolve;
    });
    myTradesPagedMock
      .mockImplementationOnce(() => staleRequest)
      .mockImplementationOnce(() => freshRequest);

    act(() => {
      sseControl.handler?.();
      sseControl.handler?.();
    });

    await act(async () => {
      resolveFresh(makeTradePage('fresh-trade', 'Fresh buyer', 'PENDING_CONFIRMATION'));
    });

    await act(async () => {
      resolveStale(makeTradePage('stale-trade', 'Stale buyer', 'PAID'));
    });

    expect(screen.getByText('Fresh buyer')).toBeTruthy();
    expect(screen.queryByText('Stale buyer')).toBeNull();
  });

  it('keeps the last valid trade table visible when a refresh fails', async () => {
    renderWithProviders(<MyTrades />);
    expect(await screen.findByText('Buy Corp')).toBeTruthy();

    myTradesPagedMock.mockRejectedValueOnce(new Error('404 Not Found'));
    fireEvent.click(screen.getByRole('button', { name: 'myTrades.btn.refresh' }));

    expect((await screen.findByRole('alert')).textContent).toContain('无法加载交易，请重试。');
    expect(screen.queryByText(/404 Not Found/)).toBeNull();
    expect(screen.getByText('Buy Corp')).toBeTruthy();
    expect(screen.getByRole('table')).toBeTruthy();
  });

  it('waits for Chinese trading translations before loading and suppresses backend errors', async () => {
    await i18n.changeLanguage('zh');
    namespaceControl.ready = false;
    myTradesPagedMock.mockRejectedValue(new Error('Raw backend failure detail'));

    const { rerender } = renderWithProviders(<MyTrades />);

    expect(myTradesPagedMock).not.toHaveBeenCalled();

    namespaceControl.ready = true;
    rerender(<MyTrades />);

    expect(await screen.findByText('无法加载交易，请重试。')).toBeTruthy();
    expect(screen.queryByText('Raw backend failure detail')).toBeNull();
    expect(myTradesPagedMock).toHaveBeenCalledTimes(1);
    expect(myTradesPagedMock).toHaveBeenCalledWith({ skip: 0, limit: 20, status_group: 'all' });
  });

  it('asks before it declines and names the trade', async () => {
    myTradesPagedMock.mockResolvedValue(makeTradePage('ask-first', 'Ask buyer', 'PENDING_CONFIRMATION'));
    renderWithProviders(<MyTrades />);
    const button = await screen.findByRole('button', { name: 'myTrades.btn.decline' });
    button.focus();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'myTrades.decline.title' });
    expect(within(dialog).getByText('Methanol · Asia · 100 MT · $700/MT')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'myTrades.decline.keep' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(declineMock).not.toHaveBeenCalled();
  });

  it('keeps the dialog busy while it declines, then moves the focus to the current filter', async () => {
    const page = makeTradePage('declined', 'Ask buyer', 'PENDING_CONFIRMATION');
    myTradesPagedMock.mockResolvedValue(page);
    let answer!: (value: unknown) => void;
    declineMock.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    renderWithProviders(<MyTrades />);
    (await screen.findByRole('button', { name: 'myTrades.btn.decline' })).focus();
    await decline();
    expect(within(screen.getByRole('dialog')).getAllByRole('button').every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    myTradesPagedMock.mockResolvedValue(makeTradePage('declined', 'Ask buyer', 'DECLINED'));
    await act(async () => answer({ ...page.items[0], status: 'DECLINED' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(declineMock).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'myTrades.tab.all' }));
  });

  it('does not call a refused retry a failure, because the first request may have completed', async () => {
    myTradesPagedMock.mockResolvedValue(makeTradePage('retry-refused', 'Retry buyer', 'PENDING_CONFIRMATION'));
    confirmMock.mockRejectedValueOnce(new TestApiOutcomeUnknownError('Outcome unknown'))
      .mockRejectedValueOnce(new Error('Trade is no longer pending'));
    renderWithProviders(<MyTrades />);
    fireEvent.click(await screen.findByRole('button', { name: 'myTrades.btn.confirm' }));
    fireEvent.click(await screen.findByRole('button', { name: 'myTrades.btn.retrySafely' }));
    await waitFor(() => expect(addToastMock).toHaveBeenLastCalledWith(expect.objectContaining({
      title: 'myTrades.toast.retryRefused.title', message: 'myTrades.toast.retryRefused.message',
    })));
  });

  it('keeps the controls and the old rows while another filter loads, and shows a failure in place of the rows', async () => {
    const page = makeTradePage('first', 'First buyer', 'PENDING_CONFIRMATION');
    myTradesPagedMock.mockResolvedValue({ ...page, total: 41 });
    renderWithProviders(<MyTrades />);
    await screen.findByText('First buyer');
    let fail!: (reason: Error) => void;
    myTradesPagedMock.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const active = screen.getByRole('button', { name: 'myTrades.tab.active' });
    active.focus();
    fireEvent.click(active);
    expect(screen.getByText('First buyer').closest('[aria-busy="true"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'myTrades.btn.confirm' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'myTrades.btn.decline' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Next page' })).toBeTruthy();
    expect(document.activeElement).toBe(active);

    await act(async () => fail(new Error('offline')));
    expect(screen.getByRole('alert').textContent).toContain('myTrades.error.title');
    expect(screen.queryByText('First buyer')).toBeNull();
    expect(active.isConnected).toBe(true);

    myTradesPagedMock.mockResolvedValue(makeTradePage('second', 'Second buyer', 'CONFIRMED'));
    fireEvent.click(screen.getByRole('button', { name: 'myTrades.btn.tryAgain' }));
    expect((await screen.findByText('Second buyer')).closest('[aria-busy="true"]')).toBeNull();
  });

  it('reloads the filter on screen when a command ends after the user moved on', async () => {
    myTradesPagedMock.mockResolvedValue(makeTradePage('moving', 'Moving buyer', 'PENDING_CONFIRMATION'));
    let answer!: (value: undefined) => void;
    confirmMock.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    renderWithProviders(<MyTrades />);
    fireEvent.click(await screen.findByRole('button', { name: 'myTrades.btn.confirm' }));
    fireEvent.click(screen.getByRole('button', { name: 'myTrades.tab.completed' }));
    await waitFor(() => expect(myTradesPagedMock).toHaveBeenCalledTimes(2));
    await act(async () => answer(undefined));
    await waitFor(() => expect(myTradesPagedMock).toHaveBeenCalledTimes(3));
    expect(myTradesPagedMock).toHaveBeenLastCalledWith({ skip: 0, limit: 20, status_group: 'completed' }, { force: true });
    await waitFor(() => expect(screen.getByText('Moving buyer').closest('[aria-busy="true"]')).toBeNull());
  });

  it('offers a next step on an empty list', async () => {
    myTradesPagedMock.mockResolvedValue({ items: [], total: 0, skip: 0, limit: 20 });
    renderWithProviders(<MyTrades />);
    expect((await screen.findByRole('link', { name: 'matchSuggestions.openMarketplace' })).getAttribute('href')).toBe('/app/marketplace');
    fireEvent.click(screen.getByRole('button', { name: 'myTrades.tab.active' }));
    fireEvent.click(await screen.findByRole('button', { name: 'myTrades.empty.showAll' }));
    const all = screen.getByRole('button', { name: 'myTrades.tab.all' });
    expect(all.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(all);
    expect(await screen.findByRole('link', { name: 'matchSuggestions.openMarketplace' })).toBeTruthy();
  });

  it('comes back to the same filter and page', async () => {
    myTradesPagedMock.mockResolvedValue({ ...makeTradePage('paged', 'Paged buyer', 'CONFIRMED'), total: 41 });
    const Site = () => {
      const navigate = useNavigate();
      const away = useLocation().pathname === '/away';
      return <>
        <button onClick={() => navigate('/away')}>leave</button>
        <button onClick={() => navigate(-1)}>back</button>
        {!away && <MyTrades />}
      </>;
    };
    renderWithProviders(<Site />);
    await screen.findByText('Paged buyer');
    fireEvent.click(screen.getByRole('button', { name: 'myTrades.tab.completed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(myTradesPagedMock).toHaveBeenLastCalledWith({ skip: 20, limit: 20, status_group: 'completed' }));
    fireEvent.click(screen.getByText('leave'));
    myTradesPagedMock.mockClear();
    fireEvent.click(screen.getByText('back'));
    await screen.findByText('Paged buyer');
    expect(myTradesPagedMock.mock.calls).toEqual([[{ skip: 20, limit: 20, status_group: 'completed' }]]);
  });
});
