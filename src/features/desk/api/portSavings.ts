import { compareDecimals } from '../format';
import type { DeskEvent } from './deskTypes';
import { instant } from './marketAsk';
import {
  type PortBaseline, type PortComparisonArtifact, type PortComparisonEvidence, type PortComparisonTerms, type PortVoyage,
  samePortTerms, samePortVoyage, validPortEvidence, validPortTerms, validPortVoyage,
} from './portComparison';
import { latestPortComparison } from './portReply';
import { utcInstant } from './utcInstant';
import { record } from './voyageChecks';
import { type OneTimeAlert, validOneTimeAlert, validId } from './oneTimeAlerts';

export interface PortSavingsSnapshot {
  trigger_id: string;
  voyage?: PortVoyage;
  baseline?: PortBaseline | null;
  expires_at: string;
  comparison: PortComparisonEvidence;
}

export interface PortSavingsTrigger extends OneTimeAlert {
  kind: 'port_savings';
  config: PortComparisonTerms;
  voyage?: PortVoyage;
}

export interface PortSavingsReceipt {
  trigger: PortSavingsTrigger;
  comparison?: PortComparisonEvidence | null;
}

export function positiveGoal(terms: PortComparisonTerms) {
  const goal = terms.min_net_savings_usd;
  return goal && compareDecimals(goal, '0') === 1 ? goal : null;
}

// Use a single, visible local minute derived from the original book read.
// Retrying after a reload cannot silently extend the buyer's consent.
export function portSavingsDeadline(evidence: PortComparisonEvidence, voyage?: PortVoyage) {
  const end = Date.parse(evidence.as_of) + 86_400_000;
  return Math.floor((voyage ? Math.min(end, Date.parse(voyage.cutoff_at)) : end) / 60_000) * 60_000;
}

/** Reject partially upgraded named sources even if the API is called
 * directly. A standalone request has neither part of the binding. */
export function validSavingsBinding(card: PortComparisonArtifact) {
  return card.voyage_linked === true ? validPortVoyage(card.voyage) : card.voyage === undefined;
}

function withinVoyage(raw: unknown, expiry: unknown) {
  if (raw === undefined) return true;
  const end = instant(expiry);
  return validPortVoyage(raw) && end != null && end <= instant(raw.cutoff_at)!;
}

function validTrigger(v: unknown): v is PortSavingsTrigger {
  return record(v) && v.kind === 'port_savings' && validOneTimeAlert(v) && validPortTerms(v.config)
    && withinVoyage(v.voyage, v.expires_at)
    && !!positiveGoal(v.config);
}

export function validActiveWatch(v: unknown): v is PortSavingsTrigger {
  return validTrigger(v) && v.watch_status === 'active' && v.last_fired_at == null;
}

export function validSavingsReceipt(value: unknown, id: string, expires: string, terms: PortComparisonTerms, voyage?: PortVoyage):
  value is PortSavingsReceipt {
  if (!record(value) || !validTrigger(value.trigger)) return false;
  const { trigger, comparison } = value;
  if (trigger.id !== id || instant(trigger.expires_at) !== instant(expires) || !samePortTerms(trigger.config, terms)
    || !samePortVoyage(trigger.voyage, voyage)) {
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
    && withinVoyage(value.voyage, value.expires_at)
    && utcInstant(value.expires_at) && validPortEvidence(value.comparison) && !!positiveGoal(value.comparison.terms)
    && value.comparison.result?.meets_target === true && Date.parse(value.comparison.as_of) < Date.parse(value.expires_at);
}

/** A one-time alert is offered only for a positive, achievable target. */
export function watchSource(events: readonly DeskEvent[], threadId?: string | null, allowVoyage = false) {
  const card = latestPortComparison(events, threadId);
  if (!card || !positiveGoal(card.comparison.terms)) return;
  if (!validSavingsBinding(card) || (card.voyage_linked && !allowVoyage)) return;
  const { result } = card.comparison;
  if (result && (result.meets_target || result.max_alternate_ask_usd_per_mt === null)) return;
  return card;
}
