import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../../App';

const { authControl } = vi.hoisted(() => {
  const signedIn = (isAuthenticated: boolean) => ({
    user: isAuthenticated
      ? { id: 'user-1', role: 'BUYER', organization_id: 'org-1', must_change_password: false }
      : null,
    isAuthenticated,
    isLoading: false,
    isBackendUnavailable: false,
    checkAuth: () => undefined,
  });
  return { authControl: { current: signedIn(true), signedIn } };
});

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => authControl.current,
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../components/MobileDeskShell', async () => {
  const { useLocation } = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  const MobileDeskShellStub = () => <div data-testid="mobile-desk-shell" data-path={useLocation().pathname} />;
  return { default: MobileDeskShellStub };
});
vi.mock('../../../components/public/LegacyRedirect', async () => {
  const { useLocation } = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  const LegacyRedirectStub = () => <div data-testid="legacy-redirect" data-path={useLocation().pathname} />;
  return { default: LegacyRedirectStub };
});
vi.mock('../../../components/MobileGateScreen', () => ({
  default: () => <div data-testid="desktop-only-gate" />,
}));
vi.mock('../../../pages/LoginPage', () => ({
  default: () => <div data-testid="login-page" />,
}));

/** A phone: the gate's desktop media query does not match. */
function stubPhoneViewport() {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })));
}

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryRouter>,
  );
}

describe('the mobile Desk route', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    authControl.current = authControl.signedIn(true);
  });

  const deskPaths = ['/m', '/m/desk', '/m/orders', '/m/profile'];

  it.each(deskPaths)('opens %s on a phone without the desktop-only gate', async (path) => {
    stubPhoneViewport();
    renderAt(path);

    expect(await screen.findByTestId('mobile-desk-shell')).toBeTruthy();
    expect(screen.queryByTestId('desktop-only-gate')).toBeNull();
  });

  it.each(['/m', '/m/'])('sends %s to the Desk tab inside the service worker scope', async (path) => {
    stubPhoneViewport();
    renderAt(path);

    expect((await screen.findByTestId('mobile-desk-shell')).getAttribute('data-path')).toBe('/m/desk');
  });

  it('leaves the public producer map to its own route', async () => {
    stubPhoneViewport();
    renderAt('/map/producers');

    expect((await screen.findByTestId('legacy-redirect')).getAttribute('data-path')).toBe('/map/producers');
    expect(screen.queryByTestId('mobile-desk-shell')).toBeNull();
  });

  it('keeps the desktop-only gate on the trading workspace', async () => {
    stubPhoneViewport();
    renderAt('/app/home');

    expect(await screen.findByTestId('desktop-only-gate')).toBeTruthy();
    expect(screen.queryByTestId('mobile-desk-shell')).toBeNull();
  });

  it('sends a signed-out visitor to the login page', async () => {
    authControl.current = authControl.signedIn(false);
    renderAt('/m/desk');

    expect(await screen.findByTestId('login-page')).toBeTruthy();
    expect(screen.queryByTestId('mobile-desk-shell')).toBeNull();
  });
});
