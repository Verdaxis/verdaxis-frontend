import { isValidDeskArtifact } from './artifactValidation';
import type { DeskEvent, OrderProposalArtifact } from './deskTypes';
import { sameTerms } from './proposalTerms';

export type EarlierOrder = [DeskEvent, DeskEvent];
/** Keep the v1 flat representation. Every order occupies two consecutive slots. */
export type EarlierOrders = [DeskEvent, DeskEvent, ...DeskEvent[]];
export const EARLIER_ORDER_LIMIT = 4;

export function earlierOrderPairs(rows: readonly DeskEvent[] = []): EarlierOrder[] {
  const pairs: EarlierOrder[] = [];
  for (let index = 0; index + 1 < rows.length; index += 2) pairs.push([rows[index], rows[index + 1]]);
  return pairs;
}

const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const amount = (value: unknown) => typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) && /[1-9]/.test(value);

// No other row in the initial tail or a later backward page may stand
// in for this question or repeat its order, even under a new artifact ID.
function reusesOrder(row: DeskEvent, question: DeskEvent, card: OrderProposalArtifact) {
  const ids = row.content && 'proposal_ids' in row.content && row.content.proposal_ids;
  return (question.client_turn_id && row.client_turn_id === question.client_turn_id)
    || row.content?.reply_to === question.id || (Array.isArray(ids) && ids.includes(card.proposal_id))
    || row.artifacts.some(item => !isValidDeskArtifact(item)
      || item.artifact_id === card.artifact_id
      || (item.artifact_type === 'order_proposal' && item.proposal_id === card.proposal_id)
      || (item.artifact_type === 'ladder_proposal' && item.rows.some(leg => leg.proposal_id === card.proposal_id)));
}

function readOrder([question, answer]: EarlierOrder): OrderProposalArtifact | undefined {
  if (question?.kind !== 'user_text' || question.mode !== 'type' || question.turn_state !== 'completed'
    || (question.client_turn_id !== null && !text(question.client_turn_id))
    || !text(question.content?.text) || question.content.attached_untrusted_text != null
    || !Array.isArray(question.artifacts) || question.artifacts.length) return;
  if (answer?.kind !== 'assistant_turn' || answer.mode !== 'type' || answer.seq !== question.seq + 1
    || answer.client_turn_id != null || answer.turn_state != null
    || answer.content?.reply_to !== question.id || typeof answer.content?.reply !== 'string'
    || answer.content.text !== answer.content.reply
    || !Array.isArray(answer.artifacts) || answer.artifacts.length !== 1) return;
  const card = answer.artifacts[0];
  if (!isValidDeskArtifact(card) || card.artifact_type !== 'order_proposal'
    || !text(card.artifact_id) || !text(card.proposal_id) || ['.', '..'].includes(card.proposal_id)
    || card.status !== 'pending' || card.order_id !== null || card.order_recovery_required === true
    || !['ASK', 'BID'].includes(card.side)
    || !text(card.market_product) || !text(card.delivery_point) || !text(card.availability_window)
    || !amount(card.quantity_mt) || !amount(card.limit_price_usd) || !amount(card.total_value_usd)
    || typeof card.executable_market !== 'boolean' || typeof card.source_text !== 'string') return;
  const ids = 'proposal_ids' in answer.content && answer.content.proposal_ids;
  if (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== card.proposal_id) return;
  return card;
}

/** Validate the complete envelope before rendering any of its actionable rows.
 * A malformed or aliased pair requires ordinary replay of the whole thread. */
export function readEarlierOrder(
  value: unknown, page: DeskEvent[], threadId: string, limit: number, keptRecent = false,
): EarlierOrders | undefined {
  if (!Array.isArray(value) || !value.length || value.length % 2 || value.length > 2 * EARLIER_ORDER_LIMIT
    || !Array.isArray(page) || !page.length
    || (keptRecent ? page.length !== limit : page.length + value.length > limit)) return;
  const orders = value as EarlierOrders;
  const rows = [...orders, ...page];
  const seen = new Set<string>();
  const turns = new Set<string>();
  const artifacts = new Set<string>();
  let previous = 0;
  for (const row of rows) {
    if (row?.thread_id !== threadId || !text(row.id) || seen.has(row.id)
      || !Number.isSafeInteger(row.seq) || row.seq <= previous || row.seq > 2_147_483_647
      || !text(row.created_at) || !Number.isFinite(Date.parse(row.created_at))
      || !text(row.kind) || !text(row.mode) || !Array.isArray(row.artifacts)
      || !row.content || typeof row.content !== 'object' || Array.isArray(row.content)
      || [row.content.text, row.content.reply, row.content.reply_to, row.content.attached_untrusted_text, row.content.heard]
        .some(field => field != null && typeof field !== 'string')) return;
    if (row.client_turn_id != null) {
      if (!text(row.client_turn_id) || turns.has(row.client_turn_id)) return;
      turns.add(row.client_turn_id);
    }
    for (const item of row.artifacts) {
      if (!isValidDeskArtifact(item) || !text(item.artifact_id) || artifacts.has(item.artifact_id)) return;
      artifacts.add(item.artifact_id);
    }
    seen.add(row.id);
    previous = row.seq;
  }
  // Only retain a full tail if counting the pinned pairs against its limit
  // would displace a clarification. All artifacts above have been validated.
  if (keptRecent && !page.slice(0, orders.length).some(row =>
    row.artifacts.some(card => card.artifact_type === 'clarification'))) return;
  for (const pair of earlierOrderPairs(orders)) {
    const [question, answer] = pair;
    const card = readOrder(pair);
    if (!card || rows.some(row => row !== question && row !== answer && reusesOrder(row, question, card))) return;
  }
  return orders;
}

/** A byte-limited backward page can overlap only one member of the pair.
 * Do not advance past a missing row or substitute a different pending order. */
export function matchesEarlierOrder(
  orders: EarlierOrders, page: DeskEvent[], before: number, hasEarlier: boolean, legacy = false,
) {
  // A pair already covered by a previous read must still reject a later alias.
  return earlierOrderPairs(orders).every(pair => matchesPair(pair, page, before, hasEarlier, legacy));
}

function matchesPair(pair: EarlierOrder, page: DeskEvent[], before: number, hasEarlier: boolean, legacy: boolean) {
  const [question, answer] = pair;
  const original = answer.artifacts[0];
  if (original.artifact_type !== 'order_proposal' || page.length === 0) return false;
  for (const row of page) {
    if (row.thread_id !== question.thread_id || !row.content || typeof row.content !== 'object') return false;
    const known = pair.find(item => item.id === row.id || item.seq === row.seq);
    if (!known) {
      if (reusesOrder(row, question, original)) return false;
      continue;
    }
    if (row.id !== known.id || row.seq !== known.seq || row.mode !== known.mode || row.kind !== known.kind
      || (row.client_turn_id ?? null) !== (known.client_turn_id ?? null)) return false;
    if (known === question) {
      if (row.artifacts.length || row.content.text !== question.content.text || row.content.attached_untrusted_text != null
        || (row.turn_state !== 'completed' && !(legacy && row.turn_state == null))) return false;
      continue;
    }
    const ids = 'proposal_ids' in row.content ? row.content.proposal_ids : undefined;
    const card = row.artifacts[0];
    if (row.turn_state != null || row.content.reply_to !== question.id || row.content.text !== answer.content.text
      || (row.content.reply !== answer.content.reply && !(legacy && row.content.reply == null))
      || (!(legacy && ids === undefined) && (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== original.proposal_id))
      || row.artifacts.length !== 1 || card?.artifact_type !== 'order_proposal'
      || card.artifact_id !== original.artifact_id || card.proposal_id !== original.proposal_id
      || card.source_text !== original.source_text || !sameTerms(original, card)) return false;
    // History can omit the order link on a settled confirmation. Never show
    // a link on a pending, expired or discarded proposal.
    if (card.status === 'confirmed' || card.status === 'auto_executed') {
      if (card.order_id != null && !text(card.order_id)) return false;
    } else if (!['pending', 'expired', 'rejected'].includes(card.status) || card.order_id != null) return false;
  }
  // A page limited by bytes may end between question and answer.
  return pair.every(known => known.seq >= before || (hasEarlier && known.seq < page[0].seq)
    || page.some(row => row.id === known.id));
}
