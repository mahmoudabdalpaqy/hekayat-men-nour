import { translate } from '../i18n';
import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    let message = error.message;
    try {
      const parsed = JSON.parse(error.message) as { error?: string; operationType?: string; path?: string };
      if (parsed && parsed.error) {
        message = `${translate('eb_op_failed')} (${parsed.operationType ?? translate('eb_unknown')}) / (${parsed.path ?? '—'}): ${parsed.error}`;
      }
    } catch {
      // plain error string
    }
    return { hasError: true, message };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#F8F8F6] dark:bg-[#0F1715] p-6" dir="rtl">
          <div className="max-w-lg w-full bg-white dark:bg-[#16211E] border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-8 text-center space-y-5">
            <div className="w-12 h-12 rounded-full bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-bold text-[#14201B] dark:text-[#F1F5F3]">{translate('eb_title')}</h1>
            <p className="text-sm text-[#4F5E57] dark:text-[#A3B4AD] leading-relaxed">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#0D5C46] text-white text-sm font-medium hover:bg-[#094736] transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              {translate('eb_reload')}
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
