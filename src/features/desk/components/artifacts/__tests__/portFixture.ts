import type { PortComparisonArtifact, PortComparisonEvidence } from '../../../api/portComparison';

const terms = {
  market_product: 'BIO_METHANOL', planned_port: 'Busan', alternate_port: 'Shanghai', quantity_mt: '500',
  planned_delivery_usd_per_mt: '20', alternate_delivery_usd_per_mt: '25', extra_fuel_usd: '9000',
  extra_port_fees_usd: '3500', extra_hours: '12', hourly_cost_usd: '1000', min_net_savings_usd: '5000',
};
const planned = {
  ask_usd_per_mt: '2060', available_mt: '700', updated_at: '2026-12-25T23:58:00Z', expires_at: '2026-12-26T00:06:00Z',
};
const alternate = { ...planned, ask_usd_per_mt: '2020', available_mt: '500', expires_at: '2026-12-26T00:13:00Z' };
const result = {
  planned_delivered_usd_per_mt: '2080', alternate_delivered_usd_per_mt: '2045',
  planned_total_usd: '1040000', alternate_total_usd: '1047000', time_cost_usd: '12000',
  deviation_cost_usd: '24500', net_savings_usd: '-7000', meets_target: false, max_alternate_ask_usd_per_mt: '1996.00',
};
const evidence: PortComparisonEvidence = {
  availability_window: 'SPOT', as_of: '2026-12-26T00:05:00Z', max_age_minutes: 15, terms, planned, alternate, result,
};
const card: PortComparisonArtifact = {
  artifact_type: 'port_comparison', artifact_id: crypto.randomUUID(), comparison: evidence,
};

export { terms, planned, alternate, result, evidence, card };
