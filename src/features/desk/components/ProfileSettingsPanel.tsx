import React, { useEffect, useState } from 'react';
import { KeyRound, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities, DeskMemoryItem, DeskProfile, DeskProfileUpdate } from '../api/deskTypes';
import { createPasskey, isPasskeySupported } from '../api/webauthn';
import { useDeskResource } from '../hooks/useDeskResource';
import { actionErrorKey } from './DeskActionsContext';
import { ErrorText, primaryButtonClass, secondaryButtonClass } from './artifacts/cardParts';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MINUTES = [0, 10, 20, 30, 40, 50];
const POSITIVE_DECIMAL = /^\d+(\.\d+)?$/;

const inputClass = 'mt-0.5 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm '
  + 'dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100';

const sectionClass = 'flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700';

const twoDigits = (value: number) => String(value).padStart(2, '0');

const splitList = (value: string) => value.split(',').map((item) => item.trim()).filter((item) => item !== '');

interface ProfileDraft {
  vesselName: string;
  defaultQuantity: string;
  fromPort: string;
  toPort: string;
  hubs: string;
  products: string;
  quietEnabled: boolean;
  quietStart: number;
  quietEnd: number;
  briefEnabled: boolean;
  briefHour: number;
  briefMinute: number;
}

function draftFrom(profile: DeskProfile): ProfileDraft {
  return {
    vesselName: profile.fleet_defaults.vessel_name ?? '',
    defaultQuantity: profile.fleet_defaults.default_quantity_mt ?? '',
    fromPort: profile.fleet_defaults.from_port ?? '',
    toPort: profile.fleet_defaults.to_port ?? '',
    hubs: profile.preferred_hubs.join(', '),
    products: profile.preferred_products.join(', '),
    quietEnabled: profile.quiet_hours.enabled,
    quietStart: profile.quiet_hours.start_hour_utc,
    quietEnd: profile.quiet_hours.end_hour_utc,
    briefEnabled: profile.brief_schedule.enabled,
    briefHour: profile.brief_schedule.hour_utc,
    briefMinute: profile.brief_schedule.minute_utc,
  };
}

const optionalText = (value: string) => (value.trim() === '' ? null : value.trim());

function updateFrom(draft: ProfileDraft): DeskProfileUpdate {
  return {
    fleet_defaults: {
      vessel_name: optionalText(draft.vesselName),
      default_quantity_mt: optionalText(draft.defaultQuantity),
      from_port: optionalText(draft.fromPort),
      to_port: optionalText(draft.toPort),
    },
    preferred_hubs: splitList(draft.hubs),
    preferred_products: splitList(draft.products).map((product) => product.toUpperCase()),
    quiet_hours: { enabled: draft.quietEnabled, start_hour_utc: draft.quietStart, end_hour_utc: draft.quietEnd },
    brief_schedule: { enabled: draft.briefEnabled, hour_utc: draft.briefHour, minute_utc: draft.briefMinute },
  };
}

const ProfileForm: React.FC<{ api: DeskApi; profile: DeskProfile }> = ({ api, profile }) => {
  const { t } = useTranslation('desk');
  const [draft, setDraft] = useState<ProfileDraft>(() => draftFrom(profile));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  useEffect(() => {
    setDraft(draftFrom(profile));
  }, [profile]);

  const setField = <K extends keyof ProfileDraft>(field: K, value: ProfileDraft[K]) => {
    setSaved(false);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const quantity = draft.defaultQuantity.trim();
    if (quantity !== '' && !POSITIVE_DECIMAL.test(quantity)) {
      setErrorKey('profile.errors.quantity');
      return;
    }
    setSaving(true);
    setErrorKey(null);
    try {
      const updated = await api.profile.update(updateFrom(draft));
      setDraft(draftFrom(updated));
      setSaved(true);
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setSaving(false);
    }
  };

  const text = (field: 'vesselName' | 'defaultQuantity' | 'fromPort' | 'toPort' | 'hubs' | 'products') => (
    <label className="text-xs text-slate-600 dark:text-slate-300">
      {t(`profile.fields.${field}`)}
      <input
        className={inputClass}
        value={draft[field]}
        inputMode={field === 'defaultQuantity' ? 'decimal' : undefined}
        onChange={(event) => setField(field, event.target.value)}
      />
    </label>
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
    <form onSubmit={submit} className="flex flex-col gap-3">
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
        <button type="submit" className={primaryButtonClass} disabled={saving}>{t('profile.save')}</button>
      </div>
    </form>
  );
};

const memoryValue = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

const MemorySection: React.FC<{ api: DeskApi }> = ({ api }) => {
  const { t } = useTranslation('desk');
  const memory = useDeskResource(api.memory.list);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  const forget = async (item: DeskMemoryItem) => {
    setErrorKey(null);
    try {
      await api.memory.forget(item.id);
      memory.setData((current) => (current ?? []).filter((entry) => entry.id !== item.id));
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    }
  };

  return (
    <section aria-labelledby="desk-memory" className={sectionClass}>
      <h2 id="desk-memory" className="text-sm font-semibold">{t('memory.title')}</h2>
      <p className="text-xs text-slate-500 dark:text-slate-400">{t('memory.description')}</p>
      {memory.state === 'error' && <p role="alert" className="text-xs text-red-700">{t('errors.generic')}</p>}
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
              onClick={() => void forget(item)}
              aria-label={t('memory.forget', { key: item.fact_key })}
              className="rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-red-700 dark:hover:bg-slate-700"
            >
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
      <ErrorText message={errorKey ? t(errorKey) : null} />
    </section>
  );
};

interface PasskeySectionProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
  onCapabilitiesChanged: () => void;
}

const PasskeySection: React.FC<PasskeySectionProps> = ({ api, capabilities, onCapabilitiesChanged }) => {
  const { t } = useTranslation('desk');
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const supported = isPasskeySupported();

  const register = async () => {
    setBusy(true);
    setErrorKey(null);
    try {
      const start = await api.webauthn.registerStart();
      const credential = await createPasskey(start.options);
      await api.webauthn.registerFinish({
        challenge_id: start.challenge_id,
        label: t('passkey.defaultLabel'),
        credential,
      });
      onCapabilitiesChanged();
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="desk-passkey" className={sectionClass}>
      <h2 id="desk-passkey" className="flex items-center gap-1.5 text-sm font-semibold">
        <KeyRound aria-hidden="true" className="h-4 w-4" />
        {t('passkey.title')}
      </h2>
      <p className="text-xs text-slate-600 dark:text-slate-300">
        {capabilities.has_passkey ? t('passkey.registered') : t('passkey.notRegistered')}
      </p>
      {!supported && <p className="text-xs text-amber-700 dark:text-amber-300">{t('errors.passkey.unsupported')}</p>}
      {supported && (
        <div>
          <button type="button" className={secondaryButtonClass} onClick={() => void register()} disabled={busy}>
            {capabilities.has_passkey ? t('passkey.addAnother') : t('passkey.add')}
          </button>
        </div>
      )}
      <ErrorText message={errorKey ? t(errorKey) : null} />
    </section>
  );
};

interface ProfileSettingsPanelProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
  onCapabilitiesChanged: () => void;
}

/** The trader's Desk settings: defaults, markets, quiet hours, brief, memory and passkey. */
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
        {profile.state === 'error' && (
          <div role="alert" className="flex items-center gap-2 text-sm text-red-700 dark:text-red-300">
            {t('errors.generic')}
            <button type="button" className={secondaryButtonClass} onClick={() => void profile.reload()}>
              {t('actions.retry')}
            </button>
          </div>
        )}
        {profile.data && <ProfileForm api={api} profile={profile.data} />}
      </section>
      <MemorySection api={api} />
      <PasskeySection api={api} capabilities={capabilities} onCapabilitiesChanged={onCapabilitiesChanged} />
    </div>
  );
};
