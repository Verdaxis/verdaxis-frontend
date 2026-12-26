import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Bell, BellOff, Loader2, Share, Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '../../../components/ui/InfoTip';
import { getAuthIdentity } from '../../../services/authToken';
import {
  beginDeskPushBinding,
  commitDeskPushBinding,
  deskPushRevision,
  isCurrentDeskPushRevision,
  retireDeskPushBinding,
} from '../../../services/deskPushBinding';
import { DESK_PUSH_OWNER_CHANGED, DESK_PUSH_SUBSCRIPTION_KEY } from '../../../services/deskPushSignOut';
import { DeskReloadOwner } from '../hooks/pendingTurn';
import { DeskApiError, type DeskApi } from '../api/deskApi';
import type { DeskCapabilities } from '../api/deskTypes';
import {
  activeRegistration,
  applicationServerKey,
  currentDeskPushDevice,
  currentDeskSubscription,
  type DeskPushDevice,
  deskPushRegistration,
  pushSupport,
  readPushEnvironment,
  readStoredSubscription,
  subscriptionInput,
  watchPushSession,
  writeStoredSubscription,
} from '../push';
import { actionErrorKey } from './DeskActionsContext';
import { ErrorText, primaryButtonClass, secondaryButtonClass } from './artifacts/cardParts';
import { hintClass } from './formParts';
import { settingsRow } from './settingsParts';
import { useSettingsEdit } from './SettingsScope';

/** A push step that failed for a reason the user can act on. */
class PushStepError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(key);
    this.name = 'PushStepError';
    this.key = key;
  }
}

const pushErrorKey = (error: unknown) => (error instanceof PushStepError ? error.key : actionErrorKey(error));

/**
 * A settings change that stopped because its user signed out or another user signed
 * in. The section belongs to that session, so it shows no error.
 */
class PushSessionEndedError extends Error {
  constructor() {
    super('The session that changed notifications has ended.');
    this.name = 'PushSessionEndedError';
  }
}

const PhoneGuidance: React.FC<{ emphasizeIos: boolean }> = ({ emphasizeIos }) => {
  const { t } = useTranslation('desk');
  const iosSteps = (
    <div
      data-testid="push-ios-guidance"
      className={emphasizeIos
        ? 'rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 '
          + 'dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100'
        : 'text-xs text-slate-600 dark:text-slate-300'}
    >
      <p className="flex items-center gap-1 font-semibold">
        <Share aria-hidden="true" className="h-3.5 w-3.5" />
        {t('push.iosTitle')}
      </p>
      <ol className="mt-1 list-decimal pl-5">
        <li>{t('push.iosStep1')}</li>
        <li>{t('push.iosStep2')}</li>
        <li>{t('push.iosStep3')}</li>
      </ol>
    </div>
  );
  return (
    <div className="flex flex-col gap-2">
      {iosSteps}
      <div data-testid="push-android-guidance" className="text-xs text-slate-600 dark:text-slate-300">
        <p className="flex items-center gap-1 font-semibold">
          <Smartphone aria-hidden="true" className="h-3.5 w-3.5" />
          {t('push.androidTitle')}
        </p>
        <p className="mt-1">{t('push.androidBody')}</p>
      </div>
    </div>
  );
};

interface PushSectionProps {
  api: DeskApi;
  capabilities: DeskCapabilities;
  onCapabilitiesChanged: () => void;
}

const deviceStatusKeys: Record<DeskPushDevice['availability'], string> = {
  active: 'push.onHere',
  refresh: 'push.refresh',
  lost: 'push.refresh',
  local: 'push.local',
  retry: 'push.checkFailed',
  unverified: 'push.unverified',
};

/** Turns Desk notifications on or off for this browser. */
export const PushSection: React.FC<PushSectionProps> = ({ api, capabilities, onCapabilitiesChanged }) => {
  const { t } = useTranslation('desk');
  const [support, setSupport] = useState(() => pushSupport(readPushEnvironment()));
  const owner = useContext(DeskReloadOwner)?.id ?? getAuthIdentity();
  // Undefined while checking, null if this browser has no subscription.
  const [device, setDevice] = useState<DeskPushDevice | null>();
  const [checkFailed, setCheckFailed] = useState(false);
  const probe = useRef<AbortController | null>(null);
  const changing = useRef(false);
  const [pending, setPending] = useState<'on' | 'off' | null>(null);
  const busy = pending !== null;
  const [errorKey, setErrorKey] = useState<string | null>(null);

  useSettingsEdit(busy);
  const read = useCallback(async () => {
    if (changing.current) return;
    probe.current?.abort();
    const check = new AbortController();
    probe.current = check;
    setSupport(pushSupport(readPushEnvironment()));
    setCheckFailed(false);
    setDevice(undefined);
    try {
      const current = await currentDeskPushDevice(owner, capabilities.vapid_public_key, api.push, check.signal);
      if (!check.signal.aborted) setDevice(current);
    } catch {
      if (!check.signal.aborted) setCheckFailed(true);
    }
  }, [owner, capabilities.vapid_public_key, api.push]);

  useEffect(() => {
    if (support === 'unsupported' || support === 'ios_install_required') return undefined;
    const resume = () => { if (document.visibilityState === 'visible') void read(); };
    const changed = (event: StorageEvent) => {
      if (!event.key || event.key === DESK_PUSH_SUBSCRIPTION_KEY) void read();
    };
    void read();
    window.addEventListener('storage', changed);
    window.addEventListener(DESK_PUSH_OWNER_CHANGED, read);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      probe.current?.abort();
      window.removeEventListener('storage', changed);
      window.removeEventListener(DESK_PUSH_OWNER_CHANGED, read);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [support, read, capabilities.has_push]);

  useEffect(() => {
    if (device?.expiresAt === undefined || device.availability !== 'active') return;
    const expiresAt = device.expiresAt;
    let timer: ReturnType<typeof setTimeout>;
    const expire = () => {
      const remaining = expiresAt - Date.now();
      if (remaining > 0) timer = setTimeout(expire, Math.min(remaining, 2_000_000_000));
      else setDevice(current => current === device ? { ...device, availability: 'refresh' } : current);
    };
    expire();
    return () => clearTimeout(timer);
  }, [device]);

  const run = async (change: 'on' | 'off', action: () => Promise<void>) => {
    if (changing.current) return;
    changing.current = true;
    probe.current?.abort();
    setPending(change);
    setErrorKey(null);
    try {
      await action();
    } catch (error) {
      if (!(error instanceof PushSessionEndedError)) setErrorKey(pushErrorKey(error));
    } finally {
      changing.current = false;
      setPending(null);
      // The browser permission can change during the prompt.
      setSupport(pushSupport(readPushEnvironment()));
    }
  };

  const turnOn = () => run('on', async () => {
    // The session is read before the first prompt or wait, and checked after
    // each one: a subscription must never be registered for a user who
    // signed in while this opt-in was waiting.
    const session = watchPushSession();
    const assertSameSession = () => {
      if (!session.isCurrent()) throw new PushSessionEndedError();
    };
    let revision: string | undefined;
    let subscription: PushSubscription | null = null;
    // True when this opt-in made the browser subscription. Another tab can
    // hold one that works; a failure here must not remove it.
    let createdSubscription = false;
    try {
      assertSameSession();
      // Start the permission prompt within the user gesture. Reserve the
      // opt-in concurrently so a profile restored in another tab can retire it.
      const reservation = deskPushRevision().then(previous => {
        assertSameSession();
        return beginDeskPushBinding(previous, owner ?? undefined);
      });
      const [pending, permission] = await Promise.all([
        reservation, Notification.requestPermission().catch(() => 'denied'),
      ]);
      revision = pending;
      assertSameSession();
      if (permission !== 'granted') throw new PushStepError('push.errors.denied');
      const vapidKey = capabilities.vapid_public_key || await api.push.vapidKey();
      assertSameSession();
      const registration = await deskPushRegistration();
      assertSameSession();
      if (!registration) throw new PushStepError('push.errors.noWorker');
      // A worker registered just now is still installing; subscribe once it is active.
      const ready = await activeRegistration(registration).catch(() => {
        throw new PushStepError('push.errors.noWorker');
      });
      assertSameSession();
      const existingSubscription = await ready.pushManager.getSubscription();
      assertSameSession();
      if (!await isCurrentDeskPushRevision(revision, true)) throw new PushSessionEndedError();
      assertSameSession();
      subscription = await ready.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(vapidKey),
      });
      createdSubscription = existingSubscription === null;
      if (!owner || !await isCurrentDeskPushRevision(revision, true)) throw new PushSessionEndedError();
      assertSameSession();
      const saved = await api.push.subscribe(subscriptionInput(subscription, navigator.userAgent || null));
      assertSameSession();
      const { endpoint } = subscription;
      if (!saved.id || saved.endpoint !== endpoint
        || !await commitDeskPushBinding(revision, endpoint, saved.subscription_binding, owner)) {
        throw new Error('Could not verify this device for notifications.');
      }
      assertSameSession();
      writeStoredSubscription({ endpoint, id: saved.id });
      setDevice({ endpoint, revision, verified: true, availability: 'active', expiresAt: subscription.expirationTime ?? undefined });
      onCapabilitiesChanged();
    } catch (error) {
      // Never roll back a later opt-in, even if it reused the same endpoint
      // and has not yet saved its server ID. A logout can leave a tombstone.
      const rollback = revision && (await retireDeskPushBinding(revision) || await isCurrentDeskPushRevision(undefined));
      if (rollback && createdSubscription && subscription && readStoredSubscription()?.endpoint !== subscription.endpoint) {
        await subscription.unsubscribe().catch(() => false);
      }
      if (session.isCurrent()) {
        const current = await currentDeskPushDevice(owner, capabilities.vapid_public_key, api.push).catch(() => undefined);
        if (session.isCurrent()) {
          setDevice(current);
          setCheckFailed(current === undefined);
        }
      }
      throw error;
    } finally {
      session.dispose();
    }
  });

  const turnOff = () => run('off', async () => {
    if (!device) return;
    const { endpoint, revision } = device;
    const session = watchPushSession();
    const stored = readStoredSubscription();
    const isCurrent = async () => {
      if (!await isCurrentDeskPushRevision(revision)) return false;
      const current = readStoredSubscription();
      return session.isCurrent() && current?.id === stored?.id && current?.endpoint === stored?.endpoint;
    };
    try {
      const subscription = await currentDeskSubscription();
      if ((subscription && subscription.endpoint !== endpoint) || !await isCurrent()) return;
      // A known binding for another account can be removed in the browser
      // without sending its server ID under the current account.
      if (stored?.endpoint === endpoint && (!revision || device.verified) && device.availability !== 'lost') {
        try {
          await api.push.unsubscribe(stored.id);
        } catch (error) {
          // The row may have disappeared between the status check and this tap.
          if (!(error instanceof DeskApiError && error.status === 404 && error.code === 'PUSH_SUBSCRIPTION_NOT_FOUND')) throw error;
        }
        if (!await isCurrent()) return;
      }
      if (revision && !await retireDeskPushBinding(revision)) return;
      if (!await isCurrent()) return;
      await subscription?.unsubscribe();
      if (!await isCurrent()) return;
      writeStoredSubscription(null);
      setDevice(null);
      onCapabilitiesChanged();
    } finally {
      session.dispose();
    }
  });

  const heading = (
    <h2 id="desk-push" className="flex items-center gap-1.5 text-sm font-semibold">
      <Bell aria-hidden="true" className="h-4 w-4" />
      {t('push.title')}
    </h2>
  );
  const remove = device && (
    <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => void turnOff()}>
      {pending === 'off'
        ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
        : <BellOff aria-hidden="true" className="h-4 w-4" />}
      {t('push.turnOff')}
    </button>
  );
  // A null key explicitly disables delivery. Older servers omit the field
  // and still support the key route. Revocation stays available during a pause.
  const active = capabilities.enabled && capabilities.proactive_enabled && !capabilities.paused;
  if (!active || capabilities.vapid_public_key === null) {
    if (!active && !device?.verified) return null;
    return (
      <section aria-labelledby="desk-push" className={settingsRow}>
        {heading}
        <p role="status" className={hintClass}>{t(device?.availability === 'active' ? 'push.registered' : 'push.unavailable')}</p>
        {device?.verified && remove}
        <ErrorText message={errorKey ? t(errorKey) : null} />
      </section>
    );
  }
  const bookingAlerts = capabilities.watch_mode === 'manual' && capabilities.role === 'BUYER';
  const status = device?.availability;
  const retry = checkFailed || status === 'retry';
  const statusKey = checkFailed ? 'push.checkFailed' : status ? deviceStatusKeys[status]
    : device === undefined ? 'push.checking' : 'push.offHere';
  return (
    <section aria-labelledby="desk-push" className={settingsRow}>
      <div className="flex items-center gap-1">
        {heading}
        <InfoTip about={t('push.title')} className="-my-1">{t('push.description')}</InfoTip>
      </div>
      {support === 'supported' && device === null && (
        <p className="text-xs text-slate-600 dark:text-slate-300">{t(bookingAlerts ? 'settingsChat.watchPush' : 'settingsChat.push')}</p>
      )}
      {support === 'ios_install_required' && (
        <p role="status" className="text-xs font-medium text-amber-800 dark:text-amber-200">{t('push.iosRequired')}</p>
      )}
      {support === 'unsupported' && (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{t('push.unsupported')}</p>
      )}
      {support === 'denied' && (
        <>
          <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{t('push.blocked')}</p>
          {device?.verified && remove}
        </>
      )}
      {support === 'supported' && (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-xs text-slate-600 dark:text-slate-300">
            {t(statusKey)}
          </span>
          {retry && (
            <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => void read()}>
              {t('actions.retry')}
            </button>
          )}
          {(device === null || status === 'unverified') && (
            <button type="button" className={primaryButtonClass} disabled={busy} onClick={() => void turnOn()}>
              {pending === 'on'
                ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                : <Bell aria-hidden="true" className="h-4 w-4" />}
              {errorKey ? t('actions.retry') : t('push.turnOn')}
            </button>
          )}
          {remove}
        </div>
      )}
      {capabilities.has_push && (device === null || status === 'lost' || status === 'unverified'
        || support === 'unsupported' || support === 'ios_install_required') && (
        <p className={hintClass}>{t('push.otherDevices')}</p>
      )}
      <ErrorText message={errorKey ? t(errorKey) : null} />
      <details open={support === 'ios_install_required' || support === 'unsupported'} className="text-xs">
        <summary className="cursor-pointer text-slate-600 dark:text-slate-300">{t('push.phoneHelp')}</summary>
        <div className="mt-2">
          <PhoneGuidance emphasizeIos={support === 'ios_install_required'} />
        </div>
      </details>
    </section>
  );
};
