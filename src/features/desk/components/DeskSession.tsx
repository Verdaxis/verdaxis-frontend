import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { API_URL } from '../../../services/config';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import type { DeskApi } from '../api/deskApi';
import { hedgeReplyUntil } from '../api/hedgeReply';
import { physicalAlertMode } from '../api/physicalAlerts';
import { spreadAlertReference } from '../api/spreadAlert';
import { useCallCards } from '../hooks/useCallCards';
import type { VelaScreen } from '../hooks/useVelaScreen';
import type { DeskCapabilities, DeskThread } from '../api/deskTypes';
import { feedStreamAllowed, useEarlierFeed } from '../hooks/useDeskFeedStream';
import { DeskReloadOwner, forgetPendingTurn, type LadderReturn } from '../hooks/pendingTurn';
import { useDeskLive, useSettledApprovals } from '../hooks/useDeskLive';
import type { DeskVisit } from '../hooks/useDeskNotification';
import { hasAcceptedTurn, useDeskThread } from '../hooks/useDeskThread';
import { AnnualReplyTarget, briefReference } from './artifacts/MorningBriefReply';
import { useDeadlinePassed } from '../hooks/useDeadlinePassed';
import { deepLinkedEventId, deskLiveStore, matchesDeepLink, prepareChatTimeline } from '../liveUpdates';
import { bindMutedChat, useDeskVoice, VOICE_ERROR, voiceStartBlock } from '../voice/useDeskVoice';
import { voiceSocketUrl, type VoiceMode } from '../voice/voiceProtocol';
import {
  DeskActionsProvider,
  actionErrorKey,
  createExecutionActions,
  mandateActivationKind,
  type DeskActions,
} from './DeskActionsContext';
import {
  clearSubmittedDraft,
  DeskComposer, PriceReplyContext,
  ClarificationDraftContext,
  EMPTY_DRAFT,
  MAX_TEXT_LENGTH,
  type ComposerDraft,
  type ComposerVoice,
} from './DeskComposer';
import { DeskUnsent } from './DeskUnsent';
import { usePlanReview } from './usePlanReview';
import { PortMapScope } from './PortMapLink';
import { BookingClock } from './BookingClock';
import { DeskFeed } from './DeskFeed';
import { NextBooking } from './voyages/NextBooking';
import { VoyagePanel } from './voyages/VoyagePanel';
import { directPortReply, newPortTurnId } from '../api/portReply';
import { watchSource } from '../api/portSavings';
import { PriceQuestionContext } from './DeskPriceCheck';
import { DeskDraftScope, useDeskCardReply, useDeskDraft, useDeskDraftIds, useDeskSelection } from './DeskDraftScope';
import { DeskConversations } from './DeskConversations';
import { VoiceCallBar } from './VoiceCallBar';
import { createMandateActions } from './mandateActions';
import { ReceiptRuleContext, type OpenReceiptRule } from './artifacts/ExecutionReceiptCard';
import { secondaryButtonClass } from './artifacts/cardParts';

interface DeskSessionProps {
  screen?: VelaScreen;
  api: DeskApi;
  capabilities: DeskCapabilities;
  visit?: DeskVisit;
  prompt?: string;
  openRule?: OpenReceiptRule;
  returnReceipt?: string;
  returnLadder?: LadderReturn;
}

/**
 * How long after a call ends the thread loads again. The server can finish
 * saving the last turn of a call shortly after the socket closes, so one
 * later reload catches a turn that the first reload missed.
 */
export const CALL_END_RECHECK_MS = 1500;

/** How long a saved turn waits before it tries again while the user works in a card. */
const CARD_IN_USE_RETRY_MS = 500;

/**
 * True while a confirmation is open, or a card of the call holds input or runs
 * an action. The saved turn mounts its cards again, which would discard that.
 */
const cardInUse = () => document.querySelector(
  '[role="dialog"][aria-modal="true"], [data-testid="desk-live-artifacts"] [data-desk-busy]',
) !== null;

/**
 * Adds a dictated phrase to the draft, with a space between it and the text
 * before it. The result is cut to the composer's limit, as typing would be.
 */
export const appendDictation = (draft: string, phrase: string): string => {
  const joined = draft.trim() ? `${draft.trimEnd()} ${phrase}` : phrase;
  return joined.slice(0, MAX_TEXT_LENGTH);
};

export { deepLinkedEventId };

const canPrefill = (draft: ComposerDraft) => (
  draft.mode === 'type' && !draft.priceReply && !draft.text && !draft.attachedText && !draft.dictated
    && !draft.retry && !draft.unsent?.length && !draft.dictationInterrupted
);

/** The Desk conversation: the feed of the open thread, the voice status and the composer below it. */
export const DeskSession: React.FC<DeskSessionProps> = (props) => (
  <DeskDraftScope><SessionContent {...props} /></DeskDraftScope>
);

// Remount the voice connection, feed position and recovery cursor only on
// explicit navigation. Adopting a newly created thread keeps the active turn.
const SessionContent: React.FC<DeskSessionProps> = (props) => {
  const account = useContext(DeskReloadOwner);
  const [selectedId, choose, , hasBlankDraft] = useDeskSelection();
  // Carry only the picker entries across a switch. The new conversation
  // still reads its own messages, and a different account gets no previews.
  const [view, setView] = useState<{ key: number; api: DeskApi; generation: number; threads: DeskThread[] }>();
  const onChoose = useCallback((id: string | null, threads: DeskThread[]) => {
    forgetPendingTurn(account?.id);
    props.visit?.clear?.();
    choose(id, id === null && hasBlankDraft);
    const generation = getAuthGeneration();
    setView(current => ({ key: (current?.key ?? 0) + 1, api: props.api, generation, threads }));
  }, [account, choose, hasBlankDraft, props.api, props.visit]);
  const previous = selectedId !== undefined && view?.api === props.api && view.generation === getAuthGeneration()
    ? view.threads : undefined;
  return <Conversation key={view?.key} {...props} onChoose={onChoose} previous={previous} />;
};

const Conversation: React.FC<DeskSessionProps & {
  onChoose: (id: string | null, threads: DeskThread[]) => void;
  previous?: DeskThread[];
}> = ({
  api, capabilities, screen, onChoose, previous, visit, prompt, openRule, returnReceipt, returnLadder,
}) => {
  const restoreFocus = previous !== undefined;
  const { t } = useTranslation('desk');
  // A notification guides the opening view. Picking another conversation
  // should take the reader straight to its latest message.
  const [opening] = useState(() => ({
    ignored: restoreFocus ? visit?.key : undefined,
    fallback: restoreFocus || returnLadder ? null : deepLinkedEventId(window.location.search),
    ladder: !restoreFocus && !visit?.id ? returnLadder : undefined,
    // Return only to a cached receipt. It must not select a chat or force a full history read.
    receipt: !restoreFocus && returnReceipt ? { id: returnReceipt, key: visit?.key } : undefined,
  }));
  const linkedId = visit ? (visit.key === opening.ignored ? null : visit.id) : opening.fallback;
  const account = useContext(DeskReloadOwner);
  const [selectedId, select, bindNewThread, hasDraft, hasRetry, creation, hasEdits] = useDeskSelection();
  const thread = useDeskThread(api, {
    selectedId: opening.ladder?.threadId ?? selectedId,
    ladder: opening.ladder,
    hasEdits,
    linked: Boolean(linkedId),
    onCreated: (id) => {
      bindMutedChat(account, creation, id);
      bindNewThread(id);
    },
    creation,
    keyedCreation: capabilities.idempotent_thread_creation === true,
    firstThreadGuard: capabilities.first_thread_guard === true && capabilities.idempotent_thread_creation === true,
    needsHistory: (id) => Boolean(linkedId) || hasRetry(id) || Boolean(creation.review && selectedId == null),
  });
  const { send, sending, ensureThread, refresh, checkMandate } = thread;
  // Make this a normal chat selection only after confirming the exact card.
  const ladder = opening.ladder;
  useLayoutEffect(() => {
    if (ladder && thread.approvalEvent === ladder.eventId) select(ladder.threadId);
  }, [ladder, thread.approvalEvent, select]);
  // A refused blank chat stays a separate draft, but its caller's mute
  // still applies if they explicitly call the conversation shown for review.
  useLayoutEffect(() => {
    if (thread.reviewing && thread.threadId) bindMutedChat(account, creation, thread.threadId);
  }, [account, creation, thread.reviewing, thread.threadId]);
  const { sendText, answers, choiceMode, retryAction, locate, answerQuestion } = useDeskCardReply(
    thread.threadId, thread.sendCard, thread.events, capabilities.clarification_guard === true, thread.staleCard,
    thread.checkingMessage && thread.checkManually ? thread.recoveringTurnId : undefined,
  );
  const optionRef = useRef<HTMLButtonElement>(null);
  const revealChoice = useRef<((option: HTMLButtonElement) => void) | null>(null);
  const rejected = thread.staleCard ? locate(thread.failedId) : undefined;
  const returnChoice = useMemo(() => rejected && rejected.card === thread.staleCard
    ? { card: rejected.card, index: rejected.index, ref: optionRef } : undefined, [rejected, thread.staleCard]);
  // The proactive cards and receipts that the live feed stream delivered, shown in time order with the thread.
  const { feedEvents, earlierFeed: feedBoundary, unavailableLinkedId, proposals, orderActions, unresolvedOrders } = useDeskLive();
  useSettledApprovals(thread.loadState === 'ready' && account?.active ? account.id : undefined, proposals);
  const earlierFeed = useEarlierFeed(api, feedStreamAllowed(capabilities));
  // An isolated notification can arrive before the first page or beyond
  // an unresolved gap. Only an exhausted feed can use its oldest cached row.
  const cachedFeedStart = !feedBoundary && deskLiveStore.isFeedInitialized() ? feedEvents[0] : undefined;
  const hasFeed = feedEvents.length > 0;
  const timeline = useMemo(() => hasFeed ? prepareChatTimeline(thread.events) : null, [hasFeed, thread.events]);
  const events = useMemo(() => timeline?.(feedEvents) ?? thread.events, [thread.events, feedEvents, timeline]);
  const last = events.at(-1);
  const brief = useMemo(() => briefReference(last), [last]);
  const briefExpired = useDeadlinePassed(brief?.validUntil);
  const hedgeUntil = useMemo(() => capabilities.role === 'BUYER' ? hedgeReplyUntil(events, thread.threadId) : undefined,
    [capabilities.role, events, thread.threadId]);
  const hedgeExpired = useDeadlinePassed(hedgeUntil);
  // One state, so that every change applies to the newest text and dictated flag together.
  const [draft, setDraft] = useDeskDraft(EMPTY_DRAFT, thread.reviewing ? null : thread.threadId);
  const restoredId = draft.retry?.clientTurnId;
  // A later history read or an explicit retry may confirm an earlier send.
  // Only consume its restored draft if the user still hasn't edited it.
  useEffect(() => {
    if (!restoredId || !hasAcceptedTurn(thread.events, restoredId, undefined, draft.retry?.request)) return;
    setDraft((current) => current.retry?.clientTurnId === restoredId ? clearSubmittedDraft(current) : current);
  }, [restoredId, draft.retry, setDraft, thread.events]);
  const unsent = draft.unsent;
  // Remove the review action before the first paint that shows the saved reply.
  useLayoutEffect(() => {
    if (!unsent?.length || !thread.events.length) return;
    const accepted = new Set(unsent.filter((item) => hasAcceptedTurn(thread.events, item.clientTurnId, item.request.review_plan_id, item.request))
      .map((item) => item.clientTurnId));
    if (!accepted.size) return;
    setDraft((current) => ({ ...current, unsent: current.unsent?.filter((item) => !accepted.has(item.clientTurnId)) }));
  }, [unsent, setDraft, thread.events]);
  const removeUnsent = (id: string) => {
    setDraft((current) => ({ ...current, unsent: current.unsent?.filter((item) => item.clientTurnId !== id) }));
    thread.dismissError(id);
  };
  const textRef = useRef<HTMLTextAreaElement>(null);
  const suggestedText = useRef<string | null>(null);
  const replyAtPrice = useCallback((priceReply: NonNullable<ComposerDraft['priceReply']>) => {
    setDraft(current => current.retry || current.mode !== 'type' ? current : { ...current, priceReply, brief: undefined });
    textRef.current?.focus({ preventScroll: true });
  }, [setDraft]);
  const prefill = useCallback((text: string) => {
    suggestedText.current = text;
    setDraft((current) => canPrefill(current) ? { ...current, text } : current);
    textRef.current?.focus({ preventScroll: true });
  }, [setDraft]);
  // A short phone editor may fit only three lines. Reveal the new words
  // without moving focus or pulling someone away from an earlier line.
  const followDictation = useRef(false);
  const rememberDictationPosition = () => {
    const field = textRef.current;
    followDictation.current = !!field && field.scrollHeight - field.clientHeight - field.scrollTop <= 1;
  };
  useLayoutEffect(() => {
    const suggestion = suggestedText.current === draft.text;
    suggestedText.current = null;
    const follow = followDictation.current && draft.dictated;
    followDictation.current = false;
    if (!suggestion && !follow) return;
    const field = textRef.current;
    if (!field) return;
    if (suggestion) {
      if (document.activeElement !== field) return;
      // At larger text sizes a focused textarea can hide the inserted price
      // until the first keystroke. Reveal the caret once, after layout.
      field.setSelectionRange(field.value.length, field.value.length);
    }
    field.scrollTop = field.scrollHeight;
  }, [draft]);

  const focusNewChat = useRef(restoreFocus && selectedId === null);
  useLayoutEffect(() => {
    if (!focusNewChat.current || thread.loadState !== 'ready') return;
    focusNewChat.current = false;
    if (document.activeElement === document.body) textRef.current?.focus({ preventScroll: true });
  }, [thread.loadState]);
  const callEndRecheck = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const savedTurnRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The gateway has saved a checked answer before it sends it. The
  // history read can still lag, fail or contain only the caller's words.
  const afterCallSeq = useRef(0);
  const [checkedCall, keepCheckedCall] = useState<{
    heard: string; said: string; after: number; threadId: string | null; generation: number;
  }>();
  /** Clears the captions of the saved turns that the thread does not show yet. */
  const captionClears = useRef<(() => void)[]>([]);
  const callRead = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const reads = new AbortController();
    callRead.current = reads;
    return () => {
      reads.abort();
      callRead.current = null;
      captionClears.current = [];
      clearTimeout(callEndRecheck.current);
      clearTimeout(savedTurnRetry.current);
    };
  }, [api, account]);

  /** Loads the turns that a call saved, once no card is in use. */
  const loadSavedTurns = useCallback(async () => {
    clearTimeout(savedTurnRetry.current);
    const signal = callRead.current?.signal;
    if (!signal || signal.aborted) return;
    const clears = [...captionClears.current];
    const loaded = !cardInUse() && await refresh(signal, undefined, () => !cardInUse());
    if (signal.aborted) return;
    if (loaded) {
      clears.forEach((clear) => clear());
      captionClears.current = captionClears.current.filter((clear) => !clears.includes(clear));
    } else if (cardInUse()) {
      // Hangup clears the captions, but the saved turn is still due. Never
      // remount a confirmation or editor just because the call ended.
      clearTimeout(savedTurnRetry.current);
      savedTurnRetry.current = setTimeout(() => void loadSavedTurns(), CARD_IN_USE_RETRY_MS);
    }
  }, [refresh]);

  const voiceBlock = voiceStartBlock(capabilities, getMarketSupportContextId() !== null);

  const resolveVoiceUrl = useCallback(async (mode: VoiceMode, isActive?: () => boolean) => {
    const threadId = await ensureThread();
    if (isActive && !isActive()) throw new DOMException('Voice session ended', 'AbortError');
    // A ticket admits one socket, so each session start gets a new one.
    const { ticket } = mode === 'call' && capabilities.first_thread_guard && !thread.events.length
      ? await api.voice.ticket(threadId, mode, 0)
      : await api.voice.ticket(threadId, mode);
    return voiceSocketUrl({ apiBase: API_URL, pageUrl: window.location.href, threadId, mode, ticket, screen: !!screen && mode === 'call' });
  }, [api, ensureThread, capabilities.first_thread_guard, thread.events.length, screen]);

  const voice = useDeskVoice({
    threadId: thread.threadId,
    blankChat: creation,
    creationConflict: thread.reviewing && !thread.threadId,
    allowed: voiceBlock === null && thread.loadState === 'ready',
    resolveUrl: resolveVoiceUrl,
    onDictation: (phrase) => {
      rememberDictationPosition();
      setDraft((current) => ({ ...current, text: appendDictation(current.text, phrase), dictated: true }));
    },
    onDictationInterrupted: () => {
      // The warning can take a line from the editor after the last
      // confirmed words arrive. Keep a trailing price limit in view.
      rememberDictationPosition();
      setDraft((current) => ({ ...current, dictationInterrupted: true }));
    },
    // A call saves its turns and artifacts on the server; dictation saves nothing until Send.
    onShowView: screen?.show,
    onCheckedReply: (checked) => {
      keepCheckedCall(checked && { ...checked, after: afterCallSeq.current,
        threadId: thread.threadId, generation: getAuthGeneration() });
    },
    onTurnSaved: (clearCaptions, checked) => {
      if (checked) clearCaptions();
      else captionClears.current.push(clearCaptions);
      void loadSavedTurns();
    },
    onEnded: (mode, conflict) => {
      screen?.reset();
      captionClears.current = [];
      if (mode !== 'call') return;
      clearTimeout(callEndRecheck.current);
      // A refused creation already triggered its own read. A refused
      // ticket or first spoken turn must review the very same chat.
      if (conflict === 'DESK_ALREADY_STARTED') return;
      if (conflict === 'DESK_CONVERSATION_CHANGED') return thread.reviewCall();
      void loadSavedTurns();
      callEndRecheck.current = setTimeout(() => void loadSavedTurns(), CALL_END_RECHECK_MS);
    },
  });

  // Keep an interrupted draft's warning after a tab change or drawer close.
  // Active controls and other voice failures still take precedence.
  const barVoice = draft.dictationInterrupted && voice.state === 'idle' ? {
    ...voice,
    state: 'error' as const,
    error: VOICE_ERROR.dictationInterrupted,
    dismissError: () => setDraft((current) => ({ ...current, dictationInterrupted: false })),
  } : voice;

  // The keyboard trigger disappears or becomes disabled on activation.
  // Hand its focus to Mute or Stop without moving focus for a touch start.
  const [focusVoice, setFocusVoice] = useState(false);
  const { prepare, canReview, cards: reviewCards, typedReview } = usePlanReview(thread, capabilities, voice.active, unsent, setDraft);
  const session = useRef<HTMLDivElement>(null);
  const [heldReview, setHeldReview] = useState<{ draft: ComposerDraft; last: string | undefined }>();
  const reviewTypedBid = (text: string) => {
    const review = typedReview(text, id => {
      // An open cost editor or changed split charge disables this exact
      // button. A typed request must respect those unsaved changes too.
      const buttons = session.current?.querySelectorAll<HTMLButtonElement>('[data-review-plan]:enabled');
      return buttons?.length === 1 && buttons[0].dataset.reviewPlan === id;
    });
    if (review === 'blocked') {
      setHeldReview({ draft, last: thread.events.at(-1)?.id });
      textRef.current?.focus();
    }
    return review;
  };
  const showComparison = () => {
    const checks = session.current?.querySelectorAll<HTMLElement>('[data-desk-plan]');
    const latest = checks?.item(checks.length - 1);
    const target = latest?.querySelector<HTMLButtonElement>('[data-refresh-plan]:enabled') ?? latest;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'nearest' });
  };
  const retryPlan = thread.interruptedReview?.request.review_plan_id;
  const canRecheck = !!account?.active && !!prepare && capabilities.port_comparison_replies === true;
  const stalePort = !!thread.sendError && actionErrorKey(thread.sendError) === 'portComparison.changed';
  const retryLast = thread.interruptedPort && (!canRecheck || stalePort) ? undefined : retryPlan
    ? thread.retryLast && prepare && canReview?.(retryPlan) ? () => prepare(retryPlan) : undefined
    : thread.retryLast && thread.retryLastId ? retryAction(thread.retryLastId, thread.retryLast) : undefined;
  const cards = useCallCards(voice.liveArtifacts, thread.events, voiceBlock !== 'disabled', voice.priorOrders);
  const conflictingOrders = useMemo(() => cards.conflictingOrders.size
    ? new Set([...(thread.conflictingOrders ?? []), ...cards.conflictingOrders])
    : thread.conflictingOrders, [cards.conflictingOrders, thread.conflictingOrders]);
  const inCall = voice.active && voice.mode === 'call';
  const liveTurn = inCall && Boolean(voice.heard || voice.said || voice.state === 'thinking' || voice.state === 'speaking');
  // Reconcile against actual call rows, including reads made independently
  // on reconnect. A successful read of an earlier turn isn't an acknowledgement.
  const checkedCaptions = useMemo(() => {
    if (!checkedCall || liveTurn || !voice.mode || voiceBlock || checkedCall.threadId !== thread.threadId
      || checkedCall.generation !== getAuthGeneration()) return;
    const { after, heard, said } = checkedCall;
    let heardSaved = false;
    for (let i = thread.events.length - 1; i >= 0; i--) {
      const row = thread.events[i];
      if (row.seq <= after) break;
      if (row.thread_id !== checkedCall.threadId) continue;
      if (row.mode !== 'call') {
        if (row.kind === 'user_text' || row.kind === 'user_forwarded' || row.kind === 'user_voice') return;
        continue;
      }
      if (row.kind === 'user_voice' && row.content.text?.trim() === heard.trim()) heardSaved = true;
      if (row.kind === 'assistant_turn' && row.content.text?.trim() === said.trim()
        && (!heard || !row.content.heard || row.content.heard.trim() === heard.trim())) return;
    }
    return { heard: heardSaved ? '' : heard, said };
  }, [checkedCall, liveTurn, thread.events, thread.threadId, voice.mode, voiceBlock]);
  useLayoutEffect(() => {
    if (!liveTurn) afterCallSeq.current = thread.events.at(-1)?.seq ?? 0;
    if (checkedCall && !checkedCaptions) keepCheckedCall(undefined);
  }, [checkedCall, checkedCaptions, liveTurn, thread.events]);
  const startVoice = (event: React.MouseEvent<HTMLButtonElement>, mode: VoiceMode) => {
    screen?.reset();
    setFocusVoice(event.detail === 0 && document.activeElement === event.currentTarget);
    void voice.start(mode);
  };
  const composerVoice: ComposerVoice | undefined = voiceBlock === 'disabled' ? undefined : {
    blocked: voiceBlock !== null || thread.loadState !== 'ready',
    active: voice.active,
    dictating: voice.active && voice.mode === 'dictate',
    finishing: voice.state === 'finishing',
    interim: voice.mode === 'dictate' ? voice.heard : '',
    dictationShown: voice.dictationShown,
    onStartCall: event => startVoice(event, 'call'),
    onToggleDictation: event => {
      if (voice.active) voice.finishDictation();
      else startVoice(event, 'dictate');
    },
  };

  // Keep the original chat rows separate from the merged feed. Appending a
  // message needn't replace the action context on every mounted card.
  const chat = useRef({ id: thread.threadId, events: thread.events, last });
  useLayoutEffect(() => {
    chat.current = { id: thread.threadId, events: thread.events, last };
  }, [thread.threadId, thread.events, last]);

  const [voyagesOpen, setVoyagesOpen] = useState<{ watchId?: string }>();
  const canOpenVoyages = capabilities.enabled && capabilities.role === 'BUYER'
    && capabilities.watch_mode === 'manual' && !capabilities.paused && !voice.active;
  const openVoyage = useCallback((watchId?: string) => setVoyagesOpen({ watchId }), []);
  const closeVoyage = useCallback(() => setVoyagesOpen(undefined), []);
  const portRecheck = useMemo(() => {
    if (!canRecheck || thread.sendError || thread.running || thread.sending) return;
    const source = directPortReply(thread.events, thread.threadId, last);
    if (!source) return;
    const send = () => {
      const active = chat.current;
      if (active.id !== thread.threadId || active.last !== last
        || directPortReply(active.events, active.id, active.last)?.card !== source.card) return;
      const retry = {
        clientTurnId: newPortTurnId(),
        request: { mode: 'type' as const, text: t('portComparison.recheck'), port_comparison_id: source.card.artifact_id },
      };
      // Only an uncertain send gets a retry. It retains both IDs and never
      // falls into the free-text editor, even if another draft has started.
      void thread.sendCard(retry, () => setDraft(current => ({
        ...current, unsent: [...(current.unsent ?? []), retry],
      })));
    };
    return { ...source, send };
  }, [canRecheck, last, thread.events, thread.threadId, thread.sendError, thread.running, thread.sending, thread.sendCard, setDraft, t]);
  const portSource = useMemo(() => !stalePort && capabilities.port_savings === true && account?.active && prepare
    && capabilities.proactive_enabled
    ? watchSource(thread.events, thread.threadId, capabilities.port_voyage_savings === true) : undefined,
  [stalePort, capabilities.port_savings, capabilities.port_voyage_savings, capabilities.proactive_enabled,
    account?.active, prepare, thread.events, thread.threadId]);
  const currentReply = thread.loadState === 'ready' && !thread.sendError && !thread.running
    && !sending && last === thread.events.at(-1);
  const actions = useMemo<DeskActions>(() => {
    const alerts = physicalAlertMode(capabilities);
    const approval = { api, account, hasPasskey: capabilities.has_passkey };
    const mandates = createMandateActions({ ...approval, accumulationStrategies: capabilities.accumulation_strategies });
    const generation = getAuthGeneration();
    return {
      ...createExecutionActions(approval),
      conflictingOrders,
      activationKind: mandateActivationKind(capabilities),
      accumulationStrategies: capabilities.accumulation_strategies === true,
      mandatePauseActions: mandateActivationKind(capabilities) ? approval : undefined,
      alertDraftApi: mandateActivationKind(capabilities) ? api : undefined,
      portRecheck,
      portSavings: portSource ? { source: portSource, triggers: api.triggers } : undefined,
      bookMonitoring: canOpenVoyages && capabilities.book_monitoring === true && capabilities.spread_monitoring !== true,
      spreadMonitoring: canOpenVoyages && capabilities.spread_monitoring === true,
      openVoyage: canOpenVoyages ? openVoyage : undefined,
      physicalVoyages: canOpenVoyages ? capabilities.physical_voyages : undefined,
      reviewVoyageBalances: account?.active && canOpenVoyages
        ? { allowed: currentReply && capabilities.voyage_balances === true, read: api.threads.eventRange }
        : undefined,
      physicalOfferAlerts: account?.active && alerts ? {
        triggers: api.triggers, paused: alerts === 'paused',
        canCreate: alerts === 'active' && canOpenVoyages && currentReply,
      } : undefined,
      checkPhysicalOffers: canOpenVoyages && typeof capabilities.physical_voyages === 'boolean'
        && capabilities.procurement_enabled === true,
      checkMandate,
      readBid: account?.active && capabilities.enabled && !capabilities.paused && capabilities.role === 'BUYER'
        ? api.proposals.getForEvent : undefined,
      checkAlertPrice: capabilities.enabled && capabilities.proactive_enabled && !capabilities.paused
        ? api.checkAlertPrice : undefined,
      checkProposal: async (artifact) => {
        const { id, events } = chat.current;
        const event = events.find(row => row.artifacts.includes(artifact));
        if (!id || !event?.id || event.thread_id !== id || artifact.status !== 'unknown'
          || generation !== getAuthGeneration() || getMarketSupportContextId()) {
          throw new Error('The proposal is outside the current conversation.');
        }
        const proposal = await api.proposals.getForEvent(artifact.proposal_id, id, event.id);
        if (generation !== getAuthGeneration() || getMarketSupportContextId()
          || chat.current.id !== id || !chat.current.events.includes(event)) {
          throw new Error('The conversation changed while checking the proposal.');
        }
        return proposal;
      },
      activateMandateProposal: mandates.activateMandateProposal,
      discardMandateProposal: mandates.discardMandateProposal,
      sendText,
      prepareReviewBid: prepare,
      canReviewPlan: canReview,
      clarificationAnswers: answers,
      choiceMode,
      returnChoice,
      sending,
      paused: capabilities.paused,
    };
  }, [account, api, capabilities, portSource, portRecheck, canOpenVoyages, currentReply, openVoyage, checkMandate, prepare, canReview, sendText, answers, choiceMode, returnChoice, sending, conflictingOrders]);

  const choose = useCallback((id: string | null) => onChoose(id, thread.threads), [onChoose, thread.threads]);
  const draftIds = useDeskDraftIds(thread.threads, thread.loadState === 'unavailable' ? thread.threadId : null);
  const loading = thread.loadState === 'loading';
  // Keep the exact textarea mounted when a rejected card refreshes the same chat.
  // Its draft can be edited during the read, while Send and voice stay blocked.
  const refreshing = loading && Boolean(thread.staleCard && thread.threadId);
  const choices = loading ? previous : thread.threads;
  const picker = choices && (
    <DeskConversations
      threads={choices}
      activeId={loading ? selectedId ?? null : thread.threadId}
      hasDraft={hasDraft}
      reviewing={thread.reviewing}
      draftIds={draftIds}
      restoreFocus={restoreFocus}
      loading={loading}
      disabled={sending || voice.active}
      onChoose={choose}
    />
  );
  const sendError = thread.sendError !== null ? actionErrorKey(thread.sendError) : null;
  const alreadyAnswered = sendError === 'clarification.stale' && thread.staleCard && answers.has(thread.staleCard);
  const reviewNotice = sendError === 'errors.firstUse' || sendError === 'clarification.stale';
  const reviewError = sendError === 'errors.generic'
    && unsent?.some((item) => item.clientTurnId === thread.failedId);
  // A first-use conflict keeps its own editor even after a successful send.
  // Wait for review and protect a separate parked draft in the open chat.
  const reviewPending = thread.reviewing && (!thread.threadId || (sendError && sendError !== 'clarification.stale')
    || draftIds.includes(thread.threadId));
  const available = thread.loadState === 'ready' && !reviewPending && !thread.running && !retryLast
    && !sending && !capabilities.paused && !voice.active && canPrefill(draft);
  const suggestion = available && !(thread.threadId && hasRetry(thread.threadId)) ? prefill : null;
  // Snapshot a single navigation intent, then wait for the selected chat's
  // own draft to load. Never replace a parked draft or submit a suggestion.
  const incoming = useRef(restoreFocus ? undefined : prompt);
  const [protectedDraft, protect] = useState<ComposerDraft>();
  useLayoutEffect(() => {
    if (!incoming.current || thread.loadState !== 'ready') return;
    const text = incoming.current;
    incoming.current = undefined;
    if (suggestion) suggestion(text);
    else if (!canPrefill(draft)) {
      protect(draft);
      textRef.current?.focus({ preventScroll: true });
    }
  }, [draft, suggestion, thread.loadState]);

  // A deliberate jump replaces the notification for the next fresh draft.
  // The composer keeps the original event for a question already underway.
  const [replyLink, setReplyLink] = useState<{ visit: string; eventId: string | null }>();
  const linkKey = linkedId && (visit?.key ?? linkedId);
  const spreadLink = linkKey && replyLink?.visit === linkKey ? replyLink.eventId : linkedId;
  const selectReplyLink = useCallback((eventId: string | null) => {
    if (linkKey) setReplyLink({ visit: linkKey, eventId });
  }, [linkKey]);

  if (thread.loadState === 'error' || thread.loadState === 'unavailable') {
    const unavailable = thread.loadState === 'unavailable';
    return (
      <>
        {unavailable && picker}
        <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm">
          <p>{t(unavailable ? 'session.chatUnavailable' : 'session.loadError')}</p>
          <button type="button" className={secondaryButtonClass} onClick={() => void thread.reload()}>
            {t('actions.retry')}
          </button>
        </div>
      </>
    );
  }

  // An earlier card's failed choice keeps its retry ID. A different choice
  // may still fill the empty editor after first-use review has cleared.
  const clearNotice = (text: string) => {
    if (thread.failedId) thread.dismissError(thread.failedId);
    prefill(text);
  };
  const followUp = available && thread.threadId
    ? (sendError === 'clarification.stale' ? clearNotice : prefill) : null;
  const showQuestion = () => {
    const option = optionRef.current;
    if (!option || option.disabled || !thread.failedId) return;
    revealChoice.current?.(option);
    thread.dismissError(thread.failedId);
  };
  const empty = events.length === 0 && voice.liveArtifacts.length === 0 && !sending;
  const examples = empty && suggestion
    ? {
      role: capabilities.role,
      alerts: capabilities.proactive_enabled,
      procurement: capabilities.enabled && capabilities.procurement_enabled,
      voyages: canOpenVoyages,
      onSelect: suggestion,
    }
    : undefined;

  const canReply = thread.loadState === 'ready' && !thread.running && !reviewPending && !retryLast
    && !sending && !sendError && !voice.active;
  const replyTarget = canReply && capabilities.annual_brief_replies === true && capabilities.procurement_enabled === true
    && capabilities.proactive_enabled && capabilities.role === 'BUYER' && !capabilities.paused
    && !briefExpired && (!linkedId || linkedId === brief?.id) ? brief : undefined;
  const spreadContext = canReply && account?.active && capabilities.spread_alert_context === true
    && (actions.spreadMonitoring || actions.bookMonitoring) && !thread.reviewing && !thread.recoveringTurnId
    && !ladder && !opening.receipt && !thread.approvalEvent
    ? {
      scope: JSON.stringify([account.id, getAuthGeneration(), thread.threadId, actions.spreadMonitoring]),
      target: spreadAlertReference(
        spreadLink ? feedEvents.find(item => matchesDeepLink(item, spreadLink)) : feedEvents.at(-1),
        last, !!spreadLink, actions.spreadMonitoring ? 'crossing' : 'book_crossing',
      ),
    }
    : undefined;
  return (
    <DeskActionsProvider value={actions}>
      <div ref={session} className="desk-session flex min-h-0 flex-1 flex-col">
        {picker}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <PortMapScope scopeKey={thread.threadId} comparisonPort={draft.priceReply?.port}>
          <PriceReplyContext.Provider value={draft.mode === 'type' && !draft.retry && !draft.pendingSend &&
            !capabilities.paused && !draft.attachedText && !draft.brief ? replyAtPrice : null}>
          {!loading && capabilities.role === 'BUYER' && capabilities.watch_mode === 'manual' && !capabilities.paused && <BookingClock events={events} session={session} />}
          {loading ? (
            <div role="status" className="flex min-h-0 flex-1 items-center justify-center gap-2 overflow-hidden text-sm text-slate-500">
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
              {t('session.loading')}
            </div>
          ) : <>
            {linkedId && unavailableLinkedId === linkedId && !events.some((event) => matchesDeepLink(event, linkedId)) && (
              <p role="status" className="px-3 py-2 text-sm text-slate-600 dark:text-slate-300">
                {t('session.alertUnavailable')}
              </p>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto">
              <PriceQuestionContext.Provider value={suggestion}>
                <ClarificationDraftContext.Provider value={followUp}>
                  <ReceiptRuleContext.Provider value={voice.active ? undefined : openRule}>
                    <AnnualReplyTarget.Provider value={replyTarget?.id}>
                      <DeskFeed revealChoice={revealChoice} events={events} sending={sending} liveArtifacts={voice.liveArtifacts}
                        threadId={thread.threadId} role={capabilities.role}
                        linkedId={linkedId ?? thread.approvalEvent} visitKey={visit?.key} onWatchJump={selectReplyLink}
                        returnLadder={!linkedId && ladder && thread.approvalEvent === ladder.eventId ? ladder.groupId : undefined}
                        receiptId={!thread.recoveringTurnId && opening.receipt?.key === visit?.key ? opening.receipt?.id : undefined}
                        recoveringTurnId={thread.recoveringTurnId} answerQuestion={answerQuestion}
                        earlierFeed={earlierFeed} cachedFeedStart={cachedFeedStart}
                        voiceActive={voice.active} callCards={cards}
                        captions={checkedCaptions ?? (inCall ? { heard: voice.heard, said: voice.said } : undefined)} examples={examples} earlier={thread.earlier} pending={thread.pending} />
                    </AnnualReplyTarget.Provider>
                  </ReceiptRuleContext.Provider>
                </ClarificationDraftContext.Provider>
              </PriceQuestionContext.Provider>
            </div>
            {thread.running && (
              <div role="status" className="flex items-center gap-2 px-3 py-1 text-sm text-slate-600 dark:text-slate-300">
                {thread.checkManually ? (
                  <button type="button" className={secondaryButtonClass} onClick={thread.checkNow}>
                    {t(thread.checkingMessage ? 'session.checkMessage' : 'session.checkReply')}
                  </button>
                ) : t(thread.checkingMessage ? 'session.checkingMessage' : 'session.awaitingReply')}
              </div>
            )}
            {retryLast && !capabilities.paused && !unsent?.some((item) => item.clientTurnId === thread.retryLastId) && (
              <div role="status" className="flex items-center justify-between gap-2 px-3 py-1 text-sm">
                {t('session.interrupted')}
                <button type="button" className={secondaryButtonClass} onClick={retryLast}>
                  {t('actions.retry')}
                </button>
              </div>
            )}
            {reviewNotice && (
              <div className={`flex flex-wrap items-center justify-between gap-x-2 px-3 pb-1 text-sm text-slate-600 dark:text-slate-300
                ${sendError === 'clarification.stale' ? 'desk-stale-reply' : ''}`}>
                <p role="status">{t(alreadyAnswered ? 'clarification.answered' : sendError)}</p>
                {sendError === 'clarification.stale' && returnChoice && (
                  <span aria-hidden="true" className="hidden">{t('clarification.unsent')}</span>
                )}
                {sendError === 'clarification.stale' && returnChoice && !capabilities.paused && (
                  <button type="button" onClick={showQuestion}
                    className="min-h-10 font-semibold text-teal-800 hover:underline dark:text-teal-300">
                    {t('clarification.view')}
                  </button>
                )}
              </div>
            )}
            {sendError && !reviewNotice && !reviewError && (
              <p role="alert" className="px-3 pb-1 text-xs text-red-700 dark:text-red-300">
                {t(sendError)}
              </p>
            )}
            {unsent && unsent.length > 0 && !sending && (
              <DeskUnsent messages={unsent} alert={reviewError} disabled={capabilities.paused || voice.active || Boolean(thread.running)}
                reviewCards={reviewCards} canReview={canReview} allowPortRecheck={canRecheck}
                onDismiss={removeUnsent}
                onRetry={async ({ request, clientTurnId }) => {
                  if (request.port_comparison_id !== undefined) {
                    if (!canRecheck) return;
                    const result = await thread.sendCard({ request, clientTurnId });
                    if (result) setDraft(current => ({ ...current,
                      unsent: current.unsent?.filter(item => item.clientTurnId !== clientTurnId) }));
                    return;
                  }
                  if (request.review_plan_id !== undefined) {
                    await prepare?.(request.review_plan_id);
                    return;
                  }
                  if (await send(request, clientTurnId)) removeUnsent(clientTurnId);
                }}
              />
            )}
            {protectedDraft === draft && (
              <p role="status" className="desk-protected-draft px-3 pb-1 text-xs">{t('session.keptDraft')}</p>
            )}
            {heldReview?.draft === draft && heldReview.last === thread.events.at(-1)?.id && (
              <div className="flex flex-wrap items-center gap-x-3 px-3 text-sm">
                <p role="status" className="min-w-0 flex-[1_1_11rem]">{t('procurement.chooseCheck')}</p>
                <button type="button" className={secondaryButtonClass} onClick={showComparison}>
                  {t('procurement.showCheck')}
                </button>
              </div>
            )}
            {account?.active && capabilities.booking_attention && capabilities.proactive_enabled && canOpenVoyages
              && thread.loadState === 'ready' && !linkedId && !ladder && !opening.receipt && !thread.approvalEvent
              && <NextBooking owner={account.id} session={session} feed={feedEvents} onOpen={openVoyage}
                quiet={!suggestion || !!voyagesOpen || !!sendError || !!thread.recoveringTurnId || !!thread.reviewing
                  || !!orderActions.size || !!unresolvedOrders.size || protectedDraft === draft || heldReview?.draft === draft
                  || !!last?.artifacts.some(card => card.artifact_type === 'order_proposal'
                    && (proposals.get(card.proposal_id)?.status ?? card.status) === 'pending')} />}
            {voiceBlock !== 'disabled' && (
              <VoiceCallBar voice={barVoice} blocked={voiceBlock !== null} focusOnStart={focusVoice}
                screen={screen} cards={cards} />
            )}
          </>}
          {(!loading || refreshing) && (
            <DeskComposer
              textRef={textRef}
              hedgeHint={!!suggestion && !!hedgeUntil && !hedgeExpired}
              draft={draft}
              briefChanged={sendError === 'briefing.changed'}
              brief={replyTarget}
              spreadContext={spreadContext}
              onDraftChange={setDraft}
              onSend={(request, id) => {
                selectReplyLink(null);
                return send(request, id);
              }}
              onReview={reviewTypedBid}
              sending={sending || refreshing}
              disabled={capabilities.paused}
              voice={composerVoice}
              openVoyages={canOpenVoyages ? openVoyage : undefined}
            />
          )}
          </PriceReplyContext.Provider>
          </PortMapScope>
        </div>
      </div>
      {canOpenVoyages && voyagesOpen && <VoyagePanel watchId={voyagesOpen.watchId} initialView="details"
        onClose={closeVoyage} onCompose={suggestion ? text => {
        // Close the modal before focusing the composer so mobile keyboards open.
        closeVoyage();
        suggestion(text);
        requestAnimationFrame(() => textRef.current?.focus({ preventScroll: true }));
      } : undefined} />}
    </DeskActionsProvider>
  );
};
