import React, { useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import { type DeskApi, DeskApiError, withDeskDeadline } from '../../api/deskApi';
import type { StoredTrigger } from '../../api/oneTimeAlerts';
import type { AlertChangeArtifact, AlertDraftArtifact, AlertSnapshot, BriefSchedule, DeskProfile, DeskTrigger } from '../../api/deskTypes';
import { compareDecimals, formatDecimal, formatUsdDecimal } from '../../format';
import { useAlertDraftApi } from '../DeskActionsContext';
import { twoDigits } from '../formParts';
import { primaryButtonClass } from './cardParts';

type Api = Pick<DeskApi, 'triggers' | 'profile'>;
type Review = AlertDraftArtifact | AlertChangeArtifact;
type Status = 'checking' | 'saving' | 'active' | 'scheduled' | 'failed' | 'unknown'
  | 'create' | 'brief' | 'existing' | 'limit' | 'removed' | 'route' | 'change' | 'updated' | 'stale' | 'duplicate' | 'paused' | 'edited';

function matches(trigger: StoredTrigger, draft: AlertDraftArtifact | AlertSnapshot) {
  return trigger.kind === draft.kind && Object.keys(trigger.config).length === Object.keys(draft.config).length
    && Object.entries(draft.config).every(([key, value]) => {
      const stored = trigger.config[key];
      return key === 'market_product' || key === 'delivery_point' ? value === stored
        : typeof stored === 'string' && compareDecimals(stored, value) === 0;
    });
}

// A history page can mount many drafts at once. Share only in-flight reads,
// never a cached result for a new confirmation.
const reads = new WeakMap<Api['triggers'], Promise<StoredTrigger[]>>();
const profiles = new WeakMap<Api['profile'], Promise<DeskProfile>>();

function sharedRead<K extends object, T>(pending: WeakMap<K, Promise<T>>, key: K, load: () => Promise<T>) {
  const existing = pending.get(key);
  if (existing) return existing;
  const read = withDeskDeadline(12_000, load).finally(() => {
    if (pending.get(key) === read) pending.delete(key);
  });
  pending.set(key, read);
  return read;
}

async function activeStatus(profile: Api['profile'], draft: AlertDraftArtifact): Promise<Status> {
  const schedule = draft.brief_schedule;
  if (!schedule) return 'active';
  // Replaying a saved draft can return the same trigger after its time changed.
  const { brief_schedule: stored } = await sharedRead(profiles, profile, () => profile.get());
  return stored.hour_utc === schedule.hour_utc && stored.minute_utc === schedule.minute_utc
    ? 'scheduled' : 'existing';
}

function sameSettings(trigger: DeskTrigger, expected: AlertSnapshot, schedule?: BriefSchedule | null) {
  return trigger.id === expected.id && trigger.enabled === expected.enabled && matches(trigger, expected)
    && trigger.cooldown_seconds === expected.cooldown_seconds
    && (schedule?.enabled ?? false) === (expected.brief_schedule?.enabled ?? false)
    && schedule?.hour_utc === expected.brief_schedule?.hour_utc
    && schedule?.minute_utc === expected.brief_schedule?.minute_utc;
}

async function inspect({ triggers, profile }: Api, draft: Review): Promise<Status> {
  const all = await sharedRead(reads, triggers, () => triggers.list());
  if (draft.artifact_type === 'alert_change') {
    const { before, after } = draft;
    const current = all.find(trigger => trigger.id === before.id);
    if (!current || current.kind === 'port_savings' || current.kind === 'physical_offer') return 'removed';
    const schedule = before.brief_schedule
      ? (await sharedRead(profiles, profile, () => profile.get())).brief_schedule : undefined;
    if (sameSettings(current, after, schedule)) return 'updated';
    // Even if someone changed the terms back, a newer version needs a new review.
    if (current.updated_at !== before.updated_at || !sameSettings(current, before, schedule)) return 'stale';
    // Legacy accounts can contain duplicates. They may still pause one
    // without changing the shared time or the market terms.
    const pauseOnly = !after.enabled && sameSettings({ ...before, enabled: false }, after, before.brief_schedule);
    if (!pauseOnly && all.some(trigger => trigger.id !== before.id && matches(trigger, after))) return 'duplicate';
    return 'change';
  }
  const schedule = draft.brief_schedule;
  const matching = all.filter(trigger => matches(trigger, draft));
  if (matching.some(trigger => trigger.enabled === true)) {
    return activeStatus(profile, draft);
  }
  if (matching.some(trigger => trigger.enabled === false)) return 'paused';
  if (all.some(trigger => trigger.id === draft.artifact_id)) return 'edited';
  return schedule ? 'brief' : 'create';
}

async function activate(api: Api, draft: Review): Promise<Status> {
  try {
    if (draft.artifact_type === 'alert_change') {
      const saved = await api.triggers.confirmChange(draft.artifact_id);
      return sameSettings(saved, draft.after, saved.brief_schedule) ? 'updated' : 'unknown';
    }
    // The server resolves the original terms and saves the schedule and
    // trigger together. Never reconstruct a trigger from rendered text.
    const saved = await api.triggers.fromChat(draft.artifact_id);
    if (saved.id !== draft.artifact_id || saved.enabled !== true || !matches(saved, draft)) return 'unknown';
    if (draft.brief_schedule) profiles.delete(api.profile);
    return activeStatus(api.profile, draft);
  } catch (error) {
    if (!(error instanceof DeskApiError) || error.status >= 500 || error.status === 408 || error.status < 400) {
      return 'unknown';
    }
    if (error.code === 'TRIGGER_REMOVED' || error.code === 'TRIGGER_NOT_FOUND') return 'removed';
    if (error.code === 'TRIGGER_CHANGED') return 'stale';
    if (error.code === 'TRIGGER_ROUTE') return 'route';
    if (error.code === 'TRIGGER_LIMIT') return 'limit';
    if (error.code === 'TRIGGER_EXISTS') {
      if (draft.artifact_type === 'alert_change') return 'duplicate';
      reads.delete(api.triggers);
      profiles.delete(api.profile);
      const status = await inspect(api, draft);
      return status === 'brief' || status === 'create' ? 'existing' : status;
    }
    return 'failed';
  }
}

// Update earlier messages about the same alert after a change in this chat.
const revisions = new WeakMap<Api['triggers'], Set<(id: string) => void>>();

export function AlertAction({ api, draft }: { api: Api; draft: Review }) {
  const { t } = useTranslation('desk');
  const [status, setStatus] = useState<Status>('checking');
  const busy = useRef(false);
  const changing = draft.artifact_type === 'alert_change';
  const id = changing ? draft.before.id : draft.artifact_id;
  useEffect(() => {
    let version = 0;
    const refresh = (updatedId: string) => {
      if (updatedId !== id || busy.current) return;
      const read = ++version;
      setStatus('checking');
      inspect(api, draft).catch(() => 'unknown' as const).then(next => { if (version === read) setStatus(next); });
    };
    const group = revisions.get(api.triggers) ?? new Set();
    revisions.set(api.triggers, group);
    group.add(refresh);
    refresh(id);
    return () => { ++version; group.delete(refresh); };
  }, [api, draft.artifact_id, id]);

  const run = async () => {
    if (busy.current) return;
    busy.current = true;
    // An interrupted write gets a read-only check before another confirmation.
    const check = status === 'unknown';
    setStatus(check ? 'checking' : 'saving');
    try {
      const result = await (check ? inspect(api, draft) : activate(api, draft));
      setStatus(result);
      if (result === 'updated') {
        reads.delete(api.triggers);
        profiles.delete(api.profile);
        revisions.get(api.triggers)?.forEach(refresh => refresh(id));
      }
    } catch {
      setStatus('unknown');
    } finally {
      busy.current = false;
    }
  };
  const retry = status === 'failed' || status === 'route';
  const ready = status === 'create' || status === 'brief' || status === 'change';
  const label = status === 'unknown' ? 'check' : retry ? 'retry' : status;
  return <div className="mt-1 flex flex-wrap items-center gap-2">
    {!ready && <span role="status" className={status === 'checking' || status === 'saving' ? 'flex min-h-11 items-center text-sm' : 'text-sm'}>{t(`alertChat.${changing && status === 'unknown' ? 'unknownChange' : status}`)}</span>}
    {(status === 'unknown' || retry || ready) && <button type="button" className={primaryButtonClass} onClick={run}>
      {t(`alertChat.${label}`)}
    </button>}
  </div>;
}

// The schedule stays fixed in UTC. Date the local equivalent because the
// offset at the next occurrence can differ from today's after a DST change.
export function briefingTime(schedule: BriefSchedule, language: string, now = new Date(), timeZone?: string) {
  const { hour_utc: hour, minute_utc: minute } = schedule;
  const time = `${twoDigits(hour)}:${twoDigits(minute)}`;
  const next = new Date(now);
  next.setUTCHours(hour, minute, 0, 0);
  if (next < now) next.setUTCDate(next.getUTCDate() + 1);
  const local = new Intl.DateTimeFormat('en', {
    timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
  }).format(next);
  if (local === time) return { time };
  const date = new Intl.DateTimeFormat(language, { timeZone, month: 'short', day: 'numeric' }).format(next);
  return { time, local, date };
}

export function alertTerms(t: TFunction, language: string, terms: Pick<AlertDraftArtifact, 'kind' | 'config' | 'brief_schedule'>) {
  const { kind, config, brief_schedule: schedule } = terms;
  const preview = schedule ? briefingTime(schedule, language) : undefined;
  return t(`alertChat.${preview?.local ? 'localBrief' : kind}`, {
    ...preview, product: formatMarketProduct(config.market_product), port: config.delivery_point,
    price: formatUsdDecimal(config.threshold_usd_per_mt ?? config.min_savings_usd_per_mt),
    quantity: formatDecimal(config.min_quantity_mt), nest: false,
  });
}

export function AlertDraftReply({ artifact }: { artifact: AlertDraftArtifact }) {
  const { t, i18n } = useTranslation('desk');
  const api = useAlertDraftApi();
  return <div data-testid="alert-draft-reply">
    <p>{alertTerms(t, i18n.language, artifact)}</p>
    {api && <AlertAction key={artifact.artifact_id} api={api} draft={artifact} />}
  </div>;
}
