import { useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { AUTH_IDENTITY_CHANGED_EVENT, getAuthGeneration } from '../../../../services/authToken';
import { getMarketSupportContextId } from '../../../../services/marketSupportContextStore';
import { DeskApiError } from '../../api/deskTransport';
import {
  notifyMonitorChange, sameBookReference, sameReference, shortensWatch, subscribeMonitorChanges, waitingForPrice,
  type BookReference, type MonitorCause, type MonitorReference, type MonitorSnapshot, type SpreadMonitorArtifact,
} from '../../api/spreadMonitor';
import { voyagesApi, subscribeVoyageChanges } from '../../api/voyages';
import { DeskReloadOwner } from '../../hooks/pendingTurn';
import { nextReading, WatchHandoff, type PriceChange } from './watchReading';

type Result = 'loading' | 'failed' | 'inactive' | MonitorSnapshot;
type Command = { version: number; enabled: boolean; expectedEnabled: boolean; reference?: BookReference };

export function useSpreadMonitor(reference: MonitorReference, element: RefObject<HTMLElement | null>, book: boolean,
  proposal?: SpreadMonitorArtifact) {
  const account = useContext(DeskReloadOwner);
  const [owner] = useState(getAuthGeneration);
  const [result, setResult] = useState<Result>('loading');
  const handoff = useContext(WatchHandoff);
  const [movement, setMovement] = useState<PriceChange>();
  const [saving, setSaving] = useState(false);
  const [reviewExpired, setReviewExpired] = useState(false);
  const reviewUntil = proposal?.review_until;
  const reviewId = reviewUntil ? proposal.artifact_id : undefined;
  const refreshing = useRef(false);
  const pinned = useRef<{ viewport: HTMLElement; top: number; height: number } | undefined>(undefined);
  const run = useRef<(command?: Command) => void>(() => {});
  const { watch_id: id, revision, vessel, port, timezone, cutoff_at } = reference;

  // Release the space after React swaps the children, never in finally.
  // A waiting reply and a price can be replaced in the same browser frame.
  useLayoutEffect(() => {
    const node = element.current;
    if (result === 'loading' || refreshing.current || !node) return;
    node.style.minHeight = '';
    const anchor = pinned.current;
    pinned.current = undefined;
    if (!anchor || node.offsetHeight <= anchor.height || node.querySelector('details[open]')) return;
    // A withdrawal and recovery can cancel each other's layout changes
    // before ResizeObserver runs. Follow only an unmoved reader at the end.
    const { viewport, top } = anchor;
    if (Math.abs(viewport.scrollTop - top) <= 1 && viewport.contains(node)
      && !document.hidden && !document.querySelector('[role="dialog"][aria-modal="true"]')) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [element, result]);

  useLayoutEffect(() => {
    let reading = handoff?.get(id);
    handoff?.delete(id);
    const forget = () => {
      reading = undefined;
      setMovement(undefined);
    };
    let visible = typeof IntersectionObserver === 'undefined';
    let revoked = false;
    let writing = false;
    let refreshAfterWrite = false;
    let polling = false;
    let request: AbortController | undefined;
    let expiration: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setTimeout> | undefined;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let cutoff: ReturnType<typeof setTimeout> | undefined;
    let referenceEnd: ReturnType<typeof setTimeout> | undefined;
    let reviewEnd: ReturnType<typeof setTimeout> | undefined;
    let reviewRemaining: (() => number) | undefined;
    let latest: MonitorSnapshot | undefined;
    const allowed = () => !revoked && owner === getAuthGeneration() && account?.active !== false
      && !getMarketSupportContextId() && Date.now() < Date.parse(cutoff_at);
    const display = (state: Result) => {
      // WebKit can clamp scrollTop between removing the previous answer and
      // inserting its replacement, even when the new answer is taller.
      // Hold the old layout during the DOM swap, without holding any prices.
      const node = element.current;
      pinned.current = undefined;
      if (node?.hasChildNodes()) {
        const height = node.offsetHeight;
        if (typeof state !== 'string' && (state.state === 'inside' || state.state === 'outside')) {
          const viewport = node.closest('[role="log"]')?.parentElement;
          if (viewport && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1
            && !node.querySelector('details[open]')) {
            pinned.current = { viewport, top: viewport.scrollTop, height };
          }
        }
        if (!node.style.minHeight) node.style.minHeight = height + 'px';
      }
      setResult(state);
    };
    const clear = (state: Result, revising = false) => {
      // A failed read has already settled. Keep it current through its
      // finally block so an active watch can recover on the next poll.
      // A superseded request must never schedule a second poll.
      if (state !== 'failed') {
        request?.abort();
        request = undefined;
      }
      clearTimeout(expiration);
      clearTimeout(referenceEnd);
      clearTimeout(poll);
      clearTimeout(refresh);
      refresh = undefined;
      latest = undefined;
      refreshing.current = revising;
      // Only a revision can compare the next reading with the old one.
      // nextReading checks its expiry and approval again before use.
      if (revising) setMovement(undefined);
      else forget();
      display(state);
    };
    const expire = () => {
      revoked = true;
      clear('inactive');
    };
    const read = async (command?: Command) => {
      if (!allowed()) return expire();
      if (writing || !visible || document.hidden) return;
      const replacing = command?.enabled && command.expectedEnabled;
      if (command) {
        if (!latest || (command.enabled && latest.state === 'coverage_hold') || latest.version !== command.version || latest.enabled !== command.expectedEnabled
          || (command.enabled && book !== Boolean(command.reference))) return;
        // Timers can be suspended while the browser is in the background.
        if (command.enabled && reviewUntil && !(reviewRemaining && reviewRemaining() > 0)) {
          setReviewExpired(true);
          return;
        }
        // Equivalent prices may shorten the deadline, never refresh it.
        if (latest.enabled === command.enabled && !(book && command.enabled
          && command.reference && latest.reference && (!sameBookReference(command.reference, latest.reference)
            || shortensWatch(reviewUntil, latest)))) return;
        writing = true;
        setSaving(true);
        clear('loading');
      }
      clearTimeout(poll);
      clearTimeout(refresh);
      refresh = undefined;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      // Charge the entire round-trip against both deadlines. A workstation
      // clock running behind the server cannot extend either permission.
      const start = performance.now();
      const wall = Date.now();
      const elapsed = () => Math.max(performance.now() - start, Date.now() - wall);
      try {
        const response = await voyagesApi.monitor(id, controller.signal, command && {
          ...(command.reference ? { reference: command.reference } : {}),
          ...(command.enabled && reviewId ? { review_id: reviewId } : {}),
          ...(replacing ? { expected_enabled: true } : {}),
          enabled: command.enabled, expected_revision: revision, expected_version: command.version,
        });
        if (controller.signal.aborted || refreshAfterWrite || !visible || document.hidden) return;
        const serverTime = Date.parse(response.server_time);
        const remaining = (iso: string) => Math.floor(Date.parse(iso) - serverTime - elapsed()) - 1;
        const toCutoff = remaining(cutoff_at);
        if (!allowed() || !(toCutoff > 0) || book !== (response.mode === 'book') || !sameReference(reference, response)) return expire();
        if (command?.enabled && reviewUntil && (!response.reference_until || shortensWatch(reviewUntil, response))) {
          return clear('failed');
        }
        // A proposal can expire before confirmation even with polling off.
        // Only shorten its remaining time on refresh. Leave a running watch alone.
        if (reviewUntil && !command && (!reviewRemaining || remaining(reviewUntil) < reviewRemaining())) {
          reviewRemaining = () => remaining(reviewUntil);
          clearTimeout(reviewEnd);
          const ms = reviewRemaining();
          if (ms > 0) reviewEnd = setTimeout(() => setReviewExpired(true), ms);
          else setReviewExpired(true);
        }
        clearTimeout(cutoff);
        if (toCutoff <= 2_000_000_000) cutoff = setTimeout(expire, toCutoff);
        clearTimeout(expiration);
        clearTimeout(referenceEnd);
        polling = response.enabled && response.state !== 'coverage_hold';
        if (response.enabled && response.reference_until) {
          const period = remaining(response.reference_until);
          if (period <= 0) return clear('failed');
          referenceEnd = setTimeout(() => {
            clear('loading');
            void read();
          }, period);
        }
        refreshing.current = false;
        latest = response;
        if (response.state === 'inside' || response.state === 'outside') {
          const ttl = remaining(response.valid_until);
          // A timer may fire while a newer read is pending. Discard only the
          // old pair and keep the separate stop control available.
          const stale = () => {
            if (latest === response) {
              const waiting = waitingForPrice(response, 'expired');
              latest = waiting;
              forget();
              display(waiting);
            }
          };
          if (ttl <= 0) stale();
          else {
            reading = nextReading(response, owner, ttl, reading);
            setMovement(reading?.movement);
            expiration = setTimeout(stale, ttl);
          }
        } else forget();
        display(latest);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (!allowed() || (error instanceof DeskApiError && [403, 404, 409, 410].includes(error.status) && !command)) {
          return expire();
        }
        clear('failed');
      } finally {
        const current = request === controller;
        if (current) request = undefined;
        if (command) {
          writing = false;
          setSaving(false);
          notifyMonitorChange(id, 'consent', changed);
          if (refreshAfterWrite && !revoked) {
            refreshAfterWrite = false;
            void read();
          }
        }
        if (current && polling && visible && !document.hidden && allowed() && !request && !refresh) {
          poll = setTimeout(() => void read(), 5000);
        }
      }
    };
    run.current = read;
    const changed = (watchId: string, cause?: MonitorCause) => {
      const signal = cause === 'unavailable' || cause === 'changed';
      if (watchId !== id || revoked || (book && signal)) return;
      // A competing update can arrive while the server is committing.
      // Resolve it with one read after the write, never a second write.
      if (writing) {
        refreshAfterWrite = true;
        return;
      }
      // Retire the old request and displayed price immediately. Group
      // near-simultaneous firm revisions into one private read without
      // pushing the deadline back. Withdrawals bypass the queue.
      const revising = cause === 'changed' && visible && !document.hidden && allowed();
      if (revising && refresh !== undefined) return;
      const previous = latest;
      clear('loading', revising);
      if (signal && previous?.enabled && previous.state !== 'coverage_hold') {
        latest = waitingForPrice(previous, 'stale');
        display(latest);
      }
      if (revising) refresh = setTimeout(() => void read(), 100);
      else void read();
    };
    const wake = () => {
      if (!allowed()) return expire();
      if (!visible || document.hidden) {
        if (!writing) clear('loading');
      } else if (!request && !refresh) void read();
    };
    const observer = typeof IntersectionObserver !== 'undefined' && element.current
      ? new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        wake();
      }) : undefined;
    if (observer) observer.observe(element.current!);
    const unsubscribeMonitor = subscribeMonitorChanges(changed);
    const unsubscribe = subscribeVoyageChanges((watchId, reason) => {
      if (watchId !== id) return;
      if (reason === 'stopped') expire();
      else changed(watchId);
    });
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener(AUTH_IDENTITY_CHANGED_EVENT, expire);
    window.addEventListener('verdaxis:auth-logout', expire);
    window.addEventListener('verdaxis:market-support-context-invalidated', expire);
    // Before the first intersection callback the new message has not
    // been measured. Preserve a same-commit observation until that point
    // while keeping the new view blank.
    if (visible || document.hidden || !allowed()) wake();
    else {
      setResult('loading');
      setMovement(undefined);
    }
    return () => {
      // A measured offscreen watch has already called forget(). Preserve
      // the handoff across Strict Mode's pre-measurement effect replay.
      if (handoff && reading && !document.hidden && allowed()) {
        const sample = reading;
        handoff.set(id, sample);
        queueMicrotask(() => { if (handoff.get(id) === sample) handoff.delete(id); });
      }
      revoked = true;
      request?.abort();
      clearTimeout(cutoff);
      clearTimeout(expiration);
      clearTimeout(referenceEnd);
      clearTimeout(reviewEnd);
      clearTimeout(poll);
      clearTimeout(refresh);
      unsubscribeMonitor();
      unsubscribe();
      observer?.disconnect();
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener(AUTH_IDENTITY_CHANGED_EVENT, expire);
      window.removeEventListener('verdaxis:auth-logout', expire);
      window.removeEventListener('verdaxis:market-support-context-invalidated', expire);
    };
  }, [owner, account, id, revision, vessel, port, timezone, cutoff_at, element, book, handoff, reviewId, reviewUntil]);

  const active = owner === getAuthGeneration() && account?.active !== false && !getMarketSupportContextId();
  return { result: active ? result : 'inactive' as const, saving, run, reviewExpired, movement: active ? movement : undefined };
}
