import React, { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAuthGeneration } from '../../../../services/authToken';
import { getMarketSupportContextId } from '../../../../services/marketSupportContextStore';
import type { DeskEvent, VoyageBalanceArtifact, VoyageCoverageArtifact } from '../../api/deskTypes';
import { DeskApiError } from '../../api/deskTransport';
import { latestCheckedCard } from '../../api/oneTimeAlerts';
import { subscribeVoyageChanges, voyagesApi, type HedgedVoyageWatch } from '../../api/voyages';
import { matchesCoverage } from '../../api/voyageChecks';
import { compareDecimals, formatDecimal } from '../../format';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { useCostActions, useOpenVoyage } from '../DeskActionsContext';
import { PriceDraftContext } from '../PriceDraftComparison';
import { bookingLabel } from './bookingTime';
import { publishReceipt } from './receiptUpdates';
import { amounts, balanceDecision, BalanceReceipt, BalanceReview, bothZero, paired, SavedAmounts } from './BalanceReview';
import './VoyageReply.css';

type Resolution = HedgedVoyageWatch | 'changed' | 'uncertain' | 'unavailable';
type Card = VoyageCoverageArtifact | VoyageBalanceArtifact;

/** An unchanged confirmation and a separate, checked balance review are
 * deliberately different operations. Never derive one leg from the other. */
export function ConfirmCoverage({ watch, busy, setBusy, onResult, describedBy, review, inChat }: {
  watch: HedgedVoyageWatch; busy: boolean; setBusy: (busy: boolean) => void;
  onResult: (result: Resolution) => void; describedBy?: string; review?: VoyageBalanceArtifact; inChat?: boolean;
}) {
  const { t } = useTranslation('desk');
  const account = useContext(DeskReloadOwner);
  const [owner] = useState(getAuthGeneration);
  const writing = useRef(false);
  const disclosure = useRef<HTMLDetailsElement>(null);
  const current = () => owner === getAuthGeneration() && account?.active !== false && !getMarketSupportContextId();
  async function confirm() {
    if (inChat && !review && !disclosure.current?.open) return;
    if (busy || writing.current || !current() || document.hidden || Date.now() >= Date.parse(watch.cutoff_at)) return;
    writing.current = true;
    setBusy(true);
    try {
      const saved = review ? await voyagesApi.confirmBalance(watch, review) : await voyagesApi.confirmCoverage(watch);
      if (current()) {
        if (review) publishReceipt(owner, saved);
        onResult(saved);
      }
    } catch (error) {
      if (current()) onResult(error instanceof DeskApiError && error.code === 'VOYAGE_BALANCE_UNAVAILABLE'
        ? 'unavailable' : error instanceof DeskApiError && [404, 409, 410].includes(error.status) ? 'changed' : 'uncertain');
    } finally {
      writing.current = false;
      if (current()) setBusy(false);
    }
  }
  if (!current() || !watch.coverage_hold_id || watch.status !== 'active') return null;
  if (review) {
    if (bothZero(review) || (!watch.open_balance && paired(review)
      && compareDecimals(watch.quantity_mt, review.fuel_needed_mt) === 0)) return null;
    return <button type="button" className="voyage-reply-save text-balance" aria-describedby={describedBy}
      disabled={busy} data-testid="voyage-balance-confirm" onClick={confirm}>
      {t(busy ? 'voyages.saving' : paired(review) ? 'balance.confirm' : 'balance.saveBoth', amounts(review))}
    </button>;
  }
  if (watch.open_balance || watch.balance_review_required) return null;
  const unchanged = <button type="button" className="voyage-coverage-link text-balance"
    aria-describedby={describedBy} disabled={busy}
    data-testid="voyage-coverage-confirm" onClick={confirm}>
    {t(busy ? 'voyages.saving' : 'coverage.confirm', { quantity: formatDecimal(watch.quantity_mt) })}
    {!busy && <span className="sr-only"> · {t('coverage.confirmHelp')}</span>}
  </button>;
  // After a lift, ask for both balances before suggesting the saved match.
  // Voyage details are already an explicit review of the saved terms.
  return inChat ? <details key={watch.coverage_hold_id} ref={disclosure}>
    <summary data-testid="voyage-coverage-saved">{t('coverage.saved')}</summary>
    {unchanged}
  </details> : unchanged;
}

function CurrentCoverage({ card: source, event, invitation, open, onSaved }: {
  card: Card; event: DeskEvent; invitation: React.ReactNode; open: (id: string) => void; onSaved: (show: 'reveal' | 'quiet') => void;
}) {
  const { t, i18n } = useTranslation('desk');
  const account = useContext(DeskReloadOwner);
  const [owner] = useState(getAuthGeneration);
  const [card] = useState(source);
  const review = card.artifact_type === 'voyage_balance' ? card : undefined;
  const approval = useCostActions()?.reviewVoyageBalances;
  const canReview = approval?.allowed === true;
  const readDecision = approval?.read;
  const [original] = useState(event);
  const interrupted = useRef(false);
  const [result, setResult] = useState<Resolution>();
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const description = useId();
  const writing = useRef(false);
  const notice = useRef<HTMLParagraphElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const saved = useCallback(() => {
    // Leave someone who scrolled away during approval at their chosen place.
    const action = actions.current;
    const viewport = action?.closest('.desk-log')?.parentElement;
    if (action && viewport?.clientHeight) {
      const bounds = viewport.getBoundingClientRect();
      const row = action.getBoundingClientRect();
      if (row.bottom < bounds.top || row.top >= bounds.bottom) return onSaved('quiet');
    }
    onSaved('reveal');
  }, [onSaved]);
  const restore = useRef(false);
  const { vessel, port, watch_id, quantity_mt, cutoff_at, timezone } = card;
  useEffect(() => {
    let read: AbortController | undefined;
    function refresh(id = watch_id) {
      if (id !== watch_id || writing.current || (interrupted.current && !attempt)) return;
      read?.abort();
      setResult(undefined);
      if (document.hidden || account?.active === false || owner !== getAuthGeneration() || getMarketSupportContextId()) return;
      read = new AbortController();
      const { signal } = read;
      const current = () => !signal.aborted && owner === getAuthGeneration() && account?.active !== false && !getMarketSupportContextId();
      voyagesApi.get(id, signal).then(async watch => {
        if (!current()) return;
        if (watch.watch_id === id) publishReceipt(owner, watch);
        if (review && interrupted.current) {
          if (!readDecision) return setResult('uncertain');
          const [stored] = await readDecision(original.thread_id, original.seq, original.seq, signal);
          if (!current()) return;
          const decision = balanceDecision(original, review, stored);
          interrupted.current = false;
          if (decision === 'approved') return saved();
          if (decision === 'changed') return setResult('changed');
        }
        setResult(matchesCoverage(card, watch) ? watch : 'changed');
      }).catch(() => { if (current()) setResult('uncertain'); });
    }
    const visible = () => refresh();
    const unsubscribe = subscribeVoyageChanges(refresh);
    document.addEventListener('visibilitychange', visible);
    refresh();
    return () => {
      read?.abort();
      unsubscribe();
      document.removeEventListener('visibilitychange', visible);
    };
  }, [account, attempt, card, original, owner, readDecision, review, saved, watch_id]);
  useLayoutEffect(() => {
    if (!restore.current || busy || !result) return;
    restore.current = false;
    if (document.activeElement === document.body && !document.hidden) notice.current?.focus({ preventScroll: true });
  }, [busy, result]);
  if (owner !== getAuthGeneration() || account?.active === false || getMarketSupportContextId()) return null;
  const watch = typeof result === 'object' ? result : undefined;
  const pending = !result || !!watch?.coverage_hold_id;
  const when = bookingLabel(cutoff_at, timezone, i18n.language, Date.parse(cutoff_at) % 60_000 >= 1000);
  const terms = { vessel, port, quantity: formatDecimal(quantity_mt), nest: false };
  return <div data-desk-busy={busy || undefined}>
    {pending ? <div id={description}>
      <small className="voyage-coverage-reference">
        <button type="button" className="voyage-coverage-link" data-testid="voyage-coverage-details" disabled={busy}
          onClick={() => open(watch_id)}>
          <span className="sr-only">{t('voyages.terms')} · </span>{vessel} · {port}
        </button> · {t('voyages.deadline')} <time dateTime={cutoff_at}>{when}</time>
      </small>
      {invitation || <p>{review ? <SavedAmounts pair={review} /> : t('coverage.question')}</p>}
      {watch && review && (canReview || bothZero(review)
        ? <BalanceReview watch={watch} review={review} />
        : <small>{t('balance.unavailable')}</small>)}
      {!review && watch?.open_balance && <small>{t('balance.previous')} · <SavedAmounts pair={watch.open_balance} /></small>}
    </div> : <p role="status" ref={notice} tabIndex={-1} data-testid={watch ? 'voyage-coverage-confirmed' : undefined}>
      {result === 'unavailable' ? t('balance.unavailable') : t('coverage.' + (watch ? 'confirmed' : result), terms)}
    </p>}
    <div className="voyage-saved-actions" ref={actions}>
      {watch?.coverage_hold_id && (!review || canReview) && <ConfirmCoverage inChat watch={watch} busy={busy} review={review}
        describedBy={description} setBusy={next => {
        writing.current = next;
        setBusy(next);
      }} onResult={value => {
        if (review && typeof value === 'object') saved();
        else {
          interrupted.current = !!review && value === 'uncertain';
          restore.current = true;
          setResult(value);
        }
      }} />}
      {!pending && invitation && <details>
        <summary>{t('voyages.originalMessage')}</summary>
        {invitation}
      </details>}
      {result === 'uncertain'
        ? <button type="button" onClick={() => setAttempt(value => value + 1)}>{t('voyages.refresh')}</button>
        : (result === 'changed' || result === 'unavailable') && <button type="button" disabled={busy}
          data-testid="voyage-coverage-details" onClick={() => open(watch_id)}>
          {t('voyages.terms')}
        </button>}
    </div>
  </div>;
}

export function CoverageReply({ card, event, invitation }: {
  card: Card; event: DeskEvent; invitation?: React.ReactNode;
}) {
  const { t } = useTranslation('desk');
  const source = useContext(PriceDraftContext);
  const [approved, setApproved] = useState<'reveal' | 'quiet'>();
  const open = useOpenVoyage();
  const expired = useDeadlinePassed(Date.parse(card.cutoff_at));
  if (source?.role !== 'BUYER' || source.threadId !== event.thread_id || event.kind !== 'assistant_turn') return null;
  const chat = source.events.filter(row => row.thread_id === event.thread_id);
  const current = event.mode === 'type' && !expired && open && latestCheckedCard(chat, source.threadId) === card;
  const review = card.artifact_type === 'voyage_balance' ? card : undefined;
  return <section className="voyage-reply w-full" data-testid={review ? 'voyage-balance' : 'voyage-coverage'}>
    {review && (approved || review.confirmed_revision)
      ? <BalanceReceipt card={review} invitation={invitation} justSaved={approved === 'reveal'} latest={!!current} />
      : current ? <CurrentCoverage card={card} event={event} invitation={invitation} open={open} onSaved={setApproved} />
      : <details>
        <summary>{t('coverage.history', { vessel: card.vessel, nest: false })}</summary>
        {invitation}
        {open && <button type="button" onClick={() => open(card.watch_id)}>{t('voyages.terms')}</button>}
      </details>}
  </section>;
}
