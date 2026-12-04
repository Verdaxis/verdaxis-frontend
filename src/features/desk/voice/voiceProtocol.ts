// Wire contract of the Desk voice socket (`GET /api/desk/voice/ws`).
//
// Binary frames carry 16-bit signed little-endian mono PCM: 16 kHz from the
// client, 24 kHz from the server. JSON frames carry control and results.

import type { DeskArtifact } from '../api/deskTypes';

export type VoiceMode = 'call' | 'dictate';

export type ServerVoiceState = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'ended';

export type ClientVoiceFrame =
  | { type: 'end_turn' }
  | { type: 'hangup' }
  | { type: 'set_mode'; mode: VoiceMode };

/**
 * A transcript frame carries the whole current utterance so far. A later frame
 * of the same utterance replaces it; `final` closes the utterance.
 */
export type ServerVoiceFrame =
  | { type: 'state'; state: ServerVoiceState }
  | { type: 'transcript_in'; text: string; final: boolean }
  | { type: 'transcript_out'; text: string; final: boolean }
  | { type: 'artifact'; artifact: DeskArtifact }
  | { type: 'barge_in' }
  | { type: 'error'; code: string; message: string };

const SERVER_STATES: readonly ServerVoiceState[] = ['connecting', 'listening', 'thinking', 'speaking', 'ended'];

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const isArtifact = (value: unknown): value is DeskArtifact => (
  isRecord(value) && typeof value.artifact_type === 'string' && typeof value.artifact_id === 'string'
);

/** Reads one JSON frame from the server. A frame of unknown or malformed shape gives `null`. */
export function parseServerFrame(raw: string): ServerVoiceFrame | null {
  let frame: unknown;
  try {
    frame = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(frame)) return null;
  switch (frame.type) {
    case 'state':
      return SERVER_STATES.includes(frame.state as ServerVoiceState)
        ? { type: 'state', state: frame.state as ServerVoiceState }
        : null;
    case 'transcript_in':
    case 'transcript_out':
      return typeof frame.text === 'string'
        ? { type: frame.type, text: frame.text, final: frame.final === true }
        : null;
    case 'artifact':
      return isArtifact(frame.artifact) ? { type: 'artifact', artifact: frame.artifact } : null;
    case 'barge_in':
      return { type: 'barge_in' };
    case 'error':
      return {
        type: 'error',
        code: typeof frame.code === 'string' ? frame.code : 'VOICE_ERROR',
        message: typeof frame.message === 'string' ? frame.message : '',
      };
    default:
      return null;
  }
}

interface VoiceSocketUrlInput {
  /** The API base URL, absolute (`https://api.example/api`) or same-origin (`/api`). */
  apiBase: string;
  /** The page URL that a same-origin API base resolves against. */
  pageUrl: string;
  threadId: string;
  mode: VoiceMode;
  /** A short-lived token from `/api/auth/stream-token`; a browser socket cannot send a header. */
  streamToken: string;
}

/** The socket URL of a voice session: the API base with `ws:` or `wss:` in place of `http:` or `https:`. */
export function voiceSocketUrl({ apiBase, pageUrl, threadId, mode, streamToken }: VoiceSocketUrlInput): string {
  const base = apiBase.replace(/\/+$/, '');
  const url = new URL(`${base}/desk/voice/ws`, pageUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('thread_id', threadId);
  url.searchParams.set('mode', mode);
  url.searchParams.set('stream_token', streamToken);
  return url.toString();
}
