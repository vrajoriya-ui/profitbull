import React from 'react';
import { AlertTriangle, RefreshCw, ShieldAlert } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  compact?: boolean;
  sectionTitle?: string;
  onRetry?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let readable = error?.message || 'An unexpected interface error occurred.';
    try {
      const parsed = JSON.parse(readable);
      if (parsed && typeof parsed.error === 'string' && parsed.operationType) {
        readable = `Cloud configuration ${parsed.operationType} failed: ${parsed.error}`;
      }
    } catch {
      // Keep original error message
    }
    return {
      hasError: true,
      message: readable,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[ErrorBoundary]', this.props.sectionTitle || 'App', error, info.componentStack);
    if (!this.props.compact && typeof window !== 'undefined') {
      const msg = String(error?.message || '');
      const isStaleBundleMismatch =
        /Invalid hook call|Cannot read properties of null \(reading 'use|Failed to fetch dynamically imported module|Importing a module script failed/i.test(
          msg
        );
      if (isStaleBundleMismatch) {
        const key = 'profitbull_stale_bundle_reload_ts';
        try {
          const lastReload = Number(window.sessionStorage.getItem(key) || '0');
          if (!Number.isFinite(lastReload) || Date.now() - lastReload > 15000) {
            window.sessionStorage.setItem(key, String(Date.now()));
            window.location.reload();
          }
        } catch {
          // ignore storage errors
        }
      }
    }
  }

  handleRecover = (): void => {
    this.setState({ hasError: false, message: '' });
    if (this.props.onRetry) {
      try {
        this.props.onRetry();
      } catch {
        // non-fatal
      }
      return;
    }
    if (!this.props.compact && typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      if (this.props.compact) {
        return (
          <div className="rounded-xl bg-[#0c1426] border border-amber-500/35 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0">
                <ShieldAlert size={18} />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white">
                  {this.props.sectionTitle || 'Panel'} temporarily unavailable
                </p>
                <p className="text-xs text-slate-400 mt-0.5 break-words">
                  {this.state.message} — Live backend trading engines remain unaffected.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={this.handleRecover}
              className="shrink-0 whitespace-nowrap px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              title="Retry rendering this panel"
            >
              <RefreshCw size={13} />
              <span>Retry Panel</span>
            </button>
          </div>
        );
      }

      return (
        <div className="min-h-screen bg-[#060b16] text-slate-100 flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-2xl bg-[#0c1426] border border-slate-800 p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/35 text-rose-400 flex items-center justify-center mx-auto">
              <AlertTriangle size={22} />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                Something Went Wrong
              </h2>
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                {this.state.message}
              </p>
            </div>
            <button
              type="button"
              onClick={this.handleRecover}
              className="w-full min-h-[42px] px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <RefreshCw size={14} />
              <span>Reload Application</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
