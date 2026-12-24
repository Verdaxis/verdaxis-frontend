import React, { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { deskApi } from '../api/deskApi';
import type { DeskCapabilities } from '../api/deskTypes';
import { feedStreamAllowed, useDeskFeedStream } from '../hooks/useDeskFeedStream';
import type { DeskDraft } from '../hooks/useDeskDraft';
import { useVelaScreen, type WorkspaceNavigation } from '../hooks/useVelaScreen';
import { DeskPausedBanner } from './DeskPausedBanner';
import { DESK_TABS, DeskTabContent, type DeskTab } from './DeskTabContent';

/** The drawer width. A wide window leaves this room free; in a narrower one the drawer covers the right side. */
const DRAWER_WIDTH = '460px';

interface DesktopSideDeskProps extends WorkspaceNavigation {
  capabilities: DeskCapabilities;
  onCapabilitiesChanged: () => void;
  onClose: () => void;
  draft: DeskDraft;
}

/**
 * The Desk as a drawer beside the desktop workspace, with the same three tabs as
 * the mobile Desk. It renders into the document body, above the workspace header.
 */
export const DesktopSideDesk: React.FC<DesktopSideDeskProps> = ({
  capabilities,
  onCapabilitiesChanged,
  onClose,
  onNavigate,
  onOpenMarket,
  draft,
}) => {
  const { t } = useTranslation('desk');
  const [tab, setTab] = useState<DeskTab>('desk');
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const screen = useVelaScreen({ onNavigate, onOpenMarket });
  // The live feed runs only while the drawer is open, so the closed workspace holds no stream.
  useDeskFeedStream({ api: deskApi, enabled: feedStreamAllowed(capabilities) });

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  // `Layout` reads this room as its right padding in wide windows.
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--vela-dock', DRAWER_WIDTH);
    return () => {
      root.style.removeProperty('--vela-dock');
    };
  }, []);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      // An open confirmation dialog handles its own Escape first.
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      // Closing the drawer discards a form, so Escape in a field with text does nothing.
      const field = event.target;
      const isTextField = field instanceof HTMLTextAreaElement
        || (field instanceof HTMLInputElement && field.type !== 'checkbox');
      if (isTextField && field.value !== '') return;
      onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  return createPortal(
    <aside
      role="complementary"
      aria-labelledby={titleId}
      data-testid="desktop-side-desk"
      className="fixed inset-y-0 right-0 z-[150] flex w-full max-w-[460px] flex-col border-l border-slate-200 bg-white
        text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
    >
      <header
        className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-800"
      >
        <h2 id={titleId} className="text-base font-semibold">{t('shell.title')}</h2>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label={t('launcher.close')}
          className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
      </header>
      <div role="tablist" aria-label={t('shell.tabsLabel')} className="flex gap-1 border-b border-slate-200 px-2 py-1.5
        dark:border-slate-800">
        {DESK_TABS.map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={`rounded-md px-2.5 py-1 text-sm font-medium ${tab === value
              ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
              : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
          >
            {t(`tabs.${value}`)}
          </button>
        ))}
      </div>
      <DeskPausedBanner capabilities={capabilities} />
      <div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
        <DeskTabContent
          tab={tab}
          api={deskApi}
          capabilities={capabilities}
          onCapabilitiesChanged={onCapabilitiesChanged}
          screen={screen}
          draft={draft}
        />
      </div>
    </aside>,
    document.body,
  );
};
