import { describe, expect, it } from 'vitest';
import { isValidDeskArtifact, withValidArtifacts } from '../artifactValidation';
import {
  compliantCost,
  executionReceipt,
  ladderProposal,
  mandateProposal,
  offerTable,
  orderProposal,
  spreadSnapshot,
} from '../../__tests__/fixtures';

describe('isValidDeskArtifact', () => {
  it('requires a complete, readable procurement insight', () => {
    const insight = { artifact_type: 'procurement_insight', artifact_id: 'i1', topic: 'voyage',
      observation: 'The berth moved.', question: 'Check the revised timing?' };
    expect(isValidDeskArtifact(insight)).toBe(true);
    // The figures are optional evidence. They never decide whether the message shows.
    for (const offer of [{ price_usd_per_mt: '905.25', offered_mt: '250.5', needed_mt: '500' }, null, 'unknown']) {
      expect(isValidDeskArtifact({ ...insight, offer })).toBe(true);
    }
    for (const field of ['artifact_id', 'topic', 'observation', 'question']) {
      for (const value of [undefined, '  ', {}]) {
        expect(isValidDeskArtifact({ ...insight, [field]: value })).toBe(false);
      }
    }
  });

  it('accepts each artifact with the fields that its card reads', () => {
    expect(isValidDeskArtifact(orderProposal())).toBe(true);
    expect(isValidDeskArtifact(ladderProposal())).toBe(true);
    expect(isValidDeskArtifact(mandateProposal())).toBe(true);
    expect(isValidDeskArtifact(executionReceipt())).toBe(true);
  });

  it('refuses a receipt with a field that its card shows but that is not a string', () => {
    const fields = [
      'order_id',
      'side',
      'market_product',
      'delivery_point',
      'availability_window',
      'quantity_mt',
      'price_usd_per_mt',
      'executed_via',
    ] as const;
    for (const field of fields) {
      expect(isValidDeskArtifact({ ...executionReceipt(), [field]: { name: 'Singapore' } })).toBe(false);
      expect(isValidDeskArtifact({ ...executionReceipt(), [field]: 500 })).toBe(false);
      expect(isValidDeskArtifact({ ...executionReceipt(), [field]: null })).toBe(false);
      expect(isValidDeskArtifact({ ...executionReceipt(), [field]: undefined })).toBe(false);
    }
  });

  it('refuses an artifact without a type or an ID', () => {
    expect(isValidDeskArtifact({ artifact_type: 'order_proposal', proposal_id: 'p-1' })).toBe(false);
    expect(isValidDeskArtifact({ artifact_id: 'a-1' })).toBe(false);
    expect(isValidDeskArtifact(null)).toBe(false);
    expect(isValidDeskArtifact([])).toBe(false);
  });

  it('refuses a known artifact whose card would crash on it', () => {
    expect(isValidDeskArtifact({ ...ladderProposal(), rows: [{ proposal_id: 'x' }] })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), proposal_id: 7 })).toBe(false);
    expect(isValidDeskArtifact({ artifact_type: 'execution_receipt', artifact_id: 'r-1' })).toBe(false);
  });

  it('drops a proposal whose card would call a string method on a number', () => {
    expect(isValidDeskArtifact({ ...orderProposal(), quantity_mt: 500 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), side: 1 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), market_product: null })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), delivery_point: undefined })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), availability_window: 202702 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), limit_price_usd: 748 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), total_value_usd: 1870000 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), expires_at: 0 })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), status: 3 })).toBe(false);

    expect(isValidDeskArtifact({ ...ladderProposal(), ladder_group_id: 9 })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), side: null })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), market_product: 30 })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), delivery_point: {} })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), price_step_usd: 2.5 })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), total_quantity_mt: 3000 })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), compliance_profile_label: 7 })).toBe(false);
    const rows = ladderProposal().rows;
    expect(isValidDeskArtifact({ ...ladderProposal(), rows: [{ ...rows[0], error_message: 404 }] })).toBe(false);
  });

  it('refuses a flag that is not a boolean and a count that is not a finite number', () => {
    expect(isValidDeskArtifact({ ...orderProposal(), accepts_orders: 'false' })).toBe(false);
    expect(isValidDeskArtifact({ ...orderProposal(), executable_market: 'true' })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), draft_count: {} })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), draft_count: '3' })).toBe(false);
    expect(isValidDeskArtifact({ ...ladderProposal(), draft_count: Number.NaN })).toBe(false);

    const offerRow = {
      delivery_point: 'Singapore',
      price_usd_per_mt: '748.00',
      quantity_mt: '500',
      provenance: 'real',
      executable: true,
      is_cheapest: false,
    };
    const offerTable = {
      artifact_type: 'offer_table',
      artifact_id: 'offers-1',
      searched_points: ['Singapore'],
      rows: [offerRow],
    };
    expect(isValidDeskArtifact(offerTable)).toBe(true);
    expect(isValidDeskArtifact({ ...offerTable, rows: [{ ...offerRow, executable: 'false' }] })).toBe(false);
    expect(isValidDeskArtifact({ ...offerTable, rows: [{ ...offerRow, is_cheapest: 1 }] })).toBe(false);

    const option = {
      rank: 1,
      delivery_point: 'Singapore',
      fuel_price_usd_per_mt: '748.00',
      ets_cost_usd_per_mt: '10.00',
      fueleu_delta_usd_per_mt: '2.00',
      total_compliant_usd_per_mt: '760.00',
      total_voyage_compliant_usd: '380000.00',
      executable: true,
    };
    const ranking = { ...compliantCost(), options: [option] };
    expect(isValidDeskArtifact(ranking)).toBe(true);
    expect(isValidDeskArtifact({ ...ranking, options: [{ ...option, rank: '1' }] })).toBe(false);
    expect(isValidDeskArtifact({ ...ranking, options: [{ ...option, executable: 'yes' }] })).toBe(false);

    const trade = {
      delivery_point: 'Singapore',
      price_usd_per_mt: '748.00',
      quantity_mt: '500',
      value_usd: '374000.00',
      is_yours: false,
    };
    const digest = { artifact_type: 'trade_digest', artifact_id: 'digest-1', trade_count: 1, trades: [trade] };
    expect(isValidDeskArtifact(digest)).toBe(true);
    expect(isValidDeskArtifact({ ...digest, trade_count: {} })).toBe(false);
    expect(isValidDeskArtifact({ ...digest, trade_count: Number.POSITIVE_INFINITY })).toBe(false);
    expect(isValidDeskArtifact({ ...digest, trades: [{ ...trade, is_yours: 'false' }] })).toBe(false);
  });

  it('refuses a cost ranking whose assumptions the card cannot show', () => {
    expect(isValidDeskArtifact(compliantCost())).toBe(true);
    expect(isValidDeskArtifact({ ...compliantCost(), assumptions: {} })).toBe(false);
    expect(isValidDeskArtifact({ ...compliantCost(), assumptions: null })).toBe(false);
    const assumptions = compliantCost().assumptions;
    for (const key of ['from_port', 'to_port', 'ets_price_eur_per_tonne', 'eur_to_usd', 'fueleu_target_gco2_mj']) {
      expect(isValidDeskArtifact({ ...compliantCost(), assumptions: { ...assumptions, [key]: 70 } })).toBe(false);
      expect(isValidDeskArtifact({ ...compliantCost(), assumptions: { ...assumptions, [key]: undefined } })).toBe(false);
    }
    expect(isValidDeskArtifact({ ...compliantCost(), assumptions: { ...assumptions, reporting_year: '2027' } })).toBe(false);
    expect(isValidDeskArtifact({ ...compliantCost(), assumptions: { ...assumptions, reporting_year: Number.NaN } })).toBe(false);
    expect(isValidDeskArtifact({ ...compliantCost(), assumptions: { ...assumptions, vessel_name: 7 } })).toBe(false);
    expect(isValidDeskArtifact({ ...compliantCost(), assumptions: { ...assumptions, vessel_name: null } })).toBe(true);
  });

  it.each(['max_price_usd', 'spread_over_index_usd', 'last_look_threshold_mt'])(
    'requires decimal text for a buyer mandate’s %s when set',
    (field) => {
      const buyer = mandateProposal({ spread_over_index_usd: '-2.125', last_look_threshold_mt: '50.5' });
      expect(isValidDeskArtifact(buyer)).toBe(true);
      expect(isValidDeskArtifact({ ...buyer, [field]: 1.25 })).toBe(false);
      expect(isValidDeskArtifact({ ...buyer, [field]: '50 MT' })).toBe(false);
    },
  );

  it('accepts omitted or null limits and drops a malformed market rule before rendering', () => {
    const buyer = mandateProposal({ rules: null, last_look_threshold_mt: null });
    expect(isValidDeskArtifact(buyer)).toBe(true);
    expect(isValidDeskArtifact(mandateProposal({ rules: undefined }))).toBe(true);
    const malformed = { ...buyer, rules: { delivery_point: { name: 'Singapore' } } };
    expect(withValidArtifacts({ artifacts: [malformed, buyer] }).artifacts).toEqual([buyer]);
  });

  it('accepts partial coverage only with typed quantities and flags', () => {
    const cost = compliantCost();
    const withCoverage = (available: unknown, covers: unknown) => ({
      ...cost,
      options: [{ ...cost.options[0], available_quantity_mt: available, covers_requested_quantity: covers }],
    });
    expect(isValidDeskArtifact(withCoverage(null, null))).toBe(true);
    expect(isValidDeskArtifact(withCoverage('300.25', false))).toBe(true);
    expect(isValidDeskArtifact(withCoverage(300, false))).toBe(false);
    expect(isValidDeskArtifact(withCoverage('300', 'false'))).toBe(false);
    expect(isValidDeskArtifact(withCoverage('300 MT', false))).toBe(false);
  });

  it('validates trade value, demo coverage and provenance while accepting older digests', () => {
    const trade = { delivery_point: 'Singapore', price_usd_per_mt: '750.00', quantity_mt: '1', value_usd: '750.00' };
    const digest = { artifact_type: 'trade_digest', artifact_id: 'digest-1', trades: [trade] };
    expect(isValidDeskArtifact(digest)).toBe(true);
    expect(isValidDeskArtifact({ ...digest, total_value_usd: null })).toBe(true);
    expect(isValidDeskArtifact({ ...digest, total_value_usd: '750.00', includes_demo_trades: true,
      trades: [{ ...trade, provenance: 'LIVE' }, { ...trade, provenance: 'DEMO' }] })).toBe(true);
    expect(isValidDeskArtifact({ ...digest, total_value_usd: 750 })).toBe(false);
    expect(isValidDeskArtifact({ ...digest, total_value_usd: 'NaN' })).toBe(false);
    expect(isValidDeskArtifact({ ...digest, includes_demo_trades: 'false' })).toBe(false);
    expect(isValidDeskArtifact({ ...digest, trades: [{ ...trade, provenance: 'UNKNOWN' }] })).toBe(false);
  });

  it('requires decimal text for optional spread figures on both slices', () => {
    const spread = spreadSnapshot();
    expect(isValidDeskArtifact(spread)).toBe(true);
    expect(isValidDeskArtifact({ ...spread, best_bid_diff_usd: -8.50 })).toBe(false);
    expect(isValidDeskArtifact({ ...spread, slice_a: { ...spread.slice_a, best_real_bid_quantity_mt: 3 } })).toBe(false);
    expect(isValidDeskArtifact({ ...spread, slice_b: { ...spread.slice_b, real_bid_ask_spread_usd_per_mt: {} } })).toBe(false);
  });

  it('refuses an offer table whose certified-only flag is not a boolean', () => {
    expect(isValidDeskArtifact(offerTable())).toBe(true);
    expect(isValidDeskArtifact({ ...offerTable(), certified_only: false })).toBe(true);
    expect(isValidDeskArtifact({ ...offerTable(), certified_only: 'false' })).toBe(false);
    expect(isValidDeskArtifact({ ...offerTable(), certified_only: 0 })).toBe(false);
  });

  it('accepts an artifact that leaves out an optional flag or count', () => {
    const { accepts_orders: _accepts, ...withoutAccepts } = { ...orderProposal(), accepts_orders: true };
    expect(isValidDeskArtifact(withoutAccepts)).toBe(true);
    expect(isValidDeskArtifact({ ...orderProposal(), accepts_orders: false })).toBe(true);
    const { draft_count: _count, ...withoutCount } = ladderProposal();
    expect(isValidDeskArtifact(withoutCount)).toBe(true);
  });

  it('accepts a proposal whose optional fields are null or absent', () => {
    const { limit_price_usd: _price, total_value_usd: _total, expires_at: _expires, ...bare } = orderProposal();
    expect(isValidDeskArtifact(bare)).toBe(true);
    expect(isValidDeskArtifact({ ...orderProposal(), limit_price_usd: null, order_id: null })).toBe(true);
    expect(isValidDeskArtifact({ ...ladderProposal(), compliance_profile_label: null })).toBe(true);
  });

  it('accepts an artifact type that this client does not know; the renderer shows nothing for it', () => {
    expect(isValidDeskArtifact({ artifact_type: 'future_card', artifact_id: 'f-1' })).toBe(true);
  });
});

describe('withValidArtifacts', () => {
  it('gives an empty artifact list to an event whose list is null, absent or not a list', () => {
    expect(withValidArtifacts({ id: 'e-1', artifacts: null })).toEqual({ id: 'e-1', artifacts: [] });
    expect(withValidArtifacts({ id: 'e-2' })).toEqual({ id: 'e-2', artifacts: [] });
    expect(withValidArtifacts({ id: 'e-3', artifacts: { 0: executionReceipt() } })).toEqual({ id: 'e-3', artifacts: [] });
  });

  it('returns an event whose artifacts all pass as it is, and drops the others', () => {
    const event = { id: 'e-1', artifacts: [executionReceipt()] };
    expect(withValidArtifacts(event)).toBe(event);
    const malformed = { ...executionReceipt(), delivery_point: { name: 'Singapore' } };
    expect(withValidArtifacts({ id: 'e-2', artifacts: [malformed, executionReceipt()] }))
      .toEqual({ id: 'e-2', artifacts: [executionReceipt()] });
  });
});
