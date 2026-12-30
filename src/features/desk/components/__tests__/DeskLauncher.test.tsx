import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { DeskLauncher } from '../DeskLauncher';
import { capabilities } from '../../__tests__/fixtures';

const { deskApiMock } = vi.hoisted(() => ({
  deskApiMock: {
    capabilities: vi.fn(),
    threads: { list: vi.fn(async () => []), events: vi.fn(async () => []) },
    proposals: { list: vi.fn(async () => []) },
  },
}));

vi.mock('../../api/deskApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/deskApi')>()),
  deskApi: deskApiMock,
}));

// The launcher checks the capabilities through its own small module.
vi.mock('../../../../context/AuthContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../context/AuthContext')>()),
  useAuth: () => ({ user: null }),
}));
vi.mock('../../api/capabilities', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/capabilities')>()),
  fetchDeskCapabilities: () => deskApiMock.capabilities(),
}));

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
  // Give the module loader time to compile the lazy drawer once, independent
  // of the one-second assertion window for actual UI interactions.
  await import('../DesktopSideDesk');
});

describe('DeskLauncher', () => {
  afterEach(() => {
    deskApiMock.capabilities.mockReset();
  });

  it('renders nothing when the Desk is not enabled for the user', async () => {
    deskApiMock.capabilities.mockResolvedValue(capabilities({ enabled: false }));
    const { container } = render(<DeskLauncher onNavigate={vi.fn()} onOpenMarket={vi.fn()} />);

    await waitFor(() => expect(deskApiMock.capabilities).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing when the capability check fails', async () => {
    deskApiMock.capabilities.mockRejectedValue(new Error('not found'));
    const { container } = render(<DeskLauncher onNavigate={vi.fn()} onOpenMarket={vi.fn()} />);

    await waitFor(() => expect(deskApiMock.capabilities).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('opens the side Desk drawer and closes it with Escape', async () => {
    deskApiMock.capabilities.mockResolvedValue(capabilities());
    const onOpenChange = vi.fn();
    render(<DeskLauncher onNavigate={vi.fn()} onOpenMarket={vi.fn()} onOpenChange={onOpenChange} />);

    fireEvent.click(await screen.findByTestId('desk-launcher'));

    expect(await screen.findByTestId('desktop-side-desk')).toBeTruthy();
    expect(onOpenChange.mock.calls).toEqual([[true]]);
    expect(screen.getByRole('tab', { name: 'Chat' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('What should I check?')).toBeTruthy();
    // The workspace keeps room for the drawer only while it is open.
    const dock = () => document.documentElement.style.getPropertyValue('--vela-dock');
    expect(dock()).toContain('36rem');
    fireEvent.click(screen.getByRole('button', { name: 'Expand Vela' }));
    expect(dock()).toContain('68rem');
    expect(screen.getByRole('button', { name: 'Collapse Vela' }).getAttribute('aria-expanded')).toBe('true');

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('desktop-side-desk')).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId('desk-launcher'));
    expect(document.documentElement.style.getPropertyValue('--vela-dock')).toBe('');
    expect(onOpenChange.mock.lastCall).toEqual([false]);
  });

  it('leaves focus in the page when Escape there closes the drawer', async () => {
    deskApiMock.capabilities.mockResolvedValue(capabilities());
    render(<><button type="button">Page filter</button><DeskLauncher onNavigate={vi.fn()} onOpenMarket={vi.fn()} /></>);
    fireEvent.click(await screen.findByTestId('desk-launcher'));
    await screen.findByTestId('desktop-side-desk');

    const filter = screen.getByRole('button', { name: 'Page filter' });
    filter.focus();
    fireEvent.keyDown(filter, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('desktop-side-desk')).toBeNull());
    expect(document.activeElement).toBe(filter);
  });

  it('keeps an unsent message through Escape, a tab change and a closed drawer', async () => {
    deskApiMock.capabilities.mockResolvedValue(capabilities());
    render(<DeskLauncher onNavigate={vi.fn()} onOpenMarket={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('desk-launcher'));
    const field = await screen.findByLabelText('Message');
    fireEvent.change(field, { target: { value: 'Cheapest B30' } });

    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.getByTestId('desktop-side-desk')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Orders & Mandates' }));
    expect(screen.queryByLabelText('Message')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(await screen.findByTestId('desk-launcher'));

    fireEvent.click(await screen.findByRole('tab', { name: 'Chat' }));
    expect((await screen.findByLabelText('Message') as HTMLTextAreaElement).value).toBe('Cheapest B30');
  });

  it('keeps the drawer open while the capabilities load again', async () => {
    deskApiMock.capabilities.mockResolvedValue(capabilities());
    render(<DeskLauncher onNavigate={vi.fn()} onOpenMarket={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('desk-launcher'));
    expect(await screen.findByTestId('desktop-side-desk')).toBeTruthy();

    deskApiMock.capabilities.mockReturnValue(new Promise(() => undefined));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(deskApiMock.capabilities).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('desktop-side-desk')).toBeTruthy();
  });

  it('hides the open drawer when a check after a tab switch finds the Desk turned off', async () => {
    deskApiMock.capabilities.mockResolvedValue(capabilities());
    render(<DeskLauncher onNavigate={vi.fn()} onOpenMarket={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('desk-launcher'));
    expect(await screen.findByTestId('desktop-side-desk')).toBeTruthy();

    deskApiMock.capabilities.mockResolvedValue(capabilities({ enabled: false }));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(screen.queryByTestId('desktop-side-desk')).toBeNull());
    expect(screen.queryByTestId('desk-launcher')).toBeNull();
  });

  it('shows the launcher when a later check finds the Desk turned on', async () => {
    deskApiMock.capabilities.mockResolvedValue(capabilities({ enabled: false }));
    render(<DeskLauncher onNavigate={vi.fn()} onOpenMarket={vi.fn()} />);
    await waitFor(() => expect(deskApiMock.capabilities).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('desk-launcher')).toBeNull();

    deskApiMock.capabilities.mockResolvedValue(capabilities());
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(await screen.findByTestId('desk-launcher')).toBeTruthy();
  });
});
