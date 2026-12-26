import type { DeskArtifact, DeskEvent, LadderProposalRow, MandateProposalArtifact, OrderProposalArtifact } from '../api/deskTypes';
import { withCallTranscripts } from '../api/callTranscripts';
import { sameLadderTerms, settlesExpiry } from '../ladderResult';

type Proposal = OrderProposalArtifact | LadderProposalRow;

/** Keep the array and all unchanged entries by reference, even on a full page replay. */
function mapChanges<T>(items: T[], update: (item: T, index: number) => T): T[] {
  let changed: T[] | undefined;
  items.forEach((item, index) => {
    const next = update(item, index);
    if (next !== item) (changed ??= items.slice())[index] = next;
  });
  return changed ?? items;
}

function reconcileMandate(known: MandateProposalArtifact, next?: MandateProposalArtifact) {
  if (!next || next.kind !== known.kind || !known.artifact_id
    || !['proposed', 'active', 'paused'].includes(known.status)) return known;
  if (!['active', 'paused', 'revoked', 'expired'].includes(next.status)) return known;
  if (known.mandate_id && known.mandate_id !== next.mandate_id) return known;
  // A stored rule always has a revision. Unsigned drafts can expire before activation.
  if (next.mandate_id) {
    if (!next.updated_at || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(next.updated_at)
      || !Number.isFinite(Date.parse(next.updated_at))) return known;
  } else if (next.status !== 'expired' || known.status !== 'proposed') return known;
  // The history route uses a fixed UTC precision. Compare the microseconds
  // directly, since JavaScript Date would truncate two close revisions.
  if (known.updated_at && (!next.updated_at || known.updated_at > next.updated_at)) return known;
  if (known.status === next.status && known.mandate_id === next.mandate_id && known.updated_at === next.updated_at) {
    return known;
  }
  return { ...known, status: next.status, mandate_id: next.mandate_id, updated_at: next.updated_at };
}

/** A bounded reread can overlap unrelated messages, including unfinished
 * voice turns. Only update the mandates of matching events already shown. */
export function mergeMandateUpdates(current: DeskEvent[], updates: ReadonlyMap<string, DeskEvent>): DeskEvent[] {
  return mapChanges(current, (event) => {
    const fresh = updates.get(event.id);
    if (!fresh || fresh.thread_id !== event.thread_id || fresh.seq !== event.seq || fresh.kind !== event.kind) return event;
    const cards = fresh.artifacts.filter((card) => card.artifact_type === 'mandate_proposal');
    const artifacts = reconcileCards(event.artifacts, cards);
    return artifacts === event.artifacts ? event : { ...event, artifacts };
  });
}

/** Project only the outcome onto the original approval terms. */
function reconcileCards(current: DeskArtifact[], incoming: DeskArtifact[]): DeskArtifact[] {
  if (!current.length || !incoming.length) return current;
  const updates = new Map<string, Proposal>();
  const mandates = new Map<string, MandateProposalArtifact>();
  for (const card of incoming) {
    if (card.artifact_type === 'mandate_proposal') mandates.set(card.artifact_id, card);
    if (card.artifact_type === 'order_proposal') updates.set(card.proposal_id, card);
    if (card.artifact_type === 'ladder_proposal') {
      for (const row of card.rows) updates.set(row.proposal_id, row);
    }
  }
  if (updates.size === 0 && mandates.size === 0) return current;

  function reconcile<T extends Proposal>(known: T): T {
    const next = updates.get(known.proposal_id);
    if (!next) return known;
    if ('artifact_type' in known && 'artifact_type' in next && next.order_recovery_required
      && !known.order_recovery_required && !known.order_id && !next.order_id
      && (known.status === 'pending' || known.status === next.status)) {
      return { ...known, status: next.status, order_recovery_required: true };
    }
    if (next.status === 'pending') return known;
    // A delayed read cannot reopen a proposal or replace a settled outcome.
    // A later read can supply the missing order ID for that same outcome.
    if (known.status === next.status) {
      if (known.order_id || !next.order_id) return known;
    } else if (known.status !== 'pending' && known.status !== 'unknown') {
      return known;
    }
    return { ...known, status: next.status, order_id: next.order_id ?? null };
  }

  return mapChanges(current, (card) => {
    if (card.artifact_type === 'mandate_proposal') return reconcileMandate(card, mandates.get(card.artifact_id));
    if (card.artifact_type === 'order_proposal') return reconcile(card);
    if (card.artifact_type !== 'ladder_proposal') return card;
    const fresh = card.rows.some(row => row.status === 'expired') && incoming.find(item =>
      item.artifact_type === 'ladder_proposal' && item.artifact_id === card.artifact_id && sameLadderTerms(card, item));
    const rows = mapChanges(card.rows, (row, index) => {
      const current = fresh && fresh.artifact_type === 'ladder_proposal' && fresh.rows[index];
      return current && settlesExpiry(row, current)
        ? { ...row, status: current.status, order_id: current.order_id, error_message: null } : reconcile(row);
    });
    return rows === card.rows ? card : { ...card, rows };
  });
}

/** Preserve stored event content except for server projections. */
function reconcileEvent(known: DeskEvent, incoming: DeskEvent): DeskEvent {
  if (known.thread_id !== incoming.thread_id || known.seq !== incoming.seq
    || known.kind !== incoming.kind || known.mode !== incoming.mode) return known;
  // Calls have no client turn ID to retry. A running or legacy snapshot
  // cannot supersede the end of the call, even when its lease expired.
  const call = known.kind === 'user_voice' && known.mode === 'call';
  if (call && known.turn_state && known.turn_state !== 'running'
    && incoming.turn_state !== known.turn_state && incoming.turn_state !== 'completed') return known;
  const artifacts = reconcileCards(known.artifacts, incoming.artifacts);
  const text = incoming.content?.text;
  const content = call && typeof text === 'string' && text.trim() && text !== known.content.text
    ? { ...known.content, text }
    : known.content;
  const state = known.turn_state === 'completed' ? known.turn_state : incoming.turn_state ?? known.turn_state;
  if (state !== known.turn_state) return { ...known, turn_state: state, artifacts, content };
  return artifacts === known.artifacts && content === known.content ? known : { ...known, artifacts, content };
}

/** Merge an ordered history read or a replayed turn into the current thread. */
export function mergeEvents(current: DeskEvent[], incoming: DeskEvent[]): DeskEvent[] {
  if (incoming.length === 0) return current;
  if (incoming[0].seq > (current.at(-1)?.seq ?? 0)) {
    const joined = current.concat(incoming);
    return incoming.some(event => event.mode === 'call') ? withCallTranscripts(joined) : joined;
  }
  const events = new Map(current.map((event) => [event.id, event]));
  let changed = false;
  for (const event of incoming) {
    const known = events.get(event.id);
    const next = known ? reconcileEvent(known, event) : event;
    if (next !== known) {
      events.set(event.id, next);
      changed = true;
    }
  }
  return changed ? withCallTranscripts([...events.values()].sort((left, right) => left.seq - right.seq)) : current;
}
