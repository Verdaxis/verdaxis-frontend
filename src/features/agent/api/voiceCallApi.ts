// The voice call routes (plan task D4b.1). Only the call code imports this file, and the call code
// loads on the first start of a call, so these routes are not part of the first load of a page.
import { agentRequest } from '../../../services/api';
import type { AgentRequest } from './agentApi';
import {
    mapVoiceCallSession,
    mapVoiceTurnSaved,
    voiceToolCallBody,
    voiceTurnBody,
    type VoiceCallSession,
    type VoiceToolCallRequest,
    type VoiceToolResult,
    type VoiceTurnRequest,
    type VoiceTurnSaved,
    type WireVoiceCallSession,
    type WireVoiceTurnSaved,
} from './voiceCallWire';

const conversationPath = (id: string) => `/agent/conversations/${encodeURIComponent(id)}`;

function post(body: object) {
    return { method: 'POST', body: JSON.stringify(body) };
}

export interface VoiceCallApi {
    /** One session for each call: the Live API token and the call limit. */
    voiceSession(conversationId: string): Promise<VoiceCallSession>;
    /** One tool call of the model, run by the backend on the shared tool layer. */
    voiceToolCall(conversationId: string, call: VoiceToolCallRequest): Promise<VoiceToolResult>;
    /** The two transcripts of one ended turn, for the conversation history. */
    voiceTurn(conversationId: string, turn: VoiceTurnRequest): Promise<VoiceTurnSaved>;
}

export function createVoiceCallApi(request: AgentRequest): VoiceCallApi {
    return {
        async voiceSession(conversationId) {
            const path = `${conversationPath(conversationId)}/voice-sessions`;
            return mapVoiceCallSession(await request<WireVoiceCallSession>(path, post({})));
        },
        async voiceToolCall(conversationId, call) {
            const path = `${conversationPath(conversationId)}/voice-tool-calls`;
            return request<VoiceToolResult>(path, post(voiceToolCallBody(call)));
        },
        async voiceTurn(conversationId, turn) {
            const path = `${conversationPath(conversationId)}/voice-turns`;
            return mapVoiceTurnSaved(await request<WireVoiceTurnSaved>(path, post(voiceTurnBody(turn))));
        },
    };
}

export const voiceCallApi = createVoiceCallApi(agentRequest);
