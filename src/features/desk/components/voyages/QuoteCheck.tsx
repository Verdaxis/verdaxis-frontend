import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAuthGeneration } from '../../../../services/authToken';
import { validQuote } from '../../api/hedgeCheck';
import { DeskApiError } from '../../api/deskTransport';
import { matchesVoyageReview, voyagesApi, type VoyageReview, type HedgedVoyageWatch } from '../../api/voyages';
import { compareDecimals, formatDecimal, formatUsdDecimal } from '../../format';
import { Field } from './VoyageFields';
import { DeliveryLimit } from './DeliveryLimit';

const fields = ['physical_ask_usd_per_mt', 'exit_bid_usd_per_mt', 'delivery_usd_per_mt', 'other_costs_usd_per_mt'] as const;

export function QuoteCheck({ watch, owner, onStale }: { watch: HedgedVoyageWatch; owner: number; onStale: () => void }) {
  const { t } = useTranslation('desk', { keyPrefix: 'voyages' });
  const [quote, setQuote] = useState({
    physical_ask_usd_per_mt: '', exit_bid_usd_per_mt: '', delivery_usd_per_mt: '', other_costs_usd_per_mt: '',
  });
  const [result, setResult] = useState<VoyageReview>();
  const [attempted, setAttempted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const valid = fields.map((field, i) => validQuote(quote[field], i >= 2));
  function change(field: typeof fields[number], value: string) {
    // Even when transport cannot cancel, never show an earlier calculation
    // against a newly edited set of prices.
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setFailed(false);
    setResult(undefined);
    setQuote({ ...quote, [field]: value });
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (owner !== getAuthGeneration()) return;
    setAttempted(true);
    if (!valid.every(Boolean) || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailed(false);
    setResult(undefined);
    const input = { ...quote, expected_revision: watch.revision };
    try {
      const answer = await voyagesApi.review(watch.watch_id, input, controller.signal);
      if (controller.signal.aborted || owner !== getAuthGeneration()) return;
      if (matchesVoyageReview(watch, input, answer)) setResult(answer);
      else setFailed(true);
    } catch (error) {
      if (controller.signal.aborted || owner !== getAuthGeneration()) return;
      if (error instanceof DeskApiError && [404, 409].includes(error.status)) onStale();
      else setFailed(true);
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  const perTonne = (value: string) => t('perTonne', { amount: formatUsdDecimal(value) });
  return (
    <form onSubmit={submit} className="voyage-flow" autoComplete="off">
      <small>{watch.vessel} · {watch.port} · {watch.product}<br />{watch.delivery_window} · {watch.hedge_period}</small>
      <h3>{t('quotePrompt', { quantity: formatDecimal(watch.quantity_mt) })}</h3>
      <p>{t('quoteHint')}</p>
      <div className="voyage-pair">
        {fields.map((field, i) => (
          <Field key={field} name={field} value={quote[field]} decimal onChange={v => change(field, v)}
            error={attempted && !valid[i] ? i >= 2 ? 'costError' : 'amountError' : undefined} />
        ))}
      </div>
      <button className="voyage-primary" type="submit" data-testid="voyage-review" disabled={busy}>
        {t(busy ? 'calculating' : 'check')}
      </button>
      {failed && <p role="alert">{t('quoteError')}</p>}
      {result && (
        <section role="status" aria-atomic="true" tabIndex={-1} data-testid="voyage-result"
          data-met={result.target_met} className="voyage-result"
          ref={el => { if (el) el.scrollIntoView?.({ block: 'nearest' }); }}>
          <strong>{perTonne(result.spread_usd_per_mt)}</strong>
          <p>{watch.comparator === 'lt' && compareDecimals(result.spread_usd_per_mt, watch.target_usd_per_mt) === 0
            ? t('strictEquality', { target: perTonne(watch.target_usd_per_mt) })
            : <>{t(result.target_met ? 'inside' : 'outside')} · {t(watch.comparator)} {perTonne(watch.target_usd_per_mt)}</>}</p>
          <p>{t('hedged', { cost: perTonne(result.effective_usd_per_mt) })}</p>
          <p>{compareDecimals(result.required_bid_usd_per_mt, '0') === 1
            ? t(watch.comparator === 'lt' ? 'bidAbove' : 'bidAtLeast', { bid: perTonne(result.required_bid_usd_per_mt) })
            : t('anyBid')}</p>
          <details>
            <summary>{t('breakdown')}</summary>
            <DeliveryLimit watch={watch} quote={quote} />
            <dl>
              {fields.map(field => <div key={field}><dt>{t(field)}</dt><dd>{perTonne(quote[field])}</dd></div>)}
              <div><dt>{t('delivered')}</dt><dd>{perTonne(result.delivered_usd_per_mt)}</dd></div>
              <div><dt>{t('entry_usd_per_mt')}</dt><dd>{formatUsdDecimal(watch.entry_usd_per_mt)}</dd></div>
              <div><dt>{t('total')}</dt><dd>{formatUsdDecimal(result.effective_total_usd)}</dd></div>
            </dl>
          </details>
        </section>
      )}
    </form>
  );
}
