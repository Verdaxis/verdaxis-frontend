import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, X } from 'lucide-react';
import type { MarketSupportEntry, MarketSupportStartInput, SupportOrganization } from '../../../types/marketSupport';

interface MarketSupportEntryDialogProps {
  open: boolean;
  organization: SupportOrganization;
  entry: MarketSupportEntry | null;
  loading?: boolean;
  error?: string | null;
  onStart: (input: MarketSupportStartInput) => void | Promise<void>;
  onClose: () => void;
  /** Repeats a failed eligibility check. */
  onRetry?: () => void;
}

export const MarketSupportEntryDialog: React.FC<MarketSupportEntryDialogProps> = ({
  open,
  organization,
  entry,
  loading = false,
  error = null,
  onStart,
  onClose,
  onRetry,
}) => {
  const { t, i18n } = useTranslation('admin');
  const dialogRef = useRef<HTMLFormElement>(null);
  const submittingRef = useRef(false);
  const [supportReference, setSupportReference] = useState('');
  const [scopeConfirmed, setScopeConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const canSubmit = Boolean(entry?.eligible && supportReference.trim() && scopeConfirmed && !loading && !submitting);

  const missing = !entry?.eligible || loading || submitting ? null
    : !supportReference.trim() ? 'supportReference'
      : !scopeConfirmed ? 'confirmation' : null;

  const reason = useMemo(() => {
    if (entry?.reason) return entry.reason;
    return null;
  }, [entry]);

  useEffect(() => {
    submittingRef.current = submitting;
  }, [submitting]);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const selector = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusable = () => Array.from(dialog?.querySelectorAll<HTMLElement>(selector) ?? []);
    focusable()[0]?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submittingRef.current) {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (items.length === 0) return;
      if (event.shiftKey && document.activeElement === items[0]) {
        event.preventDefault();
        items[items.length - 1].focus();
      } else if (!event.shiftKey && document.activeElement === items[items.length - 1]) {
        event.preventDefault();
        items[0].focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previousFocus?.focus();
    };
  }, [onClose, open]);

  if (!open) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onStart({
        organizationId: organization.id,
        supportReference: supportReference.trim(),
        scope: ['ORDER_CREATE', 'ORDER_CANCEL'],
      });
    } catch (caught) {
      console.error('[market-support] could not enter organization workspace', caught);
      setSubmitError(i18n.resolvedLanguage?.startsWith('zh')
        ? t('marketSupport.error.enter')
        : caught instanceof Error ? caught.message : t('marketSupport.error.enter'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/70 p-4" role="dialog" aria-modal="true" aria-labelledby="market-support-entry-title">
      <form ref={dialogRef} onSubmit={submit} className="max-h-[90dvh] w-full max-w-xl overflow-y-auto rounded-2xl border border-verdaxis-border bg-verdaxis-bg p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-verdaxis">{t('marketSupport.eyebrow')}</p>
            <h2 id="market-support-entry-title" className="mt-1 text-xl font-bold text-verdaxis-text">{t('marketSupport.title')}</h2>
            <p className="mt-1 text-sm text-verdaxis-text-muted">{t('marketSupport.description', { organization: organization.name })}</p>
          </div>
          <button type="button" aria-label={t('marketSupport.close')} onClick={onClose} className="rounded-lg p-2 text-verdaxis-text-muted hover:bg-verdaxis-border/30"><X size={18} /></button>
        </div>

        {(error || submitError) && (
          <div role="alert" className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
            <p>{error || submitError}</p>
            {!entry && !loading && onRetry && (
              <button type="button" onClick={onRetry} className="mt-2 text-xs font-semibold underline underline-offset-2">{t('error.retry')}</button>
            )}
          </div>
        )}

        {loading ? (
          <p className="mt-6 text-sm text-verdaxis-text-muted">{t('marketSupport.checking')}</p>
        ) : !entry ? null : !entry.eligible ? (
          <div className="mt-6 flex gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
            <AlertTriangle size={18} className="mt-0.5 shrink-0" />
            <span>{reason && !i18n.resolvedLanguage?.startsWith('zh') ? reason : t('marketSupport.ineligible')}</span>
          </div>
        ) : (
          <div className="mt-6 space-y-4">
            <label className="block text-sm font-semibold text-verdaxis-text">
              {t('marketSupport.reference')}
              <input aria-label={t('marketSupport.reference')} value={supportReference} onChange={(event) => setSupportReference(event.target.value)} placeholder={t('marketSupport.referencePlaceholder')} className="mt-1 w-full rounded-lg border border-verdaxis-border bg-verdaxis-bg px-3 py-2 text-sm" />
            </label>
            <label className="flex items-start gap-3 rounded-lg border border-verdaxis-border bg-verdaxis-border/10 p-3 text-sm text-verdaxis-text">
              <input type="checkbox" aria-label={t('marketSupport.scopeLabel')} checked={scopeConfirmed} onChange={(event) => setScopeConfirmed(event.target.checked)} className="mt-0.5" />
              <span>{t('marketSupport.scope')}</span>
            </label>
          </div>
        )}

        <div className="mt-7 flex justify-end gap-3">
          {missing && <p id="market-support-entry-missing" className="mr-auto self-center text-xs text-verdaxis-text-muted">{t(`missing.${missing}`)}</p>}
          <button type="button" onClick={onClose} className="rounded-lg border border-verdaxis-border px-4 py-2 text-sm font-semibold text-verdaxis-text-muted hover:text-verdaxis-text">{t('marketSupport.cancel')}</button>
          <button type="submit" disabled={!canSubmit} aria-describedby={missing ? 'market-support-entry-missing' : undefined} className="rounded-lg bg-verdaxis px-4 py-2 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{t('marketSupport.enter')}</button>
        </div>
      </form>
    </div>
  );
};
