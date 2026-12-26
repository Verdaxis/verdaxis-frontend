import React, { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ChevronDown, History, MessageSquare, Search, SquarePen } from 'lucide-react';
import type { DeskThread } from '../api/deskTypes';

/** Shell hosts the disclosure in the brand bar. Embedded sessions without a header keep the inline picker. */
export const DeskHistorySlot = createContext<HTMLSpanElement | null>(null);

interface DeskConversationsProps {
  threads: DeskThread[];
  activeId: string | null;
  disabled: boolean;
  /** The selected history is loading. Keep keyboard focus on the list while blocking a second switch. */
  loading?: boolean;
  hasDraft?: boolean;
  reviewing?: boolean;
  draftIds?: readonly string[];
  restoreFocus?: boolean;
  onChoose: (id: string | null) => void;
}

/** Default titles include the legacy alerts thread, which can contain older conversations. */
const defaultTitles = new Set(['Desk session', 'Desk alerts', 'Desk']);

export const DeskConversations = React.memo(function DeskConversations({
  threads, activeId, disabled, loading, hasDraft, reviewing, draftIds, restoreFocus, onChoose,
}: DeskConversationsProps) {
  const [query, setQuery] = useState('');
  const { t, i18n } = useTranslation('desk');
  const choices = useMemo(() => {
    const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
    const seen = new Map<string, number>();
    const uniqueLabel = (label: string) => {
      const occurrence = (seen.get(label) ?? 0) + 1;
      seen.set(label, occurrence);
      return occurrence === 1 ? label : `(${occurrence}) ${label}`;
    };
    const rows = threads.filter((thread) => thread.status === 'open').map((thread, index) => {
      const title = thread.title?.trim();
      const summary = title && !defaultTitles.has(title) ? title : thread.preview?.trim();
      const timestamp = Date.parse(thread.updated_at || thread.created_at);
      const label = summary?.replace(/\s+/g, ' ') || (Number.isFinite(timestamp)
        ? date.format(timestamp)
        : t('session.untitledChat', { number: index + 1 }));
      const preview = thread.preview?.trim().replace(/\s+/g, ' ');
      // The open chat already shows its draft. Keep its compact title intact.
      const draft = thread.id !== activeId && draftIds?.includes(thread.id) ? t('session.draft') : '';
      return {
        id: thread.id,
        draft,
        label: uniqueLabel(label),
        date: summary && Number.isFinite(timestamp) ? date.format(timestamp) : null,
        filter: `${label} ${preview ?? ''} ${draft}`.toLowerCase(),
      };
    });
    // A chat with a draft can fall off the recent page. Selecting it still
    // requires the server to confirm the chat is open before showing its draft.
    for (const id of draftIds ?? []) {
      if ((!loading && id === activeId) || threads.some((thread) => thread.id === id)) continue;
      const label = uniqueLabel(t('session.resumeDraft'));
      rows.push({ id, label, draft: '', date: null, filter: label.toLowerCase() });
    }
    return rows;
  }, [threads, draftIds, activeId, loading, t, i18n.language]);

  const selected = choices.find(({ id }) => id === activeId)?.id ?? '';
  const slot = useContext(DeskHistorySlot);
  const regionId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Switching chat remounts the conversation. Keep its controls present while the new history loads.
  const [expanded, setExpanded] = useState(Boolean(restoreFocus && activeId !== null));
  const visible = !slot || expanded;
  const opening = useRef(false);
  const pending = useRef(loading);
  const picker = useRef<HTMLSelectElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const returnToPicker = useRef(restoreFocus && activeId !== null);

  const close = () => {
    setExpanded(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const onEscape = (event: React.KeyboardEvent) => {
    if (!slot || !expanded || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    event.preventDefault();
    close();
  };

  useLayoutEffect(() => {
    const complete = pending.current && !loading;
    pending.current = loading;
    if (!visible) return;
    const rows = list.current;
    const active = rows?.querySelector<HTMLButtonElement>('[aria-current="true"]');
    if (slot && complete) {
      const focused = document.activeElement;
      // Leave the panel open if the reader has moved to another result or search while waiting.
      if (focused === document.body || focused === active || focused === picker.current) close();
      else if (!panel.current?.contains(focused)) setExpanded(false);
    }
    if (opening.current) {
      opening.current = false;
      const control = rows?.clientHeight
        ? panel.current?.querySelector<HTMLInputElement>('input')
        : picker.current?.disabled ? panel.current?.querySelector<HTMLButtonElement>('.desk-new') : picker.current;
      control?.focus({ preventScroll: true });
    }
    const reveal = () => {
      if (!rows?.clientHeight) return;
      // The reader may have tabbed beyond the selected chat while it loaded.
      const target = rows.querySelector<HTMLButtonElement>('button:focus') ?? active;
      if (!target) return;
      const bottom = target.offsetTop + target.offsetHeight;
      if (target.offsetTop < rows.scrollTop) rows.scrollTop = target.offsetTop;
      else if (bottom > rows.scrollTop + rows.clientHeight) rows.scrollTop = bottom - rows.clientHeight;
    };
    if (returnToPicker.current) {
      returnToPicker.current = false;
      if (document.activeElement === document.body) {
        (rows?.clientHeight ? active : picker.current)?.focus({ preventScroll: true });
      }
    }
    if (!rows || !active) return;
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(rows);
    return () => observer.disconnect();
  }, [selected, choices, visible, slot, loading]);

  if (!choices.length && activeId === null) return null;
  const normalized = query.trim().toLowerCase();
  const results = normalized ? choices.filter(choice => choice.filter.includes(normalized)) : choices;
  const onlyCurrent = Boolean(slot && choices.length === 1 && selected);
  // The current editor can be the rejected first-use draft while this
  // same conversation still has its own, separately saved message.
  const savedDraft = reviewing && activeId && draftIds?.includes(activeId);
  const history = (
    <div id={regionId} ref={panel} className="desk-history" aria-busy={loading} onKeyDown={onEscape}>
      <div className="desk-thread">
        <History size={17} aria-hidden />
        <select
          ref={picker}
          aria-label={t('session.chatHistory')}
          data-current-only={onlyCurrent || undefined}
          disabled={disabled || !choices.length || onlyCurrent}
          aria-disabled={loading || undefined}
          value={selected}
          onChange={(event) => {
            const id = event.currentTarget.value;
            if (!loading && !disabled && id && id !== activeId) onChoose(id);
          }}
        >
          {!selected && <option value="" disabled>{t(activeId === null ? 'session.newChat' : 'session.chatHistory')}</option>}
          {choices.map(({ id, label, draft }) => (
            <option key={id} value={id}>{draft ? `${draft} · ${label}` : label}</option>
          ))}
        </select>
        {!onlyCurrent && <ChevronDown size={16} aria-hidden />}
      </div>
      {activeId !== null && (
        <button
          type="button"
          className="desk-new"
          disabled={disabled}
          aria-disabled={loading || undefined}
          onClick={() => { if (!loading) onChoose(savedDraft || (reviewing && hasDraft) ? activeId : null); }}
        >
          <SquarePen size={16} aria-hidden="true" />
          {t(hasDraft ? reviewing ? 'session.parkDraft' : 'session.resumeDraft'
            : savedDraft ? 'session.useSavedDraft' : slot ? 'session.startFresh' : 'session.newChat')}
        </button>
      )}
      {choices.length >= 3 && (
        <section className="desk-library" aria-label={t('session.chatHistory')}>
          <h2>{t('session.chatHistory')}</h2>
          <div className="desk-search">
            <Search size={16} aria-hidden />
            <input
              type="search"
              autoComplete="off"
              value={query}
              placeholder={t('session.search')}
              aria-label={t('session.search')}
              onChange={event => setQuery(event.currentTarget.value)}
              onKeyDown={event => {
                if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  setQuery('');
                }
              }}
            />
          </div>
          <div className="desk-library-list" ref={list}>
            {results.map(({ id, label, date, draft }) => (
              <button
                key={id}
                type="button"
                title={label}
                aria-current={id === selected}
                disabled={disabled}
                aria-disabled={loading || undefined}
                onClick={() => {
                  if (!loading && id !== selected) onChoose(id);
                }}
              >
                <MessageSquare size={16} aria-hidden />
                <span>{label}</span>
                {(date || draft) && (
                  <small>{draft && <strong>{draft}</strong>}{draft && date && ' · '}{date}</small>
                )}
              </button>
            ))}
            {results.length === 0 && <p role="status">{t('session.noMatches')}</p>}
          </div>
        </section>
      )}
    </div>
  );

  if (!slot) return history;
  const parked = (!reviewing && activeId !== null && hasDraft) || savedDraft || draftIds?.some(id => id !== activeId);
  return (
    <>
      {createPortal(
        <button
          ref={trigger}
          type="button"
          className="desk-history-toggle"
          aria-expanded={expanded}
          aria-controls={expanded ? regionId : undefined}
          onKeyDown={onEscape}
          onClick={() => {
            opening.current = !expanded;
            setExpanded(!expanded);
          }}
        >
          <History size={17} aria-hidden />
          <span>{t('session.history')}</span>
          {parked && <span className="desk-draft-dot"><span className="sr-only">{t('session.draft')}</span></span>}
        </button>,
        slot,
      )}
      {expanded && history}
    </>
  );
});
