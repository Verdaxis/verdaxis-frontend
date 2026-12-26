import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import { createDeskApi, DeskApiError, type DeskApi } from '../../../api/deskApi';
import type { AlertChangeArtifact, AlertSnapshot } from '../../../api/deskTypes';
import { type DeskActions, DeskActionsProvider } from '../../DeskActionsContext';
import { StartInChatContext } from '../../StartInChat';
import { TriggersSection } from '../../TriggersSection';
import { AlertChangeReply } from '../AlertChangeReply';
import { AlertDraftReply } from '../AlertDraftReply';

const before: AlertSnapshot = {
  id: '07781b07-aac8-4ddc-a215-bd192762ac20', kind: 'price_below',
  config: { market_product: 'B30', delivery_point: 'Singapore', threshold_usd_per_mt: '740' },
  cooldown_seconds: 1800, enabled: true, last_fired_at: null,
  created_at: '2026-12-19T01:00:00Z', updated_at: '2026-12-19T02:00:00.123456Z',
};
const after = { ...before, config: { ...before.config, threshold_usd_per_mt: '730' } };
const change: AlertChangeArtifact = {
  artifact_type: 'alert_change', artifact_id: '6e19e235-9413-4872-b85b-d647361ddffc', before, after,
};
const saved = { ...after, updated_at: '2026-12-19T03:00:00Z' };
const morning: AlertSnapshot = {
  ...before, kind: 'morning_brief', config: {}, brief_schedule: { enabled: false, hour_utc: 0, minute_utc: 30 },
};
const move = {
  ...change, before: morning, after: { ...morning, brief_schedule: { ...morning.brief_schedule!, hour_utc: 2 } },
};
const mount = (api: DeskApi, artifact = change) => render(
  <DeskActionsProvider value={{ alertDraftApi: api } as unknown as DeskActions}>
    <AlertChangeReply artifact={artifact} />
  </DeskActionsProvider>,
);

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

it('keeps identity, market, version, interval and legacy schedule flags immutable', () => {
  for (const draft of [change, move, { ...change, after: { ...before, enabled: false } }]) {
    expect(isValidDeskArtifact(draft)).toBe(true);
  }
  for (const bad of [
    before, null, { ...after, id: change.artifact_id }, { ...after, kind: 'price_above' },
    { ...after, updated_at: saved.updated_at }, { ...after, cooldown_seconds: 60 },
    { ...after, config: { ...after.config, market_product: 'B100' } },
    { ...after, config: { ...after.config, delivery_point: 'Rotterdam' } },
    { ...after, config: { ...after.config, threshold_usd_per_mt: '740.00' } },
    { ...after, config: { ...after.config, threshold_usd_per_mt: '100000.000001' } },
  ]) expect(isValidDeskArtifact({ ...change, after: bad })).toBe(false);
  const brief_schedule = { ...move.after.brief_schedule, enabled: true };
  expect(isValidDeskArtifact({ ...move, after: { ...move.after, brief_schedule } })).toBe(false);
});

it('shows both values and submits only the review id once, even if an alert fired meanwhile', async () => {
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [{ ...before, last_fired_at: saved.updated_at }] })
    .mockResolvedValueOnce({ trigger: saved }).mockResolvedValueOnce({ triggers: [saved] });
  const api = createDeskApi(transport);
  const view = mount(api);
  const button = await screen.findByRole('button', { name: 'Save changes' });
  expect(screen.getByText(/B30 spot offers in Singapore at \$730\/MT or less. Previously \$740\/MT/)).toBeTruthy();
  expect(transport).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText('Alert updated');
  expect(transport).toHaveBeenLastCalledWith('/desk/triggers/changes/' + change.artifact_id,
    { method: 'POST', body: '{}', signal: expect.any(AbortSignal) });
  view.unmount();
  mount(api);
  await screen.findByText('Alert updated');
  expect(transport).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole('button')).toBeNull();
});

it('detects a newer revision even when the threshold was changed back', async () => {
  const transport = vi.fn().mockResolvedValue({ triggers: [{ ...before, updated_at: saved.updated_at }] });
  mount(createDeskApi(transport));
  await screen.findByText(i18n.t('desk:alertChat.stale'));
  expect(screen.queryByRole('button')).toBeNull();
  expect(transport).toHaveBeenCalledTimes(1);
});

it('checks the live profile time separately from trigger delivery and preserves the legacy flag', async () => {
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [morning] })
    .mockResolvedValueOnce({ brief_schedule: morning.brief_schedule })
    .mockResolvedValueOnce({ trigger: { ...move.after, updated_at: saved.updated_at } });
  mount(createDeskApi(transport), move);
  expect(screen.getByText(/02:30 UTC.*Previously 00:30 UTC/)).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));
  await screen.findByText('Alert updated');
  expect(transport.mock.calls.map(([url]) => url)).toEqual([
    '/desk/triggers', '/desk/profile', '/desk/triggers/changes/' + move.artifact_id,
  ]);
});

it.each([['TRIGGER_CHANGED', 'stale'], ['TRIGGER_EXISTS', 'duplicate'], ['TRIGGER_NOT_FOUND', 'removed']])(
  'refuses stale writes after %s', async (code, key) => {
    const transport = vi.fn().mockResolvedValueOnce({ triggers: [before] })
      .mockRejectedValueOnce(new DeskApiError('Rejected', code === 'TRIGGER_NOT_FOUND' ? 404 : 409, code));
    mount(createDeskApi(transport));
    fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));
    await screen.findByText(i18n.t('desk:alertChat.' + key));
    expect(screen.queryByRole('button')).toBeNull();
  },
);

it('uses a read-only check for interrupted pause requests', async () => {
  const paused = { ...before, enabled: false };
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [before] })
    .mockRejectedValueOnce(new Error('Timed out')).mockResolvedValueOnce({ triggers: [paused] });
  mount(createDeskApi(transport), { ...change, after: paused });
  expect(screen.getByText(/Turn this alert off/)).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
  await screen.findByText('Alert updated');
  expect(transport.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
});

it('prefills the settings handoff with the exact selected market and threshold', async () => {
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [before] });
  const start = vi.fn();
  render(<StartInChatContext.Provider value={start}>
    <TriggersSection api={createDeskApi(transport)} />
  </StartInChatContext.Provider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit in chat' }));
  expect(start).toHaveBeenCalledWith('I’d like to change this alert. B30 spot offers in Singapore at $740/MT or less. ');
  expect(transport).toHaveBeenCalledTimes(1);
});

it('allows pausing a legacy duplicate but blocks resuming it', async () => {
  const other = { ...before, id: change.artifact_id };
  const paused = { ...before, enabled: false };
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [before, other] })
    .mockResolvedValueOnce({ triggers: [paused, other] });
  const api = createDeskApi(transport);
  const view = mount(api, { ...change, after: paused });
  await screen.findByRole('button', { name: 'Save changes' });
  view.unmount();
  mount(api, { ...change, before: paused, after: before });
  await screen.findByText(i18n.t('desk:alertChat.duplicate'));
  expect(screen.queryByRole('button')).toBeNull();
});

it('shares one history read and refreshes the original message when a later review is saved', async () => {
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [before] })
    .mockResolvedValueOnce({ trigger: saved }).mockResolvedValueOnce({ triggers: [saved] });
  const api = createDeskApi(transport);
  render(<DeskActionsProvider value={{ alertDraftApi: api } as unknown as DeskActions}>
    <AlertDraftReply artifact={{
      artifact_type: 'alert_draft', artifact_id: before.id, kind: before.kind, config: before.config,
    }} />
    <AlertChangeReply artifact={change} />
  </DeskActionsProvider>);
  await screen.findByText('Alert on');
  expect(transport).toHaveBeenCalledTimes(1);
  fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));
  await screen.findByText('Alert updated');
  await screen.findByText(i18n.t('desk:alertChat.edited'));
  expect(screen.queryByText('Alert on')).toBeNull();
  expect(transport).toHaveBeenCalledTimes(3);
});
