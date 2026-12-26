import React, { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { DeskEvent, VoyageBalanceArtifact } from '../../api/deskTypes';
import type { HedgedVoyageWatch, OpenBalance } from '../../api/voyages';
import { compareDecimals, formatDecimal, formatUsdDecimal } from '../../format';
import { useOpenVoyage } from '../DeskActionsContext';

export function paired(pair: OpenBalance) {
  return compareDecimals(pair.fuel_needed_mt, pair.swap_open_mt) === 0;
}

export function bothZero(pair: OpenBalance) {
  return paired(pair) && compareDecimals(pair.fuel_needed_mt, '0') === 0;
}

export function amounts(pair: OpenBalance) {
  return { fuel: formatDecimal(pair.fuel_needed_mt), swap: formatDecimal(pair.swap_open_mt) };
}

/** A later watch revision alone cannot establish that this buyer's specific
 * review was approved. Check only its stored event after an interrupted POST. */
export function balanceDecision(event: DeskEvent, review: VoyageBalanceArtifact, row?: DeskEvent) {
  const recorded = row?.artifacts.length === 1 ? row.artifacts[0] : undefined;
  if (!row || row.thread_id !== event.thread_id || row.id !== event.id || row.seq !== event.seq
    || row.kind !== 'assistant_turn' || row.mode !== 'type' || row.content.reply_to !== event.content.reply_to
    || row.content.guard?.replaced !== false || row.content.stopped != null
    || recorded?.artifact_type !== 'voyage_balance'
    || Object.keys(review).some(key => recorded[key as keyof VoyageBalanceArtifact] !== review[key as keyof VoyageBalanceArtifact])) {
    return 'changed';
  }
  return recorded.confirmed_revision === review.revision + 1 ? 'approved' : 'pending';
}

export function SavedAmounts({ pair }: { pair: OpenBalance }) {
  const { t } = useTranslation('desk');
  return <>{t('balance.amounts', amounts(pair))}</>;
}

/** The server already asked one question with both reported amounts.
 * Confirming a changed match reuses the saved pricing terms, never its quotes. */
export function BalanceReview({ watch, review }: {
  watch: HedgedVoyageWatch; review: VoyageBalanceArtifact;
}) {
  const { t } = useTranslation('desk');
  const perTonne = (value: string) => t('voyages.perTonne', { amount: formatUsdDecimal(value) });
  return <>
    {watch.open_balance && <small>{t('balance.previous')} · <SavedAmounts pair={watch.open_balance} /></small>}
    {bothZero(review) ? <p>{t('balance.stop')}</p> : paired(review) ? <>
      <p>{watch.product} · {watch.delivery_window}</p>
      <p>{t('voyages.draftLong', { period: watch.hedge_period, entry: perTonne(watch.entry_usd_per_mt), nest: false })}</p>
      <p>{t('voyages.comparator')} · {t('voyages.' + watch.comparator)} {perTonne(watch.target_usd_per_mt)}</p>
      <small>{t('balance.manual')}</small>
    </> : <small>{watch.product} · {watch.delivery_window} · {watch.hedge_period}</small>}
  </>;
}

export function BalanceReceipt({ card, invitation, justSaved, latest }: {
  card: VoyageBalanceArtifact; invitation?: React.ReactNode; justSaved: boolean; latest: boolean;
}) {
  const { t } = useTranslation('desk');
  const open = useOpenVoyage();
  const note = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (justSaved && !document.hidden && document.activeElement === document.body) note.current?.focus({ preventScroll: true });
  }, [justSaved]);
  const label = t(paired(card) ? 'balance.matched' : 'balance.held', { ...amounts(card), vessel: card.vessel, nest: false });
  return <>
    <p role={justSaved ? 'status' : undefined} tabIndex={-1} ref={note} data-testid="voyage-balance-saved">{label}</p>
    <div className="voyage-saved-actions">
      {invitation && <details><summary>{t('voyages.originalMessage')}</summary>{invitation}</details>}
      {latest && open && <button type="button" data-testid="voyage-coverage-details" onClick={() => open(card.watch_id)}>
        {t('voyages.terms')}
      </button>}
    </div>
  </>;
}
