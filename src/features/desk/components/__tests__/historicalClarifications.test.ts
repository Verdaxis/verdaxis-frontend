import { expect, it } from 'vitest';
import type { ClarificationArtifact, DeskEvent } from '../../api/deskTypes';
import { historicalClarificationIds } from '../historicalClarifications';

const card = (artifact_id: string): ClarificationArtifact => ({
  artifact_id, artifact_type: 'clarification', question: 'Which month?', options: ['January', 'February'],
});
const row = (seq: number, fields: Partial<DeskEvent> = {}): DeskEvent => ({
  thread_id: 'chat', seq, id: 'e' + seq, kind: 'user_text', mode: 'type', content: {},
  artifacts: [], created_at: '2026-12-01T00:00:00Z', ...fields,
});
const ask = row(9902, {
  kind: 'assistant_turn', content: { reply_to: 'e9901' }, artifacts: [card('a'), card('b')],
});
const tail = (count: number) => Array.from({ length: count }, (_, i) => row(9903 + i));
const ids = (...events: DeskEvent[]) => [...historicalClarificationIds('chat', events)];

it('retains both old card IDs at 9902 while the newest choice stays a quick reply', () => {
  const newest = row(10000, {
    kind: 'assistant_turn', content: { reply_to: 'e9999' }, artifacts: [card('new')],
  });
  expect(ids(row(1), row(2), row(9901), ask, ...tail(97), newest)).toEqual(['a', 'b']);
  expect(historicalClarificationIds(null, [ask])).toEqual(new Set());
});

it('requires both the parent and assistant to fit the last 24 conversational events', () => {
  expect(ids(row(9901), ask, ...tail(22))).toEqual([]);
  expect(ids(row(9901), ask, ...tail(23))).toEqual(['a', 'b']);
  expect(ids(ask)).toEqual(['a', 'b']);
  expect(ids(row(9901), ask)).toEqual([]);
});

it.each(['type', 'call'] as const)('preserves a recent %s card with no claimed parent', mode => {
  const unlinked = { ...ask, mode, content: {} };
  expect(ids(unlinked, ...tail(23))).toEqual([]);
  expect(ids({ ...unlinked, content: { reply_to: null } })).toEqual([]);
  expect(ids(unlinked, ...tail(24))).toEqual(['a', 'b']);
});

it('ignores system updates, alerts and foreign events even with matching IDs or large sequence gaps', () => {
  const updates = Array.from({ length: 40 }, (_, i) => row(20000 + i, {
    kind: i % 2 ? 'system_event' : 'proactive_card', artifacts: [card('ignored')],
  }));
  const other = [row(9901), ask, ...tail(40)].map(event => ({ ...event, thread_id: 'other' }));
  expect(ids(row(9901), ask, ...updates, ...other)).toEqual([]);
  expect(ids(ask, ...other)).toEqual(['a', 'b']);
});

it('rejects ambiguous, blank, later and non-user parents', () => {
  expect(ids(row(9900, { id: 'e9901' }), row(9901), ask)).toEqual(['a', 'b']);
  expect(ids(row(9901, { kind: 'assistant_turn' }), ask)).toEqual(['a', 'b']);
  expect(ids(row(9901, { kind: 'system_event' }), ask)).toEqual(['a', 'b']);
  expect(ids(ask, row(9903, { id: 'e9901' }))).toEqual(['a', 'b']);
  expect(ids({ ...ask, content: { reply_to: ' ' } })).toEqual(['a', 'b']);
});

it.each([
  ['user_forwarded', 'type'], ['user_voice', 'call'], ['user_voice', 'dictate'],
] as const)('counts %s in %s mode without inspecting its text', (kind, mode) => {
  const parent = row(9901, { kind, mode });
  Object.defineProperty(parent, 'content', { get: () => { throw new Error('Unexpected source access'); } });
  expect(ids(parent, { ...ask, mode }, ...tail(22))).toEqual([]);
  expect(ids(row(9901), ask, ...tail(22), row(9925, { kind, mode }))).toEqual(['a', 'b']);
});
