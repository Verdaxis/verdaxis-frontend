import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { Settings } from '../components/Settings';
import { renderWithProviders } from './test-utils';

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null, token: 'test-token', login: vi.fn() }) }));
vi.mock('../context/ThemeContext', () => ({ useTheme: () => ({ theme: 'light', setTheme: vi.fn() }) }));
vi.mock('../hooks/useServerPreference', () => ({ useServerPreference: (_ns: string, _key: string, _sanitize: unknown, defaults: unknown) => [defaults, vi.fn()] }));

const Address = () => <output data-testid="address">{useLocation().search}</output>;
const open = (route: string) => renderWithProviders(<><Settings viewMode="BUYER" /><Address /></>, { route });

const submit = (confirm: string) => {
  fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'old-password' } });
  fireEvent.change(screen.getByLabelText('New Password'), { target: { value: 'new-password' } });
  fireEvent.change(screen.getByLabelText('Confirm New Password'), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: 'Change Password' }));
};

const expectFieldError = async (label: string, text: string) => {
  const input = screen.getByLabelText(label);
  await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
  expect(document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent).toBe(text);
  // The focus moves just after the message appears.
  await waitFor(() => expect(document.activeElement).toBe(input));
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps the open tab in the address', async () => {
  open('/app/settings?tab=security');
  expect((await screen.findByRole('button', { name: 'Security' })).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
  expect(screen.getByTestId('address').textContent).toBe('?tab=notifications');
  expect(screen.getByRole('button', { name: 'Notifications' }).getAttribute('aria-pressed')).toBe('true');
});

it('opens the profile for an unknown tab', async () => {
  open('/app/settings?tab=nothing');
  expect((await screen.findByRole('button', { name: 'Profile & Team' })).getAttribute('aria-pressed')).toBe('true');
});

it('marks the confirmation field when the new passwords differ', async () => {
  open('/app/settings?tab=security');
  await screen.findByLabelText('Current Password');
  submit('other-password');
  await expectFieldError('Confirm New Password', 'The new passwords do not match. Type the same password in both fields.');
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['a code', { code: 'AUTH_CURRENT_PASSWORD_INVALID', message: 'Current password is incorrect' }],
  ['a text', 'Current password is incorrect'],
])('marks the current password when the server refuses it with %s', async (_name, detail) => {
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ detail }), { status: 400 }));
  open('/app/settings?tab=security');
  await screen.findByLabelText('Current Password');
  submit('new-password');
  await expectFieldError('Current Password', 'Current password is incorrect. Try again, or sign out to reset it.');
});

it('shows any other failure below the button, without server text', async () => {
  vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ detail: 'database unavailable' }), { status: 503 }));
  open('/app/settings?tab=security');
  await screen.findByLabelText('Current Password');
  submit('new-password');
  const message = await screen.findByText('We could not confirm the password change. Try again in a moment.');
  const button = screen.getByRole('button', { name: 'Change Password' });
  expect(button.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText('database unavailable')).toBeNull();
});
