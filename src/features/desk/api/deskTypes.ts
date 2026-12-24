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
  status: ProposalStatus;
  order_id?: string | null;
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
  status: ProposalStatus;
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

export interface MandateProposalArtifact {
  artifact_type: 'mandate_proposal';
  artifact_id: string;
  /** Set when the server already stores the proposed mandate. */
  mandate_id?: string | null;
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
  status: 'proposed' | MandateStatus;
}

export interface ProactiveOpportunityArtifact {
  artifact_type: 'proactive_opportunity';
  artifact_id: string;
  trigger_kind: string;
  headline: string;
  summary: string;
  recommended_proposal_id?: string | null;
  savings_usd_per_mt?: string | null;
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
}

export type DeskArtifact =
  | OfferTableArtifact
  | CompliantCostArtifact
  | SpreadSnapshotArtifact
  | TradeDigestArtifact
  | OrderProposalArtifact
  | LadderProposalArtifact
  | ClarificationArtifact
  | MandateProposalArtifact
  | ProactiveOpportunityArtifact
  | ExecutionReceiptArtifact;

export type DeskArtifactType = DeskArtifact['artifact_type'];

// ---------------------------------------------------------------------------
// REST resources
// ---------------------------------------------------------------------------

export interface DeskCapabilities {
  enabled: boolean;
  voice_enabled: boolean;
  proactive_enabled: boolean;
  paused: boolean;
  pause_reason: string | null;
  role: DeskRole;
  has_passkey: boolean;
  has_push: boolean;
  /** The VAPID public key (base64url) for Web Push; absent when push is not configured. */
  vapid_public_key?: string | null;
  /** True once the server acts on the buying preferences. Absent on a server without them, which counts as off. */
  procurement_enabled?: boolean;
}

/** Defaults the assistant applies when a request omits them. */
export interface FleetDefaults {
  vessel_name?: string | null;
  default_quantity_mt?: string | null;
  from_port?: string | null;
  to_port?: string | null;
}

export interface BriefSchedule {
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
  text?: string | null;
  attached_untrusted_text?: string | null;
}

export interface DeskEvent {
  id: string;
  thread_id: string;
  seq: number;
  kind: DeskEventKind;
  mode: DeskEventMode;
  client_turn_id?: string | null;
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
  client_turn_id?: string;
}

export interface DeskProposal {
  id: string;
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
  expires_at?: string | null;
  compliance_profile_id?: string | null;
  terms_digest: string;
  status: ProposalStatus;
  order_id?: string | null;
  created_at: string;
  /** True when the market has live liquidity that this order can trade against now. */
  executable_market?: boolean;
  /**
   * True when the market accepts a real order now, also with an empty book
   * (the order then rests). False for a demo-only market. When the server
   * omits both flags, the client treats the market as not taking orders.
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

/** The market that a mandate or quote rule applies to, kept in its `rules`. */
export interface MandateRules {
  market_product?: string | null;
  delivery_point?: string | null;
}

export interface DeskMandate {
  id: string;
  kind: MandateKind;
  label: string;
  rules: MandateRules;
  max_order_qty_mt: string;
  max_daily_qty_mt: string;
  max_price_usd?: string | null;
  spread_over_index_usd?: string | null;
  last_look_threshold_mt?: string | null;
  expires_at: string;
  status: MandateStatus;
  created_at: string;
}

export interface DeskMandateInput {
  kind: MandateKind;
  label: string;
  rules: MandateRules;
  max_order_qty_mt: string;
  max_daily_qty_mt: string;
  max_price_usd?: string | null;
  spread_over_index_usd?: string | null;
  last_look_threshold_mt?: string | null;
  expires_at: string;
  /**
   * A client-generated UUID. The passkey step-up of the activation is bound to
   * it, and the server uses it to drop a repeated create.
   */
  client_request_id: string;
  webauthn_assertion?: WebAuthnAssertion;
}

/** A pause, a resume or an activation of a stored mandate. */
export interface DeskMandateStatusUpdate {
  status: 'active' | 'paused';
  /** Required for `active` when the user has a passkey. */
  webauthn_assertion?: WebAuthnAssertion;
}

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
  | { type: 'execution_receipt'; event: DeskEvent }
  | { type: 'proposal_updated'; proposal: DeskProposal };

export interface DeskPushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
}

export interface DeskPushSubscription {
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
