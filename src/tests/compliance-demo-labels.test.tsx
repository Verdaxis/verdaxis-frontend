import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { Compliance } from '../components/Compliance';
import { api } from '../services/api';
import i18n, { loadNamespace } from '../i18n';
import { renderWithProviders } from './test-utils';

const LABELS = {
  en: { badge: 'Demo data', filings: 'These are examples. No report was filed for you.', ledger: 'These are examples, not your transactions.' },
  zh: { badge: '演示数据', filings: '以下为示例，并未为您提交任何报告。', ledger: '以下为示例，并非您的交易。' },
};

/** In plain sight: not hidden, and not only inside an info tip. */
const inPlainSight = (element: HTMLElement) => element.closest('[hidden], [data-info-tip-text], .sr-only') === null;

describe.each(['en', 'zh'] as const)('invented compliance data (%s)', (language) => {
  const label = LABELS[language];

  beforeEach(async () => {
    await loadNamespace('compliance');
    await i18n.changeLanguage(language);
    vi.spyOn(api.compliance, 'fleet').mockResolvedValue({
      total_vessels: 1, green_count: 0, amber_count: 0, red_count: 0, average_score: 0, vessels: [],
    });
    vi.spyOn(api.compliance, 'fuels').mockResolvedValue({ fuels: {}, unit: '', source: '' });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await i18n.changeLanguage('en');
  });

  it('marks the filings, the ledger and the fuel trace as demo data', async () => {
    renderWithProviders(<Compliance />);

    expect(inPlainSight(await screen.findByText(label.filings))).toBe(true);
    const filings = screen.getByRole('heading', { name: i18n.t('compliance:filings.title') }).parentElement!;
    expect(inPlainSight(within(filings).getByText(label.badge))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: i18n.t('compliance:ets.viewLedger') }));
    const ledger = screen.getByRole('dialog', { name: i18n.t('compliance:ledger.title') });
    expect(inPlainSight(within(ledger).getByText(label.badge))).toBe(true);
    expect(inPlainSight(within(ledger).getByText(label.ledger))).toBe(true);
    fireEvent.click(within(ledger).getByRole('button', { name: i18n.t('compliance:ledger.close') }));

    fireEvent.click(screen.getByRole('button', { name: i18n.t('compliance:tabs.fuelTracing') }));
    expect(inPlainSight(screen.getByText(label.badge))).toBe(true);
  });
});
