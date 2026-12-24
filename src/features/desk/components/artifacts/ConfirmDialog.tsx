import React, { useEffect, useId, useRef } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import '../../../../components/motion/motion.css';
import { dangerButtonClass, primaryButtonClass, secondaryButtonClass } from './cardParts';

/** The elements that Tab can reach inside the dialog. */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/** The places that stay on the screen when a dialog removes the card or row that opened it. */
const SURROUNDING_SELECTOR = 'section[aria-labelledby], [role="log"], [role="tabpanel"], main';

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
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  const focusInside = active instanceof Node && dialog.contains(active);
  if (event.shiftKey && (!focusInside || active === first)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (!focusInside || active === last)) {
    event.preventDefault();
    first.focus();
  }
}

interface ConfirmDialogProps {
  title: string;
  description: string;
  confirmLabel: string;
  busy: boolean;
  /** Use `danger` when the confirm button removes or ends something. */
  tone?: 'default' | 'danger';
  onConfirm: () => void;
  onCancel: () => void;
  children?: React.ReactNode;
}

/**
 * A modal that asks the user to confirm a live order or another step with
 * consequences. It renders into the
 * document body, above every panel, keeps keyboard focus inside itself while
 * open and returns focus to the control that opened it. The panel is never
 * taller than the screen and scrolls, so on a short screen, such as a phone
 * held sideways, the terms and both buttons stay reachable.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  description,
  confirmLabel,
  busy,
  tone = 'default',
  onConfirm,
  onCancel,
  children,
}) => {
  const { t } = useTranslation('desk');
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  // Focus starts on Cancel, so a stray Enter cannot place an order. On close,
  // focus goes back to the control that opened the dialog, if it still exists,
  // and otherwise to the part of the page that held it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const surroundings: HTMLElement[] = [];
    for (let node = opener?.parentElement; node; node = node.parentElement) {
      if (node.matches(SURROUNDING_SELECTOR)) surroundings.push(node);
    }
    cancelRef.current?.focus();
    return () => {
      if (opener?.isConnected) {
        opener.focus();
        return;
      }
      const place = surroundings.find((node) => node.isConnected);
      if (!place || document.activeElement !== document.body) return;
      if (!place.hasAttribute('tabindex')) place.tabIndex = -1;
      place.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!busy) {
          event.preventDefault();
          onCancel();
        }
      } else if (event.key === 'Tab' && dialogRef.current) {
        trapTab(event, dialogRef.current);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [busy, onCancel]);

  return createPortal(
    <div
      className="motion-backdrop fixed inset-0 z-[200] flex items-end justify-center bg-slate-950/60 p-3 sm:items-center"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="motion-dialog max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border
          border-slate-200 bg-white p-4 text-slate-900 shadow-2xl outline-none
          dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
      >
        <div className="flex items-start gap-2">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
          <div>
            <h2 id={titleId} className="text-base font-semibold">{title}</h2>
            <p id={descriptionId} className="mt-1 text-sm text-slate-600 dark:text-slate-300">{description}</p>
          </div>
        </div>
        {children && <div className="mt-3">{children}</div>}
        <div className="mt-4 flex justify-end gap-2">
          <button ref={cancelRef} type="button" className={secondaryButtonClass} onClick={onCancel} disabled={busy}>
            {t('actions.cancel')}
          </button>
          <button
            type="button"
            className={tone === 'danger' ? dangerButtonClass : primaryButtonClass}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
