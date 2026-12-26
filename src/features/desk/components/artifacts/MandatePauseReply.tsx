import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAuthGeneration } from '../../../../services/authToken';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { DeskApiError } from '../../api/deskApi';
import type { DeskMandate, MandatePauseArtifact } from '../../api/deskTypes';
import { formatDecimal, formatUsdDecimal } from '../../format';
import { useLiveReload } from '../../hooks/useDeskLive';
import { actionErrorKey, assertConfirmationSession, signStepUp, useMandatePauseActions } from '../DeskActionsContext';
import { canonicalJson, MANDATE_STEP_UP_PURPOSE } from '../mandateActions';
import { MandateLimits } from './MandateLimits';
import { ErrorText, primaryButtonClass, secondaryButtonClass } from './cardParts';

type PauseState = 'checking' | 'ready' | 'saving' | 'paused' | 'changed' | 'unknown';
type Actions = NonNullable<ReturnType<typeof useMandatePauseActions>>;

// A matching label isn't an identity. Check the server's original terms
// and, before a write, the exact active revision the person is reviewing.
function sameTerms(row: DeskMandate, source: DeskMandate) {
  const terms = (rule: DeskMandate) => canonicalJson({
    id: rule.id, kind: rule.kind, label: rule.label, rules: rule.rules, expires_at: rule.expires_at,
    max_order_qty_mt: rule.max_order_qty_mt, max_daily_qty_mt: rule.max_daily_qty_mt,
    max_price_usd: rule.max_price_usd ?? null, spread_over_index_usd: rule.spread_over_index_usd ?? null,
    last_look_threshold_mt: rule.last_look_threshold_mt ?? null,
  });
  return terms(row) === terms(source);
}

function pauseState(row: DeskMandate | undefined, draft: MandatePauseArtifact): PauseState {
  if (!row || !sameTerms(row, draft.mandate)) return 'changed';
  if (row.status === 'paused' && (row.resume_at ?? null) === draft.resume_at) return 'paused';
  return row.status === 'active' && !row.resume_at && row.updated_at === draft.mandate.updated_at
    && Date.parse(draft.resume_at ?? row.expires_at) > Date.now() ? 'ready' : 'changed';
}

// Use the offset at the restart, which may differ from today's after a
// DST change. Only repeat the date when local and UTC fall on different days.
export function pauseTime(resume: string, language: string, timeZone?: string) {
  const date = new Date(resume);
  const local = new Intl.DateTimeFormat(language, {
    timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    second: date.getUTCSeconds() ? '2-digit' : undefined, timeZoneName: 'short',
  }).format(date);
  const days = { year: 'numeric', month: 'short', day: 'numeric' } as const;
  const localDay = date.toLocaleDateString(language, { ...days, timeZone });
  const utcDay = date.toLocaleDateString(language, { ...days, timeZone: 'UTC' });
  const clock = date.toISOString().slice(11, date.getUTCSeconds() ? 19 : 16);
  const utc = localDay === utcDay ? clock : utcDay + ' ' + clock;
  // A UTC device needs only one timestamp.
  const localClock = date.toLocaleTimeString('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  return { local, utc: localClock === clock.slice(0, 5) ? undefined : utc + ' UTC' };
}

function PauseReview({ draft: initial, actions }: { draft: MandatePauseArtifact; actions: Actions }) {
  // The keyed parent remounts a changed review. A duplicate history
  // refresh must not restart its read or invalidate a held passkey.
  const [draft] = useState(initial);
  const { t, i18n } = useTranslation('desk');
  const { api, account, hasPasskey } = actions;
  const { mandate, resume_at: resume } = draft;
  const description = useId();
  const time = React.useMemo(() => resume && pauseTime(resume, i18n.language), [resume, i18n.language]);
  const when = time && (time.utc ? t('pauseChat.local', { local: time.local, when: time.utc }) : time.local);
  const [generation] = useState(getAuthGeneration);
  const [status, setStatus] = useState<PauseState>('checking');
  const [errorKey, setError] = useState<string>();
  const sequence = useRef(0);
  const read = useRef(0);
  const writing = useRef(false);
  const reload = useCallback(async () => {
    const turn = ++read.current;
    let next: PauseState;
    try {
      assertConfirmationSession(generation, account);
      const rows = await api.mandates.list({ mandate_id: mandate.id });
      assertConfirmationSession(generation, account);
      next = pauseState(rows.length === 1 ? rows[0] : undefined, draft);
    } catch {
      next = 'unknown';
    }
    if (turn !== read.current) return;
    // Ignore an unchanged live refresh during a passkey prompt, but a new
    // revision permanently invalidates the signature in flight.
    if (writing.current && next === 'ready') return;
    sequence.current++;
    setStatus(next);
  }, [api, account, generation, mandate.id, draft]);
  useLayoutEffect(() => {
    void reload();
    return () => { sequence.current++; read.current++; };
  }, [reload, hasPasskey]);
  useLiveReload('mandates', reload);

  // At the scheduled time let the server decide whether the rule has
  // resumed. A timer alone never changes its status or signs a resume.
  useEffect(() => {
    if (status !== 'ready' && status !== 'paused') return;
    const deadline = Date.parse(resume ?? mandate.expires_at);
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) void reload();
      else timer = setTimeout(check, Math.min(remaining, 2_000_000_000));
    };
    check();
    return () => clearTimeout(timer);
  }, [status, resume, mandate.expires_at, reload]);

  async function confirm() {
    if (status !== 'ready' || writing.current) return;
    writing.current = true;
    read.current++;
    const turn = ++sequence.current;
    setStatus('saving');
    setError(undefined);
    let sent = false;
    try {
      assertConfirmationSession(generation, account);
      if (Date.parse(resume ?? mandate.expires_at) <= Date.now()) return setStatus('changed');
      const signature = resume && hasPasskey
        ? await signStepUp(api, MANDATE_STEP_UP_PURPOSE, `pause-until:${draft.artifact_id}`, generation, account)
        : undefined;
      if (turn !== sequence.current) return;
      assertConfirmationSession(generation, account);
      if (Date.parse(resume ?? mandate.expires_at) <= Date.now()) return setStatus('changed');
      // The backend resolves both the mandate and the timestamp from this
      // exact saved turn. No terms or edited dates come from the browser.
      sent = true;
      const row = await api.mandates.pauseFromChat(draft.artifact_id, signature);
      assertConfirmationSession(generation, account);
      if (turn !== sequence.current) return;
      if (pauseState(row, draft) === 'paused') setStatus('paused');
      else setStatus('unknown');
    } catch (error) {
      if (turn !== sequence.current) return;
      if (!sent) {
        setError(actionErrorKey(error));
        setStatus('ready');
      } else if (error instanceof DeskApiError && error.status === 409) {
        setStatus('changed');
      } else {
        // A lost response can follow a successful pause. Check before offering a retry.
        setStatus('unknown');
      }
    } finally {
      if (turn === sequence.current) read.current++;
      writing.current = false;
    }
  }

  if (status === 'paused') return (
    <p data-testid="mandate-paused" role="status" className="mt-1">
      {when ? t('pauseChat.scheduled', { when }) : t('pauseChat.paused')}
    </p>
  );
  if (status === 'unknown') return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <p role="status">{t('pauseChat.unknown')}</p>
      <button type="button" className={secondaryButtonClass} onClick={() => { setStatus('checking'); void reload(); }}>
        {t('ladder.refreshStatus')}
      </button>
    </div>
  );
  if (status === 'changed') return <p className="mt-2" role="status">{t('pauseChat.changed')}</p>;
  // Reserve the review's wrapped height during verification. Otherwise the
  // confirm button can appear below the fold after chat follows the reply.
  const checking = status === 'checking';
  return <>
    <p id={description} className={checking ? 'mt-1 invisible' : 'mt-1'} aria-hidden={checking}>{when ? t('pauseChat.timed', { when }) : t('pauseChat.indefinite')}</p>
    {status !== 'ready' ? <p role="status" className="mt-2 flex min-h-11 items-center">{t(`pauseChat.${status}`)}</p>
      : <button type="button" data-testid="confirm-mandate-pause" className={`${primaryButtonClass} mt-2`}
      aria-describedby={description} onClick={() => void confirm()}>
        {t('pauseChat.confirm')}
      </button>}
    <ErrorText message={errorKey ? t(errorKey) : null} />
  </>;
}

export function MandatePauseReply({ artifact }: { artifact: MandatePauseArtifact }) {
  const { t } = useTranslation('desk');
  const actions = useMandatePauseActions();
  const { mandate } = artifact;
  const buyer = mandate.kind === 'buyer_mandate';
  return (
    <div data-testid="mandate-pause-review" className="min-w-0 text-sm [overflow-wrap:anywhere]">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <strong className="font-semibold">{mandate.label}</strong>
        <span className="text-slate-600 dark:text-slate-300">{t('priceCheck.market', {
          product: formatMarketProduct(mandate.rules.market_product), point: mandate.rules.delivery_point, nest: false,
        })}</span>
      </p>
      <details>
        <summary className="cursor-pointer py-2 text-[var(--desk-accent)]">
          {t(buyer ? 'pauseChat.buy' : 'pauseChat.sell', {
            quantity: formatDecimal(mandate.max_order_qty_mt), daily: formatDecimal(mandate.max_daily_qty_mt),
            price: formatUsdDecimal(buyer ? mandate.max_price_usd : mandate.spread_over_index_usd),
          })}
        </summary>
        <MandateLimits mandate={mandate} />
      </details>
      {actions && <PauseReview key={canonicalJson({ ...artifact, mandate: { ...mandate } })} draft={artifact} actions={actions} />}
    </div>
  );
}
