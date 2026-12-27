import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import type { HedgeCheckArtifact } from '../../api/deskTypes';
import type { HedgedVoyageTerms } from '../../api/voyages';
import { validQuote } from '../../api/hedgeCheck';
import { formatDecimal } from '../../format';
import { bookingInstants, bookingLabel } from './bookingTime';
import { Field, Terms } from './VoyageFields';

function supportedZones() {
  const zones = Intl.supportedValuesOf?.('timeZone') ?? [];
  return [...new Set(['UTC', Intl.DateTimeFormat().resolvedOptions().timeZone, ...zones])];
}

export const creationSteps = ['terms', 'hedge', 'timing', 'review'] as const;

export function CreateVoyage({ initialHedge, step, next, save, busy }: {
  initialHedge?: HedgeCheckArtifact;
  step: number;
  next: () => void;
  save: (terms: HedgedVoyageTerms) => void;
  busy: boolean;
}) {
  const { t, i18n } = useTranslation('desk', { keyPrefix: 'voyages' });
  const [zones] = useState(supportedZones);
  // Only reuse durable terms. The buyer must confirm the match and supply
  // the booking cutoff separately. Previous quote prices stay in chat.
  const book = initialHedge?.physical_book;
  const [draft, setDraft] = useState({
    vessel: '', port: book?.delivery_point ?? '', product: formatMarketProduct(book?.market_product),
    delivery_window: book?.availability_window ?? '', quantity_mt: initialHedge?.quantity_mt ?? '', hedge_period: '',
    entry_usd_per_mt: initialHedge?.entry_usd_per_mt ?? '', target_usd_per_mt: initialHedge?.target_usd_per_mt ?? '',
    comparator: (initialHedge ? initialHedge.target_comparator ?? 'lte' : 'lt') as HedgedVoyageTerms['comparator'],
    matched_long: false, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    local: '', occurrence: '',
  });
  const [attempted, setAttempted] = useState(false);
  const instants = useMemo(() => bookingInstants(draft.local, draft.timezone), [draft.local, draft.timezone]);
  const cutoff = instants.length === 1 ? instants[0] : draft.occurrence;
  const timeError = !instants.length ? 'invalidTime' : !cutoff ? 'repeat' :
    Date.parse(cutoff) <= Date.now() ? 'past' : null;
  const textFields = ['vessel', 'port', 'product', 'delivery_window', 'hedge_period'] as const;
  const invalidText = textFields.some(key => !(draft[key].trim()));
  const validEntry = validQuote(draft.entry_usd_per_mt);
  const validTarget = validQuote(draft.target_usd_per_mt.replace(/^-/, ''), true);
  const nextDisabled = [
    !validQuote(draft.quantity_mt) || textFields.slice(0, 4).some(key => !draft[key].trim()),
    !validEntry || !validTarget || !draft.hedge_period.trim() || !draft.matched_long,
    Boolean(timeError),
    invalidText || !validEntry || !validTarget || !draft.matched_long || !validQuote(draft.quantity_mt) || Boolean(timeError),
  ][step];
  const terms: HedgedVoyageTerms = {
    vessel: draft.vessel.trim(), port: draft.port.trim(), product: draft.product.trim(),
    delivery_window: draft.delivery_window.trim(), quantity_mt: draft.quantity_mt,
    hedge_period: draft.hedge_period.trim(), entry_usd_per_mt: draft.entry_usd_per_mt,
    matched_long: true, target_usd_per_mt: draft.target_usd_per_mt,
    comparator: draft.comparator, timezone: draft.timezone, cutoff_at: cutoff,
  };
  function field(name: typeof textFields[number] | 'quantity_mt' | 'entry_usd_per_mt' | 'target_usd_per_mt', hint?: string) {
    const decimal = name === 'quantity_mt' || name === 'entry_usd_per_mt' || name === 'target_usd_per_mt';
    const value = draft[name];
    const error = !value.trim() ? 'required' : name === 'target_usd_per_mt' ? validTarget ? undefined : 'targetError'
      : decimal && !validQuote(value) ? 'amountError' : undefined;
    return <Field name={name} value={value} placeholder={hint} decimal={decimal} error={attempted ? error : undefined}
      onChange={v => setDraft({ ...draft, [name]: v,
        matched_long: name === 'target_usd_per_mt' ? draft.matched_long : false })} />;
  }
  return (
    <form autoComplete="off" onSubmit={event => {
      event.preventDefault();
      if (nextDisabled || (step >= 2 && Date.parse(cutoff) <= Date.now())) {
        setAttempted(true);
        return;
      }
      setAttempted(false);
      if (step === 3) save(terms);
      else next();
    }}>
      <fieldset disabled={busy} key={step}>
        <small>{t('step', { step: step + 1 })}</small>
        {step === 0 && <>
          <h3>{t('deliveryPrompt')}</h3>
          <div className="voyage-pair">{field('vessel')}{field('port')}</div>
          <div className="voyage-pair">{field('product')}{field('quantity_mt')}</div>
          {field('delivery_window', t('deliveryExample'))}
        </>}
        {step === 1 && <>
          <h3>{t('hedgePrompt')}</h3>
          {field('hedge_period', t('hedgeExample'))}
          {field('entry_usd_per_mt')}
          <div className="voyage-pair">
            <label>{t('comparator')}
              <select name="comparator" value={draft.comparator} onChange={e =>
                setDraft({ ...draft, comparator: e.target.value as HedgedVoyageTerms['comparator'] })}>
                <option value="lt">{t('lt')}</option>
                <option value="lte">{t('lte')}</option>
              </select>
            </label>
            {field('target_usd_per_mt')}
          </div>
          <label className="voyage-match">
            <input type="checkbox" required name="matched_long" checked={draft.matched_long}
              onChange={e => setDraft({ ...draft, matched_long: e.target.checked })} />
            {t('matched_long', { quantity: formatDecimal(draft.quantity_mt) })}
          </label>
        </>}
        {step === 2 && <>
          <h3>{t('deadlinePrompt')}</h3>
          <label>{t('deadline')}
            <input type="datetime-local" name="cutoff_at" value={draft.local} required
              onChange={e => setDraft({ ...draft, local: e.target.value, occurrence: '' })} />
          </label>
          <label>{t('timezone')}
            <select name="timezone" value={draft.timezone}
              onChange={e => setDraft({ ...draft, timezone: e.target.value, occurrence: '' })}>
              {zones.map(zone => <option key={zone}>{zone}</option>)}
            </select>
          </label>
          {instants.length > 1 && <label>{t('repeat')}
            <select name="occurrence" required value={draft.occurrence}
              onChange={e => setDraft({ ...draft, occurrence: e.target.value })}>
              <option value="">{t('choose')}</option>
              {instants.map(iso => <option key={iso} value={iso}>{bookingLabel(iso, draft.timezone, i18n.language)}</option>)}
            </select>
          </label>}
          <p>{t('timingHint')}</p>
        </>}
        {step === 3 && <>
          <h3>{terms.vessel} · {terms.port}</h3>
          <Terms terms={terms} />
          <p><strong>{t('reminder')}</strong><br />{Date.parse(cutoff) - Date.now() <= 1_800_000
            ? t('soon') : bookingLabel(new Date(Date.parse(cutoff) - 1_800_000).toISOString(), draft.timezone, i18n.language)}</p>
          <p>{t('manualHint')}</p>
        </>}
        {step >= 2 && draft.local && timeError && timeError !== 'repeat' && <p role="alert">{t(timeError)}</p>}
        <button type="submit" className="voyage-primary" data-testid={step === 3 ? 'voyage-create' : 'voyage-next'}>
          {t(step < 3 ? 'next' : busy ? 'saving' : 'create')}
        </button>
      </fieldset>
    </form>
  );
}
