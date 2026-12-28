import React, { lazy, Suspense } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../components/ErrorBoundary';
import i18n from '../i18n';
import { reliability } from '../services/analytics';
import { DeskDraftScope } from '../features/desk/components/DeskDraftScope';
import { lazyWithRetry } from '../utils/lazyWithRetry';

describe('ErrorBoundary retry', () => {
  const reload = vi.fn();

  beforeEach(() => {
    reload.mockClear();
    vi.stubGlobal('location', { reload });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(reliability, 'reportFrontendError').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await act(async () => { await i18n.changeLanguage('en'); });
  });

  it.each([
    ['en', new TypeError('Failed to fetch dynamically imported module: /assets/missing.js'),
      'Part of the page didn’t load', 'Check your connection. Trying again will reload this page.', 'Try Again'],
    ['zh', Object.assign(new Error('/assets/missing.js'), { name: 'ChunkLoadError' }),
      '部分页面内容加载失败', '请检查网络连接。重试将重新加载页面。', '重试'],
  ] as const)('offers a deliberate page reload for a rejected lazy import in %s', async (lang, error, title, message, retry) => {
    await i18n.changeLanguage(lang);
    const load = vi.fn(async () => { throw error; });
    const Page = lazy(load);
    render(<ErrorBoundary><Suspense fallback={null}><Page /></Suspense></ErrorBoundary>);

    const button = await screen.findByRole('button', { name: retry });
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByText(/missing\.js/)).toBeNull();
    expect(reliability.reportFrontendError).toHaveBeenCalledWith('chunk');
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  async function lateImport(lang = 'en') {
    await i18n.changeLanguage(lang);
    const userActivation = { hasBeenActive: false };
    vi.stubGlobal('navigator', { onLine: true, userActivation });
    const Section = ({ port }: { port: string }) => <p>{port}</p>;
    let fail!: (error: Error) => void;
    const first = new Promise<{ default: typeof Section }>((_, reject) => { fail = reject; });
    const load = vi.fn(async () => ({ default: Section })).mockReturnValueOnce(first);
    const Widget = lazyWithRetry(load);
    const submit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const view = (port: string) => (
      <ErrorBoundary>
        <form onSubmit={submit}>
          <input aria-label="Draft" />
          <Suspense fallback={null}><Widget port={port} /></Suspense>
        </form>
      </ErrorBoundary>
    );
    const { rerender } = render(view('Singapore'));
    const field = screen.getByRole('textbox');
    expect(load).toHaveBeenCalledTimes(1);
    userActivation.hasBeenActive = true;
    fireEvent.change(field, { target: { value: 'Include freight' } });
    await act(async () => { fail(new TypeError('Failed to fetch dynamically imported module: /assets/late.js')); });

    const retry = await screen.findByRole('button', { name: i18n.t('error.boundary.retry') });
    const intact = () => {
      expect(screen.getByRole('textbox')).toBe(field);
      expect(field).toHaveProperty('value', 'Include freight');
      expect(submit).not.toHaveBeenCalled();
    };
    intact();
    expect(retry).toHaveProperty('type', 'button');
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain(i18n.t('error.boundary.loadTitle'));
    expect(screen.getByRole('alert').textContent).not.toContain(i18n.t('error.boundary.reloadHint'));
    expect(screen.queryByRole('button', { name: i18n.t('deploymentUpdate.refresh') })).toBeNull();
    return { load, retry, intact, show: (port: string) => rerender(view(port)) };
  }

  it('retries only the late import and forwards the latest props without submitting the form', async () => {
    const { load, retry, intact, show } = await lateImport();
    fireEvent.click(retry);
    show('Rotterdam');
    expect(await screen.findByText('Rotterdam')).toBeTruthy();
    show('Hamburg');
    expect(screen.getByText('Hamburg')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
    intact();
  });

  it.each([
    ['en', 'Save your edits', 'Refresh'],
    ['zh', '请先保存编辑内容', '刷新'],
  ])('prompts to save in %s after a second failure and waits for Refresh', async (lang, hint, label) => {
    const { load, retry, intact } = await lateImport(lang);
    load.mockRejectedValueOnce(new Error('Still missing'));
    fireEvent.click(retry);
    const refresh = await screen.findByRole('button', { name: label });
    expect(screen.getByRole('alert').textContent).toContain(hint);
    expect(reload).not.toHaveBeenCalled();
    intact();
    fireEvent.click(refresh);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(2);
    intact();
  });

  it('keeps a background import local even on a fresh, untouched page', async () => {
    vi.stubGlobal('navigator', { onLine: true, userActivation: { hasBeenActive: false } });
    const error = new TypeError('Importing a module script failed.');
    const load = vi.fn(async () => ({ default: () => <span>Ready</span> })).mockRejectedValueOnce(error);
    const Alerts = lazyWithRetry(load, { notice: 'error.boundary.tradeAlerts' });
    render(<ErrorBoundary><input /><Suspense fallback={null}><Alerts /></Suspense></ErrorBoundary>);
    const draft = screen.getByRole('textbox');
    const notice = await screen.findByRole('alert');
    expect(notice.textContent).toContain('Trade alerts didn’t load');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('textbox')).toBe(draft);
    expect(reload).not.toHaveBeenCalled();
  });

  it('never mounts a component with a failed stylesheet preload on local retry', async () => {
    vi.stubGlobal('navigator', { onLine: true, userActivation: { hasBeenActive: true } });
    const load = vi.fn(async () => { throw new Error('Unable to preload CSS for /assets/new.css'); });
    const Page = lazyWithRetry(load);
    render(<ErrorBoundary><input /><Suspense fallback={null}><Page /></Suspense></ErrorBoundary>);
    const draft = screen.getByRole('textbox');
    const refresh = await screen.findByRole('button', { name: 'Refresh' });
    expect(screen.getByRole('textbox')).toBe(draft);
    expect(screen.queryByText(/new\.css/)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(refresh);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('keeps a mounted Desk even when typing does not set the browser activation flag', async () => {
    vi.stubGlobal('navigator', { onLine: true, userActivation: { hasBeenActive: false } });
    const failure = new TypeError('Failed to fetch dynamically imported module');
    const Widget = lazyWithRetry(async () => { throw failure; });
    const editor = <DeskDraftScope><input aria-label="Quote" /></DeskDraftScope>;
    const { rerender } = render(<ErrorBoundary>{editor}</ErrorBoundary>);
    const field = screen.getByRole('textbox');
    fireEvent.input(field, { target: { value: 'B30 at 751' } });
    rerender(<ErrorBoundary>{editor}<Suspense fallback={null}><Widget /></Suspense></ErrorBoundary>);
    await act(async () => { await Promise.resolve(); });
    expect(reload).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('textbox')).toBe(field);
    expect(field).toHaveProperty('value', 'B30 at 751');
  });

  it('retries a normal render failure in place', async () => {
    await i18n.changeLanguage('en');
    let broken = true;
    function Page() {
      if (broken) throw new Error('Render failed');
      return <p>Ready</p>;
    }

    render(<ErrorBoundary><Page /></ErrorBoundary>);
    expect(screen.getByText('Render failed')).toBeTruthy();
    expect(reliability.reportFrontendError).toHaveBeenCalledWith('render');
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(screen.getByText('Ready')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });
});
