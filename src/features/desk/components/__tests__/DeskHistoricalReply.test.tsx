import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import * as auth from '../../../../services/authToken';
import { capabilities, clarification, deskActions, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi } from '../../api/deskApi';
import { ClarificationCard } from '../artifacts/ClarificationCard';
import { DeskActionsProvider } from '../DeskActionsContext';
import { ClarificationDraftContext } from '../DeskComposer';
import { DeskSession } from '../DeskSession';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => { vi.restoreAllMocks(); });

const card = { ...clarification(), artifact_id: 'ffffffff-5d14-4226-8168-1d24f93a92fa' };
const choice = () => screen.getByRole('button', { name: card.options[1] });
const raw = 'Private source message';
const quote = 'Private forwarded quote';
const origins = ['typed', 'missing', 'forwarded', 'voice'] as const;

async function open(origin: typeof origins[number] = 'typed', interrupted = false, question = card.question) {
  const thread = { id: 'thread-1', status: 'open' };
  const parent = deskEvent({
    id: 'source', kind: origin === 'voice' ? 'user_voice' : origin === 'forwarded' ? 'user_forwarded' : 'user_text',
    mode: origin === 'voice' ? 'call' : 'type', turn_state: 'completed',
    content: { text: raw, attached_untrusted_text: origin === 'forwarded' ? quote : null },
  });
  const prompt = deskEvent({
    id: 'prompt', seq: 2, mode: parent.mode, artifacts: [{ ...card, question }],
    content: { text: 'One detail first.', reply_to: parent.id },
  });
  const events = origin === 'missing' ? [prompt] : [parent, prompt];
  // Twelve later exchanges push both the prompt and its parent out of model history.
  for (let seq = 3; seq < 27; seq += 2) {
    events.push(deskEvent({ id: 'q' + seq, seq, kind: 'user_text', content: { text: 'Any bids?' } }),
      deskEvent({ id: 'a' + seq, seq: seq + 1, content: { reply_to: 'q' + seq, text: 'No bids.' } }));
  }
  if (interrupted) events.push(deskEvent({
    seq: 27, id: 'retry', kind: 'user_text', content: { text: 'Check offers' },
    client_turn_id: crypto.randomUUID(), turn_state: 'interrupted',
  }));
  const api = createDeskApi(vi.fn().mockResolvedValueOnce({ threads: [thread] })
    .mockResolvedValueOnce({ thread, events, has_more: false }));
  const send = vi.spyOn(api.threads, 'sendTurn').mockImplementation(async (_, input) => ({
    user_event: deskEvent({ id: 'sent', seq: 28, kind: 'user_text', content: { text: input.text },
      client_turn_id: input.client_turn_id }),
    assistant_event: deskEvent({ id: 'reply', seq: 29, content: { reply_to: 'sent', text: 'Answer received.' } }),
    artifacts: [], proposals: [], replayed: false,
  }));
  render(<DeskSession api={api} capabilities={capabilities()} />);
  return { send, field: await screen.findByLabelText<HTMLTextAreaElement>('Message') };
}

it.each(origins)('offers an editable follow-up for a %s source and sends only on explicit submission', async origin => {
  const { field, send } = await open(origin);
  await act(async () => { fireEvent.click(choice()); });
  expect(send).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(field);
  expect(field.value).toContain(card.question);
  expect(field.value).toContain(card.options[1]);
  for (const excluded of [raw, quote, card.options[0], 'One detail first.']) expect(field.value).not.toContain(excluded);

  const edited = field.value + ' Include freight.';
  fireEvent.change(field, { target: { value: edited } });
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('Answer received.');
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith('thread-1', {
    text: edited, mode: 'type',
    client_turn_id: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/),
  });
});

it('reveals a blocked choice and its hint after the keyboard closes until the reader moves', () => {
  const actions = deskActions({ choiceMode: () => 'draft' });
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  const disconnect = vi.fn();
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: () => void) {}
    observe(target: Element) {
      if (target.hasAttribute('data-viewport')) resize = this.callback;
    }
    disconnect = disconnect;
  });

  try {
    render(<DeskActionsProvider value={actions}>
      <div data-viewport=""><div role="log"><ClarificationCard artifact={card} /></div></div>
      <textarea defaultValue="Keep freight" />
    </DeskActionsProvider>);
    const viewport = screen.getByRole('log').parentElement!;
    const field = screen.getByRole('textbox');
    const button = choice();
    field.focus();
    fireEvent.click(button);
    const hint = screen.getByText(i18n.t('desk:clarification.busy'));
    expect(button.getAttribute('aria-describedby')).toBe(hint.id);
    expect(document.activeElement).toBe(button);
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100));
    vi.spyOn(hint, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 116, 200, 80));

    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 44 });
    scroll.mockClear();
    resize();
    expect(scroll.mock.contexts).toEqual([hint]);
    Object.defineProperty(viewport, 'clientHeight', { value: 260 });
    scroll.mockClear();
    resize();
    expect(scroll.mock.contexts).toEqual([hint, button]);

    viewport.scrollTop += 40;
    scroll.mockClear();
    resize();
    expect(scroll).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalled();
    expect(field).toHaveProperty('value', 'Keep freight');
    expect(actions.sendText).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('does not truncate long terms to make an earlier reply fit', async () => {
  const { field, send } = await open('typed', false, 'x'.repeat(3990) + ' $750.005/MT?');
  const option = choice();
  option.focus();
  fireEvent.click(option);
  expect(document.activeElement).toBe(option);
  const message = screen.getByText(i18n.t('desk:clarification.tooLong'));
  expect(option.getAttribute('aria-describedby')).toBe(message.id);
  expect(field.value).toBe('');
  expect(send).not.toHaveBeenCalled();
});

it('keeps a length warning when the editor refreshes its prefill callback', () => {
  const actions = deskActions({ choiceMode: () => 'draft' });
  const long = { ...card, question: 'x'.repeat(3990) + ' $750.005/MT?' };
  const view = () => (
    <DeskActionsProvider value={actions}>
      <ClarificationDraftContext.Provider value={vi.fn()}>
        <ClarificationCard artifact={long} />
      </ClarificationDraftContext.Provider>
    </DeskActionsProvider>
  );
  const { rerender } = render(view());
  fireEvent.click(choice());
  const message = screen.getByText(i18n.t('desk:clarification.tooLong'));
  rerender(view());
  expect(choice().getAttribute('aria-describedby')).toBe(message.id);
  expect(message.isConnected).toBe(true);
});

it.each(['draft', 'folded quote', 'retry', 'changed account'])('protects a %s from an old choice', async state => {
  const { field, send } = await open('typed', state === 'retry');
  const toggle = () => fireEvent.click(screen.getByRole('button', { name: i18n.t('desk:composer.modeForwarded') }));
  if (state === 'draft') fireEvent.change(field, { target: { value: 'Keep this draft' } });
  if (state === 'folded quote') {
    toggle();
    fireEvent.change(screen.getByLabelText('Paste the forwarded message'), { target: { value: quote } });
    toggle();
  }
  if (state === 'changed account') vi.spyOn(auth, 'getAuthGeneration').mockReturnValue(auth.getAuthGeneration() + 1);
  await act(async () => { fireEvent.click(choice()); });
  expect(send).not.toHaveBeenCalled();
  expect(field.value).toBe(state === 'draft' ? 'Keep this draft' : '');
  if (state === 'retry') expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  if (state === 'folded quote') {
    toggle();
    expect(screen.getByLabelText('Paste the forwarded message')).toHaveProperty('value', quote);
  }
});
