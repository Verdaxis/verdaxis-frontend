import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  users: vi.fn(),
  reviewQueue: vi.fn(),
  reviewCase: vi.fn(),
  resendVerification: vi.fn(),
  approveUser: vi.fn(),
  approveOrganization: vi.fn(),
  approveOrganizationJoin: vi.fn(),
  rejectUser: vi.fn(),
  invitationOrganizations: vi.fn(),
  createInvitation: vi.fn(),
  onboardingAttention: vi.fn(),
  feedback: vi.fn(),
}));
const support = vi.hoisted(() => ({ entry: vi.fn(), start: vi.fn(), resume: vi.fn() }));
const denials = vi.hoisted(() => ({ current: {} as Record<string, { reasonCode: string; message: string }> }));

vi.mock('../services/api', async importOriginal => {
  const original = await importOriginal<typeof import('../services/api')>();
  return {
    ...original,
    api: {
      ...original.api,
      admin: {
        ...original.api.admin,
        ...mocks,
      },
      marketSupport: { ...original.api.marketSupport, entry: support.entry },
    },
  };
});

vi.mock('../context/MarketSupportContext', () => ({
  useMarketSupport: () => support,
}));

vi.mock('../hooks/useAbilityDenial', () => ({
  useAbilityGate: () => (action: string) => denials.current[action] ?? null,
}));

vi.mock('../components/admin/product-analytics/ProductAnalyticsWorkspace', () => ({
  ProductAnalyticsWorkspace: () => null,
}));

import { AdminDashboard } from '../components/admin/AdminDashboard';
import { ApiError, ApiOutcomeUnknownError } from '../services/api';
import i18n, { loadNamespace } from '../i18n';

const reviewCase = {
  user_id: 'user-1',
  email: 'hesham.nasr@hlag.com',
  email_verified: false,
  account_status: 'PENDING',
  role: 'BUYER',
  created_at: '2026-07-29T15:00:00Z',
  current_organization: null,
  requested_organizations: [{
    request_id: 'join-1',
    status: 'PENDING',
    organization: {
      id: 'org-1',
      name: 'Hapag-Lloyd AG',
      verification_status: 'PENDING',
    },
  }],
};

describe('admin onboarding review', () => {
  beforeEach(() => {
    // Reset (not just clear) so queued one-use implementations from a failed
    // test cannot leak into the next one and corrupt its preconditions.
    vi.resetAllMocks();
    denials.current = {};
    mocks.users.mockResolvedValue({
      total: 1,
      items: [{
        id: 'user-1',
        email: 'hesham.nasr@hlag.com',
        first_name: 'Hesham',
        last_name: 'Nasr',
        role: 'BUYER',
        status: 'PENDING',
        created_at: '2026-07-29T15:00:00Z',
        org_name: null,
        org_type: null,
        org_provenance: null,
        organization_id: null,
      }],
    });
    mocks.reviewQueue.mockResolvedValue({ items: [reviewCase], limit: 100 });
    mocks.reviewCase.mockResolvedValue(reviewCase);
    mocks.resendVerification.mockResolvedValue({
      message: 'Verification email sent.',
    });
    mocks.invitationOrganizations.mockResolvedValue({
      items: [{
        id: 'org-1',
        name: 'Goldwind Green Methanol',
        domain: 'goldwind.example',
        type: 'FUEL_SUPPLIER',
        provenance: 'REAL',
      }, {
        id: 'org-2',
        name: 'Pending Supplier',
        domain: 'pending.example',
        type: 'FUEL_SUPPLIER',
        provenance: 'UNKNOWN',
      }],
    });
    mocks.createInvitation.mockResolvedValue({
      user_id: 'invited-user-1',
      email: 'abdullah@customer.example',
      role: 'SUPPLIER',
      organization_name: 'Goldwind Green Methanol',
      organization_created: false,
      acceptance_url: 'https://app.verdaxis.exchange/accept-invite#token=claim-secret',
      expires_at: '2026-08-12T12:00:00Z',
      reissued: false,
    });
    mocks.onboardingAttention.mockResolvedValue({ items: [], generated_at: '2026-08-07T00:00:00Z' });
  });

  afterEach(async () => {
    await act(async () => { await i18n.changeLanguage('en'); });
  });

  it('pages through pending accounts and starts a new status filter on page one', async () => {
    mocks.users.mockImplementation(async (query: string) => {
      const params = new URLSearchParams(query);
      const approved = params.get('status') === 'APPROVED';
      const number = Number(params.get('offset')) + 1;
      return {
        total: approved ? 1 : 101,
        items: [{ id: `user-${number}`, email: `${approved ? 'approved' : 'pending'}${number}@example.com`,
          status: params.get('status'), role: 'BUYER', created_at: reviewCase.created_at }],
      };
    });
    render(<MemoryRouter initialEntries={['/app/admin/users']}><AdminDashboard /></MemoryRouter>);
    await screen.findByText('pending1@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await screen.findByText('pending101@example.com');
    expect(screen.getByText('101–101 of 101')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    await screen.findByText('Awaiting verification');
    expect(mocks.reviewCase).toHaveBeenCalledWith('user-101');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approved' }));
    await screen.findByText('approved1@example.com');
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
  });

  it('retries a failed outreach read without hiding accounts and hides an empty queue', async () => {
    mocks.onboardingAttention.mockRejectedValueOnce(new Error('unavailable'));
    render(<MemoryRouter initialEntries={['/app/admin/users']}><AdminDashboard /></MemoryRouter>);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not load the outreach queue.');
    expect(await screen.findByText('Hapag-Lloyd AG')).toBeTruthy();
    await act(async () => { fireEvent.click(within(alert).getByRole('button', { name: 'Retry' })); });
    expect(mocks.onboardingAttention).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/needs outreach/i)).toBeNull();
  });

  it('uses primary ink on the selected status and invitation mode', async () => {
    render(<MemoryRouter initialEntries={['/app/admin/users']}><AdminDashboard /></MemoryRouter>);
    const pending = await screen.findByRole('button', { name: 'Pending', pressed: true });
    const approved = screen.getByRole('button', { name: 'Approved' });
    const primaryInk = 'text-[#07101E]';
    expect(pending.classList.contains(primaryInk)).toBe(true);
    fireEvent.click(approved);
    expect(pending.classList.contains(primaryInk)).toBe(false);
    expect(approved.classList.contains(primaryInk)).toBe(true);
    expect(approved.getAttribute('aria-pressed')).toBe('true');
    expect(pending.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    const existing = await screen.findByRole('button', { name: 'Existing organization' });
    const create = screen.getByRole('button', { name: 'New organization' });
    expect(existing.classList.contains(primaryInk)).toBe(true);
    fireEvent.click(create);
    expect(existing.classList.contains(primaryInk)).toBe(false);
    expect(create.classList.contains(primaryInk)).toBe(true);
  });

  it('shows the requested organization and blocks approval on email verification', async () => {
    render(
      <MemoryRouter initialEntries={['/app/admin/users']}>
        <AdminDashboard />
      </MemoryRouter>,
    );

    await screen.findByText('Hapag-Lloyd AG');
    // The per-user activity timeline has no backend route, so the row offers no such button.
    expect(screen.queryByRole('button', { name: /view activity/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));

    await screen.findByText('Awaiting verification');
    fireEvent.click(screen.getByRole('button', { name: 'Send verification email' }));

    await waitFor(() => {
      expect(mocks.resendVerification).toHaveBeenCalledWith('hesham.nasr@hlag.com');
    });
  });

  it('generates a pre-approved invitation for an existing organization', async () => {
    render(
      <MemoryRouter initialEntries={['/app/admin/users']}>
        <AdminDashboard />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Invite user' }));
    expect(await screen.findByRole('option', { name: 'Select role' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Abdullah' } });
    const lastName = screen.getByLabelText('Last name');
    lastName.focus();
    fireEvent.change(lastName, { target: { value: 'Rahman' } });
    expect(document.activeElement).toBe(lastName);
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'abdullah@customer.example' } });
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'SUPPLIER' } });
    expect(screen.getByRole('option', { name: 'Goldwind Green Methanol — goldwind.example — Verified for live market' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Pending Supplier — pending.example — Market verification pending' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Organization'), { target: { value: 'org-2' } });
    const generateInvitation = screen.getByRole('button', { name: 'Generate invitation' });
    await waitFor(() => expect(generateInvitation.hasAttribute('disabled')).toBe(false));
    fireEvent.click(generateInvitation);

    await waitFor(() => {
      expect(mocks.createInvitation).toHaveBeenCalledWith({
        email: 'abdullah@customer.example',
        first_name: 'Abdullah',
        last_name: 'Rahman',
        role: 'SUPPLIER',
        organization_id: 'org-2',
      });
    });
    expect(await screen.findByText('Invitation ready')).toBeTruthy();
    expect(screen.getByDisplayValue('https://app.verdaxis.exchange/accept-invite#token=claim-secret')).toBeTruthy();
  });

  it('creates a pre-approved organization and invitation in one action', async () => {
    mocks.createInvitation.mockResolvedValueOnce({
      user_id: 'invited-user-2',
      email: 'mei@northstar.example',
      role: 'BUYER',
      organization_name: 'Northstar Shipping',
      organization_created: true,
      acceptance_url: 'https://app.verdaxis.exchange/accept-invite#token=new-org-secret',
      expires_at: '2026-08-19T12:00:00Z',
      reissued: false,
    });
    render(
      <MemoryRouter initialEntries={['/app/admin/users']}>
        <AdminDashboard />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Invite user' }));
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Mei' } });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'mei@northstar.example' } });
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'BUYER' } });
    fireEvent.click(screen.getByRole('button', { name: 'New organization' }));
    fireEvent.change(screen.getByLabelText('Organization name'), { target: { value: 'Northstar Shipping' } });
    fireEvent.change(screen.getByLabelText('Organization type'), { target: { value: 'SHIPPING_LINE' } });
    fireEvent.change(screen.getByLabelText('Country'), { target: { value: 'SG' } });
    fireEvent.change(screen.getByLabelText('Tax ID (optional)'), { target: { value: 'SG-2026-001' } });
    const generateInvitation = screen.getByRole('button', { name: 'Generate invitation' });
    await waitFor(() => expect(generateInvitation.hasAttribute('disabled')).toBe(false));
    fireEvent.click(generateInvitation);

    await waitFor(() => {
      expect(mocks.createInvitation).toHaveBeenCalledWith({
        email: 'mei@northstar.example',
        first_name: 'Mei',
        last_name: null,
        role: 'BUYER',
        new_organization: {
          name: 'Northstar Shipping',
          type: 'SHIPPING_LINE',
          country_code: 'SG',
          tax_id: 'SG-2026-001',
        },
      });
    });
    expect(await screen.findByText('Invitation ready')).toBeTruthy();
    expect(screen.getByText(/Northstar Shipping/)).toBeTruthy();
  });

  it('kyc committed notification failure refreshes case without resubmit', async () => {
    const verifiedPending = { ...reviewCase, email_verified: true };
    const committed = { ...verifiedPending, account_status: 'APPROVED', requested_organizations: [] };
    mocks.reviewCase.mockResolvedValueOnce(verifiedPending).mockResolvedValueOnce(committed);
    // Real clients see the 502 wrapped by the outcome-unknown classification,
    // with the original error on .cause.
    mocks.approveUser.mockRejectedValueOnce(new ApiOutcomeUnknownError(new ApiError(
      'The decision was saved, but the notification email failed.',
      502,
      'KYC_NOTIFICATION_FAILED',
    )));

    render(
      <MemoryRouter initialEntries={['/app/admin/users']}>
        <AdminDashboard />
      </MemoryRouter>,
    );

    await screen.findByText('Hapag-Lloyd AG');
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve account' }));

    // The server kept the decision; the panel must reload it rather than
    // leave the approve action in place for a repeat submission.
    expect(mocks.approveUser).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.reviewCase).toHaveBeenCalledTimes(2));
    expect(mocks.reviewCase).toHaveBeenLastCalledWith('user-1');
    const complete = await screen.findByRole('button', { name: 'Onboarding complete' });
    expect((complete as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Approve account' })).toBeNull();
    // The operator sees the mapped notification-failure message, not a bare code.
    expect(screen.getByRole('alert').textContent).toContain('notification email failed');
  });

  it('disables the stale approve action when the post-failure reload fails', async () => {
    const verifiedPending = { ...reviewCase, email_verified: true };
    mocks.reviewCase.mockResolvedValueOnce(verifiedPending).mockRejectedValueOnce(new Error('reload failed'));
    mocks.approveUser.mockRejectedValueOnce(new ApiOutcomeUnknownError(new ApiError(
      'The decision was saved, but the notification email failed.',
      502,
      'KYC_NOTIFICATION_FAILED',
    )));

    render(
      <MemoryRouter initialEntries={['/app/admin/users']}>
        <AdminDashboard />
      </MemoryRouter>,
    );

    await screen.findByText('Hapag-Lloyd AG');
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    const approve = await screen.findByRole('button', { name: 'Approve account' });
    fireEvent.click(approve);

    expect(mocks.approveUser).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.reviewCase).toHaveBeenCalledTimes(2));
    // The reload failed, so the case state is untrusted: the review dialog
    // closes and the stale approve action is gone.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve account' })).toBeNull());
    expect(screen.queryByText(/complete each independent onboarding check/i)).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('The decision was saved, but its notification email failed.');
  });

  const renderAt = (path = '/app/admin/users') => render(
    <MemoryRouter initialEntries={[path]}><AdminDashboard /></MemoryRouter>,
  );
  const approvedUser = {
    id: 'user-9', email: 'lena@northstar.example', first_name: 'Lena', last_name: 'Ortiz', role: 'BUYER',
    status: 'APPROVED', created_at: '2026-07-29T15:00:00Z', org_name: 'Northstar Shipping',
    org_type: 'SHIPPING_LINE', org_provenance: 'REAL', organization_id: 'org-9',
  };

  it('says that a decision was saved when only the refresh fails', async () => {
    mocks.reviewCase.mockResolvedValueOnce({ ...reviewCase, email_verified: true }).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    mocks.approveUser.mockResolvedValueOnce({});
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Approve account' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The decision was saved, but the review could not be refreshed.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.approveUser).toHaveBeenCalledTimes(1);
  });

  it('asks before it rejects an account, then keeps the focus on the list', async () => {
    renderAt();
    const reject = await screen.findByRole('button', { name: 'Reject' });
    reject.focus();
    fireEvent.click(reject);
    const dialog = screen.getByRole('dialog', { name: 'Reject hesham.nasr@hlag.com?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(mocks.rejectUser).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(reject);

    mocks.rejectUser.mockResolvedValueOnce({});
    mocks.users.mockResolvedValue({ total: 0, items: [] });
    fireEvent.click(reject);
    fireEvent.click(screen.getByRole('button', { name: 'Reject account' }));
    expect(await screen.findByText('No accounts are waiting for review. New sign-ups appear here.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.rejectUser).toHaveBeenCalledTimes(1);
    expect(mocks.rejectUser).toHaveBeenCalledWith('user-1');
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Users' }));
  });

  it('keeps the rejection dialog open with the reason, and calls an unconfirmed result unknown', async () => {
    mocks.rejectUser
      .mockRejectedValueOnce(new ApiError('The account state cannot be changed.', 409, 'ACCOUNT_STATE_INVALID'))
      .mockRejectedValueOnce(new ApiOutcomeUnknownError(new TypeError('Failed to fetch')));
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject account' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('The account state cannot be changed.');
    expect(mocks.users).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reject account' }));
    expect(await within(dialog).findByText(/did not confirm the result/)).toBeTruthy();
    await waitFor(() => expect(mocks.users).toHaveBeenCalledTimes(2));
  });

  it('keeps the rows on screen during a refresh, and clears them when another filter fails to load', async () => {
    renderAt();
    await screen.findByText('Hapag-Lloyd AG');
    let fail: (error: Error) => void = () => undefined;
    mocks.users.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    fireEvent.click(screen.getByRole('button', { name: 'Approved' }));
    const list = screen.getByRole('region', { name: 'Users' });
    expect(list.getAttribute('aria-busy')).toBe('true');
    expect(within(list).getByText('hesham.nasr@hlag.com')).toBeTruthy();

    await act(async () => { fail(new TypeError('Failed to fetch')); });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Could not load users. Check your connection, then select Retry.');
    expect(alert.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText('hesham.nasr@hlag.com')).toBeNull();
    expect(screen.queryByText(/No Approved users found/)).toBeNull();

    mocks.users.mockResolvedValue({ total: 1, items: [approvedUser] });
    const retry = within(alert).getByRole('button', { name: 'Retry' });
    retry.focus();
    fireEvent.click(retry);
    expect(await screen.findByText('lena@northstar.example')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(list);
  });

  it('names the first missing item of an invitation', async () => {
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: 'Invite user' }));
    const generate = screen.getByRole('button', { name: 'Generate invitation' });
    const reason = () => document.getElementById(generate.getAttribute('aria-describedby') ?? '')?.textContent;
    expect(await screen.findByRole('option', { name: 'Choose a role first' })).toBeTruthy();
    expect(reason()).toBe('Enter a first name.');
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Mei' } });
    expect(reason()).toBe('Enter an email address.');
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'mei@northstar.example' } });
    expect(reason()).toBe('Choose a role.');
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'BUYER' } });
    expect(reason()).toBe('Choose an organization.');
    expect(await screen.findByText(/Choose New organization above to create one/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New organization' }));
    expect(reason()).toBe('Enter the organization name.');
  });

  it('shows that it resumes, and says how to start when no workspace is open', async () => {
    let finish: (value: null) => void = () => undefined;
    support.resume.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderAt();
    const resume = await screen.findByRole('button', { name: 'Resume active context' }) as HTMLButtonElement;
    fireEvent.click(resume);
    expect(resume.disabled).toBe(true);
    await act(async () => { finish(null); });
    expect(resume.disabled).toBe(false);
    expect(screen.getByRole('alert').textContent).toContain('No assisted workspace is open.');
  });

  it('repeats a failed eligibility check, and shows progress and failure of a replacement in its dialog', async () => {
    mocks.users.mockResolvedValue({ total: 1, items: [approvedUser] });
    support.entry.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ eligible: true, reason: null });
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: /Enter Northstar Shipping/ }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not check this organization.');
    expect(screen.queryByText(/not eligible/)).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    fireEvent.change(await screen.findByLabelText('Support reference'), { target: { value: 'CASE-42' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Scope confirmation' }));
    expect(support.entry).toHaveBeenCalledTimes(2);

    let failReplacement: (error: Error) => void = () => undefined;
    support.start
      .mockRejectedValueOnce(new ApiError('Active', 409, 'MARKET_SUPPORT_CONTEXT_REPLACEMENT_REQUIRED'))
      .mockImplementationOnce(() => new Promise((_, reject) => { failReplacement = reject; }));
    fireEvent.click(screen.getByRole('button', { name: 'Enter workspace' }));
    const dialog = await screen.findByRole('dialog', { name: 'Replace active assisted workspace?' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace context' }));
    expect(within(dialog).getAllByRole('button').every(button => (button as HTMLButtonElement).disabled)).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    await act(async () => { failReplacement(new ApiError('Not allowed.', 403)); });
    expect(within(dialog).getByRole('alert').textContent).toBe('Not allowed.');
    expect(support.start).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: 'org-9', replaceActive: true }));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect((screen.getByLabelText('Support reference') as HTMLInputElement).value).toBe('CASE-42');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows why an admin tab or an organization cannot be opened', async () => {
    mocks.users.mockResolvedValue({ total: 1, items: [approvedUser] });
    denials.current = {
      view_feedback: { reasonCode: 'ADMIN_ROLE_REQUIRED', message: 'Only administrator accounts can do this.' },
      market_support_assisted_orders: { reasonCode: 'MARKET_SUPPORT_DISABLED', message: 'Market Support is not enabled.' },
    };
    renderAt();
    const enter = await screen.findByRole('button', { name: /Enter Northstar Shipping/ });
    const textFor = (element: HTMLElement) => document.getElementById(element.getAttribute('aria-describedby') ?? '')?.textContent;
    expect(textFor(enter)).toBe('Market Support is not enabled.');
    expect(textFor(screen.getByText('Feedback'))).toBe('Only administrator accounts can do this.');
    expect(screen.getByRole('link', { name: 'Users' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Analytics' }).getAttribute('aria-current')).toBeNull();
  });

  it('retries a failed feedback read and explains an empty list', async () => {
    mocks.feedback.mockRejectedValueOnce(new ApiError('column "x" does not exist', 500)).mockResolvedValue({ items: [], total: 0 });
    renderAt('/app/admin/feedback');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not load feedback.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Messages sent with the Feedback button appear here/)).toBeTruthy();
  });

  it('does not expose unknown organization or outreach enums in Chinese', async () => {
    await loadNamespace('admin');
    await act(async () => { await i18n.changeLanguage('zh'); });
    mocks.users.mockResolvedValue({
      total: 1,
      items: [{
        id: 'future-user',
        email: 'future@example.test',
        first_name: 'Future',
        last_name: 'User',
        role: 'BUYER',
        status: 'PENDING',
        created_at: '2026-08-07T00:00:00Z',
        org_name: 'Future Fuels Ltd.',
        org_type: 'FUTURE_ORG',
        org_provenance: 'REAL',
        organization_id: 'future-org',
      }],
    });
    mocks.onboardingAttention.mockResolvedValue({
      generated_at: '2026-08-07T00:00:00Z',
      items: [{
        email: 'future@example.test',
        name: 'Future User',
        role: 'BUYER',
        stage: 'FUTURE_STAGE',
        since: '2026-08-06T00:00:00Z',
        organization_name: 'Future Fuels Ltd.',
        last_login: null,
      }],
    });

    render(
      <MemoryRouter initialEntries={['/app/admin/users']}>
        <AdminDashboard />
      </MemoryRouter>,
    );

    expect(await screen.findByText(/其他机构类型/)).toBeTruthy();
    expect(await screen.findByText('其他入驻阶段')).toBeTruthy();
    expect(screen.queryByText('FUTURE_ORG')).toBeNull();
    expect(screen.queryByText('FUTURE_STAGE')).toBeNull();
  });
});
