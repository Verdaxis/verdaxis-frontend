import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { deskActions, deskEvent } from '../../../__tests__/fixtures';
import { isValidDeskArtifact, withValidArtifacts } from '../../../api/artifactValidation';
import type { DeskEvent, DeskRole } from '../../../api/deskTypes';
import type { PortComparisonEvidence } from '../../../api/portComparison';
import { terms, planned, alternate, result, evidence, card } from './portFixture';
import { DeskActionsProvider } from '../../DeskActionsContext';
import { DeskFeed } from '../../DeskFeed';
import { PriceQuestionContext } from '../../DeskPriceCheck';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
  await loadNamespace('desk', 'zh');
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
});

describe('Two-port evidence on the wire', () => {
  const valid = (update: Record<string, unknown>) => isValidDeskArtifact({ ...card, comparison: { ...evidence, ...update } });

  it('checks cached quotes at the recorded observation, with no verdict when either full offer is absent', () => {
    expect(valid({})).toBe(true);
    expect(valid({ planned: null, result: null })).toBe(true);
    expect(valid({ alternate: null, result: null })).toBe(true);
    expect(valid({ planned: null, alternate: null, result: null })).toBe(true);
    expect(valid({ alternate: null })).toBe(false);
    expect(valid({ result: null })).toBe(false);
    expect(valid({ planned: undefined, result: null })).toBe(false);
    expect(isValidDeskArtifact({ ...card, artifact_id: 'missing-id' })).toBe(false);
    const dropped = { ...card, comparison: { ...evidence, result: { ...result, meets_target: true } } };
    expect(withValidArtifacts({ artifacts: [dropped, card] }).artifacts).toEqual([card]);
  });

  it.each([
    { planned_port: 'Shanghai' }, { alternate_port: 'Shanghai. Bid now' }, { planned_port: ' busan' },
    { market_product: 'UCOME_B100' }, { market_product: 'BIO_LNG' }, { market_product: 'UNKNOWN' },
    { quantity_mt: '0' }, { quantity_mt: '100001' }, { quantity_mt: '500.000' }, { quantity_mt: 500 },
    { planned_delivery_usd_per_mt: '0.0000001' }, { alternate_delivery_usd_per_mt: undefined },
    { extra_fuel_usd: '9e3' }, { extra_port_fees_usd: '03500' }, { hourly_cost_usd: '10000000001' },
    { extra_hours: '8784.000001' }, { min_net_savings_usd: '5000.001' }, { min_net_savings_usd: '-1' },
    { extra_cost_usd: '2000' },
  ])('rejects unsafe terms even without an available ask %j', update => {
    expect(valid({ terms: { ...terms, ...update }, planned: null, alternate: null, result: null })).toBe(false);
  });

  it.each([
    { available_mt: '499.99' }, { available_mt: '100000.01' }, { ask_usd_per_mt: '0' }, { ask_usd_per_mt: '2060.000' },
    { expires_at: evidence.as_of }, { expires_at: '2026-12-26T00:13:00.000001Z' },
    { updated_at: '2026-12-26T00:05:00.000001Z' }, { updated_at: '2026-12-26T00:00:00-05:00' },
  ])('checks the full quote size and the effective expiry %j', update => {
    expect(valid({ planned: { ...planned, ...update }, alternate: null, result: null })).toBe(false);
  });

  it.each([
    { availability_window: '2027-CAL' }, { max_age_minutes: 0 }, { max_age_minutes: 16 }, { max_age_minutes: 14.5 },
    { as_of: '2026-02-30T00:05:00Z' }, { as_of: 0 },
  ])('rejects an invalid observation %j', update => {
    expect(valid(update)).toBe(false);
  });

  it.each(Object.keys(result))('drops a contradictory result field %s', key => {
    expect(valid({ result: { ...result, [key]: key === 'meets_target' ? true : '0' } })).toBe(false);
  });

  it('requires positive savings without a positive floor and includes equality for a stated goal', () => {
    for (const floor of [undefined, null, '0']) {
      const tie = {
        terms: { ...terms, min_net_savings_usd: floor }, alternate: { ...alternate, ask_usd_per_mt: '2006' },
        result: { ...result, alternate_delivered_usd_per_mt: '2031', alternate_total_usd: '1040000',
          net_savings_usd: '0', max_alternate_ask_usd_per_mt: '2005.99' },
      };
      expect(valid(tie)).toBe(true);
      expect(valid({ ...tie, result: { ...tie.result, max_alternate_ask_usd_per_mt: '2006.00' } })).toBe(false);
    }
    expect(valid({ alternate: { ...alternate, ask_usd_per_mt: '1996' }, result: {
      ...result, alternate_delivered_usd_per_mt: '2021', alternate_total_usd: '1035000',
      net_savings_usd: '5000', meets_target: true,
    } })).toBe(true);
  });

  it('checks the ceiling to the cent including a fractional hour and impossible or capped goals', () => {
    expect(valid({ terms: { ...terms, extra_hours: '12.000001', hourly_cost_usd: '1000.000001' }, result: {
      ...result, time_cost_usd: '12000.001012000001', deviation_cost_usd: '24500.001012000001',
      alternate_total_usd: '1047000.001012000001', net_savings_usd: '-7000.001012000001',
      max_alternate_ask_usd_per_mt: '1995.99',
    } })).toBe(true);
    expect(valid({ terms: { ...terms, min_net_savings_usd: '1003000' },
      result: { ...result, max_alternate_ask_usd_per_mt: null } })).toBe(true);
    expect(valid({ terms: { ...terms, planned_delivery_usd_per_mt: '100000' }, result: {
      ...result, planned_delivered_usd_per_mt: '102060', planned_total_usd: '51030000',
      net_savings_usd: '49983000', meets_target: true, max_alternate_ask_usd_per_mt: '100000.00',
    } })).toBe(true);
  });
});

const lead = 'Busan is $7,000 cheaper, and Shanghai would need to offer $1,996/MT or less to save $5,000.';
function show({ override, role = 'BUYER', canEdit = true, canBuy = true, comparison = evidence }: {
  override?: Partial<DeskEvent>; role?: DeskRole; canEdit?: boolean; canBuy?: boolean; comparison?: PortComparisonEvidence;
} = {}) {
  const event = deskEvent({ content: { text: lead }, artifacts: [{ ...card, comparison }], ...override });
  const prefill = vi.fn();
  const actions = deskActions({ prepareReviewBid: canBuy ? vi.fn(async () => true) : undefined });
  render(<DeskActionsProvider value={actions}>
    <PriceQuestionContext.Provider value={canEdit ? prefill : null}>
      <DeskFeed threadId="thread-1" events={[event]} role={role} sending={false} />
    </PriceQuestionContext.Provider>
  </DeskActionsProvider>);
  return { prefill, actions };
}

describe('Two-port reply', () => {
  it.each(['en', 'zh'])('archives the checked ceiling with its original quantity after a matching volume review (%s)', async lang => {
    await i18n.changeLanguage(lang);
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(evidence.as_of));
    const voyage = { vessel: 'Aurora', timezone: 'Asia/Seoul', cutoff_at: '2026-12-26T05:00:43Z' };
    const reply = deskEvent({ content: { text: lead }, artifacts: [{ ...card, voyage_linked: true, voyage }] });
    const hold = { ...voyage, artifact_type: 'voyage_coverage' as const, artifact_id: crypto.randomUUID(),
      watch_id: crypto.randomUUID(), coverage_hold_id: crypto.randomUUID(), revision: 2,
      quantity_mt: '500', port: terms.planned_port };
    const review = deskEvent({ seq: 3, id: 'hold', artifacts: [hold], content: { text: 'What remains open?' } });
    const actions = deskActions({ prepareReviewBid: vi.fn(async () => true) });
    const view = (after: DeskEvent) => <DeskActionsProvider value={actions}>
      <PriceQuestionContext.Provider value={vi.fn()}>
        <DeskFeed threadId="thread-1" events={[reply, after]} role="BUYER" sending={false} />
      </PriceQuestionContext.Provider>
    </DeskActionsProvider>;
    const { rerender } = render(view({ ...review, turn_state: 'running' }));
    for (const other of [{ port: 'Shanghai' }, { vessel: 'Nova' }, { timezone: 'UTC' },
      { cutoff_at: '2026-12-26T05:00:44Z' }]) {
      rerender(view({ ...review, artifacts: [{ ...hold, ...other }] }));
      expect(screen.getByText(lead).closest('details')).toBeNull();
      expect(screen.getByTestId('port-fuel-offers')).toBeTruthy();
    }
    const balance = { ...hold, artifact_type: 'voyage_balance' as const, fuel_needed_mt: '300', swap_open_mt: '500' };
    for (const update of [review, { ...review, artifacts: [balance] }]) {
      rerender(view(update));
      const section = screen.getByTestId('artifact-port-comparison');
      const details = screen.getByText(lead).closest('details')!;
      expect(details.open).toBe(false);
      expect(details.querySelector('summary')!.textContent).toContain(lang === 'zh' ? '500 公吨' : '500 MT');
      expect(details.querySelectorAll('li')).toHaveLength(2);
      expect(screen.queryByTestId('port-fuel-offers')).toBeNull();
      expect(section.querySelector('button')).toBeNull();
    }
    expect(actions.sendText).not.toHaveBeenCalled();
  });

  it.each(['en', 'zh'])('shows the two fuel asks apart from the ceiling and ages their comparison on resume (%s)', async lang => {
    await i18n.changeLanguage(lang);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(evidence.as_of));
    show({ override: { content: {} } });
    const prices = screen.getByTestId('port-fuel-offers');
    expect(prices.closest('details')).toBeNull();
    expect(prices.textContent).toContain(lang === 'zh' ? 'Busan 每公吨 $2,060' : 'Busan $2,060/MT');
    expect(prices.textContent).toContain(lang === 'zh' ? 'Shanghai 每公吨 $2,020' : 'Shanghai $2,020/MT');
    expect(prices.textContent).not.toMatch(/1,996|2,080|2,045|00:13:00/);
    expect(prices.textContent).toContain(lang === 'zh' ? '比价有效至 00:06:00 UTC' : 'comparison valid until 00:06:00 UTC');
    clock.mockReturnValue(Date.parse(planned.expires_at));
    fireEvent(window, new Event('pageshow'));
    expect(prices.textContent).toContain(lang === 'zh' ? '比价已过期' : 'comparison out of date');
    expect(prices.textContent).not.toContain('00:06:00');
    expect(prices.textContent).toContain('$2,020');
    expect(screen.getByRole('button', { name: i18n.t('desk:portComparison.recheck') })).toBeTruthy();
  });

  it.each(['en', 'zh'])('keeps the previous %s evidence and standalone action inside the same disclosure', async language => {
    await i18n.changeLanguage(language);
    const first = deskEvent({ content: { text: lead }, artifacts: [{ ...card, voyage_linked: true }] });
    const question = deskEvent({ seq: 2, id: 'next', kind: 'user_text', content: { text: 'Recheck.' } });
    const next = deskEvent({ seq: 3, id: 'next-answer', content: { text: 'No full-size offer.' },
      artifacts: [{ ...card, artifact_id: crypto.randomUUID(),
        comparison: { ...evidence, alternate: null, result: null, terms: { ...terms, extra_hours: '30' } } }] });
    const change = vi.fn();
    const actions = deskActions({ prepareReviewBid: vi.fn(async () => true) });
    const view = (...events: DeskEvent[]) => <DeskActionsProvider value={actions}>
      <PriceQuestionContext.Provider value={change}>
        <DeskFeed threadId="thread-1" events={events} role="BUYER" sending={false} />
      </PriceQuestionContext.Provider>
    </DeskActionsProvider>;
    const { rerender } = render(view(first));
    const disclosure = screen.getByTestId('artifact-port-comparison').querySelector('details')!;
    const standalone = i18n.t('desk:portComparison.standalone');
    const folded = i18n.t('desk:portComparison.earlier');
    fireEvent.click(disclosure.querySelector('summary')!);
    rerender(view(first, question));
    expect(screen.getByText(standalone).closest('details')).toBeNull();
    expect(screen.queryByText(folded)).toBeNull();
    rerender(view(first, question, next));
    const [earlier, latest] = screen.getAllByTestId('artifact-port-comparison');
    expect(screen.queryByTestId('port-fuel-offers')).toBeNull();
    expect(screen.getByText(lead)).toBeTruthy();
    expect(earlier.querySelector('details')).toBe(disclosure);
    expect(disclosure.open).toBe(true);
    expect(disclosure.querySelector('summary')!.textContent).toContain(folded);
    expect(disclosure.querySelector('summary')!.textContent).toContain('500');
    expect(disclosure.querySelectorAll('li')).toHaveLength(2);
    const oldAction = screen.getByText(standalone);
    expect(oldAction.closest('details')).toBe(disclosure);
    expect(oldAction.compareDocumentPosition(disclosure.querySelector('ul')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(earlier.querySelector('p')!.closest('details')).toBe(disclosure);
    expect(latest.querySelector('p')!.closest('details')).toBeNull();
    expect(latest.querySelector('button')!.closest('details')).toBeNull();
    fireEvent.click(oldAction);
    expect(change).toHaveBeenCalledTimes(1);
    expect(change.mock.calls[0][0]).toContain('12');
    expect(change.mock.calls[0][0]).not.toMatch(/30 hours|30 小时|2,?060|2,?020/);
    expect(actions.sendText).not.toHaveBeenCalled();
    expect(actions.prepareReviewBid).not.toHaveBeenCalled();
    fireEvent.click(disclosure.querySelector('summary')!);
    expect(disclosure.open).toBe(false);
    rerender(view(first, question, { ...next, content: { stopped: 'interrupted' } }));
    expect(screen.queryByText(folded)).toBeNull();
    expect(screen.getByText(standalone).closest('details')).toBeNull();
  });

  it('leaves the checked lead to the conversation and keeps two quotes and the detour behind one summary', () => {
    const { prefill, actions } = show();
    expect(screen.getAllByText(lead)).toHaveLength(1);
    expect(screen.queryByText('Busan costs $7,000 less.')).toBeNull();
    const section = screen.getByTestId('artifact-port-comparison');
    expect(section.textContent).toContain('500 MT Bio Methanol');
    expect(section.textContent).toContain('Excludes compliance costs');
    const details = section.querySelector('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(screen.getByText('Quotes and costs'));
    expect(details.open).toBe(true);
    expect(details.querySelectorAll('li')).toHaveLength(2);
    for (const word of ['2026-12-26 00:05:00 UTC', '700 MT offered', '$2,060/MT', '$2,020/MT', '$1,040,000 total',
      '$1,047,000 total', '12 h at $1,000/h', '$12,000', '$24,500', '2026-12-25 23:58:00', '00:13:00 UTC']) {
      expect(details.textContent).toContain(word);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Recheck both ports' }));
    expect(prefill).toHaveBeenCalledTimes(1);
    const prompt = prefill.mock.calls[0][0];
    for (const term of ['500 MT of Bio Methanol', '$20/MT in Busan', '$25/MT in Shanghai', '$9000 for fuel',
      '$3500 in port fees', '12 hours at $1000/hour', 'at least $5000']) expect(prompt).toContain(term);
    expect(prompt).not.toMatch(/2,?060|2,?020|1,?996|7,?000|bid|place/i);
    expect(actions.sendText).not.toHaveBeenCalled();
    expect(actions.prepareReviewBid).not.toHaveBeenCalled();
  });

  it('uses a localized fallback only for a structured-only reply and preserves Chinese terms in the editor', async () => {
    await i18n.changeLanguage('zh');
    const { prefill } = show({ override: { content: {} } });
    expect(screen.getByText(/Busan 便宜 \$7,000/).textContent).toContain('$1,996.00');
    fireEvent.click(screen.getByRole('button', { name: '重查两港报价' }));
    const prompt = prefill.mock.calls[0][0];
    for (const text of ['500 公吨', 'Busan 每公吨另加 20 美元', 'Shanghai 每公吨另加 25 美元',
      '燃料费共 9000 美元', '港杂费共 3500 美元', '12 小时，每小时 1000 美元', '至少 5000 美元']) {
      expect(prompt).toContain(text);
    }
  });

  it('keeps a missing port explicit without a fabricated winner or target price', () => {
    show({ comparison: { ...evidence, alternate: null, result: null }, override: { content: {} } });
    expect(screen.getByText(/full amount in Shanghai/)).toBeTruthy();
    expect(screen.getByTestId('artifact-port-comparison').textContent).not.toMatch(/cheaper|less|1,996/);
    expect(screen.getByRole('button', { name: 'Recheck both ports' })).toBeTruthy();
  });

  it('explains that a tie needs a lower price and does not add a buyer floor to the next question', () => {
    const { prefill } = show({ override: { content: {} }, comparison: {
      ...evidence, terms: { ...terms, min_net_savings_usd: null },
      alternate: { ...alternate, ask_usd_per_mt: '2006' },
      result: { ...result, alternate_delivered_usd_per_mt: '2031', alternate_total_usd: '1040000',
        net_savings_usd: '0', max_alternate_ask_usd_per_mt: '2005.99' },
    } });
    expect(screen.getByText(/cost the same/).textContent).toContain('$2,005.99/MT or less');
    fireEvent.click(screen.getByRole('button', { name: 'Recheck both ports' }));
    expect(prefill.mock.calls[0][0]).toContain('Would the detour save money overall?');
    expect(prefill.mock.calls[0][0]).not.toMatch(/2,?005|2,?006|at least/);
  });

  it('keeps a checked voice result readable with no action when the call owns the composer', () => {
    show({ override: { mode: 'call', content: {} }, canEdit: false, canBuy: false, comparison: {
      ...evidence, alternate: { ...alternate, ask_usd_per_mt: '1996' },
      result: { ...result, alternate_delivered_usd_per_mt: '2021', alternate_total_usd: '1035000',
        net_savings_usd: '5000', meets_target: true },
    } });
    expect(screen.getByText(/Shanghai costs \$5,000 less/).textContent).toContain('$1,996.00');
    expect(screen.queryByRole('button', { name: 'Recheck both ports' })).toBeNull();
  });

  it.each([
    { role: 'SUPPLIER' as const }, { override: { thread_id: 'other' } },
    { override: { mode: 'proactive' as const } }, { override: { kind: 'system_event' as const } },
  ])('does not show a buyer quote in the wrong context %j', input => {
    show(input);
    expect(screen.queryByTestId('artifact-port-comparison')).toBeNull();
  });

  it.each([
    { canBuy: false }, { canEdit: false }, { override: { content: { text: lead, stopped: 'interrupted' } } },
    { override: { mode: 'call' as const, content: { text: lead, guard: { replaced: true } } } },
  ])('keeps the source readable when rechecks are unavailable %j', input => {
    show(input);
    expect(screen.getByTestId('artifact-port-comparison')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Recheck both ports' })).toBeNull();
  });
});
