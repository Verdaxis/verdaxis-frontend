import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DeskApiError, type DeskApi, UNEXPECTED_RESPONSE_CODE, withDeskDeadline } from '../api/deskApi';
import { earlierOrderPairs, matchesEarlierOrder, type EarlierOrders } from '../api/earlierOrder';
import { notifyVoyageChange } from '../api/voyages';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import type { DeskEvent, DeskThread, DeskTurnInput } from '../api/deskTypes';
import { isReviewTurnId, matchesReview, reviewTurnId } from '../api/reviewPlan';
import { isPortTurnId, matchesPortReply, validPortReply } from '../api/portReply';
import { isBriefId, isNetVolume, matchesAnnualReply } from '../api/annualReply';
import { matchesSpreadReply, validSpreadReply } from '../api/spreadAlert';
import { findClientTurn, turnProgress, useReplyRecovery, type Retry } from './useReplyRecovery';
import { mergeEvents } from './mergeEvents';
import type { ScreenContext } from '../voice/screenContext';
import { parseScreenView, type ScreenView } from '../voice/screenView';
import { useMandateHistory } from './useMandateHistory';
import { needsOrderRecovery } from '../liveUpdates';
import { restoreApproval } from './useDeskLive';
import { deskLadderStatus } from '../ladderStatus';
import {
  type DeskAccount, type LadderReturn, DeskReloadOwner, forgetApproval, forgetPendingTurn, pendingAfterReload, rememberPendingTurn,
  pendingApprovals, forgetApprovalTarget, forgetLadder,
} from './pendingTurn';

export type ThreadLoadState = 'loading' | 'ready' | 'error' | 'unavailable';

export type TurnRequest = Omit<DeskTurnInput, 'client_turn_id'>;
export type TurnOutcome = boolean | 'stale';

export type PendingQuestion = Pick<TurnRequest, 'text' | 'mode' | 'clarification' | 'review_plan_id' | 'port_comparison_id'
  | 'annual_brief_id' | 'annual_brief_language' | 'spread_alert_id'> & {
  clientTurnId: string;
  after: number;
};

interface PostGap { after: number; through: number }

interface ActiveTurn {
  account: DeskAccount | undefined;
  question: PendingQuestion;
  generation: number;
  thread: Promise<string>;
  response: Promise<DeskEvent[]>;
  uncertain?: boolean;
}

// Switching tabs unmounts DeskSession. Keep only the in-flight request, scoped
// to this API and sign-in, so the next mount can observe the same answer.
const activeTurns = new WeakMap<DeskApi, ActiveTurn>();

function currentTurn(api: DeskApi, account: DeskAccount | undefined): ActiveTurn | undefined {
  const turn = activeTurns.get(api);
  return turn?.generation === getAuthGeneration() && turn.account === account ? turn : undefined;
}

// A message sent before switching to Orders owns the next Desk mount
// until it settles. Orders itself cannot start a conversation turn.
export function useOutstandingDeskSend(api: DeskApi) {
  const account = useContext(DeskReloadOwner);
  const [waiting, setWaiting] = useState(() => currentTurn(api, account)?.response);
  useEffect(() => {
    if (!waiting) return;
    const release = () => setWaiting(undefined);
    void waiting.then(release, release);
  }, [waiting]);
  return !!waiting;
}

// The first probe waits for 45 seconds and a visible, connected tab.
// Arm the second before the read, so a quick reconnect during the read
// counts too. Only a real interruption followed by a return qualifies.
function waitForProbe(signal: AbortSignal, when: 'slow' | 'return'): Promise<void> {
  return new Promise(resolve => {
    let away = when === 'slow';
    const check = () => {
      if (document.hidden || !navigator.onLine) away = true;
      else if (away) resolve();
    };
    const listen = () => {
      document.addEventListener('visibilitychange', check, { signal });
      window.addEventListener('offline', check, { signal });
      window.addEventListener('online', check, { signal });
      check();
    };
    if (when === 'return') return listen();
    const timer = setTimeout(listen, 45_000);
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  });
}

/** Older history may only identify a completed turn through its paired answer. */
export function hasAcceptedTurn(events: DeskEvent[], clientTurnId: string, planId?: string, request?: TurnRequest): boolean {
  const user = findClientTurn(events, clientTurnId);
  if (planId && (!user || !matchesReview(user, planId))) return false;
  if (request?.annual_brief_id && (!user || !matchesAnnualReply(user, request))) return false;
  if (request?.port_comparison_id && (!user || !matchesPortReply(user, request))) return false;
  if (request && user && !matchesSpreadReply(user, request)) return false;
  return Boolean(user && (user.turn_state === 'running' || user.turn_state === 'completed'
    || events.some((event) => event.kind === 'assistant_turn' && event.content?.reply_to === user.id)));
}

function refusedReview(error: unknown) {
  return error instanceof DeskApiError && (error.code === 'DESK_PLAN_CHANGED'
    || error.code === 'DESK_PLAN_NOT_FOUND' || error.code === 'DESK_REVIEW_UNAVAILABLE');
}

// Lives with the blank draft. A reopened drawer can join an existing request
// or reuse its ID on an explicit retry, without persisting the draft itself.
export interface BlankCreation {
  clientThreadId?: string;
  explicitFresh?: boolean;
  onlyIfEmpty?: boolean;
  review?: { threadId?: string };
  pending?: Promise<DeskThread>;
}

/** The app beside a typed chat. */
export interface TypedNavigation {
  /** Forgets the last view and reports the current page. */
  begin: () => ScreenContext;
  show: (view: ScreenView) => void;
}

interface Conversation {
  creation?: BlankCreation;
  keyedCreation?: boolean;
  firstThreadGuard?: boolean;
  /** Undefined selects the most recent open chat. Null starts an empty one. */
  selectedId: string | null | undefined;
  hasEdits?: boolean;
  linked?: boolean;
  ladder?: LadderReturn;
  onCreated: (id: string) => void;
  /** A deep link or restored retry may refer to any earlier event. */
  needsHistory?: (threadId: string) => boolean;
}

export interface EarlierMessages {
  pinned?: EarlierOrders;
  verifyingOrders?: boolean;
  threadId: string;
  before: number;
  loading: boolean;
  error: boolean;
  load: () => void;
}

function unsupportedCursor(error: unknown) {
  return error instanceof DeskApiError && error.code === 'INVALID_DESK_REQUEST'
    && (error.status === 400 || error.status === 422);
}

/** A catch-up overlaps the submitted pair. Verify their identity before the
 * normal merge projects any matching outcomes onto the original terms. */
function mergeGap(current: DeskEvent[], fresh: DeskEvent[], threadId: string, through: number) {
  if (!fresh.some(row => row.seq === through)) return current;
  const at = new Map(current.map(row => [row.seq, row]));
  const ids = new Set(current.map(row => row.id));
  const turns = new Set(current.map(row => row.client_turn_id));
  for (const row of fresh) {
    if (row.thread_id !== threadId || typeof row.id !== 'string' || !row.id.trim()) return current;
    const known = at.get(row.seq);
    if (known) {
      if (known.id !== row.id || known.kind !== row.kind || known.mode !== row.mode
        || (row.content?.reply_to && known.content?.reply_to && row.content.reply_to !== known.content.reply_to)
        || (row.client_turn_id && known.client_turn_id && row.client_turn_id !== known.client_turn_id)) return current;
      continue;
    }
    if (ids.has(row.id) || (row.client_turn_id && turns.has(row.client_turn_id))) return current;
    ids.add(row.id);
    turns.add(row.client_turn_id);
  }
  return mergeEvents(current, fresh);
}

/** One mounted conversation, including a blank chat until the first send. */
export function useDeskThread(api: DeskApi, conversation?: Conversation, navigation?: TypedNavigation) {
  // A late answer must not move the page after the chat is closed.
  const beside = useRef<TypedNavigation | undefined>(undefined);
  useEffect(() => {
    beside.current = navigation;
    return () => { beside.current = undefined; };
  }, [navigation]);
  const initial = useRef(conversation);
  const creation = useRef<BlankCreation>(conversation?.creation ?? {}).current;
  const account = useContext(DeskReloadOwner);
  // Keep the rejected first-use editor separate from any draft that already
  // belongs to the winning chat. A different selection uses its own editor.
  const [reviewing, setReviewing] = useState(
    () => !!creation.review && initial.current?.selectedId == null,
  );
  const callReview = useRef<string | null>(null);
  // Every refusal needs a fresh read, even twice in the same conversation.
  const [reviewTarget, setReviewTarget] = useState<{ id: string; staleCard?: string }>();
  const [recoveringTurnId, setRecoveringTurnId] = useState<string>();
  const [approvalEvent, setApprovalEvent] = useState<string>();
  const [threads, setThreads] = useState<DeskThread[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [events, setEvents] = useState<DeskEvent[]>([]);
  const [loadState, setLoadState] = useState<ThreadLoadState>('loading');
  const [before, setBefore] = useState<number>();
  const [pinned, setPinned] = useState<EarlierOrders>();
  const [conflict, setConflict] = useState<{ ids: ReadonlySet<string>; through: number }>();
  const [paging, setPaging] = useState<'ready' | 'loading' | 'error'>('ready');
  const reading = useRef<AbortController | null>(null);
  const [question, setQuestion] = useState<ActiveTurn['question']>();
  const sending = question !== undefined;
  // A remount or refresh can already include the saved question while
  // the POST is awaiting its reply. Older servers can omit client IDs.
  const pending = useMemo(() => {
    if (!question || findClientTurn(events, question.clientTurnId)) return;
    const saved = events.some((event) => !event.client_turn_id && event.seq > question.after
      && (event.kind === 'user_text' || event.kind === 'user_voice' || event.kind === 'user_forwarded')
      && event.content.text === question.text);
    return saved ? undefined : question;
  }, [events, question]);
  const [gap, setGap] = useState<PostGap>();
  const [failure, setFailure] = useState<{ id: string; error: unknown; planId?: string; reference?: TurnRequest }>();
  const threadIdRef = useRef<string | null>(null);
  const freshThread = useRef<string | null>(null);
  // Advance only after a history read. A submitted turn can skip intervening events.
  const afterSeq = useRef<number | undefined>(undefined);
  // The thread creation in flight. Concurrent callers (a voice start and a text send) share it.
  const pendingEnsureRef = useRef<Promise<string> | null>(null);

  const observe = useCallback(async (turn: ActiveTurn): Promise<TurnOutcome> => {
    setQuestion(turn.question);
    setFailure(undefined);
    try {
      const result = await turn.response;
      if (account?.active === false || turn.generation !== getAuthGeneration()) return false;
      // Explicit retry can start a new lease on an earlier user event.
      const recovered = turnProgress(result);
      if (recovered.running) setRecoveringTurnId(turn.question.clientTurnId);
      else forgetPendingTurn(account?.id, turn.question.clientTurnId);
      if (recovered.running && recovered.cursor !== undefined && afterSeq.current !== undefined) {
        afterSeq.current = Math.min(afterSeq.current, recovered.cursor);
      }
      // The list route owns previews of existing chats. For a just-created
      // chat only, mirror its 72-character rule on the first accepted event.
      // A voice or forwarded opening must never contribute a preview.
      const id = freshThread.current;
      if (id) {
        freshThread.current = null;
        const first = result[0];
        if (first?.seq === 1 && first.kind === 'user_text' && first.content.attached_untrusted_text == null) {
          const preview = Array.from(first.content.text?.trim() ?? '').slice(0, 72).join('');
          setThreads(current => current.map(item => item.id === id ? { ...item, preview } : item));
        }
      }
      setEvents((current) => mergeEvents(current, result));
      // A successful POST returns just our pair. Another device can write
      // before the question or between it and the answer. An explicit retry
      // of a question already shown only needs to account for its answer.
      const after = Math.max(turn.question.after, afterSeq.current ?? 0);
      const [user, answer] = result;
      if (result.length === 2 && answer.kind === 'assistant_turn'
        && (user.seq > after + 1 || answer.seq > Math.max(after, user.seq) + 1)) {
        setGap(previous => ({ after: Math.min(after, previous?.after ?? after), through: answer.seq }));
      }
      return true;
    } catch (error) {
      if (account?.active !== false && turn.generation === getAuthGeneration() && !getMarketSupportContextId()) {
        if (turn.uncertain) setRecoveringTurnId(turn.question.clientTurnId);
        const planId = turn.question.review_plan_id;
        const reference = turn.question.port_comparison_id || turn.question.spread_alert_id ? turn.question : undefined;
        setFailure({ id: turn.question.clientTurnId, error, planId, reference });
        if (turn.question.port_comparison_id && error instanceof DeskApiError && error.code === 'PORT_COMPARISON_CHANGED') return 'stale';
        if (planId && refusedReview(error)) return 'stale';
        const id = threadIdRef.current;
        if (id && error instanceof DeskApiError && error.status === 409) {
          if (turn.question.clarification && error.code === 'DESK_CLARIFICATION_STALE') {
            setLoadState('loading');
            setReviewTarget({ id, staleCard: turn.question.clarification.artifact_id });
            return 'stale';
          }
          if (error.code === 'DESK_CONVERSATION_CHANGED') setReviewTarget({ id });
        }
      }
      return false;
    } finally {
      if (activeTurns.get(api) === turn) activeTurns.delete(api);
      setQuestion(undefined);
    }
  }, [account, api]);

  const latestLoad = useRef(0);
  const owner = useRef(getAuthGeneration());
  const load = useCallback(async () => {
    const version = ++latestLoad.current;
    const generation = getAuthGeneration();
    if (reviewTarget && (account?.active === false || owner.current !== generation || getMarketSupportContextId())) return;
    const isCurrent = () => version === latestLoad.current && generation === getAuthGeneration() && account?.active !== false;
    reading.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    reading.current = controller;
    setGap(undefined);
    setPaging('ready');
    setBefore(undefined);
    setLoadState('loading');
    try {
      const turn = currentTurn(api, account);
      const blank = initial.current?.selectedId == null;
      const review = blank ? creation.review : undefined;
      const [available, activeId] = await Promise.all([api.threads.list(signal), turn?.thread.catch(() => null)]);
      if (!isCurrent()) return;
      // A reopened drawer can read an empty list while the first create is
      // still pending. Its refusal needs a new list before choosing a chat.
      if (blank && !review && creation.review) {
        setReviewing(true);
        return;
      }
      // A failed creation leaves the restored draft in the blank editor.
      const selected = callReview.current ?? reviewTarget?.id ?? review?.threadId ?? (turn ? activeId ?? null : initial.current?.selectedId);
      const latest = available.find((thread) => thread.status === 'open')?.id ?? null;
      // A different device can advance another conversation while this tab
      // reloads. A direct alert or an explicit picker choice still wins.
      const implicit = !review && selected === undefined && !initial.current?.linked;
      let resume = implicit ? pendingAfterReload(account?.id) : undefined;
      const { refs, target } = pendingApprovals(account?.id);
      if (initial.current?.hasEdits || initial.current?.linked) forgetApprovalTarget(account?.id);
      // An interrupted message owns the scroll target. It does not settle
      // an interrupted order in the same conversation.
      let approval = implicit && !initial.current?.hasEdits && (!resume || resume.threadId === target?.threadId)
        ? target : undefined;
      const destination = resume?.threadId ?? approval?.threadId;
      let saved: Awaited<ReturnType<typeof api.threads.history>> | undefined;
      if (destination) {
        const target = available.find(item => item.id === destination);
        if (!target) {
          try {
            saved = await api.threads.history(destination, signal);
          } catch (error) {
            if (!(error instanceof DeskApiError && error.code === 'THREAD_NOT_FOUND')) throw error;
          }
          if (!isCurrent()) return;
        }
        if ((target ?? saved?.thread)?.status !== 'open') {
          if (resume) forgetPendingTurn(account?.id, resume.clientTurnId);
          resume = undefined;
          approval = undefined;
          saved = undefined;
        }
      }
      const id = review ? review.threadId ?? latest
        : selected === undefined ? resume?.threadId ?? approval?.threadId ?? latest : selected;
      if (review && !id) throw new Error('The existing Desk is unavailable.');
      const listed = available.find((thread) => thread.id === id);
      let choices = available;
      let history: DeskEvent[] = [];
      let earliest: number | undefined;
      let orders: EarlierOrders | undefined;
      if (id) {
        // The recent list is bounded. An older selection still has its own
        // history and draft. Only an explicit new chat uses the blank slot.
        const unavailable = () => {
          if (!isCurrent()) return;
          setThreads(available.filter((thread) => thread.id !== id));
          setThreadId(id);
          setLoadState('unavailable');
        };
        if (listed && listed.status !== 'open') return unavailable();
        try {
          if (saved) {
            choices = [...available, saved.thread];
            history = saved.events;
          } else if (!callReview.current && !reviewTarget?.staleCard && listed?.recent_history === true
            && !turn && !initial.current?.needsHistory?.(id)) {
            const page = await api.threads.recent(id, signal, !resume && !initial.current?.linked);
            history = page.events;
            const missingApproval = refs.some(target => target.threadId === id
              && !history.some(row => row.id === target.eventId) && !page.earlierOrder?.some(row => row.id === target.eventId));
            if (page.hasEarlier && (missingApproval || (resume && !findClientTurn(history, resume.clientTurnId)))) {
              history = await api.threads.events(id, undefined, signal);
            } else if (page.hasEarlier) {
              // Never page from a pinned order: the gap ends at the first tail event.
              earliest = history[0].seq;
              orders = page.earlierOrder;
              if (orders) history = [...orders, ...history];
            }
          } else if (listed) history = await api.threads.events(id, undefined, signal);
          else {
            const saved = await api.threads.history(id, signal);
            if (saved.thread.status !== 'open') return unavailable();
            choices = [...available, saved.thread];
            history = saved.events;
          }
        } catch (error) {
          if (error instanceof DeskApiError && error.code === 'THREAD_NOT_FOUND') return unavailable();
          throw error;
        }
      }
      if (!isCurrent()) return;
      // A first-call rejection guarantees an existing event. An empty
      // replica read cannot safely reopen the call controls yet.
      if (callReview.current && !history.length) throw new Error('New messages unavailable.');
      // An explicit return must resolve the listed row in its original
      // assistant turn. Never substitute a sibling ladder or release the
      // interrupted guard when this history response disagrees.
      const ladder = initial.current?.ladder;
      if (ladder && !turn && !threadIdRef.current) {
        const ref = refs.find(item => 'groupId' in item && item.groupId === ladder.groupId);
        const answers = history.filter(item => item.id === ladder.eventId);
        const [answer] = answers;
        const cards = answer?.artifacts.filter(item => item.artifact_type === 'ladder_proposal'
          && item.ladder_group_id === ladder.groupId);
        const card = cards?.[0];
        if (!ref || id !== ladder.threadId || ref.threadId !== id || ref.eventId !== ladder.eventId
          || answers.length !== 1 || answer.thread_id !== id || answer.kind !== 'assistant_turn' || answer.mode === 'proactive'
          || cards?.length !== 1 || card?.artifact_type !== 'ladder_proposal'
          || card.rows[ladder.index]?.proposal_id !== ladder.proposalId
          || card.rows.filter(row => row.proposal_id === ladder.proposalId).length !== 1) {
          setThreads(available);
          setLoadState('unavailable');
          return;
        }
        approval = ref;
      }
      // Navigation selects at most one card. Independently verify every
      // interrupted approval against its original event in this chat.
      let linkedEvent: string | undefined;
      for (const ref of refs) {
        if (ref.threadId !== id) continue;
        const answer = history.find(row => row.id === ref.eventId && row.thread_id === id && row.kind === 'assistant_turn');
        if ('proposalId' in ref) {
          const card = answer?.artifacts.find(item => item.artifact_type === 'order_proposal'
            && item.proposal_id === ref.proposalId);
          if (card && approval === ref) linkedEvent = answer?.id;
          // A legacy status lookup can fail on an otherwise valid card.
          if (card?.artifact_type === 'order_proposal' && (card.status === 'pending' || card.status === 'unknown')) {
            restoreApproval(ref, card);
          } else if (card?.artifact_type !== 'order_proposal' || !needsOrderRecovery(card)) {
            forgetApproval(account?.id, ref.proposalId);
          }
        } else {
          const group = answer?.artifacts.find(item => item.artifact_type === 'ladder_proposal'
            && item.ladder_group_id === ref.groupId);
          if (group && approval === ref) linkedEvent = answer?.id;
          if (group?.artifact_type === 'ladder_proposal' && group.rows.some(row => row.status === 'pending')) {
            deskLadderStatus.track(ref.groupId, group.rows, group, { threadId: ref.threadId, eventId: ref.eventId });
          } else forgetLadder(account?.id, ref.groupId);
        }
      }
      setApprovalEvent(resume ? undefined : linkedEvent);
      // The list can reveal a successful create whose response never arrived.
      // Move the blank draft before anyone can edit the same chat separately.
      if (review && id) {
        review.threadId = id;
        setReviewing(true);
      } else if (id && id === creation.clientThreadId) initial.current?.onCreated(id);
      setThreads(choices);
      owner.current = generation;
      threadIdRef.current = id;
      setThreadId(id);
      setRecoveringTurnId(activeId ? turn?.question.clientTurnId : resume?.clientTurnId);
      afterSeq.current = turnProgress(history).cursor;
      setBefore(earliest);
      setPinned(orders);
      setConflict(undefined);
      setEvents(history);
      setLoadState('ready');
      if (turn && activeId) void observe(turn);
    } catch {
      if (isCurrent()) setLoadState('error');
    } finally {
      if (reading.current === controller) reading.current = null;
    }
  }, [account, api, creation, observe, reviewTarget]);

  useEffect(() => {
    void load();
    return () => {
      latestLoad.current += 1;
      reading.current?.abort();
      reading.current = null;
    };
  }, [load, reviewing]);

  // Keep the backward cursor independent of the one for incoming replies.
  const earlier = useMemo<EarlierMessages | undefined>(() => {
    if (before === undefined || !threadId || loadState !== 'ready') return;
    const version = latestLoad.current;
    const isCurrent = () => latestLoad.current === version && threadIdRef.current === threadId
      && owner.current === getAuthGeneration() && account?.active !== false;
    const load = async () => {
      if (reading.current || !isCurrent()) return;
      const controller = new AbortController();
      reading.current = controller;
      setPaging('loading');
      const timer = setTimeout(() => controller.abort(), 10_000);
      // If validation fails in transport we do not yet know how far the
      // response reached. Require coverage of the remaining earlier orders.
      let through = Math.min(before - 1, pinned?.[0].seq ?? before);
      try {
        const { signal } = controller;
        let legacy = false;
        const page = await api.threads.earlier(threadId, before, signal, Boolean(pinned)).catch(async (error) => {
          if (!isCurrent() || signal.aborted || !unsupportedCursor(error)) throw error;
          legacy = true;
          return api.threads.legacyEarlier(threadId, before, signal, Boolean(pinned));
        });
        signal.throwIfAborted();
        if (!isCurrent()) return;
        // The previous page advertised more history. Preserve the cursor
        // if an incomplete response contradicts it.
        if (page.events.length === 0 || (pinned && !matchesEarlierOrder(pinned, page.events, before, page.hasEarlier, legacy))) {
          if (page.events.length) through = page.hasEarlier ? page.events[0].seq : 1;
          throw new DeskApiError('Conflicting earlier messages.', 502, UNEXPECTED_RESPONSE_CODE);
        }
        // A smaller retry (for example on another server's byte limit)
        // can validate a shorter range without reaching the disputed turn.
        setConflict(prior => prior && page.hasEarlier && page.events[0].seq > prior.through ? prior : undefined);
        // A retry in another tab can have started since the initial read.
        // Poll its original event even if the retry fails without an answer.
        const pending = turnProgress(page.events);
        if (pending.running && pending.cursor !== undefined && afterSeq.current !== undefined) {
          afterSeq.current = Math.min(afterSeq.current, pending.cursor);
        }
        // Reconcile an overlapping settlement onto the already-reviewed terms.
        setEvents((current) => pinned ? mergeEvents(current, page.events) : mergeEvents(page.events, current));
        setBefore(page.hasEarlier ? page.events[0].seq : undefined);
        setPaging('ready');
      } catch (error) {
        // A failed legacy proposal check can leave other checks in flight.
        controller.abort();
        if (!isCurrent()) return;
        if (error instanceof DeskApiError && error.code === 'THREAD_NOT_FOUND') {
          setThreads((current) => current.filter((thread) => thread.id !== threadId));
          setLoadState('unavailable');
        } else {
          // A network error alone says nothing about the reviewed terms. A
          // conflicting page must suspend both actions until a clean retry.
          if (pinned && error instanceof DeskApiError && error.code === UNEXPECTED_RESPONSE_CODE) {
            const ids = new Set<string>();
            for (const [, answer] of earlierOrderPairs(pinned)) {
              const order = answer.artifacts[0];
              if (order?.artifact_type === 'order_proposal') ids.add(order.proposal_id);
            }
            setConflict(prior => ({ ids, through: Math.min(prior?.through ?? through, through) }));
          }
          setPaging('error');
        }
      } finally {
        clearTimeout(timer);
        if (reading.current === controller) reading.current = null;
      }
    };
    return { threadId, before, pinned, verifyingOrders: Boolean(conflict), loading: paging === 'loading', error: paging === 'error', load };
  }, [account, api, before, conflict, loadState, paging, pinned, threadId]);

  /**
   * The ID of the open thread. A user with no open thread gets a new one, and
   * calls made while it is being created all receive that same thread.
   */
  const ensureThread = useCallback((): Promise<string> => {
    if (threadIdRef.current) return Promise.resolve(threadIdRef.current);
    if (pendingEnsureRef.current) return pendingEnsureRef.current;
    if (!creation.pending) {
      if (initial.current?.keyedCreation) creation.clientThreadId ??= crypto.randomUUID();
      creation.onlyIfEmpty ??= initial.current?.firstThreadGuard === true && !creation.explicitFresh;
      const request = creation.clientThreadId
        ? creation.onlyIfEmpty
          ? api.threads.create(undefined, creation.clientThreadId, true)
          : api.threads.create(undefined, creation.clientThreadId)
        : api.threads.create();
      creation.pending = request;
      void request.catch((error) => {
        if (creation.onlyIfEmpty && error instanceof DeskApiError && error.status === 409
          && error.code === 'DESK_ALREADY_STARTED') creation.review = {};
        if (creation.pending === request) creation.pending = undefined;
      });
    }
    const pendingCreation = creation.pending;
    const activation = (async () => {
      try {
        const thread = await pendingCreation;
        if (account?.active === false || owner.current !== getAuthGeneration()) throw new DOMException('Session changed', 'AbortError');
        initial.current?.onCreated(thread.id);
        setThreads((current) => [thread, ...current.filter((item) => item.id !== thread.id)]);
        freshThread.current = thread.id;
        threadIdRef.current = thread.id;
        setThreadId(thread.id);
        return thread.id;
      } catch (error) {
        // Never resolve the original request with another ID. Its caller
        // would immediately POST the message or start the microphone.
        if (creation.review && account?.active !== false && owner.current === getAuthGeneration()) {
          setReviewing(true);
        }
        throw error;
      } finally {
        pendingEnsureRef.current = null;
      }
    })();
    pendingEnsureRef.current = activation;
    return activation;
  }, [account, api, creation]);

  useEffect(() => {
    // A closed voice session may still be creating this blank chat. Join
    // that request without starting a new one or asking for a voice ticket.
    if (loadState === 'ready' && !threadId && creation.pending) void ensureThread().catch(() => {});
  }, [creation, ensureThread, loadState, threadId]);

  const progress = useMemo(() => turnProgress(events), [events]);
  // A legacy response may omit turn_state. While the merged conversation
  // still has a pending reply, keep reading its question even in that case.
  const runningCursor = progress.running ? progress.cursor : undefined;

  /** Adds events that the server saved outside a text turn, for example during a voice call. */
  const refresh = useCallback(async (signal?: AbortSignal, skipped?: PostGap, mayApply?: () => boolean) => {
    const id = threadIdRef.current;
    const version = latestLoad.current;
    const isCurrent = () => version === latestLoad.current && owner.current === getAuthGeneration()
      && account?.active !== false && !getMarketSupportContextId();
    if (!id || !isCurrent()) return;
    try {
      const from = skipped?.after ?? (afterSeq.current !== undefined && runningCursor !== undefined
        ? Math.min(afterSeq.current, runningCursor) : afterSeq.current);
      const fresh = await api.threads.events(id, from, signal);
      if (signal?.aborted || !isCurrent()) return;
      if (threadIdRef.current !== id || fresh.length === 0 || (mayApply && !mayApply())) return false;
      if (skipped) {
        // Keep the forward cursor available for earlier unfinished turns.
        if ((afterSeq.current ?? 0) < skipped.through) {
          setEvents(current => mergeGap(current, fresh, id, skipped.through));
        }
        return;
      }
      const cursor = turnProgress(fresh).cursor;
      // A slower first read must not restore a partial transcript after the recheck.
      if ((cursor ?? 0) < (afterSeq.current ?? 0)) return;
      // An earlier page or a retry may have uncovered a running question
      // while this request was in flight. It hasn't been checked by this read.
      if ((afterSeq.current ?? 0) >= (from ?? 0)) afterSeq.current = cursor;
      setEvents((current) => mergeEvents(current, fresh));
      return true;
    } catch {
      // The feed keeps what it shows; the next load adds the missing events.
    }
  }, [account, api, runningCursor]);

  // A missing answer or a gap in the returned pair needs one tail read.
  // A running reply already has a poll that covers the same range.
  useEffect(() => {
    if ((!progress.missingReply && !gap) || progress.running || sending || loadState !== 'ready') return;
    const skipped = progress.missingReply ? undefined : gap;
    if (skipped && (afterSeq.current ?? 0) >= skipped.through) {
      setGap(undefined);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4_000);
    void refresh(controller.signal, skipped).finally(() => {
      clearTimeout(timer);
      if (gap && !controller.signal.aborted) setGap(pending => pending === gap ? undefined : pending);
    });
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [gap, loadState, progress.missingReply, progress.running, refresh, sending]);

  const recovered = useMemo(() => recoveringTurnId ? findClientTurn(events, recoveringTurnId) : undefined,
    [recoveringTurnId, events]);
  const answered = useMemo(() => Boolean(recovered && events.some(event =>
    event.kind === 'assistant_turn' && event.thread_id === recovered.thread_id && event.content.reply_to === recovered.id)),
  [events, recovered]);
  useEffect(() => {
    if (recoveringTurnId && answered && !sending) forgetPendingTurn(account?.id, recoveringTurnId);
  }, [account, answered, recoveringTurnId, sending]);

  // A reload or first check can beat the commit. Legacy servers can also
  // return the question without a lease state. Check three times before
  // leaving the reader in control. An existing failed draft remains usable.
  const ready = !sending && loadState === 'ready';
  const missing = ready && !answered && !recovered?.turn_state ? recoveringTurnId : undefined;
  const checking = ready ? progress.running ?? missing : undefined;
  const running = failure && !progress.running ? undefined : checking;
  const checkNow = useReplyRecovery(checking, refresh, missing && !progress.running ? 3 : undefined);
  const checkMandate = useMandateHistory(api, loadState === 'ready' ? threadId : null, owner.current, events, setEvents);

  // Ordinary replies aren't part of the live alerts stream. A send or
  // recovery poll already owns its own read, so only check an idle chat.
  useEffect(() => {
    if (!ready || !threadId || checking) return;
    const listeners = new AbortController();
    const { signal } = listeners;
    let away = document.hidden || !navigator.onLine;
    let frozen = false;
    let pending: AbortController | undefined;
    const check = () => {
      if (frozen || document.hidden || !navigator.onLine) {
        away = true;
        pending?.abort();
        pending = undefined;
        return;
      }
      if (!away) return;
      away = false;
      if (pending || currentTurn(api, account)) return;
      const controller = new AbortController();
      pending = controller;
      void refresh(controller.signal).finally(() => {
        if (pending === controller) pending = undefined;
      });
    };
    // A cached page can become visible before or after pageshow.
    const transition = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      frozen = event.type === 'pagehide';
      away = true;
      check();
    };
    document.addEventListener('visibilitychange', check, { signal });
    window.addEventListener('offline', check, { signal });
    window.addEventListener('online', check, { signal });
    window.addEventListener('pagehide', transition, { signal });
    window.addEventListener('pageshow', transition, { signal });
    return () => {
      listeners.abort();
      pending?.abort();
    };
  }, [account, api, checking, ready, refresh, threadId]);

  const submit = useCallback(async (retry: Retry, onUncertain?: () => void): Promise<TurnOutcome> => {
    if (account?.active === false || owner.current !== getAuthGeneration()
      || getMarketSupportContextId() || currentTurn(api, account)) return false;
    const planId = retry.request.review_plan_id;
    const port = retry.request.port_comparison_id;
    const spread = retry.request.spread_alert_id;
    if (spread !== undefined) {
      const original = findClientTurn(events, retry.clientTurnId);
      if (!validSpreadReply(retry.request) || isReviewTurnId(retry.clientTurnId) || isPortTurnId(retry.clientTurnId)
        || (original && (original.thread_id !== threadIdRef.current || !matchesSpreadReply(original, retry.request)))) return false;
    }
    if (port !== undefined || isPortTurnId(retry.clientTurnId)) {
      const original = findClientTurn(events, retry.clientTurnId);
      if (!threadIdRef.current || !validPortReply(retry.request) || isReviewTurnId(retry.clientTurnId)
        || (original && (original.thread_id !== threadIdRef.current || !matchesPortReply(original, retry.request)))) return false;
    }
    const annual = retry.request.annual_brief_id;
    if (annual !== undefined) {
      const original = findClientTurn(events, retry.clientTurnId);
      if (!isBriefId(annual) || !isNetVolume(retry.request.text) || retry.request.mode !== 'type'
        || retry.request.attached_untrusted_text != null || retry.request.clarification || planId
        || isReviewTurnId(retry.clientTurnId)
        || (original && !matchesAnnualReply(original, retry.request))) return false;
    }
    if (planId !== undefined || isReviewTurnId(retry.clientTurnId)) {
      const original = findClientTurn(events, retry.clientTurnId);
      // A review is bound to the open chat. Never create a new thread for it
      // or let a retry without its original reference fall back to text.
      if (!threadIdRef.current || !planId || !reviewTurnId(planId) || retry.request.mode !== 'type'
        || retry.request.clarification || retry.request.attached_untrusted_text != null
        || (original && (!matchesReview(original, planId) || original.thread_id !== threadIdRef.current))) return false;
    }
    const generation = getAuthGeneration();
    setRecoveringTurnId(previous => previous === retry.clientTurnId ? previous : undefined);
    const thread = ensureThread();
    const cursor = afterSeq.current;
    const response = thread.then(async (id) => {
      if (account?.active === false || generation !== getAuthGeneration() || getMarketSupportContextId()) {
        throw new DOMException('Session changed', 'AbortError');
      }
      rememberPendingTurn(account?.id, id, retry.clientTurnId);
      // A navigation can cancel the POST after pagehide. Leave its marker
      // for the next document instead of starting a GET while unloading.
      // A page in the back-forward cache may return to this same turn.
      let leaving = false;
      let restored: Promise<void> | undefined;
      let resume: (() => void) | undefined;
      const hide = (event: PageTransitionEvent) => {
        if (event.persisted) {
          restored = new Promise<void>(resolve => { resume = resolve; });
        } else {
          leaving = true;
          resume?.();
        }
      };
      const show = (event: PageTransitionEvent) => {
        if (event.persisted) resume?.();
      };
      window.addEventListener('pagehide', hide);
      window.addEventListener('pageshow', show);
      const isCurrent = () => !leaving && account?.active !== false && generation === getAuthGeneration()
        && !getMarketSupportContextId();
      const readSaved = async () => {
        if (restored) await restored;
        if (!isCurrent() || !navigator.onLine) return;
        // A retry can reuse an earlier user event even after another tab
        // has posted newer messages. Include that event in the check.
        const original = findClientTurn(events, retry.clientTurnId);
        const from = original ? original.seq - 1 : cursor;
        const saved = await withDeskDeadline(4_000, signal => api.threads.events(id, from, signal))
          .catch(error => error instanceof TypeError || (error instanceof DeskApiError
            && (error.status === 408 || error.status >= 500)) ? null : []);
        // Reserve null for a failed read. A successful read with no match
        // must leave the original POST alone, even after a reconnect.
        if (saved === null) return null;
        if (isCurrent() && saved.every(event => event.thread_id === id)
          && hasAcceptedTurn(saved, retry.clientTurnId, planId, retry.request)) return saved;
      };
      let checking: ReturnType<typeof readSaved> | undefined;
      const waiting = new AbortController();
      try {
        // Pasted text must not move the screen.
        const app = retry.request.mode === 'forwarded' ? undefined : beside.current;
        const post = api.threads.sendTurn(id, {
          ...retry.request, client_turn_id: retry.clientTurnId,
          ...(app && { screen: { selection: app.begin() } }),
          ...(initial.current?.firstThreadGuard && events.length === 0 && { expected_seq: 0 as const }),
        })
          .then(({ user_event: user, assistant_event: reply, screen_view }) => {
            if (!user.id || !reply.id || (user.client_turn_id && user.client_turn_id !== retry.clientTurnId)) {
              throw new DeskApiError('Unexpected turn response.', 502, null);
            }
            if (isCurrent()) {
              for (const artifact of reply.artifacts ?? []) {
                if (artifact.artifact_type === 'voyage_quote') notifyVoyageChange(artifact.watch.watch_id);
                if (artifact.artifact_type === 'voyage_coverage' || artifact.artifact_type === 'voyage_balance') {
                  notifyVoyageChange(artifact.watch_id);
                }
              }
              const view = parseScreenView(screen_view);
              if (view) beside.current?.show(view);
            }
            return [user, reply];
          });
        // Keep the POST alive. A matching running turn hands off to
        // polling. A failed read gets at most one check after a return.
        let next = waitForProbe(waiting.signal, 'slow');
        for (let attempt = 0; attempt < 2; attempt++) {
          const answer = await Promise.race([post, next]);
          if (answer) return answer;
          if (document.hidden || !navigator.onLine || !isCurrent()) break;
          if (attempt === 0) next = waitForProbe(waiting.signal, 'return');
          checking = readSaved();
          const recovered = await Promise.race([post, checking]);
          if (recovered) return recovered;
          checking = undefined;
          if (recovered !== null) break;
        }
        waiting.abort();
        return await post;
      } catch (error) {
        const cancelled = error instanceof DOMException && error.name === 'AbortError';
        // Chromium can deliver a failed fetch between native pagehide
        // listeners. Let the event finish before starting a recovery read.
        if (!leaving && !restored && (cancelled || error instanceof TypeError)) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
        if (leaving) throw error;
        // If the POST fails during the probe, share the read. Never resend it.
        const uncertain = error instanceof TypeError || error instanceof SyntaxError
          || (restored && cancelled)
          || (error instanceof DeskApiError
            && (error.status === 408 || error.status >= 500 || error.code === 'TURN_IN_PROGRESS'));
        if (!uncertain || (planId && refusedReview(error))) {
          forgetPendingTurn(account?.id, retry.clientTurnId);
          throw error;
        }
        const saved = await (checking ?? readSaved());
        if (saved) return saved;
        turn.uncertain = !leaving;
        if (isCurrent()) onUncertain?.();
        throw error;
      } finally {
        waiting.abort();
        window.removeEventListener('pagehide', hide);
        window.removeEventListener('pageshow', show);
      }
    });
    // Keep only the question for display. Never copy the quoted email into
    // the pending bubble or manufacture a sequence number for a local row.
    const { text, mode, clarification } = retry.request;
    const question = { text, mode, clarification, review_plan_id: planId, port_comparison_id: port, annual_brief_id: annual,
      annual_brief_language: retry.request.annual_brief_language, spread_alert_id: spread,
      clientTurnId: retry.clientTurnId, after: events.at(-1)?.seq ?? 0 };
    const turn: ActiveTurn = { generation, thread, response, question, account };
    activeTurns.set(api, turn);
    return observe(turn);
  }, [account, api, ensureThread, events, observe]);

  const sendError = useMemo(() => failure && !hasAcceptedTurn(events, failure.id, failure.planId, failure.reference)
    ? failure.error : null, [events, failure]);
  const retry = !missing ? progress.retry : undefined;
  const send = useCallback(async (request: TurnRequest, clientTurnId: string = crypto.randomUUID()) =>
    (await submit({ request, clientTurnId })) === true, [submit]);
  return {
    threads, threadId, events, loadState, sending, send, ensureThread, refresh, reload: load, conflictingOrders: conflict?.ids,
    running, checkManually: Boolean(checkNow), checkNow, checkMandate, earlier, pending, recoveringTurnId, approvalEvent,
    checkingMessage: Boolean(missing && !recovered && !progress.running),
    reviewCall: () => {
      if (!threadIdRef.current) return;
      callReview.current = threadIdRef.current;
      void load();
    },
    reviewing, sendError, failedId: failure?.id, sendCard: submit, staleCard: reviewTarget?.staleCard,
    dismissError: (id: string) => {
      forgetPendingTurn(account?.id, id);
      setRecoveringTurnId(current => current === id ? undefined : current);
      setFailure(current => current?.id === id ? undefined : current);
    },
    retryLastId: retry?.clientTurnId,
    interruptedReview: retry?.request.review_plan_id ? retry : undefined,
    interruptedPort: retry?.request.port_comparison_id ? retry : undefined,
    retryLast: retry && !sending ? () => send(retry.request, retry.clientTurnId) : undefined,
  };
}
