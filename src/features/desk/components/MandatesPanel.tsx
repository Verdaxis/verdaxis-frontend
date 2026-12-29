import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { KeyRound, MessageCircle, Pause, Play, Plus, ShieldOff, SquarePen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '../../../components/ui/InfoTip';
import { formatOrderExpiry } from '../../../utils/fuel';
import { formatMarketProduct } from '../../../utils/marketProduct';
import { getAuthGeneration } from '../../../services/authToken';
import type { ReceiptRule } from './artifacts/ExecutionReceiptCard';
import { DeskApiError, type DeskApi } from '../api/deskApi';
import { strategyError } from '../api/accumulation';
import type { AccumulationStrategy, DeskCapabilities, DeskMandate, MandateKind } from '../api/deskTypes';
import { compareDecimals, formatDecimal } from '../format';
import { useDeskResource } from '../hooks/useDeskResource';
import { useLiveReload } from '../hooks/useDeskLive';
import { DeskReloadOwner } from '../hooks/pendingTurn';
import { DeskDraftScope, useMandateDraft } from './DeskDraftScope';
import { DeskMarketFields, useDeskMarket } from './DeskMarketFields';
import { assertConfirmationSession, actionErrorKey, ConfirmNotSentError, mandateActivationKind } from './DeskActionsContext';
import { LoadError } from './LoadError';
import { useFieldProblem, type FieldProblem } from './fieldProblem';
import { ConfirmDialog } from './artifacts/ConfirmDialog';
import {
  ArtifactFrame,
  ErrorText,
  StatusBadge,
  dangerSecondaryButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from './artifacts/cardParts';
import { marketTerms } from './artifacts/MarketQuestion';
import { MandateLimits } from './artifacts/MandateLimits';
import {
  MAX_ORDER_QTY_MT, activationDescriptionKey, belowCurrentLot, keepMandateStatus, newMandateOrderError,
} from './artifacts/mandateTerms';
import {
  SIGNED_DECIMAL,
  fieldLabelClass,
  hintClass,
  inputClass,
  isPositiveDecimalUpTo,
  sectionClass,
} from './formParts';
import { useMandateReview } from './useMandateReview';
import { createMandateActions, type MandateActions, type NewMandate } from './mandateActions';

// The limits of the `desk_mandates` columns, as exact decimal strings.
const MAX_SPREAD_USD = '100000';
const MAX_LABEL_LENGTH = 120;
/** A new mandate expires after this many days unless the user picks another date. */
const DEFAULT_EXPIRY_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
// The API measures the lifetime to 23:59:59 UTC on the selected date.
const MIN_LIFETIME_MS = 60_000;
const MAX_LIFETIME_MS = 366 * DAY_MS;

/** The UTC calendar date `days` from `now`, as `YYYY-MM-DD`. */
const utcDateAfter = (now: Date, days: number) => new Date(now.getTime() + days * DAY_MS).toISOString().slice(0, 10);

/** A mandate is valid to the end of its expiry day in UTC. */
const expiryInstant = (date: string) => `${date}T23:59:59Z`;

export interface MandateDraft {
  label: string;
  product: string;
  hub: string;
  maxOrder: string;
  maxDaily: string;
  maxPrice: string;
  pacing?: AccumulationStrategy['pacing'] | '';
  target?: string;
  participation?: string;
  spread: string;
  lastLook: string;
  expiresOn: string;
}

const emptyDraft = (now: Date): MandateDraft => ({
  label: '',
  product: '',
  hub: '',
  maxOrder: '',
  maxDaily: '',
  maxPrice: '',
  spread: '',
  lastLook: '',
  expiresOn: utcDateAfter(now, DEFAULT_EXPIRY_DAYS),
});

// The manual form and chat use the same immutable order checks.
const orderProblemFields: Record<string, keyof MandateDraft> = {
  'mandates.errors.product': 'product',
  'mandates.errors.unsupportedProduct': 'product',
  'mandates.errors.hub': 'hub',
  'mandates.errors.maxOrder': 'maxOrder',
  'mandates.errors.maxDaily': 'maxDaily',
  'mandates.errors.orderAboveDaily': 'maxOrder',
  'mandates.errors.maxPrice': 'maxPrice',
  'mandates.errors.pacing': 'pacing',
  'mandates.errors.target': 'target',
  'mandates.errors.participation': 'participation',
};

/** The first problem in the draft, or null when the draft is valid. */
export function mandateDraftProblem(
  draft: MandateDraft,
  kind: MandateKind,
  now: Date,
): FieldProblem<keyof MandateDraft> | null {
  const problem = (field: keyof MandateDraft, name: string = field) => ({ field, key: `mandates.errors.${name}` });
  const label = draft.label.trim();
  // Match the server's Unicode character count, including supplementary characters.
  if (!label || [...label].length > MAX_LABEL_LENGTH || /\p{Cc}/u.test(label)) return problem('label');
  const orderError = newMandateOrderError(mandateFromDraft(draft, kind, ''));
  if (orderError) return { field: orderProblemFields[orderError], key: orderError };
  const spread = draft.spread.trim();
  if ((kind === 'supplier_quote_rule' || spread !== '')
    && (!SIGNED_DECIMAL.test(spread) || compareDecimals(spread.replace(/^-/, ''), MAX_SPREAD_USD) === 1)) {
    return problem('spread');
  }
  const lastLook = draft.lastLook.trim();
  if (lastLook !== '' && !isPositiveDecimalUpTo(lastLook, MAX_ORDER_QTY_MT)) return problem('lastLook');
  const expiry = Date.parse(expiryInstant(draft.expiresOn));
  const lifetime = expiry - now.getTime();
  if (
    !Number.isFinite(expiry)
    || new Date(expiry).toISOString().slice(0, 10) !== draft.expiresOn
    || lifetime <= MIN_LIFETIME_MS
    || lifetime > MAX_LIFETIME_MS
  ) return problem('expiresOn', 'expiry');
  return null;
}

const optional = (value: string) => (value.trim() === '' ? null : value.trim());

/** The create request of a valid draft. */
export function mandateFromDraft(draft: MandateDraft, kind: MandateKind, clientRequestId: string): NewMandate {
  const isBuyer = kind === 'buyer_mandate';
  return {
    kind,
    label: draft.label.trim(),
    rules: {
      market_product: draft.product, delivery_point: draft.hub.trim(),
      ...(draft.pacing && { accumulation: {
        pacing: draft.pacing,
        target_mt: draft.target?.trim() ?? '',
        participation_pct: draft.participation?.trim() ?? '',
      } }),
    },
    max_order_qty_mt: draft.maxOrder.trim(),
    max_daily_qty_mt: draft.maxDaily.trim(),
    max_price_usd: isBuyer ? draft.maxPrice.trim() : null,
    spread_over_index_usd: optional(draft.spread),
    last_look_threshold_mt: optional(draft.lastLook),
    expires_at: expiryInstant(draft.expiresOn),
    client_request_id: clientRequestId,
  };
}

interface MandateFormProps {
  strategies: boolean;
  kind: MandateKind;
  saved: ReturnType<typeof useMandateDraft>;
  actions: MandateActions;
  onCreated: (mandate: DeskMandate) => void;
  onCancel: () => void;
}

/** The form of a new mandate, then a dialog that activates it. */
const MandateForm: React.FC<MandateFormProps> = ({ kind, saved, actions, onCreated, onCancel, strategies }) => {
  const { t } = useTranslation('desk');
  const [draft, setDraft] = useState<MandateDraft>(() => saved.fields ?? emptyDraft(new Date()));
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<keyof MandateDraft>();
  const lastLookHint = React.useId();
  const attempted = useRef(false);
  const market = useDeskMarket(draft, { product: true, hub: true, mandate: true });
  const lotNote = market.minimumLot && belowCurrentLot(draft.maxOrder.trim(), market.minimumLot)
    ? t('mandates.belowLot', { minimum: formatDecimal(market.minimumLot) }) : null;
  const [review, setReview] = useState<NewMandate | null>(null);
  // If a rollout changes while editing, never send a broader unpaced order.
  const blocked = !!market.issue || (!!draft.pacing && !strategies);
  const trackReview = useMandateReview(review, !blocked, actions);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  // Reuse the same ID even if a lost response led the user to edit and
  // restore the terms. The IDs belong only to this open creation form.
  const reviewedIds = useRef(new Map<string, string>());
  const isBuyer = kind === 'buyer_mandate';

  // A late catalog read can rule out a lane entered while loading. Keep
  // the draft so the user can select a new port and review the new terms.
  useEffect(() => {
    if (blocked && !busy) setReview(null);
  }, [blocked, busy]);

  const setField = (field: keyof MandateDraft, value: string) => {
    setProblem(null);
    const next = { ...draft, [field]: value };
    setDraft(next);
    if (!attempted.current) saved.keep(next);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (review || busy) return;
    const problem = mandateDraftProblem(draft, kind, new Date());
    setProblem(problem);
    setErrorKey(null);
    if (problem || blocked) return;
    const terms = mandateFromDraft(draft, kind, '');
    const key = JSON.stringify(terms);
    const id = reviewedIds.current.get(key) ?? crypto.randomUUID();
    reviewedIds.current.set(key, id);
    setReview({ ...terms, client_request_id: id });
  };

  const activate = async (mandate: NewMandate) => {
    if (busy) return;
    // After an attempt, retries must stay with this form's request IDs.
    // A lost response must never turn into a fresh request on another visit.
    attempted.current = true;
    saved.keep();
    setBusy(true);
    setErrorKey(null);
    try {
      onCreated(await actions.createMandate(mandate, trackReview()));
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setBusy(false);
    }
  };

  const text = (field: keyof MandateDraft, decimal = false, label: string = field) => (
    <div>
      <label className={fieldLabelClass}>
        {t(`mandates.fields.${label}`)}
        <input
          className={inputClass}
          autoFocus={field === 'label'}
          value={draft[field] ?? ''}
          aria-describedby={field === 'lastLook' ? lastLookHint : undefined}
          {...invalidProps(field)}
          inputMode={field === 'participation' ? 'numeric' : decimal ? 'decimal' : undefined}
          onChange={(event) => setField(field, event.target.value)}
        />
      </label>
      {field === 'lastLook' && <p id={lastLookHint} className={hintClass}>{t('mandates.lastLookHint')}</p>}
      {problemText(field)}
    </div>
  );

  const title = t(isBuyer ? 'mandates.newBuyer' : 'mandates.newSupplier');

  return (
    <form ref={formRef} onSubmit={submit} aria-label={title} className={sectionClass}>
      <div className="flex items-center gap-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        <InfoTip about={title} className="-my-1">{t(isBuyer ? 'mandates.buyerHint' : 'mandates.supplierHint')}</InfoTip>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {text('label')}
        <DeskMarketFields market={market} section="mandates" onChange={setField}
          invalidProps={invalidProps} problemText={problemText} />
        {text('maxOrder', true)}
        {text('maxDaily', true)}
        {isBuyer && text('maxPrice', true)}
        {/* Some mobile decimal keyboards omit the minus sign. */}
        {text('spread', false, isBuyer ? 'maxSpread' : 'spread')}
        {text('lastLook', true)}
        <div>
          <label className={fieldLabelClass}>
            {t('mandates.fields.expiresOn')}
            <input
              type="date"
              className={inputClass}
              value={draft.expiresOn}
              onChange={(event) => setField('expiresOn', event.target.value)}
              {...invalidProps('expiresOn')}
            />
          </label>
          {problemText('expiresOn')}
        </div>
        {isBuyer && strategies && (
          <>
            <div className="sm:col-span-2">
              <label className={fieldLabelClass}>
                {t('mandate.pacing')}
                <select className={inputClass} value={draft.pacing ?? ''} {...invalidProps('pacing')}
                  onChange={event => setField('pacing', event.target.value)}>
                  <option value="">{t('mandate.unpaced')}</option>
                  <option value="even">{t('mandate.even')}</option>
                  <option value="accelerating">{t('mandate.accelerating')}</option>
                </select>
              </label>
              {problemText('pacing')}
            </div>
            {draft.pacing && <>
              {text('target', true)}
              {text('participation')}
              <p className={`${hintClass} sm:col-span-2`}>{t('mandate.strategyHint')}</p>
            </>}
          </>
        )}
        {draft.pacing && !strategies && <ErrorText message={t('mandate.activationUnavailable')} />}
      </div>
      {lotNote && <p className={hintClass}>{lotNote}</p>}
      {!review && <ErrorText message={errorKey ? t(errorKey) : null} />}
      <div className="flex justify-end gap-2">
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>{t('actions.cancel')}</button>
        <button type="submit" className={primaryButtonClass} disabled={blocked}>
          {t('mandates.review')}
        </button>
      </div>
      {review && !blocked && (
        <ActivationDialog
          mandate={review}
          lotNote={lotNote}
          busy={busy}
          errorKey={errorKey}
          onCancel={() => {
            setErrorKey(null);
            setReview(null);
          }}
          onConfirm={() => void activate(review)}
        />
      )}
    </form>
  );
};

interface ActivationDialogProps {
  mandate: NewMandate;
  lotNote: string | null;
  busy: boolean;
  errorKey: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

const ActivationDialog: React.FC<ActivationDialogProps> = ({ mandate, lotNote, busy, errorKey, onCancel, onConfirm }) => {
  const { t } = useTranslation('desk');
  const isBuyer = mandate.kind === 'buyer_mandate';
  return (
    <ConfirmDialog
      title={t(isBuyer ? 'mandate.activateTitleBuyer' : 'mandate.activateTitleSupplier')}
      description={t(activationDescriptionKey(mandate))}
      confirmLabel={t('mandate.activate')}
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      <p className="mb-2 text-sm font-semibold">{mandate.label}</p>
      <MandateLimits mandate={mandate} activationReview />
      {lotNote && <p className={hintClass}>{lotNote}</p>}
      <ErrorText message={errorKey ? t(errorKey) : null} />
    </ConfirmDialog>
  );
};

type MandateChange = 'pause' | 'resume' | 'keep' | 'revoke';

interface MandateItemProps {
  startInChat?: (text: string) => void;
  mandate: DeskMandate;
  compact: boolean;
  canResume: boolean;
  actions: MandateActions;
  onChanged: (mandate: DeskMandate) => void;
  onResult: (result: { id: string }) => void;
  onRefresh: () => Promise<void>;
}

// A live change must not turn a held Space on Pause into a click on Resume.
// Give each action its own button and keep the keyboard on the same rule
// when the focused control leaves. A duplicate update keeps the same button.
function focusRuleOnRemoval(button: HTMLButtonElement | null) {
  if (!button) return;
  return () => {
    if (document.activeElement === button) button.closest('li')?.focus({ preventScroll: true });
  };
}

const MandateItem: React.FC<MandateItemProps> = ({
  mandate, compact, canResume, actions, onChanged, onResult, onRefresh, startInChat,
}) => {
  const { t, i18n } = useTranslation('desk');
  const [busy, setBusy] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const isLive = mandate.status === 'active' || mandate.status === 'paused';

  const strategy = !strategyError(mandate) && mandate.rules?.accumulation;
  const scheduled = mandate.status === 'paused' && mandate.resume_at;
  const market = startInChat && canResume && mandate.status === 'active'
    && marketTerms(mandate.rules?.market_product ?? '', 'SPOT', [mandate.rules?.delivery_point ?? '']);
  const trackReview = useMandateReview(mandate, canResume, actions);
  useEffect(() => setErrorKey(null), [mandate.status]);

  // Another tab can revoke this rule while its review is open. Both the
  // dialog and its opener disappear. Use the same focus check as a local
  // result, and forget the old review so a later reload cannot reopen it.
  useLayoutEffect(() => {
    if (revokeOpen && !isLive) {
      setRevokeOpen(false);
      onResult({ id: mandate.id });
    }
  }, [revokeOpen, isLive, mandate.id, onResult]);

  const change = async (kind: MandateChange) => {
    const current = trackReview();
    const run = {
      pause: () => actions.pauseMandate(mandate.id),
      keep: () => actions.keepPaused(mandate.id, mandate.updated_at),
      resume: () => actions.resumeMandate(mandate.id, mandate.updated_at, current),
      revoke: () => actions.revokeMandate(mandate.id, current),
    }[kind];
    setBusy(true);
    setErrorKey(null);
    try {
      onChanged(await run());
      setRevokeOpen(false);
    } catch (error) {
      // A mixed deployment may reject the versioned request. Refresh the
      // rule but never retry a resume without its precondition.
      const incompatible = (kind === 'resume' || kind === 'keep') && error instanceof DeskApiError && error.status === 422;
      setErrorKey(incompatible ? 'errors.conflict' : actionErrorKey(error));
      // The write may have committed before the connection was lost.
      if (!(error instanceof ConfirmNotSentError)) void onRefresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ArtifactFrame
      testId="desk-mandate"
      title={mandate.label}
      badge={<StatusBadge status={mandate.status} />}
    >
      {scheduled && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 rounded-lg bg-amber-50 px-3 py-1 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          <p role="status" data-testid="mandate-resume-schedule">
            {t('pauseChat.scheduled', { when: formatOrderExpiry(scheduled, i18n.language, undefined, true) })}
          </p>
          <button type="button" data-testid="keep-mandate-paused" className="min-h-11 font-semibold underline"
            ref={focusRuleOnRemoval} disabled={busy} onClick={() => void change('keep')}>
            {t('pauseChat.keep')}
          </button>
        </div>
      )}
      {compact ? (
        <details>
          <summary className="min-h-11 cursor-pointer py-2 text-sm text-[var(--desk-accent)]">
            {t(strategy ? 'mandate.summary' : 'orderChat.summary', {
              market: t('priceCheck.market', {
                product: formatMarketProduct(mandate.rules?.market_product) || t('mandate.anyProduct'),
                point: mandate.rules?.delivery_point || t('mandate.anyHub'),
              }),
              quantity: formatDecimal(strategy ? strategy.target_mt : mandate.max_order_qty_mt),
            })}
          </summary>
          <MandateLimits mandate={mandate} showNote={isLive} />
        </details>
      ) : <MandateLimits mandate={mandate} showNote={isLive} />}
      {isLive && (
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          {market && startInChat && (
            <button type="button" data-testid="start-mandate-pause" disabled={busy}
              className="mr-auto inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-[var(--desk-accent)] hover:underline"
              onClick={() => startInChat(t(mandate.kind === 'buyer_mandate' ? 'pauseChat.buyerPrompt' : 'pauseChat.supplierPrompt', market))}>
              <MessageCircle aria-hidden="true" size={16} />
              {t('pauseChat.start')}
            </button>
          )}
          <button
            ref={focusRuleOnRemoval}
            type="button"
            className={dangerSecondaryButtonClass}
            disabled={busy}
            onClick={() => {
              setErrorKey(null);
              setRevokeOpen(true);
            }}
          >
            <ShieldOff aria-hidden="true" className="h-4 w-4" />
            {t('mandates.revoke')}
          </button>
          {mandate.status === 'active' ? (
            <button
              key="pause"
              ref={focusRuleOnRemoval}
              type="button"
              className={secondaryButtonClass}
              disabled={busy}
              onClick={() => void change('pause')}
            >
              <Pause aria-hidden="true" className="h-4 w-4" />
              {t('mandates.pause')}
            </button>
          ) : canResume && (
            <button
              key="resume"
              ref={focusRuleOnRemoval}
              type="button"
              className={secondaryButtonClass}
              disabled={busy}
              onClick={() => void change('resume')}
            >
              <Play aria-hidden="true" className="h-4 w-4" />
              {t('mandates.resume')}
            </button>
          )}
        </div>
      )}
      {isLive && !revokeOpen && <ErrorText message={errorKey ? t(errorKey) : null} />}
      {revokeOpen && isLive && (
        <ConfirmDialog
          title={t('mandates.revokeTitle')}
          description={t('mandates.revokeDescription')}
          confirmLabel={t('mandates.revoke')}
          tone="danger"
          busy={busy}
          onCancel={() => setRevokeOpen(false)}
          onConfirm={() => void change('revoke')}
        >
          <p className="text-sm font-semibold">{mandate.label}</p>
          <MandateLimits mandate={mandate} showNote={false} />
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </ArtifactFrame>
  );
};

interface MandatesPanelProps {
  receipt?: ReceiptRule;
  showAll?: () => void;
  startInChat?: (text: string) => void;
  onEditing?: (open: boolean) => void;
  api: DeskApi;
  capabilities: DeskCapabilities;
}

/**
 * A trader can still pause or revoke stored mandates when activation is off.
 */
export const MandatesPanel: React.FC<MandatesPanelProps> = props => (
  <DeskDraftScope><ScopedMandatesPanel {...props} /></DeskDraftScope>
);

const ScopedMandatesPanel: React.FC<MandatesPanelProps> = ({ api, capabilities, receipt, showAll, onEditing, startInChat }) => {
  const { t } = useTranslation('desk');
  const account = useContext(DeskReloadOwner);
  const [generation] = useState(getAuthGeneration);
  const heading = useRef<HTMLHeadingElement>(null);
  const visit = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!receipt) return;
    heading.current?.focus();
    const controller = new AbortController();
    visit.current = controller;
    return () => controller.abort();
  }, [receipt]);
  // A live snapshot can already be on its way when the user changes a
  // mandate. Replace that read after a write, keeping the common case local.
  const reads = useRef(0);
  const list = useCallback(async () => {
    reads.current += 1;
    try {
      if (!receipt) return await api.mandates.list();
      const signal = visit.current!.signal;
      const check = () => {
        signal.throwIfAborted();
        assertConfirmationSession(generation, account);
      };
      check();
      let rows: DeskMandate[];
      try {
        rows = await api.mandates.list({ mandate_id: receipt.id }, signal);
      } catch (error) {
        // Only an older server rejecting the new query can fall back to
        // the bounded list. Never widen a missing or denied lookup.
        if (!(error instanceof DeskApiError) || error.status !== 422 || error.code !== 'INVALID_DESK_REQUEST') throw error;
        check();
        rows = await api.mandates.list({}, signal);
      }
      check();
      return rows;
    } finally {
      reads.current -= 1;
    }
  }, [api, receipt, account, generation]);
  const mandates = useDeskResource(list);
  const { setData } = mandates;
  useLiveReload('mandates', mandates.reload);
  const [form, setForm] = useState<'closed' | 'cancelled' | { epoch: number }>('closed');
  const [result, setResult] = useState<{ id: string }>();
  const resultItem = useRef<HTMLLIElement>(null);
  const kind = mandateActivationKind(capabilities);
  const saved = useMandateDraft(kind);
  const FormIcon = saved.fields ? SquarePen : Plus;
  // A sign-out must close even an open review before the next render.
  const editing = typeof form === 'object' && form.epoch === saved.epoch;
  useEffect(() => setForm('closed'), [kind]);
  useLayoutEffect(() => {
    if (!editing || !onEditing) return;
    onEditing(true);
    return () => onEditing(false);
  }, [editing, onEditing]);
  // The action button disappears after a change. Show the resulting
  // status unless the reader already moved to another control.
  useLayoutEffect(() => {
    const item = resultItem.current;
    if (!item || (document.activeElement !== document.body && !item.contains(document.activeElement))
      || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    item.focus({ preventScroll: true });
    item.scrollIntoView?.({ block: 'nearest' });
  }, [result]);
  const actions = useMemo(
    () => createMandateActions({ api, account, hasPasskey: capabilities.has_passkey,
      accumulationStrategies: capabilities.accumulation_strategies }),
    [account, api, capabilities.has_passkey, capabilities.accumulation_strategies],
  );

  const replace = (mandate: DeskMandate) => {
    setResult({ id: mandate.id });
    setData((current) => {
      const known = current?.find((entry) => entry.id === mandate.id);
      if (!current || !known) return [mandate, ...(current ?? [])];
      // The write response can itself arrive late, after a newer device update.
      if (keepMandateStatus(known, mandate)) return current;
      // Keep the changed rule in place when pausing, resuming or revoking.
      return current.map((entry) => entry.id === mandate.id ? mandate : entry);
    });
    if (reads.current > 0) void mandates.reload();
  };

  // Names can repeat. A stale or ambiguous list should never direct the
  // trader to controls for a different rule, even for the same market.
  let rows = mandates.data ?? [];
  if (receipt) {
    const matches = rows.filter(row => row?.id === receipt.id);
    const [match] = matches;
    rows = matches.length === 1 && match.kind === receipt.kind
      && match.rules?.market_product === receipt.market_product
      && match.rules?.delivery_point === receipt.delivery_point ? matches : [];
  }
  const buyer = receipt?.kind === 'buyer_mandate';

  // Re-read at the first scheduled restart. The server alone resumes a
  // rule, and its live updates also cover changes made on another device.
  const nextResume = Math.min(...rows.flatMap(row => row.status === 'paused' && row.resume_at
    ? [Date.parse(row.resume_at)] : []).filter(time => time > Date.now()));
  const reload = mandates.reload;
  useEffect(() => {
    if (!Number.isFinite(nextResume)) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const remaining = nextResume - Date.now();
      if (remaining <= 0) void reload();
      else timer = setTimeout(check, Math.min(remaining, 2_000_000_000));
    };
    check();
    return () => clearTimeout(timer);
  }, [nextResume, reload]);

  return (
    <div className="flex flex-col gap-2">
      {receipt && (
        <h2 ref={heading} tabIndex={-1} className="text-base font-semibold">
          {t(buyer ? 'receipt.orderMandate' : 'receipt.orderRule')}
        </h2>
      )}
      {mandates.state === 'loading' && !mandates.data && (
        <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>
      )}
      {!receipt && kind && (
        <p className="text-xs text-slate-600 dark:text-slate-300">
          {t(kind === 'buyer_mandate' ? 'mandates.buyerIntro' : 'mandates.supplierIntro')}
        </p>
      )}
      {kind && capabilities.has_passkey && (
        <p className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
          <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
          {t('mandates.passkeyNote')}
        </p>
      )}
      {mandates.state === 'error' && <LoadError message={t('mandates.loadError')} onRetry={mandates.reload} />}
      {mandates.state === 'ready' && !rows.length && (
        <p role={receipt ? 'status' : undefined} className="text-sm text-slate-600 dark:text-slate-300">
          {receipt ? t(buyer ? 'receipt.mandateMissing' : 'receipt.ruleMissing') : t('orders.mandatesEmpty')}
        </p>
      )}
      {!receipt && kind && (editing ? (
        <MandateForm
          key={kind}
          kind={kind}
          strategies={capabilities.accumulation_strategies === true}
          saved={saved}
          actions={actions}
          onCreated={(mandate) => {
            replace(mandate);
            setForm('closed');
          }}
          onCancel={() => {
            saved.keep();
            setForm('cancelled');
          }}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-x-4">
          {startInChat && (
            <button
              type="button"
              data-testid="start-mandate-chat"
              className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-[var(--desk-accent)] hover:underline"
              onClick={() => startInChat(t(kind === 'buyer_mandate' ? 'orderChat.mandatePrompt' : 'orderChat.rulePrompt'))}
            >
              <MessageCircle aria-hidden="true" size={16} />
              {t(kind === 'buyer_mandate' ? 'orderChat.mandate' : 'orderChat.rule')}
            </button>
          )}
          {startInChat && kind === 'buyer_mandate' && capabilities.accumulation_strategies === true && (
            <button type="button" className="min-h-11 text-sm font-semibold text-[var(--desk-accent)] hover:underline"
              onClick={() => startInChat(t('mandate.strategyPrompt'))}>
              {t('mandate.strategyChat')}
            </button>
          )}
          <button
            type="button"
            className={startInChat ? 'inline-flex min-h-11 items-center gap-1 text-sm text-slate-600 hover:underline dark:text-slate-300' : secondaryButtonClass}
            autoFocus={form === 'cancelled'}
            onClick={() => setForm({ epoch: saved.epoch })}
          >
            {(!startInChat || saved.fields) && <FormIcon aria-hidden="true" className="h-4 w-4" />}
            {saved.fields
              ? t(kind === 'buyer_mandate' ? 'mandates.continueBuyer' : 'mandates.continueSupplier')
              : startInChat ? t('orderChat.manual') : t(kind === 'buyer_mandate' ? 'mandates.newBuyer' : 'mandates.newSupplier')}
          </button>
        </div>
      ))}
      <ul className="flex flex-col gap-2">
        {rows.map((mandate) => (
          <li
            key={mandate.id}
            ref={result?.id === mandate.id ? resultItem : undefined}
            tabIndex={-1}
            className="scroll-mt-3 rounded-2xl"
          >
            <MandateItem
              mandate={mandate}
              startInChat={!editing && !receipt ? startInChat : undefined}
              compact={!receipt && (rows.length > 1 || !!startInChat) && mandate.status !== 'paused'}
              canResume={mandate.kind === kind && !strategyError(mandate)
                && (!mandate.rules?.accumulation || capabilities.accumulation_strategies === true)}
              actions={actions}
              onChanged={replace}
              onResult={setResult}
              onRefresh={mandates.reload}
            />
          </li>
        ))}
      </ul>
      {receipt && (
        <div><button type="button" className={secondaryButtonClass} onClick={showAll}>{t('receipt.showAll')}</button></div>
      )}
    </div>
  );
};
