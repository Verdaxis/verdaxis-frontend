import { afterEach, expect, it, vi } from 'vitest';
import { publishCurveSelection, publishMarketplaceSelection, readMarketplaceCurveTarget } from '../../../../utils/curveSelection';
import { followScreen, screenContext } from '../screenContext';

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.useRealTimers();
});

it('reports only supported pages and catalog fields through in-place changes and SPA navigation', () => {
  vi.useFakeTimers();
  const market = { product: 'E_METHANOL', port: 'Singapore', window: 'SPOT' } as const;
  expect(screenContext('/app/m/e-methanol/singapore/spot')).toEqual({ page: 'marketplace', market });
  history.replaceState(null, '', '/app/curve?private=1');
  const send = vi.fn();
  const stop = followScreen(send);
  const extra = { ...market, price: 100 };
  const clear = publishCurveSelection(extra);
  expect(send).toHaveBeenLastCalledWith({ page: 'forward_curve', market });
  const end = publishCurveSelection({ ...market, port: 'Shanghai' });
  clear();
  expect(send).toHaveBeenLastCalledWith({ page: 'forward_curve', market: { ...market, port: 'Shanghai' } });
  history.pushState(null, '', '/app/settings');
  vi.advanceTimersByTime(900);
  expect(send).toHaveBeenLastCalledWith(null);
  stop();
  end();
  history.pushState(null, '', '/app/home');
  vi.advanceTimersByTime(900);
  expect(send).toHaveBeenCalledTimes(4);
});

it('keeps the all-period filter separate from the starting curve column', () => {
  const market = { product: 'BIO_ETHANOL', port: 'Shanghai', window: '' } as const;
  const clear = publishMarketplaceSelection(market);
  expect(screenContext('/app/marketplace')).toEqual({ page: 'marketplace', market });
  expect(readMarketplaceCurveTarget()).toEqual({ ...market, window: 'SPOT' });
  clear();
});
