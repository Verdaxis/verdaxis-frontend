import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalJson, mandateStepUpTarget, mandateTermsDigest, type NewMandate } from '../mandateActions';

const newMandate = (overrides: Partial<NewMandate> = {}): NewMandate => ({
  kind: 'supplier_quote_rule',
  label: 'Rotterdam quotes',
  rules: { market_product: 'B100', delivery_point: 'Rotterdam' },
  max_order_qty_mt: '300',
  max_daily_qty_mt: '900',
  max_price_usd: null,
  spread_over_index_usd: '-2.50',
  last_look_threshold_mt: '250',
  expires_at: '2099-01-31T23:59:59Z',
  client_request_id: 'request-1',
  ...overrides,
});

describe('mandate step-up targets', () => {
  it('writes canonical JSON: keys sorted at every level, no spaces, arrays in order', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: null, y: 'x' }], c: '"' } }))
      .toBe('{"a":{"c":"\\"","d":[3,{"y":"x","z":null}]},"b":1}');
  });

  it('binds a new mandate to the SHA-256 of its canonical terms, without the request ID', async () => {
    const canonicalTerms = '{"expires_at":"2099-01-31T23:59:59Z","kind":"supplier_quote_rule",'
      + '"label":"Rotterdam quotes","last_look_threshold_mt":"250","max_daily_qty_mt":"900",'
      + '"max_order_qty_mt":"300","max_price_usd":null,'
      + '"rules":{"delivery_point":"Rotterdam","market_product":"B100"},"spread_over_index_usd":"-2.50"}';
    const expected = createHash('sha256').update(canonicalTerms, 'utf8').digest('hex');

    expect(await mandateTermsDigest(newMandate())).toBe(expected);
    expect(await mandateTermsDigest(newMandate({ client_request_id: 'request-2' }))).toBe(expected);
    expect(await mandateStepUpTarget({ action: 'create', mandate: newMandate() })).toBe(`create-mandate:${expected}`);
  });

  it('gives different terms a different digest, also when a limit changes by its last digit', async () => {
    const base = await mandateTermsDigest(newMandate());
    expect(await mandateTermsDigest(newMandate({ max_order_qty_mt: '301' }))).not.toBe(base);
    expect(await mandateTermsDigest(newMandate({ max_order_qty_mt: '300.0' }))).not.toBe(base);
    expect(await mandateTermsDigest(newMandate({ rules: { market_product: 'B100', delivery_point: 'Singapore' } })))
      .not.toBe(base);
  });

  it('treats an absent optional limit as null', async () => {
    const withNull = await mandateTermsDigest(newMandate({ last_look_threshold_mt: null }));
    const withoutField = newMandate();
    delete (withoutField as Partial<NewMandate>).last_look_threshold_mt;
    expect(await mandateTermsDigest(withoutField)).toBe(withNull);
  });

  it('binds a resume and a revoke to the action and the mandate', async () => {
    const updatedAt = '2026-12-04T12:00:00.000001Z';
    expect(await mandateStepUpTarget({ action: 'resume', mandateId: 'mandate-1', updatedAt }))
      .toBe(`resume-mandate:mandate-1:${updatedAt}`);
    expect(await mandateStepUpTarget({ action: 'revoke', mandateId: 'mandate-1' })).toBe('revoke-mandate:mandate-1');
  });
});
