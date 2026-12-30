import { describe, expect, it } from 'vitest';
import { parseServerFrame, voiceSocketUrl } from '../voiceProtocol';

const session = { threadId: 'thread 1', mode: 'call' as const, ticket: 'ticket-1' };
const expectedQuery = 'thread_id=thread+1&mode=call&ticket=ticket-1';

describe('voiceSocketUrl', () => {
  it('uses wss for an https API base', () => {
    const apiBase = 'https://api.verdaxis.exchange/api';
    const url = voiceSocketUrl({ ...session, apiBase, pageUrl: 'https://app.test/m' });
    expect(url).toBe(`wss://api.verdaxis.exchange/api/desk/voice/ws?${expectedQuery}`);
  });

  it('carries the voice ticket and never a stream token', () => {
    const url = new URL(voiceSocketUrl({ ...session, apiBase: '/api', pageUrl: 'https://app.test/m' }));
    expect(url.searchParams.get('ticket')).toBe('ticket-1');
    expect(url.searchParams.has('stream_token')).toBe(false);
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

  it('parses an app view and refuses any other place', () => {
    const market = {
      kind: 'market', market_product: 'B100', delivery_point: 'Singapore', availability_window: 'SPOT',
    };
    const read = (view: unknown, requested?: unknown) => (
      parseServerFrame(JSON.stringify({ type: 'show_view', view, requested }))
    );
    expect(read(market, false)).toEqual({ type: 'show_view', view: market, requested: false });
    expect(read({ kind: 'page', page: 'trades' }, true))
      .toEqual({ type: 'show_view', view: { kind: 'page', page: 'trades' }, requested: true });
    const map = { kind: 'page', page: 'map', delivery_point: 'Singapore', market_product: 'E_METHANOL' };
    expect(read(map, true)).toMatchObject({ view: map });
    expect(read({ ...map, delivery_point: '../admin' })).toBeNull();
    expect(read({ ...map, market_product: 'UNKNOWN' })).toBeNull();
    expect(read({ ...map, availability_window: '2027-Q1' })).toBeNull();
    const curve = { ...market, kind: 'page', page: 'forward_curve' };
    expect(read(curve, true)).toMatchObject({ view: curve });
    expect(read({ ...curve, market_product: 'BAD' })).toBeNull();
    expect(read({ ...curve, delivery_point: '../admin' })).toBeNull();
    expect(read({ ...curve, availability_window: '2027-17' })).toBeNull();
    // Only an explicit `true` counts as the user's own request.
    expect(read({ kind: 'page', page: 'trades' })).toMatchObject({ requested: false });
    [null, 'trades', { kind: 'page', page: 'admin' }, { kind: 'url', url: 'https://example.com' },
      { ...market, delivery_point: 4 }].forEach((view) => expect(read(view, true)).toBeNull());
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
  // The string fields that a proposal card formats or shows.
  const orderTerms = {
    side: 'BID',
    market_product: 'B30',
    delivery_point: 'Singapore',
    availability_window: '2027-02',
    quantity_mt: '500',
    status: 'pending',
  };
  const ladderTerms = {
    side: 'ASK',
    market_product: 'B30',
    delivery_point: 'Singapore',
    price_step_usd: '2.50',
    total_quantity_mt: '3000',
    total_value_usd: '3307500.00',
  };

  const costAssumptions = {
    from_port: 'SG',
    to_port: 'RTM',
    reporting_year: 2027,
    ets_price_eur_per_tonne: '70.00',
    eur_to_usd: '1.08',
    fueleu_target_gco2_mj: '89.3368',
  };

  it('accepts an artifact of each known type with its required parts', () => {
    const valid: Array<Record<string, unknown>> = [
      { artifact_type: 'offer_table', rows: [], searched_points: ['SINGAPORE'] },
      { artifact_type: 'compliant_cost_ranking', options: [], assumptions: costAssumptions },
      { artifact_type: 'spread_snapshot', slice_a: { demo_status: 'EMPTY' }, slice_b: { demo_status: 'EMPTY' } },
      { artifact_type: 'trade_digest', trades: [] },
      { artifact_type: 'order_proposal', proposal_id: 'p1', ...orderTerms },
      { artifact_type: 'ladder_proposal', ladder_group_id: 'g1', rows: [], ...ladderTerms },
      { artifact_type: 'clarification', question: 'Which port?', options: ['SG'] },
      { artifact_type: 'mandate_proposal', kind: 'buyer_mandate', label: 'Monthly B30' },
      { artifact_type: 'proactive_opportunity', headline: 'Cheaper in RTM', summary: 'RTM is 4 USD lower' },
      {
        artifact_type: 'execution_receipt',
        order_id: 'o1',
        side: 'BID',
        market_product: 'B30',
        delivery_point: 'SINGAPORE',
        availability_window: '2027-02',
        quantity_mt: '500',
        price_usd_per_mt: '748.00',
        executed_via: 'buyer_mandate',
      },
    ];
    valid.forEach((artifact) => expect(artifactFrame(artifact)).not.toBeNull());
  });

  it('rejects an artifact that lacks a part its card reads', () => {
    const malformed: Array<Record<string, unknown>> = [
      { artifact_type: 'offer_table', rows: 'none', searched_points: [] },
      { artifact_type: 'offer_table', rows: [] },
      { artifact_type: 'compliant_cost_ranking', options: [] },
      { artifact_type: 'compliant_cost_ranking', options: {}, assumptions: {} },
      { artifact_type: 'compliant_cost_ranking', options: [], assumptions: { from_port: 'SG' } },
      { artifact_type: 'spread_snapshot', slice_a: { demo_status: 'EMPTY' } },
      { artifact_type: 'trade_digest', trades: null },
      { artifact_type: 'order_proposal', ...orderTerms },
      { artifact_type: 'order_proposal', proposal_id: 7, ...orderTerms },
      { artifact_type: 'order_proposal', proposal_id: 'p1', ...orderTerms, quantity_mt: 500 },
      { artifact_type: 'ladder_proposal', ladder_group_id: 'g1', ...ladderTerms },
      { artifact_type: 'ladder_proposal', rows: [], ...ladderTerms },
      { artifact_type: 'ladder_proposal', ladder_group_id: 'g1', rows: [] },
      { artifact_type: 'clarification', question: 'Which port?' },
      { artifact_type: 'clarification', options: [] },
      { artifact_type: 'mandate_proposal', kind: 'buyer_mandate' },
      { artifact_type: 'proactive_opportunity', summary: 'No headline' },
      { artifact_type: 'execution_receipt' },
      { artifact_type: 'execution_receipt', order_id: 'o1' },
    ];
    malformed.forEach((artifact) => expect(artifactFrame(artifact)).toBeNull());
  });

  it('rejects a list artifact with an entry that its card cannot read', () => {
    const offerRow = { delivery_point: 'Rotterdam', price_usd_per_mt: '748.00', quantity_mt: '1500' };
    const costOption = {
      delivery_point: 'Singapore',
      fuel_price_usd_per_mt: '748.00',
      ets_cost_usd_per_mt: '12.40',
      fueleu_delta_usd_per_mt: '-5.10',
      total_compliant_usd_per_mt: '755.30',
      total_voyage_compliant_usd: '1510600.00',
    };
    const trade = { delivery_point: 'Rotterdam', price_usd_per_mt: '748.00', quantity_mt: '500', value_usd: '374000.00' };
    const ladderRow = {
      proposal_id: 'r1',
      availability_window: '2027-01',
      quantity_mt: '1000',
      limit_price_usd: '1100.00',
      value_usd: '1100000.00',
      status: 'pending',
    };
    const offerTable = (rows: unknown[]) => ({ artifact_type: 'offer_table', rows, searched_points: ['SINGAPORE'] });
    const ranking = (options: unknown[]) => (
      { artifact_type: 'compliant_cost_ranking', options, assumptions: costAssumptions }
    );
    const digest = (trades: unknown[]) => ({ artifact_type: 'trade_digest', trades });
    const ladder = (rows: unknown[]) => ({ artifact_type: 'ladder_proposal', ladder_group_id: 'g1', rows, ...ladderTerms });

    // The complete entries pass, so each rejection below is caused by the one bad entry.
    [offerTable([offerRow]), ranking([costOption]), digest([trade]), ladder([ladderRow])]
      .forEach((artifact) => expect(artifactFrame(artifact)).not.toBeNull());

    const malformed: Array<Record<string, unknown>> = [
      offerTable([null]),
      offerTable([offerRow, { ...offerRow, price_usd_per_mt: 748 }]),
      offerTable([{ ...offerRow, delivery_point: undefined }]),
      { artifact_type: 'offer_table', rows: [], searched_points: [null] },
      ranking([null]),
      ranking([{ ...costOption, total_compliant_usd_per_mt: null }]),
      digest([null]),
      digest([{ ...trade, quantity_mt: 500 }]),
      ladder([null]),
      ladder([{ ...ladderRow, proposal_id: 1 }]),
      ladder([{ ...ladderRow, value_usd: undefined }]),
      { artifact_type: 'clarification', question: 'Which port?', options: [null] },
    ];
    malformed.forEach((artifact) => expect(artifactFrame(artifact)).toBeNull());
  });

  it('accepts an artifact type that this client does not know, which renders nothing', () => {
    expect(artifactFrame({ artifact_type: 'future_card' })).not.toBeNull();
  });
});
