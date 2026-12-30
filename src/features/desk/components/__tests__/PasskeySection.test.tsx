import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import i18n, { loadNamespace } from '../../../../i18n';
import { capabilities } from '../../__tests__/fixtures';
import type { DeskApi } from '../../api/deskApi';
import { createPasskey, PasskeyError } from '../../api/webauthn';
import { PasskeySection } from '../PasskeySection';

vi.mock('../../api/webauthn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/webauthn')>()),
  createPasskey: vi.fn(),
  isPasskeySupported: () => true,
}));

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await loadNamespace('desk');
});

it('closes the progress ring only after the server stored the passkey', async () => {
  let store!: () => void;
  const registerFinish = vi.fn(() => new Promise<void>((resolve) => { store = resolve; }));
  const api = { webauthn: {
    credentials: async () => [],
    registerStart: async () => ({ challenge_id: 'fake', options: {} }),
    registerFinish,
  } } as unknown as DeskApi;
  vi.mocked(createPasskey).mockResolvedValue({} as Awaited<ReturnType<typeof createPasskey>>);
  render(<PasskeySection api={api} capabilities={capabilities()} onCapabilitiesChanged={vi.fn()} />);
  const add = await screen.findByRole('button', { name: 'Add a passkey' });

  fireEvent.click(add);
  await waitFor(() => expect(registerFinish).toHaveBeenCalled());
  expect(add.querySelector('.motion-ring:not([data-done])')).toBeTruthy();
  store();
  await waitFor(() => expect(add.querySelector('.motion-ring[data-done]')).toBeTruthy());

  vi.mocked(createPasskey).mockRejectedValueOnce(new PasskeyError('cancelled', 'closed'));
  fireEvent.click(add);
  await screen.findByRole('alert');
  expect(add.querySelector('.motion-ring')).toBeNull();
});
