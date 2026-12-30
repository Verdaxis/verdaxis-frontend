import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { deskApi } from '../api/deskApi';
import type { DeskCapabilities } from '../api/deskTypes';
import { feedStreamAllowed } from '../api/capabilities';
import { monitorFeedAllowed, useDeskFeedStream } from '../hooks/useDeskFeedStream';
import type { DeskVisit } from '../hooks/useDeskNotification';
import { deskLiveStore } from '../liveUpdates';
import { DeskIdentity } from './DeskIdentity';
import { DeskHistorySlot } from './DeskConversations';
import { useVelaScreen, type WorkspaceNavigation } from '../hooks/useVelaScreen';
import { DeskPausedBanner } from './DeskPausedBanner';
import { DESK_TABS, DeskTabContent, type DeskTab, useOrderLinks } from './DeskTabContent';
import './DeskShell.css';

interface DesktopSideDeskProps extends WorkspaceNavigation {
  capabilities: DeskCapabilities;
  onCapabilitiesChanged: () => void;
  onClose: () => void;
  /** The update that the user opened Vela for. */
  visit?: DeskVisit;
  /** Reports the newest feed position that Vela has loaded. */
  onFeedSeen?: (seq: number) => void;
}

const readNewestSeq = () => deskLiveStore.getSnapshot().feedEvents.at(-1)?.seq;

// The drawer is fixed to the right edge. At high zoom it can cover the
// entire workspace. Only then should Tab wrap at its first and last controls.
function wrapDrawerTab(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const drawer = event.currentTarget;
  // A portaled review still bubbles through the drawer in React.
  if (!drawer.contains(event.target as Node) || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
  const { left, width } = drawer.getBoundingClientRect();
  if (left > 0 || !width) return;
  const controls = Array.from(drawer.querySelectorAll<HTMLElement>(
    'a[href], button, input, select, textarea, summary, [tabindex]',
  )).filter(control => control.tabIndex >= 0 && !control.matches(':disabled') && control.offsetWidth > 0
    && getComputedStyle(control).visibility === 'visible');
  const first = controls[0];
  const last = controls.at(-1);
  if (!first || !last || event.target !== (event.shiftKey ? first : last)) return;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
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
  visit,
  onFeedSeen,
}) => {
  const { t } = useTranslation('desk');
  const [historySlot, setHistorySlot] = useState<HTMLSpanElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<DeskTab>('desk');
  const links = useOrderLinks(tab, setTab);
  const [focusedTab, setFocusedTab] = useState<DeskTab>();
  const titleId = useId();
  const panelId = `${titleId}-panel`;
  const tabId = (value: DeskTab) => `${titleId}-tab-${value}`;
  const closeRef = useRef<HTMLButtonElement>(null);
  const screen = useVelaScreen({ onNavigate, onOpenMarket });
  // The live feed runs only while the drawer is open, so the closed workspace holds no stream.
  useDeskFeedStream({
    api: deskApi,
    enabled: feedStreamAllowed(capabilities),
    monitoring: monitorFeedAllowed(capabilities),
    visit,
  });

  const newestSeq = useSyncExternalStore(deskLiveStore.subscribe, readNewestSeq, readNewestSeq);
  useEffect(() => {
    if (newestSeq !== undefined) onFeedSeen?.(newestSeq);
  }, [newestSeq, onFeedSeen]);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  // Match the drawer and the workspace gutter when docked. On a laptop Vela
  // narrows to 30rem so the page stays usable. She widens only once the
  // workspace keeps 1280px. Expansion may overlay the page.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const width = expanded ? '68rem' : '36rem';
    root.style.setProperty('--vela-dock', `clamp(30rem, 100vw - 1280px, ${width})`);
    return () => {
      root.style.removeProperty('--vela-dock');
    };
  }, [expanded]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      // A dialog can consume Escape and unmount before this event reaches window.
      // While busy it stays mounted and still owns the keyboard.
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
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

  // Let Enter or Space activate a tab. Browsing the tab list should not end a call.
  const moveFocus = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const count = DESK_TABS.length;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = (index + count - 1) % count; break;
      case 'ArrowRight': next = (index + 1) % count; break;
      case 'Home': next = 0; break;
      case 'End': next = count - 1; break;
      default: return;
    }
    event.preventDefault();
    document.getElementById(tabId(DESK_TABS[next]))?.focus();
  };

  return createPortal(
    <aside
      role="complementary"
      aria-labelledby={titleId}
      data-testid="desktop-side-desk"
      data-expanded={expanded}
      onKeyDown={wrapDrawerTab}
      className="desk-shell desk-drawer fixed inset-y-0 right-0 z-[150] flex w-full flex-col border-l border-slate-200 shadow-2xl dark:border-slate-700"
    >
      <header className="desk-brand">
        <DeskIdentity id={titleId} section={tab} />
        <span className="contents" ref={setHistorySlot} />
        <button
          type="button"
          data-testid="desk-expand"
          aria-expanded={expanded}
          title={t(expanded ? 'launcher.shrink' : 'launcher.expand')}
          aria-label={t(expanded ? 'launcher.shrink' : 'launcher.expand')}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <Minimize2 size={18} aria-hidden /> : <Maximize2 size={18} aria-hidden />}
        </button>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label={t('launcher.close')}
        >
          <X aria-hidden="true" size={21} />
        </button>
      </header>
      <div role="tablist" aria-label={t('shell.tabsLabel')} className="desk-sections">
        {DESK_TABS.map((value, index) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={tabId(value)}
            aria-controls={panelId}
            aria-selected={tab === value}
            tabIndex={(focusedTab ?? tab) === value ? 0 : -1}
            onFocus={() => setFocusedTab(value)}
            onBlur={() => setFocusedTab(undefined)}
            onKeyDown={(event) => moveFocus(event, index)}
            onClick={() => { if (value === 'orders') links.clear(); setTab(value); }}
          >
            {t(`tabs.${value}`)}
          </button>
        ))}
      </div>
      <DeskPausedBanner capabilities={capabilities} />
      <DeskHistorySlot.Provider value={historySlot}>
        <div role="tabpanel" id={panelId} aria-labelledby={tabId(tab)} className="flex min-h-0 flex-1 flex-col">
          <DeskTabContent
            tab={tab}
            visit={visit} links={links} screen={screen}
            api={deskApi}
            capabilities={capabilities}
            onCapabilitiesChanged={onCapabilitiesChanged}
          />
        </div>
      </DeskHistorySlot.Provider>
    </aside>,
    document.body,
  );
};
