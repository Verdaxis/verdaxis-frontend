import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, renderWithProviders, screen, waitFor } from './test-utils';
import { DataAnalytics } from '../components/DataAnalytics';
import { ApiError } from '../services/api';
import i18n, { loadNamespace } from '../i18n';

const subscriptionsMeMock = vi.fn();
const fleetIntelligenceGetMock = vi.fn();
const useAuthMock = vi.fn();
const contentReadyMock = vi.fn();

vi.mock('../hooks/useDashboardContentReady', () => ({
  useDashboardContentReady: (...args: unknown[]) => contentReadyMock(...args),
}));

vi.mock('../services/api', async importOriginal => ({
  ...await importOriginal<typeof import('../services/api')>(),
  api: {
    subscriptions: {
      me: (...args: unknown[]) => subscriptionsMeMock(...args),
    },
    fleetIntelligence: {
      get: (...args: unknown[]) => fleetIntelligenceGetMock(...args),
    },
  },
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => useAuthMock(),
}));

describe('DataAnalytics', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  beforeEach(() => {
    subscriptionsMeMock.mockReset();
    fleetIntelligenceGetMock.mockReset();
    useAuthMock.mockReset();
    contentReadyMock.mockReset();

    subscriptionsMeMock.mockResolvedValue({ id: 'sub-1', org_id: 'org-1', tier: 'free', is_active: true });
    fleetIntelligenceGetMock.mockResolvedValue({
      entries: [
        {
          fuel: 'Bio Methanol',
          ordered_vessels: 10,
          delivered_vessels: 4,
          avg_consumption_mt: 9000,
          color: '#5DADE2',
        },
      ],
      sources: ['Fleet intelligence mock'],
      last_updated: '2026-05-14T08:00:00Z',
    });
  });

  it('records readiness only after live data and subscription succeed', async () => {
    await loadNamespace('dashboard');
    useAuthMock.mockReturnValue({ user: { id: 'buyer-1', role: 'BUYER' } });
    let resolveFleet!: (value: unknown) => void;
    fleetIntelligenceGetMock.mockReturnValueOnce(new Promise(resolve => { resolveFleet = resolve; }));

    renderWithProviders(<DataAnalytics />);
    await waitFor(() => expect(subscriptionsMeMock).toHaveBeenCalled());
    expect(contentReadyMock).toHaveBeenLastCalledWith('DATA_ANALYTICS', false);

    await act(async () => resolveFleet({ entries: [], sources: [], last_updated: '' }));
    await waitFor(() => expect(contentReadyMock).toHaveBeenLastCalledWith('DATA_ANALYTICS', true));
  });

  it('renders representative analytics chrome and analytical labels in Chinese', async () => {
    await loadNamespace('dashboard');
    await i18n.changeLanguage('zh');
    useAuthMock.mockReturnValue({ user: { role: 'BUYER' } });

    renderWithProviders(<DataAnalytics />);

    expect(await screen.findByRole('heading', { name: '数据与分析' })).toBeTruthy();
    expect(screen.getByText('供应：生产商项目储备')).toBeTruthy();
    expect(screen.getAllByText('中国').length).toBeGreaterThan(0);
    expect((await screen.findAllByText('Bio Methanol')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/MT\/yr/).length).toBeGreaterThan(0);
    expect(await screen.findByText('解锁完整供需情报')).toBeTruthy();
    expect((await screen.findAllByText('已交付 4/10')).length).toBeGreaterThan(0);
  });

  it('does not leak an unknown backend fuel label into Chinese', async () => {
    fleetIntelligenceGetMock.mockResolvedValue({
      entries: [{
        fuel: 'Unreleased Blend',
        ordered_vessels: 2,
        delivered_vessels: 1,
        avg_consumption_mt: 5000,
        color: '#64748B',
      }],
      sources: [],
      last_updated: '2026-05-14T08:00:00Z',
    });
    await loadNamespace('dashboard');
    await i18n.changeLanguage('zh');
    useAuthMock.mockReturnValue({ user: { role: 'ADMIN' } });

    renderWithProviders(<DataAnalytics />);

    expect(await screen.findByText('其他燃料')).toBeTruthy();
    expect(screen.queryByText('Unreleased Blend')).toBeNull();
  });

  it('keeps the paywall overlay for free-tier non-admin users', async () => {
    useAuthMock.mockReturnValue({
      user: { role: 'BUYER' },
    });

    renderWithProviders(<DataAnalytics />);

    await waitFor(() => {
      expect(screen.getByText('Unlock Full Supply & Demand Intelligence')).toBeTruthy();
    });
    expect((await screen.findAllByText('4/10 delivered')).length).toBeGreaterThan(0);
    expect(screen.getByText(/^Source: Fleet intelligence mock\. Estimated demand: delivered vessels ×/)).toBeTruthy();
    expect(screen.getByText(/Live fleet dataset · Updated: 2026-05-14 08:00:00 UTC/)).toBeTruthy();
    expect(screen.getByText(/Static dataset · /)).toBeTruthy();
    expect(screen.queryByText('Verdaxis illustrative sample')).toBeNull();
  });

  it('offers a working way to upgrade', async () => {
    useAuthMock.mockReturnValue({ user: { role: 'BUYER' } });
    renderWithProviders(<DataAnalytics />);
    expect((await screen.findByRole('link', { name: 'Contact sales to upgrade' })).getAttribute('href')).toBe('mailto:sales@verdaxis.exchange');
  });

  it('shows no paywall while the plan is unknown, and checks again after a failure', async () => {
    useAuthMock.mockReturnValue({ user: { role: 'BUYER' } });
    let failFirst!: (error: Error) => void;
    subscriptionsMeMock
      .mockReturnValueOnce(new Promise((_resolve, reject) => { failFirst = reject; }))
      .mockResolvedValueOnce({ id: 'sub-1', org_id: 'org-1', tier: 'standard', is_active: true });
    renderWithProviders(<DataAnalytics />);
    expect(await screen.findByText('Checking your plan…')).toBeTruthy();
    await act(async () => failFirst(new Error('offline')));
    expect((await screen.findByRole('alert')).textContent).toContain('We could not check your plan.');
    expect(screen.queryByText('Unlock Full Supply & Demand Intelligence')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Checking your plan…')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Unlock Full Supply & Demand Intelligence')).toBeNull();
    expect(fleetIntelligenceGetMock).toHaveBeenCalledOnce();
  });

  it('shows the paywall to a user without an organization', async () => {
    useAuthMock.mockReturnValue({ user: { role: 'BUYER' } });
    subscriptionsMeMock.mockRejectedValueOnce(new ApiError('Organization required', 403, 'ORGANIZATION_REQUIRED'));
    renderWithProviders(<DataAnalytics />);
    expect(await screen.findByText('Unlock Full Supply & Demand Intelligence')).toBeTruthy();
  });

  it('distinguishes a successful zero-entry response from unavailable data', async () => {
    fleetIntelligenceGetMock.mockResolvedValue({
      entries: [],
      sources: ['Fleet intelligence live'],
      last_updated: '2026-05-15T08:00:00Z',
    });
    useAuthMock.mockReturnValue({ user: { role: 'ADMIN' } });

    renderWithProviders(<DataAnalytics />);

    expect(await screen.findByText(/Live fleet dataset returned zero entries · Updated: 2026-05-15/)).toBeTruthy();
    expect(screen.getByText('No fleet demand entries in this update.')).toBeTruthy();
    expect(screen.getByText(/^Source: Fleet intelligence live\./)).toBeTruthy();
    expect(screen.queryByText(/Live fleet data is unavailable/)).toBeNull();
  });

  it('labels fallback figures as sample data when the API is unavailable', async () => {
    fleetIntelligenceGetMock.mockRejectedValue(new Error('unavailable'));
    useAuthMock.mockReturnValue({ user: { role: 'ADMIN' } });

    renderWithProviders(<DataAnalytics />);

    expect((await screen.findByRole('status')).textContent).toContain('Live fleet data is unavailable; the values below are an illustrative sample.');
    // The status stays in plain sight beside the figures, not only in an explanation.
    expect(screen.getByText('Verdaxis illustrative sample').closest('[hidden], [data-info-tip-text]')).toBeNull();
    expect(screen.queryByText(/Updated:/)).toBeNull();
    expect(contentReadyMock).toHaveBeenLastCalledWith('DATA_ANALYTICS', true);
  });

  it('unlocks the screen for admin users even without a premium subscription', async () => {
    useAuthMock.mockReturnValue({
      user: { role: 'ADMIN' },
    });

    renderWithProviders(<DataAnalytics />);

    await waitFor(() => {
      expect(fleetIntelligenceGetMock).toHaveBeenCalled();
    });

    expect(subscriptionsMeMock).not.toHaveBeenCalled();
    expect(screen.queryByText('Unlock Full S&D Intelligence')).toBeNull();
    expect(screen.getByText('Supply: Producer Pipeline')).toBeTruthy();
    expect(screen.getByText('Demand: Dual-Fuel Fleet')).toBeTruthy();
    expect((await screen.findAllByText('4/10 delivered')).length).toBeGreaterThan(0);
  });
});
