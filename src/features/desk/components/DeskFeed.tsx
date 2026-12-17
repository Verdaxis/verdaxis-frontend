import React, { useEffect, useMemo, useRef } from 'react';
import { Forward, Mic, Phone, Radio, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DeskArtifact, DeskEvent } from '../api/deskTypes';
import { ArtifactRenderer } from './artifacts/ArtifactRenderer';
import { VelaFold } from './VelaFold';

const UserMessage: React.FC<{ event: DeskEvent }> = ({ event }) => {
  const { t } = useTranslation('desk');
  const attached = event.content.attached_untrusted_text;
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-sky-600 px-3 py-2 text-sm text-white">
        {event.kind === 'user_voice' && (
          <span className="mb-0.5 flex items-center gap-1 text-[11px] opacity-80">
            {event.mode === 'call'
              ? <Phone aria-hidden="true" className="h-3 w-3" />
              : <Mic aria-hidden="true" className="h-3 w-3" />}
            {t(event.mode === 'call' ? 'feed.viaCall' : 'feed.viaDictation')}
          </span>
        )}
        {event.content.text && <p className="whitespace-pre-wrap">{event.content.text}</p>}
        {attached && (
          <details className="mt-1 text-xs">
            <summary className="flex cursor-pointer items-center gap-1 opacity-90">
              <Forward aria-hidden="true" className="h-3 w-3" />
              {t('feed.forwardedAttachment')}
            </summary>
            <p className="mt-1 whitespace-pre-wrap rounded bg-sky-700/60 p-2">{attached}</p>
          </details>
        )}
      </div>
    </div>
  );
};

const ArtifactList: React.FC<{ event: DeskEvent }> = ({ event }) => (
  event.artifacts.length > 0 ? (
    <div className="mt-2 flex flex-col gap-2">
      {event.artifacts.map((artifact) => (
        <ArtifactRenderer key={artifact.artifact_id} artifact={artifact} />
      ))}
    </div>
  ) : null
);

const AssistantMessage: React.FC<{ event: DeskEvent }> = ({ event }) => (
  <div className="flex flex-col items-start">
    {event.content.text && (
      <div className="max-w-[90%] rounded-2xl rounded-bl-sm bg-slate-100 px-3 py-2 text-sm text-slate-900
        dark:bg-slate-800 dark:text-slate-100">
        <p className="whitespace-pre-wrap">{event.content.text}</p>
      </div>
    )}
    <ArtifactList event={event} />
  </div>
);

const ProactiveCard: React.FC<{ event: DeskEvent }> = ({ event }) => {
  const { t } = useTranslation('desk');
  return (
    <div
      data-testid="desk-proactive-card"
      className="rounded-2xl border border-amber-300 bg-amber-50/60 p-2 dark:border-amber-700 dark:bg-amber-950/30"
    >
      <p className="mb-1 flex items-center gap-1 text-xs font-semibold text-amber-800 dark:text-amber-200">
        <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
        {t('feed.proactive')}
      </p>
      {event.content.text && <p className="text-sm">{event.content.text}</p>}
      <ArtifactList event={event} />
    </div>
  );
};

const FeedEvent: React.FC<{ event: DeskEvent }> = ({ event }) => {
  switch (event.kind) {
    case 'user_text':
    case 'user_voice':
    case 'user_forwarded':
      return <UserMessage event={event} />;
    case 'assistant_turn':
    case 'artifact':
      return <AssistantMessage event={event} />;
    case 'proactive_card':
      return <ProactiveCard event={event} />;
    case 'system_event':
      // A receipt of an order that a mandate placed arrives as a system event with its artifact.
      return (
        <div className="flex flex-col items-center">
          {event.content.text && (
            <p className="text-center text-xs text-slate-500 dark:text-slate-400">{event.content.text}</p>
          )}
          <ArtifactList event={event} />
        </div>
      );
    default:
      return null;
  }
};

/**
 * The artifacts of a voice session that the thread does not show yet. When the
 * thread reloads with the saved events, their copies of an artifact replace the live one.
 */
export function unsavedArtifacts(events: DeskEvent[], live: DeskArtifact[]): DeskArtifact[] {
  if (live.length === 0) return live;
  const saved = new Set(events.flatMap((event) => event.artifacts.map((artifact) => artifact.artifact_id)));
  return live.filter((artifact) => !saved.has(artifact.artifact_id));
}

/** True when a deep link names this event, or one of its artifacts. */
export const matchesDeepLink = (event: DeskEvent, linkedId: string | null): boolean => (
  linkedId !== null
  && (event.id === linkedId || event.artifacts.some((artifact) => artifact.artifact_id === linkedId))
);

// Existing utilities only: a new Tailwind class adds bytes to the global CSS that every page loads.
const HIGHLIGHT_CLASS = 'rounded-2xl ring-2 ring-emerald-500';

interface DeskFeedProps {
  events: DeskEvent[];
  sending: boolean;
  /** Artifacts that a voice session sent before the thread saved them. */
  liveArtifacts?: DeskArtifact[];
  /**
   * The event or artifact ID of a deep link, such as `/m/desk?event=<id>` from
   * a push notification. The feed scrolls to it once and highlights it.
   */
  linkedId?: string | null;
}

/** The thread in time order: the user's messages, the Desk's answers and its typed artifacts. */
export const DeskFeed: React.FC<DeskFeedProps> = ({ events, sending, liveArtifacts = [], linkedId = null }) => {
  const { t } = useTranslation('desk');
  const endRef = useRef<HTMLDivElement>(null);
  const linkedRef = useRef<HTMLDivElement>(null);
  const linkHandled = useRef(false);
  const live = useMemo(() => unsavedArtifacts(events, liveArtifacts), [events, liveArtifacts]);

  // The linked event wins the first scroll after it appears; after that, new
  // messages scroll the feed to its end as usual.
  useEffect(() => {
    if (!linkHandled.current && linkedRef.current) {
      linkHandled.current = true;
      linkedRef.current.scrollIntoView?.({ block: 'center' });
      return;
    }
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [events.length, live.length, sending]);

  if (events.length === 0 && live.length === 0 && !sending) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
        <VelaFold className="mb-2 h-6 w-6 text-[#4248A6] dark:text-[#b4b9ff] dark:[--vela-fold-main:#b4b9ff] dark:[--vela-fold-secondary:#91dcc9]" />
        <p className="font-serif text-lg font-semibold">{t('feed.emptyTitle')}</p>
        <p className="mt-1 max-w-xs text-sm text-slate-600 dark:text-slate-300">{t('feed.emptyBody')}</p>
      </div>
    );
  }

  return (
    <div role="log" aria-live="polite" aria-label={t('feed.label')} className="flex flex-col gap-3 p-3">
      {events.map((event) => {
        const linked = matchesDeepLink(event, linkedId);
        return (
          <div
            key={event.id}
            ref={linked ? linkedRef : undefined}
            data-desk-event-id={event.id}
            data-linked={linked ? 'true' : undefined}
            className={linked ? HIGHLIGHT_CLASS : undefined}
          >
            <FeedEvent event={event} />
          </div>
        );
      })}
      {live.length > 0 && (
        <div data-testid="desk-live-artifacts" className="flex flex-col items-start gap-2">
          <p className="flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            <Radio aria-hidden="true" className="h-3 w-3" />
            {t('voice.liveArtifacts')}
          </p>
          {live.map((artifact) => <ArtifactRenderer key={artifact.artifact_id} artifact={artifact} />)}
        </div>
      )}
      {sending && (
        <p role="status" className="text-xs text-slate-500 dark:text-slate-400">{t('feed.thinking')}</p>
      )}
      <div ref={endRef} />
    </div>
  );
};
