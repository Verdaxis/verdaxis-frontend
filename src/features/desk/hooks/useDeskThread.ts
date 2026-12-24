import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { DeskApi } from '../api/deskApi';
import type { DeskEvent, DeskTurnInput } from '../api/deskTypes';

export type ThreadLoadState = 'loading' | 'ready' | 'error';

export type TurnRequest = Omit<DeskTurnInput, 'client_turn_id'>;

/** A turn that was sent and not answered. A retry of the same request reuses its ID, so the server can drop a duplicate. */
export interface PendingTurn {
  request: TurnRequest;
  clientTurnId: string;
}

/** Adds events that are not yet in the list, keeping the server's sequence order. */
function mergeEvents(current: DeskEvent[], incoming: DeskEvent[]): DeskEvent[] {
  const known = new Set(current.map((event) => event.id));
  const added = incoming.filter((event) => !known.has(event.id));
  if (added.length === 0) return current;
  return [...current, ...added].sort((left, right) => left.seq - right.seq);
}

const sameRequest = (left: TurnRequest, right: TurnRequest) => (
  left.text === right.text
  && left.mode === right.mode
  && left.attached_untrusted_text === right.attached_untrusted_text
  && left.review_plan_id === right.review_plan_id
);

/**
 * The user's most recent open Desk thread: its events, and sending a turn into
 * it. The thread is created on the first send when the user has none. The
 * caller holds `pendingTurn`, because the unsent message can outlive this view.
 */
export function useDeskThread(api: DeskApi, pendingTurn: RefObject<PendingTurn | null>) {
  const [threadId, setThreadId] = useState<string | null>(null);
  const [events, setEvents] = useState<DeskEvent[]>([]);
  const [loadState, setLoadState] = useState<ThreadLoadState>('loading');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<unknown>(null);
  const threadIdRef = useRef<string | null>(null);
  // The thread creation in flight. Concurrent callers (a voice start and a text send) share it.
  const pendingEnsureRef = useRef<Promise<string> | null>(null);

  const load = useCallback(async () => {
    setLoadState('loading');
    try {
      const threads = await api.threads.list();
      const openThread = threads.find((thread) => thread.status === 'open') ?? null;
      threadIdRef.current = openThread?.id ?? null;
      setThreadId(threadIdRef.current);
      setEvents(openThread ? await api.threads.events(openThread.id) : []);
      setLoadState('ready');
    } catch {
      setLoadState('error');
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * The ID of the open thread. A user with no open thread gets a new one, and
   * calls made while it is being created all receive that same thread.
   */
  const ensureThread = useCallback((): Promise<string> => {
    if (threadIdRef.current) return Promise.resolve(threadIdRef.current);
    if (pendingEnsureRef.current) return pendingEnsureRef.current;
    const creation = (async () => {
      try {
        const thread = await api.threads.create();
        threadIdRef.current = thread.id;
        setThreadId(thread.id);
        return thread.id;
      } finally {
        pendingEnsureRef.current = null;
      }
    })();
    pendingEnsureRef.current = creation;
    return creation;
  }, [api]);

  /**
   * Adds events that the server saved outside a text turn, for example during
   * a voice call. `mayApply` can refuse them when they arrive. True when it added them.
   */
  const refresh = useCallback(async (mayApply: () => boolean = () => true): Promise<boolean> => {
    const id = threadIdRef.current;
    if (!id) return false;
    try {
      const fresh = await api.threads.events(id);
      if (!mayApply()) return false;
      setEvents((current) => mergeEvents(current, fresh));
      return true;
    } catch {
      // The feed keeps what it shows; the next load adds the missing events.
      return false;
    }
  }, [api]);

  const send = useCallback(async (request: TurnRequest): Promise<boolean> => {
    if (!pendingTurn.current || !sameRequest(pendingTurn.current.request, request)) {
      pendingTurn.current = { request, clientTurnId: crypto.randomUUID() };
    }
    const { clientTurnId } = pendingTurn.current;
    setSending(true);
    setSendError(null);
    try {
      const id = await ensureThread();
      const result = await api.threads.sendTurn(id, { ...request, client_turn_id: clientTurnId });
      setEvents((current) => mergeEvents(current, [result.user_event, result.assistant_event]));
      // A view that was left can end its send after another turn started.
      if (pendingTurn.current?.clientTurnId === clientTurnId) pendingTurn.current = null;
      return true;
    } catch (error) {
      setSendError(error);
      return false;
    } finally {
      setSending(false);
    }
  }, [api, ensureThread, pendingTurn]);

  return { threadId, events, loadState, sending, sendError, send, ensureThread, refresh, reload: load };
}
