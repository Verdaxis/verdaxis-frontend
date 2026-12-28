import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import type { DeskEvent, HedgeCheckArtifact } from '../../../api/deskTypes';
import { deskActions } from '../../../__tests__/fixtures';
import { DeskActionsProvider } from '../../DeskActionsContext';
import { PriceQuestionContext } from '../../DeskPriceCheck';
import { PriceDraftContext } from '../../PriceDraftComparison';
import { ArtifactRenderer } from '../ArtifactRenderer';

const artifact: HedgeCheckArtifact = {
  artifact_type: 'hedge_check', provenance: 'CALCULATED', artifact_id: '95088a5b-8116-42e4-88f8-87ff77f45ad0',
  quantity_mt: '500', entry_usd_per_mt: '2000', exit_bid_usd_per_mt: '2050',
  physical_ask_usd_per_mt: '2060', delivery_usd_per_mt: '20', other_costs_usd_per_mt: '0',
  delivered_usd_per_mt: '2080', spread_usd_per_mt: '30', swap_gain_usd_per_mt: '50',
  effective_usd_per_mt: '2030', target_usd_per_mt: '35', target_met: true,
};

const book = {
  market_product: 'UCOME_B100', delivery_point: 'Rotterdam', availability_window: 'SPOT',
  observed_at: '2026-12-18T12:37:45.245+00:00', available_mt: '120000.125',
};

function inChat(card: HedgeCheckArtifact, attached?: string) {
  const suggest = vi.fn();
  const time = new Date().toISOString();
  const threadId = crypto.randomUUID();
  const request = crypto.randomUUID();
  const common = { thread_id: threadId, mode: 'type' as const, created_at: time };
  const events: DeskEvent[] = [
    { ...common, id: request, kind: 'user_text', seq: 1, content: {
      text: 'Long 500 MT at $2000, physical $2060 + $20 delivery, no other costs, swap bid $' + card.exit_bid_usd_per_mt
        + (card.target_comparator === 'lt' ? '. Target below $35/MT.' : '. Inside $35/MT?'),
      attached_untrusted_text: attached,
    }, artifacts: [] },
    { ...common, id: crypto.randomUUID(), kind: 'assistant_turn', seq: 2,
      content: { reply_to: request, guard: { replaced: false },
        hedge_reply_until: new Date(Date.parse(time) + 900_000).toISOString() }, artifacts: [card] },
  ];
  render(<PriceDraftContext.Provider value={{ threadId, events, role: 'BUYER', view: vi.fn() }}>
    <PriceQuestionContext.Provider value={suggest}>
      <DeskActionsProvider value={deskActions({ openVoyage: vi.fn() })}>
        <ArtifactRenderer artifact={card} />
      </DeskActionsProvider>
    </PriceQuestionContext.Provider>
  </PriceDraftContext.Provider>);
  return suggest;
}

it('accepts a UTC snapshot only if its physical volume covers the hedge', () => {
  const valid = (physical_book: unknown) => isValidDeskArtifact({ ...artifact, physical_book });
  expect(valid(book)).toBe(true);
  expect(valid({ ...book, observed_at: '2026-12-18T12:37:45.245Z', available_mt: '500' })).toBe(true);
  for (const key of Object.keys(book)) expect(valid({ ...book, [key]: undefined }), key).toBe(false);
  expect(valid(null)).toBe(false);
  for (const invalid of [
    { available_mt: 500 }, { available_mt: '499.999999' }, { available_mt: '500.0000001' },
    { delivery_point: ' ' }, { market_product: [] }, { availability_window: '' },
    { observed_at: '2026-02-30T12:37:45Z' }, { observed_at: '2026-12-18T12:37:45+01:00' },
  ]) expect(valid({ ...book, ...invalid })).toBe(false);
});

it('checks every financial term against the underlying quotes before rendering any channel', () => {
  expect(isValidDeskArtifact(artifact)).toBe(true);
  for (const key of Object.keys(artifact).filter(key => key !== 'artifact_type')) {
    expect(isValidDeskArtifact({ ...artifact, [key]: undefined }), key).toBe(false);
  }
  for (const bad of [
    { artifact_id: 'bad' }, { provenance: 'LIVE' }, { quantity_mt: '0' }, { entry_usd_per_mt: 2000 },
    { quantity_mt: '100000.000001' }, { quantity_mt: '0.0000001' }, { quantity_mt: '1e2' },
    { delivery_usd_per_mt: '-1' }, { other_costs_usd_per_mt: '0'.repeat(5000) },
    { delivered_usd_per_mt: '2079.999999' }, { spread_usd_per_mt: '29.999999' },
    { swap_gain_usd_per_mt: '-50' }, { effective_usd_per_mt: '2080' },
    { target_usd_per_mt: '100001' }, { target_usd_per_mt: null }, { target_met: 'true' },
    { target_usd_per_mt: '29.999999' }, { target_met: false }, { target_met: null },
  ]) expect(isValidDeskArtifact({ ...artifact, ...bad }), JSON.stringify(bad).slice(0, 50)).toBe(false);
});

it('checks strict equality, defaults legacy targets to inclusive and rejects unbound comparisons', () => {
  const equal = { ...artifact, target_usd_per_mt: '30.000000' };
  for (const target_comparator of [undefined, null, 'lte', 'lt']) {
    const target_met = target_comparator !== 'lt';
    expect(isValidDeskArtifact({ ...equal, target_comparator, target_met })).toBe(true);
    expect(isValidDeskArtifact({ ...equal, target_comparator, target_met: !target_met })).toBe(false);
    const untargeted = { ...artifact, target_comparator, target_usd_per_mt: null, target_met: null };
    expect(isValidDeskArtifact(untargeted)).toBe(target_comparator == null);
  }
  for (const target_comparator of ['gt', 'LT', '', false, 0]) {
    expect(isValidDeskArtifact({ ...artifact, target_comparator })).toBe(false);
  }
});

it('permits computed totals above the individual input limit and preserves negative spreads', () => {
  expect(isValidDeskArtifact({
    ...artifact, quantity_mt: '0.000001', physical_ask_usd_per_mt: '100000',
    delivery_usd_per_mt: '100000', other_costs_usd_per_mt: '100000', delivered_usd_per_mt: '200000',
    spread_usd_per_mt: '297950', effective_usd_per_mt: '299950', target_met: false,
  })).toBe(true);
  expect(isValidDeskArtifact({
    ...artifact, exit_bid_usd_per_mt: '2100', spread_usd_per_mt: '-20', swap_gain_usd_per_mt: '100',
    effective_usd_per_mt: '1980', target_usd_per_mt: '-20',
  })).toBe(true);
});

describe.each(['en', 'zh'])('Hedge scenarios in %s', language => {
  beforeAll(async () => {
    await i18n.changeLanguage(language);
    await loadNamespace('desk');
  });
  const label = (key: string) => i18n.t('desk:hedge.' + key);
  const button = (key: string) => screen.getByRole('button', { name: label(key) });

  it('attributes the physical quote to a dated book snapshot and the bid to the user', () => {
    const { rerender } = render(<ArtifactRenderer artifact={{ ...artifact, physical_book: book }} />);
    expect(screen.getByText(/Rotterdam · SPOT/)).toBeTruthy();
    expect(screen.getByText('2026-12-18 12:37:45 UTC').getAttribute('datetime')).toBe(book.observed_at);
    fireEvent.click(screen.getByText(label('math')));
    expect(screen.getByText('UCOME B100')).toBeTruthy();
    expect(screen.getByText(i18n.t('desk:hedge.volume', { quantity: '120,000.125' }))).toBeTruthy();
    expect(screen.getByText(label('suppliedBid')).nextElementSibling?.textContent).toBe('$2,050');
    rerender(<ArtifactRenderer artifact={artifact} />);
    expect(screen.queryByText(/Rotterdam · SPOT/)).toBeNull();
    expect(screen.queryByText(label('available'))).toBeNull();
  });

  it('never copies a previously observed book ask into a buyer quote', () => {
    const suggest = inChat({ ...artifact, physical_book: book });
    fireEvent.click(screen.getByText(label('math')));
    expect(screen.queryByText(i18n.t('desk:marketChat.quotes'))).toBeNull();
    expect(button('edit')).toBeTruthy();
    expect(suggest).not.toHaveBeenCalled();
  });

  it('keeps calculations local when the buyer attached an external price', () => {
    const suggest = inChat(artifact, 'Supplier quote');
    fireEvent.click(screen.getByText(label('math')));
    expect(screen.queryByText(i18n.t('desk:marketChat.quotes'))).toBeNull();
    fireEvent.click(button('edit'));
    expect(screen.getAllByRole('textbox')).toHaveLength(4);
    expect(suggest).not.toHaveBeenCalled();
  });

  it('offers a hypothetical in the composer and keeps the local calculator in details', () => {
    const suggest = inChat(artifact);
    const action = screen.getByText(i18n.t('desk:marketChat.quotes'));
    expect(action.closest('details')?.open).toBe(false);
    fireEvent.click(screen.getByText(label('math')));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:marketChat.quotes') }));
    const [message] = suggest.mock.calls[0];
    for (const term of ['500', '2000', '2060', '20', '2050', '35']) expect(message).toContain(term);
    expect(message).not.toMatch(/{{|marketChat/);
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(button('edit'));
    fireEvent.click(button('done'));
    expect(document.activeElement).toBe(button('edit'));
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  it('keeps a strict target through the bid boundary, editable prompts and a private preview', () => {
    const suggest = inChat({ ...artifact, target_comparator: 'lt', target_met: false,
      exit_bid_usd_per_mt: '2045', spread_usd_per_mt: '35', swap_gain_usd_per_mt: '45', effective_usd_per_mt: '2035' });
    const missed = i18n.t('desk:hedge.mustBeBelow', { target: '$35' });
    expect(screen.getByText(missed)).toBeTruthy();
    fireEvent.click(screen.getByText(label('math')));
    expect(screen.getByText(label('bidAbove')).nextElementSibling?.textContent).toBe('$2,045');
    expect(screen.queryByText(label('minimumBid'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:marketChat.quotes') }));
    fireEvent.click(screen.getByTestId('voyage-from-hedge'));
    expect(suggest).toHaveBeenCalledTimes(2);
    for (const [message] of suggest.mock.calls) {
      expect(message).toMatch(language === 'zh' ? /低于\s*35/ : /below \$35/i);
    }
    expect(suggest.mock.calls[1][0]).not.toMatch(/2045|2060/);
    fireEvent.click(button('edit'));
    const panel = screen.getByRole('status');
    expect(panel.textContent).toContain(missed);
    fireEvent.change(screen.getByLabelText(label('exit')), { target: { value: '2045.000001' } });
    expect(panel.textContent).toContain(i18n.t('desk:hedge.below', { target: '$35' }));
    expect(within(panel).getByText('$34.999999')).toBeTruthy();
    fireEvent.click(button('done'));
    expect(screen.getByText(missed)).toBeTruthy();
  });

  it('compares new quotes privately at six decimal places and keeps the original intact', () => {
    render(<ArtifactRenderer artifact={Object.freeze(artifact)} />);
    expect(screen.getByRole('heading', { name: label('title') })).toBeTruthy();
    expect(screen.getByText('$30')).toBeTruthy();
    fireEvent.click(screen.getByText(label('math')));
    expect(screen.getByText('+$50')).toBeTruthy();
    expect(screen.getByText(label('minimumBid')).nextElementSibling?.textContent).toBe('$2,045');
    fireEvent.click(button('edit'));
    const panel = screen.getByRole('status');
    const fill = (key: string, value: string) => fireEvent.change(screen.getByLabelText(label(key)), { target: { value } });
    fill('exit', '2045');
    expect(within(panel).getByText('$35')).toBeTruthy();
    expect(panel.textContent).toContain(i18n.t('desk:hedge.within', { target: '$35' }));
    fill('exit', '2044.999999');
    expect(within(panel).getByText('$35.000001')).toBeTruthy();
    expect(panel.textContent).toContain(i18n.t('desk:hedge.above', { target: '$35' }));
    fill('exit', '1950');
    fill('delivery', '30');
    fill('other', '1.125');
    expect(within(panel).getByText('$2,141.125')).toBeTruthy();
    for (const invalid of ['', '0', '100000.000001', '1e2', '-1', '2.0000001']) {
      fill('physical', invalid);
      expect(panel.textContent).toBe(label('invalid'));
      expect(screen.getByLabelText(label('physical')).getAttribute('aria-invalid')).toEqual('true');
    }
    expect(screen.queryByText('$2,030')).toBeNull();
    fireEvent.click(button('done'));
    expect(screen.getByText('$2,030')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.activeElement).toBe(button('edit'));
    fireEvent.click(button('edit'));
    expect(screen.getByLabelText(label('exit'))).toHaveProperty('value', '2050');
  });

  it('includes costs and a negative target in the minimum bid, hiding nonpositive thresholds', () => {
    const scenario = {
      ...artifact, other_costs_usd_per_mt: '0.125', spread_usd_per_mt: '30.125',
      effective_usd_per_mt: '2030.125', target_usd_per_mt: '-0.000001', target_met: false,
    };
    const { rerender } = render(<ArtifactRenderer artifact={scenario} />);
    fireEvent.click(screen.getByText(label('math')));
    expect(screen.getByText(label('minimumBid')).nextElementSibling?.textContent).toBe('$2,080.125001');
    for (const target of ['2080.125', '2080.125001']) {
      rerender(<ArtifactRenderer artifact={{ ...scenario, target_usd_per_mt: target, target_met: true }} />);
      expect(screen.queryByText(label('minimumBid'))).toBeNull();
    }
  });

  it('hides an absent target and drops local edits on a different artifact', () => {
    const untargeted = { ...artifact, target_usd_per_mt: null, target_met: null };
    expect(isValidDeskArtifact(untargeted)).toBe(true);
    const { rerender } = render(<ArtifactRenderer artifact={untargeted} />);
    expect(screen.queryByText(/target|目标/)).toBeNull();
    expect(screen.queryByText(label('minimumBid'))).toBeNull();
    fireEvent.click(screen.getByText(label('math')));
    fireEvent.click(button('edit'));
    fireEvent.change(screen.getByLabelText(label('exit')), { target: { value: '2100' } });
    expect(within(screen.getByRole('status')).getByText('-$20')).toBeTruthy();
    rerender(<ArtifactRenderer artifact={{ ...untargeted, artifact_id: '95088a5b-8116-42e4-88f8-87ff77f45ad1' }} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
