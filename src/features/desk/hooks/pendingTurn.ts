import { createContext } from 'react';
import type { DeskProposal } from '../api/deskTypes';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';

// A reload loses the in-memory POST. Keep only opaque identifiers in
// this tab, never instructions, quotes, tokens or a request
// that the browser could submit. The history service still checks ownership.
export interface DeskAccount {
  id: string;
  active: boolean;
}

export const DeskReloadOwner = createContext<DeskAccount | undefined>(undefined);

const TURN = 'verdaxisPendingTurn';
const APPROVAL = 'verdaxisPendingApproval';
const LADDER = 'verdaxisPendingLadder';
const APPROVALS = 'verdaxisPendingApprovals';
const MAX_AGE = 10 * 60_000;
// A group allows a minute per row, up to 24 rows, plus time to reopen Desk.
const LADDER_MAX_AGE = 30 * 60_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface Pending {
  owner: string;
  threadId: string;
  created: number;
}

type PendingTurn = Pending & { clientTurnId: string };
type Source = Omit<Pending, 'owner'> & { eventId: string };
export type PendingApproval = Source & { proposalId: string };
type Placement = PendingApproval | (Source & { groupId: string });

function forget(key: string, owner?: string, id?: string) {
  if (!owner) return;
  try {
    const state = window.history.state;
    const pending = state?.[key];
    const field = key === TURN ? 'clientTurnId' : key === LADDER ? 'groupId' : 'proposalId';
    if (pending?.owner !== owner || (id && pending[field] !== id)) return;
    const next = { ...state };
    delete next[key];
    window.history.replaceState(next, '');
  } catch {
    // An unavailable history API must never block a send or sign-out.
  }
}

function remember(key: string, owner: string | undefined, ids: Record<string, string>, created = Date.now(), follow = true) {
  if (!owner || !Object.values(ids).every(id => typeof id === 'string' && uuid.test(id)) || getMarketSupportContextId()) return;
  try {
    const state = window.history.state;
    if (state != null && (typeof state !== 'object' || Array.isArray(state))) return;
    const pending = { owner, ...ids, created, ...(!follow && { follow: false }) };
    window.history.replaceState({ ...state, [key]: pending }, '');
  } catch {
    // The newest conversation remains the fallback.
  }
}

function readEntry(key: string, owner: string | undefined, ids: string[]) {
  if (!owner || getMarketSupportContextId()) return;
  try {
    const pending = window.history.state?.[key];
    if (pending?.owner !== owner) return;
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (navigation?.type !== 'reload' || pending.created >= performance.timeOrigin) return;
    const maxAge = key === LADDER ? LADDER_MAX_AGE : MAX_AGE;
    if (!Number.isSafeInteger(pending.created) || Date.now() - pending.created > maxAge
      || !ids.every(id => typeof pending[id] === 'string' && uuid.test(pending[id]))) {
      forget(key, owner);
      return;
    }
    return pending;
  } catch {
    return;
  }
}

export function forgetPendingTurn(owner: string | undefined, clientTurnId?: string) {
  forget(TURN, owner, clientTurnId);
  if (!clientTurnId) forgetApprovalTarget(owner);
}

export function forgetApprovalTarget(owner?: string) {
  // A deliberate conversation choice clears automatic navigation without
  // making interrupted approvals actionable again.
  forget(APPROVAL, owner);
  forget(LADDER, owner);
  const tab = approvalTab(owner);
  if (tab?.followThread) {
    tab.followThread = undefined;
    saveApprovals(tab);
  }
}

export function rememberPendingTurn(owner: string | undefined, threadId: string, clientTurnId: string) {
  remember(TURN, owner, { threadId, clientTurnId });
}

export function pendingAfterReload(owner: string | undefined): PendingTurn | undefined {
  return readEntry(TURN, owner, ['threadId', 'clientTurnId']);
}

// A router entry can change while a write is outstanding. Keep each
// approval independently, reading the tab store just once per document.
interface ApprovalTab {
  owner: string;
  clock: Performance;
  refs: Map<string, Placement>;
  followThread?: string;
}

let cached: ApprovalTab | undefined;

function current(ref: Placement) {
  const age = Date.now() - ref.created;
  return age >= 0 && age <= ('groupId' in ref ? LADDER_MAX_AGE : MAX_AGE);
}

function reference(value: unknown): Placement | undefined {
  if (!value || typeof value !== 'object') return;
  const { threadId, eventId, created } = value as Source;
  const single = 'proposalId' in value;
  const id = single ? value.proposalId : 'groupId' in value ? value.groupId : undefined;
  if (typeof id !== 'string' || !uuid.test(id) || !Number.isSafeInteger(created)
    || ![threadId, eventId].every(part => typeof part === 'string' && uuid.test(part))) return;
  return single ? { threadId, eventId, created, proposalId: id } : { threadId, eventId, created, groupId: id };
}

function keyOf(ref: Placement) {
  return 'proposalId' in ref ? APPROVAL + ref.proposalId : LADDER + ref.groupId;
}

function saveApprovals(tab: ApprovalTab) {
  try {
    // AccountDraftScope supplies just member, organization, role and
    // support context. Never persist another identity shape or ad hoc text.
    const { owner, followThread } = tab;
    const [user, org, role, support] = JSON.parse(owner);
    if (![user, org].every(id => typeof id === 'string' && uuid.test(id)) || !['BUYER', 'SUPPLIER'].includes(role)
      || support !== null || owner !== JSON.stringify([user, org, role, null])) return;
    const refs = [...tab.refs.values()].filter(current);
    if (!refs.length) sessionStorage.removeItem(APPROVALS);
    else sessionStorage.setItem(APPROVALS, JSON.stringify({ owner, followThread, refs }));
  } catch {
    // A denied or full tab store still has the current history entry.
  }
}

function approvalTab(owner?: string) {
  if (!owner) return;
  if (cached?.owner === owner && cached.clock === performance) return cached;
  const tab: ApprovalTab = { owner, clock: performance, refs: new Map() };
  try {
    const saved = JSON.parse(sessionStorage.getItem(APPROVALS) ?? 'null');
    if (saved?.owner === owner && Array.isArray(saved.refs)) {
      if (typeof saved.followThread === 'string' && uuid.test(saved.followThread)) tab.followThread = saved.followThread;
      for (const value of saved.refs) {
        const ref = reference(value);
        if (ref && current(ref)) tab.refs.set(keyOf(ref), ref);
      }
      if (saved.refs.length !== tab.refs.size) saveApprovals(tab);
    }
  } catch {
    // Legacy and storage-denied tabs can recover this entry's approval.
  }
  // An old router entry must not override a newer selection in this tab.
  if (!tab.refs.size) {
    let latest = 0;
    for (const key of [APPROVAL, LADDER]) {
      const entry = readEntry(key, owner, ['threadId', 'eventId', key === LADDER ? 'groupId' : 'proposalId']);
      const ref = reference(entry);
      if (!ref) continue;
      tab.refs.set(keyOf(ref), ref);
      if (entry.follow !== false && ref.created >= latest) {
        tab.followThread = ref.threadId;
        latest = ref.created;
      }
    }
  }
  cached = tab;
  return tab;
}

export function clearPendingApprovals(owner?: string) {
  if (!owner) return;
  if (cached?.owner === owner) cached = undefined;
  try {
    if (JSON.parse(sessionStorage.getItem(APPROVALS) ?? 'null')?.owner === owner) sessionStorage.removeItem(APPROVALS);
  } catch {
    // Storage availability must not interrupt a sign-out.
  }
}

function rememberPlacement(owner: string | undefined, ids: Record<string, string>, follow = true) {
  const ref = reference({ ...ids, created: Date.now() });
  if (!owner || !ref || getMarketSupportContextId()) return;
  const tab = approvalTab(owner)!;
  remember('groupId' in ref ? LADDER : APPROVAL, owner, ids, ref.created, follow);
  tab.refs.delete(keyOf(ref));
  tab.refs.set(keyOf(ref), ref);
  if (follow) tab.followThread = ref.threadId;
  saveApprovals(tab);
}

export function rememberApproval(owner: string | undefined, threadId: string, eventId: string, proposalId: string, follow = true) {
  rememberPlacement(owner, { threadId, eventId, proposalId }, follow);
}

export function rememberLadder(owner: string | undefined, threadId: string, eventId: string, groupId: string) {
  rememberPlacement(owner, { threadId, eventId, groupId });
}

function forgetPlacement(owner: string | undefined, key: string, id: string) {
  forget(key, owner, id);
  const tab = approvalTab(owner);
  if (tab?.refs.delete(key + id)) saveApprovals(tab);
}

export function forgetApproval(owner: string | undefined, proposalId: string) {
  forgetPlacement(owner, APPROVAL, proposalId);
}

export function forgetLadder(owner: string | undefined, groupId: string) {
  forgetPlacement(owner, LADDER, groupId);
}

export function hasPendingLadder(owner: string | undefined, groupId: string) {
  const ref = approvalTab(owner)?.refs.get(LADDER + groupId);
  return !!ref && ref.created < performance.timeOrigin && current(ref) && !getMarketSupportContextId();
}

export interface LadderReturn {
  threadId: string;
  eventId: string;
  groupId: string;
  proposalId: string;
  index: number;
}

/** Return only to the chat that initiated this approval. The thread API
 * issues version 4 UUIDs for conversations, version 8 for private feeds. */
export function ladderReturn(owner: string | undefined, row: DeskProposal): LadderReturn | undefined {
  const { id, event_id: eventId, thread_id: threadId, ladder_group_id: groupId, ladder_row_index: index } = row;
  if (row.kind !== 'order_ladder' || row.status !== 'pending' || row.order_id != null || row.order_recovery_required
    || !eventId || !groupId || typeof id !== 'string' || !uuid.test(id)
    || typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= 24) return;
  const ref = approvalTab(owner)?.refs.get(LADDER + groupId);
  if (ref && ref.threadId === threadId && ref.eventId === eventId && threadId[14] === '4'
    && hasPendingLadder(owner, groupId)) return { threadId, eventId, groupId, proposalId: id, index };
}

export function interruptedApproval(owner: string | undefined, proposalId: string) {
  const ref = approvalTab(owner)?.refs.get(APPROVAL + proposalId);
  if (ref && 'proposalId' in ref && ref.created < performance.timeOrigin && current(ref) && !getMarketSupportContextId()) return ref;
}

export function pendingApprovals(owner?: string, reloadOnly = true) {
  const tab = approvalTab(owner);
  const refs = tab && !getMarketSupportContextId() ? [...tab.refs.values()].filter(ref =>
    (!reloadOnly || ref.created < performance.timeOrigin) && current(ref)) : [];
  // Only a reload should guide navigation. Other entries still need the guards.
  try {
    if (refs.length && tab?.followThread && reloadOnly) {
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      if (navigation?.type === 'reload') return { refs, target: refs.filter(ref => ref.threadId === tab.followThread).at(-1) };
    }
  } catch {
    // A denied timing API need not disable the row guards.
  }
  return { refs, target: undefined };
}
