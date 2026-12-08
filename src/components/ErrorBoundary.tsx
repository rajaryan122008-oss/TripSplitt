import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Top-level React error boundary preventing unexpected render exceptions
 * from leaving users with a blank white screen.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('TripSplit ErrorBoundary caught an error:', error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleResetHome = () => {
    this.setState({ hasError: false, errorMessage: '' });
    window.history.pushState({}, '', '/');
    window.location.reload();
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--ink-primary)] p-6">
        <div className="max-w-md w-full surface-glass-card p-6 sm:p-8 space-y-4 text-center">
          <h1 className="font-display text-xl font-bold text-[var(--ink-primary)]">
            Something went wrong
          </h1>
          <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
            TripSplit hit an unexpected display error. Your saved trips and balances are safe.
          </p>
          {this.state.errorMessage && (
            <p className="text-xs font-mono-tabular text-[var(--ink-muted)] bg-[var(--bg-elevated)] rounded-lg p-3 break-words">
              {this.state.errorMessage}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={this.handleReload}
              className="rounded-xl bg-[var(--accent-bg)] text-[var(--accent-on-bg)] px-4 py-2 text-xs font-bold hover:bg-[var(--accent-bg-hover)] transition-colors cursor-pointer"
            >
              Reload Page
            </button>
            <button
              type="button"
              onClick={this.handleResetHome}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--ink-primary)] px-4 py-2 text-xs font-semibold hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
            >
              Go to All Trips
            </button>
          </div>
        </div>
      </div>
    );
  }
}
