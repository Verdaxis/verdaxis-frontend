import { useCallback, useEffect, useRef, useState } from 'react';
import type { DeskApi } from '../api/deskApi';
import type { DeskEvent, DeskTurnInput } from '../api/deskTypes';

export type ThreadLoadState = 'loading' | 'ready' | 'error';

export type TurnRequest = Omit<DeskTurnInput, 'client_turn_id'>;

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
);

/**
 * The user's most recent open Desk thread: its events, and sending a turn into
 * it. The thread is created on the first send when the user has none.
 */
export function useDeskThread(api: DeskApi) {
  const [threadId, setThreadId] = useState<string | null>(null);
  const [events, setEvents] = useState<DeskEvent[]>([]);
  const [loadState, setLoadState] = useState<ThreadLoadState>('loading');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<unknown>(null);
  // A retry of the same request reuses its turn ID, so the server can drop a duplicate.
  const pendingTurn = useRef<{ request: TurnRequest; clientTurnId: string } | null>(null);
  const threadIdRef = useRef<string | null>(null);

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

  const send = useCallback(async (request: TurnRequest): Promise<boolean> => {
    if (!pendingTurn.current || !sameRequest(pendingTurn.current.request, request)) {
      pendingTurn.current = { request, clientTurnId: crypto.randomUUID() };
    }
    const { clientTurnId } = pendingTurn.current;
    setSending(true);
    setSendError(null);
    try {
      let id = threadIdRef.current;
      if (!id) {
        const thread = await api.threads.create();
        id = thread.id;
        threadIdRef.current = id;
        setThreadId(id);
      }
      const result = await api.threads.sendTurn(id, { ...request, client_turn_id: clientTurnId });
      setEvents((current) => mergeEvents(current, [result.user_event, result.assistant_event]));
      pendingTurn.current = null;
      return true;
    } catch (error) {
      setSendError(error);
      return false;
    } finally {
      setSending(false);
    }
  }, [api]);

  return { threadId, events, loadState, sending, sendError, send, reload: load };
}
