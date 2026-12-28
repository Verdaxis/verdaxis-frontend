import React from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { AlertChangeArtifact } from '../../api/deskTypes';
import { compareDecimals, formatDecimal, formatUsdDecimal } from '../../format';
import { useAlertDraftApi } from '../DeskActionsContext';
import { AlertAction, alertTerms, briefingTime } from './AlertDraftReply';

function previousValue({ before, after }: AlertChangeArtifact, language: string, t: TFunction) {
  const schedule = before.brief_schedule;
  if (schedule && (schedule.hour_utc !== after.brief_schedule?.hour_utc
    || schedule.minute_utc !== after.brief_schedule?.minute_utc)) {
    return briefingTime(schedule, language).time + ' UTC';
  }
  for (const key of ['threshold_usd_per_mt', 'min_savings_usd_per_mt', 'min_quantity_mt']) {
    const value = before.config[key];
    if (value && compareDecimals(value, after.config[key]) !== 0) {
      return key === 'min_quantity_mt'
        ? t('alertChat.tonnes', { value: formatDecimal(value) })
        : t('alertChat.perTonne', { value: formatUsdDecimal(value) });
    }
  }
  return null;
}

export function AlertChangeReply({ artifact }: { artifact: AlertChangeArtifact }) {
  const { t, i18n } = useTranslation('desk');
  const api = useAlertDraftApi();
  const { before, after } = artifact;
  const previous = previousValue(artifact, i18n.language, t);
  return <div data-testid="alert-change-reply">
    <p>{alertTerms(t, i18n.language, after)}{' '}
      {previous && t('alertChat.previous', { value: previous })}{' '}
      {before.enabled !== after.enabled
        ? t(after.enabled ? 'alertChat.resume' : 'alertChat.pause')
        : !after.enabled && t('alertChat.stayPaused')}
    </p>
    {api && <AlertAction key={artifact.artifact_id} api={api} draft={artifact} />}
  </div>;
}
