import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities } from '../../__tests__/fixtures';
import { type DeskUpdate, urgentUpdate } from '../../api/updates';
import { UPDATE_CHECK_MS } from '../../hooks/useDeskUpdates';
import { DeskLauncher } from '../DeskLauncher';

const mocks = vi.hoisted(() => ({ capabilities: vi.fn(), updates: vi.fn(), drawer: vi.fn() }));

vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'buyer', organization_id: '11111111-1111-4111-8111-111111111111' } }) }));
vi.mock('../../api/capabilities', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/capabilities')>()),
  fetchDeskCapabilities: () => mocks.capabilities(),
}));
vi.mock('../../api/updates', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/updates')>()),
  fetchDeskUpdates: () => mocks.updates(),
}));
vi.mock('../DesktopSideDesk', () => ({
  DesktopSideDesk: (props: { onClose: () => void }) => {
    mocks.drawer(props);
    return <button type="button" onClick={props.onClose}>Close drawer</button>;
  },
}));

const update = (seq: number, card: object): DeskUpdate => (
  { id: `event-${seq}`, seq, artifacts: [card] } as unknown as DeskUpdate
);
const opportunity = (trigger_kind: string) => ({ artifact_type: 'proactive_opportunity', trigger_kind });
const brief = (seq: number) => update(seq, opportunity('morning_brief'));
const match = (seq: number) => update(seq, opportunity('match_approval'));

const ORGANIZATION = '11111111-1111-4111-8111-111111111111';
const SEEN = `verdaxis_velaSeen:buyer:${ORGANIZATION}`;
const dot = () => screen.queryByTestId('desk-launcher-dot');
const popup = () => screen.queryByTestId('desk-update-popup');
const renderLauncher = async () => {
  render(<DeskLauncher onNavigate={vi.fn()} onOpenMarket={vi.fn()} />);
  await screen.findByTestId('desk-launcher');
  await waitFor(() => expect(mocks.updates).toHaveBeenCalled());
};

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

beforeEach(() => {
  localStorage.clear();
  mocks.updates.mockReset().mockResolvedValue([]);
  mocks.drawer.mockReset();
  mocks.capabilities.mockReset().mockResolvedValue(
    capabilities({ proactive_enabled: true }),
  );
});

describe('updates while Vela is closed', () => {
  afterEach(() => vi.useRealTimers());

  it('starts quietly: updates from before the first visit are not new', async () => {
    mocks.updates.mockResolvedValue([match(7), brief(6)]);
    await renderLauncher();
    await waitFor(() => expect(localStorage.getItem(SEEN)).toBe('7'));
    expect(dot()).toBeNull();
    expect(popup()).toBeNull();
  });

  it('shows only a dot for a morning brief', async () => {
    localStorage.setItem(SEEN, '7');
    mocks.updates.mockResolvedValue([brief(8), match(7)]);
    await renderLauncher();
    expect(await screen.findByText('New updates')).toBeTruthy();
    expect(popup()).toBeNull();
  });

  it('opens Vela at an urgent update and clears the dot once her feed has loaded', async () => {
    localStorage.setItem(SEEN, '7');
    mocks.updates.mockResolvedValue([brief(9), match(8)]);
    await renderLauncher();
    expect(await screen.findByText('A matched trade needs your approval.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    await screen.findByText('Close drawer');
    const props = mocks.drawer.mock.lastCall![0];
    expect(props.visit).toEqual({ id: 'event-8', key: 'event-8' });
    act(() => props.onFeedSeen(9));
    expect(localStorage.getItem(SEEN)).toBe('9');
    fireEvent.click(screen.getByText('Close drawer'));
    await screen.findByTestId('desk-launcher');
    expect(dot()).toBeNull();
    expect(popup()).toBeNull();
  });

  it('keeps the dot after the pop-up is closed', async () => {
    localStorage.setItem(SEEN, '7');
    mocks.updates.mockResolvedValue([match(8)]);
    await renderLauncher();
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(popup()).toBeNull();
    expect(dot()).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('desk-launcher'));
  });

  it('checks again each minute, and never while she is open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await renderLauncher();
    const before = mocks.updates.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS));
    expect(mocks.updates).toHaveBeenCalledTimes(before + 1);
    fireEvent.click(screen.getByTestId('desk-launcher'));
    await screen.findByText('Close drawer');
    await act(() => vi.advanceTimersByTimeAsync(UPDATE_CHECK_MS * 3));
    expect(mocks.updates).toHaveBeenCalledTimes(before + 1);
  });

  it('does not check while the Desk is paused', async () => {
    mocks.capabilities.mockResolvedValue(capabilities({ proactive_enabled: true, paused: true }));
    render(<DeskLauncher onNavigate={vi.fn()} onOpenMarket={vi.fn()} />);
    await screen.findByTestId('desk-launcher');
    expect(mocks.updates).not.toHaveBeenCalled();
  });
});

it.each([
  [opportunity('match_approval'), 'match'],
  [opportunity('price_below'), 'price'],
  [opportunity('price_above'), 'price'],
  [opportunity('port_savings'), undefined],
  [{ artifact_type: 'booking_reminder' }, 'booking'],
  [{ artifact_type: 'execution_receipt' }, 'order'],
  [{ artifact_type: 'spread_monitor', kind: 'crossing' }, 'spread'],
  [{ artifact_type: 'spread_monitor', kind: 'review' }, undefined],
])('rates %o as %s', (card, expected) => {
  expect(urgentUpdate(update(1, card))).toBe(expected);
});
