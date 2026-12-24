import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { loadNamespace } from '../../i18n';
import { renderWithProviders } from '../../tests/test-utils';
import ForgotPasswordPage from '../ForgotPasswordPage';
import ResetPasswordPage from '../ResetPasswordPage';

afterEach(() => { vi.restoreAllMocks(); });

it('labels the recovery email field', async () => {
  await loadNamespace('auth');
  renderWithProviders(<ForgotPasswordPage />);
  expect(screen.getByRole('textbox', { name: 'Email Address' })).toBe(screen.getByLabelText('Email Address'));
});

it('links password rules and describes a mismatch only while it exists', async () => {
  await loadNamespace('auth');
  renderWithProviders(<ResetPasswordPage />, { route: '/reset-password?token=test' });
  const password = screen.getByLabelText('New Password');
  const confirm = screen.getByLabelText('Confirm Password');
  fireEvent.change(password, { target: { value: 'Example123' } });
  expect(document.getElementById(password.getAttribute('aria-describedby')!)?.textContent).toContain('At least 8 characters');
  fireEvent.change(confirm, { target: { value: 'Example124' } });
  expect(confirm.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(confirm.getAttribute('aria-describedby')!)).toBe(screen.getByText('Passwords do not match'));
  fireEvent.change(confirm, { target: { value: 'Example123' } });
  expect(confirm.getAttribute('aria-invalid')).not.toBe('true');
  expect(confirm.hasAttribute('aria-describedby')).toBe(false);
});

it.each([
  [400, 'RESET_TOKEN_INVALID', 'This reset link has expired or was already used. Request a new one.', true],
  [429, 'RATE_LIMITED', 'Too many attempts. Wait a minute, then try again.', false],
])('offers a new link only when the link was refused (HTTP %s)', async (status, code, text, offered) => {
  await loadNamespace('auth');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ detail: { code, message: 'raw' } }, { status }));
  renderWithProviders(<ResetPasswordPage />, { route: '/reset-password?token=test' });
  const submit = screen.getByRole('button', { name: 'Reset Password' });
  const reason = () => document.getElementById(submit.getAttribute('aria-describedby') ?? '')?.textContent;
  expect(reason()).toBe('Password requirement not met: at least 8 characters.');
  fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'Example123' } });
  expect(reason()).toBe('Confirm your password to continue.');
  fireEvent.change(screen.getByLabelText('Confirm Password'), { target: { value: 'Example123' } });
  fireEvent.click(submit);
  expect(screen.getByRole('button', { name: 'Saving password...' })).toBe(submit);
  expect(await screen.findByText(text)).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Request New Reset Link' })?.getAttribute('href')).toBe(offered ? '/forgot-password' : undefined);
});
