import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import type { CompliantCostArtifact, DeskCapabilities } from '../api/deskTypes';
import { reviewTurnId } from '../api/reviewPlan';
import type { useDeskThread } from '../hooks/useDeskThread';
import type { Retry } from '../hooks/useReplyRecovery';
import type { ComposerDraft } from './DeskComposer';
import { coversRequest, hasBidTerms, reviewDeadline } from './artifacts/procurementPlan';

type Thread = Pick<ReturnType<typeof useDeskThread>, 'threadId' | 'events' | 'interruptedReview' | 'sendCard' | 'sending' | 'running' | 'loadState'>;

// Match the whole request. Even a small extra condition belongs to chat.
function asksForBidReview(text: string) {
  return /^(?:please )?(?:draft|prepare) (?:that|this|the suggested|the recommended) bid for (?:me to )?review[.!]?$/i
    .test(text.replace(/[ \t]+/g, ' '))
    || /^(?:请)?(?:准备|起草)(?:这笔|那笔|建议的|推荐的)买单(?:供我|给我)(?:审核|审阅)[。！!]?$/u.test(text);
}

/** A saved ranking has one review request. A failed request goes to the
 * read-only retry list, never the editable composer or its next message. */
export function usePlanReview(
  { threadId, events, interruptedReview, sendCard, sending, running, loadState }: Thread,
  capabilities: DeskCapabilities,
  voiceActive: boolean,
  unsent: Retry[] | undefined,
  setDraft: Dispatch<SetStateAction<ComposerDraft>>,
) {
  const { t } = useTranslation('desk');
  const enabled = !!threadId && loadState === 'ready' && capabilities.enabled && capabilities.procurement_enabled
    && !voiceActive && !capabilities.paused && capabilities.role === 'BUYER';
  const [refused, setRefused] = useState<ReadonlySet<string>>(() => new Set());
  const { cards, attempts, eligible, typedId, hasPlans } = useMemo(() => {
    const cards = new Map<string, CompliantCostArtifact>();
    const attempts = new Map<string, Retry>();
    const closed = new Set<string>();
    const duplicate = new Set<string>();
    let hasPlans = false;
    const eligible = new Map<string, { observed: number; deadline: number }>();
    // A review must immediately follow the saved answer. Only an interrupted
    // review with the same ID can resume from the previous sequence number.
    const last = events.at(-1);
    const resuming = interruptedReview && last?.client_turn_id === interruptedReview.clientTurnId;
    const source = resuming ? events.at(-2) : last;
    const reviewable = source?.kind === 'assistant_turn' && source.thread_id === threadId
      && (source.mode === 'type' || source.mode === 'dictate') && source.content?.reply_to
      && source.content.guard?.replaced === false && source.content.stopped == null
      && (!resuming || source.seq + 1 === last?.seq);
    for (const event of events) {
      if (event.thread_id !== threadId) continue;
      if (event.kind === 'assistant_turn' && event.mode !== 'proactive') {
        for (const card of event.artifacts) {
          if (card.artifact_type !== 'compliant_cost_ranking') continue;
          if (cards.has(card.artifact_id)) duplicate.add(card.artifact_id);
          if (card.recommendation) hasPlans = true;
          cards.set(card.artifact_id, card);
        }
      }
      const planId = event.content?.review_plan_id;
      if (!planId) continue;
      // The thread already validates the interrupted turn's pairing, type,
      // original ID and text. Earlier attempts cannot resume here.
      if (resuming && event === last && interruptedReview.request.review_plan_id === planId) {
        attempts.set(planId, interruptedReview);
      } else closed.add(planId);
    }
    for (const retry of unsent ?? []) {
      const id = retry.request.review_plan_id;
      if (id && !attempts.has(id)) attempts.set(id, retry);
    }
    if (reviewable) {
      for (const card of source.artifacts) {
        if (card.artifact_type !== 'compliant_cost_ranking') continue;
        const plan = card.recommendation;
        const id = card.artifact_id;
        if (!reviewTurnId(id) || duplicate.has(id) || closed.has(id) || (resuming && interruptedReview.request.review_plan_id !== id)
          || !plan || !hasBidTerms(plan) || !coversRequest(plan, card.quantity_mt)) continue;
        eligible.set(id, { observed: Date.parse(plan.observed_at), deadline: reviewDeadline(plan) });
      }
    }
    // A button explicitly names its card. "That bid" must be unambiguous
    // and cannot replace an unanswered request with a different message.
    const bids = source?.artifacts.filter(card => card.artifact_type === 'compliant_cost_ranking'
      || card.artifact_type === 'order_proposal' || card.artifact_type === 'ladder_proposal');
    const id = bids?.length === 1 && !resuming ? bids[0].artifact_id : undefined;
    const typedId = id && !attempts.has(id) ? id : undefined;
    return { cards, attempts, eligible, typedId, hasPlans };
  }, [events, interruptedReview, threadId, unsent]);

  // The original card watches its own expiry. Also retire a retry while it
  // is open in the unanswered message dialog or interruption banner.
  const [clock, setClock] = useState(Date.now);
  const next = Math.min(...Array.from(eligible, ([id, plan]) => attempts.has(id) ? plan.deadline : Infinity)
    .filter(deadline => deadline > clock));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setClock(Date.now()), Math.min(2_000_000_000, Math.max(0, next - Date.now())));
    return () => clearTimeout(timer);
  }, [next, clock]);

  const canReview = useCallback((id: string) => {
    const plan = eligible.get(id);
    const now = Date.now();
    return !!enabled && !refused.has(id) && !!plan && now >= plan.observed && now < plan.deadline;
  }, [enabled, eligible, refused]);

  const pending = useRef<{ id: string; result: Promise<boolean> } | null>(null);
  const prepare = useCallback(async (id: string, text?: string) => {
    if (pending.current) return pending.current.id === id && pending.current.result;
    if (sending || running || !canReview(id)) return false;
    const previous = attempts.get(id);
    const retry: Retry = previous ?? {
      clientTurnId: reviewTurnId(id)!,
      request: { text: text ?? t('procurement.reviewMessage'), mode: 'type', review_plan_id: id },
    };
    const result = sendCard(retry, () => {
      setDraft(current => current.unsent?.some(item => item.clientTurnId === retry.clientTurnId)
        ? current : { ...current, unsent: [...(current.unsent ?? []), retry] });
    }).then(outcome => {
      if (outcome === 'stale') setRefused(current => new Set(current).add(id));
      if (outcome && previous) {
        setDraft(current => current.unsent?.length
          ? { ...current, unsent: current.unsent.filter(item => item.clientTurnId !== retry.clientTurnId) } : current);
      }
      return outcome === true;
    }).finally(() => { pending.current = null; });
    pending.current = { id, result };
    return result;
  }, [attempts, canReview, running, sendCard, sending, setDraft, t]);

  const typedReview = (text: string, ready: (id: string) => boolean) => {
    if (!hasPlans || !asksForBidReview(text)) return;
    if (!typedId || !canReview(typedId) || pending.current || sending || running || !ready(typedId)) {
      return 'blocked' as const;
    }
    return { planId: typedId, result: prepare(typedId, text) };
  };

  return { prepare: enabled ? prepare : undefined, canReview: enabled ? canReview : undefined, cards, typedReview };
}
