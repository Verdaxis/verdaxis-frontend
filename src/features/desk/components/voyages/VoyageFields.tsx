import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatDecimal, formatUsdDecimal } from '../../format';
import type { VoyageTerms } from '../../api/voyages';
import { bookingLabel } from './bookingTime';

export function Field({ name, value, onChange, decimal, placeholder, error }: {
  name: string;
  value: string;
  onChange: (text: string) => void;
  decimal?: boolean;
  placeholder?: string;
  error?: string;
}) {
  const { t } = useTranslation('desk', { keyPrefix: 'voyages' });
  return (
    <label>
      {t(name)}
      <input type="text" name={name} inputMode={decimal ? 'decimal' : 'text'}
        autoComplete="off" maxLength={decimal ? 24 : 120} required
        value={value} placeholder={placeholder} aria-invalid={Boolean(error)}
        onChange={e => onChange(e.target.value)} />
      {error && <span className="voyage-error">{t(error)}</span>}
    </label>
  );
}

export function BookingDeadline({ terms }: { terms: VoyageTerms }) {
  const { t, i18n } = useTranslation('desk', { keyPrefix: 'voyages' });
  return (
    <div><dt>{t('deadline')}</dt><dd>
      <time dateTime={terms.cutoff_at} title={terms.timezone}>
        {bookingLabel(terms.cutoff_at, terms.timezone, i18n.language, Date.parse(terms.cutoff_at) % 60_000 >= 1_000)}
      </time>
      {!/^(?:Etc\/)?(?:UTC|GMT)$/i.test(terms.timezone) && <small>{terms.timezone}</small>}
    </dd></div>
  );
}

export function Terms({ terms, includeDeadline = true }: { terms: VoyageTerms; includeDeadline?: boolean }) {
  const { t } = useTranslation('desk', { keyPrefix: 'voyages' });
  return (
    <dl>
      <div><dt>{t('product')}</dt><dd>{terms.product} · {t('volume', { amount: formatDecimal(terms.quantity_mt) })}</dd></div>
      <div><dt>{t('delivery_window')}</dt><dd>{terms.delivery_window}</dd></div>
      {terms.objective !== 'physical' && <>
        <div><dt>{t('hedge_period')}</dt><dd>{terms.hedge_period}</dd></div>
        <div><dt>{t('entry_usd_per_mt')}</dt><dd>{formatUsdDecimal(terms.entry_usd_per_mt)}</dd></div>
        <div><dt>{t('comparator')}</dt><dd>{t(terms.comparator)} {t('perTonne', { amount: formatUsdDecimal(terms.target_usd_per_mt) })}</dd></div>
      </>}
      {includeDeadline && <BookingDeadline terms={terms} />}
    </dl>
  );
}
