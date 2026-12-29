import React, { useContext, useRef, useState } from 'react';
import { KeyRound, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { foldAway } from '../../../components/motion/effects';
import { RingCheck } from '../../../components/motion/RingCheck';
import { InfoTip } from '../../../components/ui/InfoTip';
import { getAuthGeneration } from '../../../services/authToken';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities, DeskPasskeyCredential } from '../api/deskTypes';
import { createPasskey, isPasskeySupported } from '../api/webauthn';
import { formatDateTime } from '../format';
import { useDeskResource } from '../hooks/useDeskResource';
import { DeskReloadOwner } from '../hooks/pendingTurn';
import { actionErrorKey, assertConfirmationSession, signStepUp } from './DeskActionsContext';
import { LoadError } from './LoadError';
import { ConfirmDialog } from './artifacts/ConfirmDialog';
import { ErrorText, secondaryButtonClass } from './artifacts/cardParts';
import { fieldLabelClass, inputClass } from './formParts';
import { disclosure, settingsRow } from './settingsParts';
import { useSettingsEdit } from './SettingsScope';

/** The longest passkey label the server stores. */
const MAX_LABEL_LENGTH = 120;

interface PasskeySectionProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
  onCapabilitiesChanged: () => void;
}

/** The user's passkeys: add one on this device, see each one, and remove one. */
export const PasskeySection: React.FC<PasskeySectionProps> = ({ api, capabilities, onCapabilitiesChanged }) => {
  const { t, i18n } = useTranslation('desk');
  const credentials = useDeskResource(api.webauthn.credentials);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const [removing, setRemoving] = useState<DeskPasskeyCredential | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  useSettingsEdit(busy || !!label.trim() || !!removing);
  const supported = isPasskeySupported();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const removingItem = useRef<HTMLLIElement | null>(null);
  const generation = getAuthGeneration();
  const account = useContext(DeskReloadOwner);
  const current = () => generation === getAuthGeneration() && account?.active !== false;

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setAdded(false);
    setErrorKey(null);
    try {
      await action();
    } catch (error) {
      if (current()) setErrorKey(actionErrorKey(error));
    } finally {
      // Read the passkeys again also after a failure: another device can
      // have added or removed one while this panel was open. With a stale
      // `has_passkey`, the server refuses an unsigned addition, and only a
      // fresh read makes the next attempt sign it.
      if (current()) {
        void credentials.reload();
        onCapabilitiesChanged();
      }
      setBusy(false);
    }
  };

  // A stolen session alone must not add an attacker's passkey, so a user
  // with a passkey signs the addition with it. The first passkey has nothing
  // to sign with.
  const register = () => run(async () => {
    const assertion = capabilities.has_passkey
      ? await signStepUp(api, 'register', 'add-credential', generation, account)
      : undefined;
    assertConfirmationSession(generation, account);
    const start = await api.webauthn.registerStart(assertion);
    assertConfirmationSession(generation, account);
    const credential = await createPasskey(start.options);
    assertConfirmationSession(generation, account);
    await api.webauthn.registerFinish({
      challenge_id: start.challenge_id,
      label: label.trim() || t('passkey.defaultLabel'),
      credential,
    });
    if (current()) {
      setLabel('');
      setAdded(true);
    }
  });

  // A removal lowers the protection of every confirmation, so a user with a
  // passkey signs it with one; a stolen session alone cannot remove a passkey.
  // The challenge schema has no removal purpose, so the removal uses the
  // passkey-management purpose `register` with a target that names the
  // removal of this one credential.
  const revoke = (credential: DeskPasskeyCredential) => run(async () => {
    const assertion = capabilities.has_passkey
      ? await signStepUp(api, 'register', `revoke-credential:${credential.id}`, generation, account)
      : undefined;
    assertConfirmationSession(generation, account);
    await api.webauthn.revokeCredential(credential.id, assertion);
    if (!current()) return;
    setRemoving(null);
    await foldAway(removingItem.current, () => {
      if (current()) credentials.setData((entries) => (entries ?? []).filter((entry) => entry.id !== credential.id));
    });
    if (current()) headingRef.current?.focus({ preventScroll: true });
  });

  return (
    <section aria-labelledby="desk-passkey" className={settingsRow}>
      <div className="flex items-center gap-1">
        <h2 ref={headingRef} tabIndex={-1} id="desk-passkey" className="flex items-center gap-1.5 text-sm font-semibold">
          <KeyRound aria-hidden="true" className="h-4 w-4" />
          {t('passkey.title')}
        </h2>
        <InfoTip about={t('passkey.title')} className="-my-1">
          {capabilities.has_passkey ? t('passkey.registered') : t('passkey.notRegistered')}
        </InfoTip>
      </div>
      {credentials.state === 'loading' && credentials.data === null && (
        <p role="status" className="text-sm text-slate-500">{t('session.loading')}</p>
      )}
      {credentials.state === 'error' && <LoadError message={t('passkey.loadError')} onRetry={credentials.reload} />}
      <ul className="flex flex-col gap-1">
        {(credentials.data ?? []).map((credential) => (
          <li
            key={credential.id}
            data-testid="desk-passkey-credential"
            className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1.5 text-xs
              dark:bg-slate-800/60"
          >
            <div className="min-w-0">
              <p className="font-medium">{credential.label}</p>
              <p className="text-slate-500 dark:text-slate-400">
                {credential.last_used_at
                  ? t('passkey.lastUsed', { time: formatDateTime(credential.last_used_at, i18n.language) })
                  : t('passkey.added', { time: formatDateTime(credential.created_at, i18n.language) })}
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={(event) => {
                setErrorKey(null);
                removingItem.current = event.currentTarget.closest('li');
                setRemoving(credential);
              }}
              aria-label={t('passkey.remove', { label: credential.label })}
              className="rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-red-700 dark:hover:bg-slate-700"
            >
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
      {!supported && <p className="text-xs text-amber-700 dark:text-amber-300">{t('errors.passkey.unsupported')}</p>}
      {supported && (
        <div className="flex flex-wrap items-end gap-2">
          <details className="min-w-40 flex-1">
            <summary className={`${disclosure} break-words`}>{label.trim() || t('settingsChat.deviceLabel')}</summary>
            <label className={fieldLabelClass}>
              {t('passkey.labelField')}
              <input
                className={inputClass}
                value={label}
                maxLength={MAX_LABEL_LENGTH}
                disabled={busy}
                placeholder={t('passkey.defaultLabel')}
                onChange={(event) => setLabel(event.target.value)}
              />
            </label>
          </details>
          <button type="button" className={secondaryButtonClass} onClick={() => void register()} disabled={busy}>
            {((busy && !removing) || added) && <RingCheck done={added} />}
            {capabilities.has_passkey ? t('passkey.addAnother') : t('passkey.add')}
          </button>
        </div>
      )}
      {!removing && <ErrorText message={errorKey ? t(errorKey) : null} />}
      {removing && (
        <ConfirmDialog
          title={t('passkey.removeTitle')}
          description={t('passkey.removeDescription')}
          confirmLabel={t('passkey.removeConfirm')}
          tone="danger"
          busy={busy}
          onCancel={() => setRemoving(null)}
          onConfirm={() => void revoke(removing)}
        >
          <p className="text-sm font-semibold">{removing.label}</p>
          <ErrorText message={errorKey ? t(errorKey) : null} />
        </ConfirmDialog>
      )}
    </section>
  );
};
