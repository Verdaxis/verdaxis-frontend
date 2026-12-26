import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, clarification, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi } from '../../api/deskApi';
import type { DeskEvent } from '../../api/deskTypes';
import { DeskSession } from '../DeskSession';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const thread = { id: crypto.randomUUID(), status: 'open' };
const first = { ...clarification(), artifact_id: 'ffffffff-5d14-4226-8168-1d24f93a92fa',
  question: 'Which delivery month for Rotterdam?' };
const second = { ...clarification(), artifact_id: '85c77ad7-53e1-42f3-bc49-81d6615dd640',
  question: 'Which delivery month for Singapore?' };
const label = first.options[1];
const choiceId = '00000000-5d14-8226-8168-1d24f93a92fa';
const event = (seq: number, data: Partial<DeskEvent>) =>
  deskEvent({ thread_id: thread.id, id: crypto.randomUUID(), seq, ...data });

function ask(seq: number, card: typeof first) {
  const user = event(seq, { kind: 'user_text', turn_state: 'completed', content: { text: 'Compare offers ' + seq } });
  const prompt = event(seq + 1, { artifacts: [card], content: { text: 'One detail first.', reply_to: user.id } });
  return [user, prompt];
}

const original = ask(1, first);
const latest = ask(3, second);
const questions = [...original, ...latest];
const reference = { event_id: original[1].id, artifact_id: first.artifact_id, option_index: 1 };
const choice = event(5, { kind: 'user_text', turn_state: 'completed', client_turn_id: choiceId, content: { text: label } });
const saved = { ...choice, content: { text: label, clarification: reference } };
const receipt = event(6, { content: { text: 'Month recorded.', reply_to: choice.id } });
const annotation = '[data-desk-answer-question]';
const pending = '[data-desk-pending]';
const row = '[data-desk-event-id="' + choice.id + '"]';
const answer = (name: string) => within(screen.getByRole('group', { name })).getByRole('button', { name: label });

async function open(events: DeskEvent[], guarded = true) {
  const transport = vi.fn().mockResolvedValueOnce({ threads: [thread] })
    .mockResolvedValueOnce({ thread, events, has_more: false });
  const view = render(<DeskSession api={createDeskApi(transport)} capabilities={capabilities({ clarification_guard: guarded })} />);
  const field = await screen.findByLabelText<HTMLTextAreaElement>('Message');
  return { ...view, field, transport };
}

function expectQuestion(selector: string) {
  const bubble = document.querySelector<HTMLElement>(selector + ' .desk-user')!;
  expect(within(bubble).getByText(label)).toBeTruthy();
  const note = bubble.querySelector(annotation);
  expect(note?.textContent).toBe(first.question);
  expect(document.querySelectorAll(annotation)).toHaveLength(1);
  expect(bubble.textContent).not.toContain(second.question);
  expect(bubble.textContent).not.toContain(original[0].content.text);
  expect(bubble.textContent).not.toContain(original[1].content.text);
}

it('keeps the earlier question with its answer through the pending bubble, save and reload', async () => {
  const { field, transport, unmount } = await open(questions);
  const draft = 'Check a separate quote tomorrow';
  fireEvent.change(field, { target: { value: draft } });
  let finish!: (body: unknown) => void;
  transport.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  expect(answer(second.question)).toBeTruthy();
  fireEvent.click(answer(first.question));
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
  const [path, init] = transport.mock.calls[2];
  expect([path, init.method]).toEqual(['/desk/threads/' + thread.id + '/turns', 'POST']);
  expect(JSON.parse(init.body)).toEqual({
    mode: 'type', text: label, client_turn_id: choiceId, clarification: reference,
  });
  expectQuestion(pending);
  expect(field.value).toBe(draft);
  await act(async () => finish({ user_event: saved, assistant_event: receipt, artifacts: [], proposals: [] }));
  await screen.findByText('Month recorded.');
  expect(document.querySelector(pending)).toBeNull();
  expectQuestion(row);
  expect(field.value).toBe(draft);
  expect(transport).toHaveBeenCalledTimes(3);
  unmount();

  const reopened = await open([...questions, saved, receipt]);
  expectQuestion(row);
  expect(reopened.transport).toHaveBeenCalledTimes(2);
});

it.each(['reply', 'composer'])('keeps focus on the %s when the pending quote is replaced', async destination => {
  const { transport, field } = await open(questions);
  let finish!: (body: unknown) => void;
  transport.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fireEvent.click(answer(first.question));
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
  const quote = document.querySelector<HTMLButtonElement>(pending + ' ' + annotation)!;
  fireEvent.click(quote);
  const group = screen.getByRole('group', { name: first.question });
  expect(document.activeElement).toBe(group);
  fireEvent.keyDown(group, { key: 'Escape' });
  expect(document.activeElement).toBe(quote);
  if (destination === 'composer') {
    field.focus();
    fireEvent.change(field, { target: { value: 'Keep typing here' } });
    expect(document.activeElement).toBe(field);
  }
  await act(async () => finish({ user_event: saved, assistant_event: receipt, artifacts: [], proposals: [] }));
  await screen.findByText('Month recorded.');
  const savedQuote = document.querySelector<HTMLButtonElement>(row + ' ' + annotation);
  expect(quote.isConnected).toBe(false);
  expect(savedQuote).toBeTruthy();
  expect(document.activeElement).toBe(destination === 'composer' ? field : savedQuote);
  expect(field.value).toBe(destination === 'composer' ? 'Keep typing here' : '');
  expect(screen.queryByRole('button', { name: 'Back to reply' })).toBeNull();
  expect(transport).toHaveBeenCalledTimes(3);
});

it('keeps the selected option visible when a long request or phone keyboard crowds the viewport', async () => {
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: (entries: Pick<ResizeObserverEntry, 'target'>[]) => void) {}
    observe(target: Element) {
      if (target.querySelector(':scope > [role=log]')) resize = () => this.callback([{ target }]);
    }
    disconnect() {}
  });
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  const { transport } = await open([...questions, saved, receipt]);
  const viewport = screen.getByRole('log').parentElement!;
  let height = 180;
  Object.defineProperty(viewport, 'clientHeight', { get: () => height });
  const request = document.querySelector<HTMLElement>('[data-desk-event-id="' + original[0].id + '"]')!;
  const group = screen.getByRole('group', { name: first.question });
  const card = group.closest<HTMLElement>('.desk-artifact')!;
  const selected = answer(first.question);
  vi.spyOn(request, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -600, 280, 500));
  vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 280, 152));
  vi.spyOn(group, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 280, 64));
  vi.spyOn(selected, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 104, 120, 40));
  fireEvent.click(document.querySelector(annotation)!);
  expect(document.activeElement).toBe(group);
  expect(scroll.mock.contexts.at(-1)).toBe(card);
  height = 80;
  act(() => resize());
  expect(scroll.mock.contexts.at(-1)).toBe(group);
  height = 44;
  act(() => resize());
  expect(scroll.mock.contexts.at(-1)).toBe(selected);
  expect(document.activeElement).toBe(group);
  expect(transport).toHaveBeenCalledTimes(2);
});

it('releases the optimistic choice when a replay returns a different binding under the same ID', async () => {
  const { transport, field } = await open(questions);
  const clarification = { event_id: latest[1].id, artifact_id: second.artifact_id, option_index: 1 };
  const user_event = { ...choice, content: { text: label, clarification } };
  transport.mockResolvedValueOnce({ replayed: true, user_event, assistant_event: receipt, artifacts: [], proposals: [] });
  fireEvent.click(answer(first.question));
  await screen.findByText('Month recorded.');
  expect(JSON.parse(transport.mock.calls[2][1].body)).toMatchObject({ client_turn_id: choiceId, clarification: reference });
  expect(document.querySelector(annotation)).toBeNull();
  for (const card of [first, second]) {
    expect(answer(card.question).getAttribute('aria-pressed')).toBe('false');
    expect(answer(card.question)).toHaveProperty('disabled', false);
  }
  fireEvent.click(answer(first.question));
  expect(field.value).toBe(i18n.t('desk:clarification.followUp', { question: first.question, answer: label }));
  expect(transport).toHaveBeenCalledTimes(3);
});

it('recognizes an older saved choice by its unique option identity and exact label without metadata', async () => {
  await open([...questions, choice, receipt]);
  expectQuestion(row);
  expect(answer(first.question).getAttribute('aria-pressed')).toBe('true');
});

it('keeps a single adjacent answer short but names the question when its message contains two cards', async () => {
  const reply = { ...saved, seq: 3 };
  const done = { ...receipt, seq: 4 };
  const view = await open([...original, reply, done]);
  expect(document.querySelector(row + ' .desk-user')?.textContent).toBe(label);
  expect(document.querySelector(annotation)).toBeNull();
  view.unmount();
  await open([original[0], { ...original[1], artifacts: [first, second] }, reply, done]);
  expectQuestion(row);
});

it.each([
  ['different event', { ...reference, event_id: latest[1].id }],
  ['different card', { ...reference, artifact_id: second.artifact_id }],
  ['different option', { ...reference, option_index: 0 }],
  ['string index', { ...reference, option_index: '1' }],
  ['missing index', { event_id: reference.event_id, artifact_id: reference.artifact_id }],
  ['extra field', { ...reference, extra: true }],
  ['explicit null', null],
] as const)('leaves the label alone for invalid saved metadata (%s)', async (_, clarification) => {
  const content = { text: label, clarification } as DeskEvent['content'];
  await open([...questions, { ...choice, content }, receipt]);
  expect(document.querySelector(row + ' .desk-user')?.textContent).toBe(label);
  expect(document.querySelector(annotation)).toBeNull();
  for (const card of [first, second]) {
    expect(answer(card.question).getAttribute('aria-pressed')).toBe('false');
    expect(answer(card.question)).toHaveProperty('disabled', false);
  }
});

it.each([true, false])('drafts a conflicting interrupted option without reusing its ID (guarded %s)', async guarded => {
  const content = { text: label, clarification: { ...reference, event_id: latest[1].id } };
  const { field, transport } = await open([...questions, { ...choice, content, turn_state: 'interrupted' }], guarded);
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  fireEvent.click(answer(first.question));
  expect(field.value).toBe(i18n.t('desk:clarification.followUp', { question: first.question, answer: label }));
  expect(transport).toHaveBeenCalledTimes(2);
});

it('keeps the saved binding on a matching interrupted retry', async () => {
  const { transport } = await open([...questions, { ...saved, turn_state: 'interrupted' }]);
  transport.mockResolvedValueOnce({ user_event: saved, assistant_event: receipt, artifacts: [], proposals: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Month recorded.');
  expect(transport).toHaveBeenCalledTimes(3);
  expect(JSON.parse(transport.mock.calls[2][1].body)).toEqual({
    mode: 'type', text: label, client_turn_id: choiceId, clarification: reference,
  });
  expectQuestion(row);
});

it.each([
  ['ordinary typed text', { ...choice, client_turn_id: crypto.randomUUID() }],
  ['different turn ID despite a matching reference', { ...saved, client_turn_id: crypto.randomUUID() }],
  ['changed text', { ...saved, content: { ...saved.content, text: 'March 2027' } }],
  ['forwarded input', { ...saved, kind: 'user_forwarded', content: { ...saved.content, attached_untrusted_text: 'Private note' } }],
] as const)('does not infer a question for %s', async (_, message) => {
  await open([...questions, message, receipt]);
  expect(document.querySelector(row)?.textContent).toContain(message.content.text);
  expect(document.querySelector(annotation)).toBeNull();
});

it('does not choose between duplicate card identities on different events', async () => {
  const alias = { ...second, artifact_id: first.artifact_id };
  await open([...original, ...ask(3, alias), saved, receipt]);
  expect(document.querySelector(row + ' .desk-user')?.textContent).toBe(label);
  expect(document.querySelector(annotation)).toBeNull();
  expect(answer(first.question)).toHaveProperty('disabled', false);
  expect(answer(alias.question)).toHaveProperty('disabled', false);
});

it('leaves a saved answer plain when its source is outside the loaded history', async () => {
  await open([...latest, saved, receipt]);
  expect(document.querySelector(row + ' .desk-user')?.textContent).toBe(label);
  expect(document.querySelector(annotation)).toBeNull();
});

it('does not infer a source when two options generate the same reply ID', async () => {
  // The first card plus index 1 wraps to this card plus index 0.
  const alias = { ...first, artifact_id: '00000000-5d14-4226-8168-1d24f93a92fa',
    question: 'Which month for Tokyo?', options: [label] };
  const { field, transport } = await open([...original, ...ask(3, alias), ...ask(5, second),
    { ...choice, seq: 7 }, { ...receipt, seq: 8 }]);
  expect(document.querySelector(row + ' .desk-user')?.textContent).toBe(label);
  expect(document.querySelector(annotation)).toBeNull();
  expect(answer(first.question)).toHaveProperty('disabled', false);
  expect(answer(alias.question)).toHaveProperty('disabled', false);
  fireEvent.click(answer(alias.question));
  expect(field.value).toContain(alias.question);
  expect(transport).toHaveBeenCalledTimes(2);
});

it('returns to this quote when two prompts have the same text and a new message follows', async () => {
  const alias = ask(3, { ...second, question: first.question });
  const latestReply = event(7, { content: { text: 'A later message.' } });
  const { field, transport } = await open([...original, ...alias, saved, receipt, latestReply]);
  fireEvent.change(field, { target: { value: 'Keep my freight note' } });
  const quote = document.querySelector<HTMLButtonElement>(annotation)!;
  const [intended, other] = screen.getAllByRole('group', { name: first.question });
  fireEvent.click(quote);
  expect(document.activeElement).toBe(intended);
  expect(screen.getByRole('button', { name: 'Back to reply' })).toBeTruthy();
  fireEvent.keyDown(intended, { key: 'Escape', isComposing: true });
  expect(document.activeElement).toBe(intended);
  fireEvent.keyDown(intended, { key: 'Escape' });
  expect(document.activeElement).toBe(quote);
  expect(screen.queryByRole('button', { name: 'Back to reply' })).toBeNull();
  fireEvent.click(quote);
  expect(document.activeElement).not.toBe(other);
  fireEvent.click(screen.getByRole('button', { name: 'Back to reply' }));
  expect(document.activeElement).toBe(quote);
  expect(field.value).toBe('Keep my freight note');
  expect(transport).toHaveBeenCalledTimes(2);
});

it('reaches an older loaded card without expanding 100 intervening messages or fetching its collapsed parent', async () => {
  const intervening = Array.from({ length: 110 }, (_, index) =>
    event(3 + index, { content: { text: 'Later entry ' + index } }));
  const { transport } = await open([...original, ...intervening, { ...saved, seq: 113 }, { ...receipt, seq: 114 }]);
  const quote = document.querySelector<HTMLButtonElement>(annotation)!;
  expect(screen.queryByText(original[0].content.text!)).toBeNull();
  fireEvent.click(quote);
  expect(document.activeElement).toBe(screen.getByRole('group', { name: first.question }));
  expect(screen.queryByText(original[0].content.text!)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Back to reply' }));
  expect(document.activeElement).toBe(quote);
  expect(transport).toHaveBeenCalledTimes(2);
});

it('distinguishes identical questions with the short original request in the same space', async () => {
  const alias = ask(3, { ...second, question: first.question });
  await open([...original, ...alias, saved, receipt]);
  const quote = document.querySelector<HTMLButtonElement>(annotation)!;
  expect(quote.textContent).toBe(original[0].content.text);
  expect(quote.getAttribute('aria-label')).toContain(first.question);
  expect(quote.getAttribute('aria-label')).toContain(original[0].content.text);
});

it.each([
  { kind: 'user_forwarded' as const },
  { content: { text: 'Attached request', attached_untrusted_text: 'a quote' } },
  { content: { text: 'A long request '.repeat(20) } },
  { content: { text: 'Compare\ntwo offers' } },
  { content: { text: 'March', clarification: reference } },
])('keeps the question when its original request is unsuitable for a short quotation (%#)', async data => {
  const alias = ask(3, { ...second, question: first.question });
  await open([{ ...original[0], ...data }, original[1], ...alias, saved, receipt]);
  expect(document.querySelector(annotation)?.textContent).toBe(first.question);
});
