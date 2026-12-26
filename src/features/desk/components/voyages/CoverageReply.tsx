import React, { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAuthGeneration } from '../../../../services/authToken';
import { getMarketSupportContextId } from '../../../../services/marketSupportContextStore';
import type { DeskEvent, VoyageCoverageArtifact } from '../../api/deskTypes';
import { DeskApiError } from '../../api/deskTransport';
import { latestCheckedCard } from '../../api/oneTimeAlerts';
import { subscribeVoyageChanges, voyagesApi, type HedgedVoyageWatch, type VoyageWatch } from '../../api/voyages';
import { compareDecimals, formatDecimal } from '../../format';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { useOpenVoyage } from '../DeskActionsContext';
import { PriceDraftContext } from '../PriceDraftComparison';
import { bookingLabel } from './bookingTime';
import './VoyageReply.css';

type Resolution = HedgedVoyageWatch | 'changed' | 'uncertain';

/** The only permitted confirmation is for the entire saved quantity on
 * both legs. Never calculate a remainder or enable a new price monitor. */
export function ConfirmCoverage({ watch, busy, setBusy, onResult, describedBy }: {
  watch: HedgedVoyageWatch; busy: boolean; setBusy: (busy: boolean) => void;
  onResult: (result: Resolution) => void; describedBy?: string;
}) {
  const { t } = useTranslation('desk');
  const account = useContext(DeskReloadOwner);
  const [owner] = useState(getAuthGeneration);
  const writing = useRef(false);
  const current = () => owner === getAuthGeneration() && account?.active !== false && !getMarketSupportContextId();
  async function confirm() {
    if (busy || writing.current || !current() || document.hidden || Date.now() >= Date.parse(watch.cutoff_at)) return;
    writing.current = true;
    setBusy(true);
    try {
      const saved = await voyagesApi.confirmCoverage(watch);
      if (current()) onResult(saved);
    } catch (error) {
      if (current()) onResult(error instanceof DeskApiError && [404, 409, 410].includes(error.status) ? 'changed' : 'uncertain');
    } finally {
      writing.current = false;
      if (current()) setBusy(false);
    }
  }
  if (!current() || !watch.coverage_hold_id || watch.status !== 'active') return null;
  return <button type="button" className="voyage-coverage-link text-balance"
    aria-describedby={describedBy} disabled={busy}
    data-testid="voyage-coverage-confirm" onClick={confirm}>
    {t(busy ? 'voyages.saving' : 'coverage.confirm', { quantity: formatDecimal(watch.quantity_mt) })}
    {!busy && <span className="sr-only"> · {t('coverage.confirmHelp')}</span>}
  </button>;
}

function matches(card: VoyageCoverageArtifact, watch: VoyageWatch): watch is HedgedVoyageWatch {
  return watch.objective !== 'physical' && watch.status === 'active' && watch.watch_id === card.watch_id
    && watch.revision === card.revision && watch.vessel === card.vessel && watch.port === card.port
    && compareDecimals(watch.quantity_mt, card.quantity_mt) === 0 && watch.timezone === card.timezone
    && watch.cutoff_at === card.cutoff_at && (!watch.coverage_hold_id || watch.coverage_hold_id === card.coverage_hold_id);
}

function CurrentCoverage({ card: source, invitation, open }: {
  card: VoyageCoverageArtifact; invitation: React.ReactNode; open: (id: string) => void;
}) {
  const { t, i18n } = useTranslation('desk');
  const account = useContext(DeskReloadOwner);
  const [owner] = useState(getAuthGeneration);
  const [card] = useState(source);
  const [result, setResult] = useState<Resolution>();
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const description = useId();
  const writing = useRef(false);
  const notice = useRef<HTMLParagraphElement>(null);
  const restore = useRef(false);
  const { vessel, port, watch_id, quantity_mt, cutoff_at, timezone } = card;
  useEffect(() => {
    let read: AbortController | undefined;
    function refresh(id = watch_id) {
      if (id !== watch_id || writing.current) return;
      read?.abort();
      setResult(undefined);
      if (document.hidden || account?.active === false || owner !== getAuthGeneration() || getMarketSupportContextId()) return;
      read = new AbortController();
      const { signal } = read;
      const current = () => !signal.aborted && owner === getAuthGeneration() && account?.active !== false && !getMarketSupportContextId();
      voyagesApi.get(id, signal).then(watch => {
        if (current()) setResult(matches(card, watch) ? watch : 'changed');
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
  }, [account, attempt, card, owner, watch_id]);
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
      {invitation || <p>{t('coverage.question')}</p>}
    </div> : <p role="status" ref={notice} tabIndex={-1} data-testid={watch ? 'voyage-coverage-confirmed' : undefined}>
      {t('coverage.' + (watch ? 'confirmed' : result), terms)}
    </p>}
    <div className="voyage-saved-actions">
      {watch?.coverage_hold_id && <ConfirmCoverage watch={watch} busy={busy} describedBy={description} setBusy={next => {
        writing.current = next;
        setBusy(next);
      }} onResult={value => { restore.current = true; setResult(value); }} />}
      {!pending && invitation && <details>
        <summary>{t('voyages.originalMessage')}</summary>
        {invitation}
      </details>}
      {result === 'uncertain'
        ? <button type="button" onClick={() => setAttempt(value => value + 1)}>{t('voyages.refresh')}</button>
        : result === 'changed' && <button type="button" disabled={busy}
          data-testid="voyage-coverage-details" onClick={() => open(watch_id)}>
          {t('voyages.terms')}
        </button>}
    </div>
  </div>;
}

export function CoverageReply({ card, event, invitation }: {
  card: VoyageCoverageArtifact; event: DeskEvent; invitation?: React.ReactNode;
}) {
  const { t } = useTranslation('desk');
  const source = useContext(PriceDraftContext);
  const open = useOpenVoyage();
  const expired = useDeadlinePassed(Date.parse(card.cutoff_at));
  if (source?.role !== 'BUYER' || source.threadId !== event.thread_id || event.kind !== 'assistant_turn') return null;
  const chat = source.events.filter(row => row.thread_id === event.thread_id);
  const current = event.mode === 'type' && !expired && open && latestCheckedCard(chat, source.threadId) === card;
  return <section className="voyage-reply w-full" data-testid="voyage-coverage">
    {current ? <CurrentCoverage card={card} invitation={invitation} open={open} />
      : <details>
        <summary>{t('coverage.history', { vessel: card.vessel, nest: false })}</summary>
        {invitation}
        {open && <button type="button" onClick={() => open(card.watch_id)}>{t('voyages.terms')}</button>}
      </details>}
  </section>;
}
