import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../../i18n';
import { isValidDeskArtifact } from '../../../api/artifactValidation';
import { createDeskApi, DeskApiError, type DeskApi } from '../../../api/deskApi';
import type { AlertDraftArtifact } from '../../../api/deskTypes';
import { type DeskActions, DeskActionsProvider } from '../../DeskActionsContext';
import { AlertDraftReply, briefingTime } from '../AlertDraftReply';

const price: AlertDraftArtifact = {
  artifact_type: 'alert_draft', artifact_id: '1b56f3ff-ed54-4b43-b992-b26ce10bcc3f',
  kind: 'price_below',
  config: { market_product: 'B30', delivery_point: 'Singapore', threshold_usd_per_mt: '740.50' },
};
const brief: AlertDraftArtifact = {
  ...price, kind: 'morning_brief', config: {}, brief_schedule: { enabled: true, hour_utc: 7, minute_utc: 5 },
};
const saved = (draft: AlertDraftArtifact) => ({
  id: draft.artifact_id, kind: draft.kind, config: draft.config, enabled: true,
  cooldown_seconds: 1800, created_at: '2026-12-19T06:00:00Z',
});
const mount = (api: DeskApi, artifact = price, paused = false) => render(
  <DeskActionsProvider value={{ alertDraftApi: api, paused } as unknown as DeskActions}>
    <AlertDraftReply artifact={artifact} />
  </DeskActionsProvider>,
);

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

it('allows only exact terms for each alert kind', () => {
  for (const draft of [
    price, brief, { ...price, kind: 'price_above', brief_schedule: null },
    { ...price, kind: 'match_approval', config: {} },
    { ...price, kind: 'compliant_savings', config: { market_product: 'B30', min_savings_usd_per_mt: '1.75' } },
    { ...price, kind: 'bid_demand', config: { market_product: 'B30', delivery_point: 'Singapore', min_quantity_mt: '30' } },
  ]) expect(isValidDeskArtifact(draft)).toBe(true);
  for (const bad of [
    { ...price, artifact_id: 'oops' }, { ...price, kind: 'match_approval' }, { ...price, kind: 'unknown' },
    { ...price, config: { ...price.config, other: true } }, { ...price, brief_schedule: brief.brief_schedule },
    { ...brief, brief_schedule: null }, { ...brief, brief_schedule: { ...brief.brief_schedule, minute_utc: 60 } },
    ...[0, '0', '1e3', '100000.000000001', '3'.repeat(999)].map(threshold_usd_per_mt =>
      ({ ...price, config: { ...price.config, threshold_usd_per_mt } })),
  ]) expect(isValidDeskArtifact(bad)).toBe(false);
});

it('only posts the draft id once, then recognizes an equivalent price after reload', async () => {
  const trigger = { ...saved(price), config: { ...price.config, threshold_usd_per_mt: '740.5' } };
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [] }).mockResolvedValueOnce({ trigger })
    .mockResolvedValueOnce({ triggers: [trigger] });
  const api = createDeskApi(transport);
  const view = mount(api);
  const button = await screen.findByRole('button', { name: 'Set alert' });
  expect(screen.getByText('B30 spot offers in Singapore at $740.50/MT or less.')).toBeTruthy();
  expect(transport).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByText('Alert on');
  expect(transport).toHaveBeenLastCalledWith(`/desk/triggers/from-chat/${price.artifact_id}`,
    { method: 'POST', body: '{}', signal: expect.any(AbortSignal) });
  view.unmount();
  mount(api);
  await screen.findByText('Alert on');
  expect(transport).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole('button')).toBeNull();
});

it('saves the briefing in one write and does not claim an existing different schedule', async () => {
  const trigger = saved(brief);
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [] }).mockResolvedValueOnce({ trigger })
    .mockResolvedValueOnce({ brief_schedule: brief.brief_schedule })
    .mockResolvedValueOnce({ triggers: [trigger] })
    .mockResolvedValueOnce({ brief_schedule: { ...brief.brief_schedule, hour_utc: 8 } });
  const api = createDeskApi(transport);
  const view = mount(api, brief);
  expect(screen.getByText(/Daily briefing at 07:05 UTC/)).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Set briefing' }));
  await screen.findByText('Briefing on');
  expect(transport.mock.calls.map(([path]) => path)).toEqual([
    '/desk/triggers', '/desk/triggers/from-chat/' + brief.artifact_id, '/desk/profile',
  ]);
  view.unmount();
  mount(api, brief);
  await screen.findByText(i18n.t('desk:alertChat.existing'));
  expect(screen.queryByRole('button')).toBeNull();
});

it('only reads after an uncertain write and leaves rejected saves retryable', async () => {
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [] })
    .mockRejectedValueOnce(new DeskApiError('Rejected', 400, null))
    .mockRejectedValueOnce(new Error('Timeout')).mockResolvedValueOnce({ triggers: [saved(price)] });
  mount(createDeskApi(transport));
  for (const name of ['Set alert', 'Try again', 'Check again']) {
    fireEvent.click(await screen.findByRole('button', { name }));
  }
  await screen.findByText('Alert on');
  expect(transport.mock.calls.map(([path]) => path)).toEqual([
    '/desk/triggers', ...Array(2).fill('/desk/triggers/from-chat/' + price.artifact_id), '/desk/triggers',
  ]);
});

it('keeps a paused draft readable without any calls', () => {
  const transport = vi.fn();
  mount(createDeskApi(transport), price, true);
  expect(screen.queryByRole('button')).toBeNull();
  expect(transport).not.toHaveBeenCalled();
});

it('rechecks a matching rule when another window confirmed it first', async () => {
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [] })
    .mockRejectedValueOnce(new DeskApiError('Exists', 409, 'TRIGGER_EXISTS'))
    .mockResolvedValueOnce({ triggers: [saved(price)] });
  mount(createDeskApi(transport));
  fireEvent.click(await screen.findByRole('button', { name: 'Set alert' }));
  await screen.findByText('Alert on');
  expect(transport).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole('button')).toBeNull();
});

it.each([['TRIGGER_REMOVED', 'removed'], ['TRIGGER_LIMIT', 'limit']])(
  'does not invite another write after %s', async (code, key) => {
    const transport = vi.fn().mockResolvedValueOnce({ triggers: [] })
      .mockRejectedValueOnce(new DeskApiError('Conflict', 409, code));
    mount(createDeskApi(transport));
    fireEvent.click(await screen.findByRole('button', { name: 'Set alert' }));
    await screen.findByText(i18n.t('desk:alertChat.' + key));
    expect(screen.queryByRole('button')).toBeNull();
  },
);

it('explains how to recover a savings alert when its saved route changed', async () => {
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [] })
    .mockRejectedValueOnce(new DeskApiError('Invalid route', 409, 'TRIGGER_ROUTE'));
  mount(createDeskApi(transport), {
    ...price, kind: 'compliant_savings', config: { market_product: 'B30', min_savings_usd_per_mt: '2' },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Set alert' }));
  await screen.findByText('Check your saved route and fuel before trying again.');
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});

it('dates the local equivalent at the next UTC occurrence, including DST and midnight changes', () => {
  const schedule = { enabled: true, hour_utc: 0, minute_utc: 30 };
  const now = new Date('2026-12-19T23:55:00Z');
  expect(briefingTime(schedule, 'en', now, 'UTC')).toEqual({ time: '00:30' });
  expect(briefingTime(schedule, 'en', now, 'Asia/Singapore')).toEqual({
    time: '00:30', local: '08:30', date: 'Dec 20',
  });
  expect(briefingTime(schedule, 'zh', now, 'Asia/Singapore')).toEqual({
    time: '00:30', local: '08:30', date: '12月20日',
  });
  expect(briefingTime({ ...schedule, hour_utc: 7 }, 'en', new Date('2026-03-08T06:55Z'), 'America/New_York'))
    .toEqual({ time: '07:30', local: '03:30', date: 'Mar 8' });
});
