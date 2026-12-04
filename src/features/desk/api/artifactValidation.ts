// The shape check of a Desk artifact from the server.
//
// A card reads some parts of its artifact without a check: lists that it maps
// and the fields of their entries, objects that it opens and IDs that its
// actions send. An artifact without them would crash the card, so the client
// drops it before it reaches state.

import type { DeskArtifact, DeskArtifactType } from './deskTypes';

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

/**
 * True when `value` is an artifact that a Desk card can render without a
 * crash. Every path that brings artifacts into the app (the voice socket and
 * the live feed) checks each one with this.
 */
export const isValidDeskArtifact = (value: unknown): value is DeskArtifact => {
  if (!isRecord(value) || !isString(value.artifact_type) || !isString(value.artifact_id)) return false;
  if (!isKnownArtifactType(value.artifact_type)) return true;
  return ARTIFACT_SHAPE_CHECKS[value.artifact_type](value);
};
