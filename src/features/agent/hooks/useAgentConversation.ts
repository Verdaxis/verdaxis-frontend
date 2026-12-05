import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../../services/api';
import { AgentError, type AgentHistory, type AgentMessageInput, type AgentTurn } from '../api/agentTypes';
import type { AgentMessageMode } from '../api/voiceCallWire';
import { draftIdsOf, userTextOf, type CallToolRow, type CallTurn } from '../voice/callTurn';

interface AssistantRow {
    role: 'assistant';
    turn: AgentTurn;
    hasLaterMessage?: boolean;
    input?: AgentMessageInput;
    mode?: AgentMessageMode;
    /** The tool results of a call turn in this session. The history does not return them. */
    tools?: CallToolRow[];
}

export type AgentRow =
    | { role: 'user'; text: string; mode?: AgentMessageMode }
    | AssistantRow;

/** The two messages of an ended call turn, as the history will show them. */
function callTurnRows(turn: CallTurn): AgentRow[] {
    const rows: AgentRow[] = [];
    const userText = userTextOf(turn);
    if (userText !== null) rows.push({ role: 'user', text: userText, mode: 'call' });
    if (turn.said === '' && turn.tools.length === 0) return rows;
    const draftIds = draftIdsOf(turn.tools);
    // The stored sequence number is not needed on the screen; the next history load gives it.
    const reply: AgentTurn = { reply: turn.said, draftIds, question: null, assistantSeq: 0, stopped: null };
    rows.push({ role: 'assistant', turn: reply, mode: 'call', tools: turn.tools });
    return rows;
}

function historyRows(history: AgentHistory) {
    const rows: AgentRow[] = [];
    const lastSequence = history.messages.reduce((last, row) => Math.max(last, row.seq), 0);
    for (const row of [...history.messages].sort((a, b) => a.seq - b.seq)) {
        if (row.role === 'user') {
            if (row.content.text !== null) rows.push({ role: 'user', text: row.content.text, mode: row.mode });
        } else if (row.content.reply !== null) {
            // History omits untrusted blocks. Never reconstruct a resend from partial input.
            rows.push({
                role: 'assistant',
                turn: { ...row.content, reply: row.content.reply },
                hasLaterMessage: row.seq < lastSequence,
                mode: row.mode,
            });
        }
    }
    return rows;
}
const asAgentError = (error: unknown) => error instanceof AgentError ? error : new AgentError('unavailable');

export function useAgentConversation() {
    const [rows, setRows] = useState<AgentRow[]>([]);
    const [ready, setReady] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<AgentError | null>(null);
    const [loadAttempt, setLoadAttempt] = useState(0);
    const active = useRef(false);
    const sending = useRef(false);
    const conversationId = useRef<string | null>(null);
    const creatingConversation = useRef<Promise<string> | null>(null);
    useEffect(() => {
        let current = true;
        active.current = true;
        async function resume() {
            // listConversations returns most recently updated first.
            const newest = (await api.agent.listConversations()).find(row => row.status === 'open');
            if (!current) return;
            if (newest) {
                const history = await api.agent.history(newest.id);
                if (!current) return;
                conversationId.current = newest.id;
                setRows(historyRows(history));
            }
            setReady(true);
        }
        void resume().catch(cause => {
            if (current) setError(asAgentError(cause));
        });
        return () => {
            current = false;
            active.current = false;
        };
    }, [loadAttempt]);

    function retryLoad() {
        setError(null);
        setLoadAttempt(previous => previous + 1);
    }

    /** The open conversation, made on first use. A typed message and a call share one creation. */
    const ensureConversation = useCallback(async () => {
        if (conversationId.current) return conversationId.current;
        creatingConversation.current ??= api.agent.createConversation()
            .then(conversation => {
                conversationId.current = conversation.id;
                return conversation.id;
            })
            .finally(() => {
                creatingConversation.current = null;
            });
        return creatingConversation.current;
    }, []);

    const addCallTurn = useCallback((turn: CallTurn) => {
        if (!active.current) return;
        setRows(previous => [...previous, ...callTurnRows(turn)]);
    }, []);

    async function send(input: AgentMessageInput) {
        if (!active.current || !ready || sending.current) return false;
        sending.current = true;
        const buyerRow: AgentRow = { role: 'user', text: input.text };
        setRows(previous => [...previous, buyerRow]);
        setPending(true);
        setError(null);
        try {
            const id = await ensureConversation();
            if (!active.current) return false;
            const turn = await api.agent.sendMessage(id, input);
            if (!active.current) return false;
            const retryInput = turn.stopped ? input : undefined;
            setRows(previous => [...previous, { role: 'assistant', turn, input: retryInput }]);
            return true;
        } catch (cause) {
            if (active.current) {
                setRows(previous => previous.filter(row => row !== buyerRow));
                setError(asAgentError(cause));
            }
            return false;
        } finally {
            sending.current = false;
            if (active.current) setPending(false);
        }
    }
    return { rows, error, ready, pending, send, retryLoad, ensureConversation, addCallTurn };
}
