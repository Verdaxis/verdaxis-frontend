import { VoyageAttentionReply } from '../voyages/VoyageAttentionReply';
import { MandatePauseReply } from './MandatePauseReply';
import { AlertChangeReply } from './AlertChangeReply';
import { AlertDraftReply } from './AlertDraftReply';
import React from 'react';
import type { DeskArtifact, DeskEvent } from '../../api/deskTypes';
import { ClarificationCard } from './ClarificationCard';
import { CompliantCostCard } from './CompliantCostCard';
import { ExecutionReceiptCard } from './ExecutionReceiptCard';
import { SpreadMonitor } from '../voyages/SpreadMonitor';
import { VoyageReply } from '../voyages/VoyageReply';
import { HedgeCheckCard } from './HedgeCheckCard';
import { LadderProposalCard } from './LadderProposalCard';
import { MandateProposalCard } from './MandateProposalCard';
import { OfferTableCard } from './OfferTableCard';
import { PortComparisonReply } from './PortComparisonReply';
import { OrderProposalCard } from './OrderProposalCard';
import { ProactiveOpportunityCard } from './ProactiveOpportunityCard';
import { SpreadCard } from './SpreadCard';
import { TradeDigestCard } from './TradeDigestCard';

/**
 * Renders one typed artifact. An artifact type this client does not know
 * renders nothing, so a newer server cannot break an older client.
 */
export const ArtifactRenderer: React.FC<{
  artifact: DeskArtifact;
  eventArtifacts?: readonly DeskArtifact[];
  event?: DeskEvent;
}> = ({ artifact, eventArtifacts, event }) => {
  switch (artifact.artifact_type) {
    case 'offer_table':
      return <OfferTableCard artifact={artifact} />;
    case 'port_comparison':
      return <PortComparisonReply key={artifact.artifact_id} artifact={artifact} event={event} />;
    case 'compliant_cost_ranking':
      return <CompliantCostCard key={artifact.artifact_id} artifact={artifact} />;
    case 'alert_change':
      return <AlertChangeReply key={artifact.artifact_id} artifact={artifact} />;
    case 'mandate_pause':
      return <MandatePauseReply key={artifact.artifact_id} artifact={artifact} />;
    case 'alert_draft':
      return <AlertDraftReply key={artifact.artifact_id} artifact={artifact} />;
    case 'spread_monitor':
      return artifact.kind === 'review' && event?.mode !== 'proactive'
        ? <SpreadMonitor source={artifact} /> : null;
    case 'voyage_attention':
      return <VoyageAttentionReply key={artifact.artifact_id} artifact={artifact} showAll={event?.content.guard?.replaced} />;
    case 'voyage_draft':
    case 'voyage_quote':
      return <VoyageReply key={artifact.artifact_id} artifact={artifact} />;
    case 'hedge_check':
      return <HedgeCheckCard key={artifact.artifact_id} artifact={artifact} />;
    case 'spread_snapshot':
      return <SpreadCard artifact={artifact} />;
    case 'trade_digest':
      return <TradeDigestCard artifact={artifact} />;
    case 'order_proposal':
      return <OrderProposalCard key={artifact.proposal_id} artifact={artifact} event={event} foldWhenSettled />;
    case 'ladder_proposal':
      return <LadderProposalCard artifact={artifact} event={event} />;
    case 'clarification':
      return <ClarificationCard artifact={artifact} />;
    case 'mandate_proposal':
      return <MandateProposalCard artifact={artifact} />;
    case 'proactive_opportunity':
      return <ProactiveOpportunityCard artifact={artifact} eventArtifacts={eventArtifacts} />;
    case 'execution_receipt':
      return <ExecutionReceiptCard artifact={artifact} event={event} />;
    default:
      return null;
  }
};
