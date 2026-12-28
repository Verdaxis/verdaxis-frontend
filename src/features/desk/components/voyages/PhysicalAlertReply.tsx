import React, { useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatMarketProduct } from '../../../../utils/marketProduct';
import type { DeskApi } from '../../api/deskApi';
import type { DeskEvent } from '../../api/deskTypes';
import { latestCheckedCard } from '../../api/oneTimeAlerts';
import {
  type PhysicalOfferAlert, type PhysicalOfferDraft, type PhysicalOfferTerms, type PhysicalOfferTrigger,
  activePhysicalTrigger, samePhysicalTerms,
} from '../../api/physicalAlerts';
import type { PhysicalOffer } from '../../api/voyages';
import { compareDecimals, formatDecimal, formatUsdDecimal } from '../../format';
import { useDeadlinePassed } from '../../hooks/useDeadlinePassed';
import { PriceDraftContext } from '../PriceDraftComparison';
import { useCostActions } from '../DeskActionsContext';
import { CancelAlert } from '../CancelAlert';
import { SavedBookingOffer } from './BookingOffer';
import { alertLabel, bookingLabel } from './bookingTime';
import { usePhysicalAlert } from './usePhysicalAlert';
import './VoyageReply.css';

type Triggers = DeskApi['triggers'];

function useAlertTerms(terms: PhysicalOfferTerms) {
  const { t, i18n } = useTranslation('desk');
  const amount = t('voyages.perTonne', { amount: formatUsdDecimal(terms.target_usd_per_mt) });
  const limit = t('physicalAlert.' + terms.comparator, { amount });
  return {
    vessel: terms.vessel, port: terms.delivery_point, product: formatMarketProduct(terms.market_product),
    quantity: formatDecimal(terms.quantity_mt), amount, limit, nest: false,
    until: alertLabel(terms.expires_at, terms.timezone, i18n.language, Date.parse(terms.expires_at) % 60_000 >= 1_000),
  };
}

function Terms({ terms, offer }: { terms: PhysicalOfferTerms; offer?: PhysicalOffer }) {
  const { t, i18n } = useTranslation('desk');
  const values = useAlertTerms(terms);
  const until = bookingLabel(terms.expires_at, terms.timezone, i18n.language, Date.parse(terms.expires_at) % 60_000 >= 1_000);
  return <>
    <p>{t('physicalAlert.terms', values)}</p>
    <small><time dateTime={terms.expires_at}>{t('physicalAlert.cutoff', { until })}</time></small>
    {offer && <QuoteTimes terms={terms} offer={offer} />}
  </>;
}

type Quote = { terms: PhysicalOfferTerms; offer: PhysicalOffer };

function QuoteTimes({ terms, offer }: Quote) {
  const { t, i18n } = useTranslation('desk');
  const stamp = (instant: string) => bookingLabel(instant, terms.timezone, i18n.language, true);
  return <small>
    <time dateTime={offer.as_of}>{t('physicalAlert.checked', { when: stamp(offer.as_of) })}</time>
    <br />
    <time dateTime={offer.expires_at}>{t('physicalAlert.checkExpiry', { when: stamp(offer.expires_at) })}</time>
  </small>;
}

function Observed({ terms, offer, fired = false }: Quote & { fired?: boolean }) {
  const { t, i18n } = useTranslation('desk');
  const values = useAlertTerms(terms);
  const equal = compareDecimals(offer.ask_usd_per_mt, terms.target_usd_per_mt) === 0;
  const ask = t('voyages.perTonne', { amount: formatUsdDecimal(offer.ask_usd_per_mt) });
  const when = alertLabel(offer.as_of, terms.timezone, i18n.language);
  return <div data-testid="physical-alert-observation">
    <strong>{t('physicalAlert.quote', { ...values, ask })}</strong>
    <p>{t(equal ? 'physicalAlert.atLimit' : 'physicalAlert.below', values)}</p>
    <small><time dateTime={offer.as_of}>{when}</time>{fired && <> · {t('physicalAlert.closed')}</>}</small>
  </div>;
}

function Latest({ terms, offer }: Quote) {
  const { t, i18n } = useTranslation('desk');
  const ask = t('voyages.perTonne', { amount: formatUsdDecimal(offer.ask_usd_per_mt) });
  return <>
    <strong>{t('physicalAlert.latest', { ask, quantity: formatDecimal(offer.quantity_mt) })}</strong>
    <details>
      <summary><time dateTime={offer.as_of}>{alertLabel(offer.as_of, terms.timezone, i18n.language)}</time>
        {' · '}{t('physicalAlert.beforeDelivery')}</summary>
      <QuoteTimes terms={terms} offer={offer} />
    </details>
  </>;
}

function CheckCurrent({ terms }: { terms: PhysicalOfferTerms }) {
  const actions = useCostActions();
  const expired = useDeadlinePassed(Date.parse(terms.expires_at));
  if (expired || !actions?.checkPhysicalOffers) return null;
  return <SavedBookingOffer renderOffer={offer => <Latest terms={terms} offer={offer} />} watch={{
    watch_id: terms.watch_id, revision: terms.revision, cutoff_at: terms.expires_at, timezone: terms.timezone,
    port: terms.delivery_point, product: terms.market_product, delivery_window: terms.availability_window, quantity_mt: terms.quantity_mt,
  }} />;
}

function Receipt({ card, triggers, invitation, canSave, history }: {
  card: PhysicalOfferDraft; triggers: Triggers; invitation?: React.ReactNode; canSave: boolean; history?: boolean;
}) {
  const { t } = useTranslation('desk');
  const { terms, artifact_id } = card;
  const values = useAlertTerms(terms);
  const id = useId();
  const notice = useRef<HTMLParagraphElement>(null);
  const restore = useRef(false);
  const paused = useCostActions()?.physicalOfferAlerts?.paused;
  const { status, offer, save, check } = usePhysicalAlert(card, triggers, canSave);
  const ask = status === 'pending' && canSave;
  const retry = status === 'unknown';
  const pending = ask || status === 'checking' || status === 'saving';
  const label = status === 'pending' && !canSave ? 'unconfirmed'
    : status === 'active' && paused ? 'paused' : status;
  useLayoutEffect(() => {
    if (!restore.current || status === 'saving' || status === 'checking') return;
    restore.current = false;
    if (document.activeElement === document.body && !document.hidden) notice.current?.focus({ preventScroll: true });
  }, [status]);
  const cancel = status === 'active' && <CancelAlert triggers={triggers} id={artifact_id}
    label={t('physicalAlert.cancel', values)} onRemoved={() => { restore.current = true; }} />;
  return <>
    {!history && pending && (invitation || <p>{t('physicalAlert.question', values)}</p>)}
    {!history && pending && <small><time dateTime={terms.expires_at}>{t('physicalAlert.cutoff', values)}</time></small>}
    <p id={id} ref={notice} role="status" tabIndex={-1}
      className={ask || status === 'checking' ? 'sr-only' : status === 'active' ? 'text-sm' : undefined}>
      {t('physicalAlert.status.' + label, values)}
    </p>
    {(ask || retry) && <button type="button" className={ask ? 'voyage-reply-save' : undefined}
      data-testid={ask ? 'physical-alert-save' : 'physical-alert-retry'} aria-describedby={id}
      onClick={event => {
        restore.current = event.detail === 0 && event.currentTarget === document.activeElement;
        if (retry) void check();
        else void save();
      }}>{t(retry ? 'physicalAlert.retry' : 'physicalAlert.save')}</button>}
    {status === 'already_met' && offer && <Observed terms={terms} offer={offer} />}
    {history ? cancel : !pending && <>
      <div className="voyage-saved-actions">
        <details>
          <summary>{t('physicalAlert.details')}</summary>
          <Terms terms={terms} offer={offer} />
          {cancel}
          {invitation && <div className="voyage-original"><small>{t('voyages.originalMessage')}</small>{invitation}</div>}
        </details>
        {status === 'already_met' && <CheckCurrent terms={terms} />}
      </div>
    </>}
  </>;
}

/** A historical request keeps its original terms. Only the latest verified
 * question can authorize a new one-time alert, even when older checks reopen. */
export function PhysicalAlertReply({ card, event, invitation }: {
  card: PhysicalOfferDraft; event: DeskEvent; invitation?: React.ReactNode;
}) {
  const { t } = useTranslation('desk');
  const source = useContext(PriceDraftContext);
  const actions = useCostActions();
  const [expanded, setExpanded] = useState(false);
  const values = useAlertTerms(card.terms);
  if (source?.role !== 'BUYER' || source?.threadId !== event.thread_id || event.kind !== 'assistant_turn') return null;
  const access = (event.mode === 'type' || event.mode === 'dictate') && event.content.guard?.replaced === false
    && event.content.stopped == null ? actions?.physicalOfferAlerts : undefined;
  const latest = source.events.at(-1) === event;
  const chat = latest && source.events.filter(row => row.thread_id === event.thread_id);
  const direct = !!chat && latestCheckedCard(chat, source.threadId) === card
    && !chat.some(row => row.kind === 'user_forwarded' || row.content.attached_untrusted_text?.trim());
  const fired = source.events.some(row => {
    const [first] = row.artifacts;
    const alert = first?.artifact_type === 'proactive_opportunity' && first.physical_offer_alert;
    return row.kind === 'proactive_card' && row.mode === 'proactive' && row.artifacts.length === 1
      && alert && alert.trigger_id === card.artifact_id && samePhysicalTerms(alert.terms, card.terms);
  });
  return <section className="voyage-reply w-full" data-testid="physical-alert-draft">
    {latest && access
      ? <Receipt card={card} triggers={access.triggers} canSave={direct && access.canCreate} invitation={invitation} />
      : <details onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>{t('physicalAlert.history', values)}</summary>
        <Terms terms={card.terms} />
        {fired ? <p>{t('physicalAlert.status.fired', values)}</p>
          : access && expanded && <Receipt card={card} triggers={access.triggers} canSave={false} history />}
        {invitation && <div className="voyage-original"><small>{t('voyages.originalMessage')}</small>{invitation}</div>}
      </details>}
  </section>;
}

export function PhysicalAlertNotice({ alert }: { alert: PhysicalOfferAlert }) {
  const { t } = useTranslation('desk');
  const { terms, physical_offer: offer } = alert;
  return <section className="voyage-reply w-full" data-testid="physical-alert-notice">
    <Observed terms={terms} offer={offer} fired />
    <div className="voyage-saved-actions">
      <details>
        <summary>{t('physicalAlert.details')}</summary>
        <Terms terms={terms} offer={offer} />
        <small>{t('physicalAlert.ended')}</small>
      </details>
      <CheckCurrent terms={terms} />
    </div>
  </section>;
}

export function PhysicalAlertItem({ trigger, api, paused, onRemoved }: {
  trigger: PhysicalOfferTrigger; api: DeskApi; paused: boolean; onRemoved: (id: string) => void;
}) {
  const { t } = useTranslation('desk');
  const valid = activePhysicalTrigger(trigger);
  const expired = useDeadlinePassed(valid ? Date.parse(trigger.expires_at) : undefined);
  if (!valid) return <li>{t('physicalAlert.status.unknown')}</li>;
  return <li data-testid="desk-physical-alert"
    className="min-w-0 space-y-1 rounded-lg border border-slate-200 p-2 text-sm [overflow-wrap:anywhere] dark:border-slate-700">
    <p className="font-semibold">{trigger.config.vessel} · {trigger.config.delivery_point}</p>
    <Terms terms={trigger.config} />
    {!expired && paused && <p>{t('physicalAlert.paused')}</p>}
    {expired ? <p>{t('voyages.expired')}</p>
      : <CancelAlert triggers={api.triggers} id={trigger.id} onRemoved={onRemoved}
        label={t('physicalAlert.cancel', { vessel: trigger.config.vessel, nest: false })} />}
  </li>;
}
