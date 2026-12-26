import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import * as auth from '../../../../services/authToken';
import { buyerRecommendation, capabilities, deskEvent, orderProposal } from '../../__tests__/fixtures';
import { createDeskApi, DeskApiError } from '../../api/deskApi';
import type { DeskCapabilities, DeskEvent, DeskTurnInput } from '../../api/deskTypes';
import { reviewTurnId } from '../../api/reviewPlan';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { DeskDraftScope } from '../DeskDraftScope';
import { DeskComposer, EMPTY_DRAFT, type ComposerDraft } from '../DeskComposer';
import { DeskSession } from '../DeskSession';

const thread = { id: crypto.randomUUID(), status: 'open', recent_history: true };
const planId = '5d518221-9e3f-4467-844f-428a8b3fed09';
const turnId = reviewTurnId(planId)!;
const text = 'Prepare the suggested bid for me to review.';
const expected = { mode: 'type', text, client_turn_id: turnId, review_plan_id: planId };
const prepare = 'Draft bid';
const reset = 'Recheck prices';
const kept = 'Compare Rotterdam too.';
const answer = 'Your bid is ready to review.';
const button = (name: string) => screen.getByRole('button', { name });
const entry = history.state;

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  history.replaceState(entry, '');
  if (i18n.language !== 'en') await i18n.changeLanguage('en');
});

const user = (overrides: Partial<DeskEvent> = {}) => deskEvent({
  id: 'review', seq: 3, thread_id: thread.id, kind: 'user_text', client_turn_id: turnId,
  turn_state: 'interrupted', content: { text, review_plan_id: planId }, ...overrides,
});

function result(input: DeskTurnInput = expected as DeskTurnInput) {
  const order = orderProposal({ market_product: 'BIO_METHANOL', quantity_mt: '2000', limit_price_usd: '775.00' });
  const user_event = user({ client_turn_id: input.client_turn_id, turn_state: 'completed',
    content: { text: input.text, review_plan_id: input.review_plan_id } });
  const assistant_event = deskEvent({ id: 'response', seq: 4, thread_id: thread.id,
    content: { reply_to: user_event.id, reply: answer }, artifacts: [order] });
  return { user_event, assistant_event, artifacts: [order], proposals: [] };
}

async function open(extra: DeskEvent[] = [], ranking: Partial<DeskEvent> = {}) {
  const card = { ...buyerRecommendation(), artifact_id: planId };
  const rows = [
    deskEvent({ thread_id: thread.id, id: 'ask', kind: 'user_text', content: { text: 'Find Bio Methanol.' } }),
    deskEvent({ thread_id: thread.id, id: 'ranking', seq: 2, content: { text: 'One offer.', reply_to: 'ask', guard: { replaced: false } }, artifacts: [card], ...ranking }),
    ...extra,
  ];
  const post = vi.fn(async (body: DeskTurnInput) => result(body));
  const transport = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/desk/threads') return { threads: [thread] };
    if (path.startsWith('/desk/threads/' + thread.id + '/events?')) {
      const after = Number(new URL(path, 'https://test.invalid').searchParams.get('after_seq'));
      return { thread, events: rows.filter(row => row.seq > after), has_more: false, has_earlier: false };
    }
    if (path.endsWith('/turns') && init?.method === 'POST') return post(JSON.parse(String(init.body)));
    throw new Error(path);
  });
  const api = createDeskApi(transport);
  const owner = { id: 'account', active: true };
  const session = (show = true, overrides: Partial<DeskCapabilities> = {}) => (
    <DeskReloadOwner.Provider value={owner}>
      <DeskDraftScope>
        {show && <DeskSession api={api} capabilities={capabilities({
          procurement_enabled: true, clarification_guard: true, ...overrides,
        })} />}
      </DeskDraftScope>
    </DeskReloadOwner.Provider>
  );
  const { rerender } = render(session());
  await screen.findByLabelText('Message');
  const reopen = async (overrides: Partial<DeskCapabilities> = {}) => {
    rerender(session(false));
    rerender(session(true, overrides));
    await screen.findByTestId('desk-procurement-plan');
  };
  const writes = () => transport.mock.calls.filter(([, init]) => init?.method === 'POST').map(([path]) => path);
  return { rows, post, owner, card, reopen, writes, hide: () => rerender(session(false)) };
}

describe('DeskSession bid review', () => {
  const draft = 'Draft that bid for review';
  const ask = (value: string) => {
    const field = screen.getByLabelText('Message');
    fireEvent.change(field, { target: { value } });
    fireEvent.click(button('Send'));
    return field;
  };

  it.each([draft, text, 'Please  prepare this bid for review!', '请准备建议的买单供我审核。'])(
    'keeps the original typed request and uses the button’s exact review reference for %s', async message => {
      const { post, writes } = await open();
      const field = ask(message);
      await screen.findByText(answer);
      expect(post).toHaveBeenCalledExactlyOnceWith({ ...expected, text: message });
      expect(writes()).toEqual(['/desk/threads/' + thread.id + '/turns']);
      expect(field).toHaveProperty('value', '');
      expect(screen.getByText(message, { normalizer: value => value })).toBeTruthy();
      expect(button('Review and confirm')).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it.each(['Yes', 'Confirm', 'Place that bid', 'Do not draft that bid for review.', 'Draft that bid for review at $700',
    'Draft that bid for review. Only 200 MT.', '请准备建议的买单供我审核，数量改为 500 吨。'])(
    'keeps ambiguous, changed and execution language out of the review path for %s', async message => {
      const { post, writes } = await open();
      ask(message);
      await waitFor(() => expect(post).toHaveBeenCalledOnce());
      expect(post.mock.calls[0][0]).toEqual({ text: message, mode: 'type', client_turn_id: expect.any(String) });
      expect(post.mock.calls[0][0].client_turn_id).not.toBe(turnId);
      expect(writes()).toEqual(['/desk/threads/' + thread.id + '/turns']);
    },
  );

  it('leaves a chat with no recommendations on the usual text path', async () => {
    const { post } = await open([], { artifacts: [] });
    ask(draft);
    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    expect(post.mock.calls[0][0]).toEqual({ text: draft, mode: 'type', client_turn_id: expect.any(String) });
  });

  it.each<Partial<ComposerDraft>>([
    { dictated: true }, { dictationInterrupted: true }, { attachedText: 'Hidden offer' },
    { mode: 'forwarded', attachedText: 'Attached offer' },
    { retry: { request: { mode: 'type', text: draft }, clientTurnId: crypto.randomUUID() } },
  ])('keeps voice, attachments and prior retries on their original path (#$#)', async patch => {
    const onReview = vi.fn();
    const onSend = vi.fn().mockResolvedValue(true);
    render(<DeskComposer draft={{ ...EMPTY_DRAFT, text: draft, ...patch }} textRef={null}
      onDraftChange={vi.fn()} onSend={onSend} onReview={onReview} sending={false} />);
    await act(async () => { fireEvent.click(button('Send')); });
    expect(onReview).not.toHaveBeenCalled();
    expect(onSend).toHaveBeenCalledOnce();
    expect(onSend.mock.calls[0][0].review_plan_id).toBeUndefined();
  });

  it('retains a stale request and takes the buyer to the market check without another write', async () => {
    const { post, writes } = await open([], { artifacts: [{ ...buyerRecommendation(true), artifact_id: planId }] });
    const field = ask(draft);
    expect(field).toHaveProperty('value', draft);
    expect(document.activeElement).toBe(field);
    fireEvent.click(button('Show comparison'));
    expect(document.activeElement).toBe(button(reset));
    expect(writes()).toEqual([]);
    fireEvent.change(field, { target: { value: kept } });
    expect(screen.queryByText('Show comparison')).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('requires a specific card when there is more than one recommendation', async () => {
    const plans = [planId, crypto.randomUUID()].map(id => ({ ...buyerRecommendation(), artifact_id: id }));
    const { post } = await open([], { artifacts: plans });
    expect(screen.getAllByRole('button', { name: prepare })).toHaveLength(2);
    const field = ask(draft);
    expect(document.activeElement).toBe(field);
    expect(field).toHaveProperty('value', draft);
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: prepare })[0]);
    await waitFor(() => expect(post).toHaveBeenCalledExactlyOnceWith(expected));
  });

  it('blocks a repeated recommendation identifier even when only the last answer looks current', async () => {
    const other = deskEvent({ id: 'duplicate', thread_id: thread.id, seq: 3, content: {
      reply_to: 'ask', guard: { replaced: false },
    }, artifacts: [{ ...buyerRecommendation(), artifact_id: planId }] });
    const { post } = await open([other]);
    expect(screen.queryByRole('button', { name: prepare })).toBeNull();
    expect(ask(draft)).toHaveProperty('value', draft);
    expect(post).not.toHaveBeenCalled();
  });

  it('does not infer a referent when the answer also contains an order draft', async () => {
    const card = { ...buyerRecommendation(), artifact_id: planId };
    const { post } = await open([], { artifacts: [card, orderProposal()] });
    expect(ask(draft)).toHaveProperty('value', draft);
    expect(post).not.toHaveBeenCalled();
  });

  it('does not issue a second request if the buyer also clicks the review button', async () => {
    const { post } = await open();
    const field = screen.getByLabelText('Message');
    fireEvent.change(field, { target: { value: draft } });
    const submit = button(prepare);
    await act(async () => {
      fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
      submit.click();
    });
    expect(post).toHaveBeenCalledExactlyOnceWith({ ...expected, text: draft });
    expect(screen.getByText(answer)).toBeTruthy();
  });

  it('does not bypass unsaved edits on a cost comparison', async () => {
    const { post } = await open();
    fireEvent.click(screen.getByText('Compare offers & costs'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit assumptions' }));
    expect(button(prepare)).toHaveProperty('disabled', true);
    expect(ask(draft)).toHaveProperty('value', draft);
    expect(post).not.toHaveBeenCalled();
  });

  it('keeps an uncertain typed request with the original plan and text, separate from ordinary drafts', async () => {
    const { post, reopen } = await open();
    post.mockRejectedValueOnce(new TypeError('Network down'));
    const field = ask(draft);
    await screen.findByRole('button', { name: 'Review unanswered message' });
    expect(field).toHaveProperty('value', '');
    await reopen();
    fireEvent.click(button('Review unanswered message'));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(draft);
    fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('desk:actions.retry') }));
    await screen.findByText(answer);
    const original = { ...expected, text: draft };
    expect(post.mock.calls).toEqual([[original], [original]]);
  });

  it('keeps rejected text editable and never retries it as an unreferenced turn', async () => {
    const { post } = await open();
    post.mockRejectedValueOnce(new DeskApiError('Changed', 409, 'DESK_PLAN_CHANGED'));
    const field = ask(draft);
    await screen.findByRole('alert');
    expect(field).toHaveProperty('value', draft);
    fireEvent.click(button('Send'));
    expect(button('Show comparison')).toBeTruthy();
    expect(post).toHaveBeenCalledExactlyOnceWith({ ...expected, text: draft });
  });

  it('sends only the ranking reference and original turn once, leaving the draft and confirmation separate', async () => {
    const { post, writes, rows, reopen } = await open();
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: kept } });
    const submit = button(prepare);
    await act(async () => { submit.click(); submit.click(); });
    expect(post).toHaveBeenCalledExactlyOnceWith(expected);
    expect(writes()).toEqual(['/desk/threads/' + thread.id + '/turns']);
    expect(screen.getByText(answer)).toBeTruthy();
    expect(screen.getByDisplayValue(kept)).toBeTruthy();
    expect(button('Review and confirm')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    const { user_event, assistant_event } = result();
    rows.push(user_event, assistant_event);
    await reopen();
    expect(screen.queryByRole('button', { name: prepare })).toBeNull();
    expect(button(reset)).toBeTruthy();
    expect(post).toHaveBeenCalledOnce();
  });

  it('allows an eligible dictated question but requires typed review', async () => {
    const { post } = await open([], { mode: 'dictate' });
    await act(async () => { fireEvent.click(button(prepare)); });
    expect(post).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it.each<Partial<DeskEvent>>([
    { mode: 'call' },
    { content: { reply_to: 'ask', guard: { replaced: true } } },
    { content: { reply_to: 'ask', guard: { replaced: false }, stopped: 'interrupted' } },
    { content: { reply_to: 'ask' } },
  ])('keeps a call or unverified answer available only for a fresh check (#$#)', async ranking => {
    const { post } = await open([], ranking);
    expect(screen.queryByRole('button', { name: prepare })).toBeNull();
    expect(button(reset)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    [deskEvent({ id: 'later', thread_id: thread.id, seq: 3, content: { text: 'Later answer.' } })],
    [user(), deskEvent({ id: 'later', thread_id: thread.id, seq: 4, content: { text: 'Later answer.' } })],
  ].map(extra => ({ extra })))('keeps a superseded ranking out of both review and retry (#$#)', async ({ extra }) => {
    const { post } = await open(extra);
    expect(screen.queryByRole('button', { name: prepare })).toBeNull();
    expect(screen.queryByRole('button', { name: i18n.t('desk:actions.retry') })).toBeNull();
    expect(button(reset)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it('prevents an uncertain review after another device advances the conversation', async () => {
    const { post, rows, reopen } = await open();
    post.mockRejectedValueOnce(new TypeError('network down'));
    fireEvent.click(button(prepare));
    await screen.findByRole('button', { name: 'Review unanswered message' });
    rows.push(deskEvent({ id: 'later', thread_id: thread.id, seq: 3, content: { text: 'Later answer.' } }));
    await reopen();
    expect(screen.queryByRole('button', { name: prepare })).toBeNull();
    fireEvent.click(button('Review unanswered message'));
    const retry = within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t('desk:actions.retry') });
    expect(retry).toHaveProperty('disabled', true);
    expect(post).toHaveBeenCalledOnce();
  });

  it('queues an uncertain review separately, then retries the exact request after a language change', async () => {
    const { post, reopen } = await open();
    post.mockRejectedValueOnce(new TypeError('network down'));
    fireEvent.click(button(prepare));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: kept } });
    await screen.findByRole('button', { name: 'Review unanswered message' });
    expect(post).toHaveBeenCalledExactlyOnceWith(expected);
    await reopen();
    expect(screen.getByDisplayValue(kept)).toBeTruthy();
    await act(async () => { await i18n.changeLanguage('zh'); await loadNamespace('desk'); });
    fireEvent.click(button(i18n.t('desk:session.reviewMessage')));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(text);
    expect(dialog.textContent).toContain('Singapore');
    expect(dialog.textContent).toContain('$775.00/MT');
    const submit = within(dialog).getByRole('button', { name: i18n.t('desk:actions.retry') });
    await act(async () => { submit.click(); submit.click(); });
    expect(post.mock.calls).toEqual([[expected], [expected]]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: i18n.t('desk:session.reviewMessage') })).toBeNull();
    expect(screen.getByText(answer)).toBeTruthy();
    expect(screen.getByDisplayValue(kept)).toBeTruthy();
  });

  it.each(['DESK_PLAN_CHANGED', 'DESK_PLAN_NOT_FOUND', 'DESK_REVIEW_UNAVAILABLE'])(
    'offers a new market check after %s without reissuing the review', async code => {
      const { post } = await open();
      post.mockRejectedValueOnce(new DeskApiError('Technical error', code === 'DESK_REVIEW_UNAVAILABLE' ? 503 : 409, code));
      fireEvent.click(button(prepare));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(i18n.t(code === 'DESK_REVIEW_UNAVAILABLE'
        ? 'desk:procurement.reviewUnavailable' : 'desk:procurement.marketChanged'));
      expect(screen.queryByRole('button', { name: prepare })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Review unanswered message' })).toBeNull();
      expect(post).toHaveBeenCalledExactlyOnceWith(expected);
      await act(async () => { fireEvent.click(button(reset)); });
      expect(post).toHaveBeenCalledTimes(2);
      const [check] = post.mock.calls[1];
      expect(check.review_plan_id).toBeUndefined();
      expect(check.client_turn_id).not.toBe(turnId);
      expect(check.text).toContain('2000 MT');
      expect(check.text).toContain('Singapore');
      expect(check.text).not.toBe(text);
    },
  );

  it.each([turnId, crypto.randomUUID()])('resumes a saved interruption under its original ID %s', async id => {
    const { post } = await open([user({ client_turn_id: id })]);
    expect(post).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(button(i18n.t('desk:actions.retry'))); });
    expect(post).toHaveBeenCalledExactlyOnceWith({ ...expected, client_turn_id: id });
    expect(screen.getByText(answer)).toBeTruthy();
    expect(screen.queryByRole('button', { name: i18n.t('desk:actions.retry') })).toBeNull();
  });

  it.each([
    user({ content: { text } }), user({ content: { text, review_plan_id: 'unknown' } }),
    user({ content: { text, review_plan_id: crypto.randomUUID() } }),
    user({ content: { text, review_plan_id: planId, attached_untrusted_text: 'Changed bid' } }),
  ])('never turns a malformed saved review into a free text retry (#$#)', async event => {
    const { post } = await open([event]);
    expect(screen.queryByRole('button', { name: i18n.t('desk:actions.retry') })).toBeNull();
    expect(screen.queryByRole('button', { name: prepare })).toBeNull();
    expect(screen.getByLabelText('Message')).toHaveProperty('value', '');
    expect(post).not.toHaveBeenCalled();
  });

  it('recovers a saved answer after the POST fails without any second write', async () => {
    const { post, rows } = await open();
    post.mockImplementationOnce(async () => {
      const { user_event, assistant_event } = result();
      rows.push(user_event, { ...assistant_event, content: { text: answer, reply_to: user_event.id } });
      throw new TypeError('lost response');
    });
    fireEvent.click(button(prepare));
    await screen.findByText(answer);
    expect(post).toHaveBeenCalledExactlyOnceWith(expected);
    expect(screen.queryByRole('button', { name: 'Review unanswered message' })).toBeNull();
    expect(screen.queryByRole('button', { name: prepare })).toBeNull();
  });

  it('keeps a late failure with its own chat and removes the retry after history reports delivery', async () => {
    const { post, rows, reopen, hide } = await open();
    let fail!: (reason: Error) => void;
    post.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    fireEvent.click(button(prepare));
    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    hide();
    await act(async () => fail(new DeskApiError('Unavailable', 503, null)));
    await reopen();
    expect(button('Review unanswered message')).toBeTruthy();
    expect(screen.getByLabelText('Message')).toHaveProperty('value', '');
    const { user_event, assistant_event } = result();
    rows.push(user_event, assistant_event);
    await reopen();
    expect(screen.queryByRole('button', { name: 'Review unanswered message' })).toBeNull();
    expect(post).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it.each([{ procurement_enabled: false }, { paused: true }, { role: 'SUPPLIER' as const }])(
    'does not allow an unanswered review after access changes (#$#)', async options => {
      const { post, reopen } = await open();
      post.mockRejectedValueOnce(new TypeError('network down'));
      fireEvent.click(button(prepare));
      await screen.findByRole('button', { name: 'Review unanswered message' });
      await reopen(options);
      expect(screen.queryByRole('button', { name: prepare })).toBeNull();
      fireEvent.click(button('Review unanswered message'));
      const retry = within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t('desk:actions.retry') });
      expect(retry).toHaveProperty('disabled', true);
      fireEvent.click(retry);
      expect(post).toHaveBeenCalledOnce();
    },
  );

  it.each(['account', 'identity'])('cancels a deferred review before POST when the %s changes', async scope => {
    const { post, owner } = await open();
    const generation = vi.spyOn(auth, 'getAuthGeneration');
    const old = generation.getMockImplementation()?.() ?? auth.getAuthGeneration();
    await act(async () => {
      button(prepare).click();
      if (scope === 'identity') generation.mockReturnValue(old + 1);
      else owner.active = false;
    });
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Review unanswered message' })).toBeNull();
  });
});
