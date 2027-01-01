interface SectionActionFooterProps {
  onSubmit?: () => void;
  onCancel?: () => void;
  submitLabel?: string;
  cancelLabel?: string;
  submitType?: 'submit' | 'button';
  isSaving?: boolean;
  disabled?: boolean;
  hint?: string;
  className?: string;
}

export function SectionActionFooter({
  onSubmit,
  onCancel,
  submitLabel = 'ثبت تغییرات',
  cancelLabel = 'لغو تغییرات',
  submitType = 'button',
  isSaving = false,
  disabled = false,
  hint,
  className = '',
}: SectionActionFooterProps) {
  return (
    <div
      className={`no-print flex flex-wrap items-center justify-between gap-2 pt-3 mt-3 border-t border-slate-200 dark:border-slate-800 ${className}`}
    >
      <div className="text-[11px] text-slate-500 dark:text-slate-400">
        {hint ?? ''}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={isSaving}
            className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            {cancelLabel}
          </button>
        )}
        {(onSubmit || submitType === 'submit') && (
          <button
            type={submitType}
            onClick={submitType === 'button' ? onSubmit : undefined}
            disabled={disabled || isSaving}
            className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white disabled:opacity-50 cursor-pointer"
          >
            {isSaving ? 'در حال ثبت...' : submitLabel}
          </button>
        )}
      </div>
    </div>
  );
}
