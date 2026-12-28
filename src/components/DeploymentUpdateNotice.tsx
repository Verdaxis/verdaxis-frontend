import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

const ENTRY_ASSET_PATTERN = /\/assets\/index-[^/"']+\.js$/;
const CHECK_INTERVAL_MS = 5 * 60 * 1000;

const entryAssetPath = (documentValue: Document): string | null => {
  const scripts = Array.from(documentValue.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'));
  const entry = scripts.find((script) => {
    try {
      return ENTRY_ASSET_PATTERN.test(new URL(script.src, window.location.origin).pathname);
    } catch {
      return false;
    }
  });
  return entry ? new URL(entry.src, window.location.origin).pathname : null;
};

// A matching release clears an obsolete notice. An inconclusive read leaves
// the previous result alone.
const availableUpdate = async (
  currentDocument: Document,
  signal?: AbortSignal,
): Promise<string | null | undefined> => {
  const currentEntry = entryAssetPath(currentDocument);
  if (!currentEntry) return;

  const response = await fetch(`/?release-check=${Date.now()}`, {
    cache: 'no-store',
    credentials: 'same-origin',
    signal,
  });
  if (!response.ok) return;

  const latestDocument = new DOMParser().parseFromString(await response.text(), 'text/html');
  const latestEntry = entryAssetPath(latestDocument);
  if (!latestEntry) return;
  return latestEntry !== currentEntry ? latestEntry : null;
};

export const deployedEntryAssetChanged = async (currentDocument: Document, signal?: AbortSignal): Promise<boolean> =>
  Boolean(await availableUpdate(currentDocument, signal));

export const DeploymentUpdateNotice: React.FC = () => {
  const { t } = useTranslation('common');
  const [update, setUpdate] = useState<string | null>(null);
  const [deferred, defer] = useState<string | null>(null);

  useEffect(() => {
    if (import.meta.env.DEV) return undefined;

    let controller: AbortController | null = null;
    let resumeQueued = false;
    let disposed = false;
    const check = () => {
      if (disposed || controller || document.visibilityState !== 'visible') return;
      const request = new AbortController();
      controller = request;
      void availableUpdate(document, request.signal)
        .then((entry) => {
          if (entry !== undefined && !disposed) setUpdate(entry);
        })
        .catch(() => undefined)
        .finally(() => {
          controller = null;
          if (resumeQueued) {
            resumeQueued = false;
            check();
          }
        });
    };
    const checkWhenVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (controller) resumeQueued = true;
      else check();
    };

    check();
    const interval = window.setInterval(check, CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', checkWhenVisible);
    return () => {
      disposed = true;
      controller?.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', checkWhenVisible);
    };
  }, []);

  if (!update || update === deferred) return null;

  return (
    <div
      role="status"
      className="verdaxis-update fixed top-[max(.75rem,env(safe-area-inset-top))] left-1/2 z-[100] flex w-[min(calc(100vw-1.5rem),520px)] -translate-x-1/2 flex-wrap items-center justify-end gap-1 rounded-xl border border-slate-200 bg-white p-2 text-slate-900 sm:gap-3 sm:p-3 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-white"
    >
      <div className="min-w-0 flex-[1_1_7.5rem] px-1">
        <p className="text-sm font-bold">{t('deploymentUpdate.title')}</p>
        <p className="text-xs text-slate-600 dark:text-slate-300">{t('deploymentUpdate.message')}</p>
      </div>
      <div className="flex flex-wrap justify-end gap-1">
        <button
          type="button"
          onClick={() => defer(update)}
          className="min-h-11 rounded-lg px-3 text-sm font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          {t('deploymentUpdate.later')}
        </button>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="min-h-11 rounded-lg bg-verdaxis px-3 py-2 text-sm font-bold text-slate-900 hover:bg-verdaxis/90"
        >
          {t('deploymentUpdate.refresh')}
        </button>
      </div>
    </div>
  );
};
