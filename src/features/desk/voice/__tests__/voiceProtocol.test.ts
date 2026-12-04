import { describe, expect, it } from 'vitest';
import { parseServerFrame, voiceSocketUrl } from '../voiceProtocol';

const session = { threadId: 'thread 1', mode: 'call' as const, streamToken: 'token-1' };
const expectedQuery = 'thread_id=thread+1&mode=call&stream_token=token-1';

describe('voiceSocketUrl', () => {
  it('uses wss for an https API base', () => {
    const apiBase = 'https://api.verdaxis.exchange/api';
    const url = voiceSocketUrl({ ...session, apiBase, pageUrl: 'https://app.test/m' });
    expect(url).toBe(`wss://api.verdaxis.exchange/api/desk/voice/ws?${expectedQuery}`);
  });

  it('uses ws for an http API base and drops a trailing slash', () => {
    const url = new URL(voiceSocketUrl({
      ...session,
      mode: 'dictate',
      apiBase: 'http://127.0.0.1:8000/api/',
      pageUrl: 'http://localhost:5173/m',
    }));
    expect(url.protocol).toBe('ws:');
    expect(url.host).toBe('127.0.0.1:8000');
    expect(url.pathname).toBe('/api/desk/voice/ws');
    expect(url.searchParams.get('mode')).toBe('dictate');
  });

  it('resolves a same-origin API base against the page', () => {
    const pageUrl = 'https://app.verdaxis.exchange/m/desk';
    const secure = new URL(voiceSocketUrl({ ...session, apiBase: '/api', pageUrl }));
    expect(secure.origin).toBe('wss://app.verdaxis.exchange');
    expect(secure.pathname).toBe('/api/desk/voice/ws');

    const local = new URL(voiceSocketUrl({ ...session, apiBase: '/api', pageUrl: 'http://localhost:5173/app/home' }));
    expect(local.protocol).toBe('ws:');
    expect(local.host).toBe('localhost:5173');
  });
});

describe('parseServerFrame', () => {
  it('reads every documented frame', () => {
    expect(parseServerFrame('{"type":"state","state":"speaking"}')).toEqual({ type: 'state', state: 'speaking' });
    expect(parseServerFrame('{"type":"transcript_in","text":"hi","final":true}'))
      .toEqual({ type: 'transcript_in', text: 'hi', final: true });
    expect(parseServerFrame('{"type":"transcript_out","text":"hello"}'))
      .toEqual({ type: 'transcript_out', text: 'hello', final: false });
    expect(parseServerFrame('{"type":"barge_in"}')).toEqual({ type: 'barge_in' });
    expect(parseServerFrame('{"type":"error","code":"DESK_PAUSED","message":"Paused"}'))
      .toEqual({ type: 'error', code: 'DESK_PAUSED', message: 'Paused' });
    const artifact = { artifact_type: 'clarification', artifact_id: 'a1', question: 'Q?', options: [] };
    expect(parseServerFrame(JSON.stringify({ type: 'artifact', artifact }))).toEqual({ type: 'artifact', artifact });
  });

  it('ignores malformed and unknown frames', () => {
    expect(parseServerFrame('not json')).toBeNull();
    expect(parseServerFrame('[1,2]')).toBeNull();
    expect(parseServerFrame('{"type":"state","state":"dancing"}')).toBeNull();
    expect(parseServerFrame('{"type":"transcript_in","text":4}')).toBeNull();
    expect(parseServerFrame('{"type":"artifact","artifact":{"artifact_type":"offer_table"}}')).toBeNull();
    expect(parseServerFrame('{"type":"place_order"}')).toBeNull();
  });
});

describe('parseServerFrame artifacts', () => {
  const artifactFrame = (artifact: Record<string, unknown>) => (
    parseServerFrame(JSON.stringify({ type: 'artifact', artifact: { artifact_id: 'a1', ...artifact } }))
  );

  it('accepts an artifact of each known type with its required parts', () => {
    const valid: Array<Record<string, unknown>> = [
      { artifact_type: 'offer_table', rows: [], searched_points: ['SINGAPORE'] },
      { artifact_type: 'compliant_cost_ranking', options: [], assumptions: { from_port: 'SG' } },
      { artifact_type: 'spread_snapshot', slice_a: { demo_status: 'EMPTY' }, slice_b: { demo_status: 'EMPTY' } },
      { artifact_type: 'trade_digest', trades: [] },
      { artifact_type: 'order_proposal', proposal_id: 'p1' },
      { artifact_type: 'ladder_proposal', ladder_group_id: 'g1', rows: [] },
      { artifact_type: 'clarification', question: 'Which port?', options: ['SG'] },
      { artifact_type: 'mandate_proposal', kind: 'buyer_mandate', label: 'Monthly B30' },
      { artifact_type: 'proactive_opportunity', headline: 'Cheaper in RTM', summary: 'RTM is 4 USD lower' },
      { artifact_type: 'execution_receipt', order_id: 'o1' },
    ];
    valid.forEach((artifact) => expect(artifactFrame(artifact)).not.toBeNull());
  });

  it('rejects an artifact that lacks a part its card reads', () => {
    const malformed: Array<Record<string, unknown>> = [
      { artifact_type: 'offer_table', rows: 'none', searched_points: [] },
      { artifact_type: 'offer_table', rows: [] },
      { artifact_type: 'compliant_cost_ranking', options: [] },
      { artifact_type: 'compliant_cost_ranking', options: {}, assumptions: {} },
      { artifact_type: 'spread_snapshot', slice_a: { demo_status: 'EMPTY' } },
      { artifact_type: 'trade_digest', trades: null },
      { artifact_type: 'order_proposal' },
      { artifact_type: 'order_proposal', proposal_id: 7 },
      { artifact_type: 'ladder_proposal', ladder_group_id: 'g1' },
      { artifact_type: 'ladder_proposal', rows: [] },
      { artifact_type: 'clarification', question: 'Which port?' },
      { artifact_type: 'clarification', options: [] },
      { artifact_type: 'mandate_proposal', kind: 'buyer_mandate' },
      { artifact_type: 'proactive_opportunity', summary: 'No headline' },
      { artifact_type: 'execution_receipt' },
    ];
    malformed.forEach((artifact) => expect(artifactFrame(artifact)).toBeNull());
  });

  it('accepts an artifact type that this client does not know, which renders nothing', () => {
    expect(artifactFrame({ artifact_type: 'future_card' })).not.toBeNull();
  });
});
