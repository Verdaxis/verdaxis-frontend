// Wire contract of the Desk voice socket (`GET /api/desk/voice/ws`).
//
// Binary frames carry 16-bit signed little-endian mono PCM: 16 kHz from the
// client, 24 kHz from the server. JSON frames carry control and results.

import type { DeskArtifact, DeskArtifactType } from '../api/deskTypes';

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

const isString = (value: unknown): value is string => typeof value === 'string';

const isStringList = (value: unknown): boolean => Array.isArray(value) && value.every(isString);

/** True when `value` is a list of objects that each have a string at every one of `keys`. */
const isRecordList = (value: unknown, keys: readonly string[]): boolean => (
  Array.isArray(value) && value.every((entry) => isRecord(entry) && keys.every((key) => isString(entry[key])))
);

// The string fields of each list entry that a card renders, formats as a decimal or uses as a key.
const OFFER_ROW_KEYS = ['delivery_point', 'price_usd_per_mt', 'quantity_mt'] as const;
const COST_OPTION_KEYS = [
  'delivery_point',
  'fuel_price_usd_per_mt',
  'ets_cost_usd_per_mt',
  'fueleu_delta_usd_per_mt',
  'total_compliant_usd_per_mt',
  'total_voyage_compliant_usd',
] as const;
const TRADE_KEYS = ['delivery_point', 'price_usd_per_mt', 'quantity_mt', 'value_usd'] as const;
const LADDER_ROW_KEYS = [
  'proposal_id',
  'availability_window',
  'quantity_mt',
  'limit_price_usd',
  'value_usd',
  'status',
] as const;

/**
 * The parts of each artifact type that its card reads without a check: lists
 * that it maps and the fields of their entries, objects that it opens and IDs
 * that its actions send. A frame without them would crash the card, so the
 * client drops it. A type that this client does not know passes; the renderer
 * shows nothing for it.
 */
const ARTIFACT_SHAPE_CHECKS: Record<DeskArtifactType, (artifact: Record<string, unknown>) => boolean> = {
  offer_table: (artifact) => isRecordList(artifact.rows, OFFER_ROW_KEYS) && isStringList(artifact.searched_points),
  compliant_cost_ranking: (artifact) => (
    isRecordList(artifact.options, COST_OPTION_KEYS) && isRecord(artifact.assumptions)
  ),
  spread_snapshot: (artifact) => isRecord(artifact.slice_a) && isRecord(artifact.slice_b),
  trade_digest: (artifact) => isRecordList(artifact.trades, TRADE_KEYS),
  order_proposal: (artifact) => isString(artifact.proposal_id),
  ladder_proposal: (artifact) => isString(artifact.ladder_group_id) && isRecordList(artifact.rows, LADDER_ROW_KEYS),
  clarification: (artifact) => isString(artifact.question) && isStringList(artifact.options),
  mandate_proposal: (artifact) => isString(artifact.kind) && isString(artifact.label),
  proactive_opportunity: (artifact) => isString(artifact.headline) && isString(artifact.summary),
  execution_receipt: (artifact) => isString(artifact.order_id),
};

const isKnownArtifactType = (type: string): type is DeskArtifactType => (
  Object.prototype.hasOwnProperty.call(ARTIFACT_SHAPE_CHECKS, type)
);

const isArtifact = (value: unknown): value is DeskArtifact => {
  if (!isRecord(value) || !isString(value.artifact_type) || !isString(value.artifact_id)) return false;
  if (!isKnownArtifactType(value.artifact_type)) return true;
  return ARTIFACT_SHAPE_CHECKS[value.artifact_type](value);
};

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
