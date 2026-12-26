import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthGeneration } from '../../../../services/authToken';
import { type DeskApi, DeskApiError } from '../../api/deskApi';
import { type OneTimeAlert } from '../../api/oneTimeAlerts';
import { activePhysicalTrigger, type PhysicalOfferDraft, samePhysicalTerms } from '../../api/physicalAlerts';
import { subscribeVoyageChanges, type PhysicalOffer } from '../../api/voyages';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { onWatchRemoved } from '../alertChanges';

type Triggers = DeskApi['triggers'];
type Status = OneTimeAlert['watch_status'] | 'checking' | 'pending' | 'saving' | 'unknown'
  | 'duplicate' | 'limit' | 'stale' | 'unavailable';
type Decision = { status: Status; offer?: PhysicalOffer };

async function inspect(triggers: Triggers, draft: PhysicalOfferDraft): Promise<Decision> {
  const { artifact_id: id, terms } = draft;
  const { triggers: all, decision } = await triggers.physicalOfferStatus(id);
  const own = all.find(row => row.id === id);
  if (decision?.watch_status === 'active') {
    return { status: activePhysicalTrigger(own) && samePhysicalTerms(own.config, terms) ? 'active' : 'unknown' };
  }
  if (own) return { status: 'unknown' };
  if (decision) return { status: decision.watch_status };
  for (const row of all) {
    if (row.kind !== 'physical_offer') continue;
    if (!activePhysicalTrigger(row)) return { status: 'unknown' };
    if (row.config.watch_id === terms.watch_id && Date.parse(row.expires_at) > Date.now()) return { status: 'duplicate' };
  }
  return { status: all.length >= 20 ? 'limit' : 'pending' };
}

function failure(error: unknown): Status {
  if (!(error instanceof DeskApiError)) return 'unknown';
  switch (error.code) {
    case 'TRIGGER_LIMIT': return 'limit';
    case 'TRIGGER_EXISTS': return 'duplicate';
    case 'TRIGGER_REMOVED': return 'inactive';
    case 'TRIGGER_CHANGED':
    case 'PHYSICAL_OFFER_CHANGED':
    case 'TRIGGER_NOT_FOUND': return 'stale';
    case 'PHYSICAL_OFFER_UNAVAILABLE': return 'unavailable';
    default: return 'unknown';
  }
}

// A timeout is ambiguous. Read the original decision before allowing another
// deliberate save of the same artifact. Never infer a new alert from history.
export function usePhysicalAlert(source: PhysicalOfferDraft, triggers: Triggers, canSave: boolean) {
  // The mounted reply is keyed by its ID and exact terms. A refreshed history
  // page may return a new object while a confirmation is still in flight.
  const [draft] = useState(source);
  const [owner] = useState(getAuthGeneration);
  const [decision, setDecision] = useState<Decision>({ status: 'checking' });
  const request = useRef(0);
  const writing = useRef(false);
  const reading = useRef(false);
  const changed = useRef(false);
  const { artifact_id: id, terms } = draft;
  const expired = useDeadlinePassed(Date.parse(terms.expires_at));
  const final = ['already_met', 'fired', 'expired', 'inactive', 'stale'].includes(decision.status);

  const check = useCallback(async () => {
    if (writing.current || reading.current || owner !== getAuthGeneration() || document.hidden) return;
    reading.current = true;
    const current = ++request.current;
    const result = await inspect(triggers, draft).catch(() => ({ status: 'unknown' } as const));
    if (request.current !== current || owner !== getAuthGeneration()) return;
    reading.current = false;
    setDecision(previous => {
      if (['already_met', 'fired', 'expired', 'inactive', 'stale'].includes(previous.status)) return previous;
      if (result.status === 'pending' && previous.status === 'active') return { status: 'inactive' };
      if (result.status === 'pending' && changed.current) return { status: 'stale' };
      return result;
    });
  }, [draft, triggers, owner]);

  useEffect(() => {
    if (final) return;
    void check();
    const removed = onWatchRemoved(triggers, triggerId => {
      if (id !== triggerId && writing.current) return;
      ++request.current;
      reading.current = false;
      if (id === triggerId) setDecision({ status: 'inactive' });
      // Removing a competing alert can also free a slot at the shared cap.
      else void check();
    });
    const voyageChanged = subscribeVoyageChanges(watchId => {
      if (watchId !== terms.watch_id) return;
      changed.current = true;
      // A read made before the pause or stop may still show an active alert.
      // Ignore that response. A save already in flight does its own recheck.
      if (writing.current) return;
      ++request.current;
      reading.current = false;
      setDecision({ status: 'checking' });
      void check();
    });
    document.addEventListener('visibilitychange', check);
    return () => {
      ++request.current;
      reading.current = false;
      removed();
      voyageChanged();
      document.removeEventListener('visibilitychange', check);
    };
  }, [check, final, id, terms.watch_id, triggers]);

  const save = async () => {
    if (!canSave || decision.status !== 'pending' || writing.current || owner !== getAuthGeneration()
      || changed.current || Date.now() >= Date.parse(terms.expires_at)) return;
    // A user may approve while a tab-return check is still in flight.
    // Supersede that read without leaving future checks locked.
    const current = ++request.current;
    reading.current = false;
    writing.current = true;
    setDecision({ status: 'saving' });
    try {
      const result = await triggers.fromPhysicalOffer(draft);
      if (request.current === current && owner === getAuthGeneration()) {
        setDecision({ status: result.trigger.watch_status, offer: result.physical_offer ?? undefined });
      }
    } catch (error) {
      if (request.current === current && owner === getAuthGeneration()) setDecision({ status: failure(error) });
    } finally {
      writing.current = false;
      if (changed.current && request.current === current) void check();
    }
  };

  const status = expired && !['already_met', 'fired', 'inactive'].includes(decision.status) ? 'expired' : decision.status;
  return { status, offer: decision.offer, check, save };
}
