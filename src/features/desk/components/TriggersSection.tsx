import React, { useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { AlarmClock, Loader2, MessageCircle, Pencil, Plus, Sunrise, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { foldAway } from '../../../components/motion/effects';
import { InfoTip } from '../../../components/ui/InfoTip';
import type { DeskApi } from '../api/deskApi';
import type { DeskTrigger, DeskTriggerInput, TriggerKind } from '../api/deskTypes';
import { formatMarketProduct } from '../../../utils/marketProduct';
import { formatDateTime, formatDecimal } from '../format';
import { useDeskResource } from '../hooks/useDeskResource';
import { DeskMarketFields, useDeskMarket } from './DeskMarketFields';
import { actionErrorKey } from './DeskActionsContext';
import { PhysicalAlertItem } from './voyages/PhysicalAlertReply';
import { watchRemoved } from './alertChanges';
import { LoadError } from './LoadError';
import { ConfirmDialog } from './artifacts/ConfirmDialog';
import { ErrorText, primaryButtonClass, secondaryButtonClass } from './artifacts/cardParts';
import { useFieldProblem, type FieldProblem } from './fieldProblem';
import {
  fieldLabelClass,
  hintClass,
  inputClass,
  isPositiveDecimalUpTo,
} from './formParts';
import { alertTerms } from './artifacts/AlertDraftReply';
import { useStartInChat } from './StartInChat';
import { settingsRow, chatAction } from './settingsParts';
import { PortSavingsItem } from './PortSavingsItem';
import { useSettingsEdit } from './SettingsScope';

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

// The API also accepts intervals which cannot be expressed as whole minutes.
const cooldownText = (seconds: number, t: TFunction) => seconds % SECONDS_PER_MINUTE === 0
  ? t('triggers.cooldownMinutes', { minutes: seconds / SECONDS_PER_MINUTE })
  : t('triggers.cooldownSeconds', { seconds });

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

interface BriefTime {
  time: string;
  edit: () => void;
}

const BriefTimeButton: React.FC<{ brief: BriefTime }> = ({ brief }) => {
  const { t } = useTranslation('desk');
  return (
    <button type="button" className="min-h-9 text-left text-xs font-medium text-teal-700 hover:underline dark:text-teal-300"
      onClick={brief.edit}>
      {brief.time} UTC · {t('settingsChat.openBriefTime')}
    </button>
  );
};

interface TriggerFormProps {
  brief?: BriefTime;
  /** The trigger to edit, or null for a new one. */
  trigger: DeskTrigger | null;
  onSave: (draft: TriggerDraft) => Promise<void>;
  onCancel: () => void;
}

const TriggerForm: React.FC<TriggerFormProps> = ({ trigger, onSave, onCancel, brief }) => {
  const { t } = useTranslation('desk');
  const [draft, setDraft] = useState<TriggerDraft>(() => draftFrom(trigger));
  const [saving, setSaving] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<keyof TriggerDraft>();
  const shape = TRIGGER_SHAPES[draft.kind];
  const market = useDeskMarket(draft, shape);
  const cooldownOptions = COOLDOWN_MINUTES.map((minutes) => minutes * SECONDS_PER_MINUTE);
  if (!cooldownOptions.includes(draft.cooldownSeconds)) cooldownOptions.push(draft.cooldownSeconds);

  // Prices, savings and quantities have different meanings. Keep a draft
  // for each field when switching alert types, even through a no-limit type.
  const thresholds = useRef<Partial<Record<ThresholdKey, string>>>({});
  const changeKind = (kind: TriggerKind) => {
    setProblem(null);
    if (shape.threshold) thresholds.current[shape.threshold] = draft.threshold;
    const key = TRIGGER_SHAPES[kind].threshold;
    setDraft({ ...draft, kind, threshold: key ? thresholds.current[key] ?? '' : '' });
    setErrorKey(null);
  };

  const setField = <K extends keyof TriggerDraft>(field: K, value: TriggerDraft[K]) => {
    setProblem(null);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const problem = triggerDraftProblem(draft);
    setProblem(problem);
    setErrorKey(null);
    if (problem || market.issue) return;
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
      <fieldset disabled={saving} className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        <label className={fieldLabelClass}>
          {t('triggers.fields.kind')}
          <select
            className={inputClass}
            value={draft.kind}
            data-new-alert-kind={trigger === null ? '' : undefined}
            disabled={trigger !== null}
            onChange={(event) => changeKind(event.target.value as TriggerKind)}
          >
            {TRIGGER_KINDS.map((kind) => <option key={kind} value={kind}>{t(`triggers.kinds.${kind}`)}</option>)}
          </select>
        </label>
        <DeskMarketFields market={market} section="triggers" onChange={setField}
          invalidProps={invalidProps} problemText={problemText} />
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
                {cooldownText(seconds, t)}
              </option>
            ))}
          </select>
        </label>
      </fieldset>
      {draft.kind === 'morning_brief' && !trigger && brief && <BriefTimeButton brief={brief} />}
      {draft.kind === 'morning_brief' && <p className={hintClass}>{t('triggers.morningBriefHint')}</p>}
      {draft.kind === 'match_approval' && <p className={hintClass}>{t('triggers.matchApprovalHint')}</p>}
      <ErrorText message={errorKey ? t(errorKey) : null} />
      <div className="flex justify-end gap-2">
        <button type="button" className={secondaryButtonClass} disabled={saving} onClick={onCancel}>{t('actions.cancel')}</button>
        <button type="submit" className={primaryButtonClass} disabled={saving || Boolean(market.issue)}>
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
  parts.push(t('triggers.cooldownSummary', { interval: cooldownText(trigger.cooldown_seconds, t) }));
  return parts.join(' · ');
}

interface TriggerItemProps {
  brief?: BriefTime;
  trigger: DeskTrigger;
  api: DeskApi;
  onChanged: (trigger: DeskTrigger) => void;
  onRemoved: (id: string) => void;
  onFocusLost: () => void;
}

const TriggerItem: React.FC<TriggerItemProps> = ({ trigger, api, onChanged, onRemoved, onFocusLost, brief }) => {
  const { t, i18n } = useTranslation('desk');
  const summary = useTriggerSummary(trigger);
  const start = useStartInChat();
  const editInChat = () => {
    if (!start) return;
    if (trigger.kind === 'morning_brief') return start(t('alertChat.editBriefPrompt'));
    if (trigger.kind === 'match_approval') return start(t('alertChat.editMatchPrompt'));
    const terms = alertTerms(t, i18n.language, { kind: trigger.kind, config: triggerConfig(draftFrom(trigger)) });
    start(t('alertChat.editPrompt', { terms, nest: false }));
  };
  const itemRef = useRef<HTMLLIElement>(null);
  const [editing, setEditing] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  useSettingsEdit(editing || busy || removeOpen);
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
    watchRemoved(api.triggers, trigger.id);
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
          {trigger.kind === 'morning_brief' && brief && <BriefTimeButton brief={brief} />}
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
              data-brief-toggle={trigger.kind === 'morning_brief' ? '' : undefined}
              checked={trigger.enabled}
              disabled={busy || editing}
              aria-label={t('triggers.toggle', { kind: kindLabel })}
              onChange={() => void toggle()}
            />
            {trigger.enabled ? t('triggers.on') : t('triggers.off')}
          </label>
          <button
            type="button"
            aria-label={t('triggers.edit', { kind: kindLabel })}
            disabled={busy || editing}
            onClick={() => setEditing(true)}
            className="rounded p-1 text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700"
          >
            <Pencil aria-hidden="true" className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label={t('triggers.remove', { kind: kindLabel })}
            disabled={busy || editing}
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
      {start && !busy && !editing && (
        <button type="button" data-chat-edit-alert className={chatAction + ' self-start'} onClick={editInChat}>
          <MessageCircle aria-hidden="true" className="h-4 w-4" />
          {t('alertChat.editChat')}
        </button>
      )}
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
export const TriggersSection: React.FC<{
  api: DeskApi;
  sectionRef?: React.RefObject<HTMLElement | null>;
  oneTimeOnly?: boolean;
  portVoyageSavings?: boolean;
  physicalOffers?: 'active' | 'paused';
  brief?: BriefTime;
}> = ({ api, sectionRef, brief, oneTimeOnly = false, physicalOffers, portVoyageSavings }) => {
  const { t } = useTranslation('desk');
  const start = useStartInChat();
  const includePhysical = !!physicalOffers;
  const list = React.useCallback(() => includePhysical ? api.triggers.list(true) : api.triggers.list(),
    [api.triggers, includePhysical]);
  const triggers = useDeskResource(list);
  const { setData } = triggers;
  const [creating, setCreating] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useSettingsEdit(creating);
  const removed = (id: string) => {
    setData(current => (current ?? []).filter(entry => entry.id !== id));
    headingRef.current?.focus({ preventScroll: true });
  };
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
    // A slow initial read may omit this alert, or already contain it. A
    // fresh read supersedes that one so the complete list survives both.
    setData((current) => [created, ...(current ?? []).filter((entry) => entry.id !== created.id)]);
    if (triggers.state === 'loading') void triggers.reload();
    setCreating(false);
  };

  return (
    <section ref={sectionRef} aria-labelledby="desk-triggers" className={settingsRow}>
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
      {!oneTimeOnly && start && !creating && (
        <div className="flex flex-wrap items-center gap-x-4">
          <button type="button" data-chat-price-alert className={chatAction} onClick={() => start(t('settingsChat.pricePrompt'))}>
            <MessageCircle aria-hidden="true" className="h-4 w-4" />
            {t('settingsChat.price')}
          </button>
          {triggers.state === 'ready' && !triggers.data?.some(({ kind }) => kind === 'morning_brief') && (
            <button type="button" data-chat-brief className={chatAction} onClick={() => start(t('settingsChat.briefPrompt'))}>
              <Sunrise aria-hidden="true" className="h-4 w-4" />
              {t('settingsChat.brief')}
            </button>
          )}
        </div>
      )}
      {triggers.state === 'error' && <LoadError message={t('triggers.loadError')} onRetry={triggers.reload} />}
      {triggers.state === 'ready' && (oneTimeOnly
        ? !triggers.data?.some(trigger => trigger.kind === 'port_savings' || (includePhysical && trigger.kind === 'physical_offer'))
        : !start && triggers.data?.length === 0) && (
        <p className="text-xs text-slate-600 dark:text-slate-300">{t('triggers.empty')}</p>
      )}
      <ul className="flex flex-col gap-1.5">
        {(triggers.data ?? []).map((trigger) => trigger.kind === 'port_savings' ? (
          <PortSavingsItem key={trigger.id} trigger={trigger} api={api} onRemoved={removed}
            paused={!!trigger.voyage && !portVoyageSavings} />
        ) : trigger.kind === 'physical_offer' ? (
          includePhysical && <PhysicalAlertItem key={trigger.id} trigger={trigger} api={api}
            paused={physicalOffers === 'paused'} onRemoved={removed} />
        ) : oneTimeOnly || !Object.hasOwn(TRIGGER_SHAPES, trigger.kind) ? null : (
          <TriggerItem
            key={trigger.id}
            trigger={trigger}
            brief={brief}
            api={api}
            onChanged={replace}
            onFocusLost={() => headingRef.current?.focus({ preventScroll: true })}
            onRemoved={(id) => setData((current) => (current ?? []).filter((entry) => entry.id !== id))}
          />
        ))}
      </ul>
      {oneTimeOnly ? null : creating ? (
        <TriggerForm trigger={null} brief={brief} onSave={create} onCancel={() => setCreating(false)} />
      ) : (
        <div>
          <button type="button" data-add-alert className={secondaryButtonClass} onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" className="h-4 w-4" />
            {t('triggers.add')}
          </button>
        </div>
      )}
    </section>
  );
};
