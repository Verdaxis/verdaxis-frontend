import { useLayoutEffect, useRef } from 'react';
import type { DeskMandate, MandateProposalArtifact } from '../api/deskTypes';
import { canonicalJson, type MandateActions, type NewMandate } from './mandateActions';

/** A held passkey belongs to the exact review, even if a second tab moves
 * the rule away and back. Preserve a duplicate refresh with reordered keys. */
export function useMandateReview(
  value: DeskMandate | MandateProposalArtifact | NewMandate | null, allowed: boolean, actions?: MandateActions,
) {
  const revision = useRef(0);
  const snapshot = value && canonicalJson({ ...value, rules: { ...value.rules } });
  useLayoutEffect(() => () => { revision.current++; }, [snapshot, allowed, actions]);
  return () => {
    const original = revision.current;
    return () => revision.current === original;
  };
}
