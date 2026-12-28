import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAuthGeneration } from '../../../../services/authToken';
import type { VoyageDraftArtifact, VoyageQuoteArtifact } from '../../api/deskTypes';
import { matchesVoyageTerms } from '../../api/voyageChecks';
import { voyagesApi, type VoyageWatch } from '../../api/voyages';
import { compareDecimals, formatDecimal, formatUsdDecimal } from '../../format';
import { useCostActions, useOpenVoyage, usePhysicalVoyages } from '../DeskActionsContext';
import { SavedBookingOffer } from './BookingOffer';
import { SpreadMonitor } from './SpreadMonitor';
import { DeliveryLimit } from './DeliveryLimit';
import { bookingLabel, relatedBookingLabel } from './bookingTime';
import { onReceipt } from './receiptUpdates';
import { earlyCheckAt, FINAL_ONLY_MS, PreviousCheck, QuoteChange, VoyageReminderTimes } from './VoyageFollowup';
import './VoyageReply.css';

type Invitation = { invitation?: React.ReactNode };

function Draft({ artifact, invitation }: Invitation & { artifact: VoyageDraftArtifact }) {
  const { terms, artifact_id } = artifact;
  const { t, i18n } = useTranslation('desk', { keyPrefix: 'voyages' });
  const open = useOpenVoyage();
  const physical = terms.objective === 'physical';
  const physicalEnabled = usePhysicalVoyages() === true;
  const checkOffers = useCostActions()?.checkPhysicalOffers;
  const canSave = open && (!physical || physicalEnabled);
  const [owner] = useState(getAuthGeneration);
  const [confirmed, setConfirmed] = useState<VoyageWatch>();
  const saved = artifact.saved_watch;
  const newer = artifact.superseded_watch;
  const watch = saved && (!confirmed || saved.revision >= confirmed.revision) ? saved : confirmed;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const cutoff = Date.parse(terms.cutoff_at);
  const due = watch ? Date.parse(watch.remind_at) : cutoff - 1_800_000;
  const early = earlyCheckAt(terms);
  const expired = cutoff <= now;
  const pending = useRef<AbortController | null>(null);
  const summary = useRef<HTMLElement>(null);
  const keyboardSave = useRef(false);
  useLayoutEffect(() => {
    if (!watch || !keyboardSave.current) return;
    keyboardSave.current = false;
    if (document.activeElement === document.body) summary.current?.focus({ preventScroll: true });
  }, [watch]);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!watch) return;
    return onReceipt((generation, update) => {
      if (generation !== owner || update.watch_id !== watch.watch_id || update.revision <= watch.revision) return;
      setConfirmed(previous => previous && previous.revision >= update.revision
        ? previous : { ...watch, ...update });
    });
  }, [owner, watch]);
  useEffect(() => {
    if (expired) return;
    const next = early != null && !watch && now < early ? early
      : early != null && !watch && now < cutoff - FINAL_ONLY_MS ? cutoff - FINAL_ONLY_MS
      : due > now ? due : cutoff;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2_000_000_000, Math.max(0, next - Date.now())));
    return () => clearTimeout(timer);
  }, [cutoff, due, early, expired, now, watch]);

  async function save(event: React.MouseEvent<HTMLButtonElement>) {
    if (!canSave || pending.current || watch || getAuthGeneration() !== owner || Date.now() >= cutoff) return;
    keyboardSave.current = event.detail === 0 && event.currentTarget === document.activeElement;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setFailed(false);
    try {
      // The original artifact ID binds retries, even across reloads. The response
      // may describe an old revision. Read the current state before showing it.
      const created = await voyagesApi.create(terms, artifact_id);
      if (request.signal.aborted || getAuthGeneration() !== owner) return;
      const current = await voyagesApi.get(created.watch_id, request.signal);
      if (!request.signal.aborted && getAuthGeneration() === owner) {
        if (matchesVoyageTerms(terms, current)) setConfirmed(current);
        else setFailed(true);
      }
    } catch {
      if (!request.signal.aborted && getAuthGeneration() === owner) setFailed(true);
    } finally {
      if (!request.signal.aborted) {
        pending.current = null;
        setBusy(false);
        setNow(Date.now());
      }
    }
  }

  if (getAuthGeneration() !== owner) return null;
  const perTonne = (value: string) => t('perTonne', { amount: formatUsdDecimal(value) });
  const deadline = <p>{t('deadline')} <time dateTime={terms.cutoff_at} title={terms.timezone}>
    {bookingLabel(terms.cutoff_at, terms.timezone, i18n.language, cutoff % 60_000 >= 1000)}
  </time></p>;
  const details = <>
    <p><strong>{terms.vessel}</strong> · {t('draftStem', { quantity: formatDecimal(terms.quantity_mt),
      product: terms.product, port: terms.port, window: terms.delivery_window, nest: false })}</p>
    {!physical && <>
      <p>{t(watch || newer ? 'savedLong' : 'draftLong', { period: terms.hedge_period, entry: perTonne(terms.entry_usd_per_mt), nest: false })}</p>
      <p>{t('comparator')} · {t(terms.comparator)} {perTonne(terms.target_usd_per_mt)}</p>
    </>}
  </>;

  // The original booking consent remains immutable after a resized hedge.
  // Never offer to save it again or price the old quantity.
  const revisedId = newer?.watch_id ?? (watch && compareDecimals(watch.quantity_mt, terms.quantity_mt) !== 0
    ? watch.watch_id : undefined);
  const reminder = () => {
    const final = watch?.remind_at ?? new Date(due).toISOString();
    return <>
      <small>{t('timezone')} · {terms.timezone}</small>
      <p>{early != null ? <VoyageReminderTimes terms={terms} watch={watch} now={now} scheduleOnly />
        : <>{t('reminder')} · <time data-testid="voyage-final-at" dateTime={final}
          aria-label={bookingLabel(final, terms.timezone, i18n.language, due % 60_000 >= 1000)}>
          {relatedBookingLabel(final, terms.cutoff_at, terms.timezone, i18n.language, due % 60_000 >= 1000)}
        </time></>}</p>
      {invitation && <div className="voyage-original"><small>{t('originalMessage')}</small>{invitation}</div>}
    </>;
  };
  if (revisedId) return (
    <section className="voyage-reply w-full" data-testid="voyage-draft">
      <div className="voyage-saved-actions">
        <details>
          <summary data-testid="voyage-saved-terms">{t('originalTerms', { vessel: terms.vessel, nest: false })}</summary>
          {details}
          {deadline}
          {reminder()}
        </details>
        {open && <button type="button" data-testid="voyage-open-saved" onClick={() => open(revisedId)}>{t('terms')}</button>}
      </div>
    </section>
  );

  if (watch) {
    const status = watch.status === 'stopped' ? 'stopped' : expired ? 'expired' : watch.status;
    const receipt = status !== 'active' ? t(status) : watch.reminder_suppressed ? t('suppressed')
      : watch.reminded_at ? t('reminded') : now >= due ? t('due')
      : t(watch.open_balance ? 'differentAmounts' : 'savedDraft');
    return (
      <section className="voyage-reply w-full" data-testid="voyage-draft">
        <div className="voyage-saved">
          <strong>{watch.vessel} · {watch.port}</strong>
          <span role="status">{receipt}</span>
        </div>
        {deadline}
        <div className="voyage-saved-actions">
          <details onToggle={event => {
            // Unfolding at the foot of a short transcript can leave the
            // confirmed terms and their live voyage link below the composer.
            if (event.currentTarget.open) event.currentTarget.parentElement?.scrollIntoView?.({ block: 'nearest' });
          }}>
            <summary ref={summary} data-testid="voyage-saved-terms">
              {t('savedTerms')}<span className="sr-only"> · {watch.vessel} · {watch.port}</span>
            </summary>
            {details}
            {reminder()}
          </details>
          {open && <button type="button" data-testid="voyage-open-saved"
            onClick={() => open(watch.watch_id)}>{t('terms')}</button>}
          {open && checkOffers && status === 'active' && watch.objective === 'physical' && (
            <SavedBookingOffer key={watch.watch_id + ':' + watch.revision} watch={watch} />
          )}
        </div>
        {status === 'active' && watch.objective !== 'physical' && !watch.open_balance
          && <SpreadMonitor source={watch} artifactId={artifact.artifact_id} />}
      </section>
    );
  }

  return <>
    {invitation}
    <section className={invitation ? 'voyage-reply mt-3' : 'voyage-reply'}
      data-testid="voyage-draft" data-desk-busy={busy || undefined}>
      {details}
      {deadline}
      {expired ? <p role="status">{t('expired')}</p> : canSave ? <>
        <small>{early != null ? <VoyageReminderTimes terms={terms} now={now} />
          : t(now >= due ? 'draftNow' : 'draftBefore')}</small>
        {!physical && <p>{t('matchRequired', {
          quantity: formatDecimal(terms.quantity_mt),
        })}</p>}
        <button type="button" className="voyage-reply-save" data-testid="voyage-save-draft" disabled={busy} onClick={save}>
          {t(busy ? 'saving' : physical ? 'saveReminder' : 'confirmMatch')}
        </button>
      </> : open && physical && <small>{t('newReminderOff')}</small>}
      {failed && <p role="alert">{t('uncertain')}</p>}
      {open && failed && <button type="button" data-testid="voyage-open-saved" onClick={() => open()}>{t('viewSaved')}</button>}
    </section>
  </>;
}

function Quote({ artifact, compact }: { artifact: VoyageQuoteArtifact; compact?: boolean }) {
  const { t, i18n } = useTranslation('desk', { keyPrefix: 'voyages' });
  const { watch, quote, result } = artifact;
  const perTonne = (value: string) => t('perTonne', { amount: formatUsdDecimal(value) });
  const target = perTonne(watch.target_usd_per_mt);
  const spread = perTonne(result.spread_usd_per_mt);
  const volume = t('volume', { amount: formatDecimal(watch.quantity_mt) });
  const strictMiss = !result.target_met && compareDecimals(result.spread_usd_per_mt, watch.target_usd_per_mt) === 0;
  const summary = strictMiss
    ? <>{t('spread', { spread })} {t('strictEquality', { target })}</>
    : t(result.target_met ? 'spreadInside' : 'spreadAbove', { spread, target });
  const bid = perTonne(result.required_bid_usd_per_mt);
  const boundary = compareDecimals(result.required_bid_usd_per_mt, '0') === 1
    ? t(watch.comparator === 'lt' ? 'bidAbove' : 'bidAtLeast', { bid })
    : t('anyBid');
  const calculation = artifact.previous_check ? <QuoteChange artifact={artifact} />
    : <p>{summary} {t('hedged', { cost: perTonne(result.effective_usd_per_mt) })}</p>;
  return (
    <section className="voyage-reply" data-testid="voyage-quote" data-met={result.target_met}>
      {!compact && <>
        <strong>{watch.vessel} · {watch.port}</strong>
        {calculation}
        {!result.target_met && <p>{boundary}</p>}
      </>}
      <details className="peer">
        <summary>{compact ? <>
          <bdi>{watch.vessel}</bdi> · <bdi>{watch.port}</bdi> · <span className="whitespace-nowrap">{volume}</span>
          <span className="block pl-4 text-sm font-normal">
            {t(result.target_met ? 'quoteMet' : strictMiss ? 'quoteAtLimit' : 'quoteMissed', { spread })}
          </span>
        </> : t('breakdown')}</summary>
        {compact && calculation}
        {(compact || result.target_met) && <p>{boundary}</p>}
        <DeliveryLimit watch={watch} quote={quote} />
        <small>{watch.product} · {volume} · {watch.delivery_window}</small>
        <small>{watch.hedge_period} · {perTonne(watch.entry_usd_per_mt)}</small>
        <dl>
          {(['physical_ask_usd_per_mt', 'delivery_usd_per_mt', 'other_costs_usd_per_mt', 'exit_bid_usd_per_mt'] as const)
            .map(key => <div key={key}><dt>{t(key)}</dt><dd>{perTonne(quote[key])}</dd></div>)}
          <div><dt>{t('total')}</dt><dd>{formatUsdDecimal(result.effective_total_usd)}</dd></div>
        </dl>
        <PreviousCheck artifact={artifact} />
      </details>
      {compact && !result.target_met && <p className="pl-4 text-sm peer-open:hidden">
        {i18n.t(watch.comparator === 'lt' ? 'desk:voyageFollowup.strict' : 'desk:voyageFollowup.inclusive', { bid })}
      </p>}
      <SpreadMonitor source={watch} artifactId={artifact.artifact_id} assumptions={{
        exit_bid_usd_per_mt: quote.exit_bid_usd_per_mt,
        delivery_usd_per_mt: quote.delivery_usd_per_mt,
        other_costs_usd_per_mt: quote.other_costs_usd_per_mt,
      }} />
    </section>
  );
}

export function VoyageReply({ artifact, invitation, compactQuote }: Invitation & {
  artifact: VoyageDraftArtifact | VoyageQuoteArtifact;
  compactQuote?: boolean;
}) {
  return artifact.artifact_type === 'voyage_draft'
    ? <Draft key={artifact.artifact_id} artifact={artifact} invitation={invitation} />
    : <Quote artifact={artifact} compact={compactQuote} />;
}
