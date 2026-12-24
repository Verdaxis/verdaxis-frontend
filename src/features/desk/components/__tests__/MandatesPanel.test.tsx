import { createHash } from 'node:crypto';
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import type { DeskApi } from '../../api/deskApi';
import type { DeskMandate, DeskMandateInput } from '../../api/deskTypes';
import { PasskeyError, getPasskeyAssertion } from '../../api/webauthn';
import { capabilities, mandate } from '../../__tests__/fixtures';
import { deskLiveStore } from '../../liveUpdates';
import { MandatesPanel, mandateDraftProblem, type MandateDraft } from '../MandatesPanel';

vi.mock('../../api/webauthn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/webauthn')>()),
  getPasskeyAssertion: vi.fn(),
}));

const assertion = vi.mocked(getPasskeyAssertion);
const signed = { challenge_id: 'challenge-1' } as Awaited<ReturnType<typeof getPasskeyAssertion>>;

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

/** A Desk API that stores mandates, as the server would. */
function fakeApi(initial: DeskMandate[] = [mandate()]) {
  let stored = initial;
  const update = (id: string, status: DeskMandate['status']) => {
    stored = stored.map((entry) => (entry.id === id ? { ...entry, status } : entry));
    return stored.find((entry) => entry.id === id) as DeskMandate;
  };
  const mandates = {
    list: vi.fn(async () => stored),
    create: vi.fn(async (input: DeskMandateInput) => {
      const created = mandate({ ...input, id: 'mandate-new', status: 'active' });
      stored = [created, ...stored];
      return created;
    }),
    setStatus: vi.fn(async (id: string, change: { status: 'active' | 'paused' }) => update(id, change.status)),
    revoke: vi.fn(async (id: string) => update(id, 'revoked')),
  };
  const webauthn = { stepUpStart: vi.fn(async () => ({ challenge_id: 'challenge-1', options: {} })) };
  return { api: { mandates, webauthn } as unknown as DeskApi, mandates, webauthn };
}

/** The SHA-256 hex digest that the step-up of a new mandate binds, computed apart from the code under test. */
const sha256Hex = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const fill = (form: HTMLElement, label: string, value: string) => {
  fireEvent.change(within(form).getByLabelText(label), { target: { value } });
};

describe('MandatesPanel', () => {
  beforeEach(() => {
    assertion.mockReset();
  });

  afterEach(() => {
    deskLiveStore.clear();
  });

  it('creates a buyer mandate after review, signed with the passkey', async () => {
    assertion.mockResolvedValue(signed);
    const { api, mandates, webauthn } = fakeApi([]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);

    expect(await screen.findByText('You have no mandates.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New buyer mandate' }));
    const form = screen.getByRole('form', { name: 'New buyer mandate' });
    fill(form, 'Name', 'Singapore top-up');
    fill(form, 'Product', 'B30');
    fill(form, 'Delivery point', 'Singapore');
    fill(form, 'Largest order (MT)', '500');
    fill(form, 'Daily limit (MT)', '1000');
    fill(form, 'Highest price (USD/MT)', '760.00');
    fill(form, 'Expires at the end of (UTC)', '2099-01-31');
    fireEvent.click(within(form).getByRole('button', { name: 'Review and activate' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('This lets the Desk buy for you')).toBeTruthy();
    expect(within(dialog).getByText('$760.00')).toBeTruthy();
    expect(mandates.create).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Activate mandate' }));

    await waitFor(() => expect(mandates.create).toHaveBeenCalledTimes(1));
    const input = mandates.create.mock.calls[0][0];
    expect(input).toMatchObject({
      kind: 'buyer_mandate',
      label: 'Singapore top-up',
      rules: { market_product: 'B30', delivery_point: 'Singapore' },
      max_order_qty_mt: '500',
      max_daily_qty_mt: '1000',
      max_price_usd: '760.00',
      spread_over_index_usd: null,
      expires_at: '2099-01-31T23:59:59Z',
      webauthn_assertion: signed,
    });
    // The challenge binds the exact terms, not the request ID: keys sorted, no spaces, absent limits as null.
    const canonicalTerms = '{"expires_at":"2099-01-31T23:59:59Z","kind":"buyer_mandate","label":"Singapore top-up",'
      + '"last_look_threshold_mt":null,"max_daily_qty_mt":"1000","max_order_qty_mt":"500","max_price_usd":"760.00",'
      + '"rules":{"delivery_point":"Singapore","market_product":"B30"},"spread_over_index_usd":null}';
    expect(webauthn.stepUpStart).toHaveBeenCalledWith('activate_mandate', `create-mandate:${sha256Hex(canonicalTerms)}`);
    expect(webauthn.stepUpStart).not.toHaveBeenCalledWith('activate_mandate', input.client_request_id);
    expect(await screen.findByTestId('desk-mandate')).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('says in plain sight what a mandate lets the Desk do, and keeps the explanation of its limits in a tip', async () => {
    const { api } = fakeApi([]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);

    expect((await screen.findByText(/without asking each time/)).closest('[hidden]')).toBeNull();
    expect(screen.getByText(/Your passkey signs/).closest('[hidden]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New buyer mandate' }));
    expect(screen.getByText(/never buys above the highest price/).closest('[hidden]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'More about New buyer mandate' })).toBeTruthy();
  });

  it('offers supplier quote rules to a supplier, with a spread and a last look', async () => {
    const { api, mandates } = fakeApi([]);
    render(<MandatesPanel api={api} capabilities={capabilities({ role: 'SUPPLIER', proactive_enabled: true })} />);

    fireEvent.click(await screen.findByRole('button', { name: 'New supplier quote rule' }));
    const form = screen.getByRole('form', { name: 'New supplier quote rule' });
    expect(within(form).queryByLabelText('Highest price (USD/MT)')).toBeNull();
    fill(form, 'Name', 'Rotterdam quotes');
    fill(form, 'Product', 'B100');
    fill(form, 'Delivery point', 'Rotterdam');
    fill(form, 'Largest order (MT)', '300');
    fill(form, 'Daily limit (MT)', '900');
    fill(form, 'Spread over index (USD/MT)', '-2.50');
    fill(form, 'Last look above (MT, optional)', '250');
    fireEvent.click(within(form).getByRole('button', { name: 'Review and activate' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Activate mandate' }));

    await waitFor(() => expect(mandates.create).toHaveBeenCalledTimes(1));
    expect(mandates.create.mock.calls[0][0]).toMatchObject({
      kind: 'supplier_quote_rule',
      max_price_usd: null,
      spread_over_index_usd: '-2.50',
      last_look_threshold_mt: '250',
      webauthn_assertion: undefined,
    });
  });

  it('refuses a draft whose largest order is above the daily limit', async () => {
    const { api, mandates } = fakeApi([]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);

    fireEvent.click(await screen.findByRole('button', { name: 'New buyer mandate' }));
    const form = screen.getByRole('form', { name: 'New buyer mandate' });
    fill(form, 'Name', 'Too big');
    fill(form, 'Product', 'B30');
    fill(form, 'Delivery point', 'Singapore');
    fill(form, 'Largest order (MT)', '2000');
    fill(form, 'Daily limit (MT)', '1000');
    fireEvent.click(within(form).getByRole('button', { name: 'Review and activate' }));

    const message = within(form).getByRole('alert');
    expect(message.textContent).toBe('The largest order cannot be more than the daily limit.');
    const field = within(form).getByLabelText('Largest order (MT)');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toBe(message.id);
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mandates.create).not.toHaveBeenCalled();
  });

  it('pauses without a passkey and resumes with one', async () => {
    assertion.mockResolvedValue(signed);
    const { api, mandates, webauthn } = fakeApi();
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(mandates.setStatus).toHaveBeenCalledWith('mandate-1', { status: 'paused' }));
    expect(webauthn.stepUpStart).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(mandates.setStatus).toHaveBeenLastCalledWith('mandate-1', {
      status: 'active',
      webauthn_assertion: signed,
    }));
    expect(webauthn.stepUpStart).toHaveBeenCalledWith('activate_mandate', 'resume-mandate:mandate-1');
    expect(await screen.findByRole('button', { name: 'Pause' })).toBeTruthy();
  });

  it('revokes from the confirmation dialog, signed with the passkey', async () => {
    assertion.mockResolvedValue(signed);
    const { api, mandates, webauthn } = fakeApi();
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Revoke this mandate?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(mandates.revoke).toHaveBeenCalledWith('mandate-1', signed));
    expect(webauthn.stepUpStart).toHaveBeenCalledWith('activate_mandate', 'revoke-mandate:mandate-1');
    const item = screen.getByTestId('desk-mandate');
    await waitFor(() => expect(item.querySelector('[data-status]')?.getAttribute('data-status')).toBe('revoked'));
    expect(within(item).queryByRole('button')).toBeNull();
  });

  it('keeps the mandate and sends nothing when the passkey prompt is closed', async () => {
    assertion.mockRejectedValue(new PasskeyError('cancelled', 'closed'));
    const { api, mandates } = fakeApi();
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    expect(await within(dialog).findByText(/^The passkey prompt was closed, so nothing changed/)).toBeTruthy();
    expect(mandates.revoke).not.toHaveBeenCalled();
  });

  it('reloads when the live feed reports a change to the mandates', async () => {
    const { api, mandates } = fakeApi();
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    await screen.findByTestId('desk-mandate');
    expect(mandates.list).toHaveBeenCalledTimes(1);

    act(() => deskLiveStore.invalidate('mandates'));

    await waitFor(() => expect(mandates.list).toHaveBeenCalledTimes(2));
  });
});

describe('mandateDraftProblem', () => {
  const now = new Date('2026-12-04T12:00:00Z');
  const draft = (overrides: Partial<MandateDraft> = {}): MandateDraft => ({
    label: 'Top-up',
    product: 'B30',
    hub: 'Singapore',
    maxOrder: '500',
    maxDaily: '1000',
    maxPrice: '760',
    spread: '',
    lastLook: '',
    expiresOn: '2026-12-31',
    ...overrides,
  });

  it.each([
    [{}, null],
    [{ label: ' ' }, 'mandates.errors.label'],
    [{ maxOrder: '100001' }, 'mandates.errors.maxOrder'],
    [{ maxOrder: '100000.000000000001', maxDaily: '200000' }, 'mandates.errors.maxOrder'],
    [{ maxOrder: '100000', maxDaily: '200000' }, null],
    [{ maxDaily: '500000.000000000001' }, 'mandates.errors.maxDaily'],
    [{ maxOrder: '1000.000000000000001', maxDaily: '1000' }, 'mandates.errors.orderAboveDaily'],
    [{ maxOrder: '1000.000', maxDaily: '1000' }, null],
    [{ maxPrice: '100000.000000000001' }, 'mandates.errors.maxPrice'],
    [{ maxDaily: '0' }, 'mandates.errors.maxDaily'],
    [{ maxPrice: '' }, 'mandates.errors.maxPrice'],
    [{ expiresOn: '2026-12-03' }, 'mandates.errors.expiry'],
  ] as Array<[Partial<MandateDraft>, string | null]>)('checks a buyer draft %#', (overrides, expected) => {
    expect(mandateDraftProblem(draft(overrides), 'buyer_mandate', now)?.key ?? null).toBe(expected);
  });

  it('needs a spread for a supplier quote rule but no price', () => {
    expect(mandateDraftProblem(draft({ maxPrice: '' }), 'supplier_quote_rule', now)?.key).toBe('mandates.errors.spread');
    expect(mandateDraftProblem(draft({ maxPrice: '', spread: '1.5' }), 'supplier_quote_rule', now)).toBeNull();
  });
});
