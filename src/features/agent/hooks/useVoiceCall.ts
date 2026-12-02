// React state for one voice call at a time. The call code and the call routes load on the first
// start, so that they are not part of the first load of the panel or of any page.
import { useCallback, useEffect, useRef, useState } from 'react';
import { EMPTY_CALL_TURN, type CallTurn } from '../voice/callTurn';
import { tryOpenPlayerAudio } from '../voice/playerAudio';
import type { CallEndReason, CallProblem, CallState, VoiceCall } from '../voice/voiceCall';

/** Releases answer audio that no call took. */
function closeAudio(audio: AudioContext | null) {
    audio?.close().catch(() => undefined);
}

interface VoiceCallOptions {
    /** Gives the ID of the conversation of the call; makes the conversation when there is none. */
    ensureConversation: () => Promise<string>;
    /** A turn of the call ended: show its two transcripts as messages. */
    onTurnEnded: (turn: CallTurn) => void;
}

export interface VoiceCallControls {
    state: CallState;
    endReason: CallEndReason | null;
    problem: CallProblem | null;
    /** The turn in progress: what was heard and said so far, and its tool results. */
    turn: CallTurn;
    secondsLeft: number;
    start: () => void;
    end: () => void;
}

export function useVoiceCall({ ensureConversation, onTurnEnded }: VoiceCallOptions): VoiceCallControls {
    const [state, setState] = useState<CallState>('idle');
    const [endReason, setEndReason] = useState<CallEndReason | null>(null);
    const [problem, setProblem] = useState<CallProblem | null>(null);
    const [turn, setTurn] = useState<CallTurn>(EMPTY_CALL_TURN);
    const [secondsLeft, setSecondsLeft] = useState(0);
    const call = useRef<VoiceCall | null>(null);
    const loading = useRef<Promise<VoiceCall> | null>(null);
    const mounted = useRef(true);
    // False after `end`: a start that still loads the call code must not start the call.
    const startWanted = useRef(false);
    const latest = useRef({ ensureConversation, onTurnEnded });

    useEffect(() => {
        latest.current = { ensureConversation, onTurnEnded };
    }, [ensureConversation, onTurnEnded]);

    // The panel closed or the conversation went away: stop the microphone and the session.
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            call.current?.dispose();
            call.current = null;
        };
    }, []);

    const createCall = useCallback(async () => {
        const [{ VoiceCall }, { voiceCallApi }] = await Promise.all([
            import('../voice/voiceCall'),
            import('../api/voiceCallApi'),
        ]);
        return new VoiceCall(voiceCallApi, () => latest.current.ensureConversation(), {
            onState(next, reason) {
                setState(next);
                setEndReason(reason);
            },
            onTurn: setTurn,
            onTurnEnded: ended => latest.current.onTurnEnded(ended),
            onSecondsLeft: setSecondsLeft,
            onProblem: setProblem,
        });
    }, []);

    const start = useCallback(() => {
        // Open the answer audio now, in the click: after the await below, the browser may refuse it.
        const audio = tryOpenPlayerAudio();
        startWanted.current = true;
        async function startCall() {
            // Two quick clicks share one load of the call code and one VoiceCall.
            loading.current ??= createCall();
            const instance = await loading.current;
            if (!mounted.current || !startWanted.current) return closeAudio(audio);
            call.current = instance;
            // The call owns the audio from here: it closes the audio when the call ends.
            await instance.start(audio);
        }
        startCall().catch(() => {
            closeAudio(audio);
            setProblem({ kind: 'unavailable' });
        });
    }, [createCall]);

    const end = useCallback(() => {
        startWanted.current = false;
        call.current?.hangUp();
    }, []);

    return { state, endReason, problem, turn, secondsLeft, start, end };
}
