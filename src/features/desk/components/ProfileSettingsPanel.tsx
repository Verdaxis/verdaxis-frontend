import React, { useEffect, useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '../../../components/ui/InfoTip';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities, DeskMemoryItem, DeskProfile, DeskProfileUpdate } from '../api/deskTypes';
import { useDeskResource } from '../hooks/useDeskResource';
import { actionErrorKey } from './DeskActionsContext';
import { LoadError } from './LoadError';
import { PasskeySection } from './PasskeySection';
import { PushSection } from './PushSection';
import { TriggersSection } from './TriggersSection';
import { ConfirmDialog } from './artifacts/ConfirmDialog';
import { ErrorText, primaryButtonClass } from './artifacts/cardParts';
import { useFieldProblem } from './fieldProblem';
import { UNSIGNED_DECIMAL, inputClass, sectionClass, twoDigits } from './formParts';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MINUTES = [0, 10, 20, 30, 40, 50];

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
  briefEnabled: boolean;
  briefHour: number;
  briefMinute: number;
}

function draftFrom(profile: DeskProfile): ProfileDraft {
  const saved = profile.compliance_posture.procurement;
  const procurement = saved !== null && typeof saved === 'object' ? saved as Record<string, unknown> : {};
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
    briefEnabled: profile.brief_schedule.enabled,
    briefHour: profile.brief_schedule.hour_utc,
    briefMinute: profile.brief_schedule.minute_utc,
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
    // An absent field keeps its stored value, so a hidden section never changes what is saved.
    ...(withProcurement ? {
      compliance_posture: {
        ...profile.compliance_posture,
        procurement: { allow_split: draft.allowSplit, max_quote_age_minutes: optionalText(draft.maxQuoteAge) === null
          ? null : Number(draft.maxQuoteAge), minimum_net_split_savings_usd: optionalText(draft.minSplitSavings) },
      },
    } : {}),
    quiet_hours: { enabled: draft.quietEnabled, start_hour_utc: draft.quietStart, end_hour_utc: draft.quietEnd },
    brief_schedule: { enabled: draft.briefEnabled, hour_utc: draft.briefHour, minute_utc: draft.briefMinute },
  };
}

interface ProfileFormProps {
  api: DeskApi;
  profile: DeskProfile;
  procurementEnabled: boolean;
}

const ProfileForm: React.FC<ProfileFormProps> = ({ api, profile, procurementEnabled }) => {
  const { t } = useTranslation('desk');
  const showProcurement = procurementEnabled && profile.role === 'BUYER';
  const [draft, setDraft] = useState<ProfileDraft>(() => draftFrom(profile));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<keyof ProfileDraft>();

  useEffect(() => {
    setDraft(draftFrom(profile));
  }, [profile]);

  const setField = <K extends keyof ProfileDraft>(field: K, value: ProfileDraft[K]) => {
    setSaved(false);
    setProblem(null);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const quantity = draft.defaultQuantity.trim();
    if (quantity !== '' && !UNSIGNED_DECIMAL.test(quantity)) {
      setProblem({ field: 'defaultQuantity', key: 'profile.errors.quantity' });
      return;
    }
    const savings = draft.minSplitSavings.trim();
    if (showProcurement && savings && (!/^\d+(\.\d{1,2})?$/.test(savings) || Number(savings) > 1_000_000)) {
      setProblem({ field: 'minSplitSavings', key: 'procurement.badSavings' });
      return;
    }
    const age = draft.maxQuoteAge.trim();
    if (showProcurement && age && (!/^\d+$/.test(age) || Number(age) < 1 || Number(age) > 10080)) {
      setProblem({ field: 'maxQuoteAge', key: 'procurement.badAge' });
      return;
    }
    setSaving(true);
    setErrorKey(null);
    try {
      const updated = await api.profile.update(updateFrom(draft, profile, showProcurement));
      setDraft(draftFrom(updated));
      setSaved(true);
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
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

  const hourSelect = (field: 'quietStart' | 'quietEnd' | 'briefHour') => (
    <label className="text-xs text-slate-600 dark:text-slate-300">
      {t(`profile.fields.${field}`)}
      <select
        className={inputClass}
        value={draft[field]}
        onChange={(event) => setField(field, Number(event.target.value))}
      >
        {HOURS.map((hour) => <option key={hour} value={hour}>{`${twoDigits(hour)}:00 UTC`}</option>)}
      </select>
    </label>
  );

  return (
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
        <div className="grid grid-cols-2 gap-2">
          {hourSelect('quietStart')}
          {hourSelect('quietEnd')}
        </div>
      </fieldset>
      <fieldset className={sectionClass}>
        <legend className="px-1 text-sm font-semibold">{t('profile.briefTitle')}</legend>
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={draft.briefEnabled}
            onChange={(event) => setField('briefEnabled', event.target.checked)}
          />
          {t('profile.fields.briefEnabled')}
        </label>
        <div className="grid grid-cols-2 gap-2">
          {hourSelect('briefHour')}
          <label className="text-xs text-slate-600 dark:text-slate-300">
            {t('profile.fields.briefMinute')}
            <select
              className={inputClass}
              value={draft.briefMinute}
              onChange={(event) => setField('briefMinute', Number(event.target.value))}
            >
              {MINUTES.map((minute) => <option key={minute} value={minute}>{twoDigits(minute)}</option>)}
            </select>
          </label>
        </div>
      </fieldset>
      <ErrorText message={errorKey ? t(errorKey) : null} />
      <div className="flex items-center justify-end gap-2">
        {saved && (
          <span role="status" className="text-xs text-emerald-700 dark:text-emerald-300">{t('profile.saved')}</span>
        )}
        <button type="submit" className={primaryButtonClass} disabled={saving}>
          {saving && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
          {t('profile.save')}
        </button>
      </div>
    </form>
  );
};

const memoryValue = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

const MemorySection: React.FC<{ api: DeskApi }> = ({ api }) => {
  const { t } = useTranslation('desk');
  const memory = useDeskResource(api.memory.list);
  const [forgetting, setForgetting] = useState<DeskMemoryItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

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
    <section aria-labelledby="desk-memory" className={sectionClass}>
      <div className="flex items-center gap-1">
        <h2 id="desk-memory" className="text-sm font-semibold">{t('memory.title')}</h2>
        <InfoTip about={t('memory.title')} className="-my-1">{t('memory.description')}</InfoTip>
      </div>
      {memory.state === 'loading' && memory.data === null && (
        <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>
      )}
      {memory.state === 'error' && <LoadError message={t('memory.loadError')} onRetry={memory.reload} />}
      {memory.state === 'ready' && memory.data?.length === 0 && (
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

  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="desk-profile" className="flex flex-col gap-2">
        <h2 id="desk-profile" className="text-base font-semibold">{t('profile.title')}</h2>
        {profile.state === 'loading' && <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>}
        {profile.state === 'error' && <LoadError message={t('profile.loadError')} onRetry={profile.reload} />}
        {profile.data && (
          <ProfileForm
            api={api}
            profile={profile.data}
            procurementEnabled={capabilities.procurement_enabled === true}
          />
        )}
      </section>
      {capabilities.proactive_enabled ? (
        <>
          <TriggersSection api={api} />
          <PushSection api={api} capabilities={capabilities} onCapabilitiesChanged={onCapabilitiesChanged} />
        </>
      ) : (
        <p className="text-xs text-slate-600 dark:text-slate-300">{t('triggers.unavailable')}</p>
      )}
      <MemorySection api={api} />
      <PasskeySection api={api} capabilities={capabilities} onCapabilitiesChanged={onCapabilitiesChanged} />
    </div>
  );
};
