import type { ClarificationArtifact, DeskEvent } from '../api/deskTypes';
import type { PendingQuestion } from '../hooks/useDeskThread';
import { historicalClarificationIds } from './historicalClarifications';

const artifactUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isEventId = (id: unknown) => typeof id === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
export const isClarificationTurnId = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

// Each stored clarification has a random UUID and an immutable option order.
// Use UUIDv8 for its replies, separate from the composer's random UUIDv4.
// Adding the index modulo 2^32 preserves the random bits for each option.
// The server keys retries by chat and UUID, ignoring any changed text.
export function clarificationTurnId(artifactId: string, index: number): string | undefined {
  if (!artifactUuid.test(artifactId)) return;
  const head = (parseInt(artifactId.slice(0, 8), 16) + index) >>> 0;
  return `${head.toString(16).padStart(8, '0')}${artifactId.slice(8, 14)}8${artifactId.slice(15)}`;
}

// Legacy card IDs have no UUID to derive from. Only this sign-in can
// associate them with a random turn ID, never an inferred text match.
export const legacyOption = (thread: string, card: string, index: number) => JSON.stringify([thread, card, index]);

export interface QuestionSource { event: DeskEvent; card: ClarificationArtifact; request?: string }
export type AnswerQuestion = (turn: DeskEvent | PendingQuestion, previous?: DeskEvent) => QuestionSource | undefined;

export function clarificationState(
  threadId: string | null, events: DeskEvent[], legacy: ReadonlyMap<string, string>,
) {
  type Choice = { card: string; text: string; index: number };
  const choices = new Map<string, Choice>();
  const answered = new Map<string, number>();
  const interrupted = new Map<string, Choice>();
  const sources = new Map<string, QuestionSource | null>();
  const duplicateCards = new Set<string>();
  const conflicts = new Set<string>();
  let hasOptions = false;
  // A live voice card can be answered before the call saves the assistant
  // event containing it. Index all options before looking for their replies.
  for (const event of events) {
    if (event.thread_id !== threadId) continue;
    for (const artifact of event.artifacts) {
      if (artifact.artifact_type !== 'clarification') continue;
      if (artifact.options.length) hasOptions = true;
      const card = artifact.artifact_id;
      // Only a persisted assistant turn can identify the question. A live
      // voice card, a legacy ID or a duplicate card cannot bind a short answer.
      const linked = event.kind === 'assistant_turn' && isEventId(event.id) && isEventId(event.content?.reply_to);
      if (sources.has(card)) duplicateCards.add(card);
      sources.set(card, linked ? { event, card: artifact } : null);
      artifact.options.forEach((text, index) => {
        const id = clarificationTurnId(card, index) ?? legacy.get(legacyOption(event.thread_id, card, index));
        if (id && choices.has(id)) conflicts.add(id);
        if (id) choices.set(id, { card, text, index });
      });
    }
  }
  // Duplicate cards need not contain the same number of options.
  if (duplicateCards.size) {
    for (const [id, choice] of choices) if (duplicateCards.has(choice.card)) conflicts.add(id);
  }
  const historical = hasOptions ? historicalClarificationIds(threadId, events) : new Set<string>();
  const reference = (card: string, index: number, text: string) => {
    const id = clarificationTurnId(card, index);
    const event = sources.get(card)?.event.id;
    if (!id || !event || conflicts.has(id)) return;
    const choice = choices.get(id);
    if (choice?.card !== card || choice.index !== index || choice.text !== text) return;
    return { event_id: event, artifact_id: card, option_index: index };
  };
  // Old history omitted the reference. If supplied, it must agree with
  // the exact option before we quote, select or retry it.
  const matches = (choice: Choice, saved: DeskEvent['content']['clarification']) => {
    const expected = reference(choice.card, choice.index, choice.text);
    return expected && (saved === undefined || (saved?.event_id === expected.event_id
      && saved.artifact_id === expected.artifact_id && saved.option_index === expected.option_index
      && Object.keys(saved).length === 3));
  };
  // A rejected request can only lead back to its own, still unanswered option.
  const locate = (id?: string) => {
    const choice = id && choices.get(id);
    if (!choice || answered.has(choice.card) || !reference(choice.card, choice.index, choice.text)) return;
    return choice;
  };
  // Reuse the option index even after the card has been answered. Never
  // infer a question from the nearest message or the answer's wording.
  let requests: Map<string, DeskEvent> | undefined;
  const answerQuestion: AnswerQuestion = (turn, previous) => {
    const saved = 'kind' in turn;
    if (turn.mode !== 'type' || (saved && (turn.kind !== 'user_text' || turn.thread_id !== threadId
      || turn.content.attached_untrusted_text != null))) return;
    const id = saved ? turn.client_turn_id : turn.clientTurnId;
    const choice = id && choices.get(id);
    if (!choice) return;
    const source = sources.get(choice.card);
    if (!source || !source.card.question.trim() || (source.event === previous && source.event.artifacts.length === 1)) return;
    if (!(saved ? source.event.seq < turn.seq : source.event.seq <= turn.after)) return;
    const { text, clarification } = saved ? turn.content : turn;
    if (text !== choice.text || !matches(choice, clarification)) return;
    // An identical question directly above this reply can make the wrong
    // market look selected. In that case use the exact short request in
    // the quote. Never abbreviate terms or quote an attachment.
    if (previous?.kind === 'assistant_turn' && previous.thread_id === threadId
      && previous.seq > source.event.seq && previous.content.reply_to !== source.event.content.reply_to
      && previous.artifacts.some(a => a.artifact_type === 'clarification' && a.question.trim() === source.card.question.trim())) {
      requests ??= new Map(events.filter(e => e.thread_id === threadId && e.kind === 'user_text').map(e => [e.id, e]));
      const parent = requests.get(source.event.content.reply_to!);
      const request = parent?.content.text;
      if (parent && parent.seq < source.event.seq && parent.mode === 'type' && !parent.content.clarification
        && parent.content.attached_untrusted_text == null && request?.trim() && request.length <= 80
        && !/[\r\n]/.test(request)) return { ...source, request };
    }
    return source;
  };
  const waiting = new Map<string, Choice>();
  for (const event of events) {
    if (event.thread_id !== threadId) continue;
    const id = event.client_turn_id;
    if (id && (event.kind === 'user_text' || event.kind === 'user_forwarded' || event.kind === 'user_voice')) {
      const choice = choices.get(id);
      if (!choice && event.content?.clarification === undefined) continue;
      if (!choice || conflicts.has(id) || event.kind !== 'user_text' || event.mode !== 'type'
        || event.content?.text !== choice.text || event.content.attached_untrusted_text != null
        || (event.content.clarification !== undefined && !matches(choice, event.content.clarification))) {
        conflicts.add(id);
        continue;
      }
      if (event.turn_state === 'completed' || event.turn_state === 'running') answered.set(choice.card, choice.index);
      else {
        if (event.turn_state === 'interrupted') interrupted.set(id, choice);
        waiting.set(event.id, choice);
      }
    }
    if (event.kind === 'assistant_turn' && event.content?.reply_to) {
      const reply = waiting.get(event.content.reply_to);
      if (reply) answered.set(reply.card, reply.index);
    }
  }
  return { answered, interrupted, historical, conflicts, reference, locate,
    answerQuestion: choices.size ? answerQuestion : undefined };
}
