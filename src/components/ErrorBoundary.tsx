import React, { Component, ErrorInfo, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { reliability } from '../services/analytics';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

const missingStyles = /^Unable to preload CSS for/i;

function isChunkError(error: Error | null): boolean {
  const message = typeof error?.message === 'string' ? error.message : '';
  return error?.name === 'ChunkLoadError' ||
    missingStyles.test(message) || /dynamically imported module|loading chunk|importing a module script failed|import\(\)/i.test(message);
}

// Lazy caches the result of the original import. A late failure should
// affect just this slot, even when it belongs to a background component.
export function recoverImport<T extends React.ComponentType<any>>(
  load: () => Promise<{ default: T }>, error: unknown, notice?: string,
) {
  if (!(error instanceof Error) || !isChunkError(error)) throw error;
  reliability.reportFrontendError('chunk');
  // Vite remembers failed stylesheet preloads. Retrying the JS alone
  // could mount an unstyled page. Offer a manual refresh in that case.
  const needsRefresh = missingStyles.test(error.message);
  let restored: T | undefined;
  return function MissingSection(props: React.ComponentProps<T>) {
    const { t } = useTranslation('common');
    const [state, setState] = React.useState<'ready' | 'loading' | 'failed' | 'loaded' | 'closed'>(
      needsRefresh ? 'failed' : 'ready',
    );
    if (state === 'closed') return null;
    if (restored) return React.createElement(restored, props);
    const retry = async () => {
      if (state === 'failed') {
        window.location.reload();
        return;
      }
      setState('loading');
      try {
        restored = (await load()).default;
        setState('loaded');
      } catch {
        // Browsers can also cache an unavailable module until a full reload.
        setState('failed');
      }
    };

    return (
      <span role="alert" className={`flex gap-1 p-2 text-sm text-slate-800 dark:text-slate-100 ${notice
        ? 'verdaxis-import-notice fixed items-center left-2 right-2 top-[max(.5rem,env(safe-area-inset-top))] z-50 mx-auto max-w-sm rounded-xl border border-slate-200 bg-white shadow-lg dark:border-slate-600 dark:bg-slate-900'
        : 'w-fit max-w-full flex-col items-start md:max-lg:max-w-32'}`}>
        <span className={notice ? 'min-w-0 flex-1' : 'max-w-full'}>
          {t(state === 'failed' ? 'error.boundary.reloadHint' : notice ?? 'error.boundary.loadTitle')}
        </span>
        <button type="button" className="min-h-11 shrink-0 px-2 font-semibold text-teal-800 underline dark:text-teal-200"
          disabled={state === 'loading'} onClick={retry}>
          {t(state === 'failed' ? 'deploymentUpdate.refresh' : 'error.boundary.retry')}
        </button>
        {notice && (
          <button type="button" className="size-11 shrink-0 text-xl" aria-label={t('toast.dismiss')}
            onClick={() => setState('closed')}>
            <span aria-hidden="true">×</span>
          </button>
        )}
      </span>
    );
  };
}

// Functional fallback UI so we can use hooks
const ErrorFallback: React.FC<{ error: Error | null; onRetry: () => void }> = ({ error, onRetry }) => {
  const { t, i18n } = useTranslation('common');
  const isEnglish = (i18n.resolvedLanguage || i18n.language).startsWith('en');
  const failedImport = isChunkError(error);
  const message = failedImport ? t('error.boundary.loadMessage')
    : isEnglish && error?.message ? error.message : t('error.generic');
  return (
    <div className="flex flex-col items-center justify-center min-h-[400px] p-8 text-center">
      <div className="text-slate-900 dark:text-slate-100 text-xl font-semibold mb-2">
        {t(failedImport ? 'error.boundary.loadTitle' : 'error.boundary.title')}
      </div>
      <p className="text-slate-600 dark:text-slate-300 mb-4 max-w-md">{message}</p>
      {/* React.lazy caches the rejected promise until the page reloads. */}
      <button
        type="button"
        onClick={failedImport ? () => window.location.reload() : onRetry}
        className="min-h-11 px-5 py-2 bg-teal-700 text-white rounded-lg hover:bg-teal-800 transition"
      >
        {t('error.boundary.retry')}
      </button>
    </div>
  );
};

export class ErrorBoundary extends Component<Props, State> {
  public state: State = { hasError: false, error: null };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('ErrorBoundary caught:', error, errorInfo);
    // Bounded category + route family only — never the error message, stack
    // trace, or component trace (Product Analytics plan §2.5).
    reliability.reportFrontendError(isChunkError(error) ? 'chunk' : 'render');
  }

  private handleRetry = () => {
    this.setState({ hasError: false, error: null });
  };

  public render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return <ErrorFallback error={this.state.error} onRetry={this.handleRetry} />;
    }

    return this.props.children;
  }
}
