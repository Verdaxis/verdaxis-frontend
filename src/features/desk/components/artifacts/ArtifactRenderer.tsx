import React from 'react';
import type { DeskArtifact } from '../../api/deskTypes';
import { ClarificationCard } from './ClarificationCard';
import { CompliantCostCard } from './CompliantCostCard';
import { ExecutionReceiptCard } from './ExecutionReceiptCard';
import { LadderProposalCard } from './LadderProposalCard';
import { MandateProposalCard } from './MandateProposalCard';
import { OfferTableCard } from './OfferTableCard';
import { OrderProposalCard } from './OrderProposalCard';
import { ProactiveOpportunityCard } from './ProactiveOpportunityCard';
import { SpreadCard } from './SpreadCard';
import { TradeDigestCard } from './TradeDigestCard';

/**
 * Renders one typed artifact. An artifact type this client does not know
 * renders nothing, so a newer server cannot break an older client.
 */
export const ArtifactRenderer: React.FC<{ artifact: DeskArtifact }> = ({ artifact }) => {
  switch (artifact.artifact_type) {
    case 'offer_table':
      return <OfferTableCard artifact={artifact} />;
    case 'compliant_cost_ranking':
      return <CompliantCostCard artifact={artifact} />;
    case 'spread_snapshot':
      return <SpreadCard artifact={artifact} />;
    case 'trade_digest':
      return <TradeDigestCard artifact={artifact} />;
    case 'order_proposal':
      return <OrderProposalCard artifact={artifact} foldWhenSettled />;
    case 'ladder_proposal':
      return <LadderProposalCard artifact={artifact} />;
    case 'clarification':
      return <ClarificationCard artifact={artifact} />;
    case 'mandate_proposal':
      return <MandateProposalCard artifact={artifact} />;
    case 'proactive_opportunity':
      return <ProactiveOpportunityCard artifact={artifact} />;
    case 'execution_receipt':
      return <ExecutionReceiptCard artifact={artifact} />;
    default:
      return null;
  }
};
