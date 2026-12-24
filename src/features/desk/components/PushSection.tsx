import React, { useEffect, useState } from 'react';
import { Bell, BellOff, Loader2, Share, Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '../../../components/ui/InfoTip';
import type { DeskApi } from '../api/deskApi';
import type { DeskCapabilities } from '../api/deskTypes';
import {
  activeRegistration,
  applicationServerKey,
  currentDeskSubscription,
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
import { hintClass, sectionClass } from './formParts';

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
 * An opt-in that stopped because its user signed out or another user signed
 * in. The section belongs to that session, so it shows no error.
 */
class PushSessionEndedError extends Error {
  constructor() {
    super('The session that turned notifications on has ended.');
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

/** Turns Desk notifications on or off for this browser. */
export const PushSection: React.FC<PushSectionProps> = ({ api, capabilities, onCapabilitiesChanged }) => {
  const { t } = useTranslation('desk');
  const [support, setSupport] = useState(() => pushSupport(readPushEnvironment()));
  // Null until the browser has said whether it holds a subscription.
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  useEffect(() => {
    if (support === 'unsupported' || support === 'ios_install_required') return undefined;
    let active = true;
    void (async () => {
      try {
        const subscription = await currentDeskSubscription();
        if (active) setSubscribed(subscription !== null);
      } catch {
        if (active) setSubscribed(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [support]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setErrorKey(null);
    try {
      await action();
    } catch (error) {
      if (!(error instanceof PushSessionEndedError)) setErrorKey(pushErrorKey(error));
    } finally {
      setBusy(false);
      // The browser permission can change during the prompt.
      setSupport(pushSupport(readPushEnvironment()));
    }
  };

  const turnOn = () => run(async () => {
    // The session is read before the first prompt or wait, and checked after
    // each one: a subscription must never be registered for a user who
    // signed in while this opt-in was waiting.
    const session = watchPushSession();
    const assertSameSession = () => {
      if (!session.isCurrent()) throw new PushSessionEndedError();
    };
    let subscription: PushSubscription | null = null;
    // True when this opt-in made the browser subscription. Another tab can
    // hold one that works; a failure here must not remove it.
    let createdSubscription = false;
    try {
      assertSameSession();
      const permission = await Notification.requestPermission();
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
      subscription = await ready.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(vapidKey),
      });
      createdSubscription = existingSubscription === null;
      assertSameSession();
      const saved = await api.push.subscribe(subscriptionInput(subscription, navigator.userAgent || null));
      assertSameSession();
      writeStoredSubscription({ endpoint: subscription.endpoint, id: saved.id });
      setSubscribed(true);
      onCapabilitiesChanged();
    } catch (error) {
      // Notifications are on only when the server holds the subscription for
      // this user too. Without it, the browser subscription receives nothing,
      // or would notify the wrong user, so remove the one that this opt-in
      // made: the section then says Off and offers a retry. A subscription
      // that was there before belongs to another tab and stays.
      if (createdSubscription) await subscription?.unsubscribe().catch(() => false);
      setSubscribed(false);
      throw error;
    } finally {
      session.dispose();
    }
  });

  const turnOff = () => run(async () => {
    const subscription = await currentDeskSubscription();
    const stored = readStoredSubscription();
    // Remove the server copy first: a browser subscription without one receives nothing.
    if (stored && (!subscription || stored.endpoint === subscription.endpoint)) {
      await api.push.unsubscribe(stored.id);
    }
    await subscription?.unsubscribe();
    writeStoredSubscription(null);
    setSubscribed(false);
    onCapabilitiesChanged();
  });

  return (
    <section aria-labelledby="desk-push" className={sectionClass}>
      <div className="flex items-center gap-1">
        <h2 id="desk-push" className="flex items-center gap-1.5 text-sm font-semibold">
          <Bell aria-hidden="true" className="h-4 w-4" />
          {t('push.title')}
        </h2>
        <InfoTip about={t('push.title')} className="-my-1">{t('push.description')}</InfoTip>
      </div>
      {support === 'ios_install_required' && (
        <p role="status" className="text-xs font-medium text-amber-800 dark:text-amber-200">{t('push.iosRequired')}</p>
      )}
      {support === 'unsupported' && (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{t('push.unsupported')}</p>
      )}
      {support === 'denied' && (
        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">{t('push.blocked')}</p>
      )}
      {support === 'supported' && subscribed !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-600 dark:text-slate-300">
            {subscribed ? t('push.onHere') : t('push.offHere')}
          </span>
          {subscribed ? (
            <button type="button" className={secondaryButtonClass} disabled={busy} onClick={() => void turnOff()}>
              {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <BellOff aria-hidden="true" className="h-4 w-4" />}
              {t('push.turnOff')}
            </button>
          ) : (
            <button type="button" className={primaryButtonClass} disabled={busy} onClick={() => void turnOn()}>
              {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Bell aria-hidden="true" className="h-4 w-4" />}
              {errorKey ? t('actions.retry') : t('push.turnOn')}
            </button>
          )}
        </div>
      )}
      {capabilities.has_push && (support !== 'supported' || subscribed === false) && (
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
