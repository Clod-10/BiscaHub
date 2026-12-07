import React from 'react';
import { RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Errore imprevisto al tavolo.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('ErrorBoundary caught error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[100dvh] flex items-center justify-center bg-[#0f0b08] text-[#f5ecd8] p-6">
          <div className="max-w-md w-full rounded-xl bg-[#18110c] border border-[#d4a74a]/40 p-6 text-center space-y-4">
            <h1 className="font-display text-2xl font-bold text-[#fdf8ec]">
              Mare in tempesta
            </h1>
            <p className="text-sm text-[#cbbba0]">
              Si è verificato un problema di connessione o di sincronizzazione con la stanza.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e5b95f] cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Ricarica BiscaHub
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
