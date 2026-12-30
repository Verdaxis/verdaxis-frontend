import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DESK_BASE_PATH, deskFetch } from '../../api/deskTransport';
import { compareDecimals, formatDecimal, formatUsdDecimal } from '../../format';
import type { MandateTermsSource } from './mandateTerms';

interface Preview {
  action: 'skip' | 'execute' | 'last_look';
  quantity_mt: string;
  reason: string | null;
  as_of: string;
  minimum_lot_mt: string;
  released_mt: string;
  index_usd: string | null;
  replay: { samples: number; orders: number; reviews: number; quantity_mt: string; truncated: boolean; from: string; until: string };
}

const decimal = (x: unknown) => typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x);
const stamp = (value: string) => new Date(value).toISOString().slice(0,16).replace('T', ' ');

function validate(data: Preview) {
  const r = data.replay;
  if (!['skip','execute','last_look'].includes(data.action) || !r
    || ![data.quantity_mt, data.minimum_lot_mt, data.released_mt, r.quantity_mt].every(decimal)
    || (data.index_usd !== null && !decimal(data.index_usd))
    || ![data.as_of, r.from, r.until].every(x => typeof x === 'string' && Number.isFinite(Date.parse(x)))
    || ![r.samples,r.orders,r.reviews].every(n => Number.isInteger(n) && n >= 0 && n <= 500)
    || r.reviews > r.orders || r.orders > r.samples || typeof r.truncated !== 'boolean') throw Error();
  return data;
}

export function StrategyPreview({ terms }: { terms: MandateTermsSource }) {
  if (!terms.rules?.accumulation) return null;
  // Whitelist economic inputs. A preview never sends an assertion, saved id or activation request.
  const { kind, rules, max_order_qty_mt, max_daily_qty_mt, max_price_usd, spread_over_index_usd,
    last_look_threshold_mt, expires_at } = terms;
  const body = { kind, rules, max_order_qty_mt, max_daily_qty_mt, max_price_usd, spread_over_index_usd,
    last_look_threshold_mt, expires_at };
  return <Run key={JSON.stringify(body)} terms={body} />;
}

function Run({ terms }: { terms: MandateTermsSource }) {
  const { t } = useTranslation('desk');
  const [result, setResult] = useState<Preview | 'loading' | 'error'>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function simulate() {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setResult('loading');
    const timeout = window.setTimeout(() => request.abort(), 15000);
    try {
      const data = await deskFetch<Preview>(DESK_BASE_PATH + '/mandates/simulate', {
        method: 'POST', signal: request.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...terms, label: 'Preview', client_request_id: crypto.randomUUID() }),
      });
      if (!request.signal.aborted) setResult(validate(data));
      else setResult('error');
    } catch { setResult('error'); }
    finally { window.clearTimeout(timeout); controller.current = null; }
  }
  const data = typeof result === 'object' ? result : null;
  const replay = data?.replay;
  const lot = data && compareDecimals(terms.max_order_qty_mt, data.minimum_lot_mt) === -1;
  const missing = data && terms.spread_over_index_usd != null && !data.index_usd;
  const reason = data?.reason;
  const skip = reason === 'no_real_ask' || reason === 'price_out_of_bounds' || reason === 'below_minimum_lot'
    || reason === 'schedule_limit' ? reason : 'skip';
  return <div className="my-2 rounded-xl bg-teal-50/70 p-3 text-sm leading-relaxed dark:bg-teal-950/40">
    <button type="button" className="font-semibold text-teal-800 underline underline-offset-4 dark:text-teal-200" onClick={simulate} disabled={result === 'loading'}>
      {t(result === 'loading' ? 'simulation.running' : data ? 'simulation.refresh' : 'simulation.start')}
    </button>
    <div aria-live="polite">
      {result === 'error' && <p>{t('simulation.error')}</p>}
      {data && replay && <>
        <p className="mt-2 font-semibold">{t('simulation.' + (lot ? 'lot' : missing ? 'noIndex'
          : data.action === 'skip' ? skip : data.action), { qty: formatDecimal(data.quantity_mt), lot: formatDecimal(data.minimum_lot_mt) })}</p>
        <p className="text-xs">{t('simulation.released', { qty: formatDecimal(data.released_mt), time: stamp(data.as_of) })}</p>
        {!missing && !lot && (replay.samples ? <>
          <p className="mt-2">{t('simulation.replay', { quantity: formatDecimal(replay.quantity_mt),
            samples: replay.samples, orders: replay.orders, reviews: replay.reviews })}</p>
          <details className="text-xs"><summary className="cursor-pointer">{t('simulation.method')}</summary>{stamp(replay.from)} – {stamp(replay.until)} UTC. {t('simulation.assumptions')}
            {terms.spread_over_index_usd != null && <> {t('simulation.index', { index: formatUsdDecimal(data.index_usd) })}</>}
            {replay.truncated && <> {t('simulation.partial')}</>}</details>
        </> : <p>{t('simulation.empty')}</p>)}
      </>}
    </div>
  </div>;
}
