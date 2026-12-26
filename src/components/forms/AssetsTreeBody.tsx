import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type {
  AssetNode,
  AssetResponsibility,
  AssetStatus,
  EquipmentTypeItem,
  FormId,
  OrgRole,
  PersonnelMember,
} from '../../types/pm';

interface AssetsTreeBodyProps {
  levels: Record<string, string>;
  categories: string[];
  equipmentTypes: EquipmentTypeItem[];
  statuses: Record<string, string>;
  initialTree: AssetNode[];
  initialResponsibilities: AssetResponsibility[];
  personnel?: PersonnelMember[];
  roles?: OrgRole[];
  hidePartsDetail?: boolean;
  onRegisterSave: (fn: () => Promise<void>) => void;
  onRegisterCancel: (fn: () => void) => void;
  onOpenRelatedForm: (formId: FormId, params?: Record<string, string | number>) => void;
  onNotifySaved: (msg: string) => void;
  onNotifyError: (msg: string) => void;
  onDataMutated: () => void;
}

interface NodeDraft {
  mode: 'create' | 'edit';
  id?: number;
  parent_id: number | null;
  level: number;
  level_label: string;
  name: string;
  code: string;
  category: string;
  equipment_type: string;
  status: AssetStatus;
  manufacturer: string;
  model_no: string;
  serial_no: string;
  quantity_in_parent: number;
  unit: string;
  specs: string;
  linked_forms: string[];
  register_in_inventory: boolean;
  initial_stock: number;
  min_stock: number;
  location: string;
}

function emptyDraft(parent: AssetNode | null, levels: Record<string, string>): NodeDraft {
  const nextLevel = parent ? parent.level + 1 : 1;
  return {
    mode: 'create',
    parent_id: parent ? parent.id : null,
    level: nextLevel,
    level_label: levels[String(nextLevel)] || `سطح ${nextLevel}`,
    name: '',
    code: '',
    category: parent?.category || 'مکانیکی',
    equipment_type: parent?.equipment_type || 'تجهیز عمومی',
    status: 'operational',
    manufacturer: '',
    model_no: '',
    serial_no: '',
    quantity_in_parent: 1,
    unit: nextLevel >= 6 ? 'عدد' : 'دستگاه',
    specs: '',
    linked_forms: ['bom', 'work_orders', 'em_logs'],
    register_in_inventory: nextLevel >= 6,
    initial_stock: 2,
    min_stock: 1,
    location: 'انبار مرکزی',
  };
}

function draftFromNode(node: AssetNode): NodeDraft {
  return {
    mode: 'edit',
    id: node.id,
    parent_id: node.parent_id,
    level: node.level,
    level_label: node.level_label,
    name: node.name,
    code: node.code,
    category: node.category,
    equipment_type: node.equipment_type || 'تجهیز عمومی',
    status: node.status,
    manufacturer: node.manufacturer || '',
    model_no: node.model_no || '',
    serial_no: node.serial_no || '',
    quantity_in_parent: node.quantity_in_parent,
    unit: node.unit || 'عدد',
    specs: node.specs || '',
    linked_forms: node.linked_forms || ['bom', 'work_orders', 'em_logs'],
    register_in_inventory: false,
    initial_stock: 0,
    min_stock: 1,
    location: '',
  };
}

const STATUS_STYLE: Record<AssetStatus, string> = {
  operational: 'text-emerald-700 dark:text-emerald-400',
  maintenance_due: 'text-amber-700 dark:text-amber-400',
  breakdown: 'text-red-700 dark:text-red-400',
};

const QUICK_TASK_PRESETS = [
  'مدیرعامل',
  'مدیر تولید',
  'مدیر فنی',
  'سرپرست بخش',
  'مسئول مکانیک',
  'مسئول برق',
  'اپراتور بهره‌برداری',
  'کنترل کیفی (QC)',
];

export function AssetsTreeBody({
  levels,
  categories,
  equipmentTypes: initialEqTypes,
  statuses,
  initialTree,
  initialResponsibilities,
  personnel: initialPersonnel = [],
  roles: initialRoles = [],
  hidePartsDetail = false,
  onRegisterSave,
  onRegisterCancel,
  onOpenRelatedForm,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
}: AssetsTreeBodyProps) {
  const [tree, setTree] = useState<AssetNode[]>(initialTree);
  const [eqTypes, setEqTypes] = useState<EquipmentTypeItem[]>(initialEqTypes);
  const [newEqTypeName, setNewEqTypeName] = useState('');
  const [personnelList, setPersonnelList] = useState<PersonnelMember[]>(initialPersonnel);
  const [rolesList, setRolesList] = useState<OrgRole[]>(initialRoles);
  const [nodeResponsibilities, setNodeResponsibilities] = useState<AssetResponsibility[]>(() =>
    initialTree[0] ? initialResponsibilities.filter((r) => r.asset_node_id === initialTree[0].id) : [],
  );
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [selectedNode, setSelectedNode] = useState<AssetNode | null>(initialTree[0] ?? null);
  const [draft, setDraft] = useState<NodeDraft>(() =>
    initialTree[0] ? draftFromNode(initialTree[0]) : emptyDraft(null, levels),
  );
  const [searchText, setSearchText] = useState('');

  // Inline multi-discipline responsibility linker
  const [linkPersonId, setLinkPersonId] = useState<string>(
    initialPersonnel[0] ? String(initialPersonnel[0].id) : '',
  );
  const [linkTitle, setLinkTitle] = useState('اپراتور بهره‌برداری');
  const [linkNotes, setLinkNotes] = useState('');
  const [linkingBusy, setLinkingBusy] = useState(false);

  useEffect(() => {
    const initExp: Record<number, boolean> = {};
    const walk = (nodes: AssetNode[]) => {
      for (const n of nodes) {
        if (n.level <= 4) initExp[n.id] = true;
        if (n.children) walk(n.children);
      }
    };
    walk(initialTree);
    setExpanded(initExp);
  }, [initialTree]);

  useEffect(() => {
    if (personnelList.length === 0) {
      void api
        .listPersonnel()
        .then((res) => {
          setPersonnelList(res.items);
          if (res.items.length > 0 && !linkPersonId) {
            setLinkPersonId(String(res.items[0].id));
          }
        })
        .catch(() => {
          // ignore
        });
    }
  }, [personnelList.length, linkPersonId]);

  const loadNodeResponsibilities = async (assetId: number) => {
    try {
      const res = await api.listResponsibilities(assetId, true);
      setNodeResponsibilities(res.items);
    } catch {
      // Fallback gracefully
    }
  };

  useEffect(() => {
    if (selectedNode) {
      void loadNodeResponsibilities(selectedNode.id);
    } else {
      setNodeResponsibilities([]);
    }
  }, [selectedNode?.id]);

  const reloadTree = async (selectId?: number) => {
    const [res, eqRes] = await Promise.all([api.getAssetsTree(), api.listEquipmentTypes()]);
    setTree(res.tree);
    setEqTypes(eqRes.items);
    const targetId = selectId ?? selectedNode?.id;
    if (targetId) {
      const found = res.flat.find((n) => n.id === targetId);
      if (found) {
        setSelectedNode(found);
        setDraft(draftFromNode(found));
        await loadNodeResponsibilities(found.id);
        return;
      }
    }
    const fallback = res.tree[0] ?? null;
    setSelectedNode(fallback);
    setDraft(fallback ? draftFromNode(fallback) : emptyDraft(null, levels));
    if (fallback) await loadNodeResponsibilities(fallback.id);
  };

  useEffect(() => {
    onRegisterSave(async () => {
      if (!draft.name.trim()) {
        onNotifyError('نام گره دارایی نمی‌تواند خالی باشد.');
        return;
      }
      if (draft.mode === 'create') {
        const res = await api.createAssetNode({
          parent_id: draft.parent_id,
          level: draft.level,
          level_label: draft.level_label,
          name: draft.name,
          code: draft.code,
          category: draft.category,
          equipment_type: draft.equipment_type,
          status: draft.status,
          manufacturer: draft.manufacturer,
          model_no: draft.model_no,
          serial_no: draft.serial_no,
          quantity_in_parent: draft.quantity_in_parent,
          unit: draft.unit,
          specs: draft.specs,
          linked_forms: draft.linked_forms,
          register_in_inventory: draft.register_in_inventory,
          initial_stock: draft.initial_stock,
          min_stock: draft.min_stock,
          location: draft.location,
        });
        if (draft.parent_id) {
          setExpanded((prev) => ({ ...prev, [draft.parent_id!]: true }));
        }
        await reloadTree(res.node.id);
        onDataMutated();
        onNotifySaved(`گره «${res.node.name}» با کد ${res.node.code} در درخت دارایی‌ها ثبت شد.`);
      } else if (draft.id) {
        const res = await api.updateAssetNode(draft.id, {
          name: draft.name,
          code: draft.code,
          level_label: draft.level_label,
          category: draft.category,
          equipment_type: draft.equipment_type,
          status: draft.status,
          manufacturer: draft.manufacturer,
          model_no: draft.model_no,
          serial_no: draft.serial_no,
          quantity_in_parent: draft.quantity_in_parent,
          unit: draft.unit,
          specs: draft.specs,
          linked_forms: draft.linked_forms,
        });
        await reloadTree(res.node.id);
        onDataMutated();
        onNotifySaved(`تغییرات گره «${res.node.name}» ذخیره شد.`);
      }
    });

    onRegisterCancel(() => {
      if (selectedNode) {
        setDraft(draftFromNode(selectedNode));
      } else {
        setDraft(emptyDraft(null, levels));
      }
      onNotifySaved('تغییرات ذخیره‌نشده بازنشانی شد.');
    });
  }, [draft, selectedNode, levels, onRegisterSave, onRegisterCancel, onNotifySaved, onNotifyError, onDataMutated]);

  const handleAddEquipmentType = async () => {
    if (!newEqTypeName.trim()) return;
    const res = await api.addEquipmentType(newEqTypeName.trim());
    const listRes = await api.listEquipmentTypes();
    setEqTypes(listRes.items);
    setDraft((prev) => ({ ...prev, equipment_type: res.item.name }));
    setNewEqTypeName('');
    onNotifySaved(`دسته‌بندی تجهیز «${res.item.name}» اضافه شد.`);
  };

  const handleDeleteNode = async (node: AssetNode) => {
    await api.deleteAssetNode(node.id);
    const res = await api.getAssetsTree();
    setTree(res.tree);
    const fallback = res.tree[0] ?? null;
    setSelectedNode(fallback);
    setDraft(fallback ? draftFromNode(fallback) : emptyDraft(null, levels));
    if (fallback) await loadNodeResponsibilities(fallback.id);
    else setNodeResponsibilities([]);
    onDataMutated();
    onNotifySaved(`گره «${node.name}» و زیرمجموعه‌های آن حذف شد.`);
  };

  const handleAddInlineResponsibility = async () => {
    if (!selectedNode) return;
    if (!linkPersonId) {
      onNotifyError('لطفاً یک پرسنل را برای اتصال انتخاب کنید.');
      return;
    }
    if (!linkTitle.trim()) {
      onNotifyError('عنوان مسئولیت (مثلاً اپراتور، مکانیک، برق، مدیر) را وارد کنید.');
      return;
    }
    setLinkingBusy(true);
    try {
      await api.addResponsibility({
        asset_node_id: selectedNode.id,
        personnel_id: Number(linkPersonId),
        responsibility_title: linkTitle.trim(),
        notes: linkNotes.trim(),
      });
      setLinkNotes('');
      await loadNodeResponsibilities(selectedNode.id);
      onDataMutated();
      onNotifySaved(`مسئولیت «${linkTitle.trim()}» به گره «${selectedNode.name}» متصل شد و به زیرمجموعه‌ها نیز به ارث می‌رسد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در اتصال مسئول به دارایی');
    } finally {
      setLinkingBusy(false);
    }
  };

  const handleRemoveResponsibility = async (respId: number) => {
    if (!selectedNode) return;
    try {
      await api.deleteResponsibility(respId);
      await loadNodeResponsibilities(selectedNode.id);
      onDataMutated();
      onNotifySaved('اتصال مسئولیت حذف شد.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در حذف مسئولیت');
    }
  };

  const toggleLinkedForm = (formKey: string) => {
    setDraft((prev) => {
      const exists = prev.linked_forms.includes(formKey);
      return {
        ...prev,
        linked_forms: exists
          ? prev.linked_forms.filter((f) => f !== formKey)
          : [...prev.linked_forms, formKey],
      };
    });
  };

  const matchesSearch = (node: AssetNode): boolean => {
    if (!searchText.trim()) return true;
    const q = searchText.trim().toLowerCase();
    const selfMatch =
      node.name.toLowerCase().includes(q) ||
      node.code.toLowerCase().includes(q) ||
      node.category.toLowerCase().includes(q) ||
      (node.equipment_type || '').toLowerCase().includes(q);
    if (selfMatch) return true;
    return (node.children ?? []).some(matchesSearch);
  };

  const renderTreeNodes = (nodes: AssetNode[], depth = 0) => {
    return nodes.filter(matchesSearch).map((node) => {
      const hasChildren = (node.children?.length ?? 0) > 0;
      const isOpen = !!expanded[node.id] || searchText.trim().length > 0;
      const isSelected = selectedNode?.id === node.id && draft.mode === 'edit';

      return (
        <div key={node.id}>
          <div
            style={{ paddingRight: `${depth * 16 + 8}px` }}
            className={`flex items-center justify-between gap-2 py-1.5 px-2 rounded-lg text-xs transition-colors ${
              isSelected
                ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-900 dark:text-blue-100'
                : 'hover:bg-slate-100 dark:hover:bg-slate-800/70 text-slate-800 dark:text-slate-200'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {hasChildren ? (
                <button
                  type="button"
                  onClick={() => setExpanded((prev) => ({ ...prev, [node.id]: !isOpen }))}
                  className="w-5 h-5 flex items-center justify-center rounded border border-slate-200 dark:border-slate-700 text-[11px] font-mono-tabular shrink-0 cursor-pointer"
                  aria-label="باز یا بسته کردن زیرمجموعه"
                >
                  {isOpen ? '−' : '+'}
                </button>
              ) : (
                <span className="w-5 h-5 flex items-center justify-center text-slate-400 shrink-0">•</span>
              )}

              <button
                type="button"
                onClick={() => {
                  setSelectedNode(node);
                  setDraft(draftFromNode(node));
                }}
                className="min-w-0 flex-1 text-right truncate cursor-pointer"
              >
                <span className="font-medium">{node.name}</span>
                <span className="text-slate-400 dark:text-slate-500 mx-1.5">·</span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {node.equipment_type || node.level_label} / {node.category}
                </span>
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className={`text-[11px] font-medium ${STATUS_STYLE[node.status]}`}>
                {statuses[node.status] ?? node.status}
              </span>
              <span className="text-[11px] font-mono-tabular text-slate-400 dark:text-slate-500 hidden sm:inline">
                {node.code}
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedNode(node);
                  setDraft(emptyDraft(node, levels));
                  setExpanded((prev) => ({ ...prev, [node.id]: true }));
                }}
                title="افزودن زیرمجموعه جدید"
                className="px-2 py-0.5 text-[11px] rounded border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
              >
                + زیرمجموعه
              </button>
            </div>
          </div>

          {hasChildren && isOpen && <div>{renderTreeNodes(node.children!, depth + 1)}</div>}
        </div>
      );
    });
  };

  const directResponsibilities = nodeResponsibilities.filter((r) => !r.is_inherited);
  const inheritedResponsibilities = nodeResponsibilities.filter((r) => r.is_inherited);
  const rolePresetTitles = Array.from(
    new Set([...QUICK_TASK_PRESETS, ...rolesList.map((r) => r.title)]),
  );

  return (
    <div className="space-y-4">
      {hidePartsDetail && (
        <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/25 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
          دسترسی شما در سطح تجهیزات است؛ نمایش ریزقطعات انبار و سطوح قطعه برای نقش اپراتور محدود شده است.
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Interactive Unlimited-Depth Hierarchy Tree */}
        <div className="lg:col-span-6 flex flex-col border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="جستجو در درخت کارخانه، بخش، دستگاه، تجهیز یا کد..."
              className="flex-1 min-w-[180px] px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
            />
            <button
              type="button"
              onClick={() => {
                setSelectedNode(null);
                setDraft(emptyDraft(null, levels));
              }}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 whitespace-nowrap cursor-pointer"
            >
              + افزودن ریشه / بخش اصلی جدید
            </button>
          </div>

          <div className="p-2.5 max-h-[540px] overflow-y-auto space-y-0.5 bg-white dark:bg-slate-900">
            {tree.length > 0 ? (
              renderTreeNodes(tree)
            ) : (
              <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                هیچ دارایی ثبت نشده است. با دکمه «+ افزودن ریشه / بخش اصلی جدید» اولین ساختار را بسازید.
              </div>
            )}
          </div>

          <div className="px-3 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-[11px] text-slate-500 dark:text-slate-400">
            ساختار درختی نامحدود دارایی‌ها (امکان ایجاد ریشه جدید و زیرمجموعه با نام دلخواه در تمام سطوح)
          </div>
        </div>

        {/* Node Editor + Equipment Type Categorization + Multi-Discipline Cascading Responsibilities */}
        <div className="lg:col-span-6 space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-4 bg-white dark:bg-slate-900">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {draft.mode === 'create'
                    ? `افزودن گره جدید (${draft.level_label})`
                    : `ویرایش: ${selectedNode?.name ?? ''}`}
                </h3>
                {draft.mode === 'create' && selectedNode && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    زیرمجموعه والد: {selectedNode.name} ({selectedNode.code})
                  </p>
                )}
              </div>

              {draft.mode === 'edit' && selectedNode && (
                <button
                  type="button"
                  onClick={() => void handleDeleteNode(selectedNode)}
                  className="px-3 py-1 text-xs font-medium rounded-lg border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 cursor-pointer"
                >
                  حذف گره
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300 font-medium">نام گره / بخش / دارایی *</span>
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="نام دلخواه بخش، دستگاه، تجهیز یا قطعه"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300 font-medium">کد فنی یکتا</span>
                <input
                  type="text"
                  value={draft.code}
                  onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                  placeholder="تولید خودکار در صورت خالی بودن"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono-tabular"
                />
              </label>

              {/* Equipment Type Categorization */}
              <div className="sm:col-span-2 space-y-1.5">
                <span className="text-slate-600 dark:text-slate-300 font-medium">
                  دسته‌بندی نوع تجهیز (موتور، کنتاکتور، تابلو برق، گیربکس و...)
                </span>
                <div className="flex flex-wrap gap-2">
                  <select
                    value={draft.equipment_type}
                    onChange={(e) => setDraft({ ...draft, equipment_type: e.target.value })}
                    className="flex-1 min-w-[160px] px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    {eqTypes.map((et) => (
                      <option key={et.id} value={et.name}>
                        {et.name}
                      </option>
                    ))}
                  </select>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={newEqTypeName}
                      onChange={(e) => setNewEqTypeName(e.target.value)}
                      placeholder="افزودن نوع تجهیز جدید..."
                      className="w-40 px-2.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAddEquipmentType()}
                      className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 whitespace-nowrap cursor-pointer"
                    >
                      + افزودن نوع
                    </button>
                  </div>
                </div>
              </div>

              {/* Non-editable Read-only Label for Level/Position */}
              <div className="space-y-1">
                <span className="text-slate-600 dark:text-slate-300 font-medium">عنوان جایگاه / سطح (خودکار)</span>
                <div className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 select-none">
                  سطح <span className="font-mono-tabular font-semibold">{draft.level}</span> — {draft.level_label}
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300 font-medium">حوزه فنی</span>
                <select
                  value={draft.category}
                  onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  {categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300 font-medium">وضعیت عملیاتی</span>
                <select
                  value={draft.status}
                  onChange={(e) => setDraft({ ...draft, status: e.target.value as AssetStatus })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  {Object.entries(statuses).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-slate-600 dark:text-slate-300 font-medium">تعداد در والد</span>
                  <input
                    type="number"
                    min={0.01}
                    step="any"
                    value={draft.quantity_in_parent}
                    onChange={(e) => setDraft({ ...draft, quantity_in_parent: Number(e.target.value) || 1 })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono-tabular"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-slate-600 dark:text-slate-300 font-medium">واحد</span>
                  <input
                    type="text"
                    value={draft.unit}
                    onChange={(e) => setDraft({ ...draft, unit: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300 font-medium">سازنده / برند</span>
                <input
                  type="text"
                  value={draft.manufacturer}
                  onChange={(e) => setDraft({ ...draft, manufacturer: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300 font-medium">مدل / پارت‌نامبر</span>
                <input
                  type="text"
                  value={draft.model_no}
                  onChange={(e) => setDraft({ ...draft, model_no: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono-tabular"
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-600 dark:text-slate-300 font-medium">مشخصات فنی و توضیحات</span>
              <textarea
                rows={2}
                value={draft.specs}
                onChange={(e) => setDraft({ ...draft, specs: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </label>

            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
              <div className="font-medium text-slate-700 dark:text-slate-200">فرم‌های مرتبط با این گره:</div>
              <div className="flex flex-wrap gap-3">
                {[
                  { key: 'bom', label: 'استخراج BOM' },
                  { key: 'work_orders', label: 'دستور کار و PM' },
                  { key: 'spare_parts', label: 'انبار قطعات یدکی' },
                  { key: 'em_logs', label: 'ثبت خرابی اضطراری' },
                ].map((item) => (
                  <label key={item.key} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.linked_forms.includes(item.key)}
                      onChange={() => toggleLinkedForm(item.key)}
                      className="rounded border-slate-300 dark:border-slate-700"
                    />
                    <span className="text-slate-600 dark:text-slate-300">{item.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {draft.mode === 'create' && !hidePartsDetail && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <label className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.register_in_inventory}
                    onChange={(e) => setDraft({ ...draft, register_in_inventory: e.target.checked })}
                  />
                  <span>ثبت خودکار قطعه / قلم در انبار قطعات یدکی</span>
                </label>
                {draft.register_in_inventory && (
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="number"
                      value={draft.initial_stock}
                      onChange={(e) => setDraft({ ...draft, initial_stock: Number(e.target.value) })}
                      placeholder="موجودی اولیه"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                    />
                    <input
                      type="number"
                      value={draft.min_stock}
                      onChange={(e) => setDraft({ ...draft, min_stock: Number(e.target.value) })}
                      placeholder="حداقل مجاز"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                    />
                    <input
                      type="text"
                      value={draft.location}
                      onChange={(e) => setDraft({ ...draft, location: e.target.value })}
                      placeholder="موقعیت انبار"
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                )}
              </div>
            )}

            {/* Multi-Discipline Responsibilities (Direct + Inherited from Ancestors) */}
            {selectedNode && draft.mode === 'edit' && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    مسئولین متصل به این گره ({nodeResponsibilities.length} مورد — مستقیم و ارث‌بری)
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpenRelatedForm('personnel_org')}
                    className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    مدیریت ساختار سازمانی و پرسنل
                  </button>
                </div>

                {/* Direct Responsibilities */}
                {directResponsibilities.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      مسئولین مستقیم این گره (به تمام زیرمجموعه‌ها نیز به ارث می‌رسند):
                    </div>
                    {directResponsibilities.map((r) => (
                      <div
                        key={`direct-${r.id}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900 dark:text-slate-100">{r.full_name}</span>
                          <span className="text-slate-500 dark:text-slate-400 mx-1">
                            ({r.role_title || '—'}
                            {r.org_unit_name ? ` · ${r.org_unit_name}` : ''})
                          </span>
                          — <span className="font-medium text-blue-700 dark:text-blue-400">{r.responsibility_title}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleRemoveResponsibility(r.id)}
                          className="text-red-700 dark:text-red-400 hover:underline shrink-0 cursor-pointer"
                        >
                          حذف
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Cascading Inherited Responsibilities */}
                {inheritedResponsibilities.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      مسئولیت‌های ارث‌بری خودکار از سطوح بالادستی (کارخانه / بخش / والد):
                    </div>
                    {inheritedResponsibilities.map((r, idx) => (
                      <div
                        key={`inh-${r.id}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-dashed border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300"
                      >
                        <div>
                          <span className="font-medium text-slate-800 dark:text-slate-100">{r.full_name}</span>{' '}
                          <span className="text-slate-400">({r.role_title || '—'})</span> —{' '}
                          <span className="font-medium">{r.responsibility_title}</span>
                        </div>
                        <span className="text-[11px] text-emerald-700 dark:text-emerald-400">
                          ارث‌بری از: {r.inherited_from_name} ({r.inherited_from_level_label})
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {nodeResponsibilities.length === 0 && (
                  <div className="text-slate-400">هنوز مسئولی برای این گره یا والدهای آن تعریف نشده است.</div>
                )}

                {/* Quick Multi-Discipline Linker inside Assets Form */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-2">
                  <div className="font-medium text-slate-700 dark:text-slate-200">
                    اتصال سریع مسئول جدید به «{selectedNode.name}» (اپراتور، مکانیک، برق، کنترل کیفی، مدیریت):
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {rolePresetTitles.slice(0, 8).map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setLinkTitle(preset)}
                        className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                          linkTitle === preset
                            ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      value={linkPersonId}
                      onChange={(e) => setLinkPersonId(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="">انتخاب فرد از پرسنل...</option>
                      {personnelList.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.full_name} · {p.role_title || 'بدون سمت'}
                          {p.org_unit_name ? ` (${p.org_unit_name})` : ''}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={linkTitle}
                      onChange={(e) => setLinkTitle(e.target.value)}
                      placeholder="عنوان مسئولیت روی این گره..."
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={linkNotes}
                      onChange={(e) => setLinkNotes(e.target.value)}
                      placeholder="توضیحات اختیاری..."
                      className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                    />
                    <button
                      type="button"
                      disabled={linkingBusy}
                      onClick={() => void handleAddInlineResponsibility()}
                      className="px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-medium whitespace-nowrap cursor-pointer disabled:opacity-60"
                    >
                      {linkingBusy ? 'در حال اتصال...' : '+ اتصال مسئول به این گره'}
                    </button>
                  </div>
                </div>

                <div className="pt-1 flex flex-wrap items-center gap-2">
                  <span className="text-slate-500 dark:text-slate-400 ml-1">عملیات مرتبط:</span>
                  <button
                    type="button"
                    onClick={() => onOpenRelatedForm('bom_extractor', { anchor_id: selectedNode.id })}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    مشاهده BOM این شاخه
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenRelatedForm('work_orders', { asset_node_id: selectedNode.id })}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    صدور دستور کار
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenRelatedForm('em_logs', { asset_node_id: selectedNode.id })}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    ثبت توقف اضطراری
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
