import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../../App';
import { EMPTY_DRAFT } from '../components/DeskComposer';
import { DeskDraftScope, useDeskDraft } from '../components/DeskDraftScope';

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
  return { authControl: { current: signedIn(true), signedIn, support: null as { id: string } | null } };
});

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => authControl.current,
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../../context/MarketSupportContext', () => ({
  useMarketSupport: () => ({ context: authControl.support }),
  MarketSupportProvider: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('../../../components/Layout', () => ({ Layout: ({ children, headerAction }: React.PropsWithChildren<{ headerAction?: React.ReactNode }>) =>
  <>{headerAction}{children}</> }));
vi.mock('../../../components/CommandCenter', () => ({ BuyerDashboard: () => null }));
vi.mock('../components/DeskLauncher', () => ({
  DeskLauncher: () => <DeskDraftScope><DraftInput /></DeskDraftScope>,
}));

let restoreLate: () => void;
function DraftInput() {
  const [draft, setDraft] = useDeskDraft(EMPTY_DRAFT, 'first');
  restoreLate = () => setDraft({ ...EMPTY_DRAFT, text: 'Old request' });
  return <input value={draft.text} onChange={(event) => setDraft({ ...draft, text: event.target.value })} />;
}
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
    authControl.support = null;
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

  it.each(['user', 'organization', 'support'])('keeps drafts across zoom but clears them on a %s change while gated', async (change) => {
    const desktop = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal('matchMedia', (query: string) => query === '(min-width: 768px)' ? desktop : new EventTarget());
    const resize = (width: number) => act(() => {
      desktop.matches = width >= 768;
      desktop.dispatchEvent(Object.assign(new Event('change'), { matches: desktop.matches }));
    });
    const app = () => <MemoryRouter initialEntries={['/app/home']}><AppRoutes /></MemoryRouter>;
    const view = render(app());
    await act(() => vi.dynamicImportSettled());
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Compare January offers' } });
    resize(683);
    expect(await screen.findByTestId('desktop-only-gate')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    resize(850);
    expect(await screen.findByRole('textbox')).toHaveProperty('value', 'Compare January offers');
    const oldRequest = restoreLate;
    resize(683);
    if (change === 'support') authControl.support = { id: 'assisted' };
    else if (change === 'user') authControl.current.user!.id = 'second-user';
    else authControl.current.user!.organization_id = 'second-organization';
    view.rerender(app());
    authControl.current = authControl.signedIn(true);
    authControl.support = null;
    view.rerender(app());
    act(() => oldRequest());
    resize(850);
    expect(await screen.findByRole('textbox')).toHaveProperty('value', '');
  });

  it('sends a signed-out visitor to the login page', async () => {
    authControl.current = authControl.signedIn(false);
    renderAt('/m/desk');

    expect(await screen.findByTestId('login-page')).toBeTruthy();
    expect(screen.queryByTestId('mobile-desk-shell')).toBeNull();
  });
});
