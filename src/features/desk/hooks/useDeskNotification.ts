import { useContext, useEffect, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import { deepLinkedEventId } from '../liveUpdates';
import { DESK_SERVICE_WORKER_URL } from '../pwa';
import { DeskReloadOwner } from './pendingTurn';

/** Each visit can reveal an alert again, even if its ID hasn't changed. */
export interface DeskVisit {
  id: string | null;
  key: string;
  clear?: () => void;
}

export function useDeskNotification(enabled: boolean): DeskVisit {
  const account = useContext(DeskReloadOwner);
  const navigate = useNavigate();
  const { pathname, search, key, hash, state } = useLocation();
  const visit = useMemo(() => {
    const id = pathname === '/m/desk' ? deepLinkedEventId(search) : null;
    if (!id) return { id, key };
    // Switching conversations retires the link in this history entry so
    // returning from another tab won't reopen it over the chosen chat.
    const clear = () => {
      const params = new URLSearchParams(search);
      params.delete('event');
      navigate({ pathname, search: params.toString(), hash }, { replace: true, state });
    };
    return { id, key, clear };
  }, [pathname, search, key, hash, state, navigate]);

  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!enabled || !worker || !account) return;
    const generation = getAuthGeneration();
    const receive = (event: MessageEvent) => {
      const source = worker.controller;
      const port = event.ports[0];
      if (!port || !source || source !== event.source || event.origin !== location.origin
        || source.scriptURL !== new URL(DESK_SERVICE_WORKER_URL, location.origin).href
        || event.data?.type !== 'verdaxis:desk-open') return;
      const id: unknown = event.data.eventId;
      // Only the event ID crosses this boundary. The app chooses the route.
      if (id !== null && (typeof id !== 'string' || !id.trim() || id.length > 512)) return;
      // Profile and the order mandate form keep local edits in the
      // mounted panel. Leave those panels and approval dialogs in place.
      if (!account.active || generation !== getAuthGeneration() || getMarketSupportContextId()
        || (pathname !== '/m/desk' && pathname !== '/m/orders')
        || (pathname === '/m/orders' && document.querySelector('.mobile-desk main form'))
        || document.querySelector('[role="dialog"][aria-modal="true"]')) {
        port.postMessage('declined');
        return;
      }
      const params = new URLSearchParams(search);
      if (typeof id === 'string') params.set('event', id.trim());
      else params.delete('event');
      navigate({ pathname: '/m/desk', search: params.toString() }, {
        replace: pathname === '/m/desk' && id === visit.id,
      });
      port.postMessage('opened');
    };
    worker.addEventListener('message', receive);
    return () => worker.removeEventListener('message', receive);
  }, [account, enabled, navigate, pathname, search, visit]);
  return visit;
}
