import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReferralsTab } from '../components/ReferralsTab';

const getCode = vi.hoisted(() => vi.fn());
vi.mock('../services/api', () => ({ api: { referrals: { getCode } } }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null, token: 'test-token' }) }));

const writeText = vi.fn();
const respond = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const readLists = (url: string) => respond(url.endsWith('leaderboard') ? [] : { total: 0, verified: 0, active: 0, referrals: [] });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  getCode.mockReset().mockResolvedValue({ referral_code: 'VDX-1', referral_link: 'https://example.test/VDX-1' });
  vi.stubGlobal('fetch', vi.fn(readLists));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('shows the check only after the clipboard accepted the link', async () => {
  let accept!: () => void;
  writeText.mockReturnValueOnce(new Promise<void>((resolve) => { accept = resolve; }));
  render(<ReferralsTab />);
  await screen.findByDisplayValue('https://example.test/VDX-1');
  fireEvent.click(screen.getByRole('button', { name: 'Copy referral link' }));
  expect(writeText).toHaveBeenCalledWith('https://example.test/VDX-1');
  expect(screen.queryByRole('button', { name: 'Referral link copied' })).toBeNull();
  accept();
  const button = await screen.findByRole('button', { name: 'Referral link copied' });
  expect(button.querySelector('[data-shown="true"] .lucide-check')).toBeTruthy();
});

it('says so when the copy failed', async () => {
  writeText.mockRejectedValueOnce(new Error('denied'));
  render(<ReferralsTab />);
  await screen.findByDisplayValue('https://example.test/VDX-1');
  fireEvent.click(screen.getByRole('button', { name: 'Copy referral link' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Copy failed. Select the link and copy it manually.');
  expect(screen.queryByRole('button', { name: 'Referral link copied' })).toBeNull();
});

it('never copies an empty link and loads it again on request', async () => {
  getCode.mockRejectedValueOnce(new Error('offline'));
  render(<ReferralsTab />);
  expect((await screen.findByRole('alert')).textContent).toContain('Your referral link did not load.');
  const copy = screen.getByRole('button', { name: 'Copy referral link' }) as HTMLButtonElement;
  expect(copy.disabled).toBe(true);
  expect(document.getElementById(copy.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Your referral link did not load.');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByDisplayValue('https://example.test/VDX-1')).toBe(screen.getByLabelText('Your Referral Link'));
  expect(copy.disabled).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the page when the referral lists answer with an error, and loads them again', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementationOnce(() => respond({ detail: 'down' }, 500)).mockImplementation(readLists));
  render(<ReferralsTab />);
  expect((await screen.findByRole('alert')).textContent).toContain('Some referral figures did not load.');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/Companies that join with your link will be listed here/)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([
  [422, 'This address cannot be invited. Check it and try again.'],
  [502, 'The invitation may not have been sent. Try again in a moment.'],
])('explains an invitation refused with %s', async (status, text) => {
  render(<ReferralsTab />);
  await screen.findByText(/Companies that join/);
  vi.mocked(fetch).mockImplementationOnce(() => respond({ detail: 'raw' }, status));
  fireEvent.change(screen.getByLabelText('Invite a colleague by email'), { target: { value: 'a@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send invite' }));
  expect((await screen.findByRole('alert')).textContent).toBe(text);
});
