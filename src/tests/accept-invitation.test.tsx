import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const login = vi.fn();

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ login }),
}));

import AcceptInvitationPage from '../pages/AcceptInvitationPage';
import i18n, { loadNamespace } from '../i18n';

describe('pre-approved invitation acceptance', () => {
  beforeEach(async () => {
    await loadNamespace('auth');
    await i18n.changeLanguage('en');
    vi.clearAllMocks();
    window.history.pushState({}, '', '/accept-invite#token=claim-secret');
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        email: 'abdullah@customer.example',
        first_name: 'Abdullah',
        last_name: 'Rahman',
        role: 'SUPPLIER',
        organization_name: 'Goldwind Green Methanol',
        invited_by_name: 'Belinda Tan',
        expires_at: '2026-08-12T12:00:00Z',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        access_token: 'access-token',
        token_type: 'bearer',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  });

  it('renders a structured resolve error without accepting the invitation', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      detail: { code: 'INVITATION_EXPIRED', message: 'This invitation has expired.' },
    }, { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<MemoryRouter><AcceptInvitationPage /></MemoryRouter>);
    expect(await screen.findByText('This invitation has expired.')).toBeTruthy();
    expect(login).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/auth/invitations/resolve');
  });

  it('offers the check again when the server could not answer it', async () => {
    const details = await vi.mocked(fetch)('');
    vi.stubGlobal('fetch', vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(details));
    render(<MemoryRouter><AcceptInvitationPage /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'We could not check your link' })).toBeTruthy();
    expect(screen.queryByText(/invalid, expired/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Goldwind Green Methanol')).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.body)).toEqual(Array(3).fill('{"token":"claim-secret"}'));
  });

  it('does not show browser text or claim a refusal when acceptance gets no answer', async () => {
    const details = await vi.mocked(fetch)('');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(details).mockRejectedValueOnce(new TypeError('Failed to fetch')));
    render(<MemoryRouter><AcceptInvitationPage /></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText('Create password'), { target: { value: 'Accepted-password-9' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Accepted-password-9' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/We got no answer from the server.*If the invitation was already accepted/);
    expect(alert.textContent).not.toContain('Failed to fetch');
  });

  it('shows the prepared account and accepts it only with password and consent', async () => {
    render(
      <MemoryRouter initialEntries={['/accept-invite']}>
        <AcceptInvitationPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Goldwind Green Methanol')).toBeTruthy();
    expect(screen.getByText('abdullah@customer.example')).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(window.history.state.verdaxisInvitationToken).toBe('claim-secret');

    fireEvent.change(screen.getByLabelText('Create password'), { target: { value: 'Accepted-password-9' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Accepted-password-9' } });
    const submit = screen.getByRole('button', { name: 'Accept invitation' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(submit);

    await waitFor(() => expect(login).toHaveBeenCalledWith('access-token'));
    const fetchMock = vi.mocked(fetch);
    expect(fetchMock.mock.calls[0][0]).toContain('/auth/invitations/resolve');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ token: 'claim-secret' });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      token: 'claim-secret',
      new_password: 'Accepted-password-9',
      accept_terms: true,
    });
  });

  it('marks each password rule and says why acceptance is blocked', async () => {
    render(<MemoryRouter><AcceptInvitationPage /></MemoryRouter>);
    await screen.findByText('Goldwind Green Methanol');
    const submit = screen.getByRole('button', { name: 'Accept invitation' }) as HTMLButtonElement;
    const reason = () => document.getElementById(submit.getAttribute('aria-describedby') ?? '')?.textContent;

    expect(submit.disabled).toBe(true);
    expect(reason()).toBe('Password requirements not met');

    fireEvent.change(screen.getByLabelText('Create password'), { target: { value: 'Short1' } });
    const rule = (label: string) => screen.getByText(label).closest('li') as HTMLElement;
    expect(rule('At least 8 characters').dataset.state).toBe('unmet');
    expect(rule('At least 8 characters').className).toContain('text-red-400');
    expect(rule('At least 8 characters').querySelector('svg.lucide-circle-x')).not.toBeNull();
    expect(rule('Contains a number').dataset.state).toBe('met');
    expect(rule('Contains a number').className).toContain('text-emerald-400');
    expect(rule('Contains a number').querySelector('svg.lucide-circle-check')).not.toBeNull();
    expect(reason()).toBe('Password requirements not met');

    fireEvent.change(screen.getByLabelText('Create password'), { target: { value: 'Longer-pass1' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Longer-pass2' } });
    expect(rule('At least 8 characters').dataset.state).toBe('met');
    expect(reason()).toBe('Passwords do not match');

    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Longer-pass1' } });
    expect(reason()).toBe('Accept the terms to continue');
    expect(submit.disabled).toBe(true);

    fireEvent.click(screen.getByRole('checkbox'));
    expect(submit.disabled).toBe(false);
    expect(submit.getAttribute('aria-describedby')).toBeNull();
  });

  describe('notification permission', () => {
    const installNotification = (permission: NotificationPermission, requestPermission: () => unknown) => {
      const FakeNotification = Object.assign(vi.fn(), { permission, requestPermission });
      Object.defineProperty(window, 'Notification', { configurable: true, value: FakeNotification });
    };

    const acceptInvitation = async () => {
      render(
        <MemoryRouter initialEntries={['/accept-invite']}>
          <AcceptInvitationPage />
        </MemoryRouter>,
      );
      await screen.findByText('Goldwind Green Methanol');
      fireEvent.change(screen.getByLabelText('Create password'), { target: { value: 'Accepted-password-9' } });
      fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Accepted-password-9' } });
      fireEvent.click(screen.getByRole('checkbox'));
      fireEvent.click(screen.getByRole('button', { name: 'Accept invitation' }));
    };

    afterEach(() => {
      Reflect.deleteProperty(window, 'Notification');
    });

    it('asks inside the accept click, before the acceptance request', async () => {
      const requestPermission = vi.fn(async () => 'granted');
      installNotification('default', requestPermission);

      await acceptInvitation();

      expect(requestPermission).toHaveBeenCalledTimes(1);
      expect(requestPermission.mock.invocationCallOrder[0])
        .toBeLessThan(vi.mocked(fetch).mock.invocationCallOrder[1]);
      await waitFor(() => expect(login).toHaveBeenCalledWith('access-token'));
    });

    it('does not ask again once permission is decided', async () => {
      const requestPermission = vi.fn(async () => 'granted');
      installNotification('denied', requestPermission);

      await acceptInvitation();

      await waitFor(() => expect(login).toHaveBeenCalled());
      expect(requestPermission).not.toHaveBeenCalled();
    });

    it('still signs in when the prompt throws', async () => {
      installNotification('default', () => { throw new Error('blocked'); });

      await acceptInvitation();

      await waitFor(() => expect(login).toHaveBeenCalledWith('access-token'));
    });
  });

  it('recovers the fragment token from the current history entry after a reload', async () => {
    const details = {
      email: 'abdullah@customer.example',
      first_name: 'Abdullah',
      last_name: 'Rahman',
      role: 'SUPPLIER',
      organization_name: 'Goldwind Green Methanol',
      invited_by_name: 'Belinda Tan',
      expires_at: '2026-08-12T12:00:00Z',
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(details), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify(details), { status: 200, headers: { 'Content-Type': 'application/json' } })));

    const first = render(<MemoryRouter><AcceptInvitationPage /></MemoryRouter>);
    expect(await screen.findByText('Goldwind Green Methanol')).toBeTruthy();
    first.unmount();

    render(<MemoryRouter><AcceptInvitationPage /></MemoryRouter>);
    expect(await screen.findByText('abdullah@customer.example')).toBeTruthy();
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });

  it('ignores query-string invitation secrets so they cannot reach request logs', async () => {
    window.history.pushState({}, '', '/accept-invite?token=query-secret');
    const fetchMock = vi.mocked(fetch);

    render(<MemoryRouter><AcceptInvitationPage /></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: /invitation/i })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
    expect(window.history.state.verdaxisInvitationToken).toBeUndefined();
  });

  it('cold-loads Chinese errors and changes their language without resolving the token twice', async () => {
    i18n.removeResourceBundle('zh', 'auth');
    await i18n.changeLanguage('zh');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      code: 'INVITATION_EXPIRED',
    }), { status: 400, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    try {
      render(<MemoryRouter><AcceptInvitationPage /></MemoryRouter>);
      expect(await screen.findByText('此邀请已过期。')).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await i18n.changeLanguage('en');
      expect(await screen.findByText('This invitation has expired.')).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await loadNamespace('auth');
      await i18n.changeLanguage('en');
    }
  });
});
