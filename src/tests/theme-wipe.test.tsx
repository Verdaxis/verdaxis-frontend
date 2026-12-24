import React from 'react';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync } from 'react-dom';
import { renderWithProviders } from './test-utils';
import { Settings } from '../components/Settings';
import { ThemeProvider, useTheme } from '../context/ThemeContext';
import { wipeTheme } from '../components/motion/effects';

vi.mock('../components/motion/effects', () => ({ wipeTheme: vi.fn((apply: () => void) => apply()) }));
vi.mock('../services/api', async importOriginal => ({
  ...await importOriginal<typeof import('../services/api')>(),
  api: { subscriptions: { fees: vi.fn(), me: vi.fn() } },
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({
  user: { first_name: 'Test', last_name: 'Buyer', email: 'buyer@example.test', role: 'BUYER' },
  token: 'test-token',
}) }));
vi.mock('../hooks/useServerPreference', () => ({ useServerPreference: (_ns: string, _key: string, _sanitize: unknown, defaults: unknown) => [defaults, vi.fn()] }));

const root = document.documentElement;

beforeEach(() => {
  vi.mocked(wipeTheme).mockClear();
  localStorage.setItem('theme', 'light');
});

afterEach(() => {
  cleanup();
  localStorage.removeItem('theme');
  root.classList.remove('light', 'dark');
});

it('has the new class on <html> when flushSync returns', () => {
  let setTheme!: ReturnType<typeof useTheme>['setTheme'];
  const Capture = () => {
    ({ setTheme } = useTheme());
    return null;
  };
  renderWithProviders(<ThemeProvider><Capture /></ThemeProvider>);
  let seen = '';
  act(() => {
    flushSync(() => setTheme('dark'));
    seen = root.className;
  });
  expect(seen).toBe('dark');
});

it('wipes from the pointer or the button centre, and only when the look changes', async () => {
  renderWithProviders(<ThemeProvider><Settings viewMode="BUYER" /></ThemeProvider>);
  const option = (name: string) => screen.getByRole('button', { name });
  await screen.findByRole('button', { name: 'Dark' });

  // The test system is light, so System looks the same as Light.
  fireEvent.click(option('System'), { detail: 1 });
  expect(option('System').getAttribute('aria-pressed')).toBe('true');
  expect(wipeTheme).not.toHaveBeenCalled();

  fireEvent.click(option('Dark'), { detail: 1, clientX: 30, clientY: 40 });
  expect(wipeTheme).toHaveBeenLastCalledWith(expect.any(Function), { x: 30, y: 40 });
  expect(root.classList.contains('dark')).toBe(true);

  option('Light').getBoundingClientRect = () => ({ left: 100, top: 200, width: 80, height: 40 }) as DOMRect;
  fireEvent.click(option('Light'), { detail: 0 });
  expect(wipeTheme).toHaveBeenLastCalledWith(expect.any(Function), { x: 140, y: 220 });
});
