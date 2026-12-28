import { describe, expect, it, vi } from 'vitest';
import { validPriceAlert } from '../alertPrice';
import { isValidDeskArtifact } from '../artifactValidation';
import { createDeskApi, DeskApiError, UNEXPECTED_RESPONSE_CODE } from '../deskApi';
import type { PriceAlert, ProactiveOpportunityArtifact } from '../deskTypes';

const price: PriceAlert = {
  market_product: 'UCOME_B100', delivery_point: 'Rotterdam', availability_window: 'SPOT', side: 'ASK',
  threshold_usd_per_mt: '748', price_usd_per_mt: '748.00', quantity_mt: '900719925474099312345678.01',
};
const card: ProactiveOpportunityArtifact = {
  artifact_type: 'proactive_opportunity', artifact_id: 'a', trigger_kind: 'price_below', provenance: 'LIVE',
  headline: 'Rotterdam offer', summary: 'At the limit', recommended_proposal_id: null, price_alert: price,
};
const current = { price_usd_per_mt: '748.000000000000000001', quantity_mt: price.quantity_mt, meets_threshold: false };
const check = {
  event_id: 'feed/1', artifact_id: card.artifact_id, price_alert: { ...price },
  checked_at: '2026-12-12T01:02:03.123456Z', current,
};

describe('price checks on saved alerts', () => {
  it('reads only the event on demand and keeps the original and current decimal strings', async () => {
    const transport = vi.fn().mockResolvedValue(check);
    const { signal } = new AbortController();
    expect(validPriceAlert(card)).toBe(true);
    const result = await createDeskApi(transport).checkAlertPrice(check.event_id, card, signal);
    expect(result).toEqual(check);
    expect(transport.mock.calls).toEqual([['/desk/feed/feed%2F1/price', { signal, cache: 'no-store' }]]);
  });

  it('accepts an empty real side and compares a bid with an inclusive, exact minimum', async () => {
    const price_alert: PriceAlert = {
      ...price, side: 'BID', threshold_usd_per_mt: current.price_usd_per_mt, price_usd_per_mt: '748.01',
    };
    const bid = { ...card, trigger_kind: 'price_above', price_alert };
    for (const level of [null, { ...current, meets_threshold: true }, { ...current, price_usd_per_mt: '748.00' }]) {
      const body = { ...check, price_alert, current: level, checked_at: '2026-12-12T01:02:03+00:00' };
      const api = createDeskApi(vi.fn().mockResolvedValue(body));
      await expect(api.checkAlertPrice(check.event_id, bid)).resolves.toEqual(body);
    }
  });

  it('keeps legacy and malformed cards visible without enabling a price read', async () => {
    const transport = vi.fn();
    const api = createDeskApi(transport);
    for (const change of [
      { price_alert: undefined }, { price_alert: null }, { price_alert: [] }, { trigger_kind: 'bid_demand' },
      { artifact_id: '' }, { provenance: 'DEMO' }, { recommended_proposal_id: 'order' }, { savings_usd_per_mt: '1' },
      ...[{ side: 'BID' }, { delivery_point: '' }, { market_product: {} }, { availability_window: '2027-01' },
        { price_usd_per_mt: '749' }, { threshold_usd_per_mt: '0' }, { quantity_mt: '1e3' },
        { threshold_usd_per_mt: '9'.repeat(5000) }, { quantity_mt: '79228162514264337593543950336' }]
        .map(change => ({ price_alert: { ...price, ...change } })),
    ]) {
      const saved = { ...card, ...change } as ProactiveOpportunityArtifact;
      expect(isValidDeskArtifact(saved)).toBe(true);
      expect(validPriceAlert(saved)).toBe(false);
      await expect(api.checkAlertPrice(check.event_id, saved))
        .rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
    }
    for (const id of ['', ' ', '.', '..']) await expect(api.checkAlertPrice(id, card)).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });

  it('refuses a different card, changed terms, inconsistent verdicts and invalid observations', async () => {
    for (const change of [
      { event_id: 'other' }, { artifact_id: 'other' }, { price_alert: null }, { current: undefined },
      ...Object.keys(price).map(key => ({
        price_alert: { ...price, [key]: key === 'threshold_usd_per_mt' ? '748.00' : 'other' },
      })),
      ...['2026-02-30T10:00:00Z', '2026-03-01', '2026-03-01T10:00:00+02:00', null].map(checked_at => ({ checked_at })),
      ...[
        { meets_threshold: true }, { meets_threshold: 'false' }, { price_usd_per_mt: 748 }, { price_usd_per_mt: '-1' },
        { quantity_mt: '0.00' }, { quantity_mt: ' 1' }, { quantity_mt: '1e3' },
        { quantity_mt: '0.' + '1'.repeat(29) }, { quantity_mt: '9'.repeat(5000) },
      ].map(update => ({ current: { ...current, ...update } })),
    ]) {
      const api = createDeskApi(vi.fn().mockResolvedValue({ ...check, ...change }));
      await expect(api.checkAlertPrice(check.event_id, card))
        .rejects.toMatchObject({ code: UNEXPECTED_RESPONSE_CODE });
    }
  });

  it('does not replay an unavailable check or publish a result after cancellation', async () => {
    const unavailable = new DeskApiError('Gone', 404, 'PRICE_ALERT_NOT_FOUND');
    const transport = vi.fn().mockRejectedValueOnce(unavailable).mockResolvedValue(check);
    const api = createDeskApi(transport);
    await expect(api.checkAlertPrice(check.event_id, card)).rejects.toBe(unavailable);
    const controller = new AbortController();
    const request = api.checkAlertPrice(check.event_id, card, controller.signal);
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await expect(api.checkAlertPrice(check.event_id, card, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
