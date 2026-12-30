import { getAuthGeneration } from '../services/authToken';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useScrollMemory } from '../hooks/useScrollMemory';
import { useAbilities } from '../context/AbilitiesContext';
import { getAgentAccess } from '../features/agent/agentAccess';

import React, { Suspense, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ViewMode, Page } from '../types';
import { useAuth } from '../context/AuthContext';
import { Sidebar } from './layout/Sidebar';
import { Header } from './layout/Header';
import { ActingOrganizationBanner } from './market-support/ActingOrganizationBanner';
import { KycDeadlineBanner } from './layout/KycDeadlineBanner';
import { useMarketSupport } from '../context/MarketSupportContext';
import { ServerStatusBanner } from './layout/ServerStatusBanner';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { useTranslation } from 'react-i18next';

// The notification card needs the alert code, which loads after the shell.
const TradeAlertPrompt = lazyWithRetry(() => import('./notifications/TradeAlertPrompt')
    .then((module) => ({ default: module.TradeAlertPrompt })), { notice: 'error.boundary.loadTitle' });
const AgentPanel = lazyWithRetry(() => import('../features/agent/components/AgentPanel')
    .then(module => ({ default: module.AgentPanel })));

interface LayoutProps {
    children: React.ReactNode;
    viewMode: ViewMode;
    onSwitchView: (mode: ViewMode) => void;
    currentPage: Page;
    onNavigate: (page: Page) => void;
    onPrefetchPage?: (page: Page) => void;
    onPrimaryAction?: () => void;
    headerAction?: React.ReactNode;
    /** True while the side Desk is open. */
    sideOpen?: boolean;
}

export const Layout: React.FC<LayoutProps> = ({
    children,
    viewMode,
    onSwitchView,
    currentPage,
    onNavigate,
    onPrefetchPage,
    onPrimaryAction,
    headerAction,
    sideOpen = false,
}) => {
    const { user } = useAuth();
    const { status, abilities } = useAbilities();
    const access = getAgentAccess(status, abilities.get('use_agent'));
    const agentButton = useRef<HTMLButtonElement>(null);
    const mainRef = useRef<HTMLElement>(null);
    useScrollMemory(mainRef, 'main');
    const [openedForUserOrgKey, setOpenedForUserOrgKey] = useState<string | null>(null);
    const navigate = useNavigate();
    const { context, exit } = useMarketSupport();
    const { t } = useTranslation('common');
    const [exitError, setExitError] = useState<string | null>(null);
    // The sidebar folds to icons while the side Desk shares a laptop screen
    // with the page. Each layout keeps the user's own choice.
    const isLaptop = useMediaQuery('(min-width: 1280px) and (max-width: 1739px)');
    const isSharing = sideOpen && isLaptop;
    const [isCollapsedAlone, setIsCollapsedAlone] = useState(false);
    const [isCollapsedSharing, setIsCollapsedSharing] = useState(true);
    const isSidebarCollapsed = isSharing ? isCollapsedSharing : isCollapsedAlone;
    const setIsSidebarCollapsed = isSharing ? setIsCollapsedSharing : setIsCollapsedAlone;
    const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

    const userOrgKey = user && access && !context ? JSON.stringify([user.id, user.organization_id]) : null;
    const panelOpen = userOrgKey !== null && openedForUserOrgKey === userOrgKey;
    React.useEffect(() => { if (!userOrgKey) setOpenedForUserOrgKey(null); }, [userOrgKey]);
    function closeAgent() {
        setOpenedForUserOrgKey(null);
        agentButton.current?.focus();
    }
    function toggleAgent() {
        if (panelOpen) closeAgent();
        else setOpenedForUserOrgKey(userOrgKey);
    }

    return (
        // The open side Desk sets `--vela-dock`. The page makes room for it from 1280 pixels up.
        // On a smaller window it covers the page, because the rest would be too narrow to use.
        <div className="flex h-screen w-full min-[1280px]:pr-[var(--vela-dock,0px)] bg-slate-50 dark:bg-slate-900 transition-colors duration-200 overflow-hidden">
            <a
                href="#dashboard-main"
                className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-slate-900"
                onClick={(event) => {
                  event.preventDefault();
                  document.getElementById('dashboard-main')?.focus();
                }}
            >
                {t('accessibility.skipToMain')}
            </a>
            {/* Mobile Sidebar Overlay */}
            {isMobileSidebarOpen && (
                <div 
                    className="fixed inset-0 bg-black/50 z-[65] md:hidden"
                    onClick={() => setIsMobileSidebarOpen(false)}
                />
            )}

            <Sidebar 
                viewMode={viewMode}
                currentPage={currentPage}
                onNavigate={onNavigate}
                isCollapsed={isSidebarCollapsed}
                onToggleCollapse={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
                isMobileOpen={isMobileSidebarOpen}
                onMobileClose={() => setIsMobileSidebarOpen(false)}
                userRole={user?.role}
                onPrimaryAction={onPrimaryAction}
                isMarketSupportActive={Boolean(context)}
            />

            {/* Main Content */}
            <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
                <Header
                    action={headerAction}
                    agentButton={userOrgKey ? { ref: agentButton, open: panelOpen, toggle: toggleAgent } : undefined}
                    viewMode={viewMode}
                    onSwitchView={onSwitchView}
                    onOpenMobileSidebar={() => setIsMobileSidebarOpen(true)}
                    isMarketSupportActive={Boolean(context)}
                />

                <ServerStatusBanner />

                {context && <ActingOrganizationBanner context={context} onExit={() => {
                    setExitError(null);
                    void exit().then(() => navigate('/app/admin/users')).catch((error) => {
                        console.error('Failed to exit assisted workspace', error);
                        setExitError(t('marketSupport.exitError'));
                        navigate('/app/home');
                    });
                }} />}
                {exitError && <div role="alert" className="border-b border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950/60 dark:text-red-100">{exitError}</div>}

                <KycDeadlineBanner eligibility={user?.execution_eligibility} />

                <div className="relative flex min-h-0 flex-1 flex-col">
                <main
                    ref={mainRef}
                    id="dashboard-main"
                    tabIndex={-1}
                    data-dashboard-page={currentPage}
                    data-dashboard-view-mode={viewMode}
                    className="flex-1 overflow-y-auto p-0 relative z-0 bg-slate-50 dark:bg-slate-900 transition-colors duration-200"
                >
                    {children}
                </main>

                {panelOpen && user && (
                    <Suspense fallback={null}>
                        <AgentPanel
                            key={userOrgKey}
                            paused={access === 'paused'}
                            scope={[getAuthGeneration(), user.id, user.organization_id ?? null, context?.id ?? null]}
                            onClose={closeAgent}
                        />
                    </Suspense>
                )}
                </div>
                <Suspense fallback={null}><TradeAlertPrompt /></Suspense>
            </div>
        </div>
    );
};
