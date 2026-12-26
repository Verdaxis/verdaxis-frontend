import React, { useId, useState } from 'react';
import { Archive, Loader2, MessageCircle, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '../../../components/ui/InfoTip';
import { ORDERBOOK_MARKET_PRODUCTS } from '../../../types';
import { formatMarketProduct } from '../../../utils/marketProduct';
import type { DeskApi } from '../api/deskApi';
import type { SupplyProfile, SupplyProfileInput } from '../api/deskTypes';
import { useDeskResource } from '../hooks/useDeskResource';
import { useStartInChat } from './StartInChat';
import { chatAction, disclosure, settingsRow } from './settingsParts';
import { useSettingsEdit } from './SettingsScope';
import { actionErrorKey } from './DeskActionsContext';
import { LoadError } from './LoadError';
import { ConfirmDialog } from './artifacts/ConfirmDialog';
import { ErrorText, TermList, primaryButtonClass, secondaryButtonClass } from './artifacts/cardParts';
import { useFieldProblem, type FieldProblem } from './fieldProblem';
import { hintClass } from './formParts';

/** Longest label or declaration text the server accepts. */
const MAX_TEXT_FIELD_LENGTH = 120;
const NON_NEGATIVE_DECIMAL = /^\d+(\.\d+)?$/;

const EMPTY_INPUT: SupplyProfileInput = {
  label: '',
  market_product: ORDERBOOK_MARKET_PRODUCTS[0],
  default_delivery_point: null,
  certification_declared: true,
  certification_scheme: '',
  specification_standard: '',
  feedstock: '',
  origin: '',
  carbon_intensity_gco2_mj: '',
  msds_available: true,
};

type TextField = 'label' | 'certification_scheme' | 'specification_standard' | 'feedstock' | 'origin';

const TEXT_FIELDS: TextField[] = ['label', 'certification_scheme', 'specification_standard', 'feedstock', 'origin'];

function inputProblem(input: SupplyProfileInput): FieldProblem<keyof SupplyProfileInput> | null {
  for (const field of TEXT_FIELDS) {
    const length = input[field].trim().length;
    if (length === 0 || length > MAX_TEXT_FIELD_LENGTH) return { field, key: `supply.errors.${field}` };
  }
  if (!NON_NEGATIVE_DECIMAL.test(input.carbon_intensity_gco2_mj.trim())) {
    return { field: 'carbon_intensity_gco2_mj', key: 'supply.errors.carbonIntensity' };
  }
  return null;
}

function normalized(input: SupplyProfileInput): SupplyProfileInput {
  const deliveryPoint = input.default_delivery_point?.trim() ?? '';
  return {
    ...input,
    label: input.label.trim(),
    certification_scheme: input.certification_scheme.trim(),
    specification_standard: input.specification_standard.trim(),
    feedstock: input.feedstock.trim(),
    origin: input.origin.trim(),
    carbon_intensity_gco2_mj: input.carbon_intensity_gco2_mj.trim(),
    default_delivery_point: deliveryPoint === '' ? null : deliveryPoint,
  };
}

const inputClass = 'mt-0.5 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm '
  + 'dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100';

interface SupplyProfileFormProps {
  onCreate: (input: SupplyProfileInput) => Promise<void>;
  onCancel: () => void;
}

const SupplyProfileForm: React.FC<SupplyProfileFormProps> = ({ onCreate, onCancel }) => {
  const { t } = useTranslation('desk');
  const formId = useId();
  const [input, setInput] = useState<SupplyProfileInput>(EMPTY_INPUT);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { formRef, setProblem, invalidProps, problemText } = useFieldProblem<keyof SupplyProfileInput>();

  const setField = <K extends keyof SupplyProfileInput>(field: K, value: SupplyProfileInput[K]) => {
    setProblem(null);
    setInput((current) => ({ ...current, [field]: value }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const problem = inputProblem(input);
    setProblem(problem);
    setErrorKey(null);
    if (problem) return;
    setSaving(true);
    try {
      await onCreate(normalized(input));
    } catch (error) {
      setErrorKey(actionErrorKey(error));
    } finally {
      setSaving(false);
    }
  };

  const textInput = (field: TextField | 'carbon_intensity_gco2_mj') => (
    <div>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        {t(`supply.fields.${field}`)}
        <input
          className={inputClass}
          value={input[field]}
          maxLength={MAX_TEXT_FIELD_LENGTH}
          inputMode={field === 'carbon_intensity_gco2_mj' ? 'decimal' : undefined}
          onChange={(event) => setField(field, event.target.value)}
          {...invalidProps(field)}
        />
      </label>
      {problemText(field)}
    </div>
  );

  return (
    <form
      ref={formRef}
      aria-labelledby={`${formId}-title`}
      onSubmit={submit}
      className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2 dark:border-slate-700"
    >
      <h3 id={`${formId}-title`} className="text-sm font-semibold sm:col-span-2">{t('supply.newTitle')}</h3>
      {textInput('label')}
      <label className="text-xs text-slate-600 dark:text-slate-300">
        {t('supply.fields.market_product')}
        <select
          className={inputClass}
          value={input.market_product}
          onChange={(event) => setField('market_product', event.target.value)}
        >
          {ORDERBOOK_MARKET_PRODUCTS.map((product) => (
            <option key={product} value={product}>{formatMarketProduct(product)}</option>
          ))}
        </select>
      </label>
      <label className="text-xs text-slate-600 dark:text-slate-300">
        {t('supply.fields.default_delivery_point')}
        <input
          className={inputClass}
          value={input.default_delivery_point ?? ''}
          maxLength={MAX_TEXT_FIELD_LENGTH}
          onChange={(event) => setField('default_delivery_point', event.target.value)}
        />
      </label>
      {textInput('certification_scheme')}
      {textInput('specification_standard')}
      {textInput('feedstock')}
      {textInput('origin')}
      {textInput('carbon_intensity_gco2_mj')}
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={input.certification_declared}
          onChange={(event) => setField('certification_declared', event.target.checked)}
        />
        {t('supply.fields.certification_declared')}
      </label>
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={input.msds_available}
          onChange={(event) => setField('msds_available', event.target.checked)}
        />
        {t('supply.fields.msds_available')}
      </label>
      <div className="sm:col-span-2">
        <p className={hintClass}>{t('supply.attachNote')}</p>
        <ErrorText message={errorKey ? t(errorKey) : null} />
      </div>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <button type="button" className={secondaryButtonClass} onClick={onCancel} disabled={saving}>
          {t('actions.cancel')}
        </button>
        <button type="submit" className={primaryButtonClass} disabled={saving}>
          {saving && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
          {t('supply.save')}
        </button>
      </div>
    </form>
  );
};

const SupplyProfileItem: React.FC<{ profile: SupplyProfile; onArchive: (id: string) => Promise<void> }> = ({
  profile,
  onArchive,
}) => {
  const { t } = useTranslation('desk');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const yesNo = (value: boolean) => t(value ? 'common.yes' : 'common.no');

  useSettingsEdit(confirming || busy);
  const archive = async () => {
    setBusy(true);
    setErrorKey(null);
    try {
      await onArchive(profile.id);
    } catch (error) {
      setErrorKey(actionErrorKey(error));
      setBusy(false);
    }
  };

  return (
    <li
      data-testid="supply-profile"
      className="rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700"
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <p className="break-all font-semibold">{profile.label}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">{formatMarketProduct(profile.market_product)}</p>
        </div>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => {
            setErrorKey(null);
            setConfirming(true);
          }}
        >
          <Archive aria-hidden="true" className="h-4 w-4" />
          {t('supply.archive')}
        </button>
      </div>
      <details>
        <summary className={disclosure}>{t('settingsChat.details')}</summary>
        <TermList
          terms={[
            { label: t('supply.fields.default_delivery_point'), value: profile.default_delivery_point ?? '—' },
            { label: t('supply.fields.certification_scheme'), value: profile.certification_scheme },
            { label: t('supply.fields.specification_standard'), value: profile.specification_standard },
            { label: t('supply.fields.feedstock'), value: profile.feedstock },
            { label: t('supply.fields.origin'), value: profile.origin },
            { label: t('supply.fields.carbon_intensity_gco2_mj'), value: profile.carbon_intensity_gco2_mj },
            { label: t('supply.fields.certification_declared'), value: yesNo(profile.certification_declared) },
            { label: t('supply.fields.msds_available'), value: yesNo(profile.msds_available) },
          ]}
        />
      </details>
      {confirming && (
        <ConfirmDialog
          title={t('supply.archiveTitle')}
          description={t('supply.archiveDescription')}
          confirmLabel={t('supply.confirmArchive')}
          tone="danger"
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void archive()}
        >
          <p className="text-sm font-semibold">{profile.label}</p>
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </li>
  );
};

/** Reusable compliance declarations that a supplier attaches to ASK orders. */
export const SupplyProfilesPanel: React.FC<{ api: DeskApi }> = ({ api }) => {
  const { t } = useTranslation('desk');
  const start = useStartInChat();
  const profiles = useDeskResource(api.supplyProfiles.list);
  const [creating, setCreating] = useState(false);

  useSettingsEdit(creating);
  const create = async (input: SupplyProfileInput) => {
    const created = await api.supplyProfiles.create(input);
    profiles.setData((current) => [...(current ?? []).filter((entry) => entry.id !== created.id), created]);
    // A pending list can omit the new profile or already contain it.
    if (profiles.state === 'loading') void profiles.reload();
    setCreating(false);
  };

  const archive = async (id: string) => {
    await api.supplyProfiles.archive(id);
    profiles.setData((current) => (current ?? []).filter((profile) => profile.id !== id));
  };

  return (
    <section aria-labelledby="desk-supply-profiles" className={settingsRow}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <h2 id="desk-supply-profiles" className="text-base font-semibold">{t('supply.title')}</h2>
          <InfoTip about={t('supply.title')} className="-my-1">{t('supply.description')}</InfoTip>
        </div>
        {!creating && (
          <button type="button" className={`${secondaryButtonClass} shrink-0`} onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" className="h-4 w-4" />
            {t('supply.add')}
          </button>
        )}
      </div>
      {start && !creating && Boolean(profiles.data?.length) && (
        <button type="button" className={chatAction} onClick={() => start(t('settingsChat.supplyPrompt'))}>
          <MessageCircle aria-hidden="true" className="h-4 w-4" />
          {t('settingsChat.supply')}
        </button>
      )}
      {creating && <SupplyProfileForm onCreate={create} onCancel={() => setCreating(false)} />}
      {profiles.state === 'loading' && <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>}
      {profiles.state === 'error' && <LoadError message={t('supply.loadError')} onRetry={profiles.reload} />}
      {profiles.state === 'ready' && profiles.data?.length === 0 && !creating && (
        <p className="text-sm text-slate-600 dark:text-slate-300">{t('supply.empty')}</p>
      )}
      {profiles.data && profiles.data.length > 0 && (
        <ul className="flex flex-col gap-2">
          {profiles.data.map((profile) => (
            <SupplyProfileItem key={profile.id} profile={profile} onArchive={archive} />
          ))}
        </ul>
      )}
    </section>
  );
};
