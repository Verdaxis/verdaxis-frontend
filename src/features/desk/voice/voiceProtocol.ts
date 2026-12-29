// Wire contract of the Desk voice socket (`GET /api/desk/voice/ws`).
//
// Binary frames carry 16-bit signed little-endian mono PCM: 16 kHz from the
// client, 24 kHz from the server. JSON frames carry control and results.

import type { ScreenContext } from './screenContext';
import { isValidDeskArtifact } from '../api/artifactValidation';
import type { DeskArtifact } from '../api/deskTypes';
import { parseScreenView, type ScreenView } from './screenView';

export type VoiceMode = 'call' | 'dictate';

export type ServerVoiceState = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'ended';

export type ClientVoiceFrame =
  | { type: 'screen_context'; selection: ScreenContext }
  | { type: 'end_turn' }
  | { type: 'hangup' }
  | { type: 'set_mode'; mode: VoiceMode };

/**
 * An interim frame previews the current utterance. Its final frame replaces
 * that preview. A long checked answer can span several final frames.
 */
export type ServerVoiceFrame =
  | { type: 'screen_ready' }
  | { type: 'state'; state: ServerVoiceState }
  | { type: 'transcript_in'; text: string; final: boolean }
  | { type: 'transcript_out'; text: string; final: boolean }
  | { type: 'artifact'; artifact: DeskArtifact }
  /** `requested` is true when the user asked for the view, false when it follows a market lookup. */
  | { type: 'show_view'; view: ScreenView; requested: boolean }
  | { type: 'barge_in' }
  | { type: 'error'; code: string; message: string };

/** A new question replaces the old answer on screen and in the audio queue. */
export function interruptsAnswer(frame: ServerVoiceFrame): boolean {
  return frame.type === 'barge_in'
    || (frame.type === 'transcript_in' && frame.text.trim() !== '')
    || (frame.type === 'state' && frame.state === 'thinking');
}

const SERVER_STATES: readonly ServerVoiceState[] = ['connecting', 'listening', 'thinking', 'speaking', 'ended'];

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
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
    case 'screen_ready':
      return { type: 'screen_ready' };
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
      return isValidDeskArtifact(frame.artifact) ? { type: 'artifact', artifact: frame.artifact } : null;
    case 'show_view': {
      const view = parseScreenView(frame.view);
      return view ? { type: 'show_view', view, requested: frame.requested === true } : null;
    }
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
  /**
   * A single-use ticket from `POST /api/desk/voice/ticket` for this thread and
   * mode; a browser socket cannot send a header. The socket refuses a stream token.
   */
  ticket: string;
  /** True when this client can show app views beside the call. An older server ignores it. */
  screen?: boolean;
}

/** The socket URL of a voice session: the API base with `ws:` or `wss:` in place of `http:` or `https:`. */
export function voiceSocketUrl({ apiBase, pageUrl, threadId, mode, ticket, screen }: VoiceSocketUrlInput): string {
  const base = apiBase.replace(/\/+$/, '');
  const url = new URL(`${base}/desk/voice/ws`, pageUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('thread_id', threadId);
  url.searchParams.set('mode', mode);
  url.searchParams.set('ticket', ticket);
  if (screen) url.searchParams.set('screen', '1');
  return url.toString();
}
