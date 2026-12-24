import React, { useEffect } from 'react';
import { ClipboardList, Loader2, MessageSquare, UserCog } from 'lucide-react';
import { Link, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useNamespace } from '../../../hooks/useNamespace';
import { deskApi } from '../api/deskApi';
import { feedStreamAllowed, useDeskFeedStream } from '../hooks/useDeskFeedStream';
import { useDeskDraft } from '../hooks/useDeskDraft';
import { useDeskResource } from '../hooks/useDeskResource';
import { installDeskManifest, registerDeskServiceWorker } from '../pwa';
import { DeskPausedBanner } from './DeskPausedBanner';
import { secondaryButtonClass } from './artifacts/cardParts';
import { DESK_TABS, DeskTabContent, type DeskTab } from './DeskTabContent';

const TAB_ICONS: Record<DeskTab, React.ReactNode> = {
  desk: <MessageSquare aria-hidden="true" className="h-5 w-5" />,
  orders: <ClipboardList aria-hidden="true" className="h-5 w-5" />,
  profile: <UserCog aria-hidden="true" className="h-5 w-5" />,
};

const CenteredMessage: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="flex h-[100dvh] flex-col items-center justify-center gap-3 bg-white p-6 text-center text-sm
    text-slate-700 dark:bg-slate-950 dark:text-slate-200">
    {children}
  </div>
);

/**
 * The mobile Desk at `/m/*`: three tabs (Desk, Orders & Mandates, Profile)
 * laid out for a phone. It is the installable start page of the PWA.
 */
export const MobileDeskShell: React.FC = () => {
  const { t, ready } = useNamespace('desk');
  const capabilities = useDeskResource(deskApi.capabilities);
  const draft = useDeskDraft();
  useDeskFeedStream({ api: deskApi, enabled: feedStreamAllowed(capabilities.data) });

  useEffect(() => {
    installDeskManifest();
    void registerDeskServiceWorker();
  }, []);

  // A reload, for example after a passkey is added, keeps the tabs open on the last known capabilities.
  if (!ready || (capabilities.state === 'loading' && capabilities.data === null)) {
    return (
      <CenteredMessage>
        <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-sky-500" />
      </CenteredMessage>
    );
  }

  const current = capabilities.data;
  if (current === null) {
    return (
      <CenteredMessage>
        <p role="alert" className="max-w-xs">{t('shell.loadError')}</p>
        <button type="button" className={secondaryButtonClass} onClick={() => void capabilities.reload()}>
          {t('actions.retry')}
        </button>
      </CenteredMessage>
    );
  }
  if (!current.enabled) {
    return (
      <CenteredMessage>
        <p className="font-semibold">{t('shell.unavailableTitle')}</p>
        <p className="max-w-xs">{t('shell.unavailableBody')}</p>
        <Link to="/app" className="text-sky-700 underline dark:text-sky-300">{t('shell.openWorkspace')}</Link>
      </CenteredMessage>
    );
  }

  const tabContent = (tab: DeskTab) => (
    <DeskTabContent
      tab={tab}
      api={deskApi}
      capabilities={current}
      onCapabilitiesChanged={() => void capabilities.reload()}
      draft={draft}
    />
  );

  return (
    <div
      data-testid="mobile-desk-shell"
      className="flex h-[100dvh] flex-col bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100"
    >
      <header
        className="flex items-center gap-2 border-b border-slate-200 px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]
          dark:border-slate-800"
      >
        <img src="/verdaxis-logo-mark-96.png" alt="" aria-hidden="true" width={31} height={28} className="h-7 w-auto" />
        <h1 className="text-base font-semibold">{t('shell.title')}</h1>
      </header>
      <DeskPausedBanner capabilities={current} />
      <main className="flex min-h-0 flex-1 flex-col">
        <Routes>
          <Route index element={<Navigate to="desk" replace />} />
          {DESK_TABS.map((tab) => <Route key={tab} path={tab} element={tabContent(tab)} />)}
          <Route path="*" element={<Navigate to="/m/desk" replace />} />
        </Routes>
      </main>
      <nav
        aria-label={t('shell.tabsLabel')}
        className="grid grid-cols-3 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)]
          dark:border-slate-800 dark:bg-slate-950"
      >
        {DESK_TABS.map((tab) => (
          <NavLink
            key={tab}
            to={`/m/${tab}`}
            className={({ isActive }) => `flex min-h-14 flex-col items-center justify-center gap-0.5 border-t-2
              text-[11px] ${isActive
                ? 'border-sky-600 font-semibold text-sky-600 dark:border-sky-400 dark:text-sky-400'
                : 'border-transparent font-medium text-slate-500 dark:text-slate-400'}`}
          >
            {TAB_ICONS[tab]}
            {t(`tabs.${tab}`)}
          </NavLink>
        ))}
      </nav>
    </div>
  );
};

export default MobileDeskShell;
