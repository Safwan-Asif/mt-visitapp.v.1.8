import React, { Component, ComponentType, ErrorInfo, lazy, LazyExoticComponent, ReactNode } from 'react';
import { AlertTriangle, ArrowLeft, Compass, RefreshCw, RotateCcw, ShieldAlert } from 'lucide-react';

const RELOAD_COOLDOWN_KEY = 'marviz_module_reload_at';
const RELOAD_COOLDOWN_MS = 15000;

function isModuleFetchError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === 'string'
      ? error
      : '';
  return /failed to fetch dynamically imported module|loading chunk|chunkloaderror|importing a module script failed|error loading dynamically imported module|outdated optimize dep/i.test(
    message
  );
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
  return lazy(async () => {
    const retryDelays = [250, 650];
    let lastError: unknown;

    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      try {
        return await factory();
      } catch (err) {
        lastError = err;
        if (!isModuleFetchError(err) || attempt === retryDelays.length) {
          break;
        }
        await waitMs(retryDelays[attempt]);
      }
    }

    if (typeof window !== 'undefined' && isModuleFetchError(lastError)) {
      try {
        const lastReloadRaw = window.sessionStorage.getItem(RELOAD_COOLDOWN_KEY);
        const lastReloadAt = lastReloadRaw ? Number(lastReloadRaw) : 0;
        const now = Date.now();
        if (!Number.isFinite(lastReloadAt) || now - lastReloadAt > RELOAD_COOLDOWN_MS) {
          window.sessionStorage.setItem(RELOAD_COOLDOWN_KEY, String(now));
          window.location.reload();
          // Keep Suspense pending briefly while browser navigates/reloads
          await new Promise<never>(() => {});
        }
      } catch {
        // Fallback to RouteErrorBoundary if sessionStorage or reload is blocked
      }
    }

    throw lastError;
  });
}

interface RouteErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
  onNavigateHome?: () => void;
}

interface RouteErrorBoundaryState {
  hasError: boolean;
  isModuleError: boolean;
  errorMessage: string;
}

export class RouteErrorBoundary extends Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  constructor(props: RouteErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      isModuleError: false,
      errorMessage: ''
    };
  }

  static getDerivedStateFromError(error: unknown): RouteErrorBoundaryState {
    const message = error instanceof Error ? error.message : 'Unable to open this workspace screen.';
    return {
      hasError: true,
      isModuleError: isModuleFetchError(error),
      errorMessage: message
    };
  }

  componentDidUpdate(prevProps: RouteErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, isModuleError: false, errorMessage: '' });
    }
  }

  componentDidCatch(_error: unknown, _info: ErrorInfo) {
    // Handled gracefully by fallback UI
  }

  private handleRetry = () => {
    this.setState({ hasError: false, isModuleError: false, errorMessage: '' });
  };

  private handleReload = () => {
    try {
      window.sessionStorage.removeItem(RELOAD_COOLDOWN_KEY);
    } catch {
      // Ignore storage access errors
    }
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex-1 flex items-center justify-center p-5 md:p-8 overflow-y-auto">
        <div className="cockpit-panel max-w-md w-full rounded-[22px] p-6 text-center space-y-4 border-amber-500/35">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-amber-500/15 border border-amber-500/35 text-amber-600 dark:text-amber-400 flex items-center justify-center">
            <AlertTriangle size={24} />
          </div>
          <div className="space-y-1.5">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#0066FF] dark:text-[#00C8FF]">
              MARVIZ AI / SCREEN RECOVERY
            </p>
            <h1 className="font-heading text-2xl font-extrabold uppercase tracking-wide text-[var(--text-primary)]">
              {this.state.isModuleError ? 'App Update Available' : 'Screen Load Interrupted'}
            </h1>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              {this.state.isModuleError
                ? 'A workspace module could not be loaded because the app refreshed or your connection dropped briefly.'
                : this.state.errorMessage || 'Something interrupted loading this screen.'}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="flex-1 min-h-[46px] px-4 rounded-full border border-[#008DFF]/40 text-xs font-bold uppercase tracking-wider text-[var(--text-primary)] hover:bg-[#0066FF]/10 flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <RotateCcw size={14} />
              <span>Try Again</span>
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="flex-1 min-h-[46px] px-4 rounded-full btn-electric-blue text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer active:scale-95 transition-transform"
            >
              <RefreshCw size={14} />
              <span>Reload App</span>
            </button>
          </div>
          {this.props.onNavigateHome && (
            <button
              type="button"
              onClick={() => {
                this.handleRetry();
                this.props.onNavigateHome?.();
              }}
              className="w-full py-2 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft size={13} />
              <span>Return to GeoIntel</span>
            </button>
          )}
        </div>
      </div>
    );
  }
}

export const MarvizRouteFallback: React.FC<{ message?: string }> = ({
  message = 'Loading workspace…'
}) => {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6">
      <div className="w-10 h-10 rounded-2xl bg-[#0066FF] text-white font-extrabold text-xs flex items-center justify-center shadow-lg">
        QFI
      </div>
      <p className="text-xs font-semibold text-[var(--text-secondary)]">{message}</p>
    </div>
  );
};

export const RouteNotFoundScreen: React.FC<{
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction: () => void;
}> = ({
  title = 'Route Not Found',
  description = 'The requested MARVIZ screen or record URL does not exist or is no longer available.',
  actionLabel = 'Go to GeoIntel',
  onAction
}) => {
  return (
    <div className="flex-1 flex items-center justify-center p-5 md:p-8 overflow-y-auto">
      <div className="cockpit-panel max-w-md w-full rounded-[22px] p-6 text-center space-y-4">
        <div className="w-12 h-12 mx-auto rounded-2xl bg-[#0066FF]/15 border border-[#008DFF]/35 text-[#0066FF] dark:text-[#00C8FF] flex items-center justify-center">
          <Compass size={24} />
        </div>
        <div className="space-y-1.5">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#0066FF] dark:text-[#00C8FF]">
            MARVIZ AI / NAVIGATION
          </p>
          <h1 className="font-heading text-2xl font-extrabold uppercase tracking-wide text-[var(--text-primary)]">
            {title}
          </h1>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{description}</p>
        </div>
        <button
          type="button"
          onClick={onAction}
          className="w-full min-h-[48px] px-5 rounded-full btn-electric-blue text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer active:scale-95 transition-transform"
        >
          <ArrowLeft size={15} />
          <span>{actionLabel}</span>
        </button>
      </div>
    </div>
  );
};

export const AccessDeniedScreen: React.FC<{
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction: () => void;
}> = ({
  title = 'Access Restricted',
  description = 'This outlet, visit, or audit record belongs to another executive account and cannot be viewed under your current sign-in.',
  actionLabel = 'Return to GeoIntel',
  onAction
}) => {
  return (
    <div className="flex-1 flex items-center justify-center p-5 md:p-8 overflow-y-auto">
      <div className="cockpit-panel max-w-md w-full rounded-[22px] p-6 text-center space-y-4 border-rose-500/35">
        <div className="w-12 h-12 mx-auto rounded-2xl bg-rose-500/15 border border-rose-500/35 text-rose-600 dark:text-rose-400 flex items-center justify-center">
          <ShieldAlert size={24} />
        </div>
        <div className="space-y-1.5">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-rose-600 dark:text-rose-400 flex items-center justify-center gap-1">
            <AlertTriangle size={11} />
            <span>RECORD ACCESS CHECK</span>
          </p>
          <h1 className="font-heading text-2xl font-extrabold uppercase tracking-wide text-[var(--text-primary)]">
            {title}
          </h1>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{description}</p>
        </div>
        <button
          type="button"
          onClick={onAction}
          className="w-full min-h-[48px] px-5 rounded-full btn-electric-blue text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer active:scale-95 transition-transform"
        >
          <ArrowLeft size={15} />
          <span>{actionLabel}</span>
        </button>
      </div>
    </div>
  );
};
