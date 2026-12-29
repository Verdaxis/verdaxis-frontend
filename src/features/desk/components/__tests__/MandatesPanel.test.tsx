import { createHash } from 'node:crypto';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { DeskApiError, type DeskApi } from '../../api/deskApi';
import type { DeskMandate, DeskMandateInput } from '../../api/deskTypes';
import { PasskeyError, getPasskeyAssertion } from '../../api/webauthn';
import { capabilities, mandate } from '../../__tests__/fixtures';
import { deskLiveStore } from '../../liveUpdates';
import { MandatesPanel, mandateDraftProblem, type MandateDraft } from '../MandatesPanel';

// Keep these tests independent of public catalog availability.
vi.mock('../../../../services/api', () => ({
  api: { catalog: { products: async () => { throw new Error('Offline'); }, deliveryPoints: async () => [] } },
}));

vi.mock('../../api/webauthn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/webauthn')>()),
  getPasskeyAssertion: vi.fn(),
}));

const assertion = vi.mocked(getPasskeyAssertion);
const revision = '2026-12-04T12:00:00.000001Z';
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
    cleanup();
    vi.useRealTimers();
    deskLiveStore.clear();
  });

  it('summarizes multiple rules and keeps all limits visible before resuming or revoking', async () => {
    const { api } = fakeApi([mandate(), mandate({ id: 'two', status: 'paused', updated_at: revision })]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    await screen.findByRole('button', { name: 'Resume' });
    const [active, paused] = screen.getAllByTestId('desk-mandate');
    expect(paused.querySelector('details')).toBeNull();
    const summary = within(active).getByText('B30 · Singapore · Spot · Up to 500 MT per order');
    fireEvent.click(summary);
    expect(active.querySelector('details')?.open).toBe(true);
    expect(within(active).getByText('$760.00/MT')).toBeTruthy();
    fireEvent.click(summary);
    fireEvent.click(within(active).getByRole('button', { name: 'Revoke' }));
    expect(within(screen.getByRole('dialog')).getByText('$760.00/MT')).toBeTruthy();
    expect(api.mandates.revoke).not.toHaveBeenCalled();
  });

  it('offers creation above existing rules and returns focus there on cancel', async () => {
    const { api, mandates } = fakeApi();
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    const item = await screen.findByTestId('desk-mandate');
    const create = () => screen.getByRole('button', { name: 'New buyer mandate' });
    expect(create().compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(item).getAllByText(i18n.t('desk:mandate.kinds.buyer_mandate'))).toHaveLength(1);
    fireEvent.click(create());
    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(create());
    expect(mandates.create).not.toHaveBeenCalled();
  });

  it('opens a paced buying question in chat only when supported, without activating a mandate', async () => {
    const { api, mandates, webauthn } = fakeApi([]);
    const start = vi.fn();
    const panel = (enabled: boolean) => <MandatesPanel api={api} startInChat={start}
      capabilities={capabilities({ proactive_enabled: true, accumulation_strategies: enabled })} />;
    const view = render(panel(false));
    await screen.findByText('You have no mandates.');
    expect(screen.queryByRole('button', { name: 'Buy over time' })).toBeNull();
    view.rerender(panel(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Buy over time' }));
    expect(start).toHaveBeenCalledWith(i18n.t('desk:mandate.strategyPrompt'));
    expect(screen.queryByRole('form')).toBeNull();
    expect(mandates.create).not.toHaveBeenCalled();
    expect(webauthn.stepUpStart).not.toHaveBeenCalled();
  });

  it('reviews, signs and displays an optional paced purchase, preserving decimal spelling', async () => {
    assertion.mockResolvedValue(signed);
    const { api, mandates, webauthn } = fakeApi([]);
    render(<MandatesPanel api={api} capabilities={capabilities({
      proactive_enabled: true, has_passkey: true, accumulation_strategies: true,
    })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New buyer mandate' }));
    const form = screen.getByRole('form');
    fill(form, 'Name', 'Singapore top-up');
    fill(form, 'Product', 'B30');
    fill(form, 'Delivery point', 'Singapore');
    fill(form, 'Largest order (MT)', '500');
    fill(form, 'Daily limit (MT)', '1000');
    fill(form, 'Highest price (USD/MT)', '760.00');
    fill(form, 'Buying pace', 'accelerating');
    fill(form, 'Total target (MT)', '2500.00');
    fill(form, 'Best eligible ask per decision (%)', '20');
    fireEvent.click(within(form).getByRole('button', { name: 'Review and activate' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Start slowly, then increase')).toBeTruthy();
    expect(within(dialog).getByText('20%')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Simulate strategy' })).toBeTruthy();
    expect(mandates.create).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Activate mandate' }));
    const result = await screen.findByTestId('desk-mandate');
    expect(within(result).getByText('Start slowly, then increase')).toBeTruthy();
    const input = mandates.create.mock.calls[0][0];
    expect(input.rules.accumulation).toEqual({ pacing: 'accelerating', target_mt: '2500.00', participation_pct: '20' });
    const canonicalTerms = '{"expires_at":"' + input.expires_at + '","kind":"buyer_mandate","label":"Singapore top-up",'
      + '"last_look_threshold_mt":null,"max_daily_qty_mt":"1000","max_order_qty_mt":"500","max_price_usd":"760.00",'
      + '"rules":{"accumulation":{"pacing":"accelerating","participation_pct":"20","target_mt":"2500.00"},'
      + '"delivery_point":"Singapore","market_product":"B30"},"spread_over_index_usd":null}';
    expect(webauthn.stepUpStart).toHaveBeenCalledWith('activate_mandate', `create-mandate:${sha256Hex(canonicalTerms)}`);
  });

  it('keeps counts visible when the rollout is off and preserves pause and revoke', async () => {
    const { api } = fakeApi([mandate({ committed_qty_mt: '450', rules: {
      ...mandate().rules, accumulation: { pacing: 'even', target_mt: '2500', participation_pct: '30' },
    } })]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    expect((await screen.findByText('Counted toward target')).nextSibling?.textContent).toBe('450 MT');
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New buyer mandate' }));
    expect(screen.queryByLabelText('Buying pace')).toBeNull();
  });

  it('creates a buyer mandate after review, signed with the passkey', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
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
    fill(form, 'Expires at the end of (UTC)', '2027-01-31');
    fireEvent.click(within(form).getByRole('button', { name: 'Review and activate' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(i18n.t('desk:mandate.activateTitleBuyer'))).toBeTruthy();
    expect(within(dialog).getByText(i18n.t('desk:mandate.activateDescription'))).toBeTruthy();
    expect(within(dialog).getByText('$760.00/MT')).toBeTruthy();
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
      expires_at: '2027-01-31T23:59:59Z',
      webauthn_assertion: signed,
    });
    // The challenge binds the exact terms, not the request ID: keys sorted, no spaces, absent limits as null.
    const canonicalTerms = '{"expires_at":"2027-01-31T23:59:59Z","kind":"buyer_mandate","label":"Singapore top-up",'
      + '"last_look_threshold_mt":null,"max_daily_qty_mt":"1000","max_order_qty_mt":"500","max_price_usd":"760.00",'
      + '"rules":{"delivery_point":"Singapore","market_product":"B30"},"spread_over_index_usd":null}';
    expect(webauthn.stepUpStart).toHaveBeenCalledWith('activate_mandate', `create-mandate:${sha256Hex(canonicalTerms)}`);
    expect(webauthn.stepUpStart).not.toHaveBeenCalledWith('activate_mandate', input.client_request_id);
    const result = await screen.findByTestId('desk-mandate');
    expect(document.activeElement).toBe(result.closest('li'));
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('says in plain sight what a mandate lets the Desk do, and keeps the explanation of its limits in a tip', async () => {
    const { api } = fakeApi([]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);

    expect((await screen.findByText(/without asking each time/)).closest('[hidden]')).toBeNull();
    expect(screen.getByText(/Your passkey signs/).closest('[hidden]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New buyer mandate' }));
    expect((await screen.findByText(/never buys above the highest price/)).closest('[hidden]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'More about New buyer mandate' })).toBeTruthy();
  });

  it('reviews, signs and stores both buyer price limits and the last-look threshold exactly', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
    assertion.mockResolvedValue(signed);
    const { api, mandates, webauthn } = fakeApi([]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New buyer mandate' }));
    const form = screen.getByRole('form', { name: 'New buyer mandate' });
    fill(form, 'Name', 'Singapore index');
    fill(form, 'Product', 'B30');
    fill(form, 'Delivery point', 'Singapore');
    fill(form, 'Largest order (MT)', '500');
    fill(form, 'Daily limit (MT)', '1000');
    fill(form, 'Highest price (USD/MT)', '760.005');
    fill(form, i18n.t('desk:mandates.fields.maxSpread'), ' -2.125 ');
    fill(form, i18n.t('desk:mandates.fields.lastLook'), '250.01');
    fill(form, 'Expires at the end of (UTC)', '2027-01-31');
    fireEvent.click(within(form).getByRole('button', { name: 'Review and activate' }));
    const review = within(await screen.findByRole('dialog'));
    expect(review.getByText(i18n.t('desk:terms.window')).nextSibling?.textContent).toBe('SPOT');
    expect(review.getByText(i18n.t('desk:mandate.confirmFromThreshold'))).toBeTruthy();
    expect(review.getByText(i18n.t('desk:mandate.maxPrice')).nextSibling?.textContent).toBe('$760.005/MT');
    expect(review.getByText(i18n.t('desk:mandate.maxSpread')).nextSibling?.textContent).toBe('-$2.125/MT');
    expect(review.getByText(i18n.t('desk:mandate.lastLook')).nextSibling?.textContent).toBe('250.01 MT');
    expect(review.queryByText(i18n.t('desk:mandates.unreachableLastLook'))).toBeNull();
    expect(webauthn.stepUpStart).not.toHaveBeenCalled();
    fireEvent.click(review.getByRole('button', { name: 'Activate mandate' }));
    await waitFor(() => expect(mandates.create).toHaveBeenCalledTimes(1));
    const canonicalTerms = '{"expires_at":"2027-01-31T23:59:59Z","kind":"buyer_mandate","label":"Singapore index",'
      + '"last_look_threshold_mt":"250.01","max_daily_qty_mt":"1000","max_order_qty_mt":"500","max_price_usd":"760.005",'
      + '"rules":{"delivery_point":"Singapore","market_product":"B30"},"spread_over_index_usd":"-2.125"}';
    expect(webauthn.stepUpStart).toHaveBeenCalledWith('activate_mandate', `create-mandate:${sha256Hex(canonicalTerms)}`);
    expect(mandates.create.mock.calls[0][0]).toMatchObject({ ...JSON.parse(canonicalTerms), webauthn_assertion: signed });
  });

  it('keeps the affected rule in place when pausing it', async () => {
    const { api } = fakeApi([mandate(), mandate({ id: 'second', label: 'Second rule', updated_at: revision })]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    const items = await screen.findAllByTestId('desk-mandate');
    fireEvent.click(within(items[1]).getByRole('button', { name: 'Pause' }));
    await within(items[1]).findByRole('button', { name: 'Resume' });
    expect(screen.getAllByTestId('desk-mandate')[1]).toBe(items[1]);
    expect(document.activeElement).toBe(items[1].closest('li'));

    fireEvent.click(within(items[1]).getByRole('button', { name: 'Resume' }));
    const other = screen.getByRole('button', { name: 'New buyer mandate' });
    other.focus();
    await within(items[1]).findByRole('button', { name: 'Pause' });
    expect(document.activeElement).toBe(other);
  });

  it.each([
    ['active', 'Pause', 'paused', 'Resume'],
    ['paused', 'Resume', 'active', 'Pause'],
  ] as const)('never changes a focused %s rule button into its opposite on a live update', async (status, before, next, after) => {
    const initial = mandate({ status });
    const { api, mandates } = fakeApi([initial]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    const button = await screen.findByRole('button', { name: before });
    button.focus();
    // Repeated snapshots must keep a valid keyboard action intact.
    mandates.list.mockResolvedValueOnce([{ ...initial }]);
    await act(async () => deskLiveStore.invalidate('mandates'));
    expect(document.activeElement).toBe(button);

    // Browsers activate the pressed button on Space release. If another tab
    // changed its meaning in the meantime, that original target must be gone.
    fireEvent.keyDown(button, { key: ' ', code: 'Space' });
    mandates.list.mockResolvedValueOnce([mandate({ status: next })]);
    await act(async () => deskLiveStore.invalidate('mandates'));
    const replacement = screen.getByRole('button', { name: after });
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(replacement.closest('li'));
    fireEvent.keyUp(document.activeElement!, { key: ' ', code: 'Space' });

    const other = screen.getByRole('button', { name: 'New buyer mandate' });
    other.focus();
    await act(async () => deskLiveStore.invalidate('mandates'));
    expect(screen.getByRole('button', { name: before })).toBeTruthy();
    expect(document.activeElement).toBe(other);
    expect(mandates.setStatus).not.toHaveBeenCalled();
  });

  it.each(['paused again', 'revoked', 'intermediate active', 'unchanged', 'unmounted', 'permission lost', 'terms changed'] as const)(
    'rechecks a held Resume passkey when another tab reports %s', async scenario => {
      const initial = mandate({ status: 'paused', updated_at: revision });
      const { api, mandates } = fakeApi([initial]);
      let finish!: (value: typeof signed) => void;
      assertion.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const view = render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
      await waitFor(() => expect(assertion).toHaveBeenCalledOnce());

      const remote = async (value: DeskMandate) => {
        mandates.list.mockResolvedValueOnce([value]);
        await act(async () => deskLiveStore.invalidate('mandates'));
      };
      if (scenario === 'unmounted') view.unmount();
      else if (scenario === 'permission lost') {
        view.rerender(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: false, has_passkey: true })} />);
      } else if (scenario === 'terms changed') await remote({ ...initial, max_price_usd: '760.0001' });
      else if (scenario === 'revoked') await remote({ ...initial, status: 'revoked' });
      else if (scenario === 'paused again') {
        // A resume followed by a pause in a second tab can arrive as one
        // snapshot with the same status and terms but a newer revision.
        await remote({ ...initial, updated_at: '2026-12-04T12:00:00.000003Z' });
      } else {
        if (scenario === 'intermediate active') await remote({ ...initial, status: 'active' });
        await remote({ ...initial, rules: { delivery_point: 'Singapore', market_product: 'B30' } });
      }
      await act(async () => { finish(signed); });

      if (scenario === 'unchanged') {
        expect(mandates.setStatus).toHaveBeenCalledExactlyOnceWith(initial.id, {
          status: 'active', expected_updated_at: revision, webauthn_assertion: signed,
        });
      } else {
        expect(mandates.setStatus).not.toHaveBeenCalled();
        if (scenario === 'paused again') {
          expect(screen.getByText(i18n.t('desk:errors.conflict'))).toBeTruthy();
          assertion.mockResolvedValueOnce(signed);
          fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
          await waitFor(() => expect(mandates.setStatus).toHaveBeenCalledOnce());
          expect(assertion).toHaveBeenCalledTimes(2);
          expect(mandates.setStatus).toHaveBeenCalledWith(initial.id, {
            status: 'active', expected_updated_at: '2026-12-04T12:00:00.000003Z', webauthn_assertion: signed,
          });
        }
      }
    },
  );

  it('does not submit a pending revocation after the review closed on a remote revoke', async () => {
    const { api, mandates } = fakeApi();
    let finish!: (value: typeof signed) => void;
    assertion.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(assertion).toHaveBeenCalledOnce());
    mandates.list.mockResolvedValue([mandate({ status: 'revoked' })]);
    await act(async () => deskLiveStore.invalidate('mandates'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => { finish(signed); });
    expect(mandates.revoke).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([true, false])('respects activation permission during a new mandate prompt (kept: %s)', async kept => {
    let finish!: (value: typeof signed) => void;
    assertion.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { api, mandates } = fakeApi([]);
    const panel = (enabled: boolean) => (
      <MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: enabled, has_passkey: true })} />
    );
    const view = render(panel(true));
    fireEvent.click(await screen.findByRole('button', { name: 'New buyer mandate' }));
    const form = screen.getByRole('form', { name: 'New buyer mandate' });
    fill(form, 'Name', 'Top-up');
    fill(form, 'Product', 'B30');
    fill(form, 'Delivery point', 'Singapore');
    fill(form, 'Largest order (MT)', '300');
    fill(form, 'Daily limit (MT)', '900');
    fill(form, 'Highest price (USD/MT)', '750');
    fireEvent.click(within(form).getByRole('button', { name: 'Review and activate' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Activate mandate' }));
    await waitFor(() => expect(assertion).toHaveBeenCalledOnce());
    view.rerender(panel(kept));
    await act(async () => deskLiveStore.invalidate('mandates'));
    await act(async () => { finish(signed); });
    expect(mandates.create).toHaveBeenCalledTimes(kept ? 1 : 0);
  });

  it.each([undefined, 'bad', '2026-12-04T12:00:00.001Z', '2026-02-30T10:00:00.000000Z'])(
    'refreshes instead of signing a resume with invalid revision %s', async updated_at => {
      const { api, mandates, webauthn } = fakeApi([mandate({ status: 'paused', updated_at })]);
      render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
      expect(await screen.findByText(i18n.t('desk:errors.conflict'))).toBeTruthy();
      expect(webauthn.stepUpStart).not.toHaveBeenCalled();
      expect(mandates.setStatus).not.toHaveBeenCalled();
      expect(mandates.list).toHaveBeenCalledTimes(2);
    },
  );

  it.each([409, 422])('reads a refused resume (%s) without sending a weaker retry', async status => {
    const initial = mandate({ status: 'paused', updated_at: revision });
    const { api, mandates } = fakeApi([initial]);
    mandates.setStatus.mockRejectedValueOnce(new DeskApiError('Refused', status, null));
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    const resume = await screen.findByRole('button', { name: 'Resume' });
    mandates.list.mockResolvedValue([{ ...initial, updated_at: '2026-12-04T12:00:00.000003Z' }]);
    fireEvent.click(resume);
    expect(await screen.findByText(i18n.t('desk:errors.conflict'))).toBeTruthy();
    expect(mandates.setStatus).toHaveBeenCalledExactlyOnceWith(initial.id, {
      status: 'active', expected_updated_at: revision, webauthn_assertion: undefined,
    });
    expect(mandates.list).toHaveBeenCalledTimes(2);
  });

  it('keeps a confirmed pause when an older live reload arrives last', async () => {
    const { api, mandates } = fakeApi();
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    const pause = await screen.findByRole('button', { name: 'Pause' });
    let finish!: (page: DeskMandate[]) => void;
    mandates.list.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    act(() => deskLiveStore.invalidate('mandates'));
    expect(mandates.list).toHaveBeenCalledTimes(2);
    fireEvent.click(pause);
    await screen.findByRole('button', { name: 'Resume' });
    await act(async () => { finish([mandate()]); });
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(mandates.setStatus).toHaveBeenCalledTimes(1);
  });

  it('keeps the latest status if a pause returns after a later change from another device', async () => {
    const initial = mandate({ updated_at: '2026-12-04T12:00:00Z' });
    const { api, mandates } = fakeApi([initial]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    const pause = await screen.findByRole('button', { name: 'Pause' });
    let finish!: (value: DeskMandate) => void;
    mandates.setStatus.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(pause);
    const latest = mandate({ updated_at: '2026-12-04T12:00:01.000003Z' });
    mandates.list.mockResolvedValue([latest]);
    await act(async () => deskLiveStore.invalidate('mandates'));
    await act(async () => { finish(mandate({ status: 'paused', updated_at: '2026-12-04T12:00:01.000001Z' })); });
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
  });

  it.each([
    { role: 'BUYER' as const, proactive_enabled: false },
    { role: 'SUPPLIER' as const, proactive_enabled: true },
  ])('can revoke but cannot resume a buyer mandate for $role, proactive=$proactive_enabled', async (current) => {
    const { api, mandates } = fakeApi([mandate({ status: 'paused' })]);
    render(<MandatesPanel api={api} capabilities={capabilities(current)} />);
    const card = within(await screen.findByTestId('desk-mandate'));
    expect(card.queryByRole('button', { name: 'Resume' })).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'Revoke' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(mandates.revoke).toHaveBeenCalledTimes(1));
    expect(mandates.setStatus).not.toHaveBeenCalled();
  });

  it('checks the stored status when the server paused a mandate but the response was lost', async () => {
    const { api, mandates } = fakeApi();
    const save = mandates.setStatus.getMockImplementation()!;
    mandates.setStatus.mockImplementationOnce(async (id, change) => {
      await save(id, change);
      throw new TypeError('Network disconnected');
    });
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(mandates.setStatus).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('closes a remote revocation without losing the reader (moved on: %s)', async (moved) => {
    const { api, mandates } = fakeApi();
    // The real Orders view surrounds each list with a focusable fallback
    // for dialogs whose openers have disappeared.
    render(
      <main>
        <section aria-labelledby="rules">
          <h1 id="rules">Rules</h1>
          <MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />
        </section>
      </main>,
    );
    const revoke = await screen.findByRole('button', { name: 'Revoke' });
    const item = revoke.closest('li')!;
    const reveal = vi.fn();
    item.scrollIntoView = reveal;
    revoke.focus();
    fireEvent.click(revoke);
    expect(screen.getByRole('dialog')).toBeTruthy();
    const other = screen.getByRole('button', { name: 'New buyer mandate' });
    if (moved) other.focus();

    mandates.list.mockResolvedValue([mandate({ status: 'revoked' })]);
    await act(async () => deskLiveStore.invalidate('mandates'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(moved ? other : item);
    expect(reveal).toHaveBeenCalledTimes(moved ? 0 : 1);
    other.focus();
    await act(async () => deskLiveStore.invalidate('mandates'));
    expect(document.activeElement).toBe(other);
    expect(reveal).toHaveBeenCalledTimes(moved ? 0 : 1);
    expect(mandates.revoke).not.toHaveBeenCalled();
  });

  it('keeps one request ID for the same reviewed terms, even after editing and restoring a value', async () => {
    const { api, mandates } = fakeApi([]);
    mandates.create.mockRejectedValueOnce(new TypeError('Network disconnected'))
      .mockRejectedValueOnce(new TypeError('Network disconnected'));
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New buyer mandate' }));
    const form = screen.getByRole('form', { name: 'New buyer mandate' });
    fill(form, 'Name', 'Top-up');
    fill(form, 'Product', 'B30');
    fill(form, 'Delivery point', 'Singapore');
    fill(form, 'Largest order (MT)', '300');
    fill(form, 'Daily limit (MT)', '900');
    const send = async (price: string) => {
      fill(form, 'Highest price (USD/MT)', price);
      fireEvent.click(within(form).getByRole('button', { name: 'Review and activate' }));
      const dialog = within(await screen.findByRole('dialog'));
      fireEvent.click(dialog.getByRole('button', { name: 'Activate mandate' }));
      return dialog;
    };
    for (const price of ['749', '760']) {
      const dialog = await send(price);
      await dialog.findByRole('alert');
      fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    }
    await send(' 749 ');
    await waitFor(() => expect(mandates.create).toHaveBeenCalledTimes(3));
    const [original, changed, restored] = mandates.create.mock.calls.map(([input]) => input.client_request_id);
    expect(original).toBeTruthy();
    expect(changed).not.toBe(original);
    expect(restored).toBe(original);
  });

  it.each([
    ['300.009', '300.001', true],
    ['300.009', '300.00', false],
    ['300', '300.0000000001', true],
    ['300', '299.99', false],
  ] as const)('explains when a %s MT cap cannot reach last look at %s', async (maximum, threshold, unreachable) => {
    const { api } = fakeApi([mandate({ max_order_qty_mt: maximum, last_look_threshold_mt: threshold })]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true })} />);
    const card = within(await screen.findByTestId('desk-mandate'));
    expect(Boolean(card.queryByText(i18n.t('desk:mandates.unreachableLastLook')))).toBe(unreachable);
    expect(card.getByRole('button', { name: 'Pause' })).toBeTruthy();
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
    fill(form, i18n.t('desk:mandates.fields.lastLook'), '250');
    fireEvent.click(within(form).getByRole('button', { name: 'Review and activate' }));
    const review = within(await screen.findByRole('dialog'));
    expect(review.getByText(i18n.t('desk:mandate.minSpread')).nextSibling?.textContent).toBe('-$2.50/MT');
    expect(review.getByText(i18n.t('desk:mandate.lastLook')).nextSibling?.textContent).toBe('250 MT');
    expect(review.queryByText(i18n.t('desk:mandate.maxSpread'))).toBeNull();
    fireEvent.click(review.getByRole('button', { name: 'Activate mandate' }));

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

    const message = await within(form).findByRole('alert');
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
    const { api, mandates, webauthn } = fakeApi([mandate({ updated_at: revision })]);
    render(<MandatesPanel api={api} capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(mandates.setStatus).toHaveBeenCalledWith('mandate-1', { status: 'paused' }));
    expect(webauthn.stepUpStart).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(mandates.setStatus).toHaveBeenLastCalledWith('mandate-1', {
      status: 'active', expected_updated_at: revision,
      webauthn_assertion: signed,
    }));
    expect(webauthn.stepUpStart).toHaveBeenCalledWith('activate_mandate', `resume-mandate:mandate-1:${revision}`);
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
  const mandateDraftError = (...args: Parameters<typeof mandateDraftProblem>) => mandateDraftProblem(...args)?.key ?? null;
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
    ['500', '1', null], ['500000.00', '100', null], ['499.99', '25', 'target'],
    ['500000.01', '25', 'target'], ['500.000', '25', 'target'], ['0500', '25', 'target'],
    ['500', '0', 'participation'], ['500', '101', 'participation'], ['500', '1.5', 'participation'],
    ['500', '01', 'participation'],
  ])('checks target %s and share %s', (target, participation, issue) => {
    const terms = draft({ pacing: 'even', target: target!, participation: participation! });
    expect(mandateDraftError(terms, 'buyer_mandate', now)).toBe(issue ? `mandates.errors.${issue}` : null);
    expect(mandateDraftError(terms, 'supplier_quote_rule', now)).toBe('mandates.errors.pacing');
  });

  it.each([
    [{}, null],
    [{ label: ' ' }, 'mandates.errors.label'],
    [{ label: '🚢'.repeat(120) }, null],
    [{ label: '🚢'.repeat(121) }, 'mandates.errors.label'],
    [{ product: 'BIO_LNG' }, 'mandates.errors.unsupportedProduct'],
    [{ product: 'UCOME_B100' }, 'mandates.errors.unsupportedProduct'],
    [{ product: 'B100' }, null],
    [{ maxOrder: '0.009999999999999999' }, 'mandates.errors.maxOrder'],
    [{ maxPrice: '0.009999999999999999' }, 'mandates.errors.maxPrice'],
    [{ maxOrder: '0.0100', maxDaily: '0.010', maxPrice: '0.010', spread: '-0.001', lastLook: '0.001' }, null],
    [{ label: 'Top\u0000up' }, 'mandates.errors.label'],
    [{ maxOrder: '100001' }, 'mandates.errors.maxOrder'],
    [{ maxOrder: '100000.000000000001', maxDaily: '200000' }, 'mandates.errors.maxOrder'],
    [{ maxOrder: '100000', maxDaily: '200000' }, null],
    [{ maxDaily: '500000.000000000001' }, 'mandates.errors.maxDaily'],
    [{ maxOrder: '1000.000000000000001', maxDaily: '1000' }, 'mandates.errors.orderAboveDaily'],
    [{ maxOrder: '1000.000', maxDaily: '1000' }, null],
    [{ maxPrice: '100000.000000000001' }, 'mandates.errors.maxPrice'],
    [{ maxDaily: '0' }, 'mandates.errors.maxDaily'],
    [{ maxPrice: '' }, 'mandates.errors.maxPrice'],
    [{ spread: '-100000.000000000001' }, 'mandates.errors.spread'],
    [{ spread: '-100000' }, null],
    [{ spread: '1.5%', lastLook: '200' }, 'mandates.errors.spread'],
    [{ lastLook: '0' }, 'mandates.errors.lastLook'],
    [{ lastLook: '100000.00000000001' }, 'mandates.errors.lastLook'],
    [{ lastLook: '100000' }, null],
    [{ expiresOn: '2026-12-03' }, 'mandates.errors.expiry'],
    [{ expiresOn: '2026-12-04' }, null],
    [{ expiresOn: '2027-02-29' }, 'mandates.errors.expiry'],
    [{ expiresOn: '2027-13-01' }, 'mandates.errors.expiry'],
  ] as Array<[Partial<MandateDraft>, string | null]>)('checks a buyer draft %#', (overrides, expected) => {
    expect(mandateDraftError(draft(overrides), 'buyer_mandate', now)).toBe(expected);
  });

  it.each([
    ['2026-12-04T23:58:58Z', '2026-12-04', null],
    ['2026-12-04T23:58:59Z', '2026-12-04', 'mandates.errors.expiry'],
    ['2026-12-04T23:59:59Z', '2027-12-05', null],
    ['2026-12-04T23:59:58Z', '2027-12-05', 'mandates.errors.expiry'],
  ] as const)('checks the UTC expiry at %s for the end of %s', (instant, expiresOn, expected) => {
    expect(mandateDraftError(draft({ expiresOn }), 'buyer_mandate', new Date(instant))).toBe(expected);
  });

  it.each(['-', ''])('checks exact supplier spread bounds with sign "%s"', (sign) => {
    const check = (spread: string) => mandateDraftError(draft({ spread: sign + spread }), 'supplier_quote_rule', now);
    expect(check('100000.00')).toBeNull();
    expect(check('100000.000000000001')).toBe('mandates.errors.spread');
  });

  it('needs a spread for a supplier quote rule but no price', () => {
    expect(mandateDraftError(draft({ maxPrice: '' }), 'supplier_quote_rule', now)).toBe('mandates.errors.spread');
    expect(mandateDraftError(draft({ maxPrice: '', spread: '1.5' }), 'supplier_quote_rule', now)).toBeNull();
  });
});
