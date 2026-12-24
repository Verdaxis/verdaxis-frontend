import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities } from '../../__tests__/fixtures';
import { MobileDeskShell } from '../MobileDeskShell';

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
vi.mock('../../hooks/useDeskFeedStream', () => ({ feedStreamAllowed: () => false, useDeskFeedStream: vi.fn() }));
vi.mock('../../pwa', () => ({ installDeskManifest: vi.fn(), registerDeskServiceWorker: vi.fn(async () => null) }));

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

const show = () => render(
  <MemoryRouter initialEntries={['/m/desk']}>
    <Routes><Route path="/m/*" element={<MobileDeskShell />} /></Routes>
  </MemoryRouter>,
);

it('offers a retry when the Desk did not load, and keeps the unsent message through a tab change', async () => {
  deskApiMock.capabilities.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(capabilities());
  show();
  expect(await screen.findByText('The Desk did not load. Check your connection, then try again.')).toBeTruthy();
  expect(screen.queryByText('The Desk is not available')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Cheapest B30' } });
  fireEvent.click(screen.getByRole('link', { name: 'Orders & Mandates' }));
  await waitFor(() => expect(screen.queryByLabelText('Message')).toBeNull());
  expect(screen.getByRole('link', { name: 'Orders & Mandates' }).getAttribute('aria-current')).toBe('page');
  fireEvent.click(screen.getByRole('link', { name: 'Desk' }));

  expect((await screen.findByLabelText('Message') as HTMLTextAreaElement).value).toBe('Cheapest B30');
});

it('says that the Desk is not available when the server says so', async () => {
  deskApiMock.capabilities.mockResolvedValue(capabilities({ enabled: false }));
  show();
  expect(await screen.findByText('The Desk is not available')).toBeTruthy();
});
