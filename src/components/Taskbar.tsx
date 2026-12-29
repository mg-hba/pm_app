import type { WindowInstance } from '../types/pm';

interface TaskbarProps {
  windows: WindowInstance[];
  activeInstanceId: string | null;
  isSmallScreen?: boolean;
  multiWindowLock?: boolean;
  onToggleMultiWindowLock?: () => void;
  onActivate: (instanceId: string) => void;
  onRestoreOrToggle: (instanceId: string) => void;
  onClose: (instanceId: string) => void;
}

export function Taskbar({
  windows,
  activeInstanceId,
  isSmallScreen = false,
  multiWindowLock = false,
  onToggleMultiWindowLock,
  onActivate,
  onRestoreOrToggle,
  onClose,
}: TaskbarProps) {
  if (windows.length === 0) {
    return null;
  }

  return (
    <div
      aria-label="نوار پنجره‌های باز و کمینه‌شده"
      className="no-print sticky bottom-0 z-30 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur px-4 py-2 flex items-center gap-2 overflow-x-auto"
    >
      <span className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 pl-2 border-l border-slate-200 dark:border-slate-800">
        پنجره‌ها ({windows.length})
      </span>

      {!isSmallScreen && onToggleMultiWindowLock && (
        <button
          type="button"
          onClick={onToggleMultiWindowLock}
          title="تغییر بین حالت خودکار تک‌پنجره‌ای و قفل چندپنجره‌ای"
          className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
            multiWindowLock
              ? 'border-blue-600 bg-blue-50 text-blue-800 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-200'
              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          {multiWindowLock ? 'چندپنجره‌ای (قفل فعال)' : 'تک‌پنجره‌ای خودکار'}
        </button>
      )}

      <div className="flex items-center gap-2 flex-1 min-w-0">
        {windows.map((win) => {
          const isCurrent = win.instanceId === activeInstanceId && !win.minimized;
          return (
            <div
              key={win.instanceId}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors shrink-0 ${
                isCurrent
                  ? 'border-blue-600 bg-blue-50 text-blue-900 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-100'
                  : win.minimized
                    ? 'border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300'
                    : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  if (win.minimized) {
                    onRestoreOrToggle(win.instanceId);
                  } else {
                    onActivate(win.instanceId);
                  }
                }}
                className="font-medium whitespace-nowrap cursor-pointer"
              >
                {win.pinned ? '📌 ' : ''}
                {win.title}
                {win.minimized ? ' (کمینه)' : ''}
              </button>
              <button
                type="button"
                onClick={() => onClose(win.instanceId)}
                aria-label={`بستن ${win.title}`}
                className="w-5 h-5 flex items-center justify-center rounded hover:bg-slate-200 dark:hover:bg-slate-700 font-mono-tabular text-sm leading-none cursor-pointer"
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
