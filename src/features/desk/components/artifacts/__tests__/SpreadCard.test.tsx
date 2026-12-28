import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { spreadSnapshot } from '../../../__tests__/fixtures';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import type { SliceLevelSummary } from '../../../api/deskTypes';
import { SpreadCard } from '../SpreadCard';

const oneSided: SliceLevelSummary = {
  demo_status: 'MIXED',
  best_bid_usd_per_mt: '749.75', best_real_bid_usd_per_mt: null,
  best_ask_usd_per_mt: '749.880', best_real_ask_usd_per_mt: '749.88',
  bid_ask_spread_usd_per_mt: '0.13',
};
const row = (name: string) => within(screen.getByRole('rowheader', { name }).closest('tr')!);
const values = (name: string) => row(name).getAllByRole('cell').map(cell => cell.textContent);

describe.each(['en', 'zh'])('Live and demo spreads in %s', language => {
  const en = language === 'en';
  beforeAll(async () => {
    await i18n.changeLanguage(language);
    await loadNamespace('desk');
  });

  it('does not pair a demo bid with a live offer or mislabel the signed price difference', () => {
    const card = { ...spreadSnapshot(), slice_b: oneSided, best_bid_diff_usd: '9.75', best_ask_diff_usd: '1.88' };
    expect(isValidDeskArtifact(card)).toBe(true);
    render(<SpreadCard artifact={card} />);
    expect(values(en ? 'Live bid' : '实盘买价')).toEqual(['$740.00', '—', '—']);
    expect(values(en ? 'Bid incl. demo' : '买价（含演示）')).toEqual(['$749.75', '+$9.75']);
    expect(values(en ? 'Live offer' : '实盘卖价')).toEqual(['$748.00', '$749.88', '+$1.88']);
    expect(values(en ? 'Live spread' : '实盘价差')).toEqual(['$8.00', '—', '']);
    expect(values(en ? 'Spread incl. demo' : '价差（含演示）')).toEqual(['$0.13', '']);
    expect(screen.getAllByText('$740.00')).toHaveLength(1);
    expect(screen.getByText('$740.00').getAttribute('rowspan')).toBe('2');
    expect(screen.queryByText('$749.880')).toBeNull();
  });

  it('keeps a legacy mixed spread separate from its live prices and a benchmark-only market', () => {
    const card = spreadSnapshot();
    card.slice_a = { ...oneSided, best_real_bid_usd_per_mt: '740' };
    card.slice_b = { demo_status: 'EMPTY', benchmark_usd_per_mt: '731.00' };
    card.best_bid_diff_usd = null;
    card.benchmark_diff_usd = null;
    render(<SpreadCard artifact={card} />);
    expect(values(en ? 'Live spread' : '实盘价差')).toEqual(['—', '—', '']);
    expect(values(en ? 'Spread incl. demo' : '价差（含演示）')).toEqual(['$0.13', '']);
    expect(values(en ? 'Benchmark' : '基准价')).toEqual(['—', '$731.00', '—']);
  });

  it('shows the dedicated live spread when both books differ and preserves a demo-only comparison', () => {
    const card = spreadSnapshot();
    card.slice_a = { ...oneSided, best_real_bid_usd_per_mt: '748.01', real_bid_ask_spread_usd_per_mt: '1.87' };
    card.slice_b = { demo_status: 'DEMO_ONLY', best_bid_usd_per_mt: '730', best_ask_usd_per_mt: '735',
      bid_ask_spread_usd_per_mt: '5.00' };
    card.best_bid_diff_usd = '-19.75';
    card.best_ask_diff_usd = '-14.88';
    card.benchmark_diff_usd = null;
    render(<SpreadCard artifact={card} />);
    expect(values(en ? 'Live spread' : '实盘价差')).toEqual(['$1.87', '—', '']);
    expect(values(en ? 'Spread incl. demo' : '价差（含演示）')).toEqual(['$0.13', '$5.00', '']);
    expect(values(en ? 'Bid incl. demo' : '买价（含演示）')).toEqual(['$749.75', '$730', '-$19.75']);
    expect(values(en ? 'Offer incl. demo' : '卖价（含演示）')).toEqual(['$735', '-$14.88']);
  });
});

it('rejects an unrecognized source before rendering prices', () => {
  const card = spreadSnapshot();
  for (const demo_status of [undefined, null, 'LIVE', {}]) {
    expect(isValidDeskArtifact({ ...card, slice_b: { ...oneSided, demo_status } })).toBe(false);
  }
});

it.each([
  ['749.750', '749.88', true],
  ['748.75', '749.88', false],
  ['749.75', '750.88', false],
  [null, '749.88', false],
  ['749.75', null, false],
] as const)('checks both sides before reusing a legacy mixed spread (%s, %s)', async (bid, ask, sameBook) => {
  await i18n.changeLanguage('en');
  const snapshot = spreadSnapshot();
  snapshot.slice_b = { ...oneSided, best_real_bid_usd_per_mt: bid, best_real_ask_usd_per_mt: ask };
  render(<SpreadCard artifact={snapshot} />);
  expect(values('Live spread')).toEqual(['$8.00', sameBook ? '$0.13' : '—', '']);
  expect(screen.getAllByText('$0.13')).toHaveLength(1);
  if (sameBook) expect(screen.queryByRole('rowheader', { name: 'Spread incl. demo' })).toBeNull();
  else expect(values('Spread incl. demo')).toEqual(['$0.13', '']);
});
