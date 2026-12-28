import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { deskEvent } from '../../__tests__/fixtures';
import { isNetVolume, matchesAnnualReply, type BriefReference } from '../../api/annualReply';
import { turnProgress } from '../../hooks/useReplyRecovery';
import { DeskComposer, EMPTY_DRAFT, type ComposerDraft } from '../DeskComposer';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

const brief: BriefReference = {
  id: crypto.randomUUID(), year: '2027', product: 'Bio Methanol', point: 'Singapore', validUntil: Date.UTC(2099, 1, 1),
};
const message = 'I still need 8,000 MT';
const request = { text: message, mode: 'type' as const, annual_brief_id: brief.id };
const title = '2027 · Bio Methanol · Singapore';
const send = vi.fn(async () => true);
function Chat({ reference = brief, initial = EMPTY_DRAFT, below = false, changed = false, view }: {
  reference?: BriefReference; initial?: ComposerDraft; below?: boolean; changed?: boolean; view?: DOMRect;
}) {
  const [draft, update] = useState(initial);
  return <section className="desk-session">
    <div ref={root => {
      if (root) root.getBoundingClientRect = () => view ?? new DOMRect(0, 20, 350, 200);
    }}>
      <div role="log">
        <div data-desk-event-id={reference.id}>
          <div data-testid="annual-availability" ref={node => {
            if (node) node.getBoundingClientRect = () => new DOMRect(0, below ? 225 : 50, 350, 120);
          }} />
        </div>
      </div>
    </div>
    <DeskComposer draft={draft} textRef={null} onDraftChange={update} onSend={send}
      sending={false} brief={reference} briefChanged={changed} />
  </section>;
}
const write = (text: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
const submit = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
const detach = () => fireEvent.click(screen.getByRole('button', { name: /Remove the link/ }));

describe('Answering a morning brief', () => {
  it.each(['8,000 tonnes', '8000MT', '8,000.25 metric tons', '0.01 MT', 'I still need 100 MT.',
    '我还差 8000 吨。', '还需要　8,000.25 公吨', '6,553,500,000 MT'])('recognizes %s', text => {
    expect(isNetVolume(text)).toBe(true);
  });
  it.each(['8,000', '1,5 MT', '0 MT', '8,000.999 MT', '8,000 tons', 'Buyer 8,000 MT', '8,000 MT?',
    'OTC $800/MT', 'order 1,000 MT', '1,000 plus 2,000 MT', '我想买 8000 吨', '6,553,500,000.01 MT',
    '10 MT\nplace an order', '8.5e3MT'])('does not silently interpret %s as a quantity answer', text => {
    expect(isNetVolume(text)).toBe(false);
  });

  it('sends the original words with the visible reference, even after restoring an uncertain send', async () => {
    send.mockClear().mockResolvedValueOnce(false);
    render(<Chat />);
    write('I');
    write(message);
    expect(screen.getByText(title)).toBeTruthy();
    fireEvent.click(submit());
    await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(message));
    expect(send).toHaveBeenCalledWith(request, expect.any(String));
    fireEvent.click(submit());
    await waitFor(() => expect(screen.queryByText(title)).toBeNull());
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  });

  it('never attaches an incoming brief to an existing draft or to words started offscreen', () => {
    render(<Chat initial={{ ...EMPTY_DRAFT, text: 'I' }} />);
    write(message);
    expect(screen.queryByText(title)).toBeNull();
    cleanup();
    render(<Chat below />);
    write(message);
    expect(screen.queryByText(title)).toBeNull();
  });

  it.each([
    { state: 'collapsed above the keyboard', view: new DOMRect(0, 90, 350, 0) },
    { state: 'off the side of the screen', view: new DOMRect(360, 20, 350, 200) },
  ])('ignores a brief when the chat is $state at the first character', ({ view }) => {
    const { rerender } = render(<Chat view={view} />);
    write('8');
    rerender(<Chat />);
    write('8,000 MT');
    expect(screen.queryByText(title)).toBeNull();
    write('');
    write('8,000 MT');
    const scope = screen.getByText(title);
    expect(screen.getByRole('textbox').getAttribute('aria-describedby')).toBe(scope.id);
    detach();
    expect(screen.getByRole('textbox').hasAttribute('aria-describedby')).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });

  it('keeps the first visible scope while completing a quantity after a new alert', () => {
    const { rerender } = render(<Chat />);
    write('我');
    rerender(<Chat reference={{ ...brief, id: crypto.randomUUID(), point: 'Rotterdam' }} />);
    write('我还需要 8,000 公吨');
    expect(screen.getByRole('status').textContent).toContain('This brief changed');
    expect(submit().disabled).toBe(true);
    detach();
    write('我还需要 9,500 公吨');
    expect(screen.queryByRole('status')).toBeNull();
    expect(submit().disabled).toBe(false);
  });

  it('does not redirect a reply to a new alert or send on dismissal', async () => {
    send.mockClear();
    const { rerender } = render(<Chat />);
    write(message);
    rerender(<Chat reference={{ ...brief, id: crypto.randomUUID(), point: 'Rotterdam' }} />);
    expect(submit().disabled).toBe(true);
    expect(screen.getByText(/This brief changed/)).toBeTruthy();
    detach();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toBe(document.activeElement);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(message);
    fireEvent.click(submit());
    await waitFor(() => expect(send).toHaveBeenCalledWith({ text: message, mode: 'type' }, expect.any(String)));
  });

  it('keeps a numeric answer in Chinese without changing the request, including interrupted retries', async () => {
    await i18n.changeLanguage('zh');
    await loadNamespace('desk');
    try {
      send.mockClear();
      const { container } = render(<Chat />);
      write('8,000 MT');
      fireEvent.click(container.querySelector('button[type=submit]')!);
      const short = { ...request, text: '8,000 MT', annual_brief_language: 'zh' as const };
      await waitFor(() => expect(send).toHaveBeenCalledWith(short, expect.any(String)));
      const pending = deskEvent({ kind: 'user_text', mode: 'type', client_turn_id: crypto.randomUUID(),
        turn_state: 'interrupted', content: { annual_brief_id: brief.id, text: short.text, annual_brief_language: 'zh' } });
      expect(turnProgress([pending]).retry).toEqual({ request: short, clientTurnId: pending.client_turn_id });
      expect(matchesAnnualReply(pending, { ...short, annual_brief_language: 'en' })).toBe(false);
    } finally {
      cleanup();
      await i18n.changeLanguage('en');
    }
  });

  it('only retries the original short answer after the thread is reloaded', () => {
    const pending = deskEvent({ kind: 'user_text', mode: 'type', client_turn_id: crypto.randomUUID(),
      turn_state: 'interrupted', content: { annual_brief_id: brief.id, text: message } });
    expect(turnProgress([pending]).retry).toEqual({ request, clientTurnId: pending.client_turn_id });
    for (const content of [{ annual_brief_id: 'bad' }, { text: '8,000 MT and place the bid' },
      { annual_brief_id: crypto.randomUUID() }, { attached_untrusted_text: 'quoted reply' }]) {
      expect(matchesAnnualReply({ ...pending, content: { ...pending.content, ...content } }, request)).toBe(false);
    }
    expect(turnProgress([{ ...pending, content: { ...pending.content, annual_brief_id: 'bad' } }]).retry).toBeUndefined();
  });
});
