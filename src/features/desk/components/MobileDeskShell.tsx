import React, { useCallback, useContext, useEffect, useState } from 'react';
import { ArrowLeft, ClipboardList, Loader2, Menu, MessageSquare, Settings2, UserCog, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDeskDisclosure } from '../hooks/useDeskDisclosure';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { openCookieSettings } from '../../../components/CookieConsent';
import { useNamespace } from '../../../hooks/useNamespace';
import { resourceLanguage } from '../../../i18n';
import { updateDeskPushLanguage } from '../../../services/deskPushBinding';
import { getAuthGeneration } from '../../../services/authToken';
import { getMarketSupportContextId } from '../../../services/marketSupportContextStore';
import { deskApi } from '../api/deskApi';
import { feedStreamAllowed } from '../api/capabilities';
import { monitorFeedAllowed, useDeskFeedStream } from '../hooks/useDeskFeedStream';
import { DeskReloadOwner } from '../hooks/pendingTurn';
import { useDeskNotification } from '../hooks/useDeskNotification';
import { useDeskResource } from '../hooks/useDeskResource';
import { useDeskViewport } from '../hooks/useDeskViewport';
import { installDeskManifest, registerDeskServiceWorker } from '../pwa';
import { DeskIdentity } from './DeskIdentity';
import { DeskHistorySlot } from './DeskConversations';
import { DeskPausedBanner } from './DeskPausedBanner';
import { DeskDraftScope } from './DeskDraftScope';
import { DESK_TABS, DeskTabContent, type DeskTab, useOrderLinks } from './DeskTabContent';
import './DeskShell.css';
import './MobileDeskShell.css';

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

/** Native links keep tab order, modified clicks and browser history intact. */
function DeskNavigation({ clearOrder }: { clearOrder: () => void }) {
  const { t } = useTranslation('desk');
  const { open, setOpen, trigger, container, panelId, onKeyDown } = useDeskDisclosure();
  const location = useLocation();
  useEffect(() => setOpen(false), [location]);

  return (
    <div ref={container} className="desk-nav" onKeyDown={onKeyDown}>
      <button type="button" ref={trigger} className="desk-nav-toggle" aria-label={t('shell.tabsLabel')}
        aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
        {open ? <X aria-hidden size={21} /> : <Menu aria-hidden size={21} />}
      </button>
      <nav id={panelId} hidden={!open} className="desk-nav-panel" aria-label={t('shell.tabsLabel')}>
        {DESK_TABS.map(tab => (
          <NavLink key={tab} to={`/m/${tab}`} onClick={() => {
            if (tab === 'orders') clearOrder();
            setOpen(false);
            trigger.current?.focus();
          }}>
            {TAB_ICONS[tab]}
            {t(`tabs.${tab}`)}
          </NavLink>
        ))}
        <button type="button" data-cookie-settings="header" onClick={() => {
          setOpen(false);
          openCookieSettings(trigger.current ?? undefined);
        }}>
          <Settings2 aria-hidden size={19} />
          {t('common:cookiePreferences.settings')}
        </button>
      </nav>
    </div>
  );
}

export const MobileDeskShell: React.FC = () => {
  const account = useContext(DeskReloadOwner);
  return <MobileDeskContent key={account?.id} />;
};

const MobileDeskContent: React.FC = () => {
  const { t, ready } = useNamespace('desk');
  const [historySlot, setHistorySlot] = useState<HTMLSpanElement | null>(null);
  const chat = useMatch('/m/desk');
  const navigate = useNavigate();
  const orders = useMatch('/m/orders');
  const section: DeskTab = chat ? 'desk' : orders ? 'orders' : 'profile';
  const links = useOrderLinks(section, to => navigate('/m/' + to));
  const viewport = useDeskViewport();
  const capabilities = useDeskResource(deskApi.capabilities);
  const { reload } = capabilities;
  const account = useContext(DeskReloadOwner);
  const [generation] = useState(getAuthGeneration);
  const failed = capabilities.state === 'error' && capabilities.data === null;
  const retry = useCallback(() => {
    if (account?.active === false || generation !== getAuthGeneration() || getMarketSupportContextId()) return;
    void reload();
  }, [account, generation, reload]);
  useEffect(() => {
    if (!failed) return;
    // Returning from an offline launch retains the original notification URL.
    // A confirmed disabled account and an already open session stay untouched.
    let requested = false;
    const resume = () => {
      if (requested || !navigator.onLine || document.visibilityState === 'hidden') return;
      requested = true;
      retry();
    };
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [failed, retry]);

  const language = resourceLanguage();
  useEffect(() => {
    if (account?.active && capabilities.data?.has_push && !getMarketSupportContextId()
      && generation === getAuthGeneration()) {
      void updateDeskPushLanguage(account.id, language);
    }
  }, [account, capabilities.data?.has_push, generation, language]);

  const visit = useDeskNotification(ready && Boolean(capabilities.data?.enabled));
  useDeskFeedStream({
    api: deskApi,
    enabled: feedStreamAllowed(capabilities.data),
    monitoring: monitorFeedAllowed(capabilities.data),
    visit,
  });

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
  if (failed) {
    return (
      <CenteredMessage>
        <p role="alert" className="max-w-xs">{t('shell.loadError')}</p>
        <button type="button" className="min-h-11 rounded-lg bg-sky-700 px-5 font-semibold text-white" onClick={retry}>
          {t('actions.retry')}
        </button>
        <Link to="/app" className="text-sky-700 underline dark:text-sky-300">{t('shell.openWorkspace')}</Link>
      </CenteredMessage>
    );
  }
  if (!current?.enabled) {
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
      links={links}
      visit={visit}
      api={deskApi}
      capabilities={current}
      onCapabilitiesChanged={() => void capabilities.reload()}
    />
  );

  return (
    <div
      ref={viewport}
      data-testid="mobile-desk-shell"
      className="desk-shell mobile-desk flex h-[100dvh] flex-col"
    >
      <header className="desk-brand border-b border-slate-200 pt-[env(safe-area-inset-top)] dark:border-slate-800">
        {!chat && (
          <Link className="desk-nav-back" to="/m/desk" aria-label={t('shell.backToVela')}>
            <ArrowLeft aria-hidden size={21} />
          </Link>
        )}
        <DeskIdentity section={section} />
        <span className="contents" ref={setHistorySlot} />
        <DeskNavigation clearOrder={links.clear} />
      </header>
      <DeskHistorySlot.Provider value={historySlot}>
        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <DeskPausedBanner capabilities={current} />
          <DeskDraftScope>
            <Routes>
              <Route index element={<Navigate to="desk" replace />} />
              {DESK_TABS.map((tab) => <Route key={tab} path={tab} element={tabContent(tab)} />)}
              <Route path="*" element={<Navigate to="/m/desk" replace />} />
            </Routes>
          </DeskDraftScope>
        </main>
      </DeskHistorySlot.Provider>
    </div>
  );
};

export default MobileDeskShell;
