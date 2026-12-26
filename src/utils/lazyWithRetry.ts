import React, { lazy } from 'react';
import { recoverImport } from '../components/ErrorBoundary';

const CHUNK_RELOAD_FLAG = 'verdaxis_chunk_reloaded';
const RELOAD_WINDOW_MS = 60_000;

// Once an editor has mounted, drafts can survive a closing drawer or
// responsive layout change. The boot window never reopens in this document.
let editorMounted = false;
export function markEditorMounted() {
  editorMounted = true;
}

// Check at failure time. An import started on boot can still be pending
// when the user starts typing, dictating, or reviewing a proposal.
function canRefreshOnBoot(): boolean {
  return !editorMounted && typeof window !== 'undefined'
    && window.navigator?.userActivation?.hasBeenActive === false
    && window.navigator.onLine !== false;
}

// A different route or parent chunk can succeed while a missing one keeps
// failing. Share a short cooldown across imports, including after a reload.
function claimReload(): boolean {
  if (!canRefreshOnBoot()) return false;
  try {
    const storage = window.sessionStorage;
    const previous = storage.getItem(CHUNK_RELOAD_FLAG);
    const now = Date.now();
    const elapsed = now - Number(previous);
    if (previous !== null && elapsed >= 0 && elapsed < RELOAD_WINDOW_MS) return false;

    // Honour a reload requested by the previous build's boolean marker too.
    const stamp = String(now);
    storage.setItem(CHUNK_RELOAD_FLAG, stamp);
    return previous !== 'true' && storage.getItem(CHUNK_RELOAD_FLAG) === stamp;
  } catch {
    // Without a durable guard, let the error boundary handle the import.
    return false;
  }
}

export function retryImport<T>(load: () => Promise<T>): Promise<T> {
  return load().catch((error: unknown) => {
    if (!claimReload()) throw error;
    window.location.reload();
    return new Promise<T>(() => {});
  });
}

export function lazyWithRetry<T extends React.ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  options?: { notice: string },
) {
  type Section = React.ComponentType<React.ComponentProps<T>>;
  // Background imports must never reload or replace an otherwise usable page.
  return lazy<Section>(() => (options ? load() : retryImport(load)).catch(error => {
    if (typeof window === 'undefined' || (!options && canRefreshOnBoot())) throw error;
    // Keep the surrounding shell and any in-memory drafts mounted.
    return { default: recoverImport(load, error, options?.notice) };
  }));
}
