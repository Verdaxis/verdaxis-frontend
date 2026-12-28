import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { capabilities, deskActions, mandate } from '../../../__tests__/fixtures';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import { createDeskApi } from '../../../api/deskApi';
import type { DeskMandate, MandatePauseArtifact } from '../../../api/deskTypes';
import { getPasskeyAssertion } from '../../../api/webauthn';
import { deskLiveStore } from '../../../liveUpdates';
import { DeskActionsProvider } from '../../DeskActionsContext';
import { MandatesPanel } from '../../MandatesPanel';
import { ArtifactRenderer } from '../ArtifactRenderer';
import { pauseTime } from '../MandatePauseReply';

vi.mock('../../../api/webauthn', async load => ({
  ...(await load<typeof import('../../../api/webauthn')>()), getPasskeyAssertion: vi.fn(),
}));

const updated = '2026-12-02T11:00:00.000003Z';
const active = mandate({
  id: '3b0a490a-fcdd-4da0-a986-9317af327b73',
  expires_at: '2090-12-31T23:59:59Z',
  updated_at: '2026-12-01T11:00:00.000001Z',
});
const draft: MandatePauseArtifact = {
  artifact_type: 'mandate_pause', artifact_id: 'ef978991-9919-4da9-9f00-525babce2503',
  mandate: active, resume_at: '2089-01-15T09:00:00Z',
};
const paused = mandate({ ...active, status: 'paused', resume_at: draft.resume_at, updated_at: updated });
const signed = { challenge_id: 'a' } as Awaited<ReturnType<typeof getPasskeyAssertion>>;
const assertion = vi.mocked(getPasskeyAssertion);
const confirm = () => screen.findByTestId('confirm-mandate-pause');

function setup(row = active, artifact = draft, hasPasskey = true) {
  const transport = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/desk/webauthn/step-up/start') return { challenge_id: 'a', options: {} };
    if (path === '/desk/mandates?mandate_id=' + active.id) return { mandates: [row] };
    if (init?.method === 'POST' && path === '/desk/mandates/pause-from-chat/' + artifact.artifact_id) {
      return { mandate: { ...paused, resume_at: artifact.resume_at } };
    }
    throw new Error(path);
  });
  const api = createDeskApi(transport);
  const actions = deskActions({ mandatePauseActions: { api, hasPasskey } });
  const view = render(<DeskActionsProvider value={actions}><ArtifactRenderer artifact={artifact} /></DeskActionsProvider>);
  const writes = () => transport.mock.calls.filter(([, init]) => init?.method === 'POST')
    .map(([path, init]) => [path, JSON.parse(init.body)]);
  return { ...view, transport, writes };
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

afterEach(() => {
  cleanup();
  assertion.mockReset();
  deskLiveStore.clear();
});

describe('reviewing a pause from chat', () => {
  it('accepts an explicit indefinite pause but rejects incomplete or malformed schedules and snapshots', () => {
    expect(isValidDeskArtifact(draft)).toBe(true);
    expect(isValidDeskArtifact({ ...draft, resume_at: null })).toBe(true);
    for (const resume_at of [undefined, false, '2089-02-30T10:00:00Z', '2089-01-15T10:00:00', '2089-01-15T10:00:00.1Z', active.expires_at]) {
      expect(isValidDeskArtifact({ ...draft, resume_at })).toBe(false);
    }
    for (const change of [{ id: '' }, { updated_at: null }, { status: 'paused' }, { max_daily_qty_mt: {} }, { rules: null }]) {
      expect(isValidDeskArtifact({ ...draft, mandate: { ...active, ...change } })).toBe(false);
    }
  });

  it('keeps the local time, UTC day changes and nonzero seconds, with no duplicate time in UTC', () => {
    const same = pauseTime('2027-01-15T09:00:00Z', 'en', 'Asia/Singapore');
    expect(same.local).toMatch(/Jan 15, 2027.*5:00\s*PM/);
    expect(same.utc).toBe('09:00 UTC');
    expect(pauseTime('2027-01-15T09:00:00Z', 'zh', 'Asia/Singapore').local).toContain('17:00');
    const next = pauseTime('2026-12-31T20:30:45Z', 'en', 'Asia/Singapore');
    expect(next.local).toMatch(/Jan 1, 2027.*4:30:45/);
    expect(next.utc).toBe('Dec 31, 2026 20:30:45 UTC');
    expect(pauseTime('2027-01-15T09:00:00Z', 'en', 'UTC').utc).toBeUndefined();
  });

  it('discloses the automatic restart and signs only the saved artifact after confirmation', async () => {
    assertion.mockResolvedValue(signed);
    const { writes } = setup();
    const button = await confirm();
    const schedule = screen.getByText(/Resumes automatically/);
    expect(schedule.textContent).toMatch(/2089.*UTC.*Open orders stay on the book/);
    expect(button.getAttribute('aria-describedby')).toBe(schedule.id);
    expect(button.textContent).toBe('Confirm pause');
    expect(writes()).toEqual([]);
    fireEvent.click(button);
    await screen.findByTestId('mandate-paused');
    expect(writes()).toEqual([
      ['/desk/webauthn/step-up/start', { purpose: 'activate_mandate', target_id: 'pause-until:' + draft.artifact_id }],
      ['/desk/mandates/pause-from-chat/' + draft.artifact_id, { webauthn_assertion: signed }],
    ]);
    expect(screen.queryByTestId('confirm-mandate-pause')).toBeNull();
  });

  it('sends no signature or client-provided terms for an indefinite pause', async () => {
    const { writes } = setup(active, { ...draft, resume_at: null });
    fireEvent.click(await confirm());
    expect((await screen.findByTestId('mandate-paused')).textContent).toContain('You decide');
    expect(writes()).toEqual([['/desk/mandates/pause-from-chat/' + draft.artifact_id, {}]]);
    expect(assertion).not.toHaveBeenCalled();
  });

  it('rejects a passkey that returns after leaving the review', async () => {
    let release!: (value: typeof signed) => void;
    assertion.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const { unmount, writes } = setup();
    fireEvent.click(await confirm());
    await waitFor(() => expect(assertion).toHaveBeenCalled());
    unmount();
    await act(async () => release(signed));
    expect(writes()).toHaveLength(1);
  });

  it.each([true, false])('a held passkey follows the exact revision after a live refresh (changed = %s)', async changed => {
    let release!: (value: typeof signed) => void;
    assertion.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const { transport, writes } = setup();
    fireEvent.click(await confirm());
    await waitFor(() => expect(assertion).toHaveBeenCalled());
    transport.mockResolvedValueOnce({ mandates: [changed ? { ...active, updated_at: updated } : active] });
    await act(async () => deskLiveStore.invalidate('mandates'));
    await act(async () => release(signed));
    if (changed) {
      expect(await screen.findByText(i18n.t('desk:pauseChat.changed'))).toBeTruthy();
      expect(writes()).toHaveLength(1);
    } else {
      await screen.findByTestId('mandate-paused');
      expect(writes()).toHaveLength(2);
    }
  });

  it('checks without writing again after a lost response', async () => {
    const { transport, writes } = setup(active, draft, false);
    const button = await confirm();
    transport.mockRejectedValueOnce(new TypeError('Disconnected')).mockResolvedValueOnce({ mandates: [paused] });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('desk:ladder.refreshStatus') }));
    await screen.findByTestId('mandate-paused');
    expect(writes()).toHaveLength(1);
  });

  it.each([
    { ...active, updated_at: updated }, { ...active, max_order_qty_mt: '900' },
    { ...paused, resume_at: null }, { ...paused, status: 'revoked' as const },
  ])('does not authorize an earlier draft after a change', async row => {
    const { writes } = setup(row);
    await screen.findByText(i18n.t('desk:pauseChat.changed'));
    expect(screen.queryByTestId('confirm-mandate-pause')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('restores the scheduled status from a read without another confirmation', async () => {
    const { writes } = setup(paused);
    expect((await screen.findByTestId('mandate-paused')).textContent).toContain('automatically');
    expect(writes()).toEqual([]);
  });
});

describe('managing a pause', () => {
  function panel(row: DeskMandate) {
    const transport = vi.fn().mockResolvedValueOnce({ mandates: [row] })
      .mockResolvedValueOnce({ mandate: { ...row, resume_at: null, updated_at: '2026-12-03T11:00:00.000004Z' } });
    const start = vi.fn();
    render(<MandatesPanel api={createDeskApi(transport)} startInChat={start}
      capabilities={capabilities({ proactive_enabled: true, has_passkey: true })} />);
    return { start, transport };
  }

  it('only carries known market terms to the unsent prompt', async () => {
    const { start, transport } = panel({ ...active, label: 'Do not copy rule names' });
    fireEvent.click(await screen.findByTestId('start-mandate-pause'));
    expect(start).toHaveBeenCalledWith('Pause my B30 buying rule in Singapore until ');
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('will not clear a scheduled restart without the exact server revision', async () => {
    const { transport } = panel({ ...paused, updated_at: undefined });
    fireEvent.click(await screen.findByTestId('keep-mandate-paused'));
    await screen.findByText(i18n.t('desk:errors.conflict'));
    expect(transport.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });

  it('cancels the scheduled restart only for the observed revision', async () => {
    const { transport } = panel(paused);
    expect((await screen.findByTestId('mandate-resume-schedule')).textContent).toMatch(/automatically.*2089.*UTC/);
    fireEvent.click(screen.getByTestId('keep-mandate-paused'));
    await waitFor(() => expect(screen.queryByTestId('mandate-resume-schedule')).toBeNull());
    expect(transport).toHaveBeenCalledTimes(2);
    const [path, init] = transport.mock.calls[1];
    expect(path).toBe('/desk/mandates/' + active.id);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ status: 'paused', expected_updated_at: updated });
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  });
});
