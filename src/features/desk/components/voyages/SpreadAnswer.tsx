import React from 'react';
import { useTranslation } from 'react-i18next';
import { hedgeScenario, validQuote } from '../../api/hedgeCheck';
import { validDeliveryTotal, type BookReference, type MonitorPair, type MonitorTerms, type SpreadQuestion } from '../../api/spreadMonitor';
import { compactMoney, compareDecimals, formatUsdDecimal, multiplyDecimals, sumDecimals } from '../../format';
import { MovementText } from './SpreadMovement';
import { bookingLabel } from './bookingTime';
import type { PriceChange } from './watchReading';

function amount(value: string) {
  return formatUsdDecimal(compactMoney(value));
}

const negate = (value: string) => value.startsWith('-') ? value.slice(1) : '-' + value;

// A supplier limit is independent of the current offer and swap entry.
// Other costs already include brokerage. Delivery belongs in the delivered
// price, so subtract it only for the separate fuel-only comparison.
export function OfferLimit({ data, prices }: { data: MonitorTerms; prices: BookReference }) {
  const { t } = useTranslation('desk');
  const rate = (value: string) => t('voyages.perTonne', { amount: amount(value) });
  const delivered = sumDecimals([prices.exit_bid_usd_per_mt, data.target_usd_per_mt,
    negate(prices.other_costs_usd_per_mt)]);
  if (!delivered) return null;
  const delivery = prices.delivery_usd_per_mt;
  const fuel = sumDecimals([delivered, negate(delivery)]);
  if (!fuel) return null;
  const strict = data.comparator === 'lt';
  const terms = { delivered: rate(delivered), delivery: rate(delivery), fuel: rate(fuel) };
  let text = t('spreadAnswer.noOfferPrice');
  if (compareDecimals(delivered, '0') === 1) {
    text = t(strict ? 'spreadAnswer.deliveredBelow' : 'spreadAnswer.deliveredUpTo', terms);
    if (compareDecimals(delivery, '0') === 1) {
      const fuelText = compareDecimals(fuel, '0') === 1
        ? t(strict ? 'spreadAnswer.fuelBelow' : 'spreadAnswer.fuelUpTo', terms)
        : t('spreadAnswer.noFuelPrice');
      text = t('spreadAnswer.combinedOffer', { delivered: text, fuel: fuelText });
    }
  }
  return <p data-testid="monitor-answer">{text}</p>;
}

// Test the buyer’s price against the existing bid and fees. An approved
// book reference suffices because this calculation replaces the fuel ask.
export function SupplierOffer({ data, prices, question }: {
  data: MonitorTerms;
  prices: BookReference;
  question: Extract<SpreadQuestion, { kind: 'supplier_offer' }>;
}) {
  const { t } = useTranslation('desk');
  if (question.basis !== 'delivered' && question.basis !== 'before_delivery') return null;
  const delivered = question.basis === 'delivered';
  const calculation = hedgeScenario({
    entry_usd_per_mt: data.entry_usd_per_mt, target_usd_per_mt: data.target_usd_per_mt,
    physical_ask_usd_per_mt: question.usd_per_mt, exit_bid_usd_per_mt: prices.exit_bid_usd_per_mt,
    delivery_usd_per_mt: delivered ? '0' : prices.delivery_usd_per_mt,
    // The monitor has already combined other costs and broker fees.
    other_costs_usd_per_mt: prices.other_costs_usd_per_mt,
  });
  if (!calculation) return null;
  const total = multiplyDecimals(calculation.effective_usd_per_mt, data.quantity_mt);
  const position = compareDecimals(calculation.spread_usd_per_mt, data.target_usd_per_mt);
  if (!total || position === null) return null;
  const decision = position < 0 ? 'supplierYes' : position > 0 ? 'supplierNo'
    : data.comparator === 'lt' ? 'supplierStrict' : 'supplierExact';
  const rate = (value: string) => t('voyages.perTonne', { amount: amount(value) });
  return <>
    <p data-testid="monitor-answer">{t('spreadAnswer.' + decision, {
      spread: rate(calculation.spread_usd_per_mt), total: amount(total),
    })}</p>
    <small data-testid="monitor-offer-basis">{t(delivered ? 'spreadAnswer.supplierDelivered' : 'spreadAnswer.supplierBefore', {
      offer: rate(question.usd_per_mt), delivery: rate(prices.delivery_usd_per_mt),
      other: rate(prices.other_costs_usd_per_mt),
      bid: t(data.mode === 'book' ? 'spreadAnswer.supplierAssumedBid' : 'spreadAnswer.supplierFirmBid', {
        rate: rate(prices.exit_bid_usd_per_mt),
      }),
    })}</small>
  </>;
}

// Only the current validated pair is used. Positive room means a higher
// delivery cost or a lower exit bid could still meet the buyer's target.
export function SpreadAnswer({ data, question, movement }: {
  data: MonitorTerms & MonitorPair; question: SpreadQuestion; movement?: PriceChange;
}) {
  const { t, i18n } = useTranslation('desk');
  const rate = (value: string) => t('voyages.perTonne', { amount: amount(value) });
  const reply = (text: string) => <p data-testid="monitor-answer">{text}</p>;
  const strict = data.comparator === 'lt';
  const target = data.target_usd_per_mt;
  const spread = data.spread_usd_per_mt;

  if (question.kind === 'supplier_offer') return <SupplierOffer data={data} prices={data} question={question} />;
  if (question.kind === 'offer') return <OfferLimit data={data} prices={data} />;

  if (question.kind === 'movement') {
    if (movement === undefined) return reply(t('spreadAnswer.noComparison'));
    if (movement === null) return reply(t('spreadAnswer.noChange'));
    const delta = movement.change.spread;
    const direction = compareDecimals(delta, '0');
    const message = direction === 0 ? t('spreadAnswer.offset')
      : t(direction === -1 ? 'spreadAnswer.fell' : 'spreadAnswer.rose', { rate: rate(delta.replace(/^-/, '')) });
    return <>
      {reply(message)}
      <MovementText change={movement.change} book={data.mode === 'book'}
        since={movement.since && bookingLabel(movement.since, data.timezone, i18n.language, true, true)} />
    </>;
  }

  if (question.kind === 'delivery_increase') {
    if (!validQuote(question.usd_per_mt)) return null;
    const increased = sumDecimals([spread, question.usd_per_mt]);
    const total = multiplyDecimals(question.usd_per_mt, data.quantity_mt);
    if (!increased || !total) return null;
    const position = compareDecimals(increased, target);
    if (position === null) return null;
    const outcome = position < 0 || (position === 0 && !strict) ? 'meets'
      : position === 0 ? 'hits' : 'misses';
    return reply(t('spreadAnswer.increase', { rate: rate(question.usd_per_mt), total: amount(total) })
      + ' ' + t('spreadAnswer.' + outcome, { spread: rate(increased) }));
  }

  const room = sumDecimals([target, negate(spread)]);
  if (!room) return null;
  if (question.kind === 'delivery_total_increase') {
    // Compare whole-stem dollars directly. A $1 increase over 3 MT has
    // no exact decimal rate, even though the cost and target gap are exact.
    if (!validDeliveryTotal(question.usd_total)) return null;
    const allowance = multiplyDecimals(room, data.quantity_mt);
    const hedged = sumDecimals([data.effective_total_usd, question.usd_total]);
    if (!allowance || !hedged) return null;
    const remaining = sumDecimals([allowance, negate(question.usd_total)]);
    if (!remaining) return null;
    const outcome = compareDecimals(remaining, '0') === 0
      ? t(strict ? 'spreadAnswer.totalHits' : 'spreadAnswer.totalMeets')
      : t(remaining.startsWith('-') ? 'spreadAnswer.totalAbove' : 'spreadAnswer.totalBelow', {
        gap: amount(remaining.replace(/^-/, '')),
      });
    return reply(t('spreadAnswer.totalIncrease', {
      increase: amount(question.usd_total), total: amount(hedged), outcome,
    }));
  }
  if (question.kind === 'bid') {
    // The signed spread already includes every charge, including broker fees.
    const boundary = sumDecimals([data.exit_bid_usd_per_mt, negate(room)]);
    if (!boundary) return null;
    return reply(compareDecimals(boundary, '0') === 1
      ? t(strict ? 'spreadAnswer.bidAbove' : 'spreadAnswer.bidMinimum', { bid: rate(boundary) })
      : t('spreadAnswer.anyBid'));
  }

  const gap = room.replace(/^-/, '');
  const total = multiplyDecimals(gap, data.quantity_mt);
  if (!total) return null;
  const values = { rate: rate(gap), total: amount(total) };
  const atLimit = compareDecimals(gap, '0') === 0;
  const outside = room.startsWith('-');

  if (question.kind === 'margin') {
    if (atLimit) return reply(t(strict ? 'spreadAnswer.exactMiss' : 'spreadAnswer.exactMet', { spread: rate(spread) }));
    return reply(t(outside ? 'spreadAnswer.above' : 'spreadAnswer.below', values));
  }

  if (atLimit && !strict) return reply(t('spreadAnswer.noRoom'));
  if (!outside && !atLimit) return reply(t(strict ? 'spreadAnswer.riseBelow' : 'spreadAnswer.riseUpTo', values));

  // Delivery cannot fall below zero. A cut exactly equal to today's charge
  // only works if equality is allowed.
  const available = compareDecimals(data.delivery_usd_per_mt, gap);
  if (available === null) return null;
  if (available < 0 || (available === 0 && strict)) return reply(t('spreadAnswer.freeMiss'));
  if (available === 0) return reply(t('spreadAnswer.freeOnly', values));
  if (atLimit) return reply(t('spreadAnswer.needDrop'));
  return reply(t(strict ? 'spreadAnswer.dropMore' : 'spreadAnswer.dropAtLeast', values));
}
