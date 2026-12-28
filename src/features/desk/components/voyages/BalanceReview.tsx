import React, { useId, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { DeskEvent, VoyageBalanceArtifact } from '../../api/deskTypes';
import type { HedgedVoyageWatch, OpenBalance } from '../../api/voyages';
import { compareDecimals, formatDecimal, formatUsdDecimal, sumDecimals } from '../../format';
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
  const status = useId();
  const note = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const receipt = note.current;
    if (!receipt || !justSaved || document.hidden || document.activeElement !== document.body) return;
    receipt.focus({ preventScroll: true });
    // Replacing a long review can leave the chat pinned to its final links.
    // Reveal the result once, without moving the page or the composer.
    const viewport = receipt.closest('.desk-log')?.parentElement;
    if (!viewport?.clientHeight) return;
    const bounds = viewport.getBoundingClientRect();
    const message = receipt.getBoundingClientRect();
    if (message.top < bounds.top + 4 || message.bottom > bounds.bottom) {
      viewport.scrollTop += message.top - bounds.top - 4;
    }
  }, [justSaved]);
  const { fuel_needed_mt: fuel, swap_open_mt: swap, vessel } = card;
  // Both strings are validated non-negative amounts, including exact fractions.
  const match = paired(card);
  const difference = sumDecimals([swap, '-' + fuel]);
  const gap = formatDecimal(difference?.replace(/^-/, '').replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1'));
  const key = match ? 'matched' : compareDecimals(fuel, '0') === 0 ? 'swapOnly'
    : compareDecimals(swap, '0') === 0 ? 'fuelOnly' : difference?.startsWith('-') ? 'moreFuel' : 'moreSwap';
  const label = t('balance.' + key, { ...amounts(card), gap, vessel, nest: false });
  return <>
    <p role={justSaved ? 'status' : undefined} tabIndex={-1} ref={note} data-testid="voyage-balance-saved" className="voyage-balance-receipt"
      aria-describedby={status}>{label}</p>
    <small id={status}>{t(match ? 'balance.fresh' : 'balance.held')}</small>
    <div className="voyage-saved-actions">
      <details>
        <summary>{t(invitation ? 'voyages.originalMessage' : 'voyages.savedTerms')}</summary>
        {invitation || <SavedAmounts pair={card} />}
      </details>
      {latest && open && <button type="button" data-testid="voyage-coverage-details" onClick={() => open(card.watch_id)}>
        {t('voyages.terms')}
      </button>}
    </div>
  </>;
}
