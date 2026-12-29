import { useEffect, useMemo, useState } from 'react';

export interface TreeNodeBase {
  id: number | string;
  children?: unknown[];
}

interface TreeBrowserProps<T extends { id: number | string; children?: T[] }> {
  items: T[];
  selectedId: number | string | null | undefined;
  onSelect: (item: T) => void;
  getLabel: (item: T) => string;
  getSubLabel?: (item: T) => string | undefined;
  getCode?: (item: T) => string | undefined;
  getBadge?: (item: T) => { text: string; toneClass?: string } | undefined;
  title?: string;
  placeholder?: string;
  emptyText?: string;
  maxHeightClass?: string;
  defaultExpandDepth?: number;
  allowClear?: boolean;
  onClear?: () => void;
}

export function TreeBrowser<T extends { id: number | string; children?: T[] }>({
  items,
  selectedId,
  onSelect,
  getLabel,
  getSubLabel,
  getCode,
  getBadge,
  title,
  placeholder = 'جستجو در ساختار درختی...',
  emptyText = 'موردی یافت نشد.',
  maxHeightClass = 'max-h-52',
  defaultExpandDepth = 2,
  allowClear = false,
  onClear,
}: TreeBrowserProps<T>) {
  const [searchText, setSearchText] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const init: Record<string, boolean> = {};
    const walk = (nodes: T[], depth: number) => {
      for (const n of nodes) {
        if (depth < defaultExpandDepth) {
          init[String(n.id)] = true;
        }
        if (n.children && n.children.length > 0) {
          walk(n.children, depth + 1);
        }
      }
    };
    walk(items, 0);
    setExpanded(init);
  }, [items, defaultExpandDepth]);

  const selectedPath = useMemo(() => {
    if (selectedId === null || selectedId === undefined || selectedId === '') return null;
    const findPath = (nodes: T[], trail: T[]): T[] | null => {
      for (const n of nodes) {
        const nextTrail = [...trail, n];
        if (String(n.id) === String(selectedId)) return nextTrail;
        if (n.children && n.children.length > 0) {
          const found = findPath(n.children, nextTrail);
          if (found) return found;
        }
      }
      return null;
    };
    return findPath(items, []);
  }, [items, selectedId]);

  const q = searchText.trim().toLowerCase();

  const matches = (node: T): boolean => {
    if (!q) return true;
    const selfText = [getLabel(node), getSubLabel?.(node) ?? '', getCode?.(node) ?? '']
      .join(' ')
      .toLowerCase();
    if (selfText.includes(q)) return true;
    return (node.children ?? []).some(matches);
  };

  const renderNodes = (nodes: T[], depth = 0) => {
    return nodes.filter(matches).map((node) => {
      const hasChildren = (node.children?.length ?? 0) > 0;
      const key = String(node.id);
      const isOpen = !!expanded[key] || q.length > 0;
      const isSelected = selectedId !== null && selectedId !== undefined && String(selectedId) === key;
      const subLabel = getSubLabel?.(node);
      const code = getCode?.(node);
      const badge = getBadge?.(node);

      return (
        <div key={key}>
          <div
            style={{ paddingRight: `${depth * 14 + 6}px` }}
            className={`flex items-center justify-between gap-1.5 py-1 px-1.5 rounded-md text-xs transition-colors ${
              isSelected
                ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-900 dark:text-blue-100 font-semibold'
                : 'hover:bg-slate-100 dark:hover:bg-slate-800/70 text-slate-800 dark:text-slate-200'
            }`}
          >
            <div className="flex items-center gap-1 min-w-0 flex-1">
              {hasChildren ? (
                <button
                  type="button"
                  onClick={() => setExpanded((prev) => ({ ...prev, [key]: !isOpen }))}
                  className="w-4 h-4 flex items-center justify-center rounded border border-slate-200 dark:border-slate-700 text-[10px] font-mono-tabular shrink-0 cursor-pointer"
                  aria-label="باز یا بسته کردن"
                >
                  {isOpen ? '−' : '+'}
                </button>
              ) : (
                <span className="w-4 h-4 flex items-center justify-center text-slate-400 shrink-0">•</span>
              )}

              <button
                type="button"
                onClick={() => onSelect(node)}
                className="min-w-0 flex-1 text-right truncate cursor-pointer"
              >
                <span>{getLabel(node)}</span>
                {subLabel && (
                  <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 mr-1.5">
                    · {subLabel}
                  </span>
                )}
              </button>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {badge && (
                <span className={`text-[10px] ${badge.toneClass || 'text-slate-500 dark:text-slate-400'}`}>
                  {badge.text}
                </span>
              )}
              {code && (
                <span className="text-[10px] font-mono-tabular text-slate-400 dark:text-slate-500 hidden sm:inline">
                  {code}
                </span>
              )}
            </div>
          </div>

          {hasChildren && isOpen && <div>{renderNodes(node.children!, depth + 1)}</div>}
        </div>
      );
    });
  };

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
      <div className="p-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          {title && <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">{title}</span>}
          {allowClear && selectedPath && onClear && (
            <button
              type="button"
              onClick={onClear}
              className="text-[11px] text-slate-500 hover:text-red-600 cursor-pointer"
            >
              حذف انتخاب
            </button>
          )}
        </div>
        {selectedPath && (
          <div className="text-[11px] text-blue-800 dark:text-blue-300 truncate">
            انتخاب‌شده: {selectedPath.map((n) => getLabel(n)).join(' ← ')}
          </div>
        )}
        <input
          type="text"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder={placeholder}
          className="w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
        />
      </div>

      <div className={`p-1.5 ${maxHeightClass} overflow-y-auto space-y-0.5`}>
        {items.length > 0 ? (
          renderNodes(items)
        ) : (
          <div className="py-6 text-center text-[11px] text-slate-400">{emptyText}</div>
        )}
      </div>
    </div>
  );
}
