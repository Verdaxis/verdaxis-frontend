import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccessToken, setAccessToken } from '../../../../services/authToken';
import { isValidDeskArtifact } from '../artifactValidation';
import type { VoyageBalanceArtifact } from '../deskTypes';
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

const booking = {
  objective: 'physical' as const, vessel: terms.vessel, port: terms.port, product: terms.product,
  delivery_window: '2027-01', quantity_mt: '500', timezone: terms.timezone, cutoff_at: terms.cutoff_at, heads_up_hours: 24,
};
const booked = {
  ...booking, watch_id: other, revision: 1, status: 'active' as const, remind_at: watch.remind_at, reminded_at: null,
};
const physicalOffer = {
  market_product: 'BIO_METHANOL', delivery_point: 'Rotterdam', availability_window: '2027-01', quantity_mt: '500',
  ask_usd_per_mt: '905.25', available_mt: '500.00', max_age_minutes: 10,
  updated_at: '2027-01-06T10:00:00.000000321Z', as_of: '2027-01-06T10:01:00Z', expires_at: '2027-01-06T10:10:00.000000321Z',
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

  const heldReview = () => {
    const active = { ...watch, cutoff_at: new Date(Date.now() + 7_200_000).toISOString(),
      remind_at: new Date(Date.now() + 5_400_000).toISOString() };
    const held = { ...active, coverage_hold_id: other, balance_review_required: true as const };
    const review: VoyageBalanceArtifact = {
      artifact_type: 'voyage_balance', artifact_id: crypto.randomUUID(), watch_id: id, revision: 1,
      coverage_hold_id: other, vessel: held.vessel, port: held.port, cutoff_at: held.cutoff_at, timezone: held.timezone,
      quantity_mt: held.quantity_mt, fuel_needed_mt: '300.000001', swap_open_mt: '300.000001',
    };
    return { held, review, active };
  };

  it('applies exact reported amounts to only this held watch after a deliberate balance approval', async () => {
    const { held, review, active } = heldReview();
    const approved = { ...active, revision: 2, quantity_mt: '300.000001' };
    send(approved);
    expect(await voyagesApi.confirmBalance(held, review)).toEqual(approved);
    const [url, init] = transport.mock.calls[0];
    expect(url).toMatch(new RegExp('/desk/watches/' + id + '/confirm-balance$'));
    expect(init.method).toBe('POST');
    expect(init.headers.get('Authorization')).toBe('Bearer synthetic');
    expect(JSON.parse(init.body)).toEqual({
      expected_revision: 1, coverage_hold_id: other, artifact_id: review.artifact_id,
      fuel_needed_mt: '300.000001', swap_open_mt: '300.000001',
    });
    for (const patch of [
      { revision: 1 }, { revision: 3 }, { status: 'paused' }, { coverage_hold_id: other },
      { watch_id: crypto.randomUUID() }, { quantity_mt: '300' }, { comparator: 'lte' }, { delivery_window: 'SPOT' },
      { hedge_period: 'different' }, { entry_usd_per_mt: '700' }, { target_usd_per_mt: '30' },
      { remind_at: '2050-01-01T00:00:00Z' }, { heads_up_hours: 1 },
    ]) {
      send({ ...approved, ...patch });
      await expect(voyagesApi.confirmBalance(held, review)).rejects.toMatchObject(invalid);
    }
  });

  it('rejects stale, out-of-scope, confirmed and ambiguous balance requests locally', async () => {
    const { held, review, active } = heldReview();
    for (const patch of [
      { revision: 2 }, { confirmed_revision: 2 }, { quantity_mt: '300' }, { watch_id: crypto.randomUUID() },
      { coverage_hold_id: crypto.randomUUID() }, { cutoff_at: '2000-01-01T00:00:00Z' }, { port: 'Singapore' },
      { fuel_needed_mt: '-1' }, { swap_open_mt: '500.000001' }, { swap_open_mt: '123.0000001' },
      { swap_open_mt: '500', fuel_needed_mt: '500' }, { fuel_needed_mt: '0', swap_open_mt: '0.0' },
      { artifact_id: 'bad' }, { vessel: 'Something else' },
    ]) await expect(voyagesApi.confirmBalance(held, { ...review, ...patch })).rejects.toMatchObject(invalid);
    await expect(voyagesApi.confirmBalance(active, review)).rejects.toMatchObject(invalid);
    await expect(voyagesApi.confirmBalance({ ...active, coverage_hold_id: other }, review)).rejects.toMatchObject(invalid);
    await expect(voyagesApi.confirmCoverage(held)).rejects.toMatchObject(invalid);
    await expect(voyagesApi.confirmBalance({ ...held, status: 'paused' }, review)).rejects.toMatchObject(invalid);
    expect(transport).not.toHaveBeenCalled();
  });

  it('requires a new hold and preserves prices and deadline when saving an unequal pair', async () => {
    const { held, review, active } = heldReview();
    const open_balance = { fuel_needed_mt: '300', swap_open_mt: '500' };
    const unequal = { ...review, ...open_balance };
    const after = { ...active, revision: 2, coverage_hold_id: crypto.randomUUID(), open_balance };
    send(after);
    expect(await voyagesApi.confirmBalance(held, unequal)).toEqual(after);
    await expect(voyagesApi.confirmCoverage(after)).rejects.toMatchObject(invalid);
    expect(transport).toHaveBeenCalledTimes(1);
    for (const patch of [
      { open_balance: undefined }, { open_balance: { ...open_balance, fuel_needed_mt: '299' } },
      { quantity_mt: '300' }, { coverage_hold_id: other }, { coverage_hold_id: undefined },
    ]) {
      send({ ...after, ...patch });
      await expect(voyagesApi.confirmBalance(held, unequal)).rejects.toMatchObject(invalid);
    }
    send({ ...active, revision: 3 });
    const restore = { ...unequal, revision: 2, fuel_needed_mt: '500', artifact_id: crypto.randomUUID(),
      coverage_hold_id: after.coverage_hold_id };
    expect(await voyagesApi.confirmBalance({ ...after, balance_review_required: true }, restore)).toEqual({ ...active, revision: 3 });
  });

  it('validates projected superseded receipts and refuses to mix a pair into an unrelated watch', async () => {
    const { held, review, active } = heldReview();
    const draft = { artifact_type: 'voyage_draft', artifact_id: crypto.randomUUID(), terms,
      superseded_watch: { watch_id: id, revision: 2 } };
    expect(isValidDeskArtifact(draft)).toBe(true);
    for (const patch of [
      { saved_watch: watch }, { terms: booking }, { superseded_watch: { watch_id: id, revision: 1 } },
      { superseded_watch: { watch_id: 'bad', revision: 2 } }, { superseded_watch: null },
    ]) expect(isValidDeskArtifact({ ...draft, ...patch })).toBe(false);
    expect(isValidDeskArtifact(review)).toBe(true);
    expect(isValidDeskArtifact({ ...review, confirmed_revision: 2 })).toBe(true);
    for (const patch of [
      { confirmed_revision: 3 }, { confirmed_revision: null }, { fuel_needed_mt: '500.000001' },
      { spread_usd_per_mt: '35' }, { confirmed_revision: 2, fuel_needed_mt: '0', swap_open_mt: '0' },
    ]) expect(isValidDeskArtifact({ ...review, ...patch })).toBe(false);
    const pair = { fuel_needed_mt: '0', swap_open_mt: '500' };
    for (const v of [
      { ...active, open_balance: pair }, { ...booked, open_balance: pair }, { ...held, open_balance: null },
      { ...active, balance_review_required: true }, { ...held, balance_review_required: false },
      { ...held, open_balance: { ...pair, swap_open_mt: '0' } }, { ...held, open_balance: { ...pair, ask: '500' } },
    ]) {
      send(v);
      await expect(voyagesApi.get(id)).rejects.toMatchObject(invalid);
    }
  });

  it('binds a coverage confirmation only to the current matched quantity, hold and revision', async () => {
    const current = { ...watch, cutoff_at: new Date(Date.now() + 7_200_000).toISOString(), remind_at: new Date(Date.now() + 5_400_000).toISOString() };
    const held = { ...current, coverage_hold_id: other };
    send(held);
    expect(await voyagesApi.get(id)).toEqual(held);
    send(current);
    const changed = vi.fn();
    const unsubscribe = subscribeVoyageChanges(changed);
    try {
      expect(await voyagesApi.confirmCoverage(held)).toEqual(current);
      expect(changed).toHaveBeenCalledWith(id);
      const [url, init] = transport.mock.calls[1];
      expect(url).toMatch(new RegExp('/desk/watches/' + id + '/confirm-coverage$'));
      expect(init.headers.get('Authorization')).toBe('Bearer synthetic');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body)).toEqual({ expected_revision: 1, coverage_hold_id: other, quantity_mt: '500' });
      for (const value of [current, { ...held, status: 'paused' as const }, { ...held, cutoff_at: '2000-01-01T10:00:00Z' }]) {
        await expect(voyagesApi.confirmCoverage(value)).rejects.toMatchObject(invalid);
      }
      expect(transport).toHaveBeenCalledTimes(2);
      for (const patch of [
        { revision: 2 }, { coverage_hold_id: other }, { status: 'paused' }, { quantity_mt: '300' },
        { watch_id: other }, { target_usd_per_mt: '52' }, { entry_usd_per_mt: '800' }, { product: 'Bio LNG' },
      ]) {
        send({ ...current, ...patch });
        await expect(voyagesApi.confirmCoverage(held)).rejects.toMatchObject(invalid);
      }
      expect(changed).toHaveBeenCalledTimes(1);
      expect(matchesVoyageReview(held, quote, answer)).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  it('accepts a price-free held recap and refuses mixed fuel-only and held receipts', async () => {
    const held = { watch_id: id, revision: 1, coverage_hold_id: other, last_check: null };
    send(held);
    expect(await voyagesApi.recap(id)).toEqual(held);
    for (const patch of [
      { coverage_hold_id: id }, { coverage_hold_id: null }, { last_check: answer },
      { comparator: 'lt' }, { physical_book: {} }, { objective: 'physical' },
    ]) {
      send({ ...held, ...patch });
      await expect(voyagesApi.recap(id)).rejects.toMatchObject(invalid);
    }
    for (const row of [{ ...booked, watch_id: id }, { ...watch, status: 'stopped' }, { ...watch, status: 'expired' }]) {
      send({ ...row, coverage_hold_id: other });
      await expect(voyagesApi.get(id)).rejects.toMatchObject(invalid);
    }
    send({ ...watch, status: 'paused', coverage_hold_id: other });
    expect((await voyagesApi.get(id)).coverage_hold_id).toBe(other);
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

  it('keeps owner navigation private and rejects malformed or duplicated urgent deadlines', async () => {
    const short = { vessel: terms.vessel, port: terms.port, timezone: terms.timezone, cutoff_at: terms.cutoff_at,
      priority: 'urgent', reminder: 'suppressed' };
    const linked = { ...short, watch_id: id, revision: 3 };
    const view = { as_of: watch.remind_at, total: 1, items: [linked] };
    const snapshot = { artifact_type: 'voyage_attention', artifact_id: other };
    send(view);
    expect(await voyagesApi.attention()).toEqual(view);
    const [url, init] = transport.mock.calls[0];
    expect(url.endsWith('/desk/watches?view=attention')).toBe(true);
    expect(init.method ?? 'GET').toBe('GET');
    expect(init.headers.get('Authorization')).toBe('Bearer synthetic');
    expect(init.cache).toBe('no-store');
    expect(isValidDeskArtifact({ ...snapshot, summary: view })).toBe(false);
    expect(isValidDeskArtifact({ ...snapshot, summary: { ...view, items: [short] } })).toBe(true);
    for (const items of [
      [short], [{ ...linked, watch_id: '../other' }], [{ ...linked, revision: 0 }],
      [{ ...linked, revision: 1.5 }], [{ ...linked, entry: '2000' }],
      [{ ...linked, cutoff_at: view.as_of }], [{ ...linked, cutoff_at: '2027-01-08T14:00:00.001Z' }],
      [linked, { ...linked, watch_id: id.toUpperCase() }],
    ]) {
      send({ ...view, items, total: items.length });
      await expect(voyagesApi.attention()).rejects.toMatchObject(invalid);
    }
  });

  it('signals a newly saved voyage only after validating its owner response', async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeVoyageChanges(listener);
    try {
      send({ ...watch, quantity_mt: '400' });
      await expect(voyagesApi.create(terms, other)).rejects.toMatchObject(invalid);
      expect(listener).not.toHaveBeenCalled();
      send(watch);
      await voyagesApi.create(terms, other);
      expect(listener).toHaveBeenCalledExactlyOnceWith(watch.watch_id);
    } finally {
      unsubscribe();
    }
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

  it('posts only the confirmed physical booking and opts into dual reads explicitly', async () => {
    send(booked);
    await expect(voyagesApi.create(booking, id)).resolves.toEqual(booked);
    send({ watches: [booked, watch] });
    await expect(voyagesApi.list(undefined, true)).resolves.toEqual([booked, watch]);
    send(booked);
    await expect(voyagesApi.get(other)).resolves.toEqual(booked);
    expect(transport.mock.calls.map(([url, init]) => [
      url.split('/desk/watches')[1], init.method ?? 'GET', init.body && JSON.parse(init.body),
    ])).toEqual([
      ['', 'POST', { ...booking, command_id: id }], ['?include_physical=true', 'GET', undefined],
      ['/' + other, 'GET', undefined],
    ]);
    send({ ...booked, quantity_mt: '501' });
    await expect(voyagesApi.create(booking, id)).rejects.toMatchObject(invalid);
  });

  it('rejects mixed, null and unknown objectives at read, receipt and write boundaries', async () => {
    const draft = { artifact_type: 'voyage_draft', artifact_id: id, terms: booking };
    expect(isValidDeskArtifact(draft)).toBe(true);
    expect(isValidDeskArtifact({ ...draft, saved_watch: { ...booked, quantity_mt: '500.000000' } })).toBe(true);
    for (const changed of [watch, { ...booked, heads_up_hours: 12 }, { ...booked, product: 'B30' },
      { ...booked, cutoff_at: '2027-01-08T14:00:00.000000001Z' }]) {
      expect(isValidDeskArtifact({ ...draft, saved_watch: changed })).toBe(false);
    }
    const bad = [
      { ...terms, objective: 'physical' }, { ...terms, objective: null }, { ...terms, objective: 'hedged' },
      { ...booking, objective: undefined }, { ...booking, objective: null }, { ...booking, quantity_mt: '0' },
      { ...booking, cutoff_at: '2027-01-08T14:00:00.0000000001Z' },
      ...['matched_long', 'entry_usd_per_mt', 'hedge_period', 'comparator', 'target_usd_per_mt']
        .map(key => ({ ...booking, [key]: null })),
    ];
    for (const input of [...bad, { ...booking, command_id: other }]) {
      expect(isValidDeskArtifact({ ...draft, terms: input })).toBe(false);
      await expect(voyagesApi.create(input as VoyageTerms, id)).rejects.toMatchObject(invalid);
    }
    expect(transport).not.toHaveBeenCalled();
    for (const input of bad) {
      send({ ...booked, ...input });
      await expect(voyagesApi.get(other)).rejects.toMatchObject(invalid);
    }
    expect(matchesVoyageReview(booked, quote, { ...answer, watch_id: other })).toBe(false);
    expect(isValidDeskArtifact({ artifact_type: 'voyage_quote', artifact_id: id, watch: booked, quote,
      result: { ...answer, watch_id: other } })).toBe(false);
  });

  it('accepts a private booking recap without a price and a single complete, current period offer', async () => {
    const recap = { watch_id: other, revision: 1, objective: 'physical', last_check: null };
    send(recap);
    await expect(voyagesApi.recap(other)).resolves.toEqual(recap);
    for (const physical_offer_status of ['needs_window', 'unsupported', 'no_match', 'unavailable']) {
      const current = { ...recap, physical_offer_status };
      send(current);
      await expect(voyagesApi.recap(other)).resolves.toEqual(current);
    }
    for (const availability_window of ['SPOT', '2027-01', '2027-Q1', '2027-CAL']) {
      const valid = { ...recap, physical_offer: { ...physicalOffer, availability_window } };
      send(valid);
      await expect(voyagesApi.recap(other)).resolves.toEqual(valid);
    }
    for (const extra of [{ last_check: {} }, { comparator: null }, { target_usd_per_mt: '25' }, { physical_book: null },
      { objective: null }, { physical_offer: null }, { last_check: undefined }, { physical_offer_status: null },
      { physical_offer_status: 'booked' }, { physical_offer_status: 'no_match', physical_offer: physicalOffer }]) {
      send({ ...recap, ...extra });
      await expect(voyagesApi.recap(other)).rejects.toMatchObject(invalid);
    }
    for (const extra of [
      { availability_window: 'JANUARY' }, { availability_window: '2026-12' }, { availability_window: '2026-Q4' },
      { availability_window: '2026-CAL' }, { market_product: 'UCOME_B100' }, { delivery_point: 'Unknown' },
      { quantity_mt: '500.001' }, { available_mt: '499.99' }, { ask_usd_per_mt: '0' }, { max_age_minutes: 16 },
      { updated_at: '2027-01-06T10:01:00.000000001Z' }, { expires_at: physicalOffer.as_of },
      { expires_at: '2027-01-06T10:10:00.000000322Z' },
    ]) {
      send({ ...recap, physical_offer: { ...physicalOffer, ...extra } });
      await expect(voyagesApi.recap(other)).rejects.toMatchObject(invalid);
    }
    send({ watch_id: other, revision: 1, last_check: null, comparator: 'lt', target_usd_per_mt: '20',
      physical_offer: physicalOffer });
    await expect(voyagesApi.recap(other)).rejects.toMatchObject(invalid);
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

  it('signals a final stop only after verifying the stopped state and revision', async () => {
    const changed = vi.fn();
    const unsub = subscribeVoyageChanges(changed);
    try {
      for (const status of ['active', 'paused']) {
        send({ ...watch, status, revision: 2 });
        await expect(voyagesApi.change(id, 'stop', 1, other)).rejects.toMatchObject(invalid);
      }
      expect(changed).not.toHaveBeenCalled();
      send({ ...watch, status: 'stopped', revision: 2 });
      await voyagesApi.change(id, 'stop', 1, other);
      expect(changed).toHaveBeenCalledExactlyOnceWith(id, 'stopped');
    } finally {
      unsub();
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
