import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReferralsTab } from '../components/ReferralsTab';

vi.mock('../services/api', () => ({ api: { referrals: {
  getCode: () => Promise.resolve({ referral_code: 'VDX-1', referral_link: 'https://example.test/VDX-1' }),
} } }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null, token: 'test-token' }) }));

const writeText = vi.fn();

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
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
  fireEvent.click(await screen.findByRole('button', { name: 'Copy referral link' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Copy failed. Select the link and copy it manually.');
  expect(screen.queryByRole('button', { name: 'Referral link copied' })).toBeNull();
});
