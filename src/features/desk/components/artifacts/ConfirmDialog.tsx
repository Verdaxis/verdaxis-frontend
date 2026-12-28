import React, { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { AlertTriangle, Loader2, MessageSquare } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { dangerButtonClass, primaryButtonClass, secondaryButtonClass } from './cardParts';

/** The elements that Tab can reach inside the dialog. */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'summary',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

// A remotely revoked mandate loses its dialog and opener together. Its
// focusable row survives and can still announce the new status.
const SURROUNDING_SELECTOR = 'li[tabindex="-1"], section[aria-labelledby], [role="log"], [role="tabpanel"], main';

/**
 * Keeps Tab and Shift+Tab inside the dialog: from the last control Tab goes
 * to the first, from the first Shift+Tab goes to the last, and focus outside
 * the dialog comes back in. With no enabled control, the dialog itself holds focus.
 */
function trapTab(event: KeyboardEvent, dialog: HTMLElement): void {
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  if (focusable.length === 0) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const current = focusable.findIndex((element) => element === document.activeElement);
  const next = current < 0 ? undefined : focusable[current + (event.shiftKey ? -1 : 1)];
  const target = next ?? focusable[event.shiftKey ? focusable.length - 1 : 0];
  // The action bar stays in view. Native Tab can scroll the terms to the
  // bottom of the dialog even though both buttons are already visible.
  const inActions = Boolean(target.closest('.desk-review-actions'));
  if (!next || inActions) {
    event.preventDefault();
    target.focus({ preventScroll: inActions });
  }
}

interface ConfirmDialogProps {
  title: string;
  variant?: 'trade' | 'retry';
  tone?: 'default' | 'danger';
  description: string;
  confirmLabel: string;
  /** A declined confirmation can still be dismissed with Cancel or Escape. */
  confirmDisabled?: boolean;
  busy: boolean;
  /** Dismiss only the progress display while the authorized request continues. */
  background?: { message: string; label: string; onHide: () => void };
  onConfirm: () => void;
  onCancel: () => void;
  children?: React.ReactNode;
}

/**
 * A review of a trade or a message before the user acts. It renders into the
 * document body, above every panel, keeps keyboard focus inside itself while
 * open and returns focus to the control that opened it. The panel is never
 * taller than the screen and scrolls, so on a short screen, such as a phone
 * held sideways, the terms and both buttons stay reachable.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  variant = 'trade',
  tone = 'default',
  description,
  confirmLabel,
  confirmDisabled = false,
  busy,
  background,
  onConfirm,
  onCancel,
  children,
}) => {
  const { t } = useTranslation('desk');
  const titleId = useId();
  const descriptionId = useId();
  const progressId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef<HTMLButtonElement>(null);
  const surroundings = useRef<HTMLElement[]>([]);
  const progress = busy ? background : undefined;
  const dismiss = busy ? progress?.onHide : onCancel;
  const canDismiss = Boolean(dismiss);

  // Start on Cancel without scrolling past the warning on a short screen.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    surroundings.current = [];
    for (let node = opener?.parentElement; node; node = node.parentElement) {
      if (node.matches(SURROUNDING_SELECTOR)) surroundings.current.push(node);
    }
    dismissRef.current?.focus({ preventScroll: true });
    return () => {
      // A delayed outcome must not take focus back from another control.
      const active = document.activeElement;
      if (opener?.isConnected && (active === document.body || dialog?.contains(active))) opener.focus();
    };
  }, []);

  // A successful action may remove the opener. Give the card's own focus
  // handoff (e.g. to an order status) priority over the surrounding section.
  useEffect(() => () => {
    if (document.activeElement !== document.body) return;
    const place = surroundings.current.find(node => node.isConnected);
    if (!place) return;
    if (!place.hasAttribute('tabindex')) place.tabIndex = -1;
    place.focus({ preventScroll: true });
  }, []);

  // Disabling the submit button can leave focus on the document body.
  // Focus the next available action without scrolling past the terms.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!canDismiss || !dialog) return;
    if (!dialog.contains(document.activeElement)) dismissRef.current?.focus({ preventScroll: true });
    if (!busy) dialog.querySelector('[role="alert"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [busy, canDismiss]);

  // Install the matching Escape action before the new buttons become visible.
  useLayoutEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (dismiss) {
          event.preventDefault();
          dismiss();
        }
      } else if (event.key === 'Tab' && dialogRef.current) {
        trapTab(event, dialogRef.current);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [dismiss]);

  return createPortal(
    <div className="motion-backdrop fixed inset-0 z-[200] flex items-end justify-center bg-slate-950/60 p-3 sm:items-center">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="desk-review motion-dialog max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overscroll-contain
          rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none
          dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
      >
        <div className="desk-review-heading flex items-start gap-2 px-4 pt-4">
          {variant === 'retry'
            ? <MessageSquare aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
            : <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />}
          <div>
            <h2 id={titleId} className="text-base font-semibold">{title}</h2>
            <p id={descriptionId} className="mt-1 text-sm text-slate-600 dark:text-slate-300">{description}</p>
          </div>
        </div>
        {children && <div className="desk-review-details mt-3 px-4">{children}</div>}
        <div className="desk-review-actions">
          {progress ? <>
            <p role="status" id={progressId} className="flex items-center gap-2 text-sm">
              <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin" />
              {progress.message}
            </p>
            <button ref={dismissRef} type="button" className={secondaryButtonClass} aria-describedby={progressId}
              onClick={progress.onHide}>
              {progress.label}
            </button>
          </> : <>
            <button ref={dismissRef} type="button" className={secondaryButtonClass} onClick={onCancel} disabled={busy}>
              {t('actions.cancel')}
            </button>
            <button type="button" className={tone === 'danger' ? dangerButtonClass : primaryButtonClass} onClick={onConfirm}
              data-desk-retry={variant === 'retry' ? '' : undefined} disabled={busy || confirmDisabled}>
              {busy && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
              {confirmLabel}
            </button>
          </>}
        </div>
      </div>
    </div>,
    document.body,
  );
};
