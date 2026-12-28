import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import type { DeskApi } from '../../api/deskApi';
import type { SupplyProfile, SupplyProfileInput } from '../../api/deskTypes';
import { StartInChatContext } from '../StartInChat';
import { SupplyProfilesPanel } from '../SupplyProfilesPanel';

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

const storedProfile: SupplyProfile = {
  id: 'sp-1',
  label: 'UCOME Malaysia',
  market_product: 'UCOME_B100',
  default_delivery_point: 'Singapore',
  certification_declared: true,
  certification_scheme: 'ISCC EU',
  specification_standard: 'EN 14214',
  feedstock: 'Used cooking oil',
  origin: 'Malaysia',
  carbon_intensity_gco2_mj: '14.2',
  msds_available: true,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};

function fakeApi() {
  const create = vi.fn(async (input: SupplyProfileInput) => ({
    ...input,
    id: 'sp-2',
    created_at: '2026-12-03T00:00:00Z',
    updated_at: '2026-12-03T00:00:00Z',
  }));
  const archive = vi.fn(async () => undefined);
  const api = { supplyProfiles: { list: vi.fn(async () => [storedProfile]), create, archive } };
  return { api: api as unknown as DeskApi, create, archive };
}

describe('SupplyProfilesPanel', () => {
  it('starts a supply profile discussion without sending saved data or editing a profile', async () => {
    const { api, create, archive } = fakeApi();
    const start = vi.fn();
    render(
      <StartInChatContext.Provider value={start}>
        <SupplyProfilesPanel api={api} />
      </StartInChatContext.Provider>,
    );
    fireEvent.click(await screen.findByText('Choose a profile in chat'));
    expect(start).toHaveBeenCalledWith(i18n.t('desk:settingsChat.supplyPrompt'));
    expect(create).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  });

  it('lists stored profiles', async () => {
    const { api } = fakeApi();
    render(<SupplyProfilesPanel api={api} />);

    const profile = await screen.findByTestId('supply-profile');
    expect(within(profile).getByText('UCOME Malaysia')).toBeTruthy();
    const details = within(profile).getByText('Compliance details');
    expect(details.closest('details')?.open).toBe(false);
    fireEvent.click(details);
    expect(details.closest('details')?.open).toBe(true);
    expect(within(profile).getByText('14.2')).toBeTruthy();
  });

  it('validates and creates a profile with trimmed text and the exact decimal string', async () => {
    const { api, create } = fakeApi();
    render(<SupplyProfilesPanel api={api} />);
    await screen.findByTestId('supply-profile');

    fireEvent.click(screen.getByRole('button', { name: 'Add profile' }));
    const form = screen.getByRole('form', { name: 'New supply profile' });
    expect(within(form).getByText('Vela attaches these declarations to your sell orders.')).toBeTruthy();
    fireEvent.click(within(form).getByRole('button', { name: 'Save profile' }));
    const message = within(form).getByRole('alert');
    expect(message.textContent).toBe('Enter a label of 1 to 120 characters.');
    const field = within(form).getByLabelText('Label');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toBe(message.id);
    expect(document.activeElement).toBe(field);
    expect(create).not.toHaveBeenCalled();

    const fill = (label: string, value: string) => fireEvent.change(within(form).getByLabelText(label), {
      target: { value },
    });
    fill('Label', '  B30 Singapore  ');
    fill('Certification scheme', 'ISCC EU');
    fill('Specification standard', 'ISO 8217');
    fill('Feedstock', 'UCO');
    fill('Origin', 'China');
    fill('Carbon intensity (gCO2e/MJ)', '12.50');
    fill('Default delivery point', ' ');
    fireEvent.click(within(form).getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({
      label: 'B30 Singapore',
      carbon_intensity_gco2_mj: '12.50',
      default_delivery_point: null,
    });
    await waitFor(() => expect(screen.getAllByTestId('supply-profile')).toHaveLength(2));
  });

  it('archives a profile after a second confirmation', async () => {
    const { api, archive } = fakeApi();
    render(<SupplyProfilesPanel api={api} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    expect(archive).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Archive this supply profile?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive profile' }));

    await waitFor(() => expect(screen.queryByTestId('supply-profile')).toBeNull());
    expect(archive).toHaveBeenCalledWith('sp-1');
  });
});
