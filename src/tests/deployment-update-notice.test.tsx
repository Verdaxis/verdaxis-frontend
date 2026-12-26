import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeploymentUpdateNotice, deployedEntryAssetChanged } from '../components/DeploymentUpdateNotice';

describe('DeploymentUpdateNotice', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.head.innerHTML = '';
  });

  const oldShell = '<script type="module" src="/assets/index-old.js"></script>';
  const newShell = '<script type="module" src="/assets/index-new.js"></script>';
  const response = (html: string) => ({ ok: true, text: async () => html });

  function renderNotice() {
    vi.stubEnv('DEV', false);
    document.head.innerHTML = oldShell;
    return render(<DeploymentUpdateNotice />);
  }

  it('does not check hidden tabs or overlap the return check with a pending read', async () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    const show = (state: DocumentVisibilityState) => act(() => {
      visibility = state;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    let finish!: () => void;
    const fetchMock = vi.fn().mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve(response(oldShell));
    })).mockResolvedValue(response(newShell));
    vi.stubGlobal('fetch', fetchMock);

    renderNotice();
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(fetchMock).not.toHaveBeenCalled();

    show('visible');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    show('hidden');
    show('visible');
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: /refresh/i })).toBeTruthy();
  });

  it('uses dark ink for the refresh button on the brand fill', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(newShell)));
    renderNotice();
    const refresh = await screen.findByRole('button', { name: /refresh/i });
    expect([...refresh.classList]).toEqual(expect.arrayContaining(['bg-verdaxis', 'text-slate-900']));
  });

  it('lets the user defer this build without hiding the next release', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(response(newShell));
    vi.stubGlobal('fetch', fetchMock);
    renderNotice();
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole('button', { name: /later/i }));
    expect(screen.queryByRole('status')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('status')).toBeNull();

    fetchMock.mockResolvedValue(response(newShell.replace('index-new', 'index-next')));
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(screen.getByRole('button', { name: /refresh/i })).toBeTruthy();
    fetchMock.mockResolvedValue(response(oldShell));
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers a refresh when the deployed entry bundle changes', async () => {
    document.head.innerHTML = '<script type="module" src="/assets/index-old.js"></script>';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      text: async () => '<script type="module" src="/assets/index-new.js"></script>',
    }));

    await expect(deployedEntryAssetChanged(document)).resolves.toBe(true);
  });
});
