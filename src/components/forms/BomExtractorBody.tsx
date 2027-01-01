import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { AssetNode, BomCascadeResponse, FormId, PersonnelMember } from '../../types/pm';
import { SectionDataTools } from '../SectionDataTools';

interface BomExtractorBodyProps {
  initialData: BomCascadeResponse;
  currentUser?: PersonnelMember | null;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onOpenRelatedForm: (formId: FormId, params?: Record<string, string | number>) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
}

interface FilterState {
  plant_id: string;
  dept_id: string;
  machine_id: string;
  component_id: string;
  equipment_id: string;
  category: string;
  equipment_type: string;
  search: string;
}

const EMPTY_FILTERS: FilterState = {
  plant_id: '',
  dept_id: '',
  machine_id: '',
  component_id: '',
  equipment_id: '',
  category: 'all',
  equipment_type: 'all',
  search: '',
};

export function BomExtractorBody({
  initialData,
  currentUser = null,
  onRegisterSave,
  onRegisterCancel,
  onOpenRelatedForm,
  onNotifySaved,
  onNotifyError,
}: BomExtractorBodyProps) {
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [data, setData] = useState<BomCascadeResponse>(initialData);
  const [loading, setLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [inspectedItem, setInspectedItem] = useState<AssetNode | null>(initialData.items[0] ?? null);

  const runFilter = async (nextFilters: FilterState) => {
    setLoading(true);
    try {
      const res = await api.filterBom({ ...nextFilters });
      setData(res);
      setInspectedItem((prev) => {
        if (prev && res.items.some((item) => item.id === prev.id)) return prev;
        return res.items[0] ?? null;
      });
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در فیلتر BOM');
    } finally {
      setLoading(false);
    }
  };

  const updateSpinner = (key: keyof FilterState, value: string) => {
    const next = { ...filters, [key]: value };
    if (key === 'plant_id') {
      next.dept_id = '';
      next.machine_id = '';
      next.component_id = '';
      next.equipment_id = '';
    } else if (key === 'dept_id') {
      next.machine_id = '';
      next.component_id = '';
      next.equipment_id = '';
    } else if (key === 'machine_id') {
      next.component_id = '';
      next.equipment_id = '';
    } else if (key === 'component_id') {
      next.equipment_id = '';
    }
    setFilters(next);
    void runFilter(next);
  };

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === data.items.length && data.items.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(data.items.map((item) => item.id));
    }
  };

  useEffect(() => {
    onRegisterSave(async () => {
      const targetAnchorId =
        Number(filters.equipment_id || filters.component_id || filters.machine_id || filters.dept_id) ||
        inspectedItem?.id ||
        data.items[0]?.id;

      if (!targetAnchorId && selectedIds.length === 0) {
        onNotifyError('حداقل یک تجهیز یا قطعه را از باکس مرورگر انتخاب کنید.');
        return;
      }

      onOpenRelatedForm('work_orders', {
        asset_node_id: targetAnchorId,
        bom_selected_count: selectedIds.length,
      });
      onNotifySaved(
        selectedIds.length > 0
          ? `${selectedIds.length} قلم انتخاب‌شده BOM به فرم دستور کار ارسال شد.`
          : 'تجهیز انتخاب‌شده به فرم دستور کار ارسال شد.',
      );
    });

    onRegisterCancel(() => {
      setFilters(EMPTY_FILTERS);
      setSelectedIds([]);
      void runFilter(EMPTY_FILTERS);
      onNotifySaved('فیلترهای BOM پاک‌سازی شدند.');
    });
  }, [filters, selectedIds, inspectedItem, data.items, onRegisterSave, onRegisterCancel, onOpenRelatedForm, onNotifySaved, onNotifyError]);

  const csvUrl = api.getBomCsvUrl({ ...filters });
  const hideParts = Boolean(data.hide_parts_detail);

  return (
    <div className="space-y-4">
      <SectionDataTools
        sectionKey="bom"
        moduleKey="bom_extractor"
        currentUser={currentUser}
        title="خروجی و ایمپورت لیست BOM و ساختار رابطه‌ای (چندشیتی)"
        onImported={() => void runFilter(filters)}
        onNotifySaved={onNotifySaved}
        onNotifyError={onNotifyError}
      />
      {hideParts && (
        <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/25 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
          دسترسی شما در سطح تجهیزات است؛ اقلام سطح قطعه (BOM ریزقطعات) برای حساب اپراتور نمایش داده نمی‌شود.
        </div>
      )}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            فیلتر آبشاری ساختار تجهیزات (انتخاب از رده بالا برای محدودسازی زیرمجموعه‌ها)
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void api.downloadFile(csvUrl, 'bom_extract.csv')}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
            >
              دانلود خروجی CSV
            </button>
            <button
              type="button"
              onClick={() => {
                setFilters(EMPTY_FILTERS);
                void runFilter(EMPTY_FILTERS);
              }}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              نمایش همه
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5 text-xs">
          <label className="space-y-1">
            <span className="text-slate-500 dark:text-slate-400">۱. کارخانه</span>
            <select
              value={filters.plant_id}
              onChange={(e) => updateSpinner('plant_id', e.target.value)}
              className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="">همه کارخانه‌ها</option>
              {data.spinners.plants.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-500 dark:text-slate-400">۲. قسمت‌ها</span>
            <select
              value={filters.dept_id}
              onChange={(e) => updateSpinner('dept_id', e.target.value)}
              className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="">همه قسمت‌ها ({data.spinners.departments.length})</option>
              {data.spinners.departments.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-500 dark:text-slate-400">۳. دستگاه‌ها</span>
            <select
              value={filters.machine_id}
              onChange={(e) => updateSpinner('machine_id', e.target.value)}
              className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="">همه دستگاه‌ها ({data.spinners.machines.length})</option>
              {data.spinners.machines.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-500 dark:text-slate-400">۴. اجزا</span>
            <select
              value={filters.component_id}
              onChange={(e) => updateSpinner('component_id', e.target.value)}
              className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="">همه اجزا ({data.spinners.components.length})</option>
              {data.spinners.components.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-500 dark:text-slate-400">۵. تجهیزات</span>
            <select
              value={filters.equipment_id}
              onChange={(e) => updateSpinner('equipment_id', e.target.value)}
              className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="">همه تجهیزات ({data.spinners.equipment.length})</option>
              {data.spinners.equipment.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-500 dark:text-slate-400">۶. نوع تجهیز</span>
            <select
              value={filters.equipment_type}
              onChange={(e) => updateSpinner('equipment_type', e.target.value)}
              className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="all">همه انواع</option>
              {(data.spinners.equipment_types ?? []).map((et) => (
                <option key={et} value={et}>
                  {et}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-slate-500 dark:text-slate-400">۷. حوزه فنی</span>
            <select
              value={filters.category}
              onChange={(e) => updateSpinner('category', e.target.value)}
              className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              <option value="all">همه حوزه‌ها</option>
              {data.spinners.categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <input
            type="text"
            value={filters.search}
            onChange={(e) => updateSpinner('search', e.target.value)}
            placeholder="جستجوی سریع نام قطعه، کد فنی یا برند سازنده..."
            className="flex-1 min-w-[220px] px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
          />
          <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            اقلام استخراج‌شده: <strong className="text-slate-900 dark:text-slate-100">{data.total_items}</strong> مورد ·
            قطعات: <strong className="text-slate-900 dark:text-slate-100">{data.parts_only_count}</strong> ·
            انتخاب‌شده: <strong className="text-blue-700 dark:text-blue-400">{selectedIds.length}</strong>
          </div>
        </div>
      </div>

      {/* Browser Box Below Spinners */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 text-xs">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              باکس مرورگر زیرمجموعه‌ها و لیست BOM (برای انتخاب کلیک یا تیک بزنید)
            </span>
            <button
              type="button"
              onClick={toggleSelectAll}
              className="text-blue-700 dark:text-blue-400 font-medium hover:underline cursor-pointer"
            >
              {selectedIds.length === data.items.length && data.items.length > 0 ? 'لغو انتخاب همه' : 'انتخاب همه'}
            </button>
          </div>

          <div className="max-h-[380px] overflow-y-auto overflow-x-auto">
            {loading ? (
              <div className="p-6 space-y-2">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-9 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                ))}
              </div>
            ) : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <th className="py-2 px-3 text-center w-9">انتخاب</th>
                    <th className="py-2 px-3 text-right font-medium">نام و مسیر درختی</th>
                    <th className="py-2 px-3 text-right font-medium">نوع / دسته</th>
                    <th className="py-2 px-3 text-left font-medium">تعداد</th>
                    <th className="py-2 px-3 text-left font-medium">موجودی انبار</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {data.items.map((item) => {
                    const checked = selectedIds.includes(item.id);
                    const isInspected = inspectedItem?.id === item.id;
                    return (
                      <tr
                        key={item.id}
                        onClick={() => setInspectedItem(item)}
                        className={`cursor-pointer transition-colors ${
                          isInspected
                            ? 'bg-blue-50/80 dark:bg-blue-950/40'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-2 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelect(item.id)}
                            aria-label={`انتخاب ${item.name}`}
                          />
                        </td>
                        <td className="py-2 px-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">
                            {item.name}{' '}
                            <span className="font-mono-tabular text-[11px] text-slate-400 dark:text-slate-500">
                              ({item.code})
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-md">
                            {item.full_path}
                          </div>
                        </td>
                        <td className="py-2 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {item.equipment_type || item.level_label} · {item.category}
                        </td>
                        <td className="py-2 px-3 text-left font-mono-tabular whitespace-nowrap">
                          {item.quantity_in_parent} {item.unit}
                        </td>
                        <td className="py-2 px-3 text-left font-mono-tabular whitespace-nowrap">
                          {item.stock_quantity !== null && item.stock_quantity !== undefined ? (
                            <span
                              className={
                                item.stock_quantity <= (item.stock_min ?? 0)
                                  ? 'text-red-700 dark:text-red-400 font-semibold'
                                  : 'text-emerald-700 dark:text-emerald-400'
                              }
                            >
                              {item.stock_quantity} {item.unit}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {data.items.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-500 dark:text-slate-400">
                        با فیلترهای انتخاب‌شده موردی یافت نشد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <div className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 text-xs">
          <div className="font-semibold text-slate-900 dark:text-slate-100 pb-2 border-b border-slate-200 dark:border-slate-800">
            مشخصات مورد انتخاب‌شده
          </div>
          {inspectedItem ? (
            <div className="space-y-2.5">
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{inspectedItem.name}</div>
                <div className="text-slate-500 dark:text-slate-400 font-mono-tabular mt-0.5">{inspectedItem.code}</div>
              </div>
              <div className="space-y-1 text-slate-600 dark:text-slate-300">
                <div>جایگاه: {inspectedItem.level_label}</div>
                <div>نوع تجهیز: {inspectedItem.equipment_type || 'تجهیز عمومی'}</div>
                <div>حوزه فنی: {inspectedItem.category}</div>
                <div>سازنده / مدل: {inspectedItem.manufacturer || '—'} / {inspectedItem.model_no || '—'}</div>
                <div className="tabular-nums">
                  ضریب مصرف در والد: {inspectedItem.quantity_in_parent} {inspectedItem.unit}
                </div>
                {inspectedItem.specs && (
                  <div className="pt-1 text-slate-500 dark:text-slate-400">{inspectedItem.specs}</div>
                )}
              </div>
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onOpenRelatedForm('assets_tree', { node_id: inspectedItem.id })}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  ویرایش در درخت دارایی
                </button>
                <button
                  type="button"
                  onClick={() => onOpenRelatedForm('work_orders', { asset_node_id: inspectedItem.id })}
                  className="px-3 py-1.5 rounded-lg bg-blue-700 text-white hover:bg-blue-800 cursor-pointer"
                >
                  صدور دستور کار
                </button>
              </div>
            </div>
          ) : (
            <div className="py-10 text-center text-slate-500 dark:text-slate-400">
              یک ردیف از باکس مرورگر انتخاب کنید.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
