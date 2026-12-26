import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { AUTH_IDENTITY_CHANGED_EVENT, getAuthGeneration } from '../../../../services/authToken';
import { getMarketSupportContextId } from '../../../../services/marketSupportContextStore';
import type { BookingReminderArtifact } from '../../api/deskTypes';
import { DeskApiError } from '../../api/deskTransport';
import { subscribeVoyageChanges, voyagesApi, type VoyageRecap } from '../../api/voyages';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { PriceQuestionContext } from '../DeskPriceCheck';

export type BookingSource = Pick<BookingReminderArtifact, 'watch_id' | 'revision' | 'cutoff_at' | 'timezone' | 'port'>;

// The feed event contains only a dated reminder. Prices stay in this private,
// short-lived read and are never added to the event or notification payload.
// A visible due reminder gets an automatic recap. A saved receipt never
// reads prices until its buyer asks, even on focus or network recovery.
export function useBookingRecap({ watch_id: id, revision, cutoff_at }: BookingSource, visible?: boolean) {
  const account = useContext(DeskReloadOwner);
  const [owner] = useState(getAuthGeneration);
  const revoked = useRef(false);
  const [recap, setRecap] = useState<VoyageRecap | 'retry' | 'inactive'>();
  const stopped = useRef<string | null>(null);
  const [requested, setRequested] = useState(false);
  const [checking, setChecking] = useState(false);
  const request = useRef<AbortController | null>(null);
  const suggest = useContext(PriceQuestionContext);
  const currentSuggestion = useRef(suggest);
  useLayoutEffect(() => { currentSuggestion.current = suggest; }, [suggest]);

  const allowed = useCallback(() => !revoked.current && owner === getAuthGeneration() && account?.active !== false
    && !getMarketSupportContextId() && Date.now() < Date.parse(cutoff_at), [owner, account, cutoff_at]);

  const refresh = useCallback(async (question?: string, checkOffers = false) => {
    request.current?.abort();
    if (!allowed()) {
      setRecap(undefined);
      return;
    }
    if (stopped.current === id) {
      setRecap('inactive');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setRequested(checkOffers);
    setChecking(true);
    try {
      const result = await voyagesApi.recap(id, controller.signal);
      if (controller.signal.aborted) return;
      if (!allowed() || result.watch_id !== id || result.revision !== revision
        || (checkOffers && result.objective !== 'physical')) {
        setRecap('inactive');
        return;
      }
      setRecap(result);
      if (question && result.objective !== 'physical' && !('coverage_hold_id' in result)) currentSuggestion.current?.(question);
    } catch (error) {
      if (controller.signal.aborted) return;
      // An expired, paused or replaced voyage is historical. A temporary
      // network error can be retried without repeating the buyer's action.
      const retry = !(error instanceof DeskApiError) || error.status === 408
        || error.status === 429 || error.status >= 500;
      setRecap(retry ? 'retry' : 'inactive');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setChecking(false);
      }
    }
  }, [allowed, id, revision]);

  useLayoutEffect(() => {
    const clear = () => {
      revoked.current = true;
      request.current?.abort();
      request.current = null;
      setRecap(undefined);
    };
    const onFocus = () => { if (visible && !request.current) void refresh(); };
    const onOffline = () => {
      const pending = Boolean(request.current);
      request.current?.abort();
      request.current = null;
      setChecking(false);
      setRecap(previous => previous === 'inactive' ? previous : pending || previous ? 'retry' : undefined);
    };
    // A read started on the old connection may still be pending. Replace it
    // on reconnect without replaying any request to fill the composer.
    const onOnline = () => { if (visible) void refresh(); };
    const unsubscribe = subscribeVoyageChanges((watchId, reason) => {
      if (watchId !== id) return;
      if (reason === 'stopped') stopped.current = id;
      // A partial fill may invalidate a previously matched position. Remove
      // the old spread immediately, including while the new read is pending.
      setRecap(undefined);
      if (visible && stopped.current !== id) void refresh();
      else {
        request.current?.abort();
        request.current = null;
        setChecking(false);
        setRecap('inactive');
      }
    });
    window.addEventListener(AUTH_IDENTITY_CHANGED_EVENT, clear);
    window.addEventListener('verdaxis:auth-logout', clear);
    window.addEventListener('offline', onOffline);
    if (visible) {
      window.addEventListener('focus', onFocus);
      window.addEventListener('online', onOnline);
      void refresh();
    }
    return () => {
      request.current?.abort();
      request.current = null;
      unsubscribe();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.removeEventListener(AUTH_IDENTITY_CHANGED_EVENT, clear);
      window.removeEventListener('verdaxis:auth-logout', clear);
    };
  }, [id, refresh, visible]);

  return { allowed, checking, requested, recap, refresh };
}
