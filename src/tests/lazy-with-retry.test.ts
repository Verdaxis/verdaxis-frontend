import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retryImport } from '../utils/lazyWithRetry';

// The reload branch intentionally never settles. Let all import callbacks
// finish without hanging the test if an unexpected second reload occurs.
function settle(attempt: Promise<unknown>) {
  return Promise.race([attempt, new Promise(resolve => setTimeout(resolve, 0))]);
}

describe('lazy import recovery', () => {
  const reload = vi.fn();
  const location = { reload, pathname: '/m/desk', search: '?token=private', hash: '#personal' };
  const storage = sessionStorage;

  beforeEach(() => {
    storage.clear();
    reload.mockClear();
    location.pathname = '/m/desk';
    vi.stubGlobal('window', { location, sessionStorage: storage, navigator: { userActivation: { hasBeenActive: false } } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    storage.clear();
  });

  it('keeps a missing shell from reloading again after other imports succeed across a reload', async () => {
    const missingShell = new TypeError('Failed to fetch dynamically imported module');
    const loadShell = () => Promise.reject(missingShell);
    let finish!: (module: string) => void;
    const notifier = retryImport(() => new Promise<string>(resolve => { finish = resolve; }));
    await settle(retryImport(loadShell));
    expect(reload).toHaveBeenCalledTimes(1);
    finish('TradeNotifier');
    await expect(notifier).resolves.toBe('TradeNotifier');

    vi.resetModules();
    const next = await import('../utils/lazyWithRetry');
    await expect(next.retryImport(async () => 'AccountDraftScope')).resolves.toBe('AccountDraftScope');
    await expect(settle(next.retryImport(loadShell))).rejects.toBe(missingShell);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('bounds failures across routes without retaining URLs and permits a later deploy recovery', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    await settle(retryImport(() => Promise.reject(new Error('Desk'))));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(storage)).not.toMatch(/private|personal|desk/i);

    location.pathname = '/map';
    const other = new Error('Map');
    now.mockReturnValue(1_800_000_005_000);
    await expect(settle(retryImport(() => Promise.reject(other)))).rejects.toBe(other);
    expect(reload).toHaveBeenCalledTimes(1);
    now.mockReturnValue(1_800_000_065_000);
    await settle(retryImport(() => Promise.reject(other)));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it.each(['getItem', 'setItem'] as const)('preserves modules and original errors if storage denies %s', async method => {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('denied'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied'); });
    await expect(retryImport(async () => 'loaded')).resolves.toBe('loaded');
    const error = new TypeError('missing route');
    await expect(settle(retryImport(() => Promise.reject(error)))).rejects.toBe(error);
    expect(reload).not.toHaveBeenCalled();
  });

  it('skips reload if the marker does not survive a write', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {});
    const error = new Error('missing chunk');
    await expect(settle(retryImport(() => Promise.reject(error)))).rejects.toBe(error);
    expect(reload).not.toHaveBeenCalled();
  });

  it('checks for interaction when an outstanding import fails', async () => {
    let fail!: (error: unknown) => void;
    const pending = retryImport(() => new Promise((_, reject) => { fail = reject; }));
    Object.assign(window.navigator.userActivation, { hasBeenActive: true });
    const error = new Error('Unrelated widget failed');
    fail(error);
    await expect(settle(pending)).rejects.toBe(error);
    expect(reload).not.toHaveBeenCalled();
    expect(storage.length).toBe(0);
  });

  it('honours a previous build’s in-flight reload and gives its marker an expiry', async () => {
    const key = 'verdaxis_chunk_reloaded';
    storage.setItem(key, 'true');
    const error = new Error('still missing');
    await expect(settle(retryImport(() => Promise.reject(error)))).rejects.toBe(error);
    expect(reload).not.toHaveBeenCalled();
    expect(storage.getItem(key)).toMatch(/^\d+$/);
  });
});
