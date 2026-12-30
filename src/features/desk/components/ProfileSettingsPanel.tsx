import React, { useRef, useState } from 'react';
import { ChevronDown, Loader2, MessageCircle, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '../../../components/ui/InfoTip';
import type { DeskApi } from '../api/deskApi';
import { physicalAlertMode } from '../api/physicalAlerts';
import type { DeskCapabilities, DeskMemoryItem, DeskProfile, DeskProfileUpdate } from '../api/deskTypes';
import { useDeskResource } from '../hooks/useDeskResource';
import { actionErrorKey } from './DeskActionsContext';
import { LoadError } from './LoadError';
import { PasskeySection } from './PasskeySection';
import { PushSection } from './PushSection';
import { TriggersSection } from './TriggersSection';
import { ConfirmDialog } from './artifacts/ConfirmDialog';
import { useFieldProblem } from './fieldProblem';
import { ErrorText, primaryButtonClass, secondaryButtonClass } from './artifacts/cardParts';
import { UNSIGNED_DECIMAL, inputClass, sectionClass, twoDigits } from './formParts';
import { useStartInChat } from './StartInChat';
import { chatAction, settingsRow } from './settingsParts';
import { useSettingsEdit } from './SettingsScope';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const END_HOURS = [...HOURS, 24];

const splitList = (value: string) => value.split(',').map((item) => item.trim()).filter((item) => item !== '');

interface ProfileDraft {
  vesselName: string;
  defaultQuantity: string;
  fromPort: string;
  toPort: string;
  hubs: string;
  products: string;
  allowSplit: boolean;
  maxQuoteAge: string;
  minSplitSavings: string;
  quietEnabled: boolean;
  quietStart: number;
  quietEnd: number;
  briefTime: string;
  intelligence: boolean;
}

const BUYING_FIELDS = new Set<keyof ProfileDraft>(['allowSplit', 'maxQuoteAge', 'minSplitSavings']);

function buyingPreferences(profile: DeskProfile): Record<string, unknown> {
  const stored = profile.compliance_posture?.procurement;
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
}

function draftFrom(profile: DeskProfile): ProfileDraft {
  const procurement = buyingPreferences(profile);
  return {
    vesselName: profile.fleet_defaults.vessel_name ?? '',
    defaultQuantity: profile.fleet_defaults.default_quantity_mt ?? '',
    fromPort: profile.fleet_defaults.from_port ?? '',
    toPort: profile.fleet_defaults.to_port ?? '',
    hubs: profile.preferred_hubs.join(', '),
    products: profile.preferred_products.join(', '),
    allowSplit: procurement.allow_split === true,
    maxQuoteAge: typeof procurement.max_quote_age_minutes === 'number' ? String(procurement.max_quote_age_minutes) : '',
    minSplitSavings: typeof procurement.minimum_net_split_savings_usd === 'string' ? procurement.minimum_net_split_savings_usd : '',
    quietEnabled: profile.quiet_hours.enabled,
    quietStart: profile.quiet_hours.start_hour_utc,
    quietEnd: profile.quiet_hours.end_hour_utc,
    intelligence: profile.brief_schedule.intelligence_enabled === true,
    briefTime: `${twoDigits(profile.brief_schedule.hour_utc ?? 23)}:${twoDigits(profile.brief_schedule.minute_utc ?? 40)}`,
  };
}

const optionalText = (value: string) => (value.trim() === '' ? null : value.trim());

function updateFrom(draft: ProfileDraft, profile: DeskProfile, withProcurement: boolean): DeskProfileUpdate {
  return {
    fleet_defaults: {
      vessel_name: optionalText(draft.vesselName),
      default_quantity_mt: optionalText(draft.defaultQuantity),
      from_port: optionalText(draft.fromPort),
      to_port: optionalText(draft.toPort),
    },
    preferred_hubs: splitList(draft.hubs),
    preferred_products: splitList(draft.products).map((product) => product.toUpperCase()),
    // Profile updates replace the entire compliance object. Keep unrelated settings,
    // and omit it on ordinary saves so another device's preferences survive.
    ...(withProcurement ? {
      compliance_posture: {
        ...profile.compliance_posture,
        procurement: {
          ...buyingPreferences(profile),
          allow_split: draft.allowSplit,
          max_quote_age_minutes: draft.maxQuoteAge.trim() ? Number(draft.maxQuoteAge) : null,
          minimum_net_split_savings_usd: optionalText(draft.minSplitSavings),
        },
      },
    } : {}),
    quiet_hours: { enabled: draft.quietEnabled, start_hour_utc: draft.quietStart, end_hour_utc: draft.quietEnd },
  };
}

const ProfileForm: React.FC<{
  api: DeskApi;
  profile: DeskProfile;
  showProcurement: boolean;
  showIntelligence: boolean;
  title: string;
  manageBrief?: () => void;
  onSaved: (profile: DeskProfile) => void;
  editTime: React.RefObject<(() => void) | null>;
}> = ({ api, profile, showProcurement, showIntelligence, title, manageBrief, onSaved, editTime }) => {
  const { t, i18n } = useTranslation('desk');
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<keyof ProfileDraft>();
  const [editor, setEditor] = useState<'defaults' | 'time' | null>(null);
  const expanded = editor !== null;
  const timeInput = useRef<HTMLInputElement>(null);
  React.useImperativeHandle(editTime, () => () => {
    if (timeInput.current) timeInput.current.focus();
    else setEditor('time');
  }, []);
  const [draft, setDraft] = useState<ProfileDraft>(() => draftFrom(profile));
  const [saving, setSaving] = useState(false);
  const [lastSaved, setLastSaved] = useState<ProfileDraft | null>(null);
  const savingNow = useRef(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const saved = lastSaved ?? draftFrom(profile);
  const changed = (Object.keys(saved) as Array<keyof ProfileDraft>).filter((key) => saved[key] !== draft[key]);
  const buyingChanged = showProcurement && changed.some((key) => BUYING_FIELDS.has(key));
  const intelligenceChanged = showIntelligence && changed.includes('intelligence');
  const dirty = buyingChanged || intelligenceChanged || changed.some((key) => !BUYING_FIELDS.has(key) && key !== 'intelligence');
  useSettingsEdit(dirty || saving);

  const setField = <K extends keyof ProfileDraft>(field: K, value: ProfileDraft[K]) => {
    setProblem(null);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (savingNow.current) return;
    setErrorKey(null);
    const quantity = draft.defaultQuantity.trim();
    if (quantity !== '' && !UNSIGNED_DECIMAL.test(quantity)) {
      setProblem({ field: 'defaultQuantity', key: 'profile.errors.quantity' });
      return;
    }
    const age = draft.maxQuoteAge.trim();
    if (buyingChanged && age && (!/^\d+$/.test(age) || Number(age) < 1 || Number(age) > 10080)) {
      setProblem({ field: 'maxQuoteAge', key: 'procurement.badAge' });
      return;
    }
    const savings = draft.minSplitSavings.trim();
    if (buyingChanged && savings && (!/^\d+(\.\d{1,2})?$/.test(savings) || Number(savings) > 1_000_000)) {
      setProblem({ field: 'minSplitSavings', key: 'procurement.badSavings' });
      return;
    }
    savingNow.current = true;
    setSaving(true);
    setProblem(null);
    try {
      const update = updateFrom(draft, profile, buyingChanged);
      // This object is replaced as a whole. Leave it untouched on unrelated saves.
      if (intelligenceChanged || changed.includes('briefTime')) {
        const schedule = { ...profile.brief_schedule };
        if (changed.includes('briefTime')) {
          [schedule.hour_utc, schedule.minute_utc] = draft.briefTime.split(':').map(Number);
        }
        if (intelligenceChanged) {
          schedule.intelligence_enabled = draft.intelligence;
          if (draft.intelligence) schedule.intelligence_language = i18n.language.startsWith('zh') ? 'zh' : 'en';
        }
        update.brief_schedule = schedule;
      }
      const updated = await api.profile.update(update);
      // Keep edits made in flight, but still pick up other settings the server
      // returned, such as a fresher quote age saved on another device.
      const confirmed = draftFrom(updated);
      setDraft((current) => {
        if (current === draft) return confirmed;
        const edits = (Object.keys(current) as Array<keyof ProfileDraft>)
          .filter((key) => current[key] !== draft[key])
          .map((key) => [key, current[key]]);
        return { ...confirmed, ...Object.fromEntries(edits) };
      });
      setLastSaved(confirmed);
      onSaved(updated);
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      savingNow.current = false;
      setSaving(false);
    }
  };

  const text = (field: 'vesselName' | 'defaultQuantity' | 'fromPort' | 'toPort' | 'hubs' | 'products') => (
    <div>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        {t(`profile.fields.${field}`)}
        <input
          className={inputClass}
          value={draft[field]}
          inputMode={field === 'defaultQuantity' ? 'decimal' : undefined}
          onChange={(event) => setField(field, event.target.value)}
          {...invalidProps(field)}
        />
      </label>
      {problemText(field)}
    </div>
  );

  const hourSelect = (field: 'quietStart' | 'quietEnd') => (
    <label className="text-xs text-slate-600 dark:text-slate-300">
      {t(`profile.fields.${field}`)}
      <select
        className={inputClass}
        value={draft[field]}
        onChange={(event) => setField(field, Number(event.target.value))}
      >
        {(field === 'quietEnd' ? END_HOURS : HOURS).map((hour) => <option key={hour} value={hour}>{`${twoDigits(hour)}:00 UTC`}</option>)}
      </select>
    </label>
  );

  const summary = [
    saved.vesselName, saved.defaultQuantity && `${saved.defaultQuantity} MT`,
    [saved.fromPort, saved.toPort].filter(Boolean).join(' → '), saved.hubs, saved.products,
    saved.quietEnabled && saved.quietStart !== saved.quietEnd
      && `${t('profile.quietTitle')} ${twoDigits(saved.quietStart)}:00–${twoDigits(saved.quietEnd)}:00 UTC`,
  ].filter(Boolean).join(' · ');

  return (
    <>
      <button
        type="button"
        data-edit-profile
        aria-expanded={expanded}
        className="flex min-h-11 items-center justify-between gap-3 text-left text-sm font-semibold"
        onClick={() => setEditor(expanded ? null : 'defaults')}
      >
        {title}
        <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 ${expanded ? 'rotate-180' : ''}`} />
      </button>
      {!expanded && summary && <p className="break-words text-sm text-slate-600 dark:text-slate-300">{summary}</p>}
      {!expanded && dirty && <p className="text-xs text-amber-700 dark:text-amber-300">{t('settingsChat.unsaved')}</p>}
      {expanded && (
        <form ref={formRef} onSubmit={submit} className="flex flex-col gap-3">
          <fieldset className={sectionClass}>
            <legend className="px-1 text-sm font-semibold">{t('profile.fleetTitle')}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {text('vesselName')}
              {text('defaultQuantity')}
              {text('fromPort')}
              {text('toPort')}
            </div>
          </fieldset>
          <fieldset className={sectionClass}>
            <legend className="px-1 text-sm font-semibold">{t('profile.marketsTitle')}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {text('hubs')}
              {text('products')}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">{t('profile.listHint')}</p>
          </fieldset>
          {showProcurement && (
            <fieldset className={sectionClass}>
              <legend className="px-1 text-sm font-semibold">{t('procurement.splitTitle')}</legend>
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={draft.allowSplit}
                  onChange={(event) => setField('allowSplit', event.target.checked)} />
                {t('procurement.allowSplit')}
              </label>
              <label className="block text-xs text-slate-600 dark:text-slate-300">
                {t('procurement.agePreference')}
                <input className={inputClass} value={draft.maxQuoteAge} inputMode="numeric"
                  onChange={(event) => setField('maxQuoteAge', event.target.value)} {...invalidProps('maxQuoteAge')} />
              </label>
              {problemText('maxQuoteAge')}
              <label className="block text-xs text-slate-600 dark:text-slate-300">
                {t('procurement.minSavings')}
                <input className={inputClass} value={draft.minSplitSavings} inputMode="decimal"
                  onChange={(event) => setField('minSplitSavings', event.target.value)} {...invalidProps('minSplitSavings')} />
              </label>
              {problemText('minSplitSavings')}
              <p className="text-xs text-slate-500 dark:text-slate-400">{t('procurement.preferenceHint')}</p>
            </fieldset>
          )}
          {showIntelligence && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={draft.intelligence}
                onChange={(event) => setField('intelligence', event.target.checked)} />
              {t('insight.enable')}
            </label>
          )}
          <fieldset className={sectionClass}>
            <legend className="px-1 text-sm font-semibold">{t('profile.quietTitle')}</legend>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={draft.quietEnabled}
                onChange={(event) => setField('quietEnabled', event.target.checked)}
              />
              {t('profile.fields.quietEnabled')}
            </label>
            <p className="text-xs text-slate-600 dark:text-slate-300">{t('profile.quietExceptions')}</p>
            <div className="grid grid-cols-2 gap-2">
              {hourSelect('quietStart')}
              {hourSelect('quietEnd')}
            </div>
            {draft.quietEnabled && draft.quietStart === draft.quietEnd && (
              <p role="status" className="text-xs text-amber-800 dark:text-amber-300">{t('profile.noQuietHours')}</p>
            )}
          </fieldset>
          {manageBrief && (
            <fieldset className={sectionClass}>
              <legend className="px-1 text-sm font-semibold">{t('profile.briefTitle')}</legend>
              <label className="text-xs text-slate-600 dark:text-slate-300">
                {t('profile.fields.briefTime')}
                <input
                  className={inputClass}
                  ref={timeInput}
                  autoFocus={editor === 'time'}
                  type="time"
                  required
                  value={draft.briefTime}
                  onChange={(event) => setField('briefTime', event.target.value)}
                />
              </label>
              <p className="text-xs text-slate-600 dark:text-slate-300">{t('profile.briefHint')}</p>
              <button type="button" className={secondaryButtonClass} onClick={manageBrief}>
                {t('profile.manageBrief')}
              </button>
            </fieldset>
          )}
          <ErrorText message={errorKey ? t(errorKey) : null} />
          <div className="flex items-center justify-end gap-2">
            {lastSaved === draft && (
              <span role="status" className="text-xs text-emerald-700 dark:text-emerald-300">{t('profile.saved')}</span>
            )}
            <button type="submit" className={primaryButtonClass} disabled={saving}>
              {saving && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
              {t('profile.save')}
            </button>
          </div>
        </form>
      )}
    </>
  );
};

const memoryValue = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

const MemorySection: React.FC<{ api: DeskApi }> = ({ api }) => {
  const { t } = useTranslation('desk');
  const start = useStartInChat();
  const memory = useDeskResource(api.memory.list);
  const [forgetting, setForgetting] = useState<DeskMemoryItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  useSettingsEdit(!!forgetting || busy);

  const forget = async (item: DeskMemoryItem) => {
    setBusy(true);
    setErrorKey(null);
    try {
      await api.memory.forget(item.id);
      memory.setData((current) => (current ?? []).filter((entry) => entry.id !== item.id));
      setForgetting(null);
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="desk-memory" className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <h2 id="desk-memory" className="text-base font-semibold">{t('settingsChat.memory')}</h2>
        <InfoTip about={t('settingsChat.memory')} className="-my-1">{t('memory.description')}</InfoTip>
      </div>
      {start && (
        <button type="button" data-chat-memory className={chatAction} onClick={() => start(t('settingsChat.rememberPrompt'))}>
          <MessageCircle aria-hidden="true" className="h-4 w-4" />
          {t('settingsChat.remember')}
        </button>
      )}
      {memory.state === 'loading' && memory.data === null && (
        <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>
      )}
      {memory.state === 'error' && <LoadError message={t('memory.loadError')} onRetry={memory.reload} />}
      {!start && memory.state === 'ready' && memory.data?.length === 0 && (
        <p className="text-xs text-slate-600 dark:text-slate-300">{t('memory.empty')}</p>
      )}
      <ul className="flex flex-col gap-1">
        {(memory.data ?? []).map((item) => (
          <li
            key={item.id}
            data-testid="desk-memory-item"
            className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-xs
              dark:bg-slate-800/60"
          >
            <div className="min-w-0">
              <p className="font-medium">
                {t(`memory.categories.${item.category}`)} · {item.fact_key}
              </p>
              <p className="break-words text-slate-600 dark:text-slate-300">{memoryValue(item.fact_value)}</p>
              {item.confidence === 'inferred' && (
                <p className="text-[10px] text-slate-500">{t('memory.inferred')}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setErrorKey(null);
                setForgetting(item);
              }}
              aria-label={t('memory.forget', { key: item.fact_key })}
              className="rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-red-700 dark:hover:bg-slate-700"
            >
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
      {forgetting && (
        <ConfirmDialog
          title={t('memory.forgetTitle')}
          description={t('memory.forgetDescription')}
          confirmLabel={t('memory.forgetConfirm')}
          tone="danger"
          busy={busy}
          onCancel={() => setForgetting(null)}
          onConfirm={() => void forget(forgetting)}
        >
          <p className="text-sm font-semibold">{forgetting.fact_key}</p>
          <p className="break-words text-xs text-slate-600 dark:text-slate-300">{memoryValue(forgetting.fact_value)}</p>
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </section>
  );
};

interface ProfileSettingsPanelProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
  onCapabilitiesChanged: () => void;
}

/**
 * The trader's Desk settings: defaults, markets, quiet hours and morning brief
 * (saved with the profile), proactive triggers and notifications when the
 * server offers proactive features, memory and passkeys.
 */
export const ProfileSettingsPanel: React.FC<ProfileSettingsPanelProps> = ({
  api,
  capabilities,
  onCapabilitiesChanged,
}) => {
  const { t } = useTranslation('desk');
  const profile = useDeskResource(api.profile.get);
  const canManageAlerts = capabilities.enabled && capabilities.proactive_enabled && !capabilities.paused;
  const canCancelAlerts = capabilities.enabled && !capabilities.paused && capabilities.role === 'BUYER'
    && (capabilities.manage_port_savings === true || capabilities.manage_physical_offer_alerts === true);
  const showProcurement = capabilities.procurement_enabled === true && capabilities.role === 'BUYER'
    && profile.data?.role === 'BUYER';
  const title = t(showProcurement ? 'settingsChat.buyingDefaults' : 'settingsChat.defaults');
  const alerts = useRef<HTMLElement>(null);
  const editTime = useRef<(() => void) | null>(null);
  const manageBrief = () => {
    // Move to the real delivery control, including a disabled schedule.
    const section = alerts.current;
    const target = section?.querySelector<HTMLElement>('[data-brief-toggle]:enabled')
      ?? section?.querySelector<HTMLElement>('[data-add-alert]:enabled, [data-new-alert-kind]:enabled')
      ?? section?.querySelector<HTMLElement>('button:enabled');
    target?.focus();
  };

  return (
    <div className="flex flex-col gap-4">
      <MemorySection api={api} />
      <section aria-label={title} className={settingsRow}>
        {profile.state === 'loading' && <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>}
        {profile.state === 'error' && <LoadError message={t('profile.loadError')} onRetry={profile.reload} />}
        {/* Mount once per loaded profile. A second draft reset after paint
            can overwrite the first keystroke in the newly visible form. */}
        {profile.state === 'ready' && profile.data && (
          <ProfileForm api={api} profile={profile.data} onSaved={profile.setData} editTime={editTime}
            showProcurement={showProcurement} title={title}
            showIntelligence={capabilities.intelligence_enabled === true && capabilities.role === 'BUYER'
              && profile.data.role === 'BUYER'}
            manageBrief={canManageAlerts ? manageBrief : undefined} />
        )}
      </section>
      {canManageAlerts || canCancelAlerts ? (
        <TriggersSection api={api} oneTimeOnly={!canManageAlerts} sectionRef={alerts}
          physicalOffers={physicalAlertMode(capabilities)}
          portVoyageSavings={canManageAlerts && capabilities.port_savings === true && capabilities.port_voyage_savings === true}
          brief={profile.data ? {
          time: draftFrom(profile.data).briefTime,
          edit: () => editTime.current?.(),
        } : undefined} />
      ) : (
        <p className="text-xs text-slate-600 dark:text-slate-300">{t('triggers.unavailable')}</p>
      )}
      {(canManageAlerts || capabilities.has_push) && (
        <PushSection api={api} capabilities={capabilities} onCapabilitiesChanged={onCapabilitiesChanged} />
      )}
      <PasskeySection api={api} capabilities={capabilities} onCapabilitiesChanged={onCapabilitiesChanged} />
    </div>
  );
};
