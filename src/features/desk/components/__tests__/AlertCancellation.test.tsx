import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { createDeskApi } from '../../api/deskApi';
import { deletedAlertStatus } from '../../api/oneTimeAlerts';
import type { PhysicalOfferDraft } from '../../api/physicalAlerts';
import { portSavingsDeadline } from '../../api/portSavings';
import { CancelAlert } from '../CancelAlert';
import { onWatchRemoved } from '../alertChanges';
import { PortSavingsAction } from '../artifacts/PortSavingsAction';
import { card } from '../artifacts/__tests__/portFixture';
import { usePhysicalAlert } from '../voyages/usePhysicalAlert';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});
afterEach(cleanup);

const id = crypto.randomUUID();
const now = new Date(Date.now() - 2_000).toISOString();
const comparison = { ...card.comparison, as_of: now };
const expires_at = new Date(portSavingsDeadline(comparison)).toISOString();
const draft: PhysicalOfferDraft = {
  artifact_type: 'physical_offer_draft', artifact_id: id,
  terms: {
    watch_id: crypto.randomUUID(), revision: 1, vessel: 'Aurora', market_product: 'BIO_METHANOL',
    delivery_point: 'Rotterdam', availability_window: 'SPOT', quantity_mt: '500', comparator: 'lt',
    target_usd_per_mt: '950', timezone: 'Europe/Amsterdam', expires_at,
  },
};

it('accepts only a closed one-time status for the requested ID and supports older empty responses', () => {
  const closed = { id, enabled: false, kind: 'physical_offer', watch_status: 'fired' };
  expect(deletedAlertStatus(undefined, id)).toBe('inactive');
  for (const patch of [{ id: crypto.randomUUID() }, { enabled: true }, { kind: 'other' },
    { watch_status: 'active' }, { watch_status: 'unknown' }]) {
    expect(deletedAlertStatus({ deleted: { ...closed, ...patch } }, id)).toBe('inactive');
  }
});

it.each(['physical_offer', 'port_savings'])('keeps a %s alert fired when the open settings view is stale', async kind => {
  const active = {
    id, kind, config: kind === 'physical_offer' ? draft.terms : comparison.terms, enabled: true, watch_status: 'active',
    expires_at, created_at: now, updated_at: now, cooldown_seconds: 60, last_fired_at: null,
  };
  const transport = vi.fn().mockResolvedValueOnce({ triggers: [active], decision: { id, watch_status: 'active' } }).mockResolvedValueOnce({
    deleted: { ...active, last_fired_at: now, watch_status: 'fired', enabled: false },
  });
  const { triggers } = createDeskApi(transport);
  const onRemoved = vi.fn();
  const otherOwner = vi.fn();
  const unsubscribe = onWatchRemoved(createDeskApi(transport).triggers, otherOwner);
  const cancel = <CancelAlert triggers={triggers} id={id} label="Cancel watch" onRemoved={onRemoved} />;
  if (kind === 'physical_offer') {
    const { result } = renderHook(() => usePhysicalAlert(draft, triggers, true));
    await act(async () => { render(cancel); });
    expect(result.current.status).toBe('active');
    await remove();
    expect(result.current.status).toBe('fired');
  } else {
    await act(async () => { render(<>
      <PortSavingsAction triggers={triggers} card={{ ...card, comparison, artifact_id: id }} ready latest={() => null} />
      {cancel}
    </>); });
    expect(screen.getByTestId('port-savings-action').textContent).toContain('I’ll alert');
    await remove();
    expect(screen.getByTestId('port-savings-action').textContent).toContain('already reached');
  }
  expect(transport).toHaveBeenCalledTimes(2);
  expect(transport).toHaveBeenLastCalledWith('/desk/triggers/' + id, expect.objectContaining({ method: 'DELETE' }));
  expect(onRemoved).toHaveBeenCalledExactlyOnceWith(id);
  expect(otherOwner).not.toHaveBeenCalled();
  unsubscribe();

  async function remove() {
    fireEvent.click(screen.getByRole('button', { name: 'Cancel watch' }));
    expect(transport).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByText(i18n.t('desk:portSavings.confirm'))); });
  }
});

it.each(['expired', 'already_met', 'inactive'])('retains the prior %s decision without sharing deleted terms', async watch_status => {
  const deleted = { id, kind: 'port_savings', enabled: false, watch_status, config: comparison.terms };
  const api = createDeskApi(vi.fn().mockResolvedValue({ deleted }));
  expect(await api.triggers.remove(id)).toBe(watch_status);
});
