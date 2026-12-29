import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import type { DeskArtifact, DeskProposal, LadderConfirmResult, TradeDigestArtifact } from '../../../api/deskTypes';
import { createDeskApi, DeskApiError } from '../../../api/deskApi';
import { PasskeyError } from '../../../api/webauthn';
import { formatDateTime } from '../../../format';
import { ConfirmNotSentError, createExecutionActions, DeskActionsProvider, type DeskActions } from '../../DeskActionsContext';
import { PriceQuestionContext } from '../../DeskPriceCheck';
import { ArtifactRenderer } from '../ArtifactRenderer';
import { applyFeedMessage } from '../../../hooks/useDeskFeedStream';
import { createDeskLiveStore, deskLiveStore } from '../../../liveUpdates';
import {
  clarification,
  compliantCost,
  deskActions,
  ladderProposal,
  offerTable,
  orderProposal,
  proposalRow,
  spreadSnapshot,
} from '../../../__tests__/fixtures';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => deskLiveStore.clear());

function renderArtifact(artifact: DeskArtifact, actions: DeskActions = deskActions()) {
  render(
    <DeskActionsProvider value={actions}>
      <ArtifactRenderer artifact={artifact} />
    </DeskActionsProvider>,
  );
  return actions;
}

function storedLadder(statuses: DeskProposal['status'][] = [], card = ladderProposal()): DeskProposal[] {
  return card.rows.map((row, i) => ({
    ...proposalRow(row.proposal_id),
    kind: 'order_ladder',
    ladder_group_id: card.ladder_group_id,
    ladder_row_index: i,
    market_product: card.market_product,
    delivery_point: card.delivery_point,
    side: card.side,
    compliance_profile_label: card.compliance_profile_label,
    availability_window: row.availability_window,
    quantity_mt: row.quantity_mt,
    limit_price_usd: row.limit_price_usd,
    total_value_usd: row.value_usd,
    status: statuses[i] ?? 'pending',
    order_id: statuses[i] === 'confirmed' ? `order-${i + 1}` : null,
  }));
}

function partialConfirmation(): LadderConfirmResult {
  const artifact = ladderProposal();
  artifact.artifact_id = 'fresh-snapshot';
  const error = 'Price outside the market band';
  artifact.rows[0] = { ...artifact.rows[0], status: 'confirmed', order_id: 'order-1' };
  artifact.rows[1].error_message = error;
  artifact.rows[2] = { ...artifact.rows[2], status: 'confirmed', order_id: 'order-3' };
  return {
    ladder_group_id: artifact.ladder_group_id,
    confirmed_count: 2,
    failed_count: 1,
    rows: [
      { proposal_id: 'ladder-row-1', status: 'confirmed', order_id: 'order-1' },
      { proposal_id: 'ladder-row-2', status: 'failed', order_id: null, error_code: 'ORDER_UNAVAILABLE', error_message: error },
      { proposal_id: 'ladder-row-3', status: 'confirmed', order_id: 'order-3' },
    ],
    artifact,
  };
}

describe('paused Desk', () => {
  it.each([
    ['Review and confirm', 'Place live order', orderProposal()],
    ['Review 3 orders', 'Place 3 live orders', ladderProposal()],
  ] as const)('blocks %s even when the review was opened before the pause', (review, place, artifact) => {
    const actions = deskActions();
    const card = (paused: boolean) => (
      <DeskActionsProvider value={{ ...actions, paused }}>
        <ArtifactRenderer artifact={artifact} />
      </DeskActionsProvider>
    );
    const { rerender } = render(card(false));
    fireEvent.click(screen.getByRole('button', { name: review }));

    rerender(card(true));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Singapore')).toBeTruthy();
    expect(dialog.getByRole('alert').textContent).toBe(i18n.t('desk:errors.paused'));
    const confirm = dialog.getByRole('button', { name: place });
    expect(confirm).toHaveProperty('disabled', true);
    fireEvent.click(confirm);
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: review })).toHaveProperty('disabled', true);

    rerender(card(false));
    expect(screen.getByRole('button', { name: review })).toHaveProperty('disabled', false);
    expect(actions.confirmProposal).not.toHaveBeenCalled();
    expect(actions.confirmLadder).not.toHaveBeenCalled();
  });

  it('blocks a clarification reply without marking any option as answered', () => {
    const actions = renderArtifact(clarification(), deskActions({ paused: true }));
    for (const option of within(screen.getByRole('group')).getAllByRole('button')) {
      expect(option).toHaveProperty('disabled', true);
      fireEvent.click(option);
      expect(option.getAttribute('aria-pressed')).toBe('false');
    }
    expect(actions.sendText).not.toHaveBeenCalled();
  });

  it('refreshes uncertain ladder rows without enabling new placements', async () => {
    const ladder = ladderProposal();
    const actions = deskActions({ paused: true, refreshLadder: vi.fn(async () => storedLadder()) });
    actions.ladderStatus.beginConfirm(ladder.ladder_group_id, ladder.rows)
      ?.finish({ rows: ladder.rows, statusUnknown: true });
    renderArtifact(ladder, actions);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Refresh status' })).toBeNull());
    expect(actions.refreshLadder).toHaveBeenCalledWith(ladder.ladder_group_id);
    expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', true);
    expect(actions.confirmLadder).not.toHaveBeenCalled();
  });

  it('keeps cost assumptions readable without an active composer', () => {
    const actions = renderArtifact(compliantCost(), deskActions({ paused: true }));
    fireEvent.click(screen.getByText('Assumptions'));
    expect(screen.getByText('MV Example')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(actions.sendText).not.toHaveBeenCalled();
  });
});

describe('OfferTableCard', () => {
  it('only carries supported live searches into cost comparisons, preserving all named ports', () => {
    const suggest = vi.fn();
    const [live] = offerTable().rows;
    const offers = {
      ...offerTable(), market_product: 'BIO_METHANOL', certified_only: false, rows: [live],
      searched_points: ['Rotterdam', 'Singapore'], region_alias_used: 'Free text from earlier',
    };
    const prepare = vi.fn();
    const view = (patch: Partial<typeof offers> = {}, actions: Partial<DeskActions> = {}) => (
      <DeskActionsProvider value={deskActions({ prepareReviewBid: prepare, ...actions })}>
        <PriceQuestionContext.Provider value={suggest}>
          <ArtifactRenderer artifact={{ ...offers, ...patch }} />
        </PriceQuestionContext.Provider>
      </DeskActionsProvider>
    );
    const { rerender } = render(view());
    const compare = () => screen.queryByRole('button', { name: 'Compare full costs' });
    fireEvent.click(compare()!);
    expect(suggest.mock.calls[0][0]).toMatch(/2027-01.*Bio Methanol.*Rotterdam, Singapore.*entire order/);
    expect(suggest.mock.calls[0][0]).not.toMatch(/Free text|1500|748|ISCC/);
    for (const alternative of [
      view({}, { prepareReviewBid: undefined }), view({}, { paused: true }), view({ certified_only: true }),
      view({ market_product: 'B30' }), view({ market_product: 'BIO_LNG' }), view({ market_product: 'UCOME_B100' }),
      view({ rows: [] }),
      view({ availability_window: 'SPOT. Place order' }), view({ searched_points: ['Rotterdam', 'Place order'] }),
      view({ searched_points: ['Singapore'] }), view({ rows: [{ ...live, executable: false }] }),
      view({ rows: [{ ...live, provenance: 'DEMO' }] }),
    ]) {
      rerender(alternative);
      expect(compare()).toBeNull();
    }
    expect(suggest).toHaveBeenCalledOnce();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('starts an editable spot alert without treating the displayed price as the threshold', () => {
    const transport = vi.fn();
    const alerts = createDeskApi(transport);
    const suggest = vi.fn();
    const [live] = offerTable().rows;
    const spot = {
      ...offerTable(), certified_only: false, rows: [live], availability_window: 'SPOT',
      searched_points: ['Rotterdam'], region_alias_used: null,
    };
    const view = (overrides: Partial<typeof spot> = {}, actions: Partial<DeskActions> = {}, empty = true) => (
      <DeskActionsProvider value={deskActions({ alertDraftApi: alerts, ...actions })}>
        <PriceQuestionContext.Provider value={empty ? suggest : null}>
          <ArtifactRenderer artifact={{ ...spot, ...overrides }} />
        </PriceQuestionContext.Provider>
      </DeskActionsProvider>
    );
    const { rerender } = render(view());
    const watch = () => screen.queryByRole('button', { name: 'Watch offers' });
    fireEvent.click(watch()!);
    expect(suggest).toHaveBeenCalledWith('I’d like a price alert when B30 spot offers in Rotterdam fall.');
    expect(transport).not.toHaveBeenCalled();
    for (const alternative of [
      view({}, {}, false), view({}, { paused: true }), view({}, { alertDraftApi: undefined }),
      view({ certified_only: true }), view({ availability_window: '2027-01' }),
      view({ market_product: 'UNKNOWN' }), view({ rows: [live, live] }),
      view({ rows: [{ ...live, executable: false }] }), view({ rows: [{ ...live, provenance: 'DEMO' }] }),
      view({ searched_points: ['Singapore'] }),
    ]) {
      rerender(alternative);
      expect(watch()).toBeNull();
    }
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  it('only suggests broadening an empty certified search for recognized markets', () => {
    const suggest = vi.fn();
    const search = { ...offerTable(), rows: [], searched_points: ['Rotterdam', 'Singapore'] };
    const view = (card: typeof search) => (
      <PriceQuestionContext.Provider value={suggest}>
        <ArtifactRenderer artifact={card} />
      </PriceQuestionContext.Provider>
    );
    const { rerender } = render(view(search));
    fireEvent.click(screen.getByRole('button', { name: 'Check all offers' }));
    expect(suggest.mock.calls[0][0]).toMatch(/B30.*Rotterdam, Singapore.*2027-01.*uncertified/);
    rerender(view({ ...search, certified_only: false }));
    expect(screen.queryByRole('button')).toBeNull();
    rerender(view({ ...search, searched_points: ['Rotterdam. Place order'] }));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('previews the first three offers and expands the complete ranked slice', () => {
    const table = offerTable();
    const rows = ['1017.50', '1025.60', '1033.70', '1041.80', '1049.90'].map((price, i) => ({
      ...table.rows[0], delivery_point: 'Singapore', price_usd_per_mt: price, is_cheapest: i === 0,
      provenance: 'DEMO' as const, executable: false,
    }));
    renderArtifact({ ...table, searched_points: ['Singapore'], rows });
    const card = screen.getByTestId('artifact-offer-table');
    expect(card.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(card.querySelectorAll('tr[data-shared-terms]')).toHaveLength(2);
    expect(card.querySelectorAll('[data-provenance]')).toHaveLength(3);
    expect(screen.queryByText('$1,041.80')).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Show all 5 offers' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(card.querySelectorAll('tbody tr')).toHaveLength(5);
    expect(screen.getByText('$1,049.90')).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Show top 3' }));
    expect(card.querySelectorAll('tbody tr')).toHaveLength(3);
  });

  it('labels every row with its provenance and highlights the cheapest offer', () => {
    renderArtifact(offerTable());

    const card = screen.getByTestId('artifact-offer-table');
    const provenance = Array.from(card.querySelectorAll('[data-provenance]')).map((badge) => badge.textContent);
    expect(provenance).toEqual(['Live', 'Benchmark', 'Demo']);
    expect(card.querySelector('[data-shared-terms]')).toBeNull();
    expect(card.querySelector('[aria-expanded]')).toBeNull();

    const cheapest = card.querySelector('tr[data-cheapest="true"]') as HTMLElement;
    expect(within(cheapest).getByText('Rotterdam')).toBeTruthy();
    expect(within(cheapest).getByText('Cheapest')).toBeTruthy();
    expect(card.querySelectorAll('tr[data-cheapest="true"]')).toHaveLength(1);
  });

  it('shows the exact decimal strings, grouped but not rounded', () => {
    renderArtifact(offerTable());

    expect(screen.getByText('$748.00')).toBeTruthy();
    expect(screen.getByText('12,000.5')).toBeTruthy();
    expect(screen.getByText('Certified only')).toBeTruthy();
    expect(screen.getByText(/Rotterdam, Antwerp, Amsterdam \(ARA\)/)).toBeTruthy();
  });
});

describe('OrderProposalCard', () => {
  it.each([
    ['en', 'BID', 'Draft bid', 'Awaiting review', 'Buy order'],
    ['en', 'ASK', 'Draft offer', 'Awaiting review', 'Sell order'],
    ['zh', 'BID', '买单草稿', '待核对', '买入订单'],
    ['zh', 'ASK', '卖单草稿', '待核对', '卖出订单'],
  ] as const)('identifies a %s %s draft once and keeps the order direction in review', async (lang, side, title, status, order) => {
    await loadNamespace('desk', lang);
    await i18n.changeLanguage(lang);
    try {
      const actions = renderArtifact(orderProposal({ side }));
      const draft = within(screen.getByTestId('artifact-order-proposal'));
      expect(draft.getByRole('heading', { name: title })).toBeTruthy();
      const badge = draft.getByRole('group', { name: `${title} ${status}` });
      expect(within(badge).getByText(status).getAttribute('data-status')).toBe('pending');
      expect(draft.queryByText(side)).toBeNull();
      fireEvent.click(draft.getByRole('button', { name: i18n.t('desk:actions.reviewAndConfirm') }));
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByText(side)).toBeTruthy();
      expect(dialog.getByText(order)).toBeTruthy();
      expect(actions.confirmProposal).not.toHaveBeenCalled();
    } finally {
      await act(async () => { await i18n.changeLanguage('en'); });
    }
  });

  it('does not present an in-flight or uncertain placement as a fresh draft even when review is available again', () => {
    const card = orderProposal({ side: 'ASK' });
    const release = deskLiveStore.beginOrderAction([card.proposal_id], 'confirm')!;
    renderArtifact(card);
    expect(screen.getByText(i18n.t('desk:actions.placing'))).toBeTruthy();
    expect(screen.queryByText('Awaiting review')).toBeNull();
    act(() => {
      deskLiveStore.setUnresolvedOrder(card.proposal_id, {
        status: 'pending', checking: false, action: 'confirm',
        proposal: { ...proposalRow(card.proposal_id), side: card.side, total_value_usd: card.total_value_usd },
      });
      release();
    });
    expect(screen.getByText(i18n.t('desk:proposal.placementPending'))).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review and confirm' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('heading', { name: 'Sell order' })).toBeTruthy();
    expect(screen.queryByText('Awaiting review')).toBeNull();
    act(() => deskLiveStore.setUnresolvedOrder(card.proposal_id));
  });

  it('distinguishes an unanswered status check from a pending or unreviewed bid', () => {
    const card = orderProposal();
    deskLiveStore.setUnresolvedOrder(card.proposal_id, {
      action: 'confirm', status: 'unavailable', checking: false, reviewed: card,
    });
    renderArtifact(card);
    expect(screen.getByRole('group', { name: 'Buy order Status unavailable' })).toBeTruthy();
    expect(screen.queryByText('Pending')).toBeNull();
    expect(screen.queryByText('Awaiting review')).toBeNull();
    expect(screen.getByRole('button', { name: 'Review and confirm' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Discard' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Refresh status' })).toHaveProperty('disabled', false);
  });

  it('places the order only after the live-order dialog is confirmed', async () => {
    const actions = renderArtifact(orderProposal({ compliance_profile_label: 'ISCC Malaysia' }));

    expect(screen.getByText('Compliance profile: ISCC Malaysia')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review and confirm' }));
    const dialog = screen.getByRole('dialog', { name: i18n.t('desk:proposal.confirmTitle') });
    expect(actions.confirmProposal).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Place live order' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(actions.confirmProposal).toHaveBeenCalledWith('proposal-1',
      expect.objectContaining({ terms: expect.objectContaining({ quantity_mt: '2500', limit_price_usd: '748.00' }) }));
    expect(screen.getByText('Confirmed')).toBeTruthy();
    expect(screen.getByText('BID')).toBeTruthy();
    expect(screen.queryByText('Awaiting review')).toBeNull();
    expect(screen.getByText('Order ID: order-9')).toBeTruthy();
  });

  it('cancels the dialog without placing anything', () => {
    const actions = renderArtifact(orderProposal());

    fireEvent.click(screen.getByRole('button', { name: 'Review and confirm' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(actions.confirmProposal).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the reason when the server refuses', async () => {
    const actions = deskActions({
      confirmProposal: vi.fn(async () => {
        throw new DeskApiError('Desk paused', 423, 'DESK_PAUSED');
      }),
    });
    renderArtifact(orderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Review and confirm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place live order' }));

    expect(await screen.findByText('Vela is paused. Try again later.')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Pending')).toBeTruthy();
  });

  it('discards a proposal', async () => {
    const actions = renderArtifact(orderProposal());

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    const dialog = screen.getByRole('dialog', { name: 'Discard this order proposal?' });
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(actions.discardProposal).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard' }));

    expect(await screen.findByText('Discarded')).toBeTruthy();
    expect(actions.discardProposal).toHaveBeenCalledWith('proposal-1',
      expect.objectContaining({ proposal_id: 'proposal-1' }));
    expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
  });

  it.each([
    ['the order command refuses', new DeskApiError('The order was refused.', 422, 'ORDER_REFUSED'),
      'The order was refused and nothing was placed. Check its terms, or ask Vela for a new proposal.'],
    ['the order service does not answer', new DeskApiError('Unavailable', 503, 'ORDER_UNAVAILABLE'),
      'We could not tell if this order was placed. Check its status in Orders & Mandates before you try again.'],
    ['the connection drops', new TypeError('Failed to fetch'),
      'We could not tell if this order was placed. Check its status in Orders & Mandates before you try again.'],
  ])('says only what is known when %s', async (_name, error, text) => {
    renderArtifact(orderProposal(), deskActions({ confirmProposal: vi.fn(async () => { throw error; }) }));

    fireEvent.click(screen.getByRole('button', { name: 'Review and confirm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place live order' }));

    expect(await within(screen.getByRole('dialog')).findByText(text)).toBeTruthy();
    expect(screen.getByText('Pending')).toBeTruthy();
    expect(screen.queryByText('Awaiting review')).toBeNull();
    expect(screen.queryByText('Draft bid')).toBeNull();
  });

  it('does not offer confirmation when the market cannot take orders', () => {
    renderArtifact(orderProposal({ executable_market: false }));

    expect(screen.queryByText('Awaiting review')).toBeNull();
    const confirm = screen.getByRole('button', { name: 'Review and confirm' });
    expect(confirm).toHaveProperty('disabled', true);
    const reason = document.getElementById(confirm.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toBe(i18n.t('desk:proposal.notExecutable'));
  });
});

describe('LadderProposalCard', () => {
  it.each([
    ['en', 'BID', 'Buy ladder'],
    ['en', 'ASK', 'Sell ladder'],
    ['zh', 'BID', '买入阶梯'],
    ['zh', 'ASK', '卖出阶梯'],
  ] as const)('shows one %s side label for %s and keeps the market terms in review', async (lang, side, title) => {
    await i18n.changeLanguage(lang);
    try {
      const actions = renderArtifact({ ...ladderProposal(), side });
      const card = screen.getByTestId('artifact-ladder-proposal');
      expect(within(card).getByRole('heading', { name: title })).toBeTruthy();
      const review = lang === 'zh' ? '核对 3 笔订单' : 'Review 3 orders';
      fireEvent.click(within(card).getByRole('button', { name: review }));
      for (const panel of [card, screen.getByRole('dialog')]) {
        expect(within(panel).getByText(side)).toBeTruthy();
        expect(within(panel).getByText(/UCOME B100/).textContent).toBe('UCOME B100');
        expect(within(panel).getByText(/Singapore/).textContent).toBe('Singapore');
      }
      expect(actions.confirmLadder).not.toHaveBeenCalled();
    } finally {
      await act(async () => { await i18n.changeLanguage('en'); });
    }
  });

  it.each(['en', 'zh'])('shows separate review and placement actions for the last order in %s', async lang => {
    await i18n.changeLanguage(lang);
    try {
      const actions = deskActions();
      const store = actions.ladderStatus;
      store.applyProposals(storedLadder(['confirmed', 'pending', 'confirmed']), store.beginRead());
      renderArtifact(partialConfirmation().artifact, actions);
      const review = lang === 'zh' ? '核对 1 笔订单' : 'Review 1 order';
      fireEvent.click(screen.getByRole('button', { name: review }));
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByTestId('ladder-pending-row').firstChild?.textContent).toBe('2027-02');
      const place = lang === 'zh' ? '提交 1 笔实盘订单' : 'Place 1 live order';
      expect(dialog.getByRole('button', { name: place })).toHaveProperty('disabled', false);
      expect(actions.confirmLadder).not.toHaveBeenCalled();
    } finally {
      await act(async () => { await i18n.changeLanguage('en'); });
    }
  });

  it('rounds the exact ladder value once for both the whole ladder and its remaining rows', async () => {
    const ladder = ladderProposal();
    ladder.total_quantity_mt = '301.5';
    ladder.price_step_usd = '0.02';
    ladder.total_value_usd = '30153.02';
    ladder.rows = ladder.rows.map((row, index) => ({
      ...row,
      quantity_mt: '100.5',
      limit_price_usd: ['99.99', '100.01', '100.03'][index],
      value_usd: ['10049.00', '10051.01', '10053.02'][index],
    }));
    const stored = storedLadder(['confirmed'], ladder);
    const actions = renderArtifact(ladder, deskActions({ refreshLadder: vi.fn(async () => stored) }));
    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    const value = () => within(screen.getByRole('dialog')).getByText('Value to place').nextSibling?.textContent;
    expect(value()).toBe('$30,153.02');

    act(() => actions.ladderStatus.applyProposals([
      storedLadder(['confirmed'], ladder)[0],
    ], actions.ladderStatus.beginRead()));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Review 2 orders' })); });
    // 10,051.005 + 10,053.015. The two displayed row values add to a cent more.
    expect(value()).toBe('$20,104.02');
  });

  it('confirms all rows and shows each row\'s partial success or failure', async () => {
    const actions = deskActions({ confirmLadder: vi.fn(async () => partialConfirmation()) });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    const dialog = screen.getByRole('dialog', { name: i18n.t('desk:ladder.confirmTitle', { count: 3 }) });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Place 3 live orders' }));

    expect(await screen.findByText('2 confirmed, 1 not confirmed.')).toBeTruthy();
    expect(actions.confirmLadder).toHaveBeenCalledWith('ladder-1', expect.any(Function));
    const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
    expect(statuses).toEqual(['confirmed', 'pending', 'confirmed']);
    // The order service did not answer, so the order can exist. The raw server text stays hidden.
    expect(screen.getByText('We could not tell if this order was placed. Check its status in Orders & Mandates before you confirm again.')).toBeTruthy();
    expect(screen.queryByText('Price outside the market band')).toBeNull();
    // The failed row can be retried.
    expect(screen.getByRole('button', { name: 'Review 1 order' })).toBeTruthy();
  });

  it('asks to confirm only the pending rows when it retries after a partial success', async () => {
    const ladder = ladderProposal();
    ladder.rows[1] = { ...ladder.rows[1], quantity_mt: '0.1', value_usd: '110.25' };
    ladder.rows[2] = { ...ladder.rows[2], quantity_mt: '0.2', value_usd: '221.00' };
    ladder.total_quantity_mt = '1000.3';
    ladder.total_value_usd = '1100331.25';
    const afterConfirm = { ...ladder };
    afterConfirm.rows = ladder.rows.map((row, index) => (
      index === 0 ? { ...row, status: 'confirmed' as const, order_id: 'order-1' } : row
    ));
    const actions = deskActions({
      confirmLadder: vi.fn(async () => ({
        ladder_group_id: 'ladder-1',
        confirmed_count: 1,
        failed_count: 2,
        rows: [
          { proposal_id: 'ladder-row-1', status: 'confirmed' as const, order_id: 'order-1' },
          { proposal_id: 'ladder-row-2', status: 'failed' as const, error_message: 'Price outside the market band' },
          { proposal_id: 'ladder-row-3', status: 'failed' as const, error_message: 'Price outside the market band' },
        ],
        artifact: afterConfirm,
      })),
    });
    renderArtifact(ladder, actions);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    await screen.findByText('1 confirmed, 2 not confirmed.');
    fireEvent.click(screen.getByRole('button', { name: 'Review 2 orders' }));

    const dialog = screen.getByRole('dialog', { name: i18n.t('desk:ladder.confirmTitle', { count: 2 }) });
    const terms = within(dialog);
    expect(terms.getByText('Orders to place').nextSibling?.textContent).toBe('2');
    expect(terms.getByText('Quantity to place').nextSibling?.textContent).toBe('0.3 MT');
    expect(terms.getByText('Value to place').nextSibling?.textContent).toBe('$331.25');
    // The whole ladder's totals are not offered again.
    expect(terms.queryByText('1,000.3 MT')).toBeNull();
    expect(terms.queryByText('$1,100,331.25')).toBeNull();
    const windows = terms.getAllByTestId('ladder-pending-row').map((row) => row.firstChild?.textContent);
    expect(windows).toEqual(['2027-02', '2027-03']);
  });

  it('shows a row confirmed on another device on a ladder card that was never confirmed here', async () => {
    const actions = deskActions({ refreshLadder: vi.fn(async () => storedLadder(['confirmed'])) });
    renderArtifact(ladderProposal(), actions);
    expect(screen.getByRole('button', { name: 'Review 3 orders' })).toBeTruthy();

    // The live feed reports that another device confirmed the first row.
    act(() => applyFeedMessage(
      {
        type: 'proposal_updated',
        proposal: storedLadder(['confirmed'])[0],
      },
      createDeskLiveStore(),
      actions.ladderStatus,
    ));

    const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
    expect(statuses).toEqual(['confirmed', 'pending', 'pending']);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Review 2 orders' })); });
    expect(actions.refreshLadder).toHaveBeenCalledTimes(1);
    const dialog = within(screen.getByRole('dialog', { name: i18n.t('desk:ladder.confirmTitle', { count: 2 }) }));
    expect(dialog.getByText('Orders to place').nextSibling?.textContent).toBe('2');
    expect(dialog.getByText('Quantity to place').nextSibling?.textContent).toBe('2,000 MT');
    expect(dialog.getByText('Value to place').nextSibling?.textContent).toBe('$2,207,500.00');
    expect(dialog.getAllByTestId('ladder-pending-row').map((row) => row.firstChild?.textContent))
      .toEqual(['2027-02', '2027-03']);
  });

  it('applies the refreshed ladder, so a row confirmed elsewhere is not retried', async () => {
    const result = partialConfirmation();
    // Row 3 was confirmed by another session, so this confirm-all has no outcome for it.
    result.rows.pop();
    result.rows[1].error_code = 'ORDER_REFUSED';
    result.confirmed_count = 1;
    const actions = deskActions({ confirmLadder: vi.fn(async () => result) });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    await screen.findByText('1 confirmed, 1 not confirmed.');

    const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
    expect(statuses).toEqual(['confirmed', 'pending', 'confirmed']);
    expect(screen.getByText('Not placed. Check its terms, or ask Vela for a new proposal.')).toBeTruthy();
    expect(screen.queryByText('Price outside the market band')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review 1 order' }));
    const dialog = screen.getByRole('dialog', { name: i18n.t('desk:ladder.confirmTitle', { count: 1 }) });
    expect(within(dialog).getByRole('button', { name: /1 live order$/i })).toBeTruthy();
    const windows = within(dialog).getAllByTestId('ladder-pending-row').map((row) => row.firstChild?.textContent);
    expect(windows).toEqual(['2027-02']);
  });

  it.each<[string, (result: LadderConfirmResult) => void]>([
    ['wrong group', (r) => { r.ladder_group_id = 'other'; }],
    ['wrong artifact group', (r) => { r.artifact.ladder_group_id = 'other'; }],
    ['missing row', (r) => { r.artifact.rows.pop(); r.rows.pop(); r.confirmed_count--; }],
    ['duplicate proposal', (r) => { r.artifact.rows[1] = r.artifact.rows[0]; }],
    ['changed side', (r) => { r.artifact.side = 'BID'; }],
    ['changed price', (r) => { r.artifact.rows[1].limit_price_usd = '1102.50000000000001'; }],
    ['changed total', (r) => { r.artifact.total_value_usd = '1'; }],
    ['unknown outcome', (r) => { Object.assign(r.rows[1], { status: 'rejected' }); }],
    ['disagreeing order ID', (r) => { r.rows[0].order_id = 'different'; }],
    ['confirmed row still pending', (r) => { r.artifact.rows[0] = ladderProposal().rows[0]; }],
    ['duplicate outcome', (r) => { r.rows[2] = r.rows[0]; }],
    ['foreign outcome', (r) => { r.rows[2].proposal_id = 'other'; }],
    ['missing pending outcome', (r) => { r.rows.splice(1, 1); r.failed_count = 0; }],
    ['wrong success count', (r) => { r.confirmed_count = 3; }],
  ])('keeps the reviewed rows locked after a %s and an unavailable status read', async (_, change) => {
    const result = partialConfirmation();
    change(result);
    const actions = renderArtifact(ladderProposal(), deskActions({
      confirmLadder: vi.fn(async () => result),
      refreshLadder: vi.fn(async () => []),
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    await screen.findByText(i18n.t('desk:ladder.statusUnknown'));
    expect(actions.refreshLadder).toHaveBeenCalledExactlyOnceWith('ladder-1');
    expect(actions.confirmLadder).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId('ladder-row')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', true);
    expect(screen.queryByText(/confirmed, .* not confirmed/)).toBeNull();
  });

  it('keeps a changed pending row blocked on the first read, a manual refresh and a live list', async () => {
    // The PostgreSQL route test changes the middle row. The other two orders did go through.
    const result = partialConfirmation();
    const error = 'The proposal terms have changed.';
    Object.assign(result.rows[1], { error_code: 'PROPOSAL_CHANGED', error_message: error });
    result.artifact.rows[1].error_message = error;
    Object.assign(result.artifact.rows[1], { quantity_mt: '300', value_usd: '330750.00' });
    result.artifact.total_quantity_mt = '2300';
    result.artifact.total_value_usd = '2535750.00';
    const changed = storedLadder(['confirmed', 'pending', 'confirmed']);
    Object.assign(changed[1], { quantity_mt: '300', total_value_usd: '330750.00' });
    const actions = deskActions({
      confirmLadder: vi.fn(async () => result),
      refreshLadder: vi.fn(async () => changed),
    });
    render(
      <DeskActionsProvider value={actions}>
        <div role="log"><ArtifactRenderer artifact={ladderProposal()} /></div>
      </DeskActionsProvider>,
    );
    // The dialog normally restores focus to the log when its opener is
    // disabled. The buyer needs the warning and retry action in view.
    const reveal = vi.fn();
    screen.getByTestId('ladder-recovery').scrollIntoView = reveal;
    const review = screen.getByRole('button', { name: 'Review 3 orders' });
    review.focus();
    fireEvent.click(review);
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    const changedMessage = '2 of 3 orders confirmed. 2027-02 quantity changed. Original terms shown.';
    await screen.findByText(changedMessage);
    const retry = screen.getByRole('button', { name: 'Review 1 order' });
    expect(retry).toHaveProperty('disabled', true);
    expect(screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status')))
      .toEqual(['confirmed', 'pending', 'confirmed']);
    expect(screen.getAllByTestId('ladder-row')[1].textContent).toContain('1,000');
    const refresh = screen.getByRole('button', { name: 'Refresh status' });
    expect(document.activeElement).toBe(refresh);
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest' });
    reveal.mockClear();
    fireEvent.click(refresh);
    // Chromium blurs a focused control as soon as it becomes disabled.
    refresh.blur();
    await waitFor(() => expect(refresh).toHaveProperty('disabled', false));
    expect(document.activeElement).toBe(refresh);
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest' });
    act(() => actions.ladderStatus.applyProposals(changed, actions.ladderStatus.beginRead()));
    expect(retry).toHaveProperty('disabled', true);
    expect(screen.getByText(changedMessage)).toBeTruthy();
    expect(actions.refreshLadder).toHaveBeenCalledTimes(2);
    expect(actions.confirmLadder).toHaveBeenCalledTimes(1);
    const restored = storedLadder(['confirmed', 'pending', 'confirmed']);
    restored[1].quantity_mt = '1000.00';
    act(() => actions.ladderStatus.applyProposals(restored, actions.ladderStatus.beginRead()));
    expect(retry).toHaveProperty('disabled', false);
    expect(screen.queryByText(changedMessage)).toBeNull();
  });

  it('explains a verified price change without replacing the reviewed price or trusting an older read', () => {
    const actions = renderArtifact(ladderProposal());
    const { beginRead, applyProposals } = actions.ladderStatus;
    const old = beginRead();
    const stored = storedLadder(['confirmed', 'pending', 'confirmed']);
    Object.assign(stored[1], { limit_price_usd: '1102.51', total_value_usd: '1102510.00' });
    act(() => applyProposals(stored, beginRead()));
    act(() => applyProposals(storedLadder(), old));
    expect(screen.getByRole('alert').textContent).toBe('2 of 3 orders confirmed. 2027-02 limit price changed. Original terms shown.');
    expect(screen.getAllByTestId('ladder-row')[1].textContent).toContain('$1,102.50');
    expect(screen.getByRole('button', { name: 'Review 1 order' })).toHaveProperty('disabled', true);
    expect(actions.confirmLadder).not.toHaveBeenCalled();
    Object.assign(stored[1], { quantity_mt: '300', total_value_usd: '330753.00' });
    act(() => applyProposals(stored, beginRead()));
    expect(screen.getByRole('alert').textContent).toBe('2 of 3 orders confirmed. 2027-02 quantity and limit price changed. Original terms shown.');
    act(() => applyProposals([stored[0], stored[1]], beginRead()));
    expect(screen.getByRole('alert').textContent).toBe(i18n.t('desk:ladder.partialUnknown', { confirmed: 2, total: 3 }));
  });

  it('keeps the warning generic when the changed row is ambiguous or invalid', () => {
    const actions = renderArtifact(ladderProposal());
    const { beginRead, applyProposals } = actions.ladderStatus;
    const [first, row, last] = storedLadder(['confirmed', 'pending', 'confirmed']);
    const change = { ...row, quantity_mt: '300', total_value_usd: '330750.00' };
    const ambiguous: DeskProposal[][] = [
      [change, change], [{ ...change, ladder_group_id: 'other' }], [{ ...change, ladder_row_index: 2 }],
      [{ ...change, id: 'other' }], [{ ...change, availability_window: '2027-03' }],
      [{ ...change, market_product: 'B30' }], [{ ...change, order_id: 'unexpected' }],
      [{ ...change, quantity_mt: '?' }], [{ ...change, total_value_usd: '0' }], [{ ...change, limit_price_usd: null }],
      [{ ...change, status: 'confirmed', order_id: 'placed' }], [{ ...change, kind: 'single_order' }],
      [{ ...row, quantity_mt: '1000.00', total_value_usd: '330750.00' }],
    ];
    for (const extra of ambiguous) {
      act(() => applyProposals([first, ...extra, last], beginRead()));
      expect(screen.getByRole('alert').textContent).toBe(i18n.t('desk:ladder.partialUnknown', { confirmed: 2, total: 3 }));
      expect(screen.getByRole('button', { name: 'Review 1 order' })).toHaveProperty('disabled', true);
    }
  });

  it.each(['before', 'open', 'remount'])('rechecks the remaining terms after another tab places two rows (%s)', async timing => {
    const initial = storedLadder();
    const stored = storedLadder(['confirmed', 'pending', 'confirmed']);
    const changed = stored.map(row => ({ ...row }));
    Object.assign(changed[1], { quantity_mt: '300', total_value_usd: '330750.00' });
    const actions = deskActions({ refreshLadder: vi.fn(async () => changed) });
    const store = actions.ladderStatus;
    const live = createDeskLiveStore();
    const renderCard = () => renderArtifact(ladderProposal(), actions);
    if (timing !== 'remount') renderCard();
    act(() => store.applyProposals(initial, store.beginRead()));
    if (timing === 'open') {
      fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
      expect(screen.getByRole('dialog')).toBeTruthy();
    }
    act(() => {
      for (const row of [stored[0], stored[2]]) applyFeedMessage({ type: 'proposal_updated', proposal: row }, live, store);
    });
    if (timing === 'remount') renderCard();
    expect(actions.refreshLadder).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    const review = screen.getByRole('button', { name: 'Review 1 order' });
    await act(async () => { fireEvent.click(review); });
    expect(actions.refreshLadder).toHaveBeenCalledExactlyOnceWith('ladder-1');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('quantity');
    expect(review).toHaveProperty('disabled', true);
    expect(actions.confirmLadder).not.toHaveBeenCalled();
  });

  it.each(['before', 'after'])('uses a complete list only if read after the last receipt (%s)', async when => {
    const placed = storedLadder(['confirmed']);
    const actions = renderArtifact(ladderProposal(), deskActions({ refreshLadder: vi.fn(async () => placed) }));
    const store = actions.ladderStatus;
    const previous = store.beginRead();
    act(() => {
      applyFeedMessage({ type: 'proposal_updated', proposal: placed[0] }, createDeskLiveStore(), store);
      store.applyProposals(when === 'before' ? storedLadder() : placed, when === 'before' ? previous : store.beginRead());
    });
    expect(actions.refreshLadder).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Review 2 orders' })); });
    expect(actions.refreshLadder).toHaveBeenCalledTimes(when === 'before' ? 1 : 0);
    expect(screen.getAllByTestId('ladder-pending-row')).toHaveLength(2);
    expect(actions.confirmLadder).not.toHaveBeenCalled();
  });

  it('checks a restored partial ladder once on review, before offering only the remaining rows', async () => {
    const restored = partialConfirmation().artifact;
    let resolve!: (rows: DeskProposal[]) => void;
    const actions = deskActions({ refreshLadder: vi.fn(() => new Promise<DeskProposal[]>((done) => { resolve = done; })) });
    const card = (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={restored} />
      </DeskActionsProvider>
    );
    const first = render(card);
    expect(actions.refreshLadder).not.toHaveBeenCalled();
    const review = screen.getByRole('button', { name: 'Review 1 order' });
    fireEvent.click(review);
    fireEvent.click(review);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(actions.refreshLadder).toHaveBeenCalledExactlyOnceWith('ladder-1');
    expect(actions.ladderStatus.beginConfirm('ladder-1', restored.rows)).toBeNull();
    const second = render(card);
    expect(second.container.querySelector('button')).toHaveProperty('disabled', true);
    await act(async () => resolve(storedLadder(['confirmed', 'pending', 'confirmed']).reverse()));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByTestId('ladder-pending-row').firstChild?.textContent).toBe('2027-02');
    first.unmount();
    fireEvent.click(screen.getByRole('button', { name: 'Review 1 order' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(actions.refreshLadder).toHaveBeenCalledTimes(1);
    expect(actions.confirmLadder).not.toHaveBeenCalled();
  });

  it.each(['before', 'after'])('reuses a matching feed read %s a restored partial ladder mounts', (when) => {
    const actions = deskActions();
    const store = actions.ladderStatus;
    const read = () => store.applyProposals(storedLadder(['confirmed', 'pending', 'confirmed']), store.beginRead());
    if (when === 'before') read();
    renderArtifact(partialConfirmation().artifact, actions);
    if (when === 'after') act(read);
    fireEvent.click(screen.getByRole('button', { name: 'Review 1 order' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(actions.refreshLadder).not.toHaveBeenCalled();
  });

  it.each(['changed', 'missing', 'stale', 'offline'])('blocks a restored retry when the first read is %s', async (problem) => {
    const proposals = storedLadder(['confirmed', 'pending', 'confirmed']);
    if (problem === 'changed') proposals[1].quantity_mt = '300';
    if (problem === 'stale') proposals[0] = storedLadder()[0];
    if (problem === 'missing') proposals.splice(1, 1);
    const refreshLadder = vi.fn(async () => {
      if (problem === 'offline') throw new TypeError('offline');
      return proposals;
    });
    const actions = renderArtifact(partialConfirmation().artifact, deskActions({ refreshLadder }));
    fireEvent.click(screen.getByRole('button', { name: 'Review 1 order' }));
    const refresh = await screen.findByRole('button', { name: 'Refresh status' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Review 1 order' })).toHaveProperty('disabled', true);
    expect(screen.getAllByTestId('ladder-row')[1].textContent).toContain('1,000');
    refreshLadder.mockResolvedValueOnce(storedLadder(['confirmed', 'pending', 'confirmed']));
    fireEvent.click(refresh);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Refresh status' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Review 1 order' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(actions.confirmLadder).not.toHaveBeenCalled();
    expect(refreshLadder).toHaveBeenCalledTimes(2);
  });

  it('does not open a stale review after a newer conflict settles first', async () => {
    const rows = storedLadder(['confirmed', 'pending', 'confirmed']);
    let resolve!: (rows: DeskProposal[]) => void;
    const actions = renderArtifact(partialConfirmation().artifact, deskActions({
      refreshLadder: vi.fn(() => new Promise<DeskProposal[]>((done) => { resolve = done; })),
    }));
    const message = render(<textarea aria-label="Message" />).getByRole('textbox');
    fireEvent.click(screen.getByRole('button', { name: 'Review 1 order' }));
    message.focus();
    const store = actions.ladderStatus;
    act(() => store.applyProposals([{ ...rows[1], quantity_mt: '300' }], store.beginRead()));
    await act(async () => resolve(rows));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(message);
    expect(screen.getByRole('button', { name: 'Review 1 order' })).toHaveProperty('disabled', true);
    expect(actions.confirmLadder).not.toHaveBeenCalled();
  });

  it('checks pending terms read while a partial response is on its way', async () => {
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        const changed = storedLadder(['confirmed', 'pending', 'confirmed']);
        changed[1].quantity_mt = '300';
        const store = actions.ladderStatus;
        store.applyProposals(changed, store.beginRead());
        return partialConfirmation();
      }),
    });
    renderArtifact(ladderProposal(), actions);
    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    await screen.findByText(i18n.t('desk:ladder.partialUnknown', { confirmed: 2, total: 3 }));
    expect(screen.getByRole('button', { name: 'Review 1 order' })).toHaveProperty('disabled', true);
    expect(actions.confirmLadder).toHaveBeenCalledTimes(1);
  });

  it('locks an open review on a changed proposal and ignores older lists arriving late', () => {
    const actions = renderArtifact(ladderProposal());
    const { beginRead, applyProposals } = actions.ladderStatus;
    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    const submit = screen.getByRole('button', { name: 'Place 3 live orders' });
    const conflict = storedLadder();
    conflict[1].side = 'BID';
    const old = beginRead();
    act(() => applyProposals([conflict[1]], beginRead()));
    act(() => applyProposals(storedLadder(), old));
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.click(submit);
    expect(actions.confirmLadder).not.toHaveBeenCalled();

    const late = beginRead();
    act(() => applyProposals(storedLadder(), beginRead()));
    act(() => applyProposals(conflict, late));
    expect(submit).toHaveProperty('disabled', false);
  });

  it.each(['partial', 'replay'])('keeps a streamed order ahead of projected expiry in a delayed %s result', async (kind) => {
    // Another tab admitted February before expiry. The group snapshot saw
    // the old pending row past expiry while its link transaction was open.
    const result = partialConfirmation();
    result.artifact.rows[1].status = 'expired';
    if (kind === 'replay') {
      result.confirmed_count = result.failed_count = 0;
      result.rows = [];
      result.artifact.rows[1].error_message = null;
    }
    const live = createDeskLiveStore();
    const placement = storedLadder(['confirmed', 'confirmed', 'confirmed'])[1];
    let respond!: (group: LadderConfirmResult) => void;
    const response = new Promise<LadderConfirmResult>(resolve => { respond = resolve; });
    const actions = renderArtifact(ladderProposal(), deskActions({ confirmLadder: vi.fn(() => response) }));
    const store = actions.ladderStatus;
    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    expect(store.get('ladder-1')?.inFlight).toBe(true);
    act(() => applyFeedMessage({ type: 'proposal_updated', proposal: placement }, live, store));
    expect(live.getSnapshot().proposals.get(placement.id)?.order_id).toBe('order-2');
    if (kind === 'replay') {
      // A remount from the same stale history snapshot can arrive too.
      act(() => store.track(result.ladder_group_id, result.artifact.rows, result.artifact));
    }
    await act(async () => respond(result));
    expect(store.get('ladder-1')?.rows[1]).toMatchObject({
      status: 'confirmed', order_id: 'order-2', error_message: null,
    });
    expect(screen.getAllByTestId('ladder-row')[1].getAttribute('data-status')).toBe('confirmed');
    expect(screen.queryByText(/0 confirmed, 0 not confirmed|2 confirmed, 1 not confirmed/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Review \d+ orders?$/ })).toBeNull();
    expect(actions.refreshLadder).not.toHaveBeenCalled();
    // A conflicting later list must not change the settled order reference.
    act(() => store.applyProposals([{ ...placement, order_id: 'other-order' }], store.beginRead()));
    expect(store.get('ladder-1')?.rows[1].order_id).toBe('order-2');
  });

  it.each(['before', 'after'])('accepts a matching placement %s loading an expired history card', (when) => {
    const artifact = partialConfirmation().artifact;
    artifact.rows[1] = { ...artifact.rows[1], status: 'expired', error_message: null };
    const placement = storedLadder(['confirmed', 'confirmed', 'confirmed'])[1];
    const actions = deskActions();
    const settle = () => applyFeedMessage({
      type: 'proposal_updated', proposal: { ...placement, quantity_mt: '1000.000' },
    }, createDeskLiveStore(), actions.ladderStatus);
    if (when === 'before') settle();
    renderArtifact(artifact, actions);
    if (when === 'after') act(settle);
    expect(actions.ladderStatus.get('ladder-1')?.rows[1]).toMatchObject({
      status: 'confirmed', order_id: 'order-2', quantity_mt: '1000',
    });
  });

  it('keeps rejection and the reviewed terms when correcting an expired history card', () => {
    const artifact = ladderProposal();
    artifact.rows[0].status = 'rejected';
    artifact.rows[1].status = artifact.rows[2].status = 'expired';
    const { ladderStatus: store } = renderArtifact(artifact);
    const [first, second, last] = storedLadder(['confirmed', 'confirmed', 'confirmed']);
    act(() => store.applyProposals([first, { ...second, limit_price_usd: '100' }, { ...last, order_id: '' }], store.beginRead()));
    expect(store.get('ladder-1')?.rows).toEqual(artifact.rows);
    const newer = partialConfirmation().artifact;
    newer.rows[1] = { ...newer.rows[1], status: 'expired', error_message: null };
    act(() => store.track('ladder-1', newer.rows, newer));
    expect(store.get('ladder-1')?.rows.map(row => row.status)).toEqual(['rejected', 'expired', 'confirmed']);
  });

  it('keeps a history placement received during confirmation over a delayed expiry', () => {
    const artifact = ladderProposal();
    const { ladderStatus: store } = renderArtifact(artifact);
    const history = partialConfirmation().artifact;
    history.rows[1] = { ...history.rows[1], status: 'confirmed', order_id: 'order-2', error_message: null };
    const stale = partialConfirmation().artifact;
    stale.rows[1] = { ...stale.rows[1], status: 'expired', error_message: null };
    act(() => {
      const claim = store.beginConfirm('ladder-1', artifact.rows);
      store.track('ladder-1', history.rows, history);
      claim!.finish({ rows: stale.rows, statusUnknown: false });
    });
    expect(store.get('ladder-1')?.rows[1]).toEqual(history.rows[1]);
  });

  it('retires the failure count when a stream event settles the previously failed row', async () => {
    const actions = renderArtifact(ladderProposal(), deskActions({ confirmLadder: vi.fn(async () => partialConfirmation()) }));
    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    await screen.findByText('2 confirmed, 1 not confirmed.');
    act(() => applyFeedMessage({
      type: 'proposal_updated', proposal: storedLadder(['confirmed', 'confirmed', 'confirmed'])[1],
    }, createDeskLiveStore(), actions.ladderStatus));
    expect(screen.queryByText('2 confirmed, 1 not confirmed.')).toBeNull();
    expect(screen.queryByText(i18n.t('desk:ladder.rowUnknown'))).toBeNull();
    expect(screen.queryByText('Price outside the market band')).toBeNull();
  });

  it('accepts a failed attempt that expired before the refreshed snapshot', async () => {
    const result = partialConfirmation();
    result.artifact.rows[1].status = 'expired';
    const actions = renderArtifact(ladderProposal(), deskActions({ confirmLadder: vi.fn(async () => result) }));
    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    await screen.findByText('2 confirmed, 1 not confirmed.');
    expect(screen.getAllByTestId('ladder-row')[1].getAttribute('data-status')).toBe('expired');
    expect(screen.queryByRole('button', { name: /^Review \d+ orders?$/ })).toBeNull();
    expect(actions.refreshLadder).not.toHaveBeenCalled();
  });

  it('accepts a zero step reconstructed from a single-row ladder and keeps the reviewed decimals', async () => {
    const card = ladderProposal();
    card.rows = card.rows.slice(1, 2);
    card.draft_count = 1;
    card.total_quantity_mt = card.rows[0].quantity_mt;
    card.total_value_usd = card.rows[0].value_usd;
    const result = partialConfirmation();
    result.confirmed_count = 0;
    result.rows = result.rows.slice(1, 2);
    result.artifact = { ...card, artifact_id: 'refreshed', price_step_usd: '0.00',
      rows: [{ ...result.artifact.rows[1], quantity_mt: '1000.00' }] };
    const actions = renderArtifact(card, deskActions({ confirmLadder: vi.fn(async () => result) }));
    fireEvent.click(screen.getByRole('button', { name: 'Review 1 order' }));
    fireEvent.click(screen.getByRole('button', { name: /1 live order$/i }));
    await screen.findByText('0 confirmed, 1 not confirmed.');
    expect(actions.refreshLadder).not.toHaveBeenCalled();
    expect(actions.ladderStatus.get('ladder-1')?.rows[0].quantity_mt).toBe('1000');
  });

  it('only displays receipts checked by the store holding this approval', () => {
    const [first, second] = storedLadder(['confirmed', 'confirmed']);
    const { ladderStatus } = deskActions();
    try {
      // A different Desk previously saw the same synthetic proposal IDs.
      act(() => deskLiveStore.applyProposals([first]));
      const draft = ladderProposal();
      renderArtifact(draft, deskActions({ ladderStatus }));
      let claim: ReturnType<typeof ladderStatus.beginConfirm>;
      act(() => { claim = ladderStatus.beginConfirm(draft.ladder_group_id, draft.rows); });
      const statuses = () => screen.getAllByTestId('ladder-row').map(row => row.getAttribute('data-status'));
      expect(statuses()).toEqual(['pending', 'pending', 'pending']);

      // A matching receipt from this claim counts without a global store update.
      act(() => ladderStatus.applyProposals([second], ladderStatus.beginRead()));
      expect(statuses()).toEqual(['pending', 'confirmed', 'pending']);
      act(() => claim?.finish({ rows: draft.rows, statusUnknown: true }));
      expect(statuses()).toEqual(['pending', 'confirmed', 'pending']);
      expect(ladderStatus.get(draft.ladder_group_id)?.progressRows).toBeUndefined();
    } finally {
      act(() => deskLiveStore.clear());
    }
  });

  it.each(['remount', 'timeout'])('shows streamed ladder progress without releasing the approval (%s)', async path => {
    vi.useFakeTimers();
    let finish!: (result: LadderConfirmResult) => void;
    const group = new Promise<LadderConfirmResult>(resolve => { finish = resolve; });
    const transport = vi.fn().mockReturnValue(group);
    const { ladderStatus } = deskActions();
    const actions = deskActions(createExecutionActions({ api: createDeskApi(transport), hasPasskey: false, ladderStatus }));
    const card = <DeskActionsProvider value={actions}><ArtifactRenderer artifact={ladderProposal()} /></DeskActionsProvider>;
    const [first, middle, last] = storedLadder(['confirmed', 'confirmed', 'confirmed']);
    const settle = (proposal: DeskProposal) => act(() =>
      applyFeedMessage({ type: 'proposal_updated', proposal }, deskLiveStore, ladderStatus));
    const statuses = () => screen.getAllByTestId('ladder-row').map(row => row.getAttribute('data-status'));
    try {
      const view = render(card);
      fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
      const dialog = within(screen.getByRole('dialog'));
      fireEvent.click(dialog.getByRole('button', { name: 'Place 3 live orders' }));
      settle(first);
      await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
      expect(dialog.getAllByTestId('ladder-pending-row')).toHaveLength(3);
      expect(statuses()).toEqual(['confirmed', 'pending', 'pending']);
      expect(dialog.getByRole('status').textContent).toBe('1 of 3 confirmed. Placement continues.');
      fireEvent.click(dialog.getByRole('button', { name: 'Back to Vela' }));
      expect(document.activeElement).toBe(screen.getByText('1 of 3 orders confirmed.'));
      expect(statuses()).toEqual(['confirmed', 'pending', 'pending']);
      if (path === 'remount') {
        view.unmount();
        render(card);
        settle({ ...middle, limit_price_usd: '100.00' });
      }
      settle(last);
      expect(statuses()).toEqual(['confirmed', 'pending', 'confirmed']);
      expect(screen.getByRole('button', { name: 'Review 1 order' })).toHaveProperty('disabled', true);
      expect(ladderStatus.get('ladder-1')?.rows.every(row => row.status === 'pending')).toBe(true);
      expect(deskLiveStore.getSnapshot().orderActions.size).toBe(3);
      if (path === 'timeout') {
        settle(middle);
        expect(screen.getByText('3 of 3 orders confirmed.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Review/ })).toBeNull();
        expect(ladderStatus.get('ladder-1')?.inFlight).toBe(true);
        expect(deskLiveStore.getSnapshot().orderActions.size).toBe(3);
        await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
        expect(statuses()).toEqual(['confirmed', 'confirmed', 'confirmed']);
        expect(screen.queryByRole('alert')).toBeNull();
      } else {
        await act(async () => finish(partialConfirmation()));
        expect(statuses()).toEqual(['confirmed', 'pending', 'confirmed']);
        expect(screen.getByRole('button', { name: 'Review 1 order' })).toHaveProperty('disabled', true);
      }
      expect(ladderStatus.get('ladder-1')?.inFlight).toBe(false);
      expect(deskLiveStore.getSnapshot().orderActions.size).toBe(0);
      expect(transport.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
    } finally {
      act(() => deskLiveStore.clear());
      vi.useRealTimers();
    }
  });

  it.each(['stalled', 'missing', 'signed out'])('bounds a stalled ladder placement when the follow-up is %s', async problem => {
    vi.useFakeTimers();
    const account = { id: 'buyer', active: true };
    const { ladderStatus } = deskActions();
    const held = new Promise<never>(() => {});
    const transport = vi.fn().mockReturnValueOnce(held);
    const settled = storedLadder(['confirmed', 'pending', 'confirmed']);
    if (problem === 'stalled') transport.mockReturnValueOnce(held);
    else transport.mockResolvedValueOnce({ proposals: settled.slice(0, 2) });
    const actions = deskActions(createExecutionActions({
      api: createDeskApi(transport), account, hasPasskey: false, ladderStatus,
    }));
    try {
      renderArtifact(ladderProposal(), actions);
      fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
      fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
      const old = ladderStatus.beginRead();
      act(() => applyFeedMessage({ type: 'proposal_updated', proposal: settled[0] }, deskLiveStore, ladderStatus));
      await act(async () => { await vi.advanceTimersByTimeAsync(179_999); });
      expect(transport).toHaveBeenCalledTimes(1);
      expect(deskLiveStore.getSnapshot().orderActions.size).toBe(3);
      if (problem === 'signed out') {
        account.active = false;
        act(() => { deskLiveStore.clear(); ladderStatus.clear(); });
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(transport.mock.calls[0][1]).toMatchObject({ method: 'POST', signal: { aborted: true } });
      if (problem === 'signed out') {
        expect(transport).toHaveBeenCalledTimes(1);
        return;
      }
      expect(transport).toHaveBeenLastCalledWith('/desk/proposals?limit=200&ladder_group_id=ladder-1',
        { signal: expect.any(AbortSignal), cache: 'no-store' });
      await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
      expect(deskLiveStore.getSnapshot().orderActions.size).toBe(0);
      act(() => ladderStatus.applyProposals(storedLadder(), old));
      expect(screen.getByRole('button', { name: 'Review 2 orders' })).toHaveProperty('disabled', true);
      await expect(actions.confirmLadder('ladder-1')).rejects.toBeInstanceOf(ConfirmNotSentError);
      // A stale Orders review cannot bypass the group's unknown outcome.
      const leg = settled[1];
      await expect(actions.confirmProposal(leg.id, { terms: leg, current: () => true }))
        .rejects.toBeInstanceOf(ConfirmNotSentError);
      expect(transport).toHaveBeenCalledTimes(2);

      transport.mockResolvedValueOnce({ proposals: settled });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh status' })); });
      fireEvent.click(screen.getByRole('button', { name: 'Review 1 order' }));
      expect(screen.getByTestId('ladder-pending-row').textContent).toContain('2027-02');
      expect(transport).toHaveBeenCalledTimes(3);
      expect(transport.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
      // Only an explicit second approval starts a new, one-row deadline.
      transport.mockReturnValueOnce(held).mockResolvedValueOnce({ proposals: storedLadder(Array(3).fill('confirmed')) });
      fireEvent.click(screen.getByRole('button', { name: 'Place 1 live order' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
      expect(transport).toHaveBeenCalledTimes(4);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(transport).toHaveBeenCalledTimes(5);
      expect(screen.queryByRole('button', { name: /^Review \d+ orders?$/ })).toBeNull();
    } finally {
      act(() => deskLiveStore.clear());
      vi.useRealTimers();
    }
  });

  it('reads the ladder again after a failed confirm-all and retries only the rows still pending', async () => {
    // The connection drops after the server placed rows 1 and 3.
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new DeskApiError('Gateway timeout', 504, null);
      }),
      refreshLadder: vi.fn(async () => storedLadder(['confirmed', 'pending', 'confirmed'])),
    });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));

    const retry = await screen.findByRole('button', { name: 'Review 1 order' });
    expect(actions.refreshLadder).toHaveBeenCalledWith('ladder-1');
    const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
    expect(statuses).toEqual(['confirmed', 'pending', 'confirmed']);
    expect(screen.getByRole('alert').textContent).toBeTruthy();

    fireEvent.click(retry);
    const dialog = screen.getByRole('dialog', { name: i18n.t('desk:ladder.confirmTitle', { count: 1 }) });
    const windows = within(dialog).getAllByTestId('ladder-pending-row').map((row) => row.firstChild?.textContent);
    expect(windows).toEqual(['2027-02']);
    expect(within(dialog).getByText('Value to place').nextSibling?.textContent).toBe('$1,102,500.00');
  });

  it('blocks a retry when the ladder cannot be read again after a failed confirm-all', async () => {
    const refreshLadder = vi.fn<DeskActions['refreshLadder']>(async () => {
      throw new DeskApiError('Bad gateway', 502, null);
    });
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
      refreshLadder,
    });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));

    expect(await screen.findByText(i18n.t('desk:ladder.statusUnknown'))).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    // The stale terms of all three rows are not offered again.
    expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', true);

    // A refresh that succeeds allows the retry with the rows still pending.
    refreshLadder.mockResolvedValueOnce(storedLadder(['confirmed']));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));

    const retry = await screen.findByRole('button', { name: 'Review 2 orders' });
    expect(retry).toHaveProperty('disabled', false);
    expect(screen.queryByText(i18n.t('desk:ladder.statusUnknown'))).toBeNull();
  });

  it('blocks a retry when the refreshed ladder does not include every row', async () => {
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new DeskApiError('Gateway timeout', 504, null);
      }),
      // Row 3 is older than the newest page of proposals, so its status is unknown.
      refreshLadder: vi.fn(async () => storedLadder(['confirmed']).slice(0, 2)),
    });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));

    expect(await screen.findByText(i18n.t('desk:ladder.statusUnknown'))).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', true);
  });

  it('keeps a retry blocked after the card is mounted again, until a refresh succeeds', async () => {
    const refreshLadder = vi.fn<DeskActions['refreshLadder']>(async () => {
      throw new DeskApiError('Bad gateway', 502, null);
    });
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
      refreshLadder,
    });
    const ladder = (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={ladderProposal()} />
      </DeskActionsProvider>
    );
    const firstMount = render(ladder);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    expect(await screen.findByText(i18n.t('desk:ladder.statusUnknown'))).toBeTruthy();

    // A tab switch unmounts the card; the thread then renders it again from the same artifact.
    firstMount.unmount();
    render(ladder);

    expect(screen.getByText(i18n.t('desk:ladder.statusUnknown'))).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', true);
    expect(actions.confirmLadder).toHaveBeenCalledTimes(1);

    refreshLadder.mockResolvedValueOnce(storedLadder(['confirmed']));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));

    const retry = await screen.findByRole('button', { name: 'Review 2 orders' });
    expect(retry).toHaveProperty('disabled', false);
    expect(screen.queryByText(i18n.t('desk:ladder.statusUnknown'))).toBeNull();
  });

  it('keeps the reconciled row status after the card is mounted again', async () => {
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new DeskApiError('Gateway timeout', 504, null);
      }),
      refreshLadder: vi.fn(async () => storedLadder(['confirmed'])),
    });
    const ladder = (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={ladderProposal()} />
      </DeskActionsProvider>
    );
    const firstMount = render(ladder);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    await screen.findByRole('button', { name: 'Review 2 orders' });

    firstMount.unmount();
    render(ladder);

    const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
    expect(statuses).toEqual(['confirmed', 'pending', 'pending']);
    expect(screen.getByRole('button', { name: 'Review 2 orders' })).toHaveProperty('disabled', false);
  });

  it('keeps review locked after remount while placement is still running', async () => {
    let settleConfirm: (result: LadderConfirmResult) => void = () => {};
    const confirmLadder = vi.fn<DeskActions['confirmLadder']>(() => new Promise((resolve) => {
      settleConfirm = resolve;
    }));
    const actions = deskActions({ confirmLadder });
    const ladder = (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={ladderProposal()} />
      </DeskActionsProvider>
    );
    const firstMount = render(ladder);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    expect(confirmLadder).toHaveBeenCalledTimes(1);

    // A tab switch unmounts the card before the confirm-all settles; the thread renders it again.
    firstMount.unmount();
    render(ladder);

    const review = screen.getByRole('button', { name: 'Review 3 orders' });
    expect(review).toHaveProperty('disabled', true);
    expect(screen.getByText('Placing the orders…')).toBeTruthy();
    fireEvent.click(review);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(confirmLadder).toHaveBeenCalledTimes(1);

    const placed = ladderProposal();
    placed.rows = placed.rows.map((row, i) => ({ ...row, status: 'confirmed' as const, order_id: `order-${i + 1}` }));
    settleConfirm({
      ladder_group_id: 'ladder-1',
      confirmed_count: 3,
      failed_count: 0,
      rows: placed.rows.map((row) => ({ proposal_id: row.proposal_id, status: 'confirmed' as const, order_id: row.order_id })),
      artifact: placed,
    });

    await waitFor(() => {
      const statuses = screen.getAllByTestId('ladder-row').map((row) => row.getAttribute('data-status'));
      expect(statuses).toEqual(['confirmed', 'confirmed', 'confirmed']);
    });
    expect(screen.queryByText('Placing the orders…')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Review \d+ orders?$/ })).toBeNull();
    expect(confirmLadder).toHaveBeenCalledTimes(1);
  });

  it('lets a card mounted again confirm after the running confirm-all was not sent', async () => {
    let failConfirm: (error: unknown) => void = () => {};
    const confirmLadder = vi.fn<DeskActions['confirmLadder']>(() => new Promise((_resolve, reject) => {
      failConfirm = reject;
    }));
    const actions = deskActions({ confirmLadder });
    const ladder = (
      <DeskActionsProvider value={actions}>
        <ArtifactRenderer artifact={ladderProposal()} />
      </DeskActionsProvider>
    );
    const firstMount = render(ladder);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));
    firstMount.unmount();
    render(ladder);
    expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', true);

    failConfirm(new ConfirmNotSentError(new PasskeyError('cancelled', 'The passkey prompt was dismissed.')));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', false));
    expect(actions.refreshLadder).not.toHaveBeenCalled();
    expect(screen.queryByText('Placing the orders…')).toBeNull();
  });

  it('does not ask for a status refresh when the passkey prompt is closed before the request is sent', async () => {
    const actions = deskActions({
      confirmLadder: vi.fn(async () => {
        throw new ConfirmNotSentError(new PasskeyError('cancelled', 'The passkey prompt was dismissed.'));
      }),
    });
    renderArtifact(ladderProposal(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'Review 3 orders' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 3 live orders' }));

    expect(await screen.findByText(/^The passkey prompt was closed, so nothing changed/)).toBeTruthy();
    expect(actions.refreshLadder).not.toHaveBeenCalled();
    expect(screen.queryByText(i18n.t('desk:ladder.statusUnknown'))).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh status' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Review 3 orders' })).toHaveProperty('disabled', false);
  });

  it('never shows more than 24 rows', () => {
    const ladder = ladderProposal();
    ladder.rows = Array.from({ length: 30 }, (_, index) => ({ ...ladder.rows[0], proposal_id: `row-${index}` }));
    renderArtifact(ladder);

    expect(screen.getAllByTestId('ladder-row')).toHaveLength(24);
  });
});

describe('ClarificationCard', () => {
  it('sends the chosen option into the thread and locks the other options', async () => {
    const actions = renderArtifact(clarification());

    fireEvent.click(screen.getByRole('button', { name: 'February 2027' }));

    await waitFor(() => expect(actions.sendText).toHaveBeenCalledWith('February 2027', clarification().artifact_id, 1));
    expect(screen.getByRole('button', { name: 'February 2027' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'January 2027' })).toHaveProperty('disabled', true);
  });

  it('lets the user choose again when sending fails', async () => {
    const actions = deskActions({ sendText: vi.fn(async () => false) });
    renderArtifact(clarification(), actions);

    fireEvent.click(screen.getByRole('button', { name: 'January 2027' }));

    const otherOption = screen.getByRole('button', { name: 'February 2027' });
    await waitFor(() => expect(otherOption).toHaveProperty('disabled', false));
  });
});

describe('SpreadCard', () => {
  it('labels each signed server difference as B minus A', async () => {
    await loadNamespace('desk', 'zh');
    expect(i18n.getResource('zh', 'desk', 'spread.difference')).toBe('B − A');
    renderArtifact(spreadSnapshot());

    expect(screen.getByRole('columnheader', { name: 'B − A' })).toBeTruthy();
    const bestBid = document.querySelector('tr[data-level="best_bid_usd_per_mt"]') as HTMLElement;
    expect(within(bestBid).getByText('$740.00')).toBeTruthy();
    expect(within(bestBid).getByText('$731.50')).toBeTruthy();
    expect(within(bestBid).getByText('-$8.50')).toBeTruthy();
    const benchmark = document.querySelector('tr[data-level="benchmark_usd_per_mt"]') as HTMLElement;
    expect(within(benchmark).getByText('-$3.10')).toBeTruthy();
    const ask = screen.getByRole('rowheader', { name: i18n.t('desk:spread.levels.bestAsk') }).closest('tr')!;
    const cells = within(ask).getAllByRole('cell');
    expect(cells.map(cell => cell.textContent)).toEqual(['$748.00', i18n.t('desk:spread.unavailable'), '—']);
    expect(screen.queryByText(/b\.best_ask/)).toBeNull();
  });
});

describe('CompliantCostCard', () => {
  it('drafts a cost comparison using the exact assumptions without submitting it', () => {
    const actions = deskActions();
    const suggest = vi.fn();
    render(
      <DeskActionsProvider value={actions}>
        <PriceQuestionContext.Provider value={suggest}>
          <ArtifactRenderer artifact={compliantCost()} />
        </PriceQuestionContext.Provider>
      </DeskActionsProvider>,
    );
    expect(screen.getByText('-$5.10')).toBeTruthy();
    expect(screen.getByText('$755.30')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try different costs' }));
    expect(actions.sendText).not.toHaveBeenCalled();
    expect(suggest).toHaveBeenCalledTimes(1);
    const [question] = suggest.mock.calls[0];
    for (const term of ['2000 MT', 'B30', '2027-01', 'MV Example', 'Singapore to Rotterdam', '89.3368', '70.00', '1.08']) {
      expect(question).toContain(term);
    }
    expect(question).not.toContain('Lowest total after compliance');
  });

  it('shows a partial-coverage badge when an offer has less volume than requested', () => {
    const base = compliantCost();
    base.options = [
      {
        ...base.options[0],
        available_quantity_mt: '300',
        covers_requested_quantity: false,
      },
    ];
    renderArtifact(base);

    expect(screen.getByText(i18n.t('desk:compliant.partialCoverage', { available: '300', requested: '2,000' }))).toBeTruthy();
  });
});

describe('TradeDigestCard', () => {
  const digest: TradeDigestArtifact = {
    artifact_type: 'trade_digest',
    artifact_id: 'digest-1',
    period: 'this_week',
    period_start: '2026-11-30T00:00:00Z',
    period_end: '2026-12-05T10:00:00Z',
    trade_count: 1,
    total_quantity_mt: '500',
    total_value_usd: '377750.00',
    trades: [{
      market_product: 'B30',
      delivery_point: 'Singapore',
      availability_window: '2026-12',
      price_usd_per_mt: '755.50',
      quantity_mt: '500',
      value_usd: '377750.00',
      traded_at: '2026-12-04T09:00:00Z',
      is_yours: false,
    }],
  };

  it('keeps localized units, venue and ownership on a single set of responsive trade cells', () => {
    const trade = { ...digest.trades[0], is_yours: true };
    renderArtifact({ ...digest, trades: [trade] });
    expect(screen.getAllByRole('columnheader')).toHaveLength(5);
    const [date, market, price, quantity, value] = screen.getAllByRole('cell');
    expect(date.querySelector('time')?.dateTime).toBe(trade.traded_at);
    expect(market.textContent).toContain('B30 · Singapore · 2026-12');
    expect(market.textContent).toContain(i18n.t('desk:digest.yours'));
    expect([quantity.textContent, price.textContent, value.textContent]).toEqual(['500', '$755.50', '$377,750.00']);
    expect(quantity.dataset.tradeQuantity).toBe(i18n.t('desk:digest.columns.quantity'));
    expect(price.dataset.tradePrice).toBe(quantity.dataset.tradeQuantity);
    expect(value.dataset.tradeValue).toBe(i18n.t('desk:digest.columns.value'));
  });

  it('keeps legacy digests readable without inventing a demo label', () => {
    renderArtifact(digest);
    expect(screen.getByText(/500 MT.*\$377,750\.00/)).toBeTruthy();
    expect(screen.getByText(i18n.t('desk:digest.range', {
      start: formatDateTime(digest.period_start, 'en'),
      end: formatDateTime(digest.period_end, 'en'),
    }))).toBeTruthy();
    expect(screen.queryByText(i18n.t('desk:digest.includesDemo'))).toBeNull();
    expect(screen.queryByText(i18n.t('desk:digest.latestRows', { count: 1 }))).toBeNull();
  });

  it.each(['LIVE', 'DEMO'] as const)('distinguishes full totals from a single %s row', (provenance) => {
    renderArtifact({
      ...digest, period: 'all', period_start: '', trade_count: 2, total_quantity_mt: '1000',
      total_value_usd: '755500.00', includes_demo_trades: true,
      trades: [{ ...digest.trades[0], provenance }],
    });
    expect(screen.getByText(/1,000 MT.*\$755,500\.00/)).toBeTruthy();
    expect(screen.getByText(i18n.t('desk:digest.includesDemo'))).toBeTruthy();
    expect(screen.getByText(i18n.t('desk:digest.latestRows', { count: 1 }))).toBeTruthy();
    expect(screen.getByText(i18n.t('desk:digest.title', { period: i18n.t('desk:digest.periods.all') }))).toBeTruthy();
    expect(screen.getByText(i18n.t('desk:digest.through', { end: formatDateTime(digest.period_end, 'en') }))).toBeTruthy();
    const table = screen.getByRole('table');
    expect(Boolean(table.querySelector('[data-provenance="DEMO"]'))).toBe(provenance === 'DEMO');
  });
});

it('renders nothing for an artifact type it does not know', () => {
  const { container } = render(
    <DeskActionsProvider value={deskActions()}>
      <ArtifactRenderer artifact={{ artifact_type: 'future_card', artifact_id: 'x' } as unknown as DeskArtifact} />
    </DeskActionsProvider>,
  );

  expect(container.innerHTML).toBe('');
});
