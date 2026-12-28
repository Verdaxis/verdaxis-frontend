import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { deskEvent, executionReceipt } from '../../__tests__/fixtures';
import type { DeskEvent } from '../../api/deskTypes';
import { DeskFeed } from '../DeskFeed';
import { ReceiptRuleContext } from '../artifacts/ExecutionReceiptCard';

const bid = executionReceipt({
  order_id: '4579cf91-7de9-4089-8002-0723c7fcf896', availability_window: 'SPOT',
  quantity_mt: '1250.75', price_usd_per_mt: '748.00',
});
const bidText = 'Your mandate placed a BID order: 1250.75 t of B30 at Singapore, 748.00 USD/t.';
const ask = executionReceipt({
  ...bid, side: 'ASK', executed_via: 'supplier_quote_rule', market_product: 'E_METHANOL',
  mandate_id: '31c81f76-c405-42b1-b738-28fc91442050',
});
const askText = 'Your mandate placed a ASK order: 1250.75 t of E_METHANOL at Singapore, 748.00 USD/t.';

function feed(text: string, overrides: Partial<DeskEvent> = {}) {
  const row = deskEvent({ kind: 'system_event', mode: 'proactive', content: { text }, artifacts: [bid], ...overrides });
  return <DeskFeed events={[row]} sending={false} />;
}

describe.each(['en', 'zh'])('Automatic receipts in %s', language => {
  const zh = language === 'zh';
  beforeAll(async () => {
    await i18n.changeLanguage(language);
    await loadNamespace('desk');
  });

  it('shows the exact limit and quantity once, including on receipts without a linked rule', () => {
    render(feed(bidText));
    expect(screen.queryByText(bidText)).toBeNull();
    const receipt = within(screen.getByTestId('artifact-execution-receipt'));
    expect(receipt.getByRole('heading', { name: zh ? '买方授权已提交买单' : 'Buyer mandate placed a bid' })).toBeTruthy();
    expect(receipt.getByText(zh ? 'B30 · Singapore · 现货' : 'B30 · Singapore · Spot')).toBeTruthy();
    expect(receipt.getByText(zh ? '数量' : 'Quantity').nextSibling?.textContent).toBe(zh ? '1,250.75 公吨' : '1,250.75 MT');
    expect(receipt.getByText(zh ? '限价' : 'Limit price').nextSibling?.textContent).toBe(zh ? '$748.00/公吨' : '$748.00/MT');
    const details = receipt.getByText(bid.order_id).closest('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(receipt.getByText(i18n.t('desk:receipt.orderId')));
    expect(details.open).toBe(true);
    expect(receipt.queryByRole('button')).toBeNull();
  });

  it('retains the exact quote rule link and localized market for an offer', () => {
    const open = vi.fn();
    render(<ReceiptRuleContext.Provider value={open}>{feed(askText, { artifacts: [ask] })}</ReceiptRuleContext.Provider>);
    expect(screen.queryByText(askText)).toBeNull();
    expect(screen.getByRole('heading', { name: zh ? '报价规则已提交卖单' : 'Quote rule placed an offer' })).toBeTruthy();
    expect(screen.getByText(zh ? 'e-Methanol · Singapore · 现货' : 'e-Methanol · Singapore · Spot')).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: zh ? '查看报价规则' : 'View quote rule' }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: ask.mandate_id, kind: ask.executed_via }));
  });

  it('dates the receipt once using local time without treating it as the placement instant', () => {
    const row = (created_at: string) => <DeskFeed events={[
      deskEvent({ id: 'earlier', created_at: '2026-12-28T00:00:00Z' }),
      deskEvent({ kind: 'system_event', mode: 'proactive', content: { text: bidText }, artifacts: [bid], created_at }),
    ]} sending={false} />;
    const instant = '2026-12-31T23:59:00.123456+00:00';
    const { rerender } = render(row(instant));
    const card = screen.getByTestId('artifact-execution-receipt');
    const time = card.querySelector('time')!;
    expect(time.dateTime).toBe(instant);
    const local = new Date(instant).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
    expect(time.textContent).toBe(zh ? '回执时间 ' + local : 'Receipt · ' + local);
    expect(document.querySelectorAll('time')).toHaveLength(2);
    for (const invalid of ['0', 'not-a-date', '2026-02-30T00:00:00Z']) {
      rerender(row(invalid));
      expect(document.querySelector('time')).toBeNull();
    }
  });

  it('keeps corrections, small differences, errors, unrelated messages and verification details', () => {
    const { rerender } = render(feed(bidText));
    for (const text of [
      bidText + ' Recovered after a timeout.', bidText.replace('748.00', '748.01'),
      bidText.replace('748.00', '748'), bidText.replace('1250.75', '1250.7'),
      bidText.replace('Singapore', 'Rotterdam'), 'Order submission failed.',
    ]) {
      rerender(feed(text));
      expect(screen.getByText(text)).toBeTruthy();
      expect(screen.getByText(bid.order_id)).toBeTruthy();
    }
    const unknown = bidText.replace('B30', 'BIO_LNG');
    rerender(feed(unknown, { artifacts: [{ ...bid, market_product: 'BIO_LNG' }] }));
    expect(screen.getByText(unknown)).toBeTruthy();
    for (const override of [
      { mode: 'type' }, { artifacts: [] }, { artifacts: [bid, { ...ask, artifact_id: 'second' }] },
      { artifacts: [{ ...bid, executed_via: 'human_confirm' }] },
      { artifacts: [{ ...bid, executed_via: 'supplier_quote_rule' }] },
      { artifacts: [{ ...bid, availability_window: '2027-02' }] },
      { artifacts: [{ ...bid, reconciled: true, executed_via: 'passkey_confirm' }] },
    ] satisfies Partial<DeskEvent>[]) {
      rerender(feed(bidText, override));
      expect(screen.getByText(bidText)).toBeTruthy();
    }
    expect(screen.getByText(i18n.t('desk:receipt.linked'))).toBeTruthy();
    expect(screen.getByText(i18n.t('desk:receipt.linkedPasskey'))).toBeTruthy();
  });
});
