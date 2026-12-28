import { describe, expect, it } from 'vitest';
import { deskEvent, ladderProposal, mandateProposal, offerTable, orderProposal } from '../../__tests__/fixtures';
import { mergeEvents } from '../mergeEvents';

describe('mergeEvents', () => {
  it('settles only the matching mandate, preserving terms and ignoring delayed activation snapshots', () => {
    const draft = mandateProposal({ max_price_usd: '910.005' });
    const saved = { ...draft, mandate_id: 'mandate-1', max_price_usd: '920.00' };
    const active = mandateProposal({ ...saved, status: 'active', updated_at: '2026-12-11T12:34:56.001001Z' });
    const paused = mandateProposal({ ...saved, status: 'paused', updated_at: '2026-12-11T12:34:56.001002Z' });
    const second = mandateProposal({ artifact_id: 'different' });
    const history = (first: typeof draft) => [deskEvent({ artifacts: [first, second] })];
    const fresh = mergeEvents(history(draft), history(active));
    expect(fresh[0].artifacts[0]).toEqual({ ...active, max_price_usd: '910.005' });
    expect(fresh[0].artifacts[1]).toBe(second);
    const latest = mergeEvents(fresh, history(paused));
    expect(latest[0].artifacts[0]).toMatchObject({ status: 'paused' });
    expect(mergeEvents(latest, history(active))).toBe(latest);
    expect(mergeEvents(latest, history(draft))).toBe(latest);
    const revoked = mergeEvents(latest, history({ ...paused, status: 'revoked' }));
    expect(mergeEvents(revoked, history(paused))).toBe(revoked);
    expect(revoked[0].artifacts[0]).toMatchObject({ status: 'revoked' });
    const expired = mergeEvents(history(draft), history({ ...draft, status: 'expired' }));
    expect(mergeEvents(expired, history(draft))).toBe(expired);
    expect(expired[0].artifacts[0]).toMatchObject({ status: 'expired' });
  });

  it('updates a replayed proposal by ID without replacing the reply, terms or adjacent cards', () => {
    const question = deskEvent({ id: 'user', kind: 'user_text', content: { text: 'Draft a bid' } });
    const offer = offerTable();
    const order = orderProposal();
    const reply = deskEvent({ seq: 2, artifacts: [offer, order] });
    const replay = {
      ...reply, content: { text: 'Unrelated text' },
      artifacts: [
        orderProposal({ status: 'confirmed', order_id: 'order-1', quantity_mt: '1', artifact_id: 'other' }),
        orderProposal({ proposal_id: 'unrelated', status: 'expired' }),
      ],
    };

    const merged = mergeEvents([question, reply], [question, replay]);
    expect(merged[0]).toBe(question);
    expect(merged[1].content).toBe(reply.content);
    expect(merged[1].artifacts[0]).toBe(offer);
    expect(merged[1].artifacts[1]).toEqual({ ...order, status: 'confirmed', order_id: 'order-1' });
    expect(order.status).toBe('pending');
    expect(mergeEvents(merged, [question, replay])).toBe(merged);
    expect(mergeEvents(merged, [reply])).toBe(merged);
  });

  it('updates an order warning even when the proposal remains pending', () => {
    const draft = deskEvent({ artifacts: [orderProposal()] });
    const flagged = deskEvent({ artifacts: [orderProposal({ order_recovery_required: true, quantity_mt: '1' })] });
    const replayed = mergeEvents([draft], [flagged]);
    expect(replayed[0].artifacts).toEqual([orderProposal({ order_recovery_required: true })]);
    expect(mergeEvents(replayed, [draft])).toBe(replayed);
  });

  it('combines independent ladder outcomes in any order, including delayed pending reads', () => {
    const ladder = ladderProposal();
    const original = deskEvent({ artifacts: [ladder] });
    const settled = [
      { ...ladder.rows[0], status: 'confirmed' as const, order_id: 'order-2' },
      { ...ladder.rows[1], status: 'expired' as const },
      { ...ladder.rows[2], status: 'rejected' as const },
    ];
    const snapshots = settled.map((row, i) => {
      const rows = ladder.rows.map((pending, j) => i === j ? { ...row, quantity_mt: '999' } : pending);
      return deskEvent({ artifacts: [{ ...ladder, rows: rows.reverse() }] });
    });

    for (const first of [0, 1, 2]) {
      for (const second of [0, 1, 2].filter((i) => i !== first)) {
        const third = 3 - first - second;
        let events = [original];
        for (const index of [first, second, third]) {
          events = mergeEvents(events, [snapshots[index]]);
          expect(mergeEvents(events, [original])).toBe(events);
        }
        expect(events[0].artifacts).toEqual([{ ...ladder, rows: settled }]);
      }
    }
  });

  it('corrects projected ladder expiry only from a matching order in a repeated history event', () => {
    const card = ladderProposal();
    card.rows[0].status = 'expired';
    card.rows[1].status = 'rejected';
    const original = [deskEvent({ artifacts: [card] })];
    const update = (order_id: string, price = '1100.000') => {
      const fresh = ladderProposal();
      fresh.rows[0] = { ...fresh.rows[0], status: 'confirmed', order_id, limit_price_usd: price };
      fresh.rows[1] = { ...fresh.rows[1], status: 'confirmed', order_id: 'different' };
      return [deskEvent({ artifacts: [fresh] })];
    };
    expect(mergeEvents(original, update(''))).toBe(original);
    expect(mergeEvents(original, update('placed', '1120'))).toBe(original);
    const corrected = mergeEvents(original, update('placed'));
    expect(corrected[0].artifacts[0]).toMatchObject({ rows: [
      { ...card.rows[0], status: 'confirmed', order_id: 'placed' }, card.rows[1], card.rows[2],
    ] });
    expect(mergeEvents(corrected, original)).toBe(corrected);
    expect(mergeEvents(corrected, update('wrong'))).toBe(corrected);
  });

  it('preserves unchanged rows while resolving unknown status and a missing order ID', () => {
    const ladder = ladderProposal();
    const withFirst = (status: 'pending' | 'unknown' | 'auto_executed', order_id: string | null = null) => (
      deskEvent({ artifacts: [{ ...ladder, rows: [{ ...ladder.rows[0], status, order_id }, ...ladder.rows.slice(1)] }] })
    );
    const unknown = mergeEvents([withFirst('pending')], [withFirst('unknown')]);
    expect(mergeEvents(unknown, [withFirst('pending')])).toBe(unknown);
    const executed = mergeEvents(unknown, [withFirst('auto_executed')]);
    const [event] = mergeEvents(executed, [withFirst('auto_executed', 'order-3')]);
    const card = event.artifacts[0];
    if (card.artifact_type !== 'ladder_proposal') throw Error('Expected a ladder');
    expect(card.rows[0]).toMatchObject({ status: 'auto_executed', order_id: 'order-3' });
    expect(card.rows[1]).toBe(ladder.rows[1]);
    expect(card.rows[2]).toBe(ladder.rows[2]);
  });

  it('applies a final voice transcript and fills gaps in sequence without cloning unrelated events', () => {
    const voice = deskEvent({ kind: 'user_voice', mode: 'call', content: { text: 'Read' } });
    const reply = deskEvent({ id: 'reply', seq: 2 });
    const later = deskEvent({ id: 'later', seq: 3 });
    const final = { ...voice, content: { text: 'Read my trades' } };
    const merged = mergeEvents([voice, later], [final, reply]);
    expect(merged).toEqual([final, reply, later]);
    expect(merged[2]).toBe(later);
    expect(mergeEvents(merged, [final, reply])).toBe(merged);
  });

  it('pairs a late call transcript with its question without reverting a correction or withdrawal', () => {
    const speech = deskEvent({ kind: 'user_voice', mode: 'call', turn_state: 'interrupted', content: { text: 'Bid' } });
    const other = deskEvent({ id: 'other', seq: 2, kind: 'user_voice', mode: 'call' });
    const content = { reply_to: speech.id, heard: 'Bid for five hundred', text: 'Request timed out.' };
    const reply = deskEvent({
      id: 'r', seq: 5, mode: 'call', content, artifacts: [orderProposal({ status: 'rejected' })],
    });
    const merged = mergeEvents([speech, other], [reply]);
    expect(merged[0]).toEqual({ ...speech, content: { text: content.heard } });
    expect(merged[1]).toBe(other);
    expect(merged[2]).toBe(reply);
    expect(speech.content.text).toBe('Bid');
    const earlier = deskEvent({ id: 'r0', seq: 3, mode: 'call', content: { ...content, heard: 'Bid for five' } });
    const delayed = mergeEvents(merged, [speech, earlier, { ...reply, artifacts: [orderProposal()] }]);
    expect(delayed[0]).toEqual(merged[0]);
    expect(delayed.at(-1)).toBe(reply);
  });

  it('uses only nonblank speech from a later call answer to this same call in the same thread', () => {
    const speech = deskEvent({ kind: 'user_voice', mode: 'call', seq: 4, content: { text: 'Read' } });
    const content = { reply_to: speech.id, heard: 'Different words' };
    const reply = deskEvent({ id: 'reply', mode: 'call', seq: 5, content });
    for (const unrelated of [
      { ...reply, seq: 3 }, { ...reply, thread_id: 'other' }, deskEvent({ ...reply, mode: 'dictate' }),
      deskEvent({ ...reply, kind: 'system_event' }), { ...reply, content: { ...content, reply_to: 'other' } },
      { ...reply, content: { ...content, heard: '  ' } }, { ...reply, content: { ...content, heard: null } },
    ]) expect(mergeEvents([speech], [unrelated]).find(row => row.id === speech.id)).toBe(speech);
    for (const other of [deskEvent({ ...speech, mode: 'dictate' }), deskEvent({ ...speech, kind: 'user_text' })]) {
      expect(mergeEvents([other], [reply])[0]).toBe(other);
    }
  });

  it.each(['completed', 'interrupted'] as const)('keeps %s call speech when a partial read arrives later', (state) => {
    const voice = deskEvent({ kind: 'user_voice', mode: 'call', turn_state: state, content: { text: 'Read all' } });
    const partial = deskEvent({ ...voice, turn_state: 'running', content: { text: 'Read' } });
    expect(mergeEvents([voice], [partial])[0]).toBe(voice);
    if (state === 'completed') {
      expect(mergeEvents([voice], [{ ...partial, turn_state: 'interrupted' }])[0]).toBe(voice);
    }
  });
});
