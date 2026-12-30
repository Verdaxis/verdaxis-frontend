import type { PhysicalOfferDraft, PhysicalOfferAlert } from './physicalAlerts';
import type { SpreadMonitorArtifact } from './spreadMonitor';
import type { PortSavingsSnapshot } from './portSavings';
import type { PortComparisonArtifact } from './portComparison';
import type { ScreenContext } from '../voice/screenContext';
import type { HedgedVoyageWatch, OpenBalance, VoyageCheck, VoyageQuote, VoyageReview, VoyageTerms, VoyageWatch } from './voyages';

// Wire types of the Desk v2 routes (`/api/desk/*`).
//
// The Desk keeps the backend's field names and exact decimal strings (for example
// "748.00"). The typed artifacts are the audited source of truth for every price,
// quantity and total, so the client only formats these strings and never converts
// them to floating-point numbers.

export type Provenance = 'LIVE' | 'BENCHMARK' | 'DEMO' | 'CALCULATED';

export type OrderSide = 'BID' | 'ASK';

export type DeskRole = 'BUYER' | 'SUPPLIER';

export type ProposalStatus = 'pending' | 'confirmed' | 'rejected' | 'expired' | 'auto_executed';

export type MandateKind = 'buyer_mandate' | 'supplier_quote_rule';

export type MandateStatus = 'active' | 'paused' | 'revoked' | 'expired';

export interface SliceLevelSummary {
  demo_status: 'REAL_ONLY' | 'MIXED' | 'DEMO_ONLY' | 'EMPTY';
  best_bid_usd_per_mt?: string | null;
  best_ask_usd_per_mt?: string | null;
  best_real_bid_usd_per_mt?: string | null;
  best_real_ask_usd_per_mt?: string | null;
  benchmark_usd_per_mt?: string | null;
  bid_ask_spread_usd_per_mt?: string | null;
  real_bid_ask_spread_usd_per_mt?: string | null;
  best_real_bid_quantity_mt?: string | null;
  best_real_ask_quantity_mt?: string | null;
  total_real_bid_quantity_mt?: string | null;
  total_real_ask_quantity_mt?: string | null;
}

export interface OfferTableRow {
  delivery_point: string;
  price_usd_per_mt: string;
  quantity_mt: string;
  certification_scheme?: string | null;
  provenance: Provenance;
  executable: boolean;
  is_cheapest: boolean;
}

export interface OfferTableArtifact {
  artifact_type: 'offer_table';
  artifact_id: string;
  market_product: string;
  availability_window: string;
  searched_points: string[];
  region_alias_used?: string | null;
  certified_only: boolean;
  rows: OfferTableRow[];
  annual_screen?: {
    as_of: string;
    max_age_minutes: number;
    expires_at: string | null;
  } | null;
}

export interface CompliantCostAssumptions {
  vessel_name?: string | null;
  from_port: string;
  to_port: string;
  reporting_year: number;
  ets_price_eur_per_tonne: string;
  eur_to_usd: string;
  fueleu_target_gco2_mj: string;
}

export interface CompliantCostOption {
  rank: number;
  delivery_point: string;
  fuel_price_usd_per_mt: string;
  ets_cost_usd_per_mt: string;
  fueleu_delta_usd_per_mt: string;
  total_compliant_usd_per_mt: string;
  total_voyage_compliant_usd: string;
  provenance: Provenance;
  executable: boolean;
  reason: string;
  available_quantity_mt?: string | null;
  covers_requested_quantity?: boolean | null;
}

export type ProcurementAction = 'review_bid' | 'review_split' | 'wait';

export interface ProcurementPlan {
  action: ProcurementAction;
  reason: 'full_coverage' | 'lower_cost_split' | 'split_for_coverage' | 'no_eligible_volume'
    | 'insufficient_volume' | 'below_minimum_lot' | 'missing_minimum_lot' | 'split_charges_unknown' | 'narrow_search';
  observed_at: string;
  review_by: string;
  delivery_on: string | null;
  specification: string | null;
  max_quote_age_minutes: number | null;
  allow_split: boolean;
  split_delivery_usd: string | null;
  min_net_savings_usd: string;
  max_split_delivery_for_savings_usd: string | null;
  considered_split_net_savings_usd: string | null;
  can_prepare_bid: boolean;
  searched_points: string[];
  max_covered_mt: string;
  estimated_total_compliant_usd: string | null;
  estimated_total_fuel_usd: string | null;
  limit_usd_per_mt: string | null;
  /** Whole-stem allowance relative to a full-volume quote at the voyage origin. */
  port_comparison?: {
    origin: string;
    origin_total_usd: string;
    break_even_usd?: string | null;
    max_extra_usd: string;
  } | null;
  legs: {
    offer_id: string;
    offer_version: number;
    delivery_point: string;
    size_mt: string;
    ask_usd_per_mt: string;
    estimated_compliant_usd_per_mt: string;
    offer_updated_at: string;
  }[];
}

export interface CompliantCostArtifact {
  artifact_type: 'compliant_cost_ranking';
  artifact_id: string;
  market_product: string;
  availability_window: string;
  quantity_mt: string;
  assumptions: CompliantCostAssumptions;
  options: CompliantCostOption[];
  recommendation?: ProcurementPlan | null;
}

/** A calculated what-if for equal physical and long swap volumes. */
export interface HedgeCheckArtifact {
  artifact_type: 'hedge_check';
  artifact_id: string;
  provenance: 'CALCULATED';
  quantity_mt: string;
  entry_usd_per_mt: string;
  exit_bid_usd_per_mt: string;
  physical_ask_usd_per_mt: string;
  delivery_usd_per_mt: string;
  other_costs_usd_per_mt: string;
  delivered_usd_per_mt: string;
  spread_usd_per_mt: string;
  swap_gain_usd_per_mt: string;
  effective_usd_per_mt: string;
  target_usd_per_mt: string | null;
  /** Earlier hedge checks treated the target as inclusive. */
  target_comparator?: 'lt' | 'lte' | null;
  target_met: boolean | null;
  physical_book?: {
    market_product: string;
    delivery_point: string;
    availability_window: string;
    observed_at: string;
    available_mt: string;
  };
}

export interface SpreadSnapshotArtifact {
  artifact_type: 'spread_snapshot';
  artifact_id: string;
  market_product: string;
  point_a: string;
  window_a: string;
  point_b: string;
  window_b: string;
  slice_a: SliceLevelSummary;
  slice_b: SliceLevelSummary;
  best_bid_diff_usd?: string | null;
  best_ask_diff_usd?: string | null;
  benchmark_diff_usd?: string | null;
  missing_side?: string | null;
}

export interface TradeDigestTrade {
  market_product: string;
  delivery_point: string;
  availability_window: string;
  price_usd_per_mt: string;
  quantity_mt: string;
  value_usd: string;
  traded_at: string;
  is_yours: boolean;
  provenance?: 'LIVE' | 'DEMO';
}

export interface TradeDigestArtifact {
  artifact_type: 'trade_digest';
  artifact_id: string;
  period: string;
  period_start: string;
  period_end: string;
  trade_count: number;
  total_quantity_mt: string;
  total_value_usd?: string | null;
  /** Covers the whole period, including trades outside the displayed page. */
  includes_demo_trades?: boolean;
  trades: TradeDigestTrade[];
}

export interface OrderProposalArtifact {
  artifact_type: 'order_proposal';
  artifact_id: string;
  proposal_id: string;
  side: OrderSide;
  market_product: string;
  delivery_point: string;
  availability_window: string;
  quantity_mt: string;
  limit_price_usd?: string | null;
  total_value_usd?: string | null;
  expires_at?: string | null;
  compliance_profile_label?: string | null;
  status: ProposalStatus | 'unknown';
  order_id?: string | null;
  /** An owned order uses this proposal key. Its terms are not yet verified. */
  order_recovery_required?: boolean;
  /** True when the market has live liquidity that this order can trade against now. */
  executable_market: boolean;
  /**
   * True when the market accepts a real order now, also with an empty book (the
   * order then rests). False for a demo-only market. An older server omits it;
   * the card then uses `executable_market`.
   */
  accepts_orders?: boolean;
  source_text: string;
}

export interface LadderProposalRow {
  proposal_id: string;
  availability_window: string;
  quantity_mt: string;
  limit_price_usd: string;
  value_usd: string;
  status: ProposalStatus | 'unknown';
  order_id?: string | null;
  error_message?: string | null;
  /** From the outcome of a confirm-all; the server does not send it in a row. */
  error_code?: string | null;
}

export interface LadderProposalArtifact {
  artifact_type: 'ladder_proposal';
  artifact_id: string;
  ladder_group_id: string;
  side: OrderSide;
  market_product: string;
  delivery_point: string;
  price_step_usd: string;
  draft_count: number;
  total_quantity_mt: string;
  total_value_usd: string;
  compliance_profile_label?: string | null;
  rows: LadderProposalRow[];
}

export interface ClarificationArtifact {
  artifact_type: 'clarification';
  artifact_id: string;
  question: string;
  options: string[];
}

/** The exact terms used for creation and signing, without request or status metadata. */
export interface MandateTerms {
  kind: MandateKind;
  label: string;
  /** The market of the mandate, when the proposal names one. */
  rules?: MandateRules | null;
  max_order_qty_mt: string;
  max_daily_qty_mt: string;
  max_price_usd?: string | null;
  spread_over_index_usd?: string | null;
  last_look_threshold_mt?: string | null;
  expires_at: string;
}

/** A read-only snapshot. Only the saved artifact ID authorizes a pause request. */
export interface MandatePauseArtifact {
  artifact_type: 'mandate_pause';
  artifact_id: string;
  mandate: DeskMandate;
  resume_at: string | null;
}

export interface MandateProposalArtifact extends MandateTerms {
  artifact_type: 'mandate_proposal';
  artifact_id: string;
  /** Set when the server already stores the proposed mandate. */
  mandate_id?: string | null;
  status: 'proposed' | MandateStatus;
  /** Server revision of a stored mandate, UTC with six fractional digits. */
  updated_at?: string;
}

/** The market and real level observed when the alert fired. */
export interface PriceAlert {
  market_product: string;
  delivery_point: string;
  availability_window: 'SPOT';
  side: OrderSide;
  threshold_usd_per_mt: string;
  price_usd_per_mt: string;
  quantity_mt: string;
}

export interface AlertPriceCheck {
  event_id: string;
  artifact_id: string;
  price_alert: PriceAlert;
  checked_at: string;
  /** No real orders remain on the alert's side when the server returns null. */
  current: {
    price_usd_per_mt: string;
    quantity_mt: string;
    meets_threshold: boolean;
  } | null;
}

export interface AlertSnapshot extends DeskTrigger {
  config: Record<string, string>;
  updated_at: string;
  brief_schedule?: BriefSchedule | null;
}

export interface AlertChangeArtifact {
  artifact_type: 'alert_change';
  artifact_id: string;
  before: AlertSnapshot;
  after: AlertSnapshot;
}

export interface AlertDraftArtifact {
  artifact_type: 'alert_draft';
  artifact_id: string;
  kind: TriggerKind;
  config: Record<string, string>;
  brief_schedule?: BriefSchedule | null;
}

export interface VoyageDeadline {
  objective?: 'physical';
  coverage_required?: true;
  check_in_at?: string;
  check_in_reminder?: 'pending' | 'sent' | 'suppressed';
  check_in_skip_reason?: 'daily_limit' | 'reserved_for_closing' | 'unknown';
  vessel: string;
  port: string;
  cutoff_at: string;
  timezone: string;
  priority: 'urgent' | 'today' | 'paused' | 'passed';
  reminder: 'suppressed' | 'sent' | 'paused' | 'pending' | 'closed';
}

export interface VoyageAttentionArtifact {
  artifact_type: 'voyage_attention';
  artifact_id: string;
  summary: { as_of: string; total: number; items: VoyageDeadline[] };
}

export interface VoyageCoverageArtifact {
  artifact_type: 'voyage_coverage';
  artifact_id: string;
  watch_id: string;
  revision: number;
  coverage_hold_id: string;
  vessel: string;
  port: string;
  quantity_mt: string;
  cutoff_at: string;
  timezone: string;
}

export interface VoyageBalanceArtifact extends Omit<VoyageCoverageArtifact, 'artifact_type'>, OpenBalance {
  artifact_type: 'voyage_balance';
  /** Owner projection of a completed, explicit approval of this artifact. */
  confirmed_revision?: number;
}

export interface VoyageDraftArtifact {
  artifact_type: 'voyage_draft';
  artifact_id: string;
  terms: VoyageTerms;
  saved_watch?: VoyageWatch;
  superseded_watch?: Pick<VoyageWatch, 'watch_id' | 'revision'>;
}

export interface VoyageQuoteArtifact {
  artifact_type: 'voyage_quote';
  artifact_id: string;
  watch: HedgedVoyageWatch;
  quote: VoyageQuote;
  result: VoyageReview;
  previous_check?: VoyageCheck;
}

export type { SpreadMonitorArtifact } from './spreadMonitor';

export interface ProcurementInsightArtifact {
  artifact_type: 'procurement_insight';
  artifact_id: string;
  topic: string;
  observation: string;
  question: string;
}

export interface BookingReminderArtifact {
  artifact_type: 'booking_reminder';
  heads_up_hours?: number;
  artifact_id: string;
  watch_id: string;
  revision: number;
  cutoff_at: string;
  timezone: string;
  vessel: string;
  port: string;
}

export interface MorningBrief {
  pending_proposals: number;
  active_mandates: number;
  mandate_orders_today: number;
  markets: {
    market_product: string;
    delivery_point: string;
    ask_usd_per_mt: string | null;
    bid_usd_per_mt: string | null;
  }[];
}

export interface AnnualAvailability {
  market_product: string;
  delivery_point: string;
  availability_window: string;
  remaining_mt: string;
  recorded_mt: string;
  delivery_months: number;
  period_start: string;
  period_end: string;
  observed_at: string;
  expires_at: string;
}

export interface ProactiveOpportunityArtifact {
  artifact_type: 'proactive_opportunity';
  artifact_id: string;
  trigger_kind: string;
  headline: string;
  summary: string;
  recommended_proposal_id?: string | null;
  savings_usd_per_mt?: string | null;
  price_alert?: PriceAlert | null;
  morning_brief?: MorningBrief | null;
  annual_availability?: AnnualAvailability | null;
  port_savings?: PortSavingsSnapshot | null;
  physical_offer_alert?: PhysicalOfferAlert | null;
  provenance: Provenance;
}

export type ExecutionChannel = 'human_confirm' | 'passkey_confirm' | 'buyer_mandate' | 'supplier_quote_rule';

export interface ExecutionReceiptArtifact {
  artifact_type: 'execution_receipt';
  artifact_id: string;
  order_id: string;
  side: OrderSide;
  market_product: string;
  delivery_point: string;
  availability_window: string;
  quantity_mt: string;
  price_usd_per_mt: string;
  executed_via: ExecutionChannel;
  /** Present on automatic feed receipts that identify the placing rule. */
  mandate_id?: string;
  /** A later verification linked an already existing order. */
  reconciled?: boolean;
}

export type DeskArtifact =
  | OfferTableArtifact
  | PortComparisonArtifact
  | CompliantCostArtifact
  | HedgeCheckArtifact
  | SpreadSnapshotArtifact
  | TradeDigestArtifact
  | OrderProposalArtifact
  | LadderProposalArtifact
  | ClarificationArtifact
  | MandateProposalArtifact
  | MandatePauseArtifact
  | AlertChangeArtifact
  | AlertDraftArtifact
  | VoyageAttentionArtifact
  | PhysicalOfferDraft
  | VoyageCoverageArtifact
  | VoyageBalanceArtifact
  | VoyageDraftArtifact
  | VoyageQuoteArtifact
  | SpreadMonitorArtifact
  | ProcurementInsightArtifact
  | BookingReminderArtifact
  | ProactiveOpportunityArtifact
  | ExecutionReceiptArtifact;

export type DeskArtifactType = DeskArtifact['artifact_type'];

// ---------------------------------------------------------------------------
// REST resources
// ---------------------------------------------------------------------------

export interface DeskCapabilities {
  /** Older servers omit this capability. The manual pilot never monitors prices. */
  watch_mode?: 'off' | 'manual';
  /** The current owner may read a ranked list of their closing bookings. */
  booking_attention?: boolean;
  /** Both boolean values support reading existing physical voyages. Only true enables new saves. */
  physical_voyages?: boolean;
  voyage_balances?: boolean;
  spread_monitoring?: boolean;
  book_monitoring?: boolean;
  /** A visible crossing may supply context for an ordinary typed question. */
  spread_alert_context?: boolean;
  idempotent_thread_creation?: boolean;
  first_thread_guard?: boolean;
  clarification_guard?: boolean;
  /** A typed turn may report the app beside the chat, and its answer may name a page to open. */
  typed_navigation?: boolean;
  enabled: boolean;
  voice_enabled: boolean;
  proactive_enabled: boolean;
  intelligence_enabled?: boolean;
  accumulation_strategies?: boolean;
  paused: boolean;
  pause_reason: string | null;
  role: DeskRole;
  has_passkey: boolean;
  has_push: boolean;
  /** The VAPID public key (base64url) for Web Push; absent when push is not configured. */
  vapid_public_key?: string | null;
  /** True once the server acts on the buying preferences. Absent on a server without them, which counts as off. */
  procurement_enabled?: boolean;
  /** A buyer may reference the latest morning brief in a quantity reply. */
  annual_brief_replies?: boolean;
  /** May create one owner-scoped saving alert from a saved comparison. */
  port_savings?: boolean;
  /** Additionally supports binding this alert to its original saved voyage. */
  port_voyage_savings?: boolean;
  port_comparison_replies?: boolean;
  manage_port_savings?: boolean;
  physical_offer_alerts?: boolean;
  manage_physical_offer_alerts?: boolean;
}

/** Defaults the assistant applies when a request omits them. */
export interface FleetDefaults {
  vessel_name?: string | null;
  default_quantity_mt?: string | null;
  from_port?: string | null;
  to_port?: string | null;
}

export interface BriefSchedule {
  intelligence_enabled?: boolean;
  intelligence_language?: 'zh' | 'en';
  enabled: boolean;
  hour_utc: number;
  minute_utc: number;
}

export interface QuietHours {
  enabled: boolean;
  start_hour_utc: number;
  end_hour_utc: number;
}

export interface DeskProfile {
  role: DeskRole;
  fleet_defaults: FleetDefaults;
  preferred_hubs: string[];
  preferred_products: string[];
  compliance_posture: Record<string, unknown>;
  brief_schedule: BriefSchedule;
  quiet_hours: QuietHours;
  daily_budget_cents: number;
  updated_at?: string | null;
}

export type DeskProfileUpdate = Partial<Pick<
  DeskProfile,
  'fleet_defaults' | 'preferred_hubs' | 'preferred_products' | 'compliance_posture' | 'brief_schedule' | 'quiet_hours'
>>;

export interface SupplyProfileInput {
  label: string;
  market_product: string;
  default_delivery_point: string | null;
  certification_declared: boolean;
  certification_scheme: string;
  specification_standard: string;
  feedstock: string;
  origin: string;
  /** Exact decimal string, for example "12.5". */
  carbon_intensity_gco2_mj: string;
  msds_available: boolean;
}

export interface SupplyProfile extends SupplyProfileInput {
  id: string;
  created_at: string;
  updated_at: string;
}

export type MemoryCategory = 'fleet' | 'preference' | 'constraint' | 'compliance' | 'note';

export interface DeskMemoryItem {
  id: string;
  category: MemoryCategory;
  fact_key: string;
  fact_value: unknown;
  confidence: 'user_stated' | 'inferred';
  created_at: string;
}

export interface DeskThread {
  preview?: string | null;
  /** Only an explicit true opts this chat into recent and before_seq reads. */
  recent_history?: boolean;
  id: string;
  title: string;
  status: 'open' | 'archived';
  created_at: string;
  updated_at: string;
}

export type DeskEventKind =
  | 'user_text'
  | 'user_voice'
  | 'user_forwarded'
  | 'assistant_turn'
  | 'artifact'
  | 'proactive_card'
  | 'system_event';

export type DeskEventMode = 'type' | 'dictate' | 'call' | 'proactive';

export interface DeskEventContent {
  /** Raw assistant text on a fresh or replayed POST. History also supplies text. */
  reply?: string | null;
  text?: string | null;
  attached_untrusted_text?: string | null;
  /** The original option reference, when retained with a typed quick answer. */
  clarification?: DeskTurnInput['clarification'];
  /** Identifies the saved cost ranking on a request to prepare a bid. */
  review_plan_id?: string | null;
  port_comparison_id?: string | null;
  spread_alert_id?: string | null;
  annual_brief_id?: string | null;
  annual_brief_language?: 'en' | 'zh';
  /** The user event answered by this assistant turn, including a completed voice turn. */
  reply_to?: string | null;
  /** Supplied by the calculator for a verified, typed manual spread only.
   * A correction keeps the original quote deadline and identifies its previous answer. */
  hedge_reply_until?: string | null;
  hedge_reprices?: string | null;
  /** Only a complete, verified assistant answer may be used to prepare a bid. */
  guard?: { replaced?: boolean; unverified?: string[] } | null;
  stopped?: string | null;
  /** Final words heard from the caller, stored on a call's assistant event. */
  heard?: string | null;
}

export interface DeskEvent {
  id: string;
  thread_id: string;
  seq: number;
  kind: DeskEventKind;
  mode: DeskEventMode;
  client_turn_id?: string | null;
  /** Projected on a history read for a user message with a recorded attempt. */
  turn_state?: 'running' | 'interrupted' | 'completed' | null;
  content: DeskEventContent;
  artifacts: DeskArtifact[];
  created_at: string;
}

export type DeskTurnMode = 'type' | 'dictate' | 'forwarded';

/** The answer of `POST /api/desk/voice/ticket`: a single-use ticket that admits one voice socket. */
export interface DeskVoiceTicket {
  ticket: string;
  /** RFC 3339 time after which the socket refuses the ticket. */
  expires_at: string;
}

export interface DeskTurnInput {
  text: string;
  mode: DeskTurnMode;
  attached_untrusted_text?: string;
  review_plan_id?: string;
  /** Recheck the buyer’s saved costs against both current books. */
  port_comparison_id?: string;
  /** Owner feed event only. Prices and watch controls stay in the private monitor. */
  spread_alert_id?: string;
  /** Recheck the market in this brief using the buyer's exact typed words. */
  annual_brief_id?: string;
  annual_brief_language?: 'en' | 'zh';
  client_turn_id?: string;
  /** Only accept the first turn while the thread is still empty. */
  expected_seq?: 0;
  /** A short option requires its original question in this turn's context. */
  clarification?: { event_id: string; artifact_id: string; option_index: number };
  /** Sent only from the side drawer, where Vela can open a page. */
  screen?: { selection: ScreenContext };
}

/** Original matched fuel only. Pending trades, delivery adjustments and payments are separate. */
export interface BidExecution {
  order_id: string;
  order_status: 'OPEN' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELLED' | 'EXPIRED';
  order_version: number;
  as_of: string;
  trade_count: number;
  matched_quantity_mt: string;
  pending_quantity_mt: string;
  remaining_quantity_mt: string;
  matched_value_usd: string;
  average_price_usd_per_mt: string | null;
  below_limit_usd: string | null;
}

export interface DeskProposal {
  id: string;
  /** Missing on older list responses, null on automatic reservations. */
  event_id?: string | null;
  thread_id: string;
  kind: 'single_order' | 'order_ladder' | 'mandate_change';
  ladder_group_id?: string | null;
  ladder_row_index?: number | null;
  side: OrderSide;
  market_product: string;
  delivery_point: string;
  availability_window: string;
  quantity_mt: string;
  limit_price_usd?: string | null;
  total_value_usd?: string | null;
  expires_at?: string | null;
  compliance_profile_id?: string | null;
  compliance_profile_label?: string | null;
  source_text?: string;
  terms_digest: string;
  status: ProposalStatus;
  /** Available only on a fresh detail read of an eligible single buyer order. */
  execution?: BidExecution;
  order_id?: string | null;
  order_recovery_required?: boolean;
  created_at: string;
  /** True when the market has live liquidity that this order can trade against now. */
  executable_market?: boolean;
  /**
   * True when the market accepts a real order now, also with an empty book
   * (the order then rests). False for a demo-only market. When the server
   * omits both flags, a single draft needs a market check before review.
   */
  accepts_orders?: boolean;
}

export interface DeskTurnResult {
  user_event: DeskEvent;
  assistant_event: DeskEvent;
  artifacts: DeskArtifact[];
  proposals: DeskProposal[];
  /** True when a repeated `client_turn_id` returned the stored turn. */
  replayed: boolean;
  /** The page that the user asked for. Check it with `parseScreenView`. A stored turn has none. */
  screen_view?: unknown;
}

/** A WebAuthn assertion, every binary field base64url-encoded. */
export interface WebAuthnAssertion {
  challenge_id: string;
  credential_id: string;
  client_data_json: string;
  authenticator_data: string;
  signature: string;
  user_handle: string | null;
}

export interface ConfirmProposalInput {
  /** Verify an existing order only. Never place an order or retry without this digest. */
  reconcile_terms_digest?: string;
  webauthn_assertion?: WebAuthnAssertion;
}

/** The order a confirmation placed; `status` is null when the order row is gone. */
export interface ConfirmedOrder {
  id: string;
  status: string | null;
}

export interface ConfirmProposalResult {
  proposal: DeskProposal;
  order: ConfirmedOrder | null;
  receipt: ExecutionReceiptArtifact | null;
}

export interface DiscardProposalResult {
  proposal: DeskProposal;
}

/** One row of a confirm-all: `failed` leaves the proposal pending with an error. */
export interface LadderRowOutcome {
  proposal_id: string;
  status: 'confirmed' | 'failed';
  order_id?: string | null;
  error_code?: string | null;
  error_message?: string | null;
}

export interface LadderConfirmResult {
  ladder_group_id: string;
  confirmed_count: number;
  failed_count: number;
  rows: LadderRowOutcome[];
  /** The ladder card as it is after the confirm-all. */
  artifact: LadderProposalArtifact;
}

export type AccumulationStrategy = {
  target_mt: string;
  participation_pct: string;
  pacing: 'even' | 'accelerating';
};

/** The market that a mandate or quote rule applies to, kept in its `rules`. */
export type MandateRules = {
  accumulation?: AccumulationStrategy;
  market_product?: string | null;
  delivery_point?: string | null;
};

export interface DeskMandate extends MandateTerms {
  committed_qty_mt?: string;
  resume_at?: string | null;
  id: string;
  rules: MandateRules;
  status: MandateStatus;
  created_at: string;
  updated_at?: string;
}

export interface DeskMandateInput extends MandateTerms {
  rules: MandateRules;
  /** Idempotency key for creation. A passkey signs the separate terms digest. */
  client_request_id: string;
  webauthn_assertion?: WebAuthnAssertion;
}

/** A pause, a resume or an activation of a stored mandate. */
export type DeskMandateStatusUpdate =
  | { status: 'paused'; expected_updated_at?: string }
  | { status: 'active'; expected_updated_at: string; webauthn_assertion?: WebAuthnAssertion };

export type TriggerKind =
  | 'price_below'
  | 'price_above'
  | 'compliant_savings'
  | 'bid_demand'
  | 'match_approval'
  | 'morning_brief';

export interface DeskTrigger {
  id: string;
  kind: TriggerKind;
  config: Record<string, unknown>;
  enabled: boolean;
  cooldown_seconds: number;
  last_fired_at?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface DeskTriggerInput {
  kind: TriggerKind;
  config: Record<string, unknown>;
  enabled?: boolean;
  cooldown_seconds?: number;
}

export type DeskTriggerUpdate = Partial<Omit<DeskTriggerInput, 'kind'>>;

export interface DeskFeedPage {
  items: DeskEvent[];
  next_cursor: string | null;
}

/** One message of the live feed stream (`GET /api/desk/feed/stream`). */
export type DeskFeedStreamMessage =
  | { type: 'proactive_card'; event: DeskEvent }
  | { type: 'spread_unavailable' | 'spread_changed'; watch_id: string }
  | { type: 'execution_receipt'; event: DeskEvent }
  | { type: 'proposal_updated'; proposal: DeskProposal };

export interface DeskPushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
}

export interface DeskPushSubscription {
  /** Returned by servers that bind alerts to one registration on this browser. */
  subscription_binding?: string;
  id: string;
  endpoint: string;
  created_at: string;
}

export interface DeskPasskeyCredential {
  id: string;
  label: string;
  created_at: string;
  last_used_at?: string | null;
}

/**
 * The step-up purposes that `desk_webauthn_challenges.purpose` allows. A
 * passkey removal uses `register` with the target `revoke-credential:<id>`.
 */
export type WebAuthnPurpose =
  | 'register'
  | 'confirm_proposal'
  | 'confirm_ladder'
  | 'activate_mandate'
  | 'withdraw_order';

/** The server's challenge plus the browser options in their JSON form. */
export interface WebAuthnRegistrationStart {
  challenge_id: string;
  options: PasskeyCreationOptionsJSON;
}

export interface WebAuthnStepUpStart {
  challenge_id: string;
  options: PasskeyRequestOptionsJSON;
}

export interface WebAuthnRegistrationCredential {
  credential_id: string;
  client_data_json: string;
  attestation_object: string;
  transports: string[];
}

export interface WebAuthnRegistrationFinish {
  challenge_id: string;
  label: string;
  credential: WebAuthnRegistrationCredential;
}

/** JSON form of `PublicKeyCredentialCreationOptions`, binary fields base64url. */
export interface PasskeyCreationOptionsJSON {
  challenge: string;
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>;
  timeout?: number;
  excludeCredentials?: Array<{ id: string; type: 'public-key'; transports?: string[] }>;
  authenticatorSelection?: {
    authenticatorAttachment?: 'platform' | 'cross-platform';
    residentKey?: 'discouraged' | 'preferred' | 'required';
    userVerification?: 'discouraged' | 'preferred' | 'required';
  };
  attestation?: 'none' | 'indirect' | 'direct' | 'enterprise';
}

/** JSON form of `PublicKeyCredentialRequestOptions`, binary fields base64url. */
export interface PasskeyRequestOptionsJSON {
  challenge: string;
  rpId?: string;
  timeout?: number;
  allowCredentials?: Array<{ id: string; type: 'public-key'; transports?: string[] }>;
  userVerification?: 'discouraged' | 'preferred' | 'required';
}
