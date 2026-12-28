import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Plus, RefreshCw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { HedgeCheckArtifact } from '../../api/deskTypes';
import { getAuthGeneration } from '../../../../services/authToken';
import { DeskApiError, isIdentityChangeAbort } from '../../api/deskTransport';
import { voyagesApi, type VoyageTerms, type VoyageWatch } from '../../api/voyages';
import { formatDecimal } from '../../format';
import { useBookMonitoring, useCostActions, usePhysicalVoyages, useSpreadMonitoring } from '../DeskActionsContext';
import { SpreadMonitor } from './SpreadMonitor';
import { bookingLabel } from './bookingTime';
import { publishReceipt } from './receiptUpdates';
import { canSuggestQuotes } from './quoteQuestion';
import { SavedBookingOffer } from './BookingOffer';
import { CreateVoyage, creationSteps } from './CreateVoyage';
import { ConfirmCoverage } from './CoverageReply';
import { SavedAmounts } from './BalanceReview';
import { QuoteCheck } from './QuoteCheck';
import { BookingDeadline, Terms } from './VoyageFields';
import { VoyageReminderTimes } from './VoyageFollowup';
import './VoyagePanel.css';

interface Props {
  /** Read the current voyage before showing details or an empty quote form. */
  watchId?: string;
  initialView?: 'details' | 'quote';
  initialHedge?: HedgeCheckArtifact;
  onClose: () => void;
  onCompose?: (text: string) => void;
}

type Change = 'pause' | 'resume' | 'stop';

export function VoyagePanel(props: Props) {
  // A different incoming reminder must start with a clean form and no stale response.
  return <Voyages key={props.watchId ?? props.initialHedge?.artifact_id ?? 'list'} {...props} />;
}

function Voyages({ watchId, initialView = 'quote', initialHedge, onClose, onCompose }: Props) {
  const { t, i18n } = useTranslation('desk', { keyPrefix: 'voyages' });
  const book = useBookMonitoring();
  const checkOffers = useCostActions()?.checkPhysicalOffers;
  const physicalVoyages = usePhysicalVoyages();
  const includePhysical = typeof physicalVoyages === 'boolean';
  const monitoring = useSpreadMonitoring();
  const { t: monitor } = useTranslation('desk', { keyPrefix: 'monitor' });
  const { t: coverage } = useTranslation('desk', { keyPrefix: 'coverage' });
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const [owner] = useState(getAuthGeneration);
  const [uncertain, setUncertain] = useState<{ action: Change | VoyageTerms; id: string }>();
  const [seed, setSeed] = useState(watchId ? undefined : initialHedge);
  const [selected, setSelected] = useState(watchId);
  const [list, setList] = useState<VoyageWatch[]>([]);
  const [watch, setWatch] = useState<VoyageWatch>();
  const [confirmed, setConfirmed] = useState(false);
  const receipt = useRef<HTMLParagraphElement>(null);
  const [view, setView] = useState<'browse' | 'create' | 'stop' | 'quote'>(
    seed ? 'create' : watchId && initialView === 'quote' ? 'quote' : 'browse',
  );
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(!seed);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(Date.now);
  const stale = error === 'changed' || error === 'missing' || error === 'failed' || error === 'rejected' || error === 'coverage';
  const showingList = !selected && view === 'browse';
  const status = watch && Date.parse(watch.cutoff_at) <= clock && watch.status !== 'stopped' ? 'expired' : watch?.status;

  useLayoutEffect(() => {
    const el = dialog.current!;
    const previous = document.activeElement;
    if (el.showModal) el.showModal();
    else el.setAttribute('open', '');
    return () => {
      el.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [view, step, selected, loading, status, uncertain, stale]);

  useLayoutEffect(() => {
    if (error) body.current?.querySelector('[role="alert"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  useLayoutEffect(() => {
    if (confirmed && (document.activeElement === document.body || document.activeElement === dialog.current)) {
      receipt.current?.focus({ preventScroll: true });
      receipt.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [confirmed]);

  useEffect(() => {
    if (seed) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        if (controller.signal.aborted || owner !== getAuthGeneration()) return;
        if (selected) {
          const item = await voyagesApi.get(selected, controller.signal);
          if (!controller.signal.aborted && owner === getAuthGeneration() && item.watch_id === selected) {
            publishReceipt(owner, item);
            setWatch(item);
            if (item.objective === 'physical' || item.coverage_hold_id) setView('browse');
          }
        } else {
          const items = includePhysical ? await voyagesApi.list(controller.signal, true) : await voyagesApi.list(controller.signal);
          if (!controller.signal.aborted) setList(items);
        }
      } catch (e) {
        if (!controller.signal.aborted && !isIdentityChangeAbort(e)) {
          setError(e instanceof DeskApiError && e.status === 404 ? 'missing' : 'failed');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setClock(Date.now());
        }
      }
    };
    // A synchronous remount can cancel the list before it reaches the network.
    void Promise.resolve().then(load);
    return () => controller.abort();
  }, [selected, reload, owner, seed, includePhysical]);

  // Update the due indicator and retire actions at cutoff without a reload.
  useEffect(() => {
    if (!watch || status === 'expired' || status === 'stopped') return;
    const reminder = Date.parse(watch.remind_at);
    const next = reminder > clock ? reminder : Date.parse(watch.cutoff_at);
    const timer = setTimeout(() => setClock(Date.now()), Math.min(2_000_000_000, Math.max(0, next - Date.now())));
    return () => clearTimeout(timer);
  }, [watch, clock, status]);

  function browse(id?: string) {
    setConfirmed(false);
    setSeed(undefined);
    setUncertain(undefined);
    setStep(0);
    setView('browse');
    setSelected(id);
    setWatch(undefined);
    setLoading(true);
    setError(undefined);
    setReload(n => n + 1);
  }

  function back() {
    setError(undefined);
    if (uncertain || stale) browse(uncertain ? selected : undefined);
    else if (view === 'create' && step) setStep(n => n - 1);
    else if ((view === 'quote' && status === 'active') || view === 'stop') setView('browse');
    else browse();
  }

  async function mutate(action: Change | VoyageTerms, id: string = crypto.randomUUID()) {
    if (busy || owner !== getAuthGeneration()) return;
    setError(undefined);
    setBusy(true);
    try {
      const result = typeof action === 'string'
        ? await voyagesApi.change(watch!.watch_id, action, watch!.revision, id)
        : await voyagesApi.create(action, id);
      // Closing during the follow-up read must not leave an old active receipt.
      // A replay can return a prior revision, so only trust its fresh GET.
      if (owner !== getAuthGeneration()) return;
      if (!uncertain && watch?.watch_id === result.watch_id && typeof action === 'string') {
        publishReceipt(owner, result);
      }
      browse(result.watch_id);
    } catch (e) {
      if (isIdentityChangeAbort(e)) return;
      const code = e instanceof DeskApiError ? e.status : 0;
      if ([400, 404, 409, 422].includes(code)) {
        setUncertain(undefined);
        setError(code === 404 ? 'missing' : typeof action === 'string' ? 'changed'
          : uncertain ? 'rejected' : 'limit');
      } else {
        // A lost response may hide a committed mutation. Offer only the
        // exact same command, or a fresh list/read before any other edit.
        setUncertain({ action, id });
      }
    } finally {
      setBusy(false);
    }
  }

  if (owner !== getAuthGeneration()) return null;

  const title = view === 'create' ? creationSteps[step] : view === 'quote' && status === 'active' && watch?.objective !== 'physical'
    ? 'quoteTitle' : selected ? 'terms' : 'open';
  const formatTime = (w: VoyageWatch, iso: string) =>
    bookingLabel(iso, w.timezone, i18n.language, Date.parse(iso) % 60_000 >= 1_000);
  const manage = (status === 'active' || status === 'paused') && (
    <div className="voyage-actions">
      {status === 'active'
        ? <button type="button" disabled={busy} data-testid="voyage-pause" onClick={() => mutate('pause')}>{t('pause')}</button>
        : <button type="button" disabled={busy} data-testid="voyage-resume" onClick={() => mutate('resume')}>{t('resume')}</button>}
      <button type="button" disabled={busy} data-testid="voyage-stop"
        onClick={() => { setView('stop'); setError(undefined); }}>{t('stop')}</button>
    </div>
  );
  return (
    <dialog ref={dialog} className="voyage-dialog" role="dialog" aria-modal="true" aria-labelledby={labelId}
      data-testid="voyage-dialog" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.repeat) {
          event.stopPropagation();
          event.preventDefault();
          if (!busy) onClose();
        }
      }}>
      <header>
        {!showingList && <button type="button" data-testid="voyage-back" disabled={busy}
          aria-label={t('back')} onClick={back}><ArrowLeft size={20} aria-hidden /></button>}
        <h2 id={labelId} ref={heading} tabIndex={-1}>{t(title)}</h2>
        {(view === 'browse' || (view === 'quote' && status !== 'active')) && !busy && !loading && !error && !uncertain &&
          <button type="button" aria-label={t('refresh')} onClick={() => browse(selected)}>
            <RefreshCw size={17} aria-hidden />
          </button>}
        <button type="button" aria-label={t('close')} data-testid="voyage-close" disabled={busy} onClick={onClose}>
          <X size={20} aria-hidden />
        </button>
      </header>
      <div ref={body} className="voyage-body" aria-busy={loading || busy}>
        {loading ? <p role="status">{t('loading')}</p> : stale ? <>
          <p role="alert">{error === 'coverage' ? coverage('uncertain') : t(error!)}</p>
          <button type="button" className="voyage-primary" onClick={() => browse(error === 'missing' ? undefined : selected)}>
            {t(error === 'missing' || error === 'rejected' ? 'open' : 'refresh')}
          </button>
        </> : uncertain ? <>
          <p role="alert">{t('uncertain')}</p>
          <button type="button" className="voyage-primary" disabled={busy}
            data-testid={typeof uncertain.action === 'string' ? 'voyage-retry' : 'voyage-create'}
            onClick={() => mutate(uncertain.action, uncertain.id)}>{t(busy ? 'saving' : 'retry')}</button>
          <button type="button" disabled={busy} onClick={() => browse(selected)}>
            {t(selected ? 'refresh' : 'open')}
          </button>
        </> : view === 'create' ? (
          <CreateVoyage initialHedge={seed} step={step} busy={busy} next={() => setStep(n => n + 1)} save={mutate} />
        ) : showingList ? <>
          {list.length === 0 && <><h3>{t('empty')}</h3><p>{t(physicalVoyages ? 'bookingIntro' : 'intro')}</p></>}
          {onCompose && <button className="voyage-primary" type="button" data-testid="voyage-compose"
            onClick={() => onCompose(t('start') + ' ')}>{t('newChat')}</button>}
          <button type="button" data-testid="voyage-new"
            onClick={() => setView('create')}><Plus size={18} aria-hidden />{t(physicalVoyages ? 'manualHedge' : 'manualEntry')}</button>
          <ul>{list.map(item => (
            <li key={item.watch_id}>
              <button data-testid="voyage-row" type="button" onClick={() => browse(item.watch_id)}>
                <span>
                  <strong>{item.vessel} · {item.port}</strong>
                  <small>{item.product} · {item.open_balance ? <SavedAmounts pair={item.open_balance} />
                    : t('volume', { amount: formatDecimal(item.quantity_mt) })} · {item.delivery_window}</small>
                  <small>{t(item.status === 'active' ? 'deadline' : item.status)} · {formatTime(item, item.cutoff_at)}</small>
                  {item.coverage_hold_id && <small>{coverage('label')}</small>}
                </span>
                <ChevronRight size={18} aria-hidden />
              </button>
            </li>
          ))}</ul>
        </> : watch && (
          view === 'quote' && status === 'active' && watch.objective !== 'physical'
            ? <QuoteCheck watch={watch} owner={owner} onStale={() => setError('changed')} />
            : <>
              <small>{t(status!)}</small>
              <h3>{watch.vessel} · {watch.port}</h3>
              {view === 'stop' && status !== 'expired' ? <>
                <strong>{t('stopTitle')}</strong><p>{t(watch.objective === 'physical' ? 'stopBookingNote' : 'stopNote')}</p>
                <div className="voyage-actions">
                  <button type="button" onClick={back} disabled={busy}>{t('cancel')}</button>
                  <button type="button" className="voyage-primary" data-testid="voyage-confirm-stop"
                    onClick={() => mutate('stop')} disabled={busy}>{t('confirmStop')}</button>
                </div>
              </> : <>
                {status === 'active' && <>
                  <dl><BookingDeadline terms={watch} /></dl>
                  {watch.heads_up_hours ? <p><VoyageReminderTimes terms={watch} watch={watch} now={clock} /></p>
                    : watch.reminder_suppressed ? <p>{t('suppressed')}</p>
                    : <p><strong>{t(watch.reminded_at ? 'reminded'
                      : Date.parse(watch.remind_at) <= clock ? 'due' : 'reminder')}</strong><br />
                      {formatTime(watch, watch.reminded_at ?? watch.remind_at)}</p>}
                  {watch.objective !== 'physical' && <>
                    {watch.coverage_hold_id && <>
                      {watch.open_balance && <strong className="text-balance" data-testid="voyage-open-balance"><SavedAmounts pair={watch.open_balance} /></strong>}
                      <p>{coverage(watch.open_balance ? 'amountsDiffer' : 'replyInChat')}</p>
                      <ConfirmCoverage watch={watch} busy={busy} setBusy={setBusy} onResult={result => {
                        if (typeof result === 'string') setError(result === 'changed' ? 'changed' : 'coverage');
                        else {
                          setConfirmed(true);
                          setWatch(result);
                        }
                      }} />
                      {manage}
                    </>}
                    {confirmed && <p role="status" tabIndex={-1} ref={receipt} data-testid="voyage-coverage-receipt">
                      {coverage('confirmed', { vessel: watch.vessel, quantity: formatDecimal(watch.quantity_mt), nest: false })}
                    </p>}
                    {!watch.coverage_hold_id && onCompose && canSuggestQuotes(watch) && <button className="voyage-primary" type="button" disabled={busy} data-testid="voyage-ask"
                      onClick={() => {
                        if (Date.now() < Date.parse(watch.cutoff_at)) {
                          onCompose(t('askQuotes', { vessel: watch.vessel, port: watch.port, nest: false }) + ' ');
                        }
                      }}>{t('check')}</button>}
                    {!watch.coverage_hold_id && <button type="button" data-testid="voyage-check" disabled={busy}
                      onClick={() => { setView('quote'); setError(undefined); }}>{t('manualQuotes')}</button>}
                    {!busy && !watch.open_balance && <SpreadMonitor source={watch} onCompose={onCompose} />}
                  </>}
                </>}
                {status === 'paused' && watch.objective !== 'physical' && <p>{t('pausedNote')}</p>}
                {status === 'paused' && watch.coverage_hold_id && <>
                  {watch.open_balance && <strong className="text-balance" data-testid="voyage-open-balance"><SavedAmounts pair={watch.open_balance} /></strong>}
                  <p>{coverage(watch.open_balance ? 'amountsDiffer' : 'paused')}</p>
                </>}
                {watch.open_balance ? <details>
                  <summary>{t('originalTerms', { vessel: watch.vessel, nest: false })}</summary>
                  <Terms terms={watch} includeDeadline={status !== 'active'} />
                </details> : <Terms terms={watch} includeDeadline={status !== 'active'} />}
                {status === 'active' && !busy && checkOffers && watch.objective === 'physical' && (
                  <div className="voyage-offer-check">
                    <SavedBookingOffer key={watch.watch_id + ':' + watch.revision} watch={watch} />
                  </div>
                )}
                {watch.objective !== 'physical' && (monitoring || book) && (status === 'active' || status === 'paused') && (
                  <small>{monitor(status === 'active' ? 'pause' : book ? 'bookPaused' : 'resume')}</small>
                )}
                {(status !== 'active' || !watch.coverage_hold_id) && manage}
              </>}
            </>
        )}
        {error && !stale && <p role="alert">{t(error)}</p>}
      </div>
    </dialog>
  );
}
