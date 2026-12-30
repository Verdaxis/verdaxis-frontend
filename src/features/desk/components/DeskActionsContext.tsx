import React, { createContext, useContext, useMemo } from 'react';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import type { DeskApi } from '../api/deskApi';
import { DeskApiError, MARKET_SUPPORT_ACTIVE_CODE, isIdentityChangeAbort, withDeskDeadline } from '../api/deskApi';
import type {
  ConfirmProposalResult,
  DeskCapabilities,
  DeskProposal,
  DiscardProposalResult,
  LadderConfirmResult,
  MandateKind,
  OrderProposalArtifact,
  WebAuthnAssertion,
  WebAuthnPurpose,
} from '../api/deskTypes';
import type { PortComparisonArtifact } from '../api/portComparison';
import type { PortSavingsSnapshot } from '../api/portSavings';
import { sameTerms } from '../api/proposalTerms';
import { PasskeyError, getPasskeyAssertion } from '../api/webauthn';
import { type DeskAccount, forgetApproval, hasPendingLadder, interruptedApproval, rememberApproval } from '../hooks/pendingTurn';
import { deskLadderStatus, readLadderProposals, type LadderStatusStore } from '../ladderStatus';
import { deskLiveStore, matchesOrderOrigin, needsOrderRecovery, publishProposalUpdate, settledOrder, type UnresolvedOrder } from '../liveUpdates';
import type { MandateActions } from './mandateActions';

/** Historical drafts outlive both the deployment switch and the trader's role. */
export function mandateActivationKind(capabilities: DeskCapabilities): MandateKind | null {
  if (!capabilities.enabled || capabilities.paused || !capabilities.proactive_enabled) return null;
  if (capabilities.role === 'BUYER') return 'buyer_mandate';
  if (capabilities.role === 'SUPPLIER') return 'supplier_quote_rule';
  return null;
}

type StartLadder = () => ReturnType<typeof watchApprovalPage> | undefined;

interface OrderReview {
  chat?: { threadId: string; eventId: string; follow?: boolean };
  /** This review authorizes reconciliation only, never a new order. */
  reconcileOnly?: boolean;
  terms: OrderProposalArtifact | DeskProposal;
  current: () => boolean;
}

/** What an artifact card may ask the Desk to do. */
export interface DeskActions extends Pick<MandateActions, 'activateMandateProposal' | 'discardMandateProposal'> {
  /** Prepares a pending bid from a stored recommendation; never confirms it. */
  prepareReviewBid?: (artifactId: string) => Promise<boolean>;
  canReviewPlan?: (artifactId: string) => boolean;
  /** Re-read one saved voyage, or open the list if no ID is known. */
  openVoyage?: (watchId?: string) => void;
  physicalVoyages?: boolean;
  reviewVoyageBalances?: { allowed: boolean; read: DeskApi['threads']['eventRange'] };
  checkPhysicalOffers?: boolean;
  physicalOfferAlerts?: { triggers: DeskApi['triggers']; canCreate: boolean; paused: boolean };
  spreadMonitoring?: boolean;
  bookMonitoring?: boolean;
  mandatePauseActions?: { api: DeskApi; hasPasskey: boolean; account?: DeskAccount };
  alertDraftApi?: Pick<DeskApi, 'triggers' | 'profile'>;
  portSavings?: { source: PortComparisonArtifact; triggers: DeskApi['triggers'] };
  portRecheck?: { card: PortComparisonArtifact; deadline: number; alert?: PortSavingsSnapshot; send: () => void };
  activationKind: MandateKind | null;
  accumulationStrategies?: boolean;
  /** Suspend actions on the affected cards until a conflicting history page is resolved. */
  conflictingOrders?: ReadonlySet<string>;
  /** Read the outcome on the original chat card after an interrupted confirmation. */
  checkMandate?: (artifactId: string) => Promise<void>;
  /** Read the market for a saved price alert without starting a chat turn. */
  checkAlertPrice?: DeskApi['checkAlertPrice'];
  /** Read one unresolved order, verified against the card's own thread and event. */
  checkProposal?: (artifact: OrderProposalArtifact) => Promise<DeskProposal>;
  /** Get the original order's matched trades independently of the approval lifecycle. */
  readBid?: DeskApi['proposals']['getForEvent'];
  /** Recheck an interrupted single write. This never sends another order action. */
  checkOrderOutcome?: (proposalId: string) => Promise<DeskProposal>;
  /** A pause blocks new messages and placements, but leaves review and discard available. */
  paused?: boolean;
  /** Identifies the originating card action across retries, separately from the composer. */
  sendText: (text: string, actionId: string, clarificationOption?: number) => Promise<boolean>;
  /** Immutable clarification ID to the selected option index. */
  clarificationAnswers?: ReadonlyMap<string, number>;
  choiceMode?: (card: string, index: number, text: string) => 'quick' | 'draft' | 'retry';
  returnChoice?: { card: string; index: number; ref: React.RefObject<HTMLButtonElement | null> };
  confirmProposal: (proposalId: string, review?: OrderReview) => Promise<ConfirmProposalResult>;
  discardProposal: (proposalId: string, terms?: OrderReview['terms']) => Promise<DiscardProposalResult>;
  confirmLadder: (ladderGroupId: string, onPlacementStart?: StartLadder) => Promise<LadderConfirmResult>;
  /**
   * Reads the stored proposals of a ladder, for their current status. Its
   * request starts synchronously, so a caller that gives the response to
   * `ladderStatus.applyProposals` calls `ladderStatus.beginRead()` immediately
   * before it.
   */
  refreshLadder: (ladderGroupId: string) => Promise<DeskProposal[]>;
  /** The last known status of each ladder; it outlives the cards that show it. */
  ladderStatus: LadderStatusStore;
  /** True while a message is being sent. */
  sending: boolean;
}

const DeskActionsContext = createContext<DeskActions | null>(null);

export const DeskActionsProvider: React.FC<{ value: DeskActions; children: React.ReactNode }> = ({
  value,
  children,
}) => <DeskActionsContext.Provider value={value}>{children}</DeskActionsContext.Provider>;

/**
 * The live cards of a call turn that is not saved yet. The server approves an
 * alert or a pause from its saved turn, so those actions wait for it.
 */
export const UnsavedCards: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const actions = useContext(DeskActionsContext);
  const value = useMemo(
    () => actions && { ...actions, alertDraftApi: undefined, mandatePauseActions: undefined },
    [actions],
  );
  return <DeskActionsContext.Provider value={value}>{children}</DeskActionsContext.Provider>;
};

/** Read-only cards can be mounted without the signed-in conversation. */
export function useCostActions() {
  const actions = useContext(DeskActionsContext);
  return actions?.paused ? null : actions;
}

export function useBookMonitoring() {
  const actions = useContext(DeskActionsContext);
  return actions?.bookMonitoring === true && !actions.spreadMonitoring && !actions.paused;
}

export function useSpreadMonitoring() {
  const actions = useContext(DeskActionsContext);
  return actions?.spreadMonitoring === true && !actions.paused;
}

export function useOpenVoyage() {
  return useContext(DeskActionsContext)?.openVoyage;
}

export function usePhysicalVoyages() {
  const actions = useContext(DeskActionsContext);
  return actions?.paused ? undefined : actions?.physicalVoyages;
}

export function useMandatePauseActions() {
  const actions = useContext(DeskActionsContext);
  return actions?.paused ? undefined : actions?.mandatePauseActions;
}

export function useAlertDraftApi() {
  const actions = useContext(DeskActionsContext);
  return actions?.paused ? undefined : actions?.alertDraftApi;
}

export function useDeskActions(): DeskActions {
  const actions = useContext(DeskActionsContext);
  if (!actions) {
    throw new Error('useDeskActions must be used inside DeskActionsProvider');
  }
  return actions;
}

/**
 * A confirmation that failed before its request was sent, for example
 * because the user closed the passkey prompt. Nothing can have been placed,
 * so its outcome is known. `cause` holds the original error.
 */
export class ConfirmNotSentError extends Error {
  constructor(cause: unknown) {
    super('The confirmation was not sent.', { cause });
    this.name = 'ConfirmNotSentError';
  }
}

// The transport checks one request at a time. A digest or system passkey
// prompt can outlive the sign-in, organization or role that opened the review.
export function assertConfirmationSession(generation: number, account?: DeskAccount): void {
  if (generation !== getAuthGeneration() || account?.active === false || getMarketSupportContextId()) {
    throw new ConfirmNotSentError(new DOMException('Authentication session changed', 'AbortError'));
  }
}

interface ExecutionActionOptions {
  api: DeskApi;
  account?: DeskAccount;
  /** A user with a registered passkey signs every order placement with it. */
  hasPasskey: boolean;
  /** Defaults to the store that the Desk tabs share. */
  ladderStatus?: LadderStatusStore;
}

/**
 * Signs a server step-up challenge with the user's passkey. Any failure here
 * comes before the signed request is sent, so it becomes `ConfirmNotSentError`.
 */
export async function signStepUp(
  api: DeskApi, purpose: WebAuthnPurpose, targetId: string, generation = getAuthGeneration(), account?: DeskAccount,
): Promise<WebAuthnAssertion> {
  assertConfirmationSession(generation, account);
  try {
    const challenge = await api.webauthn.stepUpStart(purpose, targetId);
    assertConfirmationSession(generation, account);
    const assertion = await getPasskeyAssertion(challenge.challenge_id, challenge.options);
    assertConfirmationSession(generation, account);
    return assertion;
  } catch (error) {
    if (error instanceof ConfirmNotSentError) throw error;
    throw new ConfirmNotSentError(error);
  }
}

function matchesProposalAction(
  id: string, action: 'confirm' | 'discard', { proposal, order, receipt }: DiscardProposalResult & Partial<ConfirmProposalResult>,
) {
  if (proposal?.id !== id) return false;
  if (action === 'discard') return proposal.status === 'rejected' && proposal.order_id == null && !order && !receipt;
  if (proposal.status !== 'confirmed' && proposal.status !== 'auto_executed') return false;
  // A stored confirmation may lack an order. When supplied, all references must agree.
  const orderId = proposal.order_id;
  return (orderId == null || (typeof orderId === 'string' && !!orderId.trim()))
    && (!order || order.id === orderId) && (!receipt || receipt.order_id === orderId);
}

function matchesOrderRead(id: string, proposal: DeskProposal, reviewed?: OrderReview['terms']): boolean {
  const nonempty = (value: unknown) => typeof value === 'string' && !!value.trim();
  if (proposal.id !== id || !nonempty(proposal.thread_id) || !nonempty(proposal.terms_digest)
    || !['ASK', 'BID'].includes(proposal.side)
    || ![proposal.market_product, proposal.delivery_point, proposal.availability_window, proposal.quantity_mt].every(nonempty)
    || ((proposal.status === 'pending' || needsOrderRecovery(proposal)) ? proposal.order_id != null : !settledOrder(proposal))) return false;
  if (proposal.kind === 'single_order') {
    if (proposal.ladder_group_id != null || proposal.ladder_row_index != null) return false;
  } else if (proposal.kind !== 'order_ladder' || !nonempty(proposal.ladder_group_id)
    || !Number.isInteger(proposal.ladder_row_index) || (proposal.ladder_row_index ?? -1) < 0) return false;

  if (!reviewed) return true;
  if (!sameTerms(reviewed, proposal)) return false;
  if (!('terms_digest' in reviewed)) return proposal.kind === 'single_order';
  return reviewed.kind === proposal.kind && reviewed.thread_id === proposal.thread_id
    && (reviewed.event_id == null || reviewed.event_id === proposal.event_id)
    && reviewed.terms_digest === proposal.terms_digest
    && (reviewed.compliance_profile_id ?? null) === (proposal.compliance_profile_id ?? null)
    && (reviewed.ladder_group_id ?? null) === (proposal.ladder_group_id ?? null)
    && (reviewed.ladder_row_index ?? null) === (proposal.ladder_row_index ?? null);
}

/** Keep a verified outcome across tab changes even without a live stream.
 * A pending or incomplete list row cannot resolve a lost write. */
export function observeListedOrders(rows: DeskProposal[]) {
  const { orderActions, unresolvedOrders } = deskLiveStore.getSnapshot();
  const outcomes: DeskProposal[] = [];
  for (const row of rows) {
    const check = unresolvedOrders.get(row.id);
    if (settledOrder(row) && matchesOrderRead(row.id, row, check?.proposal ?? check?.reviewed)) {
      outcomes.push(row);
    } else {
      // A passkey prompt may still be open for a card from another tab.
      orderActions.get(row.id)?.observe?.(row);
    }
  }
  deskLiveStore.applyProposals(outcomes);
}

/** The per-row request can end before the ladder finishes checking a lost response.
 * A changed price or an outstanding pre-review check prevents placement, but a
 * trader can still discard a verified pending row. */
export function ladderDiscardBlock(store: LadderStatusStore, groupId: string | null | undefined, id: string, owner?: string) {
  const group = groupId ? store.get(groupId) : undefined;
  // Orders may mount before Desk has opened the restored conversation.
  if (!group && groupId && hasPendingLadder(owner, groupId)) return 'interrupted';
  if (!group) return;
  if (group.inFlight) return 'checking';
  if (group.statusUnknown && group.interrupted) return 'interrupted';
  if ((group.statusUnknown && !group.reviewCheck && !group.termChange)
    || !group.rows.some(row => row.proposal_id === id && row.status === 'pending')) return 'unavailable';
}

/** A navigation may cancel the POST between native pagehide listeners.
 * A cached document can still verify its own approval when it returns. */
export function watchApprovalPage(chat: NonNullable<OrderReview['chat']>) {
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  let leaving = false;
  let restored: Promise<void> | undefined;
  let resume: (() => void) | undefined;
  window.addEventListener('pagehide', event => {
    if (event.persisted) {
      restored = new Promise<void>(resolve => { resume = resolve; });
    } else {
      leaving = true;
      resume?.();
    }
  }, options);
  window.addEventListener('pageshow', event => {
    if (event.persisted) resume?.();
  }, options);
  return {
    origin: { thread: chat.threadId, event: chat.eventId },
    async canCheck(error: unknown) {
      const cancelled = isIdentityChangeAbort(error);
      if (!leaving && !restored && (cancelled || error instanceof TypeError)) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      if (restored) await restored;
      // The browser can abort a request without changing identity.
      // settle checks the current account and claim before reading.
      return !leaving;
    },
    get leaving() { return leaving; },
    stop: () => listeners.abort(),
  };
}

// A successful POST can move the card from the call into the conversation.
// Key this short celebration by the actual live row so a reload or a new
// account receiving the same ID cannot inherit it.
const confirmations = new WeakMap<DeskProposal, number>();
export function justConfirmedHere(row: DeskProposal | undefined) {
  const time = row && confirmations.get(row);
  return time !== undefined && Date.now() - time < 600;
}

/** The order actions: each asks for a passkey first when the user has one. */
export function createExecutionActions({ api, account, hasPasskey, ladderStatus = deskLadderStatus }: ExecutionActionOptions) {
  const generation = getAuthGeneration();

  const current = () => generation === getAuthGeneration() && account?.active !== false && !getMarketSupportContextId();

  const runOnce = async <T,>(
    ids: string[], action: 'confirm' | 'discard', send: () => Promise<T>, observe?: (proposal: DeskProposal) => void,
    chat?: OrderReview['chat'],
  ) => {
    assertConfirmationSession(generation, account);
    const { unresolvedOrders } = deskLiveStore.getSnapshot();
    if (ids.some(id => !unresolvedOrders.has(id) && interruptedApproval(account?.id, id))) throw changedReview();
    const release = deskLiveStore.beginOrderAction(ids, action, observe,
      chat && { thread: chat.threadId, event: chat.eventId });
    if (!release) throw new ConfirmNotSentError(new DeskApiError('Order action in progress', 409, null));
    try {
      return await send();
    } finally {
      release();
    }
  };

  const stale = () => new DOMException('Authentication session changed', 'AbortError');

  // A read can race a stream settlement, a sign-out or a store reset followed
  // by a new action on the same ID. Only this check may update its own marker.
  const check = async (id: string, state: UnresolvedOrder, reviewed?: OrderReview['terms']) => {
    const checking = { ...state, checking: true };
    const expected = reviewed ?? state.reviewed ?? state.proposal ?? deskLiveStore.getSnapshot().proposals.get(id);
    deskLiveStore.setUnresolvedOrder(id, checking);
    let changed = false;
    const ownsCheck = () => deskLiveStore.getSnapshot().unresolvedOrders.get(id) === checking;
    let unlinked = state.status === 'unlinked';
    try {
      const proposal = await withDeskDeadline(4_000, signal => api.proposals.get(id, signal));
      if (!current() || !ownsCheck()) throw stale();
      if (!matchesOrderOrigin(proposal, state.origin)) {
        throw new DeskApiError('Unexpected order source', 502, null);
      }
      unlinked ||= id === proposal.id && needsOrderRecovery(proposal);
      if (!matchesOrderRead(id, proposal, expected) || (unlinked && !proposal.order_id
        && (!needsOrderRecovery(proposal) || !proposal.event_id || proposal.kind !== 'single_order'))) {
        changed = !!expected && matchesOrderRead(id, proposal) && !sameTerms(expected, proposal);
        throw new DeskApiError('Unexpected order status', 502, null);
      }
      if (proposal.status === 'pending' || needsOrderRecovery(proposal)) {
        const status = unlinked ? 'unlinked' : state.status === 'has_order' ? 'has_order' : 'pending';
        deskLiveStore.setUnresolvedOrder(id, {
          ...state, status, checking: false, proposal: proposal.status === 'pending' ? proposal : undefined,
          reviewed: expected, changed: undefined, reconcileRefusal: undefined,
        });
      }
      if (proposal.status !== 'pending') publishProposalUpdate(proposal, deskLiveStore, ladderStatus);
      // Refresh can discover the key after an older, unflagged list. Carry
      // that verified hint into the snapshot checked after passkey signing.
      else if (unlinked) deskLiveStore.applyProposals([proposal]);
      return proposal;
    } catch (error) {
      if (ownsCheck()) {
        const status = unlinked ? 'unlinked' : state.status === 'has_order' ? 'has_order' : 'unavailable';
        deskLiveStore.setUnresolvedOrder(id, current() ? {
          ...state, status, checking: false, proposal: undefined, reviewed: expected, changed: changed || undefined,
        } : undefined);
      }
      if (!current()) throw stale();
      throw error;
    }
  };

  // The originating card may have unmounted while the write was in flight.
  // A read can confirm the server's outcome, never reconstruct a missing receipt.
  const settle = async <T extends DiscardProposalResult>(
    id: string, action: 'confirm' | 'discard', response: Promise<T>,
    recovered: (proposal: DeskProposal) => T, reviewed?: OrderReview['terms'],
    page?: ReturnType<typeof watchApprovalPage>,
  ) => {
    const claim = deskLiveStore.getSnapshot().orderActions.get(id);
    const active = () => current() && claim && deskLiveStore.getSnapshot().orderActions.get(id) === claim;
    let result: T;
    try {
      result = await response;
      // A malformed success can also arrive after the write committed.
      if (!matchesProposalAction(id, action, result)
        || (page && (page.origin.thread !== result.proposal.thread_id
          || (result.proposal.event_id != null && !matchesOrderOrigin(result.proposal, page.origin))))
        || (reviewed && needsOrderRecovery(reviewed)
        && !matchesOrderRead(id, result.proposal, reviewed))) {
        throw new DeskApiError('Unexpected proposal response', 502, null);
      }
    } catch (error) {
      if (error instanceof DeskApiError && error.code === MARKET_SUPPORT_ACTIVE_CODE) throw error;
      if (page ? !await page.canCheck(error) : isIdentityChangeAbort(error)) throw error;
      if (!active()) throw stale();
      const conflict = error instanceof DeskApiError && error.code === 'PROPOSAL_HAS_ORDER';
      if (error instanceof DeskApiError && !conflict && (
        (error.status !== 408 && error.status < 500) || error.code === 'DESK_CONFIRM_BUSY' || error.code === 'PROPOSAL_BUSY'
      )) {
        const state = deskLiveStore.getSnapshot().unresolvedOrders.get(id);
        if (state?.status === 'unlinked') {
          // Older servers reject the verification field. Never drop it to
          // retry a refused reconciliation as a new placement.
          deskLiveStore.setUnresolvedOrder(id, {
            ...state, proposal: undefined, orderMismatch: error.code === 'PROPOSAL_ORDER_MISMATCH',
            reconcileRefusal: error.code === 'PROPOSAL_ORDER_NOT_FOUND' ? 'missing' : 'refused',
          });
        }
        deskLiveStore.invalidate('proposals');
        throw error;
      }

      // Even a pending read cannot refute an order committed separately from
      // its proposal. A later explicit confirmation can reconcile the same ID.
      const { proposals, unresolvedOrders } = deskLiveStore.getSnapshot();
      const previous = unresolvedOrders.get(id);
      const known = proposals.get(id);
      const status = previous?.status === 'unlinked' ? 'unlinked'
        : conflict || previous?.status === 'has_order' ? 'has_order' : 'unavailable';
      const origin = previous?.origin ?? page?.origin;
      let proposal = known;
      if (!known || !matchesOrderOrigin(known, origin) || !settledOrder(known)) {
        try {
          proposal = await check(id, { action, status, checking: true, origin }, reviewed ?? previous?.proposal);
        } catch {
          if (!active()) throw stale();
          proposal = deskLiveStore.getSnapshot().proposals.get(id);
        }
      }
      if (!active()) throw stale();
      if (proposal && matchesOrderOrigin(proposal, origin) && settledOrder(proposal) && matchesProposalAction(id, action, { proposal })
        && matchesOrderRead(id, proposal, reviewed)) return recovered(proposal);
      throw error;
    }
    if (!active()) throw stale();
    publishProposalUpdate(result.proposal, deskLiveStore, ladderStatus);
    // The mounted card also stores its local result. Never let it cover a
    // newer placement that the stream delivered before this response.
    const live = deskLiveStore.getSnapshot().proposals.get(id);
    if (live && settledOrder(live)) {
      if (!matchesProposalAction(id, action, { proposal: live })
        || (result.proposal.order_id && result.proposal.order_id !== live.order_id)) {
        throw new DeskApiError('Proposal already settled', 409, 'PROPOSAL_NOT_PENDING');
      }
      if (!result.proposal.order_id && live.order_id) return recovered(live);
    }
    return result;
  };

  const changedReview = () => new ConfirmNotSentError(new DeskApiError('Order review changed', 409, 'REVIEW_CHANGED'));

  // A stale caller may have only a row ID or an outdated group reference.
  const trackedGroup = (id: string) => ladderStatus.ladderIds().find(group =>
    ladderStatus.get(group)?.rows.some(row => row.proposal_id === id));

  return {
    checkOrderOutcome: async (id: string) => {
      if (!current()) throw stale();
      const { unresolvedOrders, orderActions } = deskLiveStore.getSnapshot();
      const state = unresolvedOrders.get(id);
      if (!state || state.checking || orderActions.has(id)) throw new DeskApiError('Order check unavailable', 409, null);
      return check(id, state);
    },
    confirmProposal: (proposalId: string, review?: OrderReview) => {
      const { proposals, unresolvedOrders } = deskLiveStore.getSnapshot();
      const cached = proposals.get(proposalId);
      const original = review?.terms ?? cached;
      const marker = unresolvedOrders.get(proposalId);
      const checked = marker?.status === 'unlinked' ? marker.proposal : undefined;
      const reconcile = review?.reconcileOnly || marker?.status === 'unlinked' || (original && needsOrderRecovery(original));
      const digest = checked?.terms_digest;
      if (reconcile && (!review?.reconcileOnly || !checked || review.terms !== checked
        || checked.id !== proposalId || !needsOrderRecovery(checked) || checked.status !== 'pending'
        || (checked.accepts_orders ?? checked.executable_market) !== true
        || typeof digest !== 'string' || !digest.trim())) return Promise.reject(changedReview());
      const stored = original && 'terms_digest' in original ? original : cached;
      // An old individual review cannot bypass a ladder status check.
      const blockedLeg = () => {
        const id = trackedGroup(proposalId) ?? stored?.ladder_group_id;
        const group = id && ladderStatus.get(id);
        if (id && !group && hasPendingLadder(account?.id, id)) return true;
        return group && (group.inFlight || group.statusUnknown || group.reviewCheck
          || !group.rows.some(row => row.proposal_id === proposalId && row.status === 'pending'));
      };
      if (blockedLeg()) return Promise.reject(changedReview());
      let changed = false;
      const observe = (row: DeskProposal) => {
        if (row.status !== 'pending' || row.order_id != null
          || (original && (!sameTerms(original, row) || needsOrderRecovery(original) !== needsOrderRecovery(row)))
          || (needsOrderRecovery(row) && (row.accepts_orders ?? row.executable_market) === false)
          || (stored && (stored.terms_digest !== row.terms_digest
            || (stored.compliance_profile_id ?? null) !== (row.compliance_profile_id ?? null)))) changed = true;
      };
      return runOnce([proposalId], 'confirm', async () => {
        // Bind the passkey to verification of these terms. Ordinary placement
        // continues to use the proposal ID alone.
        const target = reconcile ? `reconcile:${proposalId}:${digest}` : proposalId;
        const assertion = hasPasskey ? await signStepUp(api, 'confirm_proposal', target, generation, account) : undefined;
        assertConfirmationSession(generation, account);
        if (hasPasskey) {
          const latest = deskLiveStore.getSnapshot().proposals.get(proposalId);
          if (latest) observe(latest);
          if (changed || blockedLeg() || (review && !review.current())) throw changedReview();
        }
        if (reconcile && (deskLiveStore.getSnapshot().unresolvedOrders.get(proposalId) !== marker
          || checked?.terms_digest !== digest || !review?.current())) throw changedReview();
        const signed = hasPasskey ? { webauthn_assertion: assertion } : undefined;
        // A reload while the request is outstanding must return to this card,
        // even when the approval did not change the conversation's timestamp.
        const chat = review?.chat;
        const page = chat && watchApprovalPage(chat);
        if (chat) rememberApproval(account?.id, chat.threadId, chat.eventId, proposalId, chat.follow);
        try {
          const response = reconcile ? api.proposals.confirm(proposalId, { ...signed, reconcile_terms_digest: digest })
            : signed ? api.proposals.confirm(proposalId, signed) : api.proposals.confirm(proposalId);
          const result = await settle(proposalId, 'confirm', response, proposal => ({ proposal, order: null, receipt: null }), original, page);
          const live = deskLiveStore.getSnapshot().proposals.get(proposalId);
          if (!reconcile && result.order && live?.status === 'confirmed' && live.order_id === result.order.id) {
            confirmations.set(live, Date.now());
          }
          return result;
        } finally {
          page?.stop();
          if (page && !page.leaving && current() && !deskLiveStore.getSnapshot().unresolvedOrders.has(proposalId)) {
            forgetApproval(account?.id, proposalId);
          }
        }
      }, hasPasskey ? observe : undefined, review?.chat);
    },
    discardProposal: (proposalId: string, terms?: OrderReview['terms']) => {
      const groupId = trackedGroup(proposalId) ?? (terms && 'terms_digest' in terms ? terms.ladder_group_id : undefined);
      if (ladderDiscardBlock(ladderStatus, groupId, proposalId, account?.id)) return Promise.reject(changedReview());
      return runOnce([proposalId], 'discard', () => (
        settle(proposalId, 'discard', api.proposals.discard(proposalId), proposal => ({ proposal }), terms)
      ));
    },
    confirmLadder: (ladderGroupId: string, onPlacementStart?: StartLadder) => {
      const reviewed = ladderStatus.get(ladderGroupId);
      if (!reviewed && hasPendingLadder(account?.id, ladderGroupId)) return Promise.reject(changedReview());
      const ids = reviewed?.rows.filter(row => row.status === 'pending').map(row => row.proposal_id) ?? [];
      if (reviewed && (reviewed.statusUnknown || reviewed.reviewCheck || !ids.length)) return Promise.reject(changedReview());
      // Resolve an interrupted individual row before placing a whole ladder.
      if (ids.some(id => deskLiveStore.getSnapshot().unresolvedOrders.has(id))) return Promise.reject(changedReview());
      return runOnce(ids, 'confirm', async () => {
        const assertion = hasPasskey ? await signStepUp(api, 'confirm_ladder', ladderGroupId, generation, account) : undefined;
        assertConfirmationSession(generation, account);
        if (hasPasskey && reviewed && !ladderStatus.reviewIsCurrent(ladderGroupId, reviewed)) throw changedReview();
        const page = onPlacementStart?.();
        try {
          return await api.ladders.confirmAll(ladderGroupId, assertion, ids.length || undefined);
        } catch (error) {
          // Orders may already be mounted. Wait for pagehide before either
          // refreshing its list or asking the card to check the group.
          if (page) await page.canCheck(error);
          throw error;
        } finally {
          if (!page?.leaving && current()) deskLiveStore.invalidate('proposals');
        }
      });
    },
    refreshLadder: async (ladderGroupId: string) => {
      if (!current()) throw stale();
      const rows = await readLadderProposals(api, ladderGroupId);
      if (!current()) throw stale();
      return rows;
    },
    ladderStatus,
  };
}

/** The translation key of a failed Desk action, for messages shown to the user. */
export function actionErrorKey(error: unknown): string {
  if (error instanceof ConfirmNotSentError) {
    return actionErrorKey(error.cause);
  }
  if (error instanceof PasskeyError) {
    return `errors.passkey.${error.reason}`;
  }
  if (error instanceof DeskApiError) {
    if (error.code === 'PORT_COMPARISON_CHANGED') return 'portComparison.changed';
    if (error.code === 'DESK_BRIEF_CHANGED') return 'briefing.changed';
    if (error.code === 'DESK_PLAN_CHANGED' || error.code === 'DESK_PLAN_NOT_FOUND') return 'procurement.marketChanged';
    if (error.code === 'DESK_REVIEW_UNAVAILABLE') return 'procurement.reviewUnavailable';
    if (error.code === 'DESK_PROACTIVE_OFF' || error.code === 'MANDATE_KIND_NOT_ALLOWED') {
      return 'mandate.activationUnavailable';
    }
    if (error.status === 423) return 'errors.paused';
    if (error.status === 409 && error.code === 'DESK_CLARIFICATION_STALE') return 'clarification.stale';
    if (error.status === 409 && (error.code === 'DESK_ALREADY_STARTED' || error.code === 'DESK_CONVERSATION_CHANGED')) {
      return 'errors.firstUse';
    }
    if (error.status === 409) return 'errors.conflict';
    if (error.status === 403) return 'errors.forbidden';
    if (error.status === 429) return 'errors.rateLimited';
  }
  return 'errors.generic';
}

/**
 * The same for a confirm of one order. Only a refusal by the order command
 * proves that nothing was placed. After any other unexplained failure, such as
 * a timeout or a dropped connection, the order can be on the book.
 */
export function confirmErrorKey(error: unknown): string {
  if (error instanceof DeskApiError && error.code === 'ORDER_REFUSED') return 'proposal.refused';
  const key = actionErrorKey(error);
  return key === 'errors.generic' && !(error instanceof ConfirmNotSentError) ? 'proposal.outcomeUnknown' : key;
}
