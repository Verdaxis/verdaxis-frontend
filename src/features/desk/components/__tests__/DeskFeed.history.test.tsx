import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import {
  clarification, deskActions, deskEvent, ladderProposal, mandateProposal, offerTable, orderProposal, proposalRow,
} from '../../__tests__/fixtures';
import { deskLiveStore } from '../../liveUpdates';
import { DeskActionsProvider } from '../DeskActionsContext';
import { DeskFeed } from '../DeskFeed';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  deskLiveStore.clear();
});

function history(size: number) {
  return Array.from({ length: size }, (_, i) => deskEvent({
    id: `message-${i + 1}`, seq: i + 1, content: { text: `Text ${i + 1}` },
  }));
}

const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-desk-event-id]'));
const earlier = () => screen.getByRole('button', { name: 'Show earlier messages' });

it('limits the first render of a long conversation and retains the initial rows on append', () => {
  const events = history(10_001);
  const { rerender } = render(<DeskFeed events={events.slice(0, -1)} sending={false} />);
  expect(rows()).toHaveLength(100);
  const first = rows()[0];
  expect(first.dataset.deskEventId).toBe('message-9901');
  expect(rows().at(-1)?.dataset.deskEventId).toBe('message-10000');

  rerender(<DeskFeed events={events} sending={false} />);
  expect(rows()).toHaveLength(101);
  expect(rows()[0]).toBe(first);
  fireEvent.click(earlier());
  expect(rows()).toHaveLength(201);
  expect(rows()[100]).toBe(first);
});

it('anchors variable-height history, moves focus to the adjacent revealed row and stops at the start', () => {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  const events = history(226);
  render(<DeskFeed events={events} sending={false} />);
  const log = screen.getByRole('log');
  const viewport = log.parentElement!;
  expect(log.getAttribute('aria-live')).toBe('polite');
  const first = rows()[0];
  const measured = vi.spyOn(first, 'getBoundingClientRect')
    .mockReturnValueOnce(new DOMRect(0, 60, 200, 44))
    .mockReturnValueOnce(new DOMRect(0, 4091, 200, 44));
  viewport.scrollTop = 7;
  scroll.mockClear();
  earlier().focus();
  fireEvent.click(earlier());
  expect(measured).toHaveBeenCalledTimes(2);
  expect(viewport.scrollTop).toBe(4038);
  expect(rows()[100]).toBe(first);
  expect(document.activeElement).toBe(rows()[99]);
  expect(rows()[99].getAttribute('aria-live')).toBe('off');
  expect(first.hasAttribute('aria-live')).toBe(false);

  earlier().focus();
  fireEvent.click(earlier());
  expect(document.activeElement).toBe(rows()[25]);
  expect(screen.queryByRole('button')).toBeNull();
  expect(rows().map((row) => row.dataset.deskEventId)).toEqual(events.map((event) => event.id));
  expect(scroll).not.toHaveBeenCalled();
});

it('keeps older actions, proposal watches and the open approval in place across new messages and reveals', () => {
  const events = history(201);
  events[0].artifacts = [orderProposal()];
  events[10].artifacts = [mandateProposal()];
  events[20].artifacts = [clarification()];
  const ladder = ladderProposal();
  ladder.rows[0].status = 'confirmed';
  events[30].artifacts = [ladder];
  events[40].artifacts = [orderProposal({ artifact_id: 'past', proposal_id: 'past', status: 'confirmed' })];
  const actions = deskActions();
  const view = (length: number) => (
    <DeskActionsProvider value={actions}>
      <DeskFeed events={events.slice(0, length)} sending={false} />
    </DeskActionsProvider>
  );
  const { rerender } = render(view(200));
  expect(rows()).toHaveLength(104);
  expect(screen.queryByText('Text 41')).toBeNull();
  expect(deskLiveStore.watchedProposalIds()).toContain('proposal-1');
  const opener = screen.getByRole('button', { name: 'Review and confirm' });
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole('dialog');
  const cancel = document.activeElement;
  rerender(view(201));
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(document.activeElement).toBe(cancel);
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(document.activeElement).toBe(opener);
  fireEvent.click(earlier());
  expect(rows()).toHaveLength(201);
  expect(rows()[0].contains(opener)).toBe(true);
  expect(actions.confirmProposal).not.toHaveBeenCalled();
});

it('centers a historical artifact link once and replaces a live voice card without losing it', () => {
  const events = history(250);
  const card = offerTable();
  events[1].artifacts = [card];
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined);
  scroll.mockClear();
  const { rerender } = render(<DeskFeed events={events} linkedId={card.artifact_id} sending={false} />);
  const linked = rows()[0];
  expect(linked.dataset.deskEventId).toBe('message-2');
  expect(linked.dataset.linked).toBe('true');
  expect(scroll.mock.contexts[0]).toBe(linked);
  expect(scroll).toHaveBeenCalledWith({ block: 'center' });
  fireEvent.click(earlier());
  expect(rows()[0]).toBe(linked);
  expect(scroll).toHaveBeenCalledTimes(1);

  const voice = { ...card, artifact_id: 'voice-table' };
  rerender(<DeskFeed events={events} sending={false} liveArtifacts={[voice]} />);
  expect(screen.getByTestId('desk-live-artifacts')).toBeTruthy();
  const saved = events.slice();
  saved[4] = { ...events[4], mode: 'call', artifacts: [voice] };
  rerender(<DeskFeed events={saved} sending={false} liveArtifacts={[voice]} />);
  expect(screen.queryByTestId('desk-live-artifacts')).toBeNull();
  expect(screen.getAllByTestId('artifact-offer-table')).toHaveLength(1);
  expect(rows()[0].dataset.deskEventId).toBe('message-5');
});

it('offers the approval of a call alert only after its turn is saved', async () => {
  const alert = {
    artifact_type: 'alert_draft' as const, artifact_id: 'call-alert', kind: 'price_below' as const,
    config: { market_product: 'B30', delivery_point: 'Singapore', threshold_usd_per_mt: '740.50' },
  };
  const list = vi.fn().mockResolvedValue([]);
  const actions = deskActions({ alertDraftApi: { triggers: { list }, profile: {} } as never });
  const view = (events: ReturnType<typeof history>) => (
    <DeskActionsProvider value={actions}>
      <DeskFeed events={events} sending={false} liveArtifacts={[alert]} />
    </DeskActionsProvider>
  );
  const events = history(2);
  const { rerender } = render(view(events));
  expect(await screen.findByTestId('alert-draft-reply')).toBeTruthy();
  expect(list).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Set alert' })).toBeNull();

  rerender(view([events[0], { ...events[1], kind: 'assistant_turn', mode: 'call', artifacts: [alert] }]));
  expect(await screen.findByRole('button', { name: 'Set alert' })).toBeTruthy();
});

it('keeps a reader in place across alerts and replies, and resumes following on request', () => {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined);
  const events = history(102);
  const view = (count: number, sending = false) => (
    <DeskFeed events={events.slice(0, count)} sending={sending} />
  );
  const { rerender } = render(view(100));
  const viewport = screen.getByRole('log').parentElement!;
  Object.defineProperties(viewport, {
    clientHeight: { value: 600 },
    scrollHeight: { value: 5000 },
  });
  viewport.scrollTop = 160;
  fireEvent.scroll(viewport);
  scroll.mockClear();
  rerender(view(101));
  expect(scroll).not.toHaveBeenCalled();
  expect(viewport.scrollTop).toBe(160);

  const jump = screen.getByRole('button', { name: 'Jump to latest' });
  expect(viewport.contains(jump)).toBe(false);
  jump.focus();
  fireEvent.click(jump);
  expect(scroll).toHaveBeenCalledWith({ block: 'end' });
  expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
  expect(document.activeElement).toBe(scroll.mock.contexts[0]);
  rerender(view(102));
  expect(scroll).toHaveBeenCalledTimes(2);

  // A send takes us to the latest turn. Scrolling away while that turn is
  // pending still prevents the reply from interrupting a review.
  fireEvent.scroll(viewport);
  rerender(view(102, true));
  expect(scroll).toHaveBeenCalledTimes(3);
  fireEvent.scroll(viewport);
  rerender(view(102));
  expect(scroll).toHaveBeenCalledTimes(3);
  viewport.scrollTop = 4388;
  fireEvent.scroll(viewport);
  expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
});

it('keeps the last order in place when an alert arrives during a confirmation', () => {
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined);
  const events = history(2);
  events[0].artifacts = [orderProposal()];
  const actions = deskActions();
  const view = (count: number) => (
    <DeskActionsProvider value={actions}>
      <DeskFeed events={events.slice(0, count)} sending={false} />
    </DeskActionsProvider>
  );
  const { rerender } = render(view(1));
  fireEvent.click(screen.getByRole('button', { name: 'Review and confirm' }));
  const dialog = screen.getByRole('dialog');
  scroll.mockClear();
  rerender(view(2));
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(scroll).not.toHaveBeenCalled();
});

it('keeps the last message visible when the composer grows unless the user left the bottom', () => {
  let resize!: (entries: Pick<ResizeObserverEntry, 'target'>[]) => void;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(onResize: typeof resize) { resize = onResize; }
    observe() {}
    disconnect = disconnect;
  });
  const { unmount } = render(<DeskFeed events={history(12)} sending={false} />);
  const viewport = screen.getByRole('log').parentElement!;
  let height = 180;
  let offset = 0;
  Object.defineProperties(viewport, {
    clientHeight: { get: () => height },
    scrollHeight: { value: 500 },
    scrollTop: { get: () => offset, set: (top: number) => { offset = Math.min(top, 500 - height); } },
  });
  resize([{ target: viewport }]);
  expect(viewport.scrollTop).toBe(320);

  // The keyboard shrinks the pane before the previous scroll event arrives.
  height = 100;
  fireEvent.scroll(viewport);
  resize([{ target: viewport }]);
  expect(viewport.scrollTop).toBe(400);
  expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();

  viewport.scrollTop = 50;
  fireEvent.scroll(viewport);
  resize([{ target: viewport }]);
  expect(viewport.scrollTop).toBe(50);

  // A taller window can fit the entire conversation without firing scroll.
  viewport.scrollTop = 0;
  fireEvent.scroll(viewport);
  expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy();
  Object.defineProperty(viewport.parentElement, 'clientHeight', { value: 510 });
  act(() => resize([{ target: viewport }]));
  expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
  unmount();
  expect(disconnect).toHaveBeenCalled();
});

it.each(['clamped', 'scrolled'])('follows only the actual bottom when a forward hint disappears as the keyboard opens (%s)', mode => {
  let resize!: (entries: Pick<ResizeObserverEntry, 'target'>[]) => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(onResize: typeof resize) { resize = onResize; }
    observe() {}
    disconnect() {}
  });
  let height = 260;
  let content = 6593;
  let offset = 0;
  const visual = new EventTarget();
  vi.stubGlobal('visualViewport', visual);
  // The shell shrinks and the narrower log rewraps before the queued scroll.
  visual.addEventListener('resize', () => { height = 60; content = 6717; });
  render(<DeskFeed events={history(12)} sending={false} />);
  const log = screen.getByRole('log');
  const viewport = log.parentElement!;
  Object.defineProperties(viewport, {
    clientHeight: { get: () => height },
    scrollHeight: { get: () => content },
    scrollTop: { get: () => offset, set: (top: number) => { offset = Math.min(top, content - height); } },
  });
  resize([{ target: viewport }]);
  fireEvent.scroll(viewport);
  expect(offset).toBe(6333);
  height = 300;
  viewport.scrollTop = mode === 'clamped' ? content : 6200;
  visual.dispatchEvent(new Event('resize'));
  fireEvent.scroll(viewport);
  act(() => resize([{ target: viewport }, { target: log }]));
  expect(offset).toBe(mode === 'clamped' ? 6657 : 6200);
  expect(Boolean(screen.queryByRole('button', { name: 'Jump to latest' }))).toBe(mode === 'scrolled');
});

it.each(['focused', 'unfocused', 'scrolled'])('keeps a new order check in view only for a reader following it (%s)', mode => {
  let resize!: (entries: Pick<ResizeObserverEntry, 'target'>[]) => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(onResize: typeof resize) { resize = onResize; }
    observe() {}
    disconnect() {}
  });
  const event = deskEvent({ artifacts: [orderProposal({ order_recovery_required: true })] });
  render(<DeskActionsProvider value={deskActions()}>
    <DeskFeed events={[event]} sending={false} />
  </DeskActionsProvider>);
  const log = screen.getByRole('log');
  const viewport = log.parentElement!;
  const refresh = screen.getByRole('button', { name: 'Refresh status' });
  Object.defineProperty(refresh.closest('[data-desk-check]')!, 'offsetHeight', { value: 112 });
  // At 320 × 740 the recovery message adds 58px. A jump button would
  // take another 44px and obscure the bottom of the focused action.
  let offset = 0;
  Object.defineProperties(viewport, {
    clientHeight: { value: 605 },
    scrollHeight: { value: 663 },
    scrollTop: { get: () => offset, set: (top: number) => { offset = Math.min(top, 58); } },
  });
  if (mode !== 'unfocused') refresh.focus();
  if (mode === 'scrolled') {
    viewport.scrollTop = 12;
    fireEvent.scroll(viewport);
  }
  const before = viewport.scrollTop;
  act(() => resize([{ target: log }]));
  expect(offset).toBe(mode === 'focused' ? 58 : before);
  expect(Boolean(screen.queryByRole('button', { name: 'Jump to latest' }))).toBe(mode !== 'focused');
});

it('announces a new alert from a different thread while earlier chat messages are loading', () => {
  const chat = deskEvent({ seq: 145 });
  const earlierPage = { threadId: chat.thread_id, before: 145, load: vi.fn(), loading: false, error: false };
  const { rerender } = render(<DeskFeed events={[chat]} earlier={earlierPage} sending={false} />);
  const alert = deskEvent({ id: 'alert', seq: 3, kind: 'proactive_card', thread_id: 'feed' });
  earlier().focus();
  fireEvent.click(earlier());
  expect(earlierPage.load).toHaveBeenCalledOnce();
  rerender(<DeskFeed events={[chat, alert]} earlier={{ ...earlierPage, loading: true }} sending={false} />);
  expect(rows()[1].hasAttribute('aria-live')).toBe(false);
  const composer = document.body.appendChild(document.createElement('textarea'));
  composer.focus();
  rerender(<DeskFeed events={[deskEvent({ id: 'first', seq: 1 }), chat, alert]} sending={false} />);
  expect(rows()[0].getAttribute('aria-live')).toBe('off');
  expect(rows()[2].hasAttribute('aria-live')).toBe(false);
  expect(document.activeElement).toBe(composer);
  composer.remove();
});

it('moves focus to the closest older chat message even when a live alert sits between the pages', () => {
  const chat = deskEvent({ seq: 101 });
  const page = { threadId: chat.thread_id, before: 101, load: vi.fn(), loading: false, error: false };
  const alert = deskEvent({ id: 'alert', seq: 3, kind: 'proactive_card', thread_id: 'feed' });
  const { rerender } = render(<DeskFeed events={[alert, chat]} earlier={page} sending={false} />);
  earlier().focus();
  fireEvent.click(earlier());
  rerender(<DeskFeed events={[deskEvent({ id: 'older', seq: 100 }), alert, chat]} sending={false} />);
  expect(document.activeElement).toBe(rows()[0]);
});

it('keeps space for the error during a retry and clears it on success', () => {
  const events = history(2);
  const page = { threadId: events[1].thread_id, before: 2, load: vi.fn(), loading: false, error: true };
  const { rerender } = render(<DeskFeed events={events.slice(1)} earlier={page} sending={false} />);
  const alert = screen.getByRole('alert');
  earlier().focus();
  fireEvent.click(earlier());
  rerender(<DeskFeed events={events.slice(1)} earlier={{ ...page, error: false, loading: true }} sending={false} />);
  expect(alert.isConnected).toBe(true);
  expect(alert.classList.contains('invisible')).toBe(true);
  expect(document.activeElement).toBe(earlier());
  rerender(<DeskFeed events={events} sending={false} />);
  expect(alert.isConnected).toBe(false);
  expect(document.activeElement).toBe(rows()[0]);
});

it('keeps keyboard focus in view if the reader scrolls away while waiting', () => {
  const events = history(3);
  const page = { threadId: events[1].thread_id, before: 2, load: vi.fn(), loading: false, error: false };
  const { rerender } = render(<DeskFeed events={events.slice(1)} earlier={page} sending={false} />);
  const viewport = screen.getByRole('log').parentElement!;
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 60, 390, 400));
  const [first, visible] = rows();
  vi.spyOn(first, 'getBoundingClientRect')
    .mockReturnValueOnce(new DOMRect(0, 130, 390, 150))
    .mockReturnValue(new DOMRect(0, -100, 390, 150));
  vi.spyOn(visible, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 70, 390, 150));
  earlier().focus();
  fireEvent.click(earlier());
  rerender(<DeskFeed events={events.slice(1)} earlier={{ ...page, loading: true }} sending={false} />);
  viewport.scrollTop = 230;
  fireEvent.scroll(viewport);
  rerender(<DeskFeed events={events} sending={false} />);
  expect(viewport.scrollTop).toBe(230);
  expect(document.activeElement).toBe(visible);
});

it('opens a new long answer at its start without moving a reader who scrolled away', () => {
  const events = history(4);
  const alert = deskEvent({ id: 'newer-alert', thread_id: 'feed', kind: 'proactive_card', mode: 'proactive' });
  const view = (count: number) => <DeskFeed events={[...events.slice(0, count), alert]} sending={false} />;
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined);
  const { rerender } = render(view(1));
  const viewport = screen.getByRole('log').parentElement!;
  Object.defineProperties(viewport, { clientHeight: { value: 400 }, scrollHeight: { value: 1450 } });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this === viewport ? new DOMRect(0, 100, 390, 400) : new DOMRect(0, 350, 390, 700);
  });
  scroll.mockClear();
  viewport.scrollTop = 500;
  rerender(view(2));
  expect(viewport.scrollTop).toBe(738);
  expect(scroll).not.toHaveBeenCalled();

  viewport.scrollTop = 350;
  fireEvent.scroll(viewport);
  rerender(view(3));
  expect(viewport.scrollTop).toBe(350);
  expect(scroll).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
  expect(scroll).toHaveBeenCalledWith({ block: 'end' });
  viewport.scrollTop = 1050;
  rerender(view(4));
  expect(scroll).toHaveBeenCalledTimes(2);
});

function restoredFeed(answered: boolean, linkedId?: string) {
  const question = deskEvent({ id: 'question', kind: 'user_text', client_turn_id: 'restored' });
  const reply = deskEvent({ id: 'reply', content: { text: 'Delivery details', reply_to: question.id } });
  const other = deskEvent({ id: 'other', content: { text: 'A different answer', reply_to: 'another' } });
  const alert = deskEvent({ id: 'alert', kind: 'proactive_card', thread_id: 'feed' });
  const view = (completed: boolean, sending = false) => (
    <DeskFeed events={completed ? [question, reply, other, alert] : [question, other, alert]}
      recoveringTurnId="restored" linkedId={linkedId} sending={sending} />
  );
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => undefined);
  scroll.mockClear();
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(400);
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(2800);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const id = this.dataset.deskEventId;
    if (!id) return new DOMRect(0, 0, 390, 400);
    const top = id === 'question' ? 500 : id === 'reply' ? 600 : 1900;
    return new DOMRect(0, top - this.closest('[role=log]')!.parentElement!.scrollTop, 390, 80);
  });
  const { rerender } = render(view(answered, answered), { wrapper: React.StrictMode });
  const viewport = screen.getByRole('log').parentElement!;
  return { scroll, viewport, finish: () => rerender(view(true)) };
}

it('opens an already saved answer on remount and keeps it in view when the delayed send resolves', () => {
  const { viewport, finish, scroll } = restoredFeed(true);
  expect(viewport.scrollTop).toBe(588);
  finish();
  expect(viewport.scrollTop).toBe(588);
  expect(scroll).not.toHaveBeenCalled();
});

it('follows a restored question to its own answer even with later replies and alerts', () => {
  const { viewport, finish } = restoredFeed(false);
  expect(viewport.scrollTop).toBe(488);
  fireEvent.scroll(viewport);
  finish();
  expect(viewport.scrollTop).toBe(588);
  expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy();
});

it('leaves a restored reader where they scrolled while the answer was missing', () => {
  const { viewport, finish } = restoredFeed(false);
  viewport.scrollTop = 130;
  fireEvent.scroll(viewport);
  finish();
  expect(viewport.scrollTop).toBe(130);
});

it('does not reopen the recovered answer after an explicit jump to newer alerts', () => {
  const { viewport, finish } = restoredFeed(false);
  fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
  viewport.scrollTop = 2400;
  fireEvent.scroll(viewport);
  finish();
  expect(viewport.scrollTop).toBe(2400);
});

it.each(['expired', 'rejected'] as const)('keeps unlinked %s orders visible despite a stale live snapshot', status => {
  const card = orderProposal({ status, order_recovery_required: true });
  deskLiveStore.applyProposal({ ...proposalRow(card.proposal_id), status });
  const events = history(102);
  events[1].artifacts = [card];
  const view = () => <DeskActionsProvider value={deskActions()}>
    <DeskFeed events={events.slice()} sending={false} />
  </DeskActionsProvider>;
  const { rerender } = render(view());
  expect(screen.getByRole('button', { name: 'Refresh status' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Review and confirm' })).toBeNull();
  expect(rows()).toHaveLength(101);

  // A backward read can also project a warning onto an existing collapsed row.
  events[0] = { ...events[0], artifacts: [{ ...card, proposal_id: 'earlier' }] };
  rerender(view());
  expect(screen.getAllByRole('button', { name: 'Refresh status' })).toHaveLength(2);
});

it('keeps the recovered pair available outside the initial history page', () => {
  const question = deskEvent({ id: 'question', kind: 'user_text', client_turn_id: 'restored' });
  const reply = deskEvent({ id: 'reply', content: { text: 'Delivery details', reply_to: question.id } });
  render(<DeskFeed events={[question, reply, ...history(110)]} recoveringTurnId="restored" sending={false} />);
  expect(rows().slice(0, 2).map(row => row.dataset.deskEventId)).toEqual(['question', 'reply']);
  expect(rows()).toHaveLength(102);
});

it('gives a notification link priority over a restored question and its delayed answer', () => {
  const { viewport, finish, scroll } = restoredFeed(false, 'alert');
  expect(scroll.mock.contexts[0]).toBe(rows().at(-1));
  finish();
  expect(viewport.scrollTop).toBe(0);
  expect(scroll).toHaveBeenCalledTimes(1);
});

it('keeps the caller and saved cards without replaying interruption notices', () => {
  const events = [
    deskEvent({ id: 'caller', seq: 1, kind: 'user_voice', mode: 'call', content: { text: "I'm building you." } }),
    deskEvent({ id: 'quiet', seq: 2, kind: 'assistant_turn', mode: 'call', content: { text: 'Reply interrupted.' } }),
    deskEvent({ id: 'cards', seq: 3, kind: 'assistant_turn', mode: 'call', content: { text: '回答已中断。' }, artifacts: [offerTable()] }),
  ];
  render(<DeskFeed events={events} sending={false} />);
  expect(screen.getByText("I'm building you.")).toBeTruthy();
  expect(screen.queryByText('Reply interrupted.')).toBeNull();
  expect(screen.queryByText('回答已中断。')).toBeNull();
  expect(document.querySelector('[data-desk-event-id="cards"]')?.textContent).toBeTruthy();
});
