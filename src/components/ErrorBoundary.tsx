import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Application error boundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="min-h-screen flex items-center justify-center p-6 bg-[var(--rhq-bg)] text-[var(--rhq-text)]">
          <div className="w-full max-w-md rounded-xl border border-[var(--rhq-border)] bg-[var(--rhq-surface)] p-6 space-y-4">
            <h1 className="text-base font-semibold">Something went wrong</h1>
            <p className="text-xs text-[var(--rhq-text-secondary)] leading-relaxed">
              Yosi HQ encountered an error while syncing your data. Reload the page to continue.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-xs font-semibold cursor-pointer"
            >
              Reload Yosi HQ
            </button>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}
