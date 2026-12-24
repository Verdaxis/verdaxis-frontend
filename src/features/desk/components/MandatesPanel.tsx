import React, { useMemo, useState } from 'react';
import { KeyRound, Pause, Play, Plus, ShieldOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '../../../components/ui/InfoTip';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities, DeskMandate, MandateKind } from '../api/deskTypes';
import { MARKET_PRODUCT_LABELS } from '../../../utils/marketProduct';
import { compareDecimals } from '../format';
import { useDeskResource } from '../hooks/useDeskResource';
import { useLiveReload } from '../hooks/useDeskLive';
import { actionErrorKey } from './DeskActionsContext';
import { LoadError } from './LoadError';
import { ConfirmDialog } from './artifacts/ConfirmDialog';
import {
  ArtifactFrame,
  ErrorText,
  StatusBadge,
  TermList,
  dangerSecondaryButtonClass,
  primaryButtonClass,
  secondaryButtonClass,
} from './artifacts/cardParts';
import { useMandateTerms } from './artifacts/mandateTerms';
import { useFieldProblem, type FieldProblem } from './fieldProblem';
import {
  PRODUCT_CODES,
  SIGNED_DECIMAL,
  fieldLabelClass,
  inputClass,
  isPositiveDecimalUpTo,
  sectionClass,
} from './formParts';
import { createMandateActions, type MandateActions, type NewMandate } from './mandateActions';

// The limits of the `desk_mandates` columns, as exact decimal strings.
const MAX_ORDER_QTY_MT = '100000';
const MAX_DAILY_QTY_MT = '500000';
const MAX_PRICE_USD = '100000';
const MAX_LABEL_LENGTH = 120;
/** A new mandate expires after this many days unless the user picks another date. */
const DEFAULT_EXPIRY_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A buyer creates buyer mandates; a supplier creates supplier quote rules. */
export const mandateKindFor = (role: DeskCapabilities['role']): MandateKind => (
  role === 'SUPPLIER' ? 'supplier_quote_rule' : 'buyer_mandate'
);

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

/** The first problem in the draft, or null when the draft is valid. */
export function mandateDraftProblem(
  draft: MandateDraft,
  kind: MandateKind,
  now: Date,
): FieldProblem<keyof MandateDraft> | null {
  const problem = (field: keyof MandateDraft, name: string = field) => ({ field, key: `mandates.errors.${name}` });
  const label = draft.label.trim();
  if (label.length === 0 || label.length > MAX_LABEL_LENGTH) return problem('label');
  if (draft.product === '') return problem('product');
  if (draft.hub.trim() === '') return problem('hub');
  const maxOrder = draft.maxOrder.trim();
  const maxDaily = draft.maxDaily.trim();
  if (!isPositiveDecimalUpTo(maxOrder, MAX_ORDER_QTY_MT)) return problem('maxOrder');
  if (!isPositiveDecimalUpTo(maxDaily, MAX_DAILY_QTY_MT)) return problem('maxDaily');
  if (compareDecimals(maxOrder, maxDaily) === 1) return problem('maxOrder', 'orderAboveDaily');
  if (kind === 'buyer_mandate' && !isPositiveDecimalUpTo(draft.maxPrice.trim(), MAX_PRICE_USD)) {
    return problem('maxPrice');
  }
  if (kind === 'supplier_quote_rule') {
    if (!SIGNED_DECIMAL.test(draft.spread.trim())) return problem('spread');
    const lastLook = draft.lastLook.trim();
    if (lastLook !== '' && !isPositiveDecimalUpTo(lastLook, MAX_ORDER_QTY_MT)) return problem('lastLook');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.expiresOn) || Date.parse(expiryInstant(draft.expiresOn)) <= now.getTime()) {
    return problem('expiresOn', 'expiry');
  }
  return null;
}

const optional = (value: string) => (value.trim() === '' ? null : value.trim());

/** The create request of a valid draft. */
export function mandateFromDraft(draft: MandateDraft, kind: MandateKind, clientRequestId: string): NewMandate {
  const isBuyer = kind === 'buyer_mandate';
  return {
    kind,
    label: draft.label.trim(),
    rules: { market_product: draft.product, delivery_point: draft.hub.trim() },
    max_order_qty_mt: draft.maxOrder.trim(),
    max_daily_qty_mt: draft.maxDaily.trim(),
    max_price_usd: isBuyer ? draft.maxPrice.trim() : null,
    spread_over_index_usd: isBuyer ? null : draft.spread.trim(),
    last_look_threshold_mt: isBuyer ? null : optional(draft.lastLook),
    expires_at: expiryInstant(draft.expiresOn),
    client_request_id: clientRequestId,
  };
}

interface MandateFormProps {
  kind: MandateKind;
  actions: MandateActions;
  onCreated: (mandate: DeskMandate) => void;
  onCancel: () => void;
}

/** The form of a new mandate, then a dialog that activates it. */
const MandateForm: React.FC<MandateFormProps> = ({ kind, actions, onCreated, onCancel }) => {
  const { t } = useTranslation('desk');
  const [draft, setDraft] = useState<MandateDraft>(() => emptyDraft(new Date()));
  const [review, setReview] = useState<NewMandate | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  // One ID for every attempt of the same terms, so the server can drop a repeated create.
  const [clientRequestId, setClientRequestId] = useState(() => crypto.randomUUID());
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<keyof MandateDraft>();
  const isBuyer = kind === 'buyer_mandate';

  const setField = (field: keyof MandateDraft, value: string) => {
    setClientRequestId(crypto.randomUUID());
    setProblem(null);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const problem = mandateDraftProblem(draft, kind, new Date());
    setProblem(problem);
    if (!problem) setReview(mandateFromDraft(draft, kind, clientRequestId));
  };

  const activate = async (mandate: NewMandate) => {
    setBusy(true);
    setErrorKey(null);
    try {
      onCreated(await actions.createMandate(mandate));
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setBusy(false);
    }
  };

  const text = (field: keyof MandateDraft, decimal = false, hint?: string) => (
    <div>
      <label className={fieldLabelClass}>
        {t(`mandates.fields.${field}`)}
        <input
          className={inputClass}
          value={draft[field]}
          inputMode={decimal ? 'decimal' : undefined}
          onChange={(event) => setField(field, event.target.value)}
          aria-describedby={hint && `mandate-${field}-hint`}
          {...invalidProps(field)}
        />
      </label>
      {hint && <p id={`mandate-${field}-hint`} className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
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
        <div>
          <label className={fieldLabelClass}>
            {t('mandates.fields.product')}
            <select
              className={inputClass}
              value={draft.product}
              onChange={(event) => setField('product', event.target.value)}
              {...invalidProps('product')}
            >
              <option value="">{t('mandates.chooseProduct')}</option>
              {PRODUCT_CODES.map((product) => (
                <option key={product} value={product}>{MARKET_PRODUCT_LABELS[product]}</option>
              ))}
            </select>
          </label>
          {problemText('product')}
        </div>
        {text('hub')}
        {text('maxOrder', true)}
        {text('maxDaily', true)}
        {isBuyer ? text('maxPrice', true) : text('spread', true)}
        {!isBuyer && text('lastLook', true, t('mandates.lastLookHint'))}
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
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>{t('actions.cancel')}</button>
        <button type="submit" className={primaryButtonClass}>{t('mandates.review')}</button>
      </div>
      {review && (
        <ActivationDialog
          mandate={review}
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
  busy: boolean;
  errorKey: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

const ActivationDialog: React.FC<ActivationDialogProps> = ({ mandate, busy, errorKey, onCancel, onConfirm }) => {
  const { t } = useTranslation('desk');
  const terms = useMandateTerms(mandate);
  const isBuyer = mandate.kind === 'buyer_mandate';
  return (
    <ConfirmDialog
      title={t(isBuyer ? 'mandate.activateTitleBuyer' : 'mandate.activateTitleSupplier')}
      description={t('mandate.activateDescription')}
      confirmLabel={t('mandate.activate')}
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      <p className="mb-2 text-sm font-semibold">{mandate.label}</p>
      <TermList terms={terms} />
      <ErrorText message={errorKey ? t(errorKey) : null} />
    </ConfirmDialog>
  );
};

type MandateChange = 'pause' | 'resume' | 'revoke';

interface MandateItemProps {
  mandate: DeskMandate;
  actions: MandateActions;
  onChanged: (mandate: DeskMandate) => void;
}

const MandateItem: React.FC<MandateItemProps> = ({ mandate, actions, onChanged }) => {
  const { t } = useTranslation('desk');
  const terms = useMandateTerms(mandate);
  const [busy, setBusy] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const isLive = mandate.status === 'active' || mandate.status === 'paused';

  const change = async (kind: MandateChange) => {
    const run = {
      pause: actions.pauseMandate,
      resume: actions.resumeMandate,
      revoke: actions.revokeMandate,
    }[kind];
    setBusy(true);
    setErrorKey(null);
    try {
      onChanged(await run(mandate.id));
      setRevokeOpen(false);
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ArtifactFrame
      testId="desk-mandate"
      title={mandate.label}
      subtitle={t(`mandate.kinds.${mandate.kind}`)}
      badge={<StatusBadge status={mandate.status} />}
    >
      <TermList terms={terms} />
      {isLive && (
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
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
              type="button"
              className={secondaryButtonClass}
              disabled={busy}
              onClick={() => void change('pause')}
            >
              <Pause aria-hidden="true" className="h-4 w-4" />
              {t('mandates.pause')}
            </button>
          ) : (
            <button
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
      {!revokeOpen && <ErrorText message={errorKey ? t(errorKey) : null} />}
      {revokeOpen && (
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
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </ArtifactFrame>
  );
};

interface MandatesPanelProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
}

/**
 * The user's buyer mandates or supplier quote rules: create, pause, resume
 * and revoke. It is mounted only when the server offers proactive features.
 */
export const MandatesPanel: React.FC<MandatesPanelProps> = ({ api, capabilities }) => {
  const { t } = useTranslation('desk');
  const mandates = useDeskResource(api.mandates.list);
  const { setData } = mandates;
  useLiveReload('mandates', mandates.reload);
  const [formOpen, setFormOpen] = useState(false);
  const kind = mandateKindFor(capabilities.role);
  const actions = useMemo(
    () => createMandateActions({ api, hasPasskey: capabilities.has_passkey }),
    [api, capabilities.has_passkey],
  );

  const replace = (mandate: DeskMandate) => {
    setData((current) => {
      const others = (current ?? []).filter((entry) => entry.id !== mandate.id);
      return [mandate, ...others];
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-slate-600 dark:text-slate-300">
        {t(kind === 'buyer_mandate' ? 'mandates.buyerIntro' : 'mandates.supplierIntro')}
      </p>
      {capabilities.has_passkey && (
        <p className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
          <KeyRound aria-hidden="true" className="h-3.5 w-3.5" />
          {t('mandates.passkeyNote')}
        </p>
      )}
      {mandates.state === 'loading' && mandates.data === null && (
        <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>
      )}
      {mandates.state === 'error' && <LoadError message={t('mandates.loadError')} onRetry={mandates.reload} />}
      {mandates.state === 'ready' && mandates.data?.length === 0 && (
        <p className="text-sm text-slate-600 dark:text-slate-300">{t('orders.mandatesEmpty')}</p>
      )}
      <ul className="flex flex-col gap-2">
        {(mandates.data ?? []).map((mandate) => (
          <li key={mandate.id}><MandateItem mandate={mandate} actions={actions} onChanged={replace} /></li>
        ))}
      </ul>
      {formOpen ? (
        <MandateForm
          kind={kind}
          actions={actions}
          onCreated={(mandate) => {
            replace(mandate);
            setFormOpen(false);
          }}
          onCancel={() => setFormOpen(false)}
        />
      ) : (
        <div>
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={capabilities.paused}
            onClick={() => setFormOpen(true)}
          >
            <Plus aria-hidden="true" className="h-4 w-4" />
            {t(kind === 'buyer_mandate' ? 'mandates.newBuyer' : 'mandates.newSupplier')}
          </button>
        </div>
      )}
    </div>
  );
};
