import type { DeskEvent, DeskTurnInput } from './deskTypes';
import { compareDecimals } from '../format';

export interface BriefReference {
  id: string;
  product: string;
  point: string;
  year: string;
  validUntil: number;
}

const reference = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function isBriefId(value: unknown): value is string {
  return typeof value === 'string' && reference.test(value) && value !== '00000000-0000-0000-0000-000000000000';
}

// Match only explicit net volume replies to the annual question. Free-form
// comparisons and prices stay with the normal conversation.
const netVolume = /^(?:(?:(?:i|we) +)?(?:still +)?need +|(?:我们?)?还?(?:需要|需|缺|差|要) *)?((?:0|[1-9][0-9]{0,9}|[1-9][0-9]{0,2}(?:,[0-9]{3}){1,3})(?:\.[0-9]{1,2})?) *(?:mt|metric +tons?|(?:metric +)?tonnes?|公吨|吨)[.。]?$/i;

export function isNetVolume(text: string) {
  const amount = netVolume.exec(text.trim().replace(/[\u00a0\u3000]/g, ' '))?.[1].replace(/,/g, '');
  return !!amount && compareDecimals(amount, '0') === 1 && compareDecimals(amount, '6553500000') !== 1;
}

export function matchesAnnualReply(event: DeskEvent, input: DeskTurnInput) {
  const id = input.annual_brief_id;
  const language = input.annual_brief_language;
  if (event.content?.annual_brief_language !== language) return false;
  if (id == null) return language == null && event.content?.annual_brief_id == null;
  if (language !== undefined && language !== 'en' && language !== 'zh') return false;
  return isBriefId(id) && event.content?.annual_brief_id === id && event.content.text === input.text
    && event.kind === 'user_text' && event.mode === 'type' && event.content.attached_untrusted_text == null
    && event.content.clarification == null && event.content.review_plan_id == null && isNetVolume(input.text);
}
