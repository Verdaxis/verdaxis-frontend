import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
});
