import React, { useRef, useState } from 'react';
import { AlarmClock, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { foldAway } from '../../../components/motion/effects';
import { InfoTip } from '../../../components/ui/InfoTip';
import type { DeskApi } from '../api/deskApi';
import type { DeskTrigger, DeskTriggerInput, TriggerKind } from '../api/deskTypes';
import { MARKET_PRODUCT_LABELS, formatMarketProduct } from '../../../utils/marketProduct';
import { formatDateTime, formatDecimal } from '../format';
import { useDeskResource } from '../hooks/useDeskResource';
import { actionErrorKey } from './DeskActionsContext';
import { LoadError } from './LoadError';
import { ConfirmDialog } from './artifacts/ConfirmDialog';
import { ErrorText, primaryButtonClass, secondaryButtonClass } from './artifacts/cardParts';
import { useFieldProblem, type FieldProblem } from './fieldProblem';
import {
  PRODUCT_CODES,
  fieldLabelClass,
  hintClass,
  inputClass,
  isPositiveDecimalUpTo,
  sectionClass,
} from './formParts';

export const TRIGGER_KINDS: TriggerKind[] = [
  'price_below',
  'price_above',
  'compliant_savings',
  'bid_demand',
  'match_approval',
  'morning_brief',
];

/** The `config` key of a trigger's threshold. */
type ThresholdKey = 'threshold_usd_per_mt' | 'min_savings_usd_per_mt' | 'min_quantity_mt';

interface TriggerShape {
  /** True when the trigger watches one product (`config.market_product`). */
  product: boolean;
  /** True when the trigger watches one hub (`config.delivery_point`). */
  hub: boolean;
  threshold: ThresholdKey | null;
}

/** Which settings each trigger kind has; the rest of its `config` stays empty. */
export const TRIGGER_SHAPES: Record<TriggerKind, TriggerShape> = {
  price_below: { product: true, hub: true, threshold: 'threshold_usd_per_mt' },
  price_above: { product: true, hub: true, threshold: 'threshold_usd_per_mt' },
  compliant_savings: { product: true, hub: false, threshold: 'min_savings_usd_per_mt' },
  bid_demand: { product: true, hub: true, threshold: 'min_quantity_mt' },
  match_approval: { product: false, hub: false, threshold: null },
  morning_brief: { product: false, hub: false, threshold: null },
};

/** The largest threshold the form accepts, as an exact decimal: the same as the largest price or order quantity. */
const MAX_THRESHOLD = '100000';

/** Wait times between two alerts of one trigger, in minutes. The server's minimum is 1 minute. */
const COOLDOWN_MINUTES = [5, 15, 30, 60, 240, 1440];
const DEFAULT_COOLDOWN_SECONDS = 30 * 60;
const SECONDS_PER_MINUTE = 60;

export interface TriggerDraft {
  kind: TriggerKind;
  product: string;
  hub: string;
  threshold: string;
  cooldownSeconds: number;
  enabled: boolean;
}

const configText = (config: Record<string, unknown>, key: string) => (
  typeof config[key] === 'string' ? config[key] as string : ''
);

function draftFrom(trigger: DeskTrigger | null): TriggerDraft {
  if (!trigger) {
    return {
      kind: 'price_below',
      product: '',
      hub: '',
      threshold: '',
      cooldownSeconds: DEFAULT_COOLDOWN_SECONDS,
      enabled: true,
    };
  }
  const thresholdKey = TRIGGER_SHAPES[trigger.kind].threshold;
  return {
    kind: trigger.kind,
    product: configText(trigger.config, 'market_product'),
    hub: configText(trigger.config, 'delivery_point'),
    threshold: thresholdKey ? configText(trigger.config, thresholdKey) : '',
    cooldownSeconds: trigger.cooldown_seconds,
    enabled: trigger.enabled,
  };
}

/** The first problem in the draft, or null when it is valid. */
function triggerDraftProblem(draft: TriggerDraft): FieldProblem<keyof TriggerDraft> | null {
  const shape = TRIGGER_SHAPES[draft.kind];
  if (shape.product && draft.product === '') return { field: 'product', key: 'triggers.errors.product' };
  if (shape.hub && draft.hub.trim() === '') return { field: 'hub', key: 'triggers.errors.hub' };
  if (shape.threshold && !isPositiveDecimalUpTo(draft.threshold.trim(), MAX_THRESHOLD)) {
    return { field: 'threshold', key: 'triggers.errors.threshold' };
  }
  return null;
}

/** The trigger `config` of a valid draft: exact decimal strings, only the keys of its kind. */
export function triggerConfig(draft: TriggerDraft): Record<string, string> {
  const shape = TRIGGER_SHAPES[draft.kind];
  const config: Record<string, string> = {};
  if (shape.product) config.market_product = draft.product;
  if (shape.hub) config.delivery_point = draft.hub.trim();
  if (shape.threshold) config[shape.threshold] = draft.threshold.trim();
  return config;
}

interface TriggerFormProps {
  /** The trigger to edit, or null for a new one. */
  trigger: DeskTrigger | null;
  onSave: (draft: TriggerDraft) => Promise<void>;
  onCancel: () => void;
}

const TriggerForm: React.FC<TriggerFormProps> = ({ trigger, onSave, onCancel }) => {
  const { t } = useTranslation('desk');
  const [draft, setDraft] = useState<TriggerDraft>(() => draftFrom(trigger));
  const [saving, setSaving] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<keyof TriggerDraft>();
  const shape = TRIGGER_SHAPES[draft.kind];
  const cooldownOptions = COOLDOWN_MINUTES.map((minutes) => minutes * SECONDS_PER_MINUTE);
  if (!cooldownOptions.includes(draft.cooldownSeconds)) cooldownOptions.push(draft.cooldownSeconds);

  const setField = <K extends keyof TriggerDraft>(field: K, value: TriggerDraft[K]) => {
    setProblem(null);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const problem = triggerDraftProblem(draft);
    setProblem(problem);
    setErrorKey(null);
    if (problem) return;
    setSaving(true);
    try {
      await onSave(draft);
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setSaving(false);
    }
  };

  const title = trigger ? t('triggers.editTitle') : t('triggers.newTitle');

  return (
    <form
      ref={formRef}
      onSubmit={submit}
      aria-label={title}
      className="flex flex-col gap-2 rounded-lg bg-slate-50 p-2 dark:bg-slate-800/60"
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className={fieldLabelClass}>
          {t('triggers.fields.kind')}
          <select
            className={inputClass}
            value={draft.kind}
            disabled={trigger !== null}
            onChange={(event) => setField('kind', event.target.value as TriggerKind)}
          >
            {TRIGGER_KINDS.map((kind) => <option key={kind} value={kind}>{t(`triggers.kinds.${kind}`)}</option>)}
          </select>
        </label>
        {shape.product && (
          <div>
            <label className={fieldLabelClass}>
              {t('triggers.fields.product')}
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
        )}
        {shape.hub && (
          <div>
            <label className={fieldLabelClass}>
              {t('triggers.fields.hub')}
              <input
                className={inputClass}
                value={draft.hub}
                onChange={(event) => setField('hub', event.target.value)}
                {...invalidProps('hub')}
              />
            </label>
            {problemText('hub')}
          </div>
        )}
        {shape.threshold && (
          <div>
            <label className={fieldLabelClass}>
              {t(`triggers.thresholds.${shape.threshold}`)}
              <input
                className={inputClass}
                inputMode="decimal"
                value={draft.threshold}
                onChange={(event) => setField('threshold', event.target.value)}
                {...invalidProps('threshold')}
              />
            </label>
            {problemText('threshold')}
          </div>
        )}
        <label className={fieldLabelClass}>
          {t('triggers.fields.cooldown')}
          <select
            className={inputClass}
            value={draft.cooldownSeconds}
            onChange={(event) => setField('cooldownSeconds', Number(event.target.value))}
          >
            {cooldownOptions.map((seconds) => (
              <option key={seconds} value={seconds}>
                {t('triggers.cooldownMinutes', { minutes: Math.round(seconds / SECONDS_PER_MINUTE) })}
              </option>
            ))}
          </select>
        </label>
      </div>
      {draft.kind === 'morning_brief' && <p className={hintClass}>{t('triggers.morningBriefHint')}</p>}
      <ErrorText message={errorKey ? t(errorKey) : null} />
      <div className="flex justify-end gap-2">
        <button type="button" className={secondaryButtonClass} onClick={onCancel}>{t('actions.cancel')}</button>
        <button type="submit" className={primaryButtonClass} disabled={saving}>
          {saving && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
          {t('triggers.save')}
        </button>
      </div>
    </form>
  );
};

/** One line that describes what a trigger watches. */
function useTriggerSummary(trigger: DeskTrigger): string {
  const { t } = useTranslation('desk');
  const shape = TRIGGER_SHAPES[trigger.kind];
  const parts: string[] = [];
  const product = configText(trigger.config, 'market_product');
  const hub = configText(trigger.config, 'delivery_point');
  if (shape.product && product) parts.push(formatMarketProduct(product));
  if (shape.hub && hub) parts.push(hub);
  if (shape.threshold) {
    const value = configText(trigger.config, shape.threshold);
    if (value) parts.push(t(`triggers.summaries.${shape.threshold}`, { value: formatDecimal(value) }));
  }
  parts.push(t('triggers.cooldownSummary', { minutes: Math.round(trigger.cooldown_seconds / SECONDS_PER_MINUTE) }));
  return parts.join(' · ');
}

interface TriggerItemProps {
  trigger: DeskTrigger;
  api: DeskApi;
  onChanged: (trigger: DeskTrigger) => void;
  onRemoved: (id: string) => void;
  /** The keyboard focus went away with the removed trigger. */
  onFocusLost: () => void;
}

const TriggerItem: React.FC<TriggerItemProps> = ({ trigger, api, onChanged, onRemoved, onFocusLost }) => {
  const { t, i18n } = useTranslation('desk');
  const summary = useTriggerSummary(trigger);
  const itemRef = useRef<HTMLLIElement>(null);
  const [editing, setEditing] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const kindLabel = t(`triggers.kinds.${trigger.kind}`);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setErrorKey(null);
    try {
      await action();
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setBusy(false);
    }
  };

  const toggle = () => run(async () => {
    onChanged(await api.triggers.update(trigger.id, { enabled: !trigger.enabled }));
  });

  const remove = () => run(async () => {
    await api.triggers.remove(trigger.id);
    setRemoveOpen(false);
    await foldAway(itemRef.current, () => onRemoved(trigger.id));
    // The control that opened the dialog went away with the alert.
    onFocusLost();
  });

  const save = async (draft: TriggerDraft) => {
    const update = { config: triggerConfig(draft), cooldown_seconds: draft.cooldownSeconds };
    onChanged(await api.triggers.update(trigger.id, update));
    setEditing(false);
  };

  return (
    <li
      ref={itemRef}
      data-testid="desk-trigger"
      className="flex flex-col gap-1 rounded-lg border border-slate-200 p-2 dark:border-slate-700"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 text-xs">
          <p className="font-medium">{kindLabel}</p>
          <p className="text-slate-600 dark:text-slate-300">{summary}</p>
          {trigger.last_fired_at && (
            <p className="text-[11px] text-slate-500">
              {t('triggers.lastFired', { time: formatDateTime(trigger.last_fired_at, i18n.language) })}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <label className="flex items-center gap-1 text-xs">
            <input
              type="checkbox"
              role="switch"
              checked={trigger.enabled}
              disabled={busy}
              aria-label={t('triggers.toggle', { kind: kindLabel })}
              onChange={() => void toggle()}
            />
            {trigger.enabled ? t('triggers.on') : t('triggers.off')}
          </label>
          <button
            type="button"
            aria-label={t('triggers.edit', { kind: kindLabel })}
            disabled={busy}
            onClick={() => setEditing(true)}
            className="rounded p-1 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700"
          >
            <Pencil aria-hidden="true" className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label={t('triggers.remove', { kind: kindLabel })}
            disabled={busy}
            onClick={() => {
              setErrorKey(null);
              setRemoveOpen(true);
            }}
            className="rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-red-700 dark:hover:bg-slate-700"
          >
            <Trash2 aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
      </div>
      {editing && <TriggerForm trigger={trigger} onSave={save} onCancel={() => setEditing(false)} />}
      {!removeOpen && <ErrorText message={errorKey ? t(errorKey) : null} />}
      {removeOpen && (
        <ConfirmDialog
          title={t('triggers.removeTitle')}
          description={t('triggers.removeDescription')}
          confirmLabel={t('triggers.removeConfirm')}
          tone="danger"
          busy={busy}
          onCancel={() => setRemoveOpen(false)}
          onConfirm={() => void remove()}
        >
          <p className="text-sm font-semibold">{kindLabel}</p>
          <p className="text-xs text-slate-600 dark:text-slate-300">{summary}</p>
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </li>
  );
};

/** The user's proactive triggers: what the Desk watches for, and how often it may alert. */
export const TriggersSection: React.FC<{ api: DeskApi }> = ({ api }) => {
  const { t } = useTranslation('desk');
  const triggers = useDeskResource(api.triggers.list);
  const { setData } = triggers;
  const [creating, setCreating] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const replace = (trigger: DeskTrigger) => {
    setData((current) => (current ?? []).map((entry) => (entry.id === trigger.id ? trigger : entry)));
  };

  const create = async (draft: TriggerDraft) => {
    const input: DeskTriggerInput = {
      kind: draft.kind,
      config: triggerConfig(draft),
      enabled: draft.enabled,
      cooldown_seconds: draft.cooldownSeconds,
    };
    const created = await api.triggers.create(input);
    setData((current) => [...(current ?? []), created]);
    setCreating(false);
  };

  return (
    <section aria-labelledby="desk-triggers" className={sectionClass}>
      <div className="flex items-center gap-1">
        <h2 ref={headingRef} tabIndex={-1} id="desk-triggers" className="flex items-center gap-1.5 text-sm font-semibold">
          <AlarmClock aria-hidden="true" className="h-4 w-4" />
          {t('triggers.title')}
        </h2>
        <InfoTip about={t('triggers.title')} className="-my-1">{t('triggers.description')}</InfoTip>
      </div>
      {triggers.state === 'loading' && triggers.data === null && (
        <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>
      )}
      {triggers.state === 'error' && <LoadError message={t('triggers.loadError')} onRetry={triggers.reload} />}
      {triggers.state === 'ready' && triggers.data?.length === 0 && (
        <p className="text-xs text-slate-600 dark:text-slate-300">{t('triggers.empty')}</p>
      )}
      <ul className="flex flex-col gap-1.5">
        {(triggers.data ?? []).map((trigger) => (
          <TriggerItem
            key={trigger.id}
            trigger={trigger}
            api={api}
            onChanged={replace}
            onRemoved={(id) => setData((current) => (current ?? []).filter((entry) => entry.id !== id))}
            onFocusLost={() => headingRef.current?.focus({ preventScroll: true })}
          />
        ))}
      </ul>
      {creating ? (
        <TriggerForm trigger={null} onSave={create} onCancel={() => setCreating(false)} />
      ) : (
        <div>
          <button type="button" className={secondaryButtonClass} onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" className="h-4 w-4" />
            {t('triggers.add')}
          </button>
        </div>
      )}
    </section>
  );
};
