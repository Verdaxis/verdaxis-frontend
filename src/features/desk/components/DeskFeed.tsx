import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Forward, Mic, Phone, Radio, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DeskArtifact, DeskEvent } from '../api/deskTypes';
import { NO_CALL_CARDS, type CallCards } from '../hooks/useCallCards';
import { highlightTarget } from '../voice/highlight';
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
        {event.content.text && (
          <p className="max-w-prose whitespace-pre-wrap leading-relaxed">{event.content.text}</p>
        )}
        {attached && (
          <details className="mt-1 text-xs">
            <summary className="flex cursor-pointer items-center gap-1 opacity-90">
              <Forward aria-hidden="true" className="h-3 w-3" />
              {t('feed.forwardedAttachment')}
            </summary>
            <p className="mt-1 max-w-prose whitespace-pre-wrap rounded bg-sky-700/60 p-2 leading-relaxed">{attached}</p>
          </details>
        )}
      </div>
    </div>
  );
};

const CallCardsContext = createContext<CallCards>(NO_CALL_CARDS);

/** One card of the conversation. A card that waits below it leaves one line here, so its place stays clear. */
const FeedArtifact: React.FC<{ artifact: DeskArtifact }> = ({ artifact }) => {
  const { t } = useTranslation('desk');
  const { pinnedIds, movableIds, setPlacement } = useContext(CallCardsContext);
  if (pinnedIds.has(artifact.artifact_id)) {
    return (
      <p className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
        <ArrowDown aria-hidden="true" className="h-3 w-3" />
        {t('voice.cards.cardBelow')}
      </p>
    );
  }
  return (
    <div data-desk-artifact-id={artifact.artifact_id} className="w-full rounded-xl">
      <ArtifactRenderer artifact={artifact} />
      {movableIds.has(artifact.artifact_id) && (
        <button
          type="button"
          onClick={() => setPlacement('call')}
          className="mt-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100
            dark:text-slate-300 dark:hover:bg-slate-800"
        >
          {t('voice.cards.cardToCall')}
        </button>
      )}
    </div>
  );
};

const ArtifactList: React.FC<{ event: DeskEvent }> = ({ event }) => (
  event.artifacts.length > 0 ? (
    <div className="mt-2 flex w-full flex-col gap-2">
      {event.artifacts.map((artifact) => <FeedArtifact key={artifact.artifact_id} artifact={artifact} />)}
    </div>
  ) : null
);

const AssistantMessage: React.FC<{ event: DeskEvent }> = ({ event }) => (
  <div className="flex flex-col items-start">
    {event.content.text && (
      <div className="max-w-[90%] rounded-2xl rounded-bl-sm bg-slate-100 px-3 py-2 text-sm text-slate-900
        dark:bg-slate-800 dark:text-slate-100">
        <p className="max-w-prose whitespace-pre-wrap leading-relaxed">{event.content.text}</p>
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
      className="rounded-[20px] border border-amber-300 bg-amber-50/60 p-2 dark:border-amber-700 dark:bg-amber-950/30"
    >
      <p className="mb-1 flex items-center gap-1 text-xs font-semibold text-amber-800 dark:text-amber-200">
        <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
        {t('feed.proactive')}
      </p>
      {event.content.text && <p className="max-w-prose text-sm leading-relaxed">{event.content.text}</p>}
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

/** The newest words of a call that the thread does not show yet. */
export interface CallCaptions {
  heard: string;
  said: string;
}

const Caption: React.FC<{ from: 'user' | 'vela'; text: string }> = ({ from, text }) => (
  <p
    data-testid={`desk-caption-${from}`}
    aria-live="off"
    className={from === 'user'
      ? 'max-w-[85%] self-end rounded-2xl rounded-br-sm bg-sky-600 px-3 py-2 text-sm text-white opacity-80'
      : `max-w-[90%] self-start rounded-2xl rounded-bl-sm bg-slate-100 px-3 py-2 text-sm text-slate-900
        dark:bg-slate-800 dark:text-slate-100`}
  >
    <span className="block max-w-prose leading-relaxed">{text}</span>
  </p>
);

/** How close to its end the feed must be to follow new messages. */
const FOLLOW_DISTANCE_PX = 48;

/**
 * Keeps the end of the feed in view, also when the room below it changes,
 * until the user scrolls up to read; it follows again from the end.
 */
function useFollowEnd(containerRef: React.RefObject<HTMLDivElement | null>, endRef: React.RefObject<HTMLDivElement | null>) {
  const following = useRef(true);
  /** True while the feed shows one place that is not its end. New words, not a new size, then move it. */
  const resting = useRef(false);
  const lastTop = useRef(0);
  const [behind, setBehind] = useState(false);

  const onScroll = useCallback(() => {
    const container = containerRef.current;
    // The scroll event of `showPlace` is not the user's.
    if (!container || container.scrollTop === lastTop.current) return;
    resting.current = false;
    const distance = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distance <= FOLLOW_DISTANCE_PX) {
      following.current = true;
      setBehind(false);
    } else if (container.scrollTop < lastTop.current) following.current = false;
    lastTop.current = container.scrollTop;
  }, [containerRef]);

  const toEnd = useCallback(() => {
    following.current = true;
    resting.current = false;
    setBehind(false);
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [endRef]);

  const showPlace = useCallback((place: Element, block: ScrollLogicalPosition) => {
    place.scrollIntoView?.({ block });
    const container = containerRef.current;
    if (!container) return;
    lastTop.current = container.scrollTop;
    resting.current = container.scrollHeight - container.scrollTop - container.clientHeight > FOLLOW_DISTANCE_PX;
  }, [containerRef]);

  const follow = useCallback(() => {
    if (following.current) toEnd();
    else setBehind(true);
  }, [toEnd]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    let height = container.clientHeight;
    const observer = new ResizeObserver(() => {
      if (container.clientHeight === height) return;
      height = container.clientHeight;
      if (following.current && !resting.current) toEnd();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef, toEnd]);

  return { behind, onScroll, follow, toEnd, showPlace };
}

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
  /** True during a call. Its cards are then not read out, so a screen reader does not talk over Vela. */
  inCall?: boolean;
  captions?: CallCaptions;
  cards?: CallCards;
}

const NO_CAPTIONS: CallCaptions = { heard: '', said: '' };

/** The thread in time order: the user's messages, the Desk's answers and its typed artifacts. */
export const DeskFeed: React.FC<DeskFeedProps> = ({
  events,
  sending,
  liveArtifacts = [],
  linkedId = null,
  inCall = false,
  captions = NO_CAPTIONS,
  cards = NO_CALL_CARDS,
}) => {
  const { t } = useTranslation('desk');
  const containerRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const linkedRef = useRef<HTMLDivElement>(null);
  const linkHandled = useRef(false);
  const live = useMemo(() => unsavedArtifacts(events, liveArtifacts), [events, liveArtifacts]);

  const { behind, onScroll, follow, toEnd, showPlace } = useFollowEnd(containerRef, endRef);

  // The linked event wins the first scroll after it appears; after that, new
  // messages scroll the feed to its end as usual.
  useEffect(() => {
    if (!linkHandled.current && linkedRef.current) {
      linkHandled.current = true;
      showPlace(linkedRef.current, 'center');
      return;
    }
    follow();
  }, [events.length, live.length, sending, captions.heard, captions.said, follow, showPlace]);

  // The user's own message always shows.
  useEffect(() => {
    if (sending) toEnd();
  }, [sending, toEnd]);

  // A card that stops waiting below the feed shows its place in the conversation.
  const pinnedBefore = useRef(cards.pinnedIds);
  const stopHighlight = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    const left = [...pinnedBefore.current].find((id) => !cards.pinnedIds.has(id));
    pinnedBefore.current = cards.pinnedIds;
    if (left === undefined) return;
    const selector = `[data-desk-artifact-id=${JSON.stringify(left)}]`;
    const card = containerRef.current?.querySelector(selector);
    if (!card) return;
    showPlace(card, 'nearest');
    stopHighlight.current?.();
    stopHighlight.current = highlightTarget(selector);
  }, [cards.pinnedIds, showPlace]);
  useEffect(() => () => stopHighlight.current?.(), []);

  const empty = events.length === 0 && live.length === 0 && !sending && !captions.heard && !captions.said;
  return (
    <CallCardsContext.Provider value={cards}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={containerRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
          {empty ? (
            <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
              <VelaFold className="mb-2 h-6 w-6 text-[#4248A6] dark:text-[#b4b9ff] dark:[--vela-fold-main:#b4b9ff] dark:[--vela-fold-secondary:#91dcc9]" />
              <p className="font-serif text-lg font-semibold">{t('feed.emptyTitle')}</p>
              <p className="mt-1 max-w-xs text-sm text-slate-600 dark:text-slate-300">{t('feed.emptyBody')}</p>
            </div>
          ) : (
            <div
              role="log"
              aria-live="polite"
              aria-label={t('feed.label')}
              className="flex flex-col gap-3 p-3"
            >
              {events.map((event) => {
                const linked = matchesDeepLink(event, linkedId);
                return (
                  <div
                    key={event.id}
                    ref={linked ? linkedRef : undefined}
                    data-desk-event-id={event.id}
                    // Vela spoke the turns of a call, so a screen reader does not read them again.
                    aria-live={event.mode === 'call' ? 'off' : undefined}
                    data-linked={linked ? 'true' : undefined}
                    className={linked ? HIGHLIGHT_CLASS : undefined}
                  >
                    <FeedEvent event={event} />
                  </div>
                );
              })}
              {captions.heard && <Caption from="user" text={captions.heard} />}
              {live.length > 0 && (
                <div
                  data-testid="desk-live-artifacts"
                  aria-live={inCall ? 'off' : undefined}
                  className="flex flex-col items-start gap-2"
                >
                  <p className="flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    <Radio aria-hidden="true" className="h-3 w-3" />
                    {t('voice.liveArtifacts')}
                  </p>
                  {live.map((artifact) => <FeedArtifact key={artifact.artifact_id} artifact={artifact} />)}
                </div>
              )}
              {captions.said && <Caption from="vela" text={captions.said} />}
              {sending && (
                <p role="status" className="text-xs text-slate-500 dark:text-slate-400">{t('feed.thinking')}</p>
              )}
              <div ref={endRef} />
            </div>
          )}
        </div>
        {behind && (
          <button
            type="button"
            onClick={toEnd}
            className="absolute bottom-2 right-3 inline-flex items-center gap-1 rounded-full bg-slate-900 px-2.5 py-1
              text-xs font-medium text-white shadow-lg dark:bg-slate-100 dark:text-slate-900"
          >
            <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
            {t('feed.latest')}
          </button>
        )}
      </div>
    </CallCardsContext.Provider>
  );
};
