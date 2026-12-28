import { describe, expect, it } from 'vitest';
import { forSpeech } from '../localSpeech';

describe('reading checked prices aloud', () => {
  it.each([
    ['Your spread is -12.5 USD/mt.', 'Your spread is negative 12 point five U S dollars per metric tonne.'],
    ['At $1,158/MT delivered, you need a swap bid above $1123/mt.',
      'At 1158 U S dollars per metric tonne delivered, you need a swap bid above 1123 U S dollars per metric tonne.'],
    ['Your spread fell from -1 to −$2.000035/mt.',
      'Your spread fell from negative 1 to negative 2 point zero zero zero zero three five U S dollars per metric tonne.'],
    ['It rose by +$3/MT, to $-0.035/MT.',
      'It rose by plus 3 U S dollars per metric tonne, to negative 0 point zero three five U S dollars per metric tonne.'],
    ['At least $1.20 per tonne.', 'At least 1 point two zero U S dollars per metric tonne.'],
    ['Spread ≤−$1/MT, bid > $12/MT.',
      'Spread at or below negative 1 U S dollar per metric tonne, bid above 12 U S dollars per metric tonne.'],
    ['Quote 500 MT in USD/MT.', 'Quote 500 metric tonnes in U S dollars per metric tonne.'],
    ['1 MT now, 1,000.50 mt later.', '1 metric tonne now, 1000 point five zero metric tonnes later.'],
    ['Houston is $48,000 cheaper. You’d meet your target at up to $807.66/MT.',
      'Houston is 48000 U S dollars cheaper. You’d meet your target at up to 807 point six six U S dollars per metric tonne.'],
    ['Keep B30MT, MT-500, A-500MT, B_500MT, B-USD/MT and USD/MT-X unchanged.',
      'Keep B30MT, MT-500, A-500MT, B_500MT, B-USD/MT and USD/MT-X unchanged.'],
    ['Repeat B30 prices for 2027-03-25.', 'Repeat B30 prices for 2027-03-25.'],
  ])('reads %s without rounding or losing the sign', (text, expected) => {
    expect(forSpeech(text, false)).toBe(expected);
  });

  it.each([
    ['按新报价，价差从 -1 变为 -12.05 美元/吨。', '按新报价，价差从 负1 变为 每吨负12点零五美元。'],
    ['掉期买价要高于 1123 美元/吨才能达标。', '掉期买价要高于 每吨1123美元才能达标。'],
    ['目标价差为−$3.20/MT。', '目标价差为每吨负3点二零美元。'],
    ['请用USD/MT报500 MT的价格。', '请用美元每公吨报500公吨的价格。'],
    ['询价1,500.5 MT，每公吨807.66美元。', '询价1500点五公吨，每公吨807点六六美元。'],
    ['目标价差<=-2美元/吨。', '目标价差不高于每吨负2美元。'],
  ])('reads %s in Mandarin', (text, expected) => {
    expect(forSpeech(text, true)).toBe(expected);
  });
});
