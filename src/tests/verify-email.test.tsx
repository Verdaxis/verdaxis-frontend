import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import VerifyEmailPage from '../pages/VerifyEmailPage';
import { loadNamespace } from '../i18n';
import { renderWithProviders } from './test-utils';

const storageKey = 'verdaxis_onboarding_survey';

beforeEach(async () => {
  localStorage.clear();
  await loadNamespace('auth');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
    email: 'verified@example.com',
  }), { status: 200 })));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function submitSurvey(referral?: string) {
  renderWithProviders(<VerifyEmailPage />, { route: '/verify-email?token=verification-fixture' });
  fireEvent.click(await screen.findByRole('button', { name: /Fuel Buyer/ }));
  if (referral) {
    fireEvent.change(screen.getByLabelText('How did you hear about us? (optional)'), {
      target: { value: referral },
    });
  }
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByRole('link', { name: 'Sign In' })).toBeTruthy();
}

it.each([undefined, 'Industry event'])('saves the verified answer with referral %s without posting a survey', async referral => {
  await submitSurvey(referral);
  expect(JSON.parse(localStorage.getItem(storageKey)!)).toEqual({
    email: 'verified@example.com',
    use_case: 'buyer',
    ...(referral ? { referral_source: referral } : {}),
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/auth/survey'), expect.anything());
});

it('says why Continue is disabled and marks the chosen role', async () => {
  renderWithProviders(<VerifyEmailPage />, { route: '/verify-email?token=verification-fixture' });
  const role = await screen.findByRole('button', { name: /Fuel Buyer/ });
  const next = screen.getByRole('button', { name: 'Continue' });
  const skip = screen.getByRole('button', { name: 'Skip' });
  expect(skip.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.getElementById(next.getAttribute('aria-describedby')!)?.textContent).toBe('Choose one option, or skip.');
  expect(role.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(role);
  expect(role.getAttribute('aria-pressed')).toBe('true');
  expect((next as HTMLButtonElement).disabled).toBe(false);
  expect(next.hasAttribute('aria-describedby')).toBe(false);
});

it.each([
  ['a dropped connection', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['a server error', () => Promise.resolve(new Response(null, { status: 503 }))],
  ['a rate limit', () => Promise.resolve(new Response(null, { status: 429 }))],
])('offers the same check again after %s', async (_case, answer) => {
  vi.mocked(fetch).mockReset();
  vi.mocked(fetch).mockImplementationOnce(answer)
    .mockResolvedValueOnce(new Response(JSON.stringify({ email: 'verified@example.com' }), { status: 200 }));
  renderWithProviders(<VerifyEmailPage />, { route: '/verify-email?token=verification-fixture' });
  expect((await screen.findByRole('alert')).textContent).toContain('We could not check your link');
  expect(screen.queryByText(/no longer valid/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { name: 'Email Verified!' })).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls[1]).toEqual(vi.mocked(fetch).mock.calls[0]);
});

it('shows the done state when storage cannot be written', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage unavailable', 'SecurityError');
  });
  await submitSurvey();
  expect(fetch).toHaveBeenCalledTimes(1);
});
