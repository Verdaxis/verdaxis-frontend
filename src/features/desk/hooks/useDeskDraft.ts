import { useRef, useState } from 'react';
import type { PendingTurn } from './useDeskThread';

export type ComposerMode = 'type' | 'forwarded';

/**
 * Everything the composer holds: its mode, the message being written, whether
 * its words came from dictation, and the pasted forwarded message. One state
 * keeps them together, so that a failed forwarded turn can be put back as one pair.
 */
export interface ComposerDraft {
  mode: ComposerMode;
  text: string;
  /** True when dictation filled the draft; its turn is then sent as dictated. An empty draft resets it. */
  dictated: boolean;
  /** The pasted email or chat. Only a forwarded turn sends it. */
  attachedText: string;
}

export const EMPTY_DRAFT: ComposerDraft = { mode: 'type', text: '', dictated: false, attachedText: '' };

/**
 * The unsent message of the Desk. The desktop launcher and the mobile shell
 * hold it, so it outlives a tab change and a closed drawer. The ID of a turn
 * that failed stays with it, so a later retry is still the same turn.
 */
export function useDeskDraft() {
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const pendingTurn = useRef<PendingTurn | null>(null);
  return { draft, setDraft, pendingTurn };
}

export type DeskDraft = ReturnType<typeof useDeskDraft>;
