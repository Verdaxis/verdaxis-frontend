import { useEffect, useState } from 'react';
import { getAuthGeneration } from '../../../services/authToken';
import type { DeskEvent, DeskTurnInput } from '../api/deskTypes';
import { isReviewTurnId, matchesReview } from '../api/reviewPlan';
import { isPortTurnId, matchesPortReply } from '../api/portReply';
import { matchesAnnualReply } from '../api/annualReply';
import { matchesSpreadReply } from '../api/spreadAlert';

export interface Retry {
  request: Omit<DeskTurnInput, 'client_turn_id'>;
  clientTurnId: string;
}

export function findClientTurn(events: DeskEvent[], clientTurnId: string) {
  return events.find((event) => event.client_turn_id === clientTurnId
    && (event.kind === 'user_text' || event.kind === 'user_voice' || event.kind === 'user_forwarded'));
}

function interruptedTurn(event: DeskEvent): Retry | undefined {
  if (event.turn_state !== 'interrupted' || !event.client_turn_id || event.mode === 'call') return;
  const { text, attached_untrusted_text: attached, review_plan_id: planId } = event.content;
  if (!text?.trim()) return;
  if (event.content.spread_alert_id != null) {
    const request = { text, mode: 'type' as const, spread_alert_id: event.content.spread_alert_id };
    if (!matchesSpreadReply(event, request) || isPortTurnId(event.client_turn_id) || isReviewTurnId(event.client_turn_id)) return;
    return { clientTurnId: event.client_turn_id, request };
  }
  if (event.content.port_comparison_id != null || isPortTurnId(event.client_turn_id)) {
    const request = { text, mode: 'type' as const, port_comparison_id: event.content.port_comparison_id ?? undefined };
    if (!matchesPortReply(event, request)) return;
    return { clientTurnId: event.client_turn_id, request };
  }
  if (event.content.annual_brief_id != null) {
    const request = { text, mode: 'type' as const, annual_brief_id: event.content.annual_brief_id,
      ...(event.content.annual_brief_language && { annual_brief_language: event.content.annual_brief_language }) };
    if (!matchesAnnualReply(event, request) || isReviewTurnId(event.client_turn_id)) return;
    return { clientTurnId: event.client_turn_id, request };
  }
  if (planId != null || isReviewTurnId(event.client_turn_id)) {
    if (!planId || !matchesReview(event, planId)) return;
    return { clientTurnId: event.client_turn_id, request: { text, mode: 'type', review_plan_id: planId } };
  }
  const mode = event.kind === 'user_forwarded' ? 'forwarded' : event.kind === 'user_voice' ? 'dictate' : 'type';
  return {
    clientTurnId: event.client_turn_id,
    request: { text, mode, ...(attached != null ? { attached_untrusted_text: attached } : {}) },
  };
}

/**
 * Pair each reply with its own question. A read can straddle another turn or a
 * call. Include unfinished questions in the next page to get the new attempt
 * state and the final transcript. Older servers only expose the call mode.
 */
export function turnProgress(events: DeskEvent[]) {
  const pending = new Map<string, DeskEvent>();
  const completed = new Set<string>();
  let last: DeskEvent | undefined;
  for (const event of events) {
    if (event.kind === 'assistant_turn' && event.content?.reply_to) {
      pending.delete(event.content.reply_to);
      completed.delete(event.content.reply_to);
    }
    if (event.kind !== 'user_text' && event.kind !== 'user_voice' && event.kind !== 'user_forwarded') continue;
    last = event;
    if (event.turn_state === 'completed' && event.client_turn_id) completed.add(event.id);
    if (event.turn_state === 'running' || event.turn_state === 'interrupted'
      || (event.turn_state == null && event.mode === 'call')) pending.set(event.id, event);
  }
  let cursor = events.at(-1)?.seq;
  let running: string | undefined;
  for (const event of pending.values()) {
    if (event.turn_state === 'interrupted') continue;
    cursor = Math.min(cursor ?? event.seq, event.seq - 1);
    if (event.turn_state === 'running') {
      running = event.id;
      break;
    }
  }
  const missingReply = completed.values().next().value;
  return { cursor, running, missingReply, retry: last && pending.has(last.id) ? interruptedTurn(last) : undefined };
}

// Space the checks over a full four-minute server lease. No writes or
// overlapping polls. Leave a manual check if the network stays down.
const MAX_CHECKS = 24;
const CHECK_TIMEOUT_MS = 10_000;

export function useReplyRecovery(
  running: string | undefined, refresh: (signal: AbortSignal) => Promise<unknown>, maxChecks = MAX_CHECKS,
) {
  const [exhausted, setExhausted] = useState<{ id: string; check: () => void }>();
  useEffect(() => {
    setExhausted(undefined);
    if (!running) return;
    const generation = getAuthGeneration();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let checks = 0;
    let pending: AbortController | undefined;
    const id = running;
    async function check() {
      if (stopped || pending || generation !== getAuthGeneration() || document.hidden || !navigator.onLine) return;
      const controller = new AbortController();
      pending = controller;
      const timeout = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
      const aborted = new Promise<void>(resolve => {
        controller.signal.addEventListener('abort', () => resolve(), { once: true });
      });
      checks++;
      try {
        // A custom transport may never settle, even after cancellation.
        await Promise.race([refresh(controller.signal), aborted]);
      } finally {
        clearTimeout(timeout);
        pending = undefined;
        schedule();
      }
    }
    function schedule() {
      clearTimeout(timer);
      if (stopped || pending || generation !== getAuthGeneration()) return;
      if (checks >= maxChecks) {
        setExhausted({ id, check });
        return;
      }
      if (document.hidden || !navigator.onLine) return;
      timer = setTimeout(check, Math.min(12_000, 1000 * 2 ** checks));
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('online', schedule);
    return () => {
      stopped = true;
      pending?.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('online', schedule);
    };
  }, [running, refresh, maxChecks]);
  return exhausted && exhausted.id === running ? exhausted.check : undefined;
}
