import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import type { DeskThread } from '../../api/deskTypes';
import { DeskConversations } from '../DeskConversations';

const thread = (id: string, overrides: Partial<DeskThread> = {}): DeskThread => ({
  id,
  title: 'Desk session',
  status: 'open',
  created_at: '2026-11-05T09:45:00Z',
  updated_at: '2026-11-05T10:15:00Z',
  ...overrides,
});

const history = () => screen.getByRole('combobox', {
  name: i18n.t('desk:session.chatHistory'),
}) as HTMLSelectElement;
const newChat = () => screen.getByRole('button', { name: i18n.t('desk:session.newChat') });

beforeEach(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

describe('DeskConversations', () => {
  it('switches by ID, preserves custom titles and offers a fresh chat', () => {
    const threads = [
      thread('recent', { preview: '  Singapore\n spot offers  ' }),
      thread('old', { title: 'Q1 pricing', preview: 'Some message' }),
      thread('archived', { status: 'archived' }),
    ];
    const onChoose = vi.fn();
    render(<DeskConversations threads={threads} activeId="old" disabled={false} onChoose={onChoose} />);
    const select = history();
    expect(select.value).toBe('old');
    expect(Array.from(select.options, (option) => option.text)).toEqual(['Singapore spot offers', 'Q1 pricing']);
    fireEvent.change(select, { target: { value: 'recent' } });
    fireEvent.click(newChat());
    expect(onChoose.mock.calls).toEqual([['recent'], [null]]);
  });

  it('keeps a fresh chat blank while allowing a return to history', () => {
    const onChoose = vi.fn();
    render(<DeskConversations threads={[thread('older')]} activeId={null} disabled={false} onChoose={onChoose} />);
    expect(history().value).toBe('');
    expect(history().selectedOptions[0].text).toBe(i18n.t('desk:session.newChat'));
    expect(screen.queryByRole('button', { name: i18n.t('desk:session.newChat') })).toBeNull();
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.change(history(), { target: { value: 'older' } });
    expect(onChoose).toHaveBeenCalledExactlyOnceWith('older');
  });

  it('does not show a previous chat as selected when the current one leaves the list', () => {
    const threads = [thread('old'), thread('current', { status: 'archived' })];
    const onChoose = vi.fn();
    render(<DeskConversations threads={threads} activeId="current" disabled onChoose={onChoose} />);
    expect(history().value).toBe('');
    expect(history().disabled).toBe(true);
    expect(newChat()).toHaveProperty('disabled', true);
    fireEvent.change(history(), { target: { value: 'old' } });
    fireEvent.click(newChat());
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('uses no space on the first visit with no open chats', () => {
    const threads = [thread('archived', { status: 'archived' })];
    const { container } = render(
      <DeskConversations threads={threads} activeId={null} disabled={false} onChoose={vi.fn()} />,
    );
    expect(container.childElementCount).toBe(0);
  });

  it.each(['en', 'zh'])('marks only other open chats with drafts in the picker and searchable list (%s)', async (lang) => {
    await i18n.changeLanguage(lang);
    await loadNamespace('desk');
    const draft = i18n.t('desk:session.draft');
    const threads = [
      thread('a', { title: 'Rotterdam' }), thread('b', { title: 'Singapore' }),
      thread('c', { title: 'Tokyo' }), thread('d', { status: 'archived' }),
    ];
    const props = { threads, draftIds: ['a', 'b', 'd'], disabled: false, onChoose: vi.fn() };
    const { rerender } = render(<DeskConversations {...props} activeId="a" />);
    expect(Array.from(history().options, option => option.text)).toEqual(['Rotterdam', `${draft} · Singapore`, 'Tokyo']);
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: draft.toLowerCase() } });
    expect(screen.queryByTitle('Rotterdam')).toBeNull();
    expect(screen.queryByTitle('Tokyo')).toBeNull();
    expect(screen.getByTitle('Singapore').textContent).toContain(draft);
    fireEvent.click(screen.getByTitle('Singapore'));
    expect(props.onChoose).toHaveBeenCalledExactlyOnceWith('b');
    rerender(<DeskConversations {...props} activeId="b" />);
    expect(history().selectedOptions[0].text).toBe('Singapore');
    expect(screen.getByTitle('Rotterdam').textContent).toContain(draft);
    rerender(<DeskConversations {...props} activeId="b" draftIds={[]} />);
    expect(screen.getByRole('status').textContent).toBe(i18n.t('desk:session.noMatches'));
  });

  it('distinguishes missing drafts without duplicating listed or unavailable chats', async () => {
    await i18n.changeLanguage('zh');
    await loadNamespace('desk');
    const onChoose = vi.fn();
    const threads = [thread('recent', { title: '报价' }), thread('archived', { status: 'archived' })];
    const draftIds = ['recent', 'archived', 'missing', 'first', 'second'];
    render(<DeskConversations threads={threads} draftIds={draftIds} activeId="missing" disabled={false} onChoose={onChoose} />);
    const select = history();
    const resume = i18n.t('desk:session.resumeDraft');
    expect(Array.from(select.options, (item) => item.value)).toEqual(['', 'recent', 'first', 'second']);
    expect(select.options[2].text).toBe(resume);
    expect(select.options[3].text).toBe(`(2) ${resume}`);
    fireEvent.change(select, { target: { value: 'second' } });
    expect(onChoose).toHaveBeenCalledExactlyOnceWith('second');
  });

  it('keeps a distant focused row visible when the selected chat finishes loading', () => {
    const threads = Array.from({ length: 26 }, (_, i) => thread(String(i), { title: `Chat ${i}` }));
    const props = { activeId: '1', disabled: false, onChoose: vi.fn() };
    const { rerender } = render(<DeskConversations {...props} threads={threads} loading />);
    const focused = screen.getByTitle('Chat 13');
    const list = focused.parentElement!;
    // Model a scrollable list after the reader tabs twelve rows past the selected chat.
    Object.defineProperty(list, 'clientHeight', { value: 586 });
    Object.defineProperty(screen.getByTitle('Chat 1'), 'offsetTop', { value: 79 });
    Object.defineProperties(focused, { offsetTop: { value: 1021 }, offsetHeight: { value: 73 } });
    focused.focus();
    list.scrollTop = 764;
    rerender(<DeskConversations {...props} threads={[...threads]} />);
    expect(document.activeElement).toBe(focused);
    expect(list.scrollTop).toBe(764);
  });

  it('distinguishes duplicate previews and timestamps, with localized fallbacks for old chats', async () => {
    await i18n.changeLanguage('zh');
    await loadNamespace('desk');
    const threads = [
      thread('a', { preview: '新加坡报价' }),
      thread('b', { preview: '新加坡报价' }),
      thread('c'),
      thread('d'),
      thread('e', { title: '', updated_at: '', created_at: '' }),
    ];
    render(<DeskConversations threads={threads} activeId="b" disabled={false} onChoose={vi.fn()} />);
    const labels = Array.from(history().options, (option) => option.text);
    expect(new Set(labels).size).toEqual(threads.length);
    expect(history().selectedOptions[0].text).toContain('新加坡报价');
    const date = new Date(threads[2].updated_at);
    expect(labels[2]).toBe(date.toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }));
    expect(labels[4]).toBe(i18n.t('desk:session.untitledChat', { number: 5 }));
  });
});
