import React from 'react';
import { act, render, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as auth from '../../../../services/authToken';
import * as support from '../../../../services/marketSupportContextStore';
import { EMPTY_DRAFT } from '../DeskComposer';
import { DeskDraftScope, useDeskDraft, useDeskDraftIds, useDeskSelection } from '../DeskDraftScope';

const quote = { ...EMPTY_DRAFT, mode: 'forwarded' as const, text: 'Compare', attachedText: '750 USD/mt' };
const followUp = { ...EMPTY_DRAFT, dictated: true, text: 'And Rotterdam?' };

function useSession({ id }: { id: string | null | undefined }) {
  const [chosen, choose, bindNewThread, , , creation] = useDeskSelection();
  const draftIds = useDeskDraftIds([], null);
  const [draft, setDraft, bindDraft] = useDeskDraft(EMPTY_DRAFT, id);
  return { chosen, choose, bindNewThread, draftIds, draft, setDraft, bindDraft, creation };
}

const mount = (id: string | null | undefined) => renderHook(useSession, {
  wrapper: DeskDraftScope, initialProps: { id },
});

afterEach(() => { vi.restoreAllMocks(); });

it('keeps a stable picker index for drafts and pending retries, excluding empty mode changes', () => {
  const { result } = mount('first');
  const { setDraft } = result.current;
  act(() => setDraft({ ...EMPTY_DRAFT, mode: 'forwarded', attachedText: '  ' }));
  expect(result.current.draftIds).toEqual([]);
  act(() => setDraft({ ...quote, text: '' }));
  const ids = result.current.draftIds;
  expect(ids).toEqual(['first']);
  act(() => setDraft(quote));
  expect(result.current.draftIds).toBe(ids);
  act(() => setDraft(followUp));
  expect(result.current.draftIds).toBe(ids);
  const retry = { clientTurnId: 'turn', request: { text: 'Retry', mode: 'type' as const } };
  act(() => setDraft({ ...EMPTY_DRAFT, unsent: [retry] }));
  expect(result.current.draftIds).toBe(ids);
  act(() => setDraft({ ...EMPTY_DRAFT, retry }));
  expect(result.current.draftIds).toBe(ids);
  expect(result.current.draft.retry).toBe(retry);
  act(() => setDraft(EMPTY_DRAFT));
  expect(result.current.draftIds).toEqual([]);
  expect(result.current.chosen).toBeUndefined();
});

it('keeps draft fields together per conversation and hides them while loading or missing', () => {
  const { result, rerender } = mount('first');
  expect(result.current.chosen).toBeUndefined();
  const { choose, setDraft } = result.current;
  act(() => setDraft(quote));
  expect(result.current.choose).toBe(choose);
  act(() => choose('second'));
  rerender({ id: undefined });
  expect(result.current.draft).toBe(EMPTY_DRAFT);
  rerender({ id: 'second' });
  expect(result.current.draft).toBe(EMPTY_DRAFT);
  act(() => result.current.setDraft(followUp));
  act(() => setDraft((draft) => ({ ...draft, text: 'Compare now' })));
  expect(result.current.draft).toBe(followUp);
  rerender({ id: null });
  expect(result.current.draft).toBe(EMPTY_DRAFT);
  rerender({ id: 'first' });
  expect(result.current.draft).toEqual({ ...quote, text: 'Compare now' });
  rerender({ id: 'second' });
  expect(result.current.draft).toBe(followUp);
});

it('moves the whole blank draft on creation and restores failed submissions to the original conversation', () => {
  const { result, rerender } = mount(null);
  const { setDraft, bindNewThread, choose } = result.current;
  act(() => setDraft(quote));
  act(() => {
    setDraft({ ...EMPTY_DRAFT, mode: 'forwarded' });
    bindNewThread('created');
  });
  expect(result.current.chosen).toBe('created');
  rerender({ id: 'created' });
  expect(result.current.draft.mode).toBe('forwarded');
  act(() => choose(null));
  rerender({ id: null });
  expect(result.current.chosen).toBeNull();
  expect(result.current.draft).toBe(EMPTY_DRAFT);
  act(() => setDraft((current) => current.text ? current : quote));
  expect(result.current.draft).toBe(EMPTY_DRAFT);
  rerender({ id: 'created' });
  expect(result.current.draft).toBe(quote);
});

it('retains edits made on either side of thread creation when the old form later restores a failure', () => {
  const { result, rerender } = mount(null);
  const { setDraft, bindDraft } = result.current;
  act(() => {
    setDraft(followUp);
    bindDraft('created');
  });
  expect(result.current.draftIds).toEqual(['created']);
  rerender({ id: 'created' });
  expect(result.current.draft).toBe(followUp);
  act(() => result.current.setDraft((current) => ({ ...current, text: 'Another question' })));
  act(() => setDraft((current) => current.text ? current : quote));
  expect(result.current.draft).toEqual({ ...followUp, text: 'Another question' });
  rerender({ id: null });
  expect(result.current.draft).toBe(EMPTY_DRAFT);
});

it('starts each explicit new chat clean and ignores a superseded blank and its late creation', () => {
  const { result, rerender } = mount(null);
  const { choose, setDraft, bindNewThread, creation } = result.current;
  creation.clientThreadId = 'stale';
  act(() => setDraft(quote));
  act(() => choose(null));
  expect(result.current.draft).toBe(EMPTY_DRAFT);
  expect(result.current.creation).not.toBe(creation);
  expect(result.current.creation.clientThreadId).toBeUndefined();
  act(() => result.current.setDraft(followUp));
  act(() => {
    bindNewThread('stale');
    setDraft(quote);
  });
  expect(result.current.chosen).toBeNull();
  expect(result.current.draft).toBe(followUp);
  rerender({ id: 'stale' });
  expect(result.current.draft).toBe(EMPTY_DRAFT);
});

it('keeps the creation key with a resumed draft and invalidates the old binding after success', () => {
  const { result, rerender } = mount(null);
  const { choose, setDraft, creation, bindNewThread } = result.current;
  creation.clientThreadId = 'created';
  act(() => setDraft(quote));
  act(() => choose('other'));
  rerender({ id: 'other' });
  act(() => choose(null, true));
  rerender({ id: null });
  expect(result.current.draft).toBe(quote);
  expect(result.current.creation).toBe(creation);
  act(() => bindNewThread('wrong-response'));
  expect(result.current.chosen).toBeNull();
  expect(result.current.draft).toBe(quote);
  act(() => bindNewThread('created'));
  expect(result.current.chosen).toBe('created');
  expect(result.current.creation).not.toBe(creation);
  act(() => bindNewThread('stale'));
  expect(result.current.chosen).toBe('created');
  rerender({ id: 'created' });
  expect(result.current.draft).toBe(quote);
});

it('binds a delayed voice creation to its draft without taking over a later explicit selection', () => {
  const { result, rerender } = mount(null);
  const { choose, setDraft, creation, bindNewThread } = result.current;
  act(() => setDraft(quote));
  act(() => choose('other'));
  rerender({ id: 'other' });
  act(() => result.current.setDraft(followUp));
  act(() => bindNewThread('voice'));
  expect(result.current.chosen).toBe('other');
  expect(result.current.creation).not.toBe(creation);
  expect(result.current.draft).toBe(followUp);
  rerender({ id: 'voice' });
  expect(result.current.draft).toBe(quote);
});

it('keeps the selected tab and draft when a nested conversation scope unmounts', () => {
  let session!: ReturnType<typeof useSession>;
  function Chat() {
    session = useSession({ id: 'second' });
    return null;
  }
  const tree = <DeskDraftScope><DeskDraftScope><Chat /></DeskDraftScope></DeskDraftScope>;
  const { rerender } = render(tree);
  act(() => {
    session.choose('second');
    session.setDraft(quote);
  });
  rerender(<DeskDraftScope />);
  rerender(tree);
  expect(session.chosen).toBe('second');
  expect(session.draft).toBe(quote);
});

it('keeps one fresh creation slot after a peer changes the session without a local event', () => {
  const { result, rerender } = mount(null);
  const previous = result.current.creation;
  vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(auth.getAuthGeneration() + 1);
  rerender({ id: null });
  const { creation, bindNewThread } = result.current;
  expect(creation).not.toBe(previous);
  act(() => result.current.setDraft(quote));
  expect(result.current.creation).toBe(creation);
  act(() => bindNewThread('fresh'));
  expect(result.current.chosen).toBe('fresh');
});

it.each(['identity', 'logout', 'generation', 'support'])('rejects delayed draft, selection and creation changes after %s', (reason) => {
  const { result, rerender } = mount(null);
  act(() => result.current.choose(null));
  const { choose, setDraft, bindNewThread, creation } = result.current;
  creation.clientThreadId = 'old-owner';
  act(() => setDraft(quote));
  if (reason === 'identity' || reason === 'logout') {
    const event = reason === 'identity' ? auth.AUTH_IDENTITY_CHANGED_EVENT : 'verdaxis:auth-logout';
    act(() => { window.dispatchEvent(new Event(event)); });
  } else if (reason === 'generation') {
    const next = auth.getAuthGeneration() + 1;
    vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(next);
  } else {
    vi.spyOn(support, 'getMarketSupportContextId').mockReturnValue('support');
  }
  act(() => {
    choose('stale');
    setDraft(quote);
    bindNewThread('stale');
  });
  rerender({ id: 'stale' });
  expect(result.current.chosen).toBeUndefined();
  expect(result.current.draftIds).toEqual([]);
  expect(result.current.creation).not.toBe(creation);
  expect(result.current.creation.clientThreadId).toBeUndefined();
  expect(result.current.draft).toBe(EMPTY_DRAFT);
  rerender({ id: null });
  expect(result.current.draft).toBe(EMPTY_DRAFT);
});
