import React, { Suspense, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { VelaFold } from './VelaFold';
import { useNamespace } from '../../../hooks/useNamespace';
import { lazyWithRetry } from '../../../utils/lazyWithRetry';
import { fetchDeskCapabilities } from '../api/capabilities';
import { DeskDraftScope } from './DeskDraftScope';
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
export const DeskLauncher: React.FC<WorkspaceNavigation & {
  /** Tells the workspace when Vela is beside it. */
  onOpenChange?: (open: boolean) => void;
}> = ({ onNavigate, onOpenMarket, onOpenChange }) => {
  const { t, ready } = useNamespace('desk');
  const capabilities = useDeskResource(fetchDeskCapabilities);
  const { reload } = capabilities;
  const [open, setOpen] = useState(false);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  // The launcher is unmounted while the drawer is open, so focus returns once it is back.
  useEffect(() => {
    if (open || !returnFocus.current) return;
    returnFocus.current = false;
    launcherRef.current?.focus();
  }, [open]);

  useEffect(() => {
    const recheck = () => {
      if (document.visibilityState === 'visible') void reload();
    };
    document.addEventListener('visibilitychange', recheck);
    return () => document.removeEventListener('visibilitychange', recheck);
  }, [reload]);

  const current = capabilities.data;
  const available = ready && current?.enabled === true;
  const shown = available && open;
  useEffect(() => {
    if (!shown) return;
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [shown, onOpenChange]);

  if (!available) return null;

  const launcher = (
    <button
      ref={launcherRef}
      type="button"
      data-testid="desk-launcher"
      // Disabled while the drawer code loads.
      disabled={open}
      onClick={() => setOpen(true)}
      // The workspace header is dark in both themes.
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white px-3.5 py-2 text-sm font-semibold
        text-slate-900 hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400
        focus-visible:ring-offset-2 focus-visible:ring-offset-[#343E50]"
    >
      {open
        ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
        : <VelaFold className="vela-launch-mark h-5 w-5" />}
      {t('launcher.open')}
    </button>
  );

  return (
    <DeskDraftScope>
      {open ? (
      <Suspense fallback={launcher}>
        <DesktopSideDesk
          capabilities={current}
          onCapabilitiesChanged={() => void capabilities.reload()}
          onClose={() => {
            // Escape also closes the drawer from the page behind it; focus then stays there.
            const focused = document.activeElement;
            returnFocus.current = !focused || focused === document.body
              || focused.closest('[data-testid="desktop-side-desk"]') !== null;
            setOpen(false);
          }}
          onNavigate={onNavigate}
          onOpenMarket={onOpenMarket}
        />
      </Suspense>
      ) : launcher}
    </DeskDraftScope>
  );
};
