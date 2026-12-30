import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { canUserDo } from '../../i18n';
import type { AssetNode, PersonnelMember, SparePart } from '../../types/pm';
import { SectionDataTools } from '../SectionDataTools';
import { TreeBrowser } from '../TreeBrowser';

interface InventoryBodyProps {
  initialParts: SparePart[];
  assetParts: AssetNode[];
  assetsTree?: AssetNode[];
  categories: string[];
  currentUser?: PersonnelMember | null;
  hidePartsDetail?: boolean;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
}

interface CatalogTreeNode {
  id: string;
  label: string;
  subLabel?: string;
  code?: string;
  part?: SparePart;
  categoryName?: string;
  children?: CatalogTreeNode[];
}

function buildAssetsTreeFromFlat(flat: AssetNode[]): AssetNode[] {
  const byId: Record<number, AssetNode> = {};
  const roots: AssetNode[] = [];
  for (const n of flat) byId[n.id] = { ...n, children: [] };
  for (const n of flat) {
    if (n.parent_id && byId[n.parent_id]) byId[n.parent_id].children!.push(byId[n.id]);
    else roots.push(byId[n.id]);
  }
  return roots;
}

export function InventoryBody({
  initialParts,
  assetParts,
  assetsTree: propAssetsTree,
  categories: initialCategories,
  currentUser = null,
  hidePartsDetail = false,
  onRegisterSave,
  onRegisterCancel,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
}: InventoryBodyProps) {
  const resolvedAssetsTree = useMemo(
    () => (propAssetsTree && propAssetsTree.length > 0 ? propAssetsTree : buildAssetsTreeFromFlat(assetParts)),
    [propAssetsTree, assetParts],
  );

  const canCreate = !currentUser || canUserDo(currentUser, 'spare_parts', 'create');
  const canEdit = !currentUser || canUserDo(currentUser, 'spare_parts', 'edit');
  const canDelete = !currentUser || canUserDo(currentUser, 'spare_parts', 'delete');

  const [parts, setParts] = useState<SparePart[]>(initialParts);
  const [categoriesList, setCategoriesList] = useState<string[]>(initialCategories);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedCatalogCategory, setSelectedCatalogCategory] = useState<string | null>(null);

  const [editId, setEditId] = useState<number | null>(null);
  const [partCode, setPartCode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState(initialCategories[0] ?? 'مکانیکی');
  const [assetNodeId, setAssetNodeId] = useState<number | null>(null);
  const [quantity, setQuantity] = useState<number>(1);
  const [minStock, setMinStock] = useState<number>(2);
  const [unit, setUnit] = useState('عدد');
  const [location, setLocation] = useState('');
  const [notes, setNotes] = useState('');

  const showEditor = editId ? canEdit : canCreate;

  const reload = async () => {
    const [invRes, catRes] = await Promise.all([
      api.listInventory(lowStockOnly, search),
      api.listPartCategories(),
    ]);
    setParts(invRes.items);
    if (catRes.items.length > 0) {
      setCategoriesList(catRes.items.map((c) => c.name));
    }
  };

  useEffect(() => {
    void api.listInventory(lowStockOnly, search).then((res) => setParts(res.items));
  }, [lowStockOnly, search]);

  const resetForm = () => {
    setEditId(null);
    setPartCode('');
    setName('');
    setCategory(categoriesList[0] ?? 'مکانیکی');
    setAssetNodeId(null);
    setQuantity(1);
    setMinStock(2);
    setUnit('عدد');
    setLocation('');
    setNotes('');
  };

  useEffect(() => {
    onRegisterSave(async () => {
      if (editId && !canEdit) {
        onNotifyError('شما مجوز ویرایش قطعات انبار را ندارید.');
        return;
      }
      if (!editId && !canCreate) {
        onNotifyError('شما مجوز ثبت قطعه جدید در انبار را ندارید.');
        return;
      }
      if (!partCode.trim() || !name.trim()) {
        onNotifyError('کد انبار و نام قطعه الزامی هستند.');
        return;
      }
      await api.saveSparePart({
        id: editId,
        part_code: partCode,
        name,
        category,
        asset_node_id: assetNodeId,
        quantity,
        min_stock: minStock,
        unit,
        location,
        notes,
      });
      resetForm();
      await reload();
      onDataMutated();
      onNotifySaved(editId ? 'اطلاعات قطعه ویرایش شد.' : 'قطعه جدید در انبار ثبت شد.');
    });

    onRegisterCancel(() => {
      resetForm();
      onNotifySaved('فرم قطعه بازنشانی شد.');
    });
  }, [
    editId,
    canEdit,
    canCreate,
    partCode,
    name,
    category,
    assetNodeId,
    quantity,
    minStock,
    unit,
    location,
    notes,
    onRegisterSave,
    onRegisterCancel,
    onNotifySaved,
    onNotifyError,
    onDataMutated,
  ]);

  const handleAddCategory = async () => {
    if (!canCreate && !canEdit) return;
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    try {
      const res = await api.addPartCategory(trimmed);
      setCategoriesList((prev) => (prev.includes(res.item.name) ? prev : [...prev, res.item.name]));
      setCategory(res.item.name);
      setNewCategoryName('');
      onNotifySaved(`دسته‌بندی «${res.item.name}» به انبار اضافه شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در افزودن دسته‌بندی');
    }
  };

  const handleAdjust = async (id: number, delta: number) => {
    if (!canEdit) return;
    try {
      await api.adjustStock(id, delta);
      await reload();
      onDataMutated();
      onNotifySaved('موجودی انبار به‌روزرسانی شد.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در تغییر موجودی');
    }
  };

  const handleDeletePart = async (sp: SparePart) => {
    if (!canDelete) return;
    try {
      await api.deleteSparePart(sp.id);
      if (editId === sp.id) resetForm();
      await reload();
      onDataMutated();
      onNotifySaved(`قطعه «${sp.name}» حذف شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در حذف قطعه');
    }
  };

  const loadPartIntoEditor = (sp: SparePart) => {
    setEditId(sp.id);
    setPartCode(sp.part_code);
    setName(sp.name);
    setCategory(sp.category);
    setAssetNodeId(sp.asset_node_id ?? null);
    setQuantity(sp.quantity);
    setMinStock(sp.min_stock);
    setUnit(sp.unit);
    setLocation(sp.location);
    setNotes(sp.notes);
  };

  const catalogTree: CatalogTreeNode[] = useMemo(() => {
    const allCats = Array.from(new Set([...categoriesList, ...parts.map((p) => p.category)]));
    return allCats.map((cat) => {
      const catParts = parts.filter((p) => p.category === cat);
      return {
        id: `cat:${cat}`,
        label: cat,
        subLabel: `${catParts.length} قلم`,
        categoryName: cat,
        children: catParts.map((sp) => ({
          id: `part:${sp.id}`,
          label: sp.name,
          subLabel: `${sp.quantity} ${sp.unit}`,
          code: sp.part_code,
          part: sp,
        })),
      };
    });
  }, [categoriesList, parts]);

  const displayedParts = selectedCatalogCategory
    ? parts.filter((p) => p.category === selectedCatalogCategory)
    : parts;

  if (hidePartsDetail) {
    return (
      <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-6 text-xs text-amber-900 dark:text-amber-200">
        دسترسی مشاهده جزئیات و موجودی انبار قطعات یدکی برای حساب شما (سطح اپراتور) غیرفعال شده است.
      </div>
    );
  }

  return (
    <div className="space-y-4 text-xs">
      <SectionDataTools
        sectionKey="inventory"
        moduleKey="spare_parts"
        currentUser={currentUser}
        title="خروجی و ایمپورت موجودی انبار قطعات یدکی"
        onImported={() => {
          void reload();
          onDataMutated();
        }}
        onNotifySaved={onNotifySaved}
        onNotifyError={onNotifyError}
      />
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Add / Edit Spare Part + BOM TreeBrowser Picker */}
        {showEditor && (
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/40">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                {editId ? 'ویرایش قطعه یدکی' : 'ثبت قطعه جدید در انبار'}
              </h4>
              {editId && canCreate && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  + قطعه جدید
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span>کد انبار *</span>
                <input
                  type="text"
                  value={partCode}
                  onChange={(e) => setPartCode(e.target.value)}
                  placeholder="SP-1001"
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span>دسته‌بندی</span>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {categoriesList.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {(canCreate || canEdit) && (
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="افزودن دسته‌بندی دلخواه جدید..."
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
                <button
                  type="button"
                  onClick={() => void handleAddCategory()}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap cursor-pointer"
                >
                  + دسته‌بندی
                </button>
              </div>
            )}

            <label className="block space-y-1">
              <span>نام قطعه *</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>

            <TreeBrowser
              items={resolvedAssetsTree}
              selectedId={assetNodeId}
              onSelect={(node) => setAssetNodeId(node.id)}
              getLabel={(n) => n.name}
              getSubLabel={(n) => n.level_label}
              getCode={(n) => n.code}
              title="اتصال به گره درخت دارایی (BOM)"
              placeholder="جستجو و انتخاب دستگاه یا قطعه از درخت..."
              maxHeightClass="max-h-40"
              defaultExpandDepth={1}
              allowClear
              onClear={() => setAssetNodeId(null)}
            />

            <div className="grid grid-cols-3 gap-2">
              <label className="block space-y-1">
                <span>موجودی</span>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={quantity}
                  onChange={(e) => setQuantity(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span>نقطه سفارش</span>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={minStock}
                  onChange={(e) => setMinStock(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono-tabular"
                />
              </label>
              <label className="block space-y-1">
                <span>واحد</span>
                <input
                  type="text"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span>موقعیت قفسه / راهرو</span>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>

            <label className="block space-y-1">
              <span>توضیحات</span>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </label>
          </div>
        )}

        {/* Category Tree + Parts Table */}
        <div className={`${showEditor ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-3`}>
          <TreeBrowser
            items={catalogTree}
            selectedId={editId ? `part:${editId}` : selectedCatalogCategory ? `cat:${selectedCatalogCategory}` : null}
            onSelect={(node) => {
              if (node.part) {
                setSelectedCatalogCategory(node.part.category);
                if (canEdit) loadPartIntoEditor(node.part);
              } else if (node.categoryName) {
                setSelectedCatalogCategory(node.categoryName);
              }
            }}
            getLabel={(n) => n.label}
            getSubLabel={(n) => n.subLabel}
            getCode={(n) => n.code}
            title="درخت دسته‌بندی و قطعات انبار"
            placeholder="جستجو در دسته‌بندی‌ها یا قطعات..."
            maxHeightClass="max-h-40"
            defaultExpandDepth={0}
            allowClear
            onClear={() => setSelectedCatalogCategory(null)}
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجوی نام قطعه، کد یا قفسه..."
              className="flex-1 min-w-[200px] px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
            <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={lowStockOnly}
                onChange={(e) => setLowStockOnly(e.target.checked)}
              />
              <span>فقط کسری / نقطه سفارش</span>
            </label>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-3 text-right font-medium">کد / نام قطعه</th>
                  <th className="py-2.5 px-3 text-right font-medium">موقعیت / BOM</th>
                  <th className="py-2.5 px-3 text-left font-medium">موجودی / حداقل</th>
                  {(canEdit || canDelete) && (
                    <th className="py-2.5 px-3 text-center font-medium">عملیات / تغییر موجودی</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {displayedParts.map((sp) => (
                  <tr key={sp.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-3">
                      {canEdit ? (
                        <button
                          type="button"
                          onClick={() => loadPartIntoEditor(sp)}
                          className="text-right font-medium text-slate-900 dark:text-slate-100 hover:text-blue-700 cursor-pointer"
                        >
                          {sp.name}
                        </button>
                      ) : (
                        <span className="font-medium text-slate-900 dark:text-slate-100">{sp.name}</span>
                      )}
                      <div className="text-[11px] font-mono-tabular text-slate-500 dark:text-slate-400">
                        {sp.part_code} · {sp.category}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                      <div>{sp.location || '—'}</div>
                      {sp.asset_node_name && (
                        <div className="text-[11px] text-slate-400">متصل به: {sp.asset_node_name}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono-tabular whitespace-nowrap">
                      <span
                        className={
                          sp.is_low_stock
                            ? 'text-red-700 dark:text-red-400 font-semibold'
                            : 'text-emerald-700 dark:text-emerald-400 font-medium'
                        }
                      >
                        {sp.quantity} {sp.unit}
                      </span>
                      <div className="text-[11px] text-slate-400">حداقل: {sp.min_stock}</div>
                    </td>
                    {(canEdit || canDelete) && (
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleAdjust(sp.id, 1)}
                                className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-mono-tabular cursor-pointer"
                              >
                                +۱
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleAdjust(sp.id, -1)}
                                className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-mono-tabular cursor-pointer"
                              >
                                −۱
                              </button>
                            </>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => void handleDeletePart(sp)}
                              className="px-2 py-1 rounded border border-red-200 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                            >
                              حذف
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
                {displayedParts.length === 0 && (
                  <tr>
                    <td colSpan={canEdit || canDelete ? 4 : 3} className="py-8 text-center text-slate-500">
                      قطعه‌ای با این مشخصات یافت نشد.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

