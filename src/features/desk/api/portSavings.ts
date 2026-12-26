import { compareDecimals } from '../format';
import type { DeskEvent, DeskTrigger } from './deskTypes';
import {
  type PortBaseline, type PortComparisonEvidence, type PortComparisonTerms, samePortTerms, validPortEvidence, validPortTerms,
} from './portComparison';
import { latestPortComparison } from './portReply';
import { utcInstant } from './utcInstant';
import { record, voyageId } from './voyageChecks';

export interface PortSavingsSnapshot {
  trigger_id: string;
  baseline?: PortBaseline | null;
  expires_at: string;
  comparison: PortComparisonEvidence;
}

export interface PortSavingsTrigger {
  id: string;
  kind: 'port_savings';
  config: PortComparisonTerms;
  expires_at: string;
  watch_status: 'active' | 'already_met' | 'expired' | 'fired' | 'inactive';
  enabled: boolean;
  cooldown_seconds: number;
  last_fired_at?: string | null;
  created_at: string;
  updated_at: string;
}

export type StoredTrigger = DeskTrigger | PortSavingsTrigger;

export interface PortSavingsStatus {
  triggers: StoredTrigger[];
  decision?: Pick<PortSavingsTrigger, 'id' | 'watch_status'>;
}

const states = ['active', 'already_met', 'expired', 'fired', 'inactive'];

export function validSavingsDecision(value: unknown, id: string) {
  return value === undefined || (record(value) && value.id === id
    && typeof value.watch_status === 'string' && states.includes(value.watch_status));
}

export interface PortSavingsReceipt {
  trigger: PortSavingsTrigger;
  comparison?: PortComparisonEvidence | null;
}

const validId = (v: unknown): v is string => typeof v === 'string' && voyageId.test(v)
  && v !== '00000000-0000-0000-0000-000000000000';

export function positiveGoal(terms: PortComparisonTerms) {
  const goal = terms.min_net_savings_usd;
  return goal && compareDecimals(goal, '0') === 1 ? goal : null;
}

// Use a single, visible local minute derived from the original book read.
// Retrying after a reload cannot silently extend the buyer's consent.
export function portSavingsDeadline(evidence: PortComparisonEvidence) {
  return Math.floor(Date.parse(evidence.as_of) / 60_000) * 60_000 + 86_400_000;
}

function validTrigger(v: unknown): v is PortSavingsTrigger {
  return record(v) && v.kind === 'port_savings' && validId(v.id) && validPortTerms(v.config)
    && !!positiveGoal(v.config) && v.cooldown_seconds === 60
    && utcInstant(v.expires_at) && utcInstant(v.created_at) && utcInstant(v.updated_at)
    && (v.last_fired_at == null || utcInstant(v.last_fired_at))
    && typeof v.watch_status === 'string' && states.includes(v.watch_status)
    && v.enabled === (v.watch_status === 'active');
}

export function validActiveWatch(v: unknown): v is PortSavingsTrigger {
  return validTrigger(v) && v.watch_status === 'active' && v.last_fired_at == null;
}

export function validSavingsReceipt(value: unknown, id: string, expires: string, terms: PortComparisonTerms):
  value is PortSavingsReceipt {
  if (!record(value) || !validTrigger(value.trigger)) return false;
  const { trigger, comparison } = value;
  if (trigger.id !== id || Date.parse(trigger.expires_at) !== Date.parse(expires) || !samePortTerms(trigger.config, terms)) {
    return false;
  }
  if (trigger.watch_status !== 'already_met') return comparison == null;
  return validPortEvidence(comparison) && samePortTerms(comparison.terms, terms)
    && comparison.result?.meets_target === true && Date.parse(comparison.as_of) < Date.parse(expires);
}

export function validSavingsAlert(card: Record<string, unknown>) {
  const value = card.port_savings;
  return card.trigger_kind === 'port_savings' && validId(card.artifact_id) && card.provenance === 'LIVE'
    && card.recommended_proposal_id == null && card.savings_usd_per_mt == null && card.price_alert == null
    && card.morning_brief == null && card.annual_availability == null && record(value)
    && validId(value.trigger_id) && value.trigger_id !== card.artifact_id && typeof value.expires_at === 'string'
    && utcInstant(value.expires_at) && validPortEvidence(value.comparison) && !!positiveGoal(value.comparison.terms)
    && value.comparison.result?.meets_target === true && Date.parse(value.comparison.as_of) < Date.parse(value.expires_at);
}

/** A one-time alert is offered only for a positive, achievable target. */
export function watchSource(events: readonly DeskEvent[], threadId?: string | null) {
  const card = latestPortComparison(events, threadId);
  if (!card || card.voyage_linked || !positiveGoal(card.comparison.terms)) return;
  const { result } = card.comparison;
  if (result && (result.meets_target || result.max_alternate_ask_usd_per_mt === null)) return;
  return card;
}
