import React, { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { type DeskApi, DeskApiError } from '../../api/deskApi';
import { instant } from '../../api/marketAsk';
import type { ClosedAlertStatus } from '../../api/oneTimeAlerts';
import { type PortComparisonArtifact, type PortComparisonEvidence, type PortVoyage, samePortTerms } from '../../api/portComparison';
import { matchesVoyage } from '../../api/portReply';
import { portSavingsDeadline, positiveGoal, validActiveWatch } from '../../api/portSavings';
import { subscribeVoyageChanges } from '../../api/voyages';
import { compareDecimals, formatUsdDecimal } from '../../format';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { onWatchRemoved } from '../alertChanges';
import { CancelAlert } from '../CancelAlert';
import { PriceQuestionContext } from '../DeskPriceCheck';
import { alertLabel } from '../voyages/bookingTime';

type Triggers = DeskApi['triggers'];
type Status = 'checking' | 'offer' | 'saving' | 'active' | 'duplicate' | 'limit' | 'stale'
  | 'already_met' | 'metBefore' | 'fired' | 'expired' | 'inactive' | 'unavailable' | 'unknown';

export function watchTime(ms: number, language: string, voyage?: PortVoyage) {
  const date = new Date(ms);
  if (voyage) return alertLabel(date.toISOString(), voyage.timezone, language);
  try {
    return date.toLocaleString(language, {
      month: 'short', day: 'numeric', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset',
    });
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  }
}

async function inspect(triggers: Triggers, card: PortComparisonArtifact): Promise<Status> {
  const { triggers: rows, decision } = await triggers.comparisonStatus(card.artifact_id);
  if (decision && decision.watch_status !== 'active') {
    if (rows.some(row => row.id === card.artifact_id)) return 'unknown';
    return decision.watch_status === 'already_met' ? 'metBefore' : decision.watch_status;
  }
  const terms = card.comparison.terms;
  for (const row of rows) {
    if (row.kind !== 'port_savings') continue;
    if (!validActiveWatch(row)) return 'unknown';
    if (Date.parse(row.expires_at) <= Date.now()) continue;
    if (row.id === card.artifact_id) {
      const deadline = BigInt(portSavingsDeadline(card.comparison, card.voyage)) * 1_000_000n;
      return samePortTerms(row.config, terms) && matchesVoyage(card, row.voyage) && instant(row.expires_at) === deadline
        ? 'active' : 'stale';
    }
    const saved = row.config;
    if (saved.market_product === terms.market_product && saved.planned_port === terms.planned_port
      && saved.alternate_port === terms.alternate_port && compareDecimals(saved.quantity_mt, terms.quantity_mt) === 0) {
      return 'duplicate';
    }
  }
  if (decision) return 'unknown'; // An active status alone cannot confirm the saved costs.
  return rows.length >= 20 ? 'limit' : 'offer';
}

function failure(error: unknown): Status {
  if (!(error instanceof DeskApiError) || error.status < 400 || error.status >= 500 || error.status === 408) return 'unknown';
  switch (error.code) {
    case 'TRIGGER_LIMIT': return 'limit';
    case 'TRIGGER_EXISTS': return 'duplicate';
    case 'TRIGGER_REMOVED': return 'inactive';
    case 'TRIGGER_CHANGED':
    case 'TRIGGER_NOT_FOUND':
    case 'PORT_COMPARISON_CHANGED': return 'stale';
    default: return 'unavailable';
  }
}

export function PortSavingsAction({ card, triggers, ready, latest }: {
  card: PortComparisonArtifact;
  triggers: Triggers;
  ready: boolean;
  latest: (comparison: PortComparisonEvidence) => React.ReactNode;
}) {
  const { t, i18n } = useTranslation('desk');
  const description = useId();
  const prefill = useContext(PriceQuestionContext);
  const { terms } = card.comparison;
  const { voyage } = card;
  const deadline = portSavingsDeadline(card.comparison, voyage);
  const expired = useDeadlinePassed(deadline);
  const [status, setStatus] = useState<Status>('checking');
  const [pendingHeight, setPendingHeight] = useState<number>();
  const [fresh, setFresh] = useState<PortComparisonEvidence>();
  const version = useRef(0);
  const busy = useRef(false);
  const changed = useRef(false);
  const future = !useDeadlinePassed(Date.parse(card.comparison.as_of));
  useEffect(() => {
    if (expired || future) return;
    busy.current = false;
    const refresh = () => {
      if (busy.current || document.visibilityState === 'hidden') return;
      const read = ++version.current;
      inspect(triggers, card).catch(() => 'unknown' as const).then(next => {
        if (read !== version.current) return;
        // A removed or fired row no longer appears in GET. Never advertise
        // the same historical source as a new subscription again.
        setStatus(previous => {
          if (['inactive', 'already_met', 'metBefore', 'fired', 'expired', 'stale'].includes(previous)) return previous;
          return previous === 'active' && next === 'offer' ? 'inactive' : next;
        });
      });
    };
    const removed = (id: string, outcome: ClosedAlertStatus) => {
      if (id === card.artifact_id) {
        ++version.current;
        setStatus(outcome === 'already_met' ? 'metBefore' : outcome);
      } else refresh();
    };
    const unsubscribe = onWatchRemoved(triggers, removed);
    // The display fields intentionally contain no watch ID. Check the owner's
    // decision again after a change, never guess by matching a vessel name.
    const unwatch = card.voyage && subscribeVoyageChanges(() => {
      if (busy.current) changed.current = true;
      else refresh();
    });
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      ++version.current;
      document.removeEventListener('visibilitychange', refresh);
      unwatch?.();
      unsubscribe();
    };
  }, [card, expired, future, triggers]);

  // A keyboard activation replaces its button. Retain the reading position
  // without stealing focus from a buyer who moved to the editor meanwhile.
  const notice = useRef<HTMLParagraphElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (!restoreFocus.current || status === 'checking') return;
    restoreFocus.current = false;
    if (document.activeElement === document.body && !document.hidden) notice.current?.focus({ preventScroll: true });
  }, [status]);

  const run = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (busy.current || !ready || !prefill || Date.now() >= deadline || future) return;
    const check = status === 'unknown';
    if (!check && status !== 'offer') return;
    restoreFocus.current = event.detail === 0 && document.activeElement === event.currentTarget;
    changed.current = false;
    busy.current = true;
    const attempt = ++version.current;
    // Collapsing to a short progress message clamps the scroll range, which
    // can leave half the receipt below the fold at large text sizes.
    setPendingHeight(event.currentTarget.parentElement?.getBoundingClientRect().height);
    setStatus(check ? 'checking' : 'saving');
    try {
      let next: Status;
      if (check) next = await inspect(triggers, card);
      else {
        const receipt = await triggers.fromComparison(card, new Date(deadline).toISOString());
        if (attempt !== version.current) return;
        setFresh(receipt.comparison ?? undefined);
        next = receipt.trigger.watch_status;
      }
      // A pause can retire the alert after the server commits but before
      // its response arrives. Read the decision once. Never replay the POST.
      if (attempt === version.current && changed.current && (next === 'active' || next === 'offer')) {
        changed.current = false;
        const latestStatus = await inspect(triggers, card);
        next = changed.current ? 'unknown'
          : next === 'active' && latestStatus === 'offer' ? 'inactive' : latestStatus;
      }
      if (attempt === version.current) setStatus(next);
    } catch (error) {
      if (attempt === version.current) setStatus(failure(error));
    } finally {
      busy.current = false;
    }
  };

  const initial = status === 'checking' && pendingHeight === undefined;
  if (future || (initial && !(expired && voyage)) || (expired && status === 'offer' && !voyage)) return null;
  const state = expired && ['active', 'unknown', 'saving', 'offer', 'checking'].includes(status) ? 'expired' : status;
  const action = state === 'offer' || state === 'unknown';
  if (action && (!prefill || !ready)) return null;
  const params = {
    alternate: terms.alternate_port, goal: formatUsdDecimal(positiveGoal(terms)),
    amount: formatUsdDecimal(fresh?.result?.net_savings_usd), until: watchTime(deadline, i18n.language, voyage),
    vessel: voyage?.vessel, nest: false,
  };
  const named = voyage && ['offer', 'active', 'already_met', 'stale', 'inactive', 'expired'].includes(state);
  return (
    <div data-testid="port-savings-action" className="mt-1" data-monitor-status=""
      style={state === 'saving' || state === 'checking' ? { minHeight: pendingHeight } : undefined}>
      <p id={description} ref={notice} tabIndex={-1} role="status"
        className={voyage && state === 'active' ? 'text-sm' : undefined}>
        {t((named ? 'portVoyage.' : 'portSavings.') + state, params)}
      </p>
      {action && !expired && <button type="button" onClick={run} aria-describedby={description}
        className="desk-market-question text-sm">
        <Bell aria-hidden size={16} />{t(state === 'unknown' ? 'portSavings.check' : 'portSavings.start')}
      </button>}
      {voyage && ready && state === 'active' && <CancelAlert triggers={triggers} id={card.artifact_id}
        label={t('portVoyage.cancel', { ...params, planned: terms.planned_port })}
        onRemoved={() => { restoreFocus.current = true; }} />}
      {fresh && state === 'already_met' && <div className="desk-cost-actions text-sm">{latest(fresh)}</div>}
    </div>
  );
}
