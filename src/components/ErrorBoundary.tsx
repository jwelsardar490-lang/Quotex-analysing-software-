import React, {Component, type ErrorInfo, type ReactNode} from 'react';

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

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  handleReload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isChunkError = /dynamically imported module|loading chunk|failed to fetch/i.test(this.state.message);

    return (
      <div className="min-h-dvh bg-[#130305] text-zinc-100 flex flex-col items-center justify-center p-6 text-center">
        <div className="ra-glass max-w-md w-full rounded-3xl p-6 space-y-4">
          <img
            src="/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg"
            alt="RA DRACO X AI PRO"
            className="w-16 h-16 mx-auto rounded-2xl object-contain bg-[#060608] border border-red-500/45"
          />
          <h1 className="font-display text-2xl font-extrabold tracking-wider text-white">
            {isChunkError ? 'UPDATE REQUIRED' : 'DISPLAY RECOVERED'}
          </h1>
          <p className="text-xs text-zinc-300 leading-relaxed">
            {isChunkError
              ? 'A terminal module could not be loaded after an update or brief connection drop. Reload to continue cleanly.'
              : 'The interface encountered an unexpected error. Reload to restore your session.'}
          </p>
          <button
            type="button"
            onClick={this.handleReload}
            className="ra-btn-3d-red w-full py-3 rounded-xl font-display text-base font-bold tracking-wider text-white cursor-pointer"
          >
            RELOAD TERMINAL
          </button>
        </div>
      </div>
    );
  }
}
