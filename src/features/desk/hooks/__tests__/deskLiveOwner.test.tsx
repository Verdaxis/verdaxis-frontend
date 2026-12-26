import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { getAuthGeneration } from '../../../../services/authToken';
import { capabilities, deskEvent } from '../../__tests__/fixtures';
import { deskApi } from '../../api/deskApi';
import { AccountDraftScope } from '../../components/DeskDraftScope';
import { MobileDeskShell } from '../../components/MobileDeskShell';
import { deskLiveStore } from '../../liveUpdates';

let organization = 'first';
vi.mock('../../../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'same-user', organization_id: organization, role: 'BUYER' } }),
}));
vi.mock('../../../../context/MarketSupportContext', () => ({ useMarketSupport: () => ({ context: null }) }));
vi.mock('../../pwa', () => ({ installDeskManifest: vi.fn(), registerDeskServiceWorker: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  deskLiveStore.clear();
});

it('switches the mounted mobile feed between organizations without changing sign-in', async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
  const generation = getAuthGeneration();
  const sources: FakeSource[] = [];
  class FakeSource extends EventTarget {
    onopen?: () => void;
    close = vi.fn();
    constructor() {
      super();
      sources.push(this);
    }
    alert(text: string) {
      const event = deskEvent({ id: text, kind: 'proactive_card', mode: 'proactive', content: { text } });
      this.dispatchEvent(new MessageEvent('proactive_card', { data: JSON.stringify({ event }) }));
    }
  }
  vi.stubGlobal('EventSource', FakeSource);
  const load = vi.spyOn(deskApi, 'capabilities').mockResolvedValue(capabilities({ proactive_enabled: true }));
  vi.spyOn(deskApi.threads, 'list').mockResolvedValue([]);
  vi.spyOn(deskApi.proposals, 'list').mockResolvedValue([]);
  vi.spyOn(deskApi, 'streamToken').mockResolvedValue('test');
  vi.spyOn(deskApi, 'feed').mockResolvedValue({ items: [], next_cursor: null });
  const app = () => (
    <MemoryRouter initialEntries={['/m/desk']}>
      <Routes>
        <Route path="/m/*" element={<AccountDraftScope><MobileDeskShell /></AccountDraftScope>} />
      </Routes>
    </MemoryRouter>
  );
  const { rerender, unmount } = render(app());
  await waitFor(() => expect(sources).toHaveLength(1));
  await act(async () => { sources[0].onopen?.(); });
  act(() => sources[0].alert('First workspace'));
  await screen.findByText('First workspace');

  organization = 'second';
  rerender(app());
  expect(sources[0].close).toHaveBeenCalledOnce();
  expect(screen.queryByText('First workspace')).toBeNull();
  await waitFor(() => expect(sources).toHaveLength(2));
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => { sources[1].onopen?.(); });
  act(() => {
    sources[0].alert('Late message');
    sources[1].alert('Second workspace');
  });
  await screen.findByText('Second workspace');
  expect(screen.queryByText('First workspace')).toBeNull();
  expect(screen.queryByText('Late message')).toBeNull();
  expect(getAuthGeneration()).toBe(generation);
  unmount();
});
