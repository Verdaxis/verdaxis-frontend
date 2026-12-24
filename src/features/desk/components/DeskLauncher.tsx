import React, { Suspense, useEffect, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { useNamespace } from '../../../hooks/useNamespace';
import { lazyWithRetry } from '../../../utils/lazyWithRetry';
import { fetchDeskCapabilities } from '../api/capabilities';
import { useDeskDraft } from '../hooks/useDeskDraft';
import { useDeskResource } from '../hooks/useDeskResource';
import type { WorkspaceNavigation } from '../hooks/useVelaScreen';

// The drawer and every artifact card load only when the user opens the Desk.
const loadDesktopSideDesk = () => import('./DesktopSideDesk').then((module) => ({ default: module.DesktopSideDesk }));
const DesktopSideDesk = lazyWithRetry(loadDesktopSideDesk);

/**
 * The desktop entry to the Desk. It renders nothing unless the server reports
 * the Desk enabled for this user, so the drawer code is never fetched otherwise.
 *
 * It asks again each time the tab becomes visible, so turning the Desk off
 * hides it and turning it on shows it without a page reload. While a check
 * runs, the last answer stays in force, so an open drawer is not closed by a
 * reload, for example after the user adds a passkey.
 */
export const DeskLauncher: React.FC<WorkspaceNavigation> = ({ onNavigate, onOpenMarket }) => {
  const { t, ready } = useNamespace('desk');
  const capabilities = useDeskResource(fetchDeskCapabilities);
  const { reload } = capabilities;
  const [open, setOpen] = useState(false);
  const draft = useDeskDraft();

  useEffect(() => {
    const recheck = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', recheck);
    return () => document.removeEventListener('visibilitychange', recheck);
  }, [reload]);

  const current = capabilities.data;
  if (!ready || !current?.enabled) return null;

  const launcher = (
    <button
      type="button"
      data-testid="desk-launcher"
      // Disabled while the drawer code loads.
      disabled={open}
      onClick={() => setOpen(true)}
      className="fixed bottom-16 right-4 z-40 inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3.5 py-2
        text-sm font-semibold text-white shadow-lg hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2
        focus-visible:ring-sky-500 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
    >
      {open
        ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
        : <Sparkles aria-hidden="true" className="h-4 w-4" />}
      {t('launcher.open')}
    </button>
  );

  if (open) {
    return (
      <Suspense fallback={launcher}>
        <DesktopSideDesk
          capabilities={current}
          onCapabilitiesChanged={() => void capabilities.reload()}
          onClose={() => setOpen(false)}
          onNavigate={onNavigate}
          onOpenMarket={onOpenMarket}
          draft={draft}
        />
      </Suspense>
    );
  }

  return launcher;
};
