import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useWatchlist } from '../hooks/useWatchlist';

const apiMocks = vi.hoisted(() => ({
  getRadar: vi.fn(),
  listEvents: vi.fn(),
  markEventRead: vi.fn(),
  removeTarget: vi.fn(),
}));

vi.mock('../context/MarketSupportContext', () => ({
  useMarketSupport: () => ({ isActive: false }),
}));

vi.mock('../services/api', () => ({
  api: {
    watchlists: {
      getRadar: apiMocks.getRadar,
      listEvents: apiMocks.listEvents,
      markEventRead: apiMocks.markEventRead,
      removeTarget: apiMocks.removeTarget,
    },
  },
}));

describe('useWatchlist pagination', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.getRadar.mockResolvedValue({ id: 'radar-1', slices: [] });
    apiMocks.markEventRead.mockResolvedValue({});
  });

  it('drops an old load-more response after a mutation refreshes page one', async () => {
    let resolveOldPage!: (page: { items: Array<{ id: string }>; next_cursor: string | null }) => void;
    const oldPage = new Promise<{ items: Array<{ id: string }>; next_cursor: string | null }>((resolve) => {
      resolveOldPage = resolve;
    });
    let firstPageRequest = 0;
    apiMocks.listEvents.mockImplementation((_watchlistId: string, params: { cursor?: string }) => {
      if (params.cursor === 'cursor-2') return oldPage;
      firstPageRequest += 1;
      return Promise.resolve(firstPageRequest === 1
        ? { items: [{ id: 'event-1' }], next_cursor: 'cursor-2' }
        : { items: [{ id: 'event-new' }], next_cursor: null });
    });

    const { result } = renderHook(() => useWatchlist());
    await waitFor(() => expect(result.current.events.map((event) => event.id)).toEqual(['event-1']));

    let loadMore!: Promise<void>;
    act(() => {
      loadMore = result.current.loadMoreEvents();
    });
    await act(async () => {
      await result.current.markEventRead('event-1');
    });
    expect(result.current.events.map((event) => event.id)).toEqual(['event-new']);

    await act(async () => {
      resolveOldPage({ items: [{ id: 'event-old-page-2' }], next_cursor: null });
      await loadMore;
    });
    expect(result.current.events.map((event) => event.id)).toEqual(['event-new']);
  });
});

describe('useWatchlist refresh with older pages open', () => {
  const page = (ids: string[], next_cursor: string | null) => ({
    items: ids.map((id) => ({ id, is_read: false })), next_cursor,
  });
  const opened = async () => {
    vi.clearAllMocks();
    apiMocks.getRadar.mockResolvedValue({ id: 'radar-1', slices: [] });
    apiMocks.markEventRead.mockResolvedValue({});
    apiMocks.listEvents.mockResolvedValueOnce(page(['e1', 'e2'], 'after-e2')).mockResolvedValueOnce(page(['e3', 'e4'], 'after-e4'));
    const { result } = renderHook(() => useWatchlist());
    await waitFor(() => expect(result.current.events).toHaveLength(2));
    await act(() => result.current.loadMoreEvents());
    return result;
  };
  const ids = (result: Awaited<ReturnType<typeof opened>>) => result.current.events.map((event) => event.id);

  it('keeps them, and marks an event of an older page as read', async () => {
    const result = await opened();
    apiMocks.listEvents.mockResolvedValueOnce(page(['new', 'e1'], 'after-e1'));
    await act(() => result.current.markEventRead('e4'));
    expect(ids(result)).toEqual(['new', 'e1', 'e2', 'e3', 'e4']);
    expect(result.current.events.filter((event) => event.is_read).map((event) => event.id)).toEqual(['e4']);
    expect(result.current.nextCursor).toBe('after-e4');
  });

  it('starts again from page one when the pages no longer connect', async () => {
    const result = await opened();
    apiMocks.listEvents.mockResolvedValueOnce(page(['n1', 'n2'], 'after-n2'));
    await act(() => result.current.refresh());
    expect(ids(result)).toEqual(['n1', 'n2']);
    expect(result.current.nextCursor).toBe('after-n2');
  });
});

describe('useWatchlist removal', () => {
  const radar = {
    id: 'radar-1',
    total_slice_count: 2,
    slices: [{ id: 'slice-1', pins: [{ id: 'pin-1' }, { id: 'pin-2' }] }, { id: 'slice-2', pins: [] }],
  };
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.getRadar.mockResolvedValue(radar);
    apiMocks.listEvents.mockResolvedValue({ items: [], next_cursor: null });
    apiMocks.removeTarget.mockResolvedValue(undefined);
  });
  const loaded = async () => {
    const { result } = renderHook(() => useWatchlist());
    await waitFor(() => expect(result.current.loading).toBe(false));
    return result;
  };

  it('drops the target when its card has left, and only then refreshes', async () => {
    const result = await loaded();
    let drop!: () => void;
    let left!: () => void;
    let removal!: Promise<void>;
    await act(async () => {
      removal = result.current.removeTarget('pin-1', (commit) => {
        drop = commit;
        return new Promise((resolve) => { left = resolve; });
      });
    });
    expect(result.current.radar?.slices[0].pins).toHaveLength(2);
    act(() => drop());
    expect(result.current.radar?.slices[0].pins.map((pin) => pin.id)).toEqual(['pin-2']);
    expect(result.current.radar?.total_slice_count).toBe(2);
    expect(apiMocks.getRadar).toHaveBeenCalledTimes(1);
    await act(async () => { left(); await removal; });
    expect(apiMocks.getRadar).toHaveBeenCalledTimes(2);
  });

  it('counts a dropped market out', async () => {
    const result = await loaded();
    apiMocks.getRadar.mockRejectedValueOnce(new Error('Offline'));
    await act(() => result.current.removeTarget('slice-2', async (drop) => drop()));
    expect(result.current.radar?.slices.map((slice) => slice.id)).toEqual(['slice-1']);
    expect(result.current.radar?.total_slice_count).toBe(1);
  });

  it('keeps the target when the server refuses the removal', async () => {
    const result = await loaded();
    apiMocks.removeTarget.mockRejectedValueOnce(new Error('Refused'));
    const leave = vi.fn();
    await act(async () => { await expect(result.current.removeTarget('slice-1', leave)).rejects.toThrow('Refused'); });
    expect(leave).not.toHaveBeenCalled();
    expect(result.current.radar?.slices).toHaveLength(2);
  });
});
