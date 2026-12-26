import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccessToken, setAccessToken } from '../../../../services/authToken';
import { isValidDeskArtifact } from '../artifactValidation';
import { UNEXPECTED_RESPONSE_CODE } from '../deskTransport';
import { matchesVoyageReview, voyagesApi, subscribeVoyageChanges, type VoyageQuote, type VoyageReview, type VoyageTerms, type VoyageWatch } from '../voyages';

const id = '19fae46a-6750-45b1-8d71-bd350107a704';
const other = '8b355c98-56c2-4e23-8f18-bd5a263c388a';
const terms: VoyageTerms = {
  vessel: 'Aurora', port: 'Rotterdam', product: 'Biomethanol', delivery_window: '11–12 Jan',
  quantity_mt: '500', entry_usd_per_mt: '2000', hedge_period: 'Jan 2027 A', matched_long: true,
  comparator: 'lt', target_usd_per_mt: '35', cutoff_at: '2027-01-08T14:00:00Z', timezone: 'Europe/Amsterdam',
};
const watch: VoyageWatch = {
  ...terms, watch_id: id, revision: 1, status: 'active', remind_at: '2027-01-08T13:30:00Z', reminded_at: null,
};
const quote: VoyageQuote = {
  expected_revision: 1, physical_ask_usd_per_mt: '2060', exit_bid_usd_per_mt: '2052',
  delivery_usd_per_mt: '20', other_costs_usd_per_mt: '0',
};
const answer: VoyageReview = {
  watch_id: id, revision: 1, comparator: 'lt', delivered_usd_per_mt: '2080',
  spread_usd_per_mt: '28', effective_usd_per_mt: '2028', effective_total_usd: '1014000',
  target_met: true, required_bid_usd_per_mt: '2045',
};

describe('manual voyage client', () => {
  const transport = vi.fn();
  const send = (value: unknown) => transport.mockResolvedValueOnce(Response.json(value));
  const invalid = { status: 502, code: UNEXPECTED_RESPONSE_CODE };
  beforeEach(() => {
    transport.mockReset();
    vi.stubGlobal('fetch', transport);
    setAccessToken('synthetic');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearAccessToken();
  });

  it('binds the command and reads to the authenticated desk transport', async () => {
    send(watch);
    await voyagesApi.create(terms, other);
    send({ watches: [watch] });
    expect(await voyagesApi.list()).toEqual([watch]);
    send(watch);
    await voyagesApi.get(id);
    send(answer);
    await voyagesApi.review(id, quote);
    send({ ...watch, status: 'paused', revision: 2 });
    await voyagesApi.change(id, 'pause', 1, other);
    for (const [, init] of transport.mock.calls) {
      expect(init.headers.get('Authorization')).toBe('Bearer synthetic');
      expect(init.cache).toBe('no-store');
    }
    expect(transport.mock.calls.map(([url, init]) => [
      url.split('/desk/watches')[1], init.method ?? 'GET', init.body && JSON.parse(init.body),
    ])).toEqual([
      ['', 'POST', { ...terms, command_id: other }], ['', 'GET', undefined],
      ['/' + id, 'GET', undefined], ['/' + id + '/review', 'POST', quote],
      ['/' + id + '/pause', 'POST', { expected_revision: 1, command_id: other }],
    ]);
  });

  it('rejects misdirected and malformed data before rendering', async () => {
    await expect(voyagesApi.get('../orders')).rejects.toMatchObject(invalid);
    expect(transport).not.toHaveBeenCalled();
    send(watch);
    await expect(voyagesApi.get(other)).rejects.toMatchObject(invalid);
    for (const bad of [{ cutoff_at: '2027-02-30T10:00:00Z' }, { timezone: 'No/Zone' }, { quantity_mt: 500 },
      { target_usd_per_mt: '1e6' }, { matched_long: false }, { revision: 0 }, { remind_at: null }]) {
      send({ watches: [{ ...watch, ...bad }] });
      await expect(voyagesApi.list()).rejects.toMatchObject(invalid);
    }
    send({ ...answer, revision: 2 });
    await expect(voyagesApi.review(id, quote)).rejects.toMatchObject(invalid);
    send(watch);
    await expect(voyagesApi.change(id, 'pause', 1, other)).rejects.toMatchObject(invalid);
  });

  it('keeps the private recap on its owner path and rejects inconsistent historical targets', async () => {
    const last_check = { checked_at: '2027-01-07T15:00:00Z', spread_usd_per_mt: '-0.000001',
      required_bid_usd_per_mt: '904.250001', target_met: false };
    const recap = { watch_id: id, revision: 2, target_usd_per_mt: '-0.000001', comparator: 'lt', last_check };
    send(recap);
    expect(await voyagesApi.recap(id)).toEqual(recap);
    const [url, init] = transport.mock.calls[0];
    expect(String(url)).toContain('/api/desk/watches/' + id + '/recap');
    expect(init.headers.get('Authorization')).toBe('Bearer synthetic');
    expect(init.cache).toBe('no-store');
    await expect(voyagesApi.recap('../orders')).rejects.toMatchObject(invalid);
    for (const edited of [{ watch_id: other }, { revision: 0 }, { comparator: 'lte' },
      { last_check: { ...last_check, checked_at: '2027-02-30T10:00:00Z' } },
      { last_check: { ...last_check, spread_usd_per_mt: '+1' } }]) {
      send({ ...recap, ...edited });
      await expect(voyagesApi.recap(id)).rejects.toMatchObject(invalid);
    }
  });

  it('checks the bid boundary independently and never accepts a missing physical price or size', async () => {
    const physical_book = { market_product: 'B30', delivery_point: 'Singapore', availability_window: 'SPOT',
      ask_usd_per_mt: '905.25', bid_before_charges_usd_per_mt: '905.250001', available_mt: '550',
      observed_at: '2027-01-06T10:00:00.042Z' };
    const recap = { watch_id: id, revision: 2, target_usd_per_mt: '-0.000001', comparator: 'lte',
      last_check: null, physical_book };
    send(recap);
    expect(await voyagesApi.recap(id)).toEqual(recap);
    for (const edited of [{ ask_usd_per_mt: null }, { available_mt: '0' }, { bid_before_charges_usd_per_mt: '905.25' },
      { observed_at: '12:00' }, { delivery_point: '' }]) {
      send({ ...recap, physical_book: { ...physical_book, ...edited } });
      await expect(voyagesApi.recap(id)).rejects.toMatchObject(invalid);
    }
  });

  it('only signals a successful change, and unsubscribes on leaving the chat', async () => {
    const changed = vi.fn();
    const unsub = subscribeVoyageChanges(changed);
    try {
      send(watch);
      await expect(voyagesApi.change(id, 'pause', 1, other)).rejects.toMatchObject(invalid);
      expect(changed).not.toHaveBeenCalled();
      send({ ...watch, status: 'paused', revision: 2 });
      await voyagesApi.change(id, 'pause', 1, other);
      expect(changed).toHaveBeenCalledWith(id);
    } finally {
      unsub();
    }
    send({ ...watch, revision: 3 });
    await voyagesApi.change(id, 'resume', 2, other);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('independently checks each financial figure against the submitted price pair', () => {
    expect(matchesVoyageReview(watch, quote, answer)).toBe(true);
    for (const key of ['spread_usd_per_mt', 'delivered_usd_per_mt', 'effective_usd_per_mt',
      'effective_total_usd', 'required_bid_usd_per_mt']) {
      expect(matchesVoyageReview(watch, quote, { ...answer, [key]: '0' })).toBe(false);
    }
    expect(matchesVoyageReview(watch, { ...quote, delivery_usd_per_mt: '30' }, answer)).toBe(false);
    expect(matchesVoyageReview(watch, quote, { ...answer, target_met: false })).toBe(false);
    expect(matchesVoyageReview(watch, quote, { ...answer, watch_id: other })).toBe(false);
    expect(matchesVoyageReview(watch, quote, { ...answer, comparator: 'lte' })).toBe(false);
  });

  it('distinguishes equality for strict and inclusive targets and checks 12-place products', () => {
    const atTarget = { ...watch, target_usd_per_mt: '28', quantity_mt: '0.000001' };
    const result = { ...answer, target_met: false, effective_total_usd: '0.002028', required_bid_usd_per_mt: '2052' };
    expect(matchesVoyageReview(atTarget, quote, result)).toBe(true);
    expect(matchesVoyageReview({ ...atTarget, comparator: 'lte' }, quote,
      { ...result, comparator: 'lte', target_met: true })).toBe(true);
    expect(matchesVoyageReview(atTarget, { ...quote, other_costs_usd_per_mt: '0.000001' },
      { ...result, spread_usd_per_mt: '28.000001', effective_usd_per_mt: '2028.000001',
        required_bid_usd_per_mt: '2052.000001', effective_total_usd: '0.002028000001' })).toBe(true);
  });

  it('requires a well-formed reminder reference and cutoff', () => {
    const card = {
      artifact_type: 'booking_reminder', artifact_id: other, watch_id: id,
      revision: 1, cutoff_at: terms.cutoff_at, timezone: terms.timezone, vessel: 'Aurora', port: 'Rotterdam',
    };
    expect(isValidDeskArtifact(card)).toBe(true);
    for (const bad of [{ revision: -1 }, { watch_id: '../orders' }, { vessel: {} }, { port: '' },
      { cutoff_at: 'never' }, { timezone: [] }]) {
      expect(isValidDeskArtifact({ ...card, ...bad })).toBe(false);
    }
  });
});
