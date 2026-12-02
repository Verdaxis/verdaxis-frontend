import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../services/api';
import { voiceCallApi } from '../features/agent/api/voiceCallApi';
import { setAccessToken } from '../services/authToken';
import { agentKeys } from '../features/agent/api/agentKeys';
import { subscribeReadInvalidations, type ReadInvalidation } from '../services/readCache';

const conversation = { id: 'c', status: 'open', created_at: 'start', updated_at: 'end' };
const summary = { id: 'd', side: 'BID', market_product: 'B30', delivery_point: 'Singapore', availability_window: 'spot', quantity_mt: '12.50', limit_price_usd: null, expires_at: null, status: 'expired', created_at: 'start', updated_at: 'end' };
const turn = { assistant_seq: 2, reply: '', citations: [], drafts: [{ id: 'd', content: {} }], question: { question: 'Which port?', options: null }, stopped: 'tool_limit' };
const mockResponse = (data: unknown, status = 200, headers?: HeadersInit) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => new Response(JSON.stringify(data), { status, headers }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
};
afterEach(() => { setAccessToken(null); vi.unstubAllGlobals(); });

it('creates and lists private conversations without reusing reads', async () => {
    const identity = crypto.randomUUID();
    setAccessToken(identity);
    const create = mockResponse(conversation, 201);
    const expected = { id: 'c', status: 'open', createdAt: 'start', updatedAt: 'end' };
    expect(await api.agent.createConversation()).toEqual(expected);
    expect(create.mock.calls[0][1]).toMatchObject({ method: 'POST', body: '{}' });
    const list = mockResponse({ conversations: [conversation] });
    expect(await api.agent.listConversations()).toEqual([expected]);
    await api.agent.listConversations();
    expect(list).toHaveBeenCalledTimes(2);
    expect(list.mock.calls[0][0]).toMatch(/\/agent\/conversations$/);
    expect(new Headers(list.mock.calls[0][1]?.headers).get('Authorization') === `Bearer ${identity}`).toBe(true);
});

it('maps both draft routes without deriving status or rounding decimals', async () => {
    const draft = { ...summary, conversation_id: 'c', terms_digest: 'digest', source_text: 'source' };
    mockResponse(draft);
    expect(await api.agent.draft('d')).toMatchObject({ id: 'd', conversationId: 'c', termsDigest: 'digest', sourceText: 'source', quantityMt: 12.5, limitPriceUsd: null, status: 'expired' });
    const discard = mockResponse({ ...draft, status: 'rejected', limit_price_usd: '12.04' });
    expect(await api.agent.discardDraft('d')).toMatchObject({ status: 'rejected', limitPriceUsd: 12.04 });
    expect(discard.mock.calls[0]).toEqual([expect.stringMatching(/\/drafts\/d\/discard$/), expect.objectContaining({ method: 'POST' })]);
});

it('keeps untrusted text separate and retains drafts from a stopped turn', async () => {
    const fetch = mockResponse(turn);
    const message = { text: '🚢'.repeat(4000), untrusted: Array.from({ length: 3 }, () => ({ label: '🚢'.repeat(60), text: '🚢'.repeat(20000) })) };
    expect(await api.agent.sendMessage('c', message)).toMatchObject({ assistantSeq: 2, draftIds: ['d'], stopped: 'tool_limit', question: { question: 'Which port?', options: [] } });
    expect(fetch.mock.calls[0][0]).toMatch(/\/conversations\/c\/messages$/);
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual(message);
});

it('maps history rows and the separate list of draft summaries', async () => {
    const references = [{ id: 'd', status: 'expired' }];
    mockResponse({ ...conversation, messages: [
        { role: 'user', seq: 1, created_at: 'start', content: { text: 'input' } },
        { role: 'assistant', seq: 2, created_at: 'end', content: { ...turn, drafts: references, question: { question: 'Where?', options: [] } } },
    ], drafts: [summary] });
    expect(await api.agent.history('c')).toMatchObject({ messages: [
        { seq: 1, role: 'user', createdAt: 'start', content: { text: 'input' } },
        { seq: 2, role: 'assistant', content: { assistantSeq: 2, draftIds: ['d'], drafts: references, stopped: 'tool_limit', question: { question: 'Where?', options: [] } } },
    ], drafts: [{ quantityMt: 12.5, limitPriceUsd: null, status: 'expired' }] });
});

it.each([
    { text: '' }, { text: '  ' }, { text: 'a\0b' }, { text: 'a'.repeat(4001) },
    { text: 'a', untrusted: Array(4).fill({ label: 'x', text: 'x' }) },
    ...[{ label: '', text: 'x' }, { label: 'x'.repeat(61), text: 'x' }, { label: 'x', text: '' }, { label: 'x', text: 'x'.repeat(20001) }].map(block => ({ text: 'a', untrusted: [block] })),
])('refuses invalid input before fetch (%#)', async input => {
    const fetch = mockResponse(null);
    await expect(api.agent.sendMessage('c', input)).rejects.toMatchObject({ kind: 'invalid' });
    expect(fetch).not.toHaveBeenCalled();
});

it.each([
    [423, { detail: 'paused', reason: 'maintenance' }, 'paused'],
    [429, { detail: { code: 'AGENT_RATE_LIMITED' } }, 'rate_limited'],
    [429, { detail: 'Daily assistant limit reached.' }, 'daily_budget'],
    [503, { detail: { code: 'AGENT_BUSY' } }, 'busy'],
    [503, { detail: 'The assistant is unavailable.' }, 'unavailable'],
    [422, { detail: { code: 'INVALID_AGENT_REQUEST' } }, 'invalid'],
] as const)('maps HTTP %i to a typed refusal (%#)', async (status, body, kind) => {
    mockResponse(body, status, kind === 'rate_limited' ? { 'Retry-After': '42' } : {});
    await expect(api.agent.sendMessage('c', { text: 'hello' })).rejects.toMatchObject(kind === 'rate_limited' ? { kind, retryAfterSeconds: 42 } : { kind });
});

it('keeps the Retry-After and the code of a busy refusal', async () => {
    mockResponse({ detail: { code: 'AGENT_BUSY' } }, 503, { 'Retry-After': '5' });
    const clientTurnId = '6f1c2a9e-4b7d-4e2a-9c3f-0a1b2c3d4e5f';
    const turn = { sessionId: 's', heard: 'Cheapest B30?', said: 'None.', callIds: [], clientTurnId };
    await expect(voiceCallApi.voiceTurn('c', turn)).rejects.toMatchObject({
        kind: 'busy',
        retryAfterSeconds: 5,
        code: 'AGENT_BUSY',
    });
});

it('keeps the backend code of a refused voice tool call', async () => {
    mockResponse({ detail: { code: 'AGENT_VOICE_TOOL_LIMIT' } }, 429);
    const call = { sessionId: 's', callId: 'call-7', tool: 'find_offers', arguments: {} };
    await expect(voiceCallApi.voiceToolCall('c', call)).rejects.toMatchObject({
        kind: 'rate_limited',
        code: 'AGENT_VOICE_TOOL_LIMIT',
    });
});

it('includes the private identity scope in each agent query key', () => {
    const scope = [1, 'buyer', 'org', null] as const;
    expect(agentKeys.conversations(scope)).toEqual(['private', scope, 'agent', 'conversations']);
    expect(agentKeys.history(scope, 'c')).toEqual(['private', scope, 'agent', 'history', 'c']);
    expect(agentKeys.draft(scope, 'd')).toEqual(['private', scope, 'agent', 'draft', 'd']);
});

it('confirms a draft and maps the order id and the draft order id', async () => {
    const orderId = 'order-1';
    const confirmed = {
        ...summary, status: 'confirmed', order_id: orderId,
        conversation_id: 'c', terms_digest: 'digest', source_text: 'source',
    };
    const fetch = mockResponse({ draft: confirmed, order: { id: orderId, status: 'OPEN' } });
    const result = await api.agent.confirmDraft('d');
    expect(result).toMatchObject({ orderId, draft: { id: 'd', status: 'confirmed', orderId } });
    expect(fetch.mock.calls[0]).toEqual([
        expect.stringMatching(/\/agent\/drafts\/d\/confirm$/),
        expect.objectContaining({ method: 'POST' }),
    ]);
});

it('reads a draft without an order id as not placed', async () => {
    mockResponse({ ...summary, conversation_id: 'c', terms_digest: 'digest', source_text: 'source' });
    expect(await api.agent.draft('d')).toMatchObject({ orderId: null });
});

it.each([
    [409, 'DRAFT_NOT_OPEN'],
    [409, 'DRAFT_NO_LIMIT_PRICE'],
    [409, 'DRAFT_SIDE_NOT_SUPPORTED'],
    [409, 'DRAFT_CHANGED'],
    [409, 'DRAFT_DEMO_MARKET'],
    [409, 'DRAFT_ORDER_MISMATCH'],
    [503, 'ORDER_UNAVAILABLE'],
] as const)('maps HTTP %i %s of the confirm route to a draft refusal', async (status, code) => {
    mockResponse({ detail: { code, message: 'Refused.' } }, status);
    await expect(api.agent.confirmDraft('d')).rejects.toMatchObject({
        kind: 'draft_refused', code, orderMessage: null,
    });
});

it('keeps the order command message of a refused order', async () => {
    const orderError = { code: 'KYC_REQUIRED', message: 'Complete KYC before you trade.' };
    const detail = { code: 'ORDER_REFUSED', message: 'The order was refused.', order_error: orderError };
    mockResponse({ detail }, 422);
    await expect(api.agent.confirmDraft('d')).rejects.toMatchObject({
        kind: 'draft_refused', code: 'ORDER_REFUSED', orderMessage: orderError.message,
    });
});

const tradeExecutionPrefixes = ['orderbook:', 'prices:', 'curves:', 'watchlists:', 'trades:', 'trade-tape:'];
async function invalidationsDuring(action: () => Promise<unknown>): Promise<ReadInvalidation[]> {
    const events: ReadInvalidation[] = [];
    const unsubscribe = subscribeReadInvalidations(event => events.push(event));
    try {
        await action().catch(() => undefined);
    } finally {
        unsubscribe();
    }
    return events;
}

it('refreshes the market and my-orders reads one time after a placed order', async () => {
    const confirmed = { ...summary, status: 'confirmed', order_id: 'order-1',
        conversation_id: 'c', terms_digest: 'digest', source_text: 'source' };
    mockResponse({ draft: confirmed, order: { id: 'order-1', status: 'OPEN' } });
    const events = await invalidationsDuring(() => api.agent.confirmDraft('d'));
    expect(events).toEqual([{ cause: 'mutation-settled', prefixes: tradeExecutionPrefixes }]);
});

it('does not refresh the market reads after a refused confirm', async () => {
    mockResponse({ detail: { code: 'DRAFT_CHANGED', message: 'Refused.' } }, 409);
    const events = await invalidationsDuring(() => api.agent.confirmDraft('d'));
    expect(events).toEqual([]);
});
