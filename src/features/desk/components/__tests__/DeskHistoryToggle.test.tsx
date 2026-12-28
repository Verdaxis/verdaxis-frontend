import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities, deskEvent } from '../../__tests__/fixtures';
import { createDeskApi, deskApi, type DeskTransport } from '../../api/deskApi';
import { DeskHistorySlot } from '../DeskConversations';
import { DeskSession } from '../DeskSession';
import { AccountDraftScope } from '../DeskDraftScope';
import { MobileDeskShell } from '../MobileDeskShell';

const original = { id: 'user', organization_id: 'first', role: 'BUYER' };
let user = original;
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => ({ user }) }));
vi.mock('../../../../context/MarketSupportContext', () => ({ useMarketSupport: () => ({ context: null }) }));

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(() => { user = original; vi.restoreAllMocks(); });

const threads = ['Latest', 'Older', 'Third'].map(title => (
  { id: title, title, status: 'open' as const, created_at: '', updated_at: '' }
));
const first = { thread: threads[0], events: [] };
const second = {
  thread: threads[1],
  events: [deskEvent({ thread_id: threads[1].id, content: { text: 'Earlier answer' } })],
};
const toggle = () => screen.getByRole('button', { name: /^History/ });
const host = (transport: DeskTransport) => {
  const api = createDeskApi(transport);
  function Shell() {
    const [slot, setSlot] = useState<HTMLSpanElement | null>(null);
    return (
      <>
        <header><span ref={setSlot} /><button>Outside</button></header>
        <DeskHistorySlot.Provider value={slot}>
          <DeskSession api={api} capabilities={capabilities()} />
        </DeskHistorySlot.Provider>
      </>
    );
  }
  return render(<Shell />);
};

it('keeps an empty first visit free of unusable history controls', async () => {
  host(vi.fn().mockResolvedValueOnce({ threads: [] }));
  await screen.findByLabelText('Message');
  expect(screen.queryByRole('button', { name: /^History/ })).toBeNull();
});

it('parks the only draft, starts fresh without posting and restores the original message and focus', async () => {
  const one = { threads: threads.slice(0, 1) };
  const transport = vi.fn().mockResolvedValueOnce(one).mockResolvedValueOnce(first)
    .mockResolvedValueOnce(one).mockResolvedValueOnce(one).mockResolvedValueOnce(first);
  host(transport);
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Private draft' } });
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(toggle().textContent).toBe('History');
  fireEvent.click(toggle());
  const start = screen.getByRole('button', { name: 'Start fresh' });
  expect(document.activeElement).toBe(start);
  fireEvent.click(start);
  const blank = await screen.findByLabelText('Message');
  expect(document.activeElement).toBe(blank);
  expect(blank).toHaveProperty('value', '');
  expect(screen.getByRole('button', { name: /History.*Draft/ })).toBe(toggle());
  expect(toggle().outerHTML).not.toContain('Private draft');
  fireEvent.click(toggle());
  fireEvent.change(screen.getByRole('combobox'), { target: { value: threads[0].id } });
  await screen.findByDisplayValue('Private draft');
  expect(document.activeElement).toBe(toggle());
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  expect(toggle().textContent).toBe('History');
  expect(transport).toHaveBeenCalledTimes(5);
  expect(transport.mock.calls.every(([, init]) => !init.method || init.method === 'GET')).toBe(true);
});

it.each(['same row', 'other row', 'outside'])('respects focus on %s while the selected history loads', async focus => {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
  let finish!: (value: typeof second) => void;
  const loading = new Promise<typeof second>(resolve => { finish = resolve; });
  host(vi.fn().mockResolvedValueOnce({ threads }).mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ threads }).mockReturnValueOnce(loading));
  await screen.findByLabelText('Message');
  fireEvent.click(toggle());
  const search = screen.getByRole('searchbox');
  expect(document.activeElement).toBe(search);
  fireEvent.change(search, { target: { value: 'Older' } });
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(search).toHaveProperty('value', '');
  expect(toggle().getAttribute('aria-expanded')).toBe('true');
  await act(async () => screen.getByTitle('Older').click());
  expect(document.activeElement).toBe(screen.getByTitle('Older'));
  const target = focus === 'outside' ? screen.getByText('Outside') : screen.getByTitle('Third');
  if (focus !== 'same row') target.focus();
  await act(async () => finish(second));
  expect(screen.getByText('Earlier answer')).toBeTruthy();
  expect(document.activeElement).toBe(focus === 'same row' ? toggle() : target);
  if (focus === 'other row') fireEvent.keyDown(target, { key: 'Escape' });
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
});

it.each([{ organization_id: 'second' }, { role: 'SUPPLIER' }, { id: 'replacement' }])(
  'removes the old mobile header, parked draft and delayed result on a profile change %j',
  async change => {
    vi.spyOn(deskApi, 'capabilities').mockResolvedValue(capabilities());
    vi.spyOn(deskApi.threads, 'list').mockResolvedValueOnce(threads).mockResolvedValueOnce(threads)
      .mockResolvedValueOnce([{ ...threads[0], id: 'next', title: 'Current workspace' }]);
    let release!: (events: typeof second.events) => void;
    const pending = new Promise<typeof second.events>(resolve => { release = resolve; });
    const events = vi.spyOn(deskApi.threads, 'events').mockResolvedValueOnce([])
      .mockReturnValueOnce(pending).mockResolvedValueOnce([]);
    const app = () => (
      <MemoryRouter initialEntries={['/m/desk']}>
        <Routes>
          <Route path="/m/*" element={<AccountDraftScope><MobileDeskShell /></AccountDraftScope>} />
        </Routes>
      </MemoryRouter>
    );
    const { rerender } = render(app());
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Private' } });
    const originalHeader = toggle();
    expect(screen.getByRole('banner').contains(originalHeader)).toBe(true);
    fireEvent.click(originalHeader);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Older' } });
    await waitFor(() => expect(events).toHaveBeenCalledTimes(2));

    expect(toggle().textContent).toContain('Draft');
    const priorHeader = toggle();
    expect(priorHeader.getAttribute('aria-expanded')).toBe('true');

    user = { ...original, ...change };
    rerender(app());
    expect(priorHeader.isConnected).toBe(false);
    expect(screen.queryByRole('option', { name: 'Older' })).toBeNull();
    await screen.findByLabelText('Message');
    await act(async () => release(second.events));
    expect(toggle().textContent).toBe('History');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByLabelText('Message')).toHaveProperty('value', '');
    expect(screen.queryByText('Earlier answer')).toBeNull();
    fireEvent.click(toggle());
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Current workspace']);
  },
);
