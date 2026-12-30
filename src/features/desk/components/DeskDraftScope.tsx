import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { markEditorMounted } from '../../../utils/lazyWithRetry';
import { useAuth } from '../../../context/AuthContext';
import { useMarketSupport } from '../../../context/MarketSupportContext';
import { AUTH_IDENTITY_CHANGED_EVENT, getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import type { DeskEvent, DeskThread, DeskTurnInput, MandateKind } from '../api/deskTypes';
import type { BlankCreation, TurnOutcome } from '../hooks/useDeskThread';
import type { Retry } from '../hooks/useReplyRecovery';
import { clearPendingApprovals, DeskReloadOwner, forgetPendingTurn } from '../hooks/pendingTurn';
import { setDeskLiveOwner } from '../liveOwner';
import type { ComposerDraft } from './DeskComposer';
import type { MandateDraft } from './MandatesPanel';
import { clarificationState, clarificationTurnId, isClarificationTurnId, legacyOption } from './clarificationReplies';

interface FailedCardReply {
  actionId: string;
  text: string;
  clientTurnId: string;
  clarification?: DeskTurnInput['clarification'];
}

interface DeskState {
  generation: number;
  epoch: number;
  chosenId: string | null | undefined;
  drafts: ReadonlyMap<string | null, ComposerDraft>;
  draftIds: readonly string[];
  mandate?: { kind: MandateKind; fields: MandateDraft };
  cardRetries: ReadonlyMap<string, FailedCardReply>;
  legacyOptions: ReadonlyMap<string, string>;
  // A new conversation has no server ID until the first send or voice start.
  // Its old setters must follow it after creation, even if the drawer closes.
  blank: number;
  creation: BlankCreation;
  bindings: ReadonlyMap<number, string>;
}

function freshState(generation: number, epoch: number): DeskState {
  return {
    generation, epoch, chosenId: undefined, drafts: new Map(), draftIds: [],
    cardRetries: new Map(), legacyOptions: new Map(), blank: 0, creation: {}, bindings: new Map(),
  };
}

function hasDraft(draft?: ComposerDraft) {
  return Boolean(draft?.priceReply || draft?.text.trim() || draft?.attachedText.trim() || draft?.retry || draft?.unsent?.length);
}

// The picker needs only IDs. Keep its props stable as the user edits a draft.
function indexDraft(ids: readonly string[], id: string | null, draft?: ComposerDraft) {
  if (!id) return ids;
  const saved = hasDraft(draft);
  if (saved === ids.includes(id)) return ids;
  return saved ? [...ids, id] : ids.filter((item) => item !== id);
}

type DraftState = [DeskState, React.Dispatch<React.SetStateAction<DeskState>>];
const DraftContext = createContext<DraftState | null>(null);

// Keep only the selection and unfinished drafts above tab changes and drawer
// closes. The conversation and microphone still unmount when leaving Desk.
export function DeskDraftScope({ children }: React.PropsWithChildren) {
  useLayoutEffect(markEditorMounted, []);
  const account = useContext(DeskReloadOwner);
  // Reset open review dialogs and the voice connection on a profile switch
  // without remounting the trading dashboard outside the Desk.
  return useContext(DraftContext)
    ? <React.Fragment key={account?.id}>{children}</React.Fragment>
    : <DraftProvider>{children}</DraftProvider>;
}

// Zoom can move the dashboard below its desktop breakpoint. Keep drafts in
// memory while the gate unmounts the launcher, drawer and voice session.
export function AccountDraftScope({ children }: React.PropsWithChildren) {
  const { user } = useAuth();
  const { context } = useMarketSupport();
  const owner = JSON.stringify([user?.id, user?.organization_id, user?.role, context?.id]);
  const resumable = user?.id && user.organization_id && !context ? owner : undefined;
  // A role or organization switch need not replace the access token.
  // Invalidate even an unmounted drawer's deferred create/send callbacks.
  const account = useMemo(() => resumable ? { id: resumable, active: true } : undefined, [resumable]);
  const previous = useRef(resumable);
  useLayoutEffect(() => {
    setDeskLiveOwner(owner);
    if (previous.current !== resumable) {
      forgetPendingTurn(previous.current);
      clearPendingApprovals(previous.current);
    }
    previous.current = resumable;
    if (!account) return;
    account.active = true;
    return () => { account.active = false; };
  }, [account, owner, resumable]);
  return (
    <DeskReloadOwner.Provider value={account}>
      <DraftProvider owner={owner}>{children}</DraftProvider>
    </DeskReloadOwner.Provider>
  );
}

function DraftProvider({ children, owner }: React.PropsWithChildren<{ owner?: string }>) {
  const generation = getAuthGeneration();
  const state = useState(() => freshState(generation, 0));
  const [saved, save] = state;
  const [previousOwner, setPreviousOwner] = useState(owner);
  // Clear before the next account renders. Incrementing the epoch also
  // prevents an old submission from restoring a draft after a switch back.
  if (owner !== previousOwner || saved.generation !== generation) {
    setPreviousOwner(owner);
    save((current) => freshState(generation, current.epoch + 1));
  }

  useEffect(() => {
    const clear = () => {
      forgetPendingTurn(owner);
      clearPendingApprovals(owner);
      save((current) => freshState(getAuthGeneration(), current.epoch + 1));
    };
    const events = [AUTH_IDENTITY_CHANGED_EVENT, 'verdaxis:auth-logout'];
    for (const event of events) window.addEventListener(event, clear);
    return () => {
      for (const event of events) window.removeEventListener(event, clear);
    };
  }, [owner, save]);

  return <DraftContext.Provider value={state}>{children}</DraftContext.Provider>;
}

function useScope() {
  const scope = useContext(DraftContext);
  if (!scope) throw new Error('Desk drafts require a DeskDraftScope');
  const [saved, save] = scope;
  const { epoch } = saved;
  const generation = getAuthGeneration();
  const assisted = Boolean(getMarketSupportContextId());
  const state = !assisted && saved.generation === generation ? saved : freshState(generation, epoch);

  const write = useCallback((change: (current: DeskState) => DeskState) => {
    save((current) => {
      if (assisted || getMarketSupportContextId() || generation !== getAuthGeneration()
        || epoch !== current.epoch) return current;
      return change(current.generation === generation ? current : freshState(generation, epoch));
    });
  }, [assisted, epoch, generation, save]);

  const { blank, creation } = state;
  const bindNewThread = useCallback((id: string) => {
    write((current) => {
      if (creation !== current.creation || (creation.clientThreadId && creation.clientThreadId !== id)) return current;
      const drafts = new Map(current.drafts);
      const unsent = drafts.get(null);
      if (unsent && !drafts.has(id)) drafts.set(id, unsent);
      drafts.delete(null);
      const draftIds = indexDraft(current.draftIds, id, drafts.get(id));
      const bindings = new Map(current.bindings).set(blank, id);
      // An earlier voice start can finish while the reader is in another chat.
      // Keep the draft with the new ID without overriding an explicit selection.
      return { ...current, chosenId: current.chosenId ?? id, blank: blank + 1, creation: {}, bindings, drafts, draftIds };
    });
  }, [blank, creation, write]);

  return { state, write, bindNewThread };
}

/** One unsent form per workspace, independent of the chosen chat. */
export function useMandateDraft(kind: MandateKind | null) {
  const account = useContext(DeskReloadOwner);
  const { state, write } = useScope();
  const fields = account && state.mandate?.kind === kind ? state.mandate.fields : undefined;
  const keep = (fields?: MandateDraft) => {
    if (!account?.active || !kind) return;
    write(current => ({ ...current, mandate: fields ? { kind, fields } : undefined }));
  };
  return { fields, keep, epoch: state.epoch };
}

/** Undefined opens the newest chat. The unsent chat has its own slot while the user reads other chats. */
export function useDeskSelection() {
  const { state, write, bindNewThread } = useScope();
  const choose = useCallback((chosenId: string | null, resume = false) => {
    write((current) => {
      if (chosenId !== null && current.chosenId === chosenId) return current;
      // Visiting a saved conversation does not discard a blank draft or its
      // creation request. Only an explicit fresh chat replaces that slot.
      if (chosenId !== null || resume) return { ...current, chosenId };
      const drafts = new Map(current.drafts);
      drafts.delete(null);
      return { ...current, chosenId, blank: current.blank + 1, creation: { explicitFresh: true }, drafts };
    });
  }, [write]);

  const blank = state.drafts.get(null);
  const hasRetry = (id: string) => {
    const draft = state.drafts.get(id);
    return Boolean(draft?.retry || draft?.unsent?.length || state.cardRetries.has(id));
  };
  const hasEdits = Boolean(state.draftIds.length || hasDraft(blank) || state.cardRetries.size);
  return [state.chosenId, choose, bindNewThread, hasDraft(blank), hasRetry, state.creation, hasEdits] as const;
}

/** An unavailable chat stays out of the picker even after switching away.
 * Keep its draft for a successful retry or a later open listing. */
export function useDeskDraftIds(threads: DeskThread[], unavailableId: string | null) {
  const { state, write } = useScope();
  const hasDrafts = state.drafts.size > 0;
  useEffect(() => {
    if (!hasDrafts || (!threads.length && !unavailableId)) return;
    write((current) => {
      let ids = current.draftIds;
      for (const thread of threads) {
        const draft = current.drafts.get(thread.id);
        if (draft) ids = indexDraft(ids, thread.id, thread.status === 'open' ? draft : undefined);
      }
      if (unavailableId) ids = indexDraft(ids, unavailableId);
      return ids === current.draftIds ? current : { ...current, draftIds: ids };
    });
  }, [hasDrafts, threads, unavailableId, write]);
  return state.draftIds;
}

export function useDeskDraft(empty: ComposerDraft, threadId: string | null | undefined) {
  const { state, write, bindNewThread } = useScope();
  const { blank } = state;
  const draft = threadId === undefined ? empty : state.drafts.get(threadId) ?? empty;

  const setDraft = useCallback((update: React.SetStateAction<ComposerDraft>) => {
    if (threadId === undefined) return;
    write((current) => {
      const id = threadId ?? current.bindings.get(blank) ?? null;
      if (id === null && current.blank !== blank) return current;
      const before = current.drafts.get(id) ?? empty;
      let next = typeof update === 'function' ? update(before) : update;
      if (next === before) return current;
      // Invalidate on the first edit, including dictation and mode changes.
      // Retyping the same words later is a new submission.
      if (before.retry && next.retry === before.retry && (next.text !== before.text
        || next.attachedText !== before.attachedText || next.mode !== before.mode
        || next.dictated !== before.dictated)) next = { ...next, retry: undefined };
      const drafts = new Map(current.drafts);
      if (!next.priceReply && !next.text && !next.attachedText && !next.dictated && !next.dictationInterrupted
        && !next.pendingSend && !next.retry && !next.unsent?.length && next.mode === empty.mode) {
        drafts.delete(id);
      } else drafts.set(id, next);
      return { ...current, drafts, draftIds: indexDraft(current.draftIds, id, next) };
    });
  }, [blank, empty, threadId, write]);

  return [draft, setDraft, bindNewThread] as const;
}

/** Only immutable clarification options can carry the same identity through a reload. */
export function useDeskCardReply(
  threadId: string | null,
  send: (retry: Retry) => Promise<TurnOutcome>,
  events: DeskEvent[],
  guarded: boolean,
  staleCard?: string,
  missingChoice?: string,
) {
  const { state, write } = useScope();
  const failed = threadId ? state.cardRetries.get(threadId) : undefined;
  const { legacyOptions } = state;
  const { answered: answers, interrupted, historical, conflicts, reference, locate, answerQuestion } = useMemo(
    () => clarificationState(threadId, events, legacyOptions), [threadId, events, legacyOptions],
  );
  // A late click must not create a detached one-word turn. Only a retry
  // of this precise choice can still use the immutable option identity.
  const choice = useCallback((card: string, index: number, text: string): {
    mode: 'quick' | 'draft' | 'retry'; clarification?: DeskTurnInput['clarification'];
  } => {
    if (!threadId) return { mode: guarded ? 'draft' : 'quick' };
    const id = clarificationTurnId(card, index) ?? legacyOptions.get(legacyOption(threadId, card, index));
    if (id && conflicts.has(id)) return { mode: 'draft' };
    const prior = failed?.actionId === card && failed.text === text && failed.clientTurnId === id ? failed : undefined;
    // A retry keeps its original reference even if capability discovery changed.
    const clarification = guarded || prior?.clarification ? reference(card, index, text) : undefined;
    if ((guarded && !clarification)
      || (prior?.clarification && prior.clarification.event_id !== clarification?.event_id)) return { mode: 'draft' };
    if (staleCard === card) {
      // A competing tab's accepted choice may itself have stopped. Only
      // that saved option can resume, under its original turn ID.
      return id && clarification && interrupted.has(id)
        ? { mode: 'retry', clarification } : { mode: 'draft' };
    }
    // A reload can lose the refusal itself. Once read-only checks run out,
    // let the server settle only this exact answer under the original ID.
    if (id && guarded && id === missingChoice) return { mode: 'retry', clarification };
    if (!historical.has(card)) return { mode: 'quick', clarification };
    if (id && (interrupted.has(id) || prior)) return { mode: 'retry', clarification };
    return { mode: 'draft' };
  }, [threadId, historical, legacyOptions, interrupted, conflicts, failed, guarded, reference, staleCard, missingChoice]);
  const choiceMode = useCallback((card: string, index: number, text: string) =>
    choice(card, index, text).mode, [choice]);
  // A saved answer can settle a lost POST while the drawer is closed.
  // Stop forcing full history once this card has an answer. Keep the
  // legacy option ID so a subsequent mount can still recognise it.
  const clearRetry = useCallback(() => {
    if (!threadId || !failed) return;
    write(current => {
      if (current.cardRetries.get(threadId) !== failed) return current;
      const cardRetries = new Map(current.cardRetries);
      cardRetries.delete(threadId);
      return { ...current, cardRetries };
    });
  }, [failed, threadId, write]);
  useEffect(() => {
    if (failed && answers.has(failed.actionId)) clearRetry();
  }, [answers, failed, clearRetry]);
  const pending = useRef<{ text: string; actionId: string; option?: number; result: Promise<TurnOutcome> } | null>(null);
  const sendText = useCallback(async (text: string, actionId: string, option?: number) => {
    // A double click before the next render shares the result. Treating the
    // second click as a failure would unlock a successfully answered card.
    const active = pending.current;
    if (active) return active.actionId === actionId && active.option === option && active.text === text
      && (await active.result) === true;
    let clientTurnId: string;
    let clarification: DeskTurnInput['clarification'];
    if (guarded && option !== undefined && !threadId) return false;
    if (option !== undefined && threadId) {
      const selected = choice(actionId, option, text);
      if (answers.has(actionId) || selected.mode === 'draft') return false;
      clarification = selected.clarification;
      const stableId = clarificationTurnId(actionId, option);
      const key = legacyOption(threadId, actionId, option);
      clientTurnId = stableId ?? legacyOptions.get(key) ?? crypto.randomUUID();
      if (!stableId && !legacyOptions.has(key)) {
        write((current) => ({ ...current, legacyOptions: new Map(current.legacyOptions).set(key, clientTurnId) }));
      }
    } else {
      clientTurnId = failed?.actionId === actionId && failed.text === text
        ? failed.clientTurnId : crypto.randomUUID();
    }
    const result = send({ request: { text, mode: 'type', ...(clarification && { clarification }) }, clientTurnId });
    pending.current = { text, actionId, option, result };
    const accepted = await result.finally(() => { pending.current = null; });
    if (accepted === 'stale') {
      // The server definitively refused this choice before saving a turn.
      // Don't make it a retry, or discard a different unresolved send.
      if (clientTurnId === failed?.clientTurnId) clearRetry();
      return false;
    } else if (accepted) {
      if (clientTurnId === failed?.clientTurnId || (option !== undefined && failed?.actionId === actionId)) clearRetry();
    } else if (threadId) {
      write((current) => {
        const cardRetries = new Map(current.cardRetries).set(threadId, { actionId, text, clientTurnId, clarification });
        return { ...current, cardRetries };
      });
    }
    return accepted;
  }, [answers, choice, clearRetry, failed, guarded, legacyOptions, send, threadId, write]);

  // The generic interrupted-turn button must preserve exactly the same
  // binding as tapping the card. A partial read can omit its source.
  const retryAction = (id: string, fallback: () => Promise<boolean>) => {
    if (conflicts.has(id)) return;
    if (!guarded && !(failed?.clarification && failed.clientTurnId === id)) return fallback;
    const option = interrupted.get(id);
    if (!option) return isClarificationTurnId(id) ? undefined : fallback;
    const { card, index, text } = option;
    if (answers.has(card) || choiceMode(card, index, text) === 'draft') return;
    return () => sendText(text, card, index);
  };
  return { sendText, answers, choiceMode, retryAction, locate, answerQuestion };
}
