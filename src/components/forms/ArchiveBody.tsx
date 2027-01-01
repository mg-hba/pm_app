import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';
import { DEFAULT_PREFS, formatDigits, type UserLocalePrefs } from '../../i18n';
import type {
  ArchiveCategorySummary,
  ArchiveRecordItem,
  DocumentEditHistoryEntry,
  PersonnelMember,
} from '../../types/pm';
import { JalaliDatePicker } from '../JalaliDatePicker';

interface ArchiveBodyProps {
  initialItems: ArchiveRecordItem[];
  initialCategories: ArchiveCategorySummary[];
  initialCategory?: string;
  currentUser: PersonnelMember | null;
  prefs?: UserLocalePrefs;
  onNotifyError: (msg: string) => void;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onCloseSelf: () => void;
}

const ACTION_FILTER_OPTIONS = [
  { key: 'all', label: 'همه عملیات' },
  { key: 'closed_archived', label: 'تایید نهایی و بایگانی' },
  { key: 'created', label: 'ثبت اولیه' },
  { key: 'edited', label: 'ویرایش اطلاعات' },
  { key: 'progress_updated', label: 'ثبت پیشرفت کار' },
  { key: 'closure_submitted', label: 'ارسال برای تایید بستن' },
  { key: 'closure_approved', label: 'تایید مرحله بستن' },
  { key: 'closure_rejected', label: 'عودت مرحله بستن' },
  { key: 'delivered', label: 'تحویل از انبار' },
  { key: 'received', label: 'دریافت کالا به انبار' },
  { key: 'reviewed', label: 'بررسی و تایید/رد' },
  { key: 'stock_doc', label: 'سند انبار' },
  { key: 'audit', label: 'انبارگردانی' },
];

export function ArchiveBody({
  initialItems,
  initialCategories,
  initialCategory = 'all',
  prefs = DEFAULT_PREFS,
  onNotifyError,
  onRegisterSave,
  onRegisterCancel,
  onCloseSelf,
}: ArchiveBodyProps) {
  const [items, setItems] = useState<ArchiveRecordItem[]>(initialItems);
  const [categories, setCategories] = useState<ArchiveCategorySummary[]>(initialCategories);
  const [selectedCategory, setSelectedCategory] = useState<string>(initialCategory || 'all');
  const [actionType, setActionType] = useState<string>('all');
  const [search, setSearch] = useState<string>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [loading, setLoading] = useState(false);

  const [selectedRecord, setSelectedRecord] = useState<ArchiveRecordItem | null>(null);
  const [editHistory, setEditHistory] = useState<DocumentEditHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const d = (val: string | number | null | undefined) => formatDigits(val, prefs.digits);

  const loadArchive = useCallback(
    async (overrides?: {
      category?: string;
      action_type?: string;
      search?: string;
      date_from?: string;
      date_to?: string;
    }) => {
      setLoading(true);
      try {
        const res = await api.getArchiveRecords({
          category: overrides?.category ?? selectedCategory,
          action_type: overrides?.action_type ?? actionType,
          search: overrides?.search ?? search,
          date_from: overrides?.date_from ?? dateFrom,
          date_to: overrides?.date_to ?? dateTo,
          limit: 250,
        });
        setItems(res.items);
        setCategories(res.categories);
      } catch (err) {
        onNotifyError(err instanceof Error ? err.message : 'خطا در بارگذاری بایگانی');
      } finally {
        setLoading(false);
      }
    },
    [selectedCategory, actionType, search, dateFrom, dateTo, onNotifyError],
  );

  useEffect(() => {
    onRegisterSave(async () => {
      await loadArchive();
    });
    onRegisterCancel(() => {
      onCloseSelf();
    });
  }, [onRegisterSave, onRegisterCancel, onCloseSelf, loadArchive]);

  const openDetails = async (rec: ArchiveRecordItem) => {
    setSelectedRecord(rec);
    setEditHistory([]);
    if ((rec.entity_type === 'work_order' || rec.entity_type === 'em_log') && rec.entity_id) {
      setHistoryLoading(true);
      try {
        const res = await api.getEditHistory(rec.entity_type, rec.entity_id);
        setEditHistory(res.items);
      } catch {
        setEditHistory([]);
      } finally {
        setHistoryLoading(false);
      }
    }
  };

  const totalCount = categories.reduce((acc, c) => acc + c.count, 0);

  return (
    <div className="space-y-4">
      {/* Brief one-line functional guide */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-300">
        این بخش اسناد بسته‌شده و سوابق عملیات بخش‌های مجاز شما را نمایش می‌دهد؛ دسته‌بندی‌ها به‌صورت خودکار با واحد و دسترسی شما منطبق هستند.
      </div>

      {/* Category Filter Strip */}
      <div className="flex flex-wrap items-center gap-1.5 pb-1">
        <button
          type="button"
          onClick={() => {
            setSelectedCategory('all');
            void loadArchive({ category: 'all' });
          }}
          className={`px-3 py-1.5 text-xs font-semibold rounded-lg border cursor-pointer transition-colors ${
            selectedCategory === 'all'
              ? 'bg-blue-700 text-white border-blue-700 dark:bg-blue-600 dark:border-blue-600'
              : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          همه ({d(totalCount)})
        </button>
        {categories.map((cat) => (
          <button
            key={cat.key}
            type="button"
            onClick={() => {
              setSelectedCategory(cat.key);
              void loadArchive({ category: cat.key });
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer transition-colors ${
              selectedCategory === cat.key
                ? 'bg-blue-700 text-white border-blue-700 dark:bg-blue-600 dark:border-blue-600'
                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {cat.label} ({d(cat.count)})
          </button>
        ))}
      </div>

      {/* Search & Date Filters */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
        <div className="md:col-span-4">
          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
            جستجو (شماره سند، عنوان، تجهیز، قطعه، کاربر)
          </label>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void loadArchive();
            }}
            placeholder="جستجو در اسناد بایگانی..."
            className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>

        <div className="md:col-span-2">
          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">نوع رویداد</label>
          <select
            value={actionType}
            onChange={(e) => {
              const v = e.target.value;
              setActionType(v);
              void loadArchive({ action_type: v });
            }}
            className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
          >
            {ACTION_FILTER_OPTIONS.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-2">
          <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">از تاریخ</span>
          <JalaliDatePicker
            value={dateFrom}
            onChange={setDateFrom}
            prefs={prefs}
            clearable
            showNowButton={false}
          />
        </div>

        <div className="md:col-span-2">
          <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-300 mb-1">تا تاریخ</span>
          <JalaliDatePicker
            value={dateTo}
            onChange={setDateTo}
            prefs={prefs}
            clearable
            showNowButton={false}
          />
        </div>

        <div className="md:col-span-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadArchive()}
            disabled={loading}
            className="flex-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white disabled:opacity-50 cursor-pointer"
          >
            {loading ? '...' : 'اعمال فیلتر'}
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedCategory('all');
              setActionType('all');
              setSearch('');
              setDateFrom('');
              setDateTo('');
              void loadArchive({ category: 'all', action_type: 'all', search: '', date_from: '', date_to: '' });
            }}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            پاک
          </button>
        </div>
      </div>

      {/* Archive Records Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 text-slate-600 dark:text-slate-300">
                <th className="py-2.5 px-3 text-right font-semibold">شماره سند</th>
                <th className="py-2.5 px-3 text-right font-semibold">دسته‌بندی</th>
                <th className="py-2.5 px-3 text-right font-semibold">شرح سند و خلاصه</th>
                <th className="py-2.5 px-3 text-right font-semibold">رویداد</th>
                <th className="py-2.5 px-3 text-right font-semibold">تجهیز / واحد</th>
                <th className="py-2.5 px-3 text-right font-semibold">ثبت‌کننده / روش ثبت</th>
                <th className="py-2.5 px-3 text-right font-semibold">تاریخ</th>
                <th className="py-2.5 px-3 text-center font-semibold">سوابق</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((rec) => (
                <tr key={rec.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap font-semibold text-blue-700 dark:text-blue-400">
                    {rec.doc_number || `#${d(rec.id)}`}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap text-slate-700 dark:text-slate-300">
                    {rec.category_label}
                  </td>
                  <td className="py-2.5 px-3 min-w-[220px]">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">{rec.title}</div>
                    {rec.summary && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                        {rec.summary}
                      </div>
                    )}
                  </td>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <span className="inline-block px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px]">
                      {rec.action_label}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                    {rec.asset_name ? (
                      <div>
                        {rec.asset_name}{' '}
                        {rec.asset_code && <span className="font-mono-tabular text-[10px] text-slate-400">({rec.asset_code})</span>}
                      </div>
                    ) : null}
                    {rec.org_unit_name && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">{rec.org_unit_name}</div>
                    )}
                    {!rec.asset_name && !rec.org_unit_name && '—'}
                  </td>
                  <td className="py-2.5 px-3">
                    <div className="font-medium text-slate-800 dark:text-slate-200">{rec.actor_name}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {rec.actor_role ? `${rec.actor_role} · ` : ''}
                      {rec.channel_label}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap text-slate-600 dark:text-slate-300">
                    {d(rec.event_date_jalali || rec.created_at_jalali || rec.created_at)}
                  </td>
                  <td className="py-2.5 px-3 text-center whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => void openDetails(rec)}
                      className="px-2.5 py-1 text-[11px] font-medium rounded-lg border border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40 cursor-pointer"
                    >
                      مشاهده جزئیات
                    </button>
                  </td>
                </tr>
              ))}
              {items.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    سابقه‌ای با فیلترهای انتخاب‌شده در محدوده دسترسی شما یافت نشد.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Record Detail & Edit History Modal */}
      {selectedRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <div className="text-xs font-mono-tabular text-blue-700 dark:text-blue-400 font-semibold">
                  {selectedRecord.doc_number || `#${d(selectedRecord.id)}`} · {selectedRecord.category_label}
                </div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                  {selectedRecord.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRecord(null)}
                className="px-2.5 py-1 text-xs rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
              >
                بستن
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs bg-slate-50 dark:bg-slate-950 p-3 rounded-lg border border-slate-200 dark:border-slate-800">
              <div><span className="text-slate-500">نوع رویداد:</span> {selectedRecord.action_label}</div>
              <div><span className="text-slate-500">تاریخ ثبت:</span> {d(selectedRecord.event_date_jalali || selectedRecord.created_at_jalali)}</div>
              <div><span className="text-slate-500">ثبت‌کننده:</span> {selectedRecord.actor_name} {selectedRecord.actor_role ? `(${selectedRecord.actor_role})` : ''}</div>
              <div><span className="text-slate-500">روش ثبت:</span> {selectedRecord.channel_label}</div>
              {selectedRecord.asset_name && (
                <div><span className="text-slate-500">تجهیز:</span> {selectedRecord.asset_name} ({selectedRecord.asset_code})</div>
              )}
              {selectedRecord.org_unit_name && (
                <div><span className="text-slate-500">واحد سازمانی:</span> {selectedRecord.org_unit_name}</div>
              )}
            </div>

            {selectedRecord.summary && (
              <div className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                <span className="font-semibold">شرح: </span>
                {selectedRecord.summary}
              </div>
            )}

            {(selectedRecord.entity_type === 'work_order' || selectedRecord.entity_type === 'em_log') && (
              <div className="space-y-2 border-t border-slate-200 dark:border-slate-800 pt-3">
                <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200">
                  تاریخچه ویرایش‌ها و تاییدهای این سند
                </h4>
                {historyLoading ? (
                  <div className="text-xs text-slate-400 py-3">در حال بارگذاری سابقه تغییرات...</div>
                ) : editHistory.length === 0 ? (
                  <div className="text-xs text-slate-400 py-2">تغییر ثبت‌شده‌ای برای این سند وجود ندارد.</div>
                ) : (
                  <div className="space-y-2">
                    {editHistory.map((h) => (
                      <div
                        key={h.id}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 p-2.5 text-xs space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">
                            {h.edited_by_name} {h.editor_role ? `(${h.editor_role})` : ''} · {h.channel_label}
                          </span>
                          <span className="text-[11px] font-mono-tabular text-slate-500">
                            {d(h.edited_at_jalali || h.edited_at)}
                          </span>
                        </div>
                        {h.summary && <div className="text-slate-600 dark:text-slate-300">{h.summary}</div>}
                        {h.changes.length > 0 && (
                          <div className="space-y-1 pt-1 border-t border-slate-200/70 dark:border-slate-800">
                            {h.changes.map((ch, idx) => (
                              <div key={idx} className="text-[11px] text-slate-600 dark:text-slate-300">
                                <span className="font-semibold">{ch.label}:</span>{' '}
                                <span className="line-through text-red-600 dark:text-red-400">{ch.before}</span>{' '}
                                ←{' '}
                                <span className="text-emerald-700 dark:text-emerald-400 font-medium">{ch.after}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
