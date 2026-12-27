import React, { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import type { HedgeCheckArtifact } from '../../api/deskTypes';
import { hedgeScenario, validQuote } from '../../api/hedgeCheck';
import { hedgeReplyUntil } from '../../api/hedgeReply';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { compareDecimals, formatDecimal, formatUsdDecimal, formatUsdDifference, sumDecimals } from '../../format';
import { PriceQuestionContext } from '../DeskPriceCheck';
import { PriceDraftContext } from '../PriceDraftComparison';
import { useOpenVoyage } from '../DeskActionsContext';
import { secondaryButtonClass, TermList } from './cardParts';
import { MarketQuestion } from './MarketQuestion';
import './HedgeCheckCard.css';

type Result = Pick<HedgeCheckArtifact, 'spread_usd_per_mt' | 'effective_usd_per_mt' | 'target_met'>;

function Totals({ result, terms }: { result: Result; terms: HedgeCheckArtifact }) {
  const { t } = useTranslation('desk');
  const target = terms.target_usd_per_mt;
  const status = terms.target_comparator === 'lt'
    ? result.target_met ? 'hedge.below' : 'hedge.mustBeBelow'
    : result.target_met ? 'hedge.within' : 'hedge.above';
  return (
    <>
      <dl className="desk-hedge-totals" data-within-target={result.target_met ?? undefined}>
        <div><dt>{t('hedge.spread')}</dt><dd>{formatUsdDecimal(result.spread_usd_per_mt)}</dd></div>
        <div><dt>{t('hedge.effective')}</dt><dd>{formatUsdDecimal(result.effective_usd_per_mt)}</dd></div>
      </dl>
      {target !== null && (
        <p className="desk-hedge-target">{t(status, { target: formatUsdDecimal(target) })}</p>
      )}
    </>
  );
}

const quoteFields = [
  ['physical_ask_usd_per_mt', 'physical', false],
  ['exit_bid_usd_per_mt', 'exit', false],
  ['delivery_usd_per_mt', 'delivery', true],
  ['other_costs_usd_per_mt', 'other', true],
] as const;

// A preview is never a turn. The saved answer stays unmodified, and
// closing or leaving the preview discards every local input.
function Preview({ artifact, close }: { artifact: HedgeCheckArtifact; close: () => void }) {
  const { t } = useTranslation('desk');
  const [quotes, setQuotes] = useState(() => Object.fromEntries(quoteFields.map(([key]) => [key, artifact[key]])));
  const result = hedgeScenario({ ...artifact, ...quotes });
  return (
    <fieldset className="desk-hedge-preview">
      <legend className="mb-2 font-semibold">{t('hedge.preview')}</legend>
      <div className="desk-hedge-inputs">
        {quoteFields.map(([key, label, allowZero], index) => (
          <label key={key}>
            {t('hedge.' + label)}
            <input type="text" inputMode="decimal" autoComplete="off" autoFocus={index === 0}
              value={quotes[key]} aria-invalid={!validQuote(quotes[key], allowZero)}
              onChange={event => {
                const value = event.target.value;
                setQuotes(current => ({ ...current, [key]: value }));
              }} />
          </label>
        ))}
      </div>
      <div role="status" aria-atomic="true" className="my-2">
        {result ? <Totals result={result} terms={artifact} /> : t('hedge.invalid')}
      </div>
      <button type="button" className={secondaryButtonClass} onClick={close}>{t('hedge.done')}</button>
    </fieldset>
  );
}

function swapBidBoundary(artifact: HedgeCheckArtifact) {
  const target = artifact.target_usd_per_mt;
  if (target === null) return null;
  const bid = sumDecimals([
    artifact.delivered_usd_per_mt, artifact.other_costs_usd_per_mt,
    target.startsWith('-') ? target.slice(1) : '-' + target,
  ]);
  return bid && compareDecimals(bid, '0') === 1 ? bid : null;
}

export function HedgeCheckCard({ artifact }: { artifact: HedgeCheckArtifact }) {
  const { t } = useTranslation('desk');
  const openVoyage = useOpenVoyage();
  const suggest = React.useContext(PriceQuestionContext);
  // Never copy numbers out of an old, forwarded or market-sourced
  // calculation into a new buyer message. Its private preview stays local.
  const source = React.useContext(PriceDraftContext);
  const until = source?.role === 'BUYER' && !source.voice?.length
    && source.events.at(-1)?.artifacts[0]?.artifact_id === artifact.artifact_id
    ? hedgeReplyUntil(source.events, source.threadId) : undefined;
  const expired = useDeadlinePassed(until);
  const boundary = swapBidBoundary(artifact);
  const strict = artifact.target_comparator === 'lt';
  const book = artifact.physical_book;
  const [editing, setEditing] = useState(false);
  const edit = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const target = artifact.target_usd_per_mt === null ? '' : ' ' + t(
    strict ? 'marketChat.targetBelow' : 'marketChat.target', { target: artifact.target_usd_per_mt });
  const scenario = t('marketChat.scenario', {
    quantity: artifact.quantity_mt, entry: artifact.entry_usd_per_mt, ask: artifact.physical_ask_usd_per_mt,
    delivery: artifact.delivery_usd_per_mt, other: artifact.other_costs_usd_per_mt, bid: artifact.exit_bid_usd_per_mt,
  }) + target;
  useLayoutEffect(() => {
    if (!editing && restoreFocus.current) {
      const details = edit.current?.closest('details');
      if (details) details.open = true;
      edit.current?.focus();
      restoreFocus.current = false;
    }
  }, [editing]);
  return (
    <section className="desk-hedge" data-testid="artifact-hedge-check">
      <h3 className="sr-only">{t('hedge.title')}</h3>
      {editing ? (
        <Preview artifact={artifact} close={() => {
          restoreFocus.current = true;
          setEditing(false);
        }} />
      ) : (
        <>
          <Totals result={artifact} terms={artifact} />
          <div className="desk-hedge-actions">
            <details>
              <summary>{t('hedge.math')}</summary>
              <p>{t('hedge.size', { quantity: formatDecimal(artifact.quantity_mt) })}</p>
              {book && (
                <p className="my-2">
                  {t('hedge.book', { point: book.delivery_point, window: book.availability_window })} ·{' '}
                  <time dateTime={book.observed_at}>{book.observed_at.slice(0, 19).replace('T', ' ')} UTC</time>
                </p>
              )}
              <TermList terms={[
                ...(book ? [
                  { label: t('hedge.product'), value: formatMarketProduct(book.market_product) },
                  { label: t('hedge.available'), value: t('hedge.volume', { quantity: formatDecimal(book.available_mt) }) },
                ] : []),
                { label: t('hedge.physical'), value: formatUsdDecimal(artifact.physical_ask_usd_per_mt) },
                { label: t('hedge.delivery'), value: formatUsdDecimal(artifact.delivery_usd_per_mt) },
                { label: t('hedge.delivered'), value: formatUsdDecimal(artifact.delivered_usd_per_mt) },
                { label: t('hedge.other'), value: formatUsdDecimal(artifact.other_costs_usd_per_mt) },
                { label: t('hedge.entry'), value: formatUsdDecimal(artifact.entry_usd_per_mt) },
                { label: t(book ? 'hedge.suppliedBid' : 'hedge.exit'), value: formatUsdDecimal(artifact.exit_bid_usd_per_mt) },
                ...(boundary ? [{ label: t(strict ? 'hedge.bidAbove' : 'hedge.minimumBid'), value: formatUsdDecimal(boundary) }] : []),
                { label: t('hedge.gain'), value: formatUsdDifference(artifact.swap_gain_usd_per_mt) },
              ]} />
              <p className="my-2 text-xs">{t('hedge.how')}</p>
              <div className="flex flex-wrap justify-between gap-2">
                <button ref={edit} type="button" onClick={() => setEditing(true)}>{t('hedge.edit')}</button>
                {until !== undefined && !expired && <MarketQuestion label={t('marketChat.quotes')} question={scenario} />}
              </div>
            </details>
            {openVoyage && suggest && (
              <button type="button" data-testid="voyage-from-hedge" onClick={() => suggest(t('voyages.askReminder', {
                quantity: artifact.quantity_mt, entry: artifact.entry_usd_per_mt,
              }) + (strict ? target : '') + ' ')}>
                {t('voyages.fromHedge')}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
