import type { AgentMessageMode } from './voiceCallWire';
export type AgentStopReason = 'tool_limit' | 'contract_errors' | 'timeout' | 'model_failure';
export interface AgentQuestion { question: string; options: string[] }
export interface AgentDraftSummary {
    id: string;
    side: 'BID' | 'ASK';
    marketProduct: string;
    deliveryPoint: string;
    availabilityWindow: string;
    quantityMt: number;
    limitPriceUsd: number | null;
    expiresAt: string | null;
    status: 'draft' | 'confirmed' | 'rejected' | 'expired';
    createdAt: string;
    updatedAt: string;
    /** The order that Confirm placed; null until the draft is confirmed. */
    orderId: string | null;
}
export interface AgentDraft extends AgentDraftSummary {
    conversationId: string;
    termsDigest: string;
    sourceText: string;
}
export interface AgentTurn {
    reply: string;
    draftIds: string[];
    question: AgentQuestion | null;
    assistantSeq: number;
    stopped: AgentStopReason | null;
}
export interface AgentMessageInput {
    text: string;
    untrusted?: { label: string; text: string }[];
}
export interface AgentConversation {
    id: string;
    status: 'open' | 'closed';
    createdAt: string;
    updatedAt: string;
}
type DraftReference = Pick<AgentDraft, 'id' | 'status'>;
type Message<Reply, Text> = { seq: number; createdAt: string; mode?: AgentMessageMode } & (
    | { role: 'user'; content: { text: Text } }
    | { role: 'assistant'; content: Reply }
);
export interface AgentHistory extends AgentConversation {
    messages: Message<Omit<AgentTurn, 'reply'> & { reply: string | null; drafts: DraftReference[] }, string | null>[];
    drafts: AgentDraftSummary[];
}
export class AgentError extends Error {
    constructor(
        readonly kind: 'paused' | 'rate_limited' | 'daily_budget' | 'busy' | 'unavailable' | 'invalid'
            | 'draft_refused',
        readonly retryAfterSeconds?: number,
        /** The backend's error code, when the refusal sent one. */
        readonly code: string | null = null,
    ) {
        super(kind);
        this.name = 'AgentError';
    }
}

// Hand-written wire types: the backend does not publish these routes in OpenAPI.
export interface WireAgentDraftSummary {
    id: string;
    side: AgentDraft['side'];
    market_product: string;
    delivery_point: string;
    availability_window: string;
    quantity_mt: string;
    limit_price_usd: string | null;
    expires_at: string | null;
    status: AgentDraft['status'];
    created_at: string;
    updated_at: string;
    /** Absent in responses of a backend without the confirm route. */
    order_id?: string | null;
}
export interface WireAgentDraft extends WireAgentDraftSummary {
    conversation_id: string;
    terms_digest: string;
    source_text: string;
}

// Dictation (plan task D4a.2): a one-use token for the Gemini Live transcription model.
export interface AgentTranscriptionToken {
    token: string;
    model: string;
    /** The `wss:` URL of the Live API method that accepts the token. */
    endpoint: string;
    expiresAt: string;
}
export interface WireAgentTranscriptionToken {
    token: string;
    model: string;
    endpoint: string;
    expires_at: string;
}

// Draft confirmation: the refusal codes of POST /agent/drafts/{id}/confirm.
export const draftRefusalCodes = [
    'DRAFT_NOT_OPEN',
    'DRAFT_NO_LIMIT_PRICE',
    'DRAFT_SIDE_NOT_SUPPORTED',
    'DRAFT_CHANGED',
    'DRAFT_DEMO_MARKET',
    'DRAFT_ORDER_MISMATCH',
    'ORDER_REFUSED',
    'ORDER_UNAVAILABLE',
] as const;
export type DraftRefusalCode = typeof draftRefusalCodes[number];
export function isDraftRefusalCode(code: string | null): code is DraftRefusalCode {
    return draftRefusalCodes.some(refusalCode => refusalCode === code);
}
/** The confirm route refused the draft. `orderMessage` is the order command's own message. */
export class DraftRefusedError extends AgentError {
    constructor(readonly code: DraftRefusalCode, readonly orderMessage: string | null) {
        super('draft_refused');
        this.name = 'DraftRefusedError';
    }
}
export interface AgentDraftConfirmation {
    draft: AgentDraft;
    orderId: string;
}
export interface WireAgentDraftConfirmation {
    draft: WireAgentDraft;
    order: { id: string; status: string | null };
}
