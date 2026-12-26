import type { DeskEvent } from '../api/deskTypes';

// Match read_context in desk/orchestrator.rs. Feed updates do not use this budget.
const HISTORY_EVENTS = 24;

/** Given the open thread's ordered events, find cards that need a contextual
 * follow-up. A claimed parent must still be in the same model history window. */
export function historicalClarificationIds(
  threadId: string | null, events: readonly DeskEvent[],
): ReadonlySet<string> {
  const historical = new Set<string>();
  if (!threadId) return historical;

  // Keep at most 24 IDs. An alias anywhere in this thread makes the reference ambiguous.
  const recent = new Map<string, DeskEvent | null>();
  let count = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const row = events[i];
    if (row.thread_id !== threadId || (row.kind !== 'assistant_turn' && row.kind !== 'user_text'
      && row.kind !== 'user_voice' && row.kind !== 'user_forwarded')) continue;
    count++;
    if (recent.has(row.id)) recent.set(row.id, null);
    else if (count <= HISTORY_EVENTS) recent.set(row.id, row);
  }

  for (const row of events) {
    if (row.thread_id !== threadId || (row.kind !== 'assistant_turn' && row.kind !== 'artifact')) continue;
    if (recent.get(row.id) === row) {
      const id = row.content?.reply_to;
      // Older chat and voice responses can omit the parent link entirely.
      if (id == null) continue;
      const parent = recent.get(id);
      if (typeof id === 'string' && id && id === id.trim() && parent && parent.kind !== 'assistant_turn'
        && Number.isSafeInteger(parent.seq) && parent.seq > 0 && parent.seq < row.seq) continue;
    }
    for (const card of row.artifacts) {
      if (card.artifact_type === 'clarification') historical.add(card.artifact_id);
    }
  }
  return historical;
}
