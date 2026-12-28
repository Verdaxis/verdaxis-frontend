import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type DeskApi, DeskApiError, withDeskDeadline } from '../api/deskApi';
import type { ClosedAlertStatus } from '../api/oneTimeAlerts';
import { watchRemoved } from './alertChanges';
import { actionErrorKey } from './DeskActionsContext';
import { useSettingsEdit } from './SettingsScope';
import { dangerSecondaryButtonClass, ErrorText, secondaryButtonClass } from './artifacts/cardParts';

/** One-time alerts can only be cancelled. A new alert requires new consent. */
export function CancelAlert({ triggers, id, label, onRemoved }: {
  triggers: DeskApi['triggers']; id: string; label: string; onRemoved?: (id: string) => void;
}) {
  const { t } = useTranslation('desk');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const guard = useRef(false);
  useSettingsEdit(confirm || busy);
  const remove = async () => {
    if (guard.current) return;
    guard.current = true;
    setBusy(true);
    setError(undefined);
    let status: ClosedAlertStatus = 'inactive';
    try {
      status = await withDeskDeadline(12_000, () => triggers.remove(id));
    } catch (cause) {
      if (!(cause instanceof DeskApiError && cause.code === 'TRIGGER_NOT_FOUND')) {
        setError(actionErrorKey(cause));
        guard.current = false;
        setBusy(false);
        return;
      }
    }
    watchRemoved(triggers, id, status);
    onRemoved?.(id);
  };
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy} className={secondaryButtonClass}
        aria-label={confirm ? undefined : label}
        onClick={() => { setConfirm(!confirm); setError(undefined); }}>
        {t(confirm ? 'portSavings.keep' : 'portSavings.cancel')}
      </button>
      {confirm && <button type="button" disabled={busy} className={dangerSecondaryButtonClass} onClick={remove}>
        {t('portSavings.confirm')}
      </button>}
      {error && <ErrorText message={t(error)} />}
    </div>
  );
}
