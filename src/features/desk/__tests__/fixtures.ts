import { vi } from 'vitest';
import type { DeskActions } from '../components/DeskActionsContext';
import { createLadderStatusStore } from '../ladderStatus';
import type {
  ClarificationArtifact,
  CompliantCostArtifact,
  DeskCapabilities,
  DeskEvent,
  DeskMandate,
  ExecutionReceiptArtifact,
  LadderProposalArtifact,
  MandateProposalArtifact,
  OfferTableArtifact,
  OrderProposalArtifact,
  SpreadSnapshotArtifact,
} from '../api/deskTypes';

export const capabilities = (overrides: Partial<DeskCapabilities> = {}): DeskCapabilities => ({
  enabled: true,
  voice_enabled: false,
  proactive_enabled: false,
  paused: false,
  pause_reason: null,
  role: 'BUYER',
  has_passkey: false,
  has_push: false,
  ...overrides,
});

export const offerTable = (): OfferTableArtifact => ({
  artifact_type: 'offer_table',
  artifact_id: 'offer-1',
  market_product: 'B30',
  availability_window: '2027-01',
  searched_points: ['Rotterdam', 'Antwerp', 'Amsterdam'],
  region_alias_used: 'ARA',
  certified_only: true,
  rows: [
    {
      delivery_point: 'Rotterdam',
      price_usd_per_mt: '748.00',
      quantity_mt: '1500',
      certification_scheme: 'ISCC EU',
      provenance: 'LIVE',
      executable: true,
      is_cheapest: true,
    },
    {
      delivery_point: 'Antwerp',
      price_usd_per_mt: '751.25',
      quantity_mt: '500',
      certification_scheme: null,
      provenance: 'BENCHMARK',
      executable: false,
      is_cheapest: false,
    },
    {
      delivery_point: 'Amsterdam',
      price_usd_per_mt: '760.10',
      quantity_mt: '12000.5',
      certification_scheme: 'ISCC EU',
      provenance: 'DEMO',
      executable: false,
      is_cheapest: false,
    },
  ],
});

export const orderProposal = (overrides: Partial<OrderProposalArtifact> = {}): OrderProposalArtifact => ({
  artifact_type: 'order_proposal',
  artifact_id: 'artifact-proposal-1',
  proposal_id: 'proposal-1',
  side: 'BID',
  market_product: 'B30',
  delivery_point: 'Singapore',
  availability_window: '2027-02',
  quantity_mt: '2500',
  limit_price_usd: '748.00',
  total_value_usd: '1870000.00',
  expires_at: null,
  compliance_profile_label: null,
  status: 'pending',
  order_id: null,
  executable_market: true,
  source_text: 'Bid 2500 MT B30 Singapore Feb at 748',
  ...overrides,
});

export const ladderProposal = (): LadderProposalArtifact => ({
  artifact_type: 'ladder_proposal',
  artifact_id: 'artifact-ladder-1',
  ladder_group_id: 'ladder-1',
  side: 'ASK',
  market_product: 'UCOME_B100',
  delivery_point: 'Singapore',
  price_step_usd: '2.50',
  draft_count: 3,
  total_quantity_mt: '3000',
  total_value_usd: '3307500.00',
  compliance_profile_label: 'ISCC UCOME Malaysia',
  rows: ['2027-01', '2027-02', '2027-03'].map((window, index) => ({
    proposal_id: `ladder-row-${index + 1}`,
    availability_window: window,
    quantity_mt: '1000',
    limit_price_usd: ['1100.00', '1102.50', '1105.00'][index],
    value_usd: ['1100000.00', '1102500.00', '1105000.00'][index],
    status: 'pending' as const,
    order_id: null,
    error_message: null,
  })),
});

export const clarification = (): ClarificationArtifact => ({
  artifact_type: 'clarification',
  artifact_id: 'clarify-1',
  question: 'Which delivery window do you mean?',
  options: ['January 2027', 'February 2027'],
});

export const spreadSnapshot = (): SpreadSnapshotArtifact => ({
  artifact_type: 'spread_snapshot',
  artifact_id: 'spread-1',
  market_product: 'B30',
  point_a: 'Singapore',
  window_a: '2027-01',
  point_b: 'Rotterdam',
  window_b: '2027-01',
  slice_a: {
    demo_status: 'REAL_ONLY',
    best_bid_usd_per_mt: '740.00',
    best_ask_usd_per_mt: '748.00',
    best_real_bid_usd_per_mt: '740.00',
    best_real_ask_usd_per_mt: '748.00',
    benchmark_usd_per_mt: '745.10',
    bid_ask_spread_usd_per_mt: '8.00',
  },
  slice_b: {
    demo_status: 'MIXED',
    best_bid_usd_per_mt: '731.50',
    best_ask_usd_per_mt: null,
    best_real_bid_usd_per_mt: '731.50',
    best_real_ask_usd_per_mt: null,
    benchmark_usd_per_mt: '742.00',
    bid_ask_spread_usd_per_mt: null,
  },
  best_bid_diff_usd: '-8.50',
  best_ask_diff_usd: null,
  benchmark_diff_usd: '-3.10',
  missing_side: 'b.best_ask',
});

export const compliantCost = (): CompliantCostArtifact => ({
  artifact_type: 'compliant_cost_ranking',
  artifact_id: 'cost-1',
  market_product: 'B30',
  availability_window: '2027-01',
  quantity_mt: '2000',
  assumptions: {
    vessel_name: 'MV Example',
    from_port: 'Singapore',
    to_port: 'Rotterdam',
    reporting_year: 2027,
    ets_price_eur_per_tonne: '70.00',
    eur_to_usd: '1.08',
    fueleu_target_gco2_mj: '89.3368',
  },
  options: [
    {
      rank: 1,
      delivery_point: 'Singapore',
      fuel_price_usd_per_mt: '748.00',
      ets_cost_usd_per_mt: '12.40',
      fueleu_delta_usd_per_mt: '-5.10',
      total_compliant_usd_per_mt: '755.30',
      total_voyage_compliant_usd: '1510600.00',
      provenance: 'CALCULATED',
      executable: true,
      reason: 'Lowest total after compliance',
    },
  ],
});

export const buyerRecommendation = (past = false): CompliantCostArtifact => {
  const partial = compliantCost();
  const now = Date.now();
  return {
    ...partial,
    market_product: 'BIO_METHANOL',
    options: [{ ...partial.options[0], available_quantity_mt: '300', covers_requested_quantity: false }],
    recommendation: {
      action: 'review_bid',
      reason: 'full_coverage',
      observed_at: new Date(now - 10_000).toISOString(),
      review_by: new Date(now + (past ? -1000 : 120_000)).toISOString(),
      delivery_on: null, specification: null, max_quote_age_minutes: null,
      allow_split: false, split_delivery_usd: null, min_net_savings_usd: '0.00',
      max_split_delivery_for_savings_usd: null, considered_split_net_savings_usd: null,
      can_prepare_bid: true, searched_points: ['Singapore'],
      max_covered_mt: '2000', estimated_total_compliant_usd: '1510000.00',
      estimated_total_fuel_usd: '1550000.00', limit_usd_per_mt: '775.00',
      legs: [{ offer_id: '4e378bfb-43af-4ae9-bfec-a0e66e4edb27', offer_version: 2, delivery_point: 'Singapore',
        size_mt: '2000', ask_usd_per_mt: '775.00', estimated_compliant_usd_per_mt: '755.00',
        offer_updated_at: new Date(now - 20_000).toISOString() }],
    },
  };
};

/** Desk actions whose order calls resolve with the given status. */
export const deskActions = (overrides: Partial<DeskActions> = {}): DeskActions => ({
  activationKind: 'buyer_mandate',
  sendText: vi.fn(async () => true),
  confirmProposal: vi.fn(async (id: string) => ({
    proposal: { ...proposalRow(id), status: 'confirmed' as const, order_id: 'order-9' },
    order: { id: 'order-9', status: 'OPEN' },
    receipt: null,
  })),
  discardProposal: vi.fn(async (id: string) => ({ proposal: { ...proposalRow(id), status: 'rejected' as const } })),
  confirmLadder: vi.fn(async (ladderGroupId: string) => ({
    ladder_group_id: ladderGroupId,
    confirmed_count: 0,
    failed_count: 0,
    rows: [],
    artifact: ladderProposal(),
  })),
  refreshLadder: vi.fn(async (ladderGroupId: string) => ladderProposal().rows.map((row) => ({
    ...proposalRow(row.proposal_id),
    ladder_group_id: ladderGroupId,
  }))),
  // A new store for each test, so no ladder status leaks between tests.
  ladderStatus: createLadderStatusStore(),
  activateMandateProposal: vi.fn(async (artifact: MandateProposalArtifact) => mandate({
    id: artifact.mandate_id ?? 'mandate-new',
    label: artifact.label,
  })),
  discardMandateProposal: vi.fn(async (artifact: MandateProposalArtifact) => (
    artifact.mandate_id ? mandate({ id: artifact.mandate_id, status: 'revoked' }) : null
  )),
  sending: false,
  ...overrides,
});

export const proposalRow = (id: string) => ({
  id,
  thread_id: 'thread-1',
  kind: 'single_order' as const,
  ladder_group_id: null,
  ladder_row_index: null,
  side: 'BID' as const,
  market_product: 'B30',
  delivery_point: 'Singapore',
  availability_window: '2027-02',
  quantity_mt: '2500',
  limit_price_usd: '748.00',
  expires_at: null,
  compliance_profile_id: null,
  terms_digest: 'digest',
  status: 'pending' as const,
  order_id: null,
  created_at: '2026-12-03T00:00:00Z',
});

export const mandate = (overrides: Partial<DeskMandate> = {}): DeskMandate => ({
  id: 'mandate-1',
  kind: 'buyer_mandate',
  label: 'Singapore B30 top-up',
  rules: { market_product: 'B30', delivery_point: 'Singapore' },
  max_order_qty_mt: '500',
  max_daily_qty_mt: '1000',
  max_price_usd: '760.00',
  spread_over_index_usd: null,
  last_look_threshold_mt: null,
  status: 'active',
  expires_at: '2027-01-31T23:59:59Z',
  created_at: '2026-12-01T00:00:00Z',
  ...overrides,
});

export const mandateProposal = (overrides: Partial<MandateProposalArtifact> = {}): MandateProposalArtifact => ({
  artifact_type: 'mandate_proposal',
  artifact_id: 'artifact-mandate-1',
  mandate_id: null,
  kind: 'buyer_mandate',
  label: 'Singapore B30 top-up',
  rules: { market_product: 'B30', delivery_point: 'Singapore' },
  max_order_qty_mt: '500',
  max_daily_qty_mt: '1000',
  max_price_usd: '760.00',
  spread_over_index_usd: null,
  expires_at: '2027-01-31T23:59:59Z',
  status: 'proposed',
  ...overrides,
});

export const executionReceipt = (overrides: Partial<ExecutionReceiptArtifact> = {}): ExecutionReceiptArtifact => ({
  artifact_type: 'execution_receipt',
  artifact_id: 'artifact-receipt-1',
  order_id: 'order-1',
  side: 'BID',
  market_product: 'B30',
  delivery_point: 'Singapore',
  availability_window: '2027-02',
  quantity_mt: '500',
  price_usd_per_mt: '748.00',
  executed_via: 'buyer_mandate',
  ...overrides,
});

export const deskEvent = (overrides: Partial<DeskEvent> = {}): DeskEvent => ({
  id: 'event-1',
  thread_id: 'thread-1',
  seq: 1,
  kind: 'assistant_turn',
  mode: 'type',
  client_turn_id: null,
  content: { text: 'Hello' },
  artifacts: [],
  created_at: '2026-12-03T00:00:00Z',
  ...overrides,
});
