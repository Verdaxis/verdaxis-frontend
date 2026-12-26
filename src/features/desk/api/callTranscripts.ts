import type { DeskEvent } from './deskTypes';

/**
 * The call gateway can save a partial question before its first tool runs.
 * A later page may be the first to see the reply and its final transcript.
 * Match the newest nonblank transcript, as the history route does.
 */
export function withCallTranscripts(events: DeskEvent[]): DeskEvent[] {
  let replies: Map<string, { thread: string; seq: number; text: string }> | undefined;
  let updated: DeskEvent[] | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.mode !== 'call') continue;
    if (event.kind === 'assistant_turn') {
      const { reply_to: id, heard } = event.content ?? {};
      if (typeof id !== 'string' || !id || replies?.has(id) || typeof heard !== 'string' || !heard.trim()) continue;
      (replies ??= new Map()).set(id, { thread: event.thread_id, seq: event.seq, text: heard });
    } else if (event.kind === 'user_voice') {
      const reply = replies?.get(event.id);
      if (!reply || !reply.thread || reply.thread !== event.thread_id || reply.seq <= event.seq
        || reply.text === event.content?.text) continue;
      (updated ??= events.slice())[i] = { ...event, content: { ...event.content, text: reply.text } };
    }
  }
  return updated ?? events;
}
