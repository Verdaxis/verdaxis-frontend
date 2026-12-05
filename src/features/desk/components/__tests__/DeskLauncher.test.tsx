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
  },
}));

vi.mock('../../api/deskApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/deskApi')>()),
  deskApi: deskApiMock,
}));

// The launcher checks the capabilities through its own small module.
vi.mock('../../api/capabilities', () => ({
  fetchDeskCapabilities: () => deskApiMock.capabilities(),
}));

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

describe('DeskLauncher', () => {
  afterEach(() => {
    deskApiMock.capabilities.mockReset();
  });

  it('renders nothing when the Desk is not enabled for the user', async () => {
    deskApiMock.capabilities.mockResolvedValue(capabilities({ enabled: false }));
    const { container } = render(<DeskLauncher />);

    await waitFor(() => expect(deskApiMock.capabilities).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing when the capability check fails', async () => {
    deskApiMock.capabilities.mockRejectedValue(new Error('not found'));
    const { container } = render(<DeskLauncher />);

    await waitFor(() => expect(deskApiMock.capabilities).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('opens the side Desk drawer and closes it with Escape', async () => {
    deskApiMock.capabilities.mockResolvedValue(capabilities());
    render(<DeskLauncher />);

    fireEvent.click(await screen.findByTestId('desk-launcher'));

    expect(await screen.findByTestId('desktop-side-desk')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Desk' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('Ask your Desk')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByTestId('desktop-side-desk')).toBeNull());
    expect(screen.getByTestId('desk-launcher')).toBeTruthy();
  });

  it('keeps the drawer open while the capabilities load again', async () => {
    deskApiMock.capabilities.mockResolvedValue(capabilities());
    render(<DeskLauncher />);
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
    render(<DeskLauncher />);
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
    render(<DeskLauncher />);
    await waitFor(() => expect(deskApiMock.capabilities).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('desk-launcher')).toBeNull();

    deskApiMock.capabilities.mockResolvedValue(capabilities());
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(await screen.findByTestId('desk-launcher')).toBeTruthy();
  });
});
