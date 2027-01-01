import type { ReactNode } from 'react';
import type { FormEnvelope } from '../types/pm';

interface FormWindowProps {
  envelope: FormEnvelope<unknown> | null;
  fallbackTitle: string;
  fallbackSubtitle: string;
  isActive: boolean;
  isPinned?: boolean;
  isMaximized?: boolean;
  isSmallScreen?: boolean;
  isSaving?: boolean;
  saveFeedback?: { type: 'success' | 'error'; message: string } | null;
  onFocus: () => void;
  onMinimize: () => void;
  onClose: () => void;
  onTogglePin?: () => void;
  onToggleMaximize?: () => void;
  onSave?: () => void;
  onCancel?: () => void;
  extraFooterActions?: ReactNode;
  children: ReactNode;
}

/**
 * Renders a unified form window with header controls (pin, maximize, minimize, close),
 * scrollable body, and standardized Save/Cancel footer controls.
 */
export function FormWindow({
  envelope,
  fallbackTitle,
  fallbackSubtitle,
  isActive,
  isPinned = false,
  isMaximized = false,
  isSmallScreen = false,
  isSaving = false,
  saveFeedback,
  onFocus,
  onMinimize,
  onClose,
  onTogglePin,
  onToggleMaximize,
  onSave,
  onCancel,
  extraFooterActions,
  children,
}: FormWindowProps) {
  const title = envelope?.header.title ?? fallbackTitle;
  const subtitle = envelope?.header.subtitle ?? fallbackSubtitle;
  const supportsSave = envelope?.footer.supports_save ?? true;
  const saveButton = envelope?.footer.buttons.find((b) => b.action === 'save');
  const cancelButton = envelope?.footer.buttons.find((b) => b.action === 'cancel');
  const fullView = isSmallScreen || isMaximized;

  return (
    <section
      onMouseDown={onFocus}
      className={`flex flex-col border bg-white dark:bg-slate-900 transition-colors duration-150 ${
        fullView
          ? 'rounded-xl min-h-[calc(100vh-11rem)] shadow-sm'
          : 'rounded-xl'
      } ${
        isActive
          ? 'border-blue-600/60 dark:border-blue-500/60 shadow-sm'
          : 'border-slate-200 dark:border-slate-800'
      }`}
    >
      {/* Standardized Form Header: Title + Responsive Controls */}
      <header className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 rounded-t-xl">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
              {title}
            </h2>
            {isPinned && (
              <span className="text-[10px] font-medium text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 px-1.5 py-0.5 rounded whitespace-nowrap">
                پین‌شده
              </span>
            )}
          </div>
          {subtitle && (
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">{subtitle}</p>
          )}
        </div>

        {/* Standard Window Header Controls: Pin, Maximize, _ and × */}
        <div className="flex items-center gap-1.5 shrink-0">
          {!isSmallScreen && onTogglePin && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onTogglePin();
              }}
              title={isPinned ? 'برداشتن پین پنجره' : 'پین کردن پنجره (عدم کمینه‌سازی خودکار)'}
              aria-label="پین پنجره"
              className={`px-2 h-8 flex items-center justify-center rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                isPinned
                  ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
              }`}
            >
              {isPinned ? 'پین ✓' : 'پین'}
            </button>
          )}
          {!isSmallScreen && onToggleMaximize && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleMaximize();
              }}
              title={isMaximized ? 'اندازه عادی' : 'تمام‌صفحه در فضای کاری'}
              aria-label="بزرگ‌نمایی"
              className="w-8 h-8 flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 font-mono-tabular text-xs leading-none transition-colors cursor-pointer"
            >
              {isMaximized ? '❐' : '□'}
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onMinimize();
            }}
            title="کمینه‌سازی به نوار پایین (_)"
            aria-label="کمینه‌سازی پنجره"
            className="w-8 h-8 flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 font-mono-tabular text-base leading-none transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 cursor-pointer"
          >
            _
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            title="بستن پنجره (×)"
            aria-label="بستن پنجره"
            className="w-8 h-8 flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-red-50 hover:text-red-700 hover:border-red-300 dark:hover:bg-red-950/60 dark:hover:text-red-400 dark:hover:border-red-800 font-mono-tabular text-lg leading-none transition-colors focus-visible:outline-2 focus-visible:outline-red-600 cursor-pointer"
          >
            ×
          </button>
        </div>
      </header>

      {/* Dynamic Body Populated by Requesting Form */}
      <div className="p-4 sm:p-5 flex-1 min-h-0">{children}</div>

      {/* Standardized Form Footer: Save & Cancel */}
      <footer className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 rounded-b-xl">
        <div className="flex items-center gap-3 min-w-0">
          {saveFeedback ? (
            <span
              className={`text-xs font-medium ${
                saveFeedback.type === 'success'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-700 dark:text-red-400'
              }`}
            >
              {saveFeedback.message}
            </span>
          ) : (
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {subtitle || title}
            </span>
          )}
          {extraFooterActions}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onCancel ?? onClose}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {cancelButton?.label ?? 'بستن'}
          </button>
          {supportsSave && onSave && (
            <button
              type="button"
              disabled={isSaving}
              onClick={onSave}
              className="px-5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isSaving ? 'در حال ثبت...' : saveButton?.label ?? 'ثبت تغییرات'}
            </button>
          )}
        </div>
      </footer>
    </section>
  );
}
