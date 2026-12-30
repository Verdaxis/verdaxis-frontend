import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, afterEach, it, expect, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import * as transport from '../../api/deskTransport';
import { StrategyPreview } from '../artifacts/StrategyPreview';

beforeAll(async () => { await i18n.changeLanguage('en'); await loadNamespace('desk'); });
afterEach(() => vi.restoreAllMocks());
const terms = {
  kind: 'buyer_mandate', max_order_qty_mt: '500', max_daily_qty_mt: '1000', max_price_usd: '950',
  spread_over_index_usd: '10', expires_at: '2030-02-01T00:00:00Z',
  rules: { market_product: 'BIO_METHANOL', delivery_point: 'Singapore',
    accumulation: { target_mt: '5000', participation_pct: '20', pacing: 'even' } },
} as const;
const result = { action: 'last_look', reason: null, quantity_mt: '250', released_mt: '500', minimum_lot_mt: '200',
  index_usd: '890', as_of: '2030-01-22T00:00:00Z',
  replay: { samples: 8, orders: 2, reviews: 1, quantity_mt: '750', truncated: false,
    from: '2030-01-11T00:00:00Z', until: '2030-01-21T00:00:00Z' } };

it('isolates simulation from activation and invalidates the previous preview on edits', async () => {
  const request = vi.spyOn(transport, 'deskFetch').mockResolvedValue(result);
  const view = render(<StrategyPreview terms={{ ...terms, ...{ webauthn_assertion: 'private' } }} />);
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button'));
  await screen.findByText(/review a 250 MT bid/);
  expect(screen.getByText(/750 MT across 2 orders/)).toBeTruthy();
  expect(screen.getByText(/Index held at/)).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  const [path, init] = request.mock.calls[0];
  expect(path).toBe('/desk/mandates/simulate');
  const body = JSON.parse(String(init?.body));
  expect(body.rules).toEqual(terms.rules);
  expect(body.webauthn_assertion).toBeUndefined();
  view.rerender(<StrategyPreview terms={{ ...terms, max_order_qty_mt: '100' }} />);
  expect(screen.queryByText(/750 MT/)).toBeNull();
  fireEvent.click(screen.getByRole('button'));
  await screen.findByText(/below the 200 MT minimum/);
});

it('distinguishes missing prices, empty history and an unavailable simulation', async () => {
  vi.spyOn(transport, 'deskFetch').mockResolvedValueOnce({ ...result, index_usd: null })
    .mockResolvedValueOnce({ ...result, action: 'skip', reason: 'no_real_ask', quantity_mt: '0',
      replay: { ...result.replay, samples: 0, orders: 0, reviews: 0, quantity_mt: '0' } })
    .mockResolvedValueOnce({ ...result, quantity_mt: 'NaN' });
  render(<StrategyPreview terms={terms} />);
  fireEvent.click(screen.getByRole('button'));
  await screen.findByText(/No index/);
  fireEvent.click(screen.getByRole('button'));
  await screen.findByText(/No live offer/);
  expect(screen.getByText(/No confirmed trades/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button'));
  await screen.findByText(/couldn’t run/);
});
