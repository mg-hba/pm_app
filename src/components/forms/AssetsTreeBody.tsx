import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { api } from '../../api/client';
import { canUserDo, DEFAULT_PREFS, type UserLocalePrefs } from '../../i18n';
import type {
  AssetLevelDefinition,
  AssetNode,
  AssetResponsibility,
  AssetStatus,
  AttachmentItem,
  CustomFieldDefinition,
  EquipmentTypeItem,
  FormId,
  OrgRole,
  PersonnelMember,
} from '../../types/pm';
import { JalaliDatePicker } from '../JalaliDatePicker';
import { SectionDataTools } from '../SectionDataTools';

const RESPONSIBILITY_ROLES: Array<{ key: string; label: string }> = [
  { key: 'primary', label: 'مسئول اصلی' },
  { key: 'backup', label: 'پشتیبانی / جانشین' },
  { key: 'inspector', label: 'بازرس / کنترل کیفی' },
  { key: 'operator', label: 'اپراتور بهره‌برداری' },
  { key: 'technical', label: 'مسئول فنی / تعمیرات' },
];

function roleLabelFromKey(key?: string): string {
  const found = RESPONSIBILITY_ROLES.find((r) => r.key === key);
  return found ? found.label : key || 'اپراتور بهره‌برداری';
}

function flattenAssetTree(nodes: AssetNode[]): AssetNode[] {
  const out: AssetNode[] = [];
  const walk = (list: AssetNode[]) => {
    for (const n of list) {
      out.push(n);
      if (n.children && n.children.length > 0) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

function collectSubtreeIds(node: AssetNode): number[] {
  const ids: number[] = [node.id];
  for (const child of node.children ?? []) {
    ids.push(...collectSubtreeIds(child));
  }
  return ids;
}

interface AssetsTreeBodyProps {
  levels: AssetLevelDefinition[] | Record<string, string>;
  categories: string[];
  equipmentTypes: EquipmentTypeItem[];
  statuses: Record<string, string>;
  initialTree: AssetNode[];
  initialResponsibilities: AssetResponsibility[];
  initialAttachments?: AttachmentItem[];
  customFields?: CustomFieldDefinition[];
  personnel?: PersonnelMember[];
  roles?: OrgRole[];
  currentUser?: PersonnelMember | null;
  prefs?: UserLocalePrefs;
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
  custom_fields: Record<string, string>;
  register_in_inventory: boolean;
  initial_stock: number;
  min_stock: number;
  location: string;
}

function normalizeLevelDefs(raw: AssetLevelDefinition[] | Record<string, string>): AssetLevelDefinition[] {
  if (Array.isArray(raw)) {
    return raw.map((lv, idx) => ({
      id: lv.id ?? idx + 1,
      level_number: Number(lv.level_number ?? lv.level ?? idx + 1),
      level: Number(lv.level_number ?? lv.level ?? idx + 1),
      name_fa: String(lv.name_fa || lv.label || `سطح ${idx + 1}`),
      name_en: String(lv.name_en || ''),
      code_prefix: String(lv.code_prefix || `L${idx + 1}`),
      is_workshop: Boolean(lv.is_workshop),
      description: String(lv.description || ''),
    }));
  }
  return Object.entries(raw || {}).map(([k, v], idx) => ({
    id: idx + 1,
    level_number: Number(k),
    level: Number(k),
    name_fa: String(v),
    name_en: '',
    code_prefix: `L${k}`,
    is_workshop: String(v).includes('کارگاه'),
    description: '',
  }));
}

function lookupLevelDef(defs: AssetLevelDefinition[], levelNum: number): { label: string; prefix: string; isWorkshop: boolean } {
  const found = defs.find((d) => Number(d.level_number) === Number(levelNum));
  if (found) {
    return {
      label: found.name_fa,
      prefix: found.code_prefix || `L${levelNum}`,
      isWorkshop: Boolean(found.is_workshop),
    };
  }
  return { label: `سطح ${levelNum}`, prefix: `L${levelNum}`, isWorkshop: false };
}

function emptyDraft(parent: AssetNode | null, defs: AssetLevelDefinition[]): NodeDraft {
  const nextLevel = parent ? Math.min(99, parent.level + 1) : 1;
  const meta = lookupLevelDef(defs, nextLevel);
  return {
    mode: 'create',
    parent_id: parent ? parent.id : null,
    level: nextLevel,
    level_label: meta.label,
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
    custom_fields: {},
    register_in_inventory: nextLevel >= 7,
    initial_stock: 2,
    min_stock: 1,
    location: 'انبار مرکزی',
  };
}

function draftFromNode(node: AssetNode): NodeDraft {
  const cf: Record<string, string> = {};
  if (node.custom_fields && typeof node.custom_fields === 'object') {
    Object.entries(node.custom_fields).forEach(([k, v]) => {
      cf[k] = v === null || v === undefined ? '' : String(v);
    });
  }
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
    custom_fields: cf,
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
  initialAttachments = [],
  customFields = [],
  personnel: initialPersonnel = [],
  roles: initialRoles = [],
  currentUser = null,
  prefs = DEFAULT_PREFS,
  hidePartsDetail = false,
  onRegisterSave,
  onRegisterCancel,
  onOpenRelatedForm,
  onNotifySaved,
  onNotifyError,
  onDataMutated,
}: AssetsTreeBodyProps) {
  const [levelDefs, setLevelDefs] = useState<AssetLevelDefinition[]>(() => normalizeLevelDefs(levels));
  const [showLevelEditor, setShowLevelEditor] = useState(false);
  const [levelEditBusy, setLevelEditBusy] = useState(false);

  const [tree, setTree] = useState<AssetNode[]>(initialTree);
  const flatAssetNodes = useMemo(() => flattenAssetTree(tree), [tree]);
  const [eqTypes, setEqTypes] = useState<EquipmentTypeItem[]>(initialEqTypes);
  const [newEqTypeName, setNewEqTypeName] = useState('');
  const [personnelList, setPersonnelList] = useState<PersonnelMember[]>(initialPersonnel);
  const [rolesList] = useState<OrgRole[]>(initialRoles);
  const [nodeResponsibilities, setNodeResponsibilities] = useState<AssetResponsibility[]>(() =>
    initialTree[0] ? initialResponsibilities.filter((r) => r.asset_node_id === initialTree[0].id) : [],
  );
  const [attachments, setAttachments] = useState<AttachmentItem[]>(initialAttachments);
  const [uploadingFile, setUploadingFile] = useState(false);
  const attachInputRef = useRef<HTMLInputElement | null>(null);

  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [selectedNode, setSelectedNode] = useState<AssetNode | null>(initialTree[0] ?? null);
  const [draft, setDraft] = useState<NodeDraft>(() =>
    initialTree[0] ? draftFromNode(initialTree[0]) : emptyDraft(null, normalizeLevelDefs(levels)),
  );
  const [searchText, setSearchText] = useState('');

  const [linkPersonId, setLinkPersonId] = useState<string>(
    initialPersonnel[0] ? String(initialPersonnel[0].id) : '',
  );
  const [linkRole, setLinkRole] = useState<string>('operator');
  const [linkTitle, setLinkTitle] = useState('اپراتور بهره‌برداری');
  const [linkNotes, setLinkNotes] = useState('');
  const [linkingBusy, setLinkingBusy] = useState(false);

  // Batch multi-asset / BOM personnel linking state
  const [showBatchLink, setShowBatchLink] = useState(false);
  const [batchAssetSearch, setBatchAssetSearch] = useState('');
  const [batchAssetIds, setBatchAssetIds] = useState<number[]>([]);
  const [batchPersonIds, setBatchPersonIds] = useState<number[]>([]);
  const [batchRole, setBatchRole] = useState<string>('technical');
  const [batchTitle, setBatchTitle] = useState('مسئول فنی / تعمیرات');
  const [batchNotes, setBatchNotes] = useState('');
  const [batchIncludeDesc, setBatchIncludeDesc] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);

  const canCreate = !currentUser || canUserDo(currentUser, 'assets_tree', 'create');
  const canEdit = !currentUser || canUserDo(currentUser, 'assets_tree', 'edit');
  const canDelete = !currentUser || canUserDo(currentUser, 'assets_tree', 'delete');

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
        .catch(() => {});
    }
  }, [personnelList.length, linkPersonId]);

  const loadNodeResponsibilities = async (assetId: number) => {
    try {
      const res = await api.listResponsibilities(assetId, true);
      setNodeResponsibilities(res.items);
    } catch {
      // ignore
    }
  };

  const loadNodeAttachments = async (assetId: number) => {
    try {
      const res = await api.listAttachments('asset', assetId);
      setAttachments(res.items);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (selectedNode) {
      void loadNodeResponsibilities(selectedNode.id);
      void loadNodeAttachments(selectedNode.id);
    } else {
      setNodeResponsibilities([]);
      setAttachments([]);
    }
  }, [selectedNode?.id]);

  const applySpinnerLevel = (nextRaw: number) => {
    const clamped = Math.max(1, Math.min(99, Math.round(nextRaw) || 1));
    const meta = lookupLevelDef(levelDefs, clamped);
    setDraft((prev) => ({
      ...prev,
      level: clamped,
      level_label: meta.label,
      register_in_inventory: prev.mode === 'create' ? clamped >= 7 : prev.register_in_inventory,
    }));
  };

  const reloadTree = async (selectId?: number) => {
    const [res, eqRes] = await Promise.all([api.getAssetsTree(), api.listEquipmentTypes()]);
    setTree(res.tree);
    if (res.levels && res.levels.length > 0) {
      setLevelDefs(res.levels);
    }
    setEqTypes(eqRes.items);
    const targetId = selectId ?? selectedNode?.id;
    if (targetId) {
      const found = res.flat.find((n) => n.id === targetId);
      if (found) {
        setSelectedNode(found);
        setDraft(draftFromNode(found));
        await Promise.all([loadNodeResponsibilities(found.id), loadNodeAttachments(found.id)]);
        return;
      }
    }
    const fallback = res.tree[0] ?? null;
    setSelectedNode(fallback);
    setDraft(fallback ? draftFromNode(fallback) : emptyDraft(null, res.levels || levelDefs));
    if (fallback) {
      await Promise.all([loadNodeResponsibilities(fallback.id), loadNodeAttachments(fallback.id)]);
    }
  };

  useEffect(() => {
    onRegisterSave(async () => {
      if (draft.mode === 'create' && !canCreate) {
        onNotifyError('شما مجوز ایجاد گره جدید در درخت دارایی را ندارید.');
        return;
      }
      if (draft.mode === 'edit' && !canEdit) {
        onNotifyError('شما مجوز ویرایش گره دارایی را ندارید.');
        return;
      }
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
          custom_fields: draft.custom_fields,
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
        onNotifySaved(`گره «${res.node.name}» (سطح ${res.node.level}: ${res.node.level_label}) با کد ${res.node.code} ثبت شد.`);
      } else if (draft.id) {
        const res = await api.updateAssetNode(draft.id, {
          name: draft.name,
          code: draft.code,
          level: draft.level,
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
          custom_fields: draft.custom_fields,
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
        setDraft(emptyDraft(null, levelDefs));
      }
      onNotifySaved('تغییرات ذخیره‌نشده بازنشانی شد.');
    });
  }, [draft, selectedNode, levelDefs, onRegisterSave, onRegisterCancel, onNotifySaved, onNotifyError, onDataMutated]);

  const handleSaveLevelDefinitions = async () => {
    setLevelEditBusy(true);
    try {
      const res = await api.saveAllAssetLevels(levelDefs, true);
      setLevelDefs(res.items);
      const updatedMeta = lookupLevelDef(res.items, draft.level);
      setDraft((prev) => ({ ...prev, level_label: updatedMeta.label }));
      await reloadTree(selectedNode?.id);
      setShowLevelEditor(false);
      onDataMutated();
      onNotifySaved('نام‌ها و کدهای سطوح با موفقیت ذخیره و در ساختار درختی به‌روزرسانی شدند.');
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در ذخیره سطوح');
    } finally {
      setLevelEditBusy(false);
    }
  };

  const handleAddLevelRow = () => {
    const maxLvl = levelDefs.reduce((mx, d) => Math.max(mx, Number(d.level_number)), 0);
    const nextNum = maxLvl + 1;
    setLevelDefs((prev) => [
      ...prev,
      {
        id: nextNum,
        level_number: nextNum,
        name_fa: `سطح جدید ${nextNum}`,
        name_en: `Level ${nextNum}`,
        code_prefix: `L${nextNum}`,
        is_workshop: false,
        description: '',
      },
    ]);
  };

  const handleUploadAttachment = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedNode) return;
    setUploadingFile(true);
    try {
      await api.uploadAttachment('asset', selectedNode.id, file);
      await loadNodeAttachments(selectedNode.id);
      onNotifySaved(`پیوست «${file.name}» در حافظه خارجی ذخیره شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در آپلود پیوست');
    } finally {
      setUploadingFile(false);
    }
  };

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
    setDraft(fallback ? draftFromNode(fallback) : emptyDraft(null, levelDefs));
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
    if (!linkTitle.trim() && !linkRole) {
      onNotifyError('عنوان مسئولیت (مثلاً اپراتور، مکانیک، برق، مدیر) را وارد کنید.');
      return;
    }
    setLinkingBusy(true);
    try {
      await api.addResponsibility({
        asset_node_id: selectedNode.id,
        personnel_id: Number(linkPersonId),
        responsibility_role: linkRole,
        responsibility_title: linkTitle.trim() || roleLabelFromKey(linkRole),
        notes: linkNotes.trim(),
      });
      setLinkNotes('');
      await loadNodeResponsibilities(selectedNode.id);
      onDataMutated();
      onNotifySaved(
        `مسئولیت «${linkTitle.trim() || roleLabelFromKey(linkRole)}» (${roleLabelFromKey(linkRole)}) به گره «${selectedNode.name}» متصل شد.`,
      );
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در اتصال مسئول به دارایی');
    } finally {
      setLinkingBusy(false);
    }
  };

  const handleBatchAssignResponsibilities = async () => {
    if (batchAssetIds.length === 0) {
      onNotifyError('حداقل یک گره، تجهیز یا آیتم BOM را انتخاب کنید.');
      return;
    }
    if (batchPersonIds.length === 0) {
      onNotifyError('حداقل یک پرسنل را برای انتساب دسته‌ای انتخاب کنید.');
      return;
    }
    setBatchBusy(true);
    try {
      const res = await api.batchAssignResponsibilities({
        asset_node_ids: batchAssetIds,
        personnel_ids: batchPersonIds,
        responsibility_role: batchRole,
        responsibility_title: batchTitle.trim() || roleLabelFromKey(batchRole),
        notes: batchNotes.trim(),
        include_descendants: batchIncludeDesc,
      });
      if (selectedNode) {
        await loadNodeResponsibilities(selectedNode.id);
      }
      onDataMutated();
      onNotifySaved(`${res.linked_count} اتصال مسئولیت بر روی ${res.asset_count} گره/BOM با موفقیت ثبت شد.`);
    } catch (err) {
      onNotifyError(err instanceof Error ? err.message : 'خطا در انتساب دسته‌ای پرسنل به تجهیزات');
    } finally {
      setBatchBusy(false);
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
      (node.level_label || '').toLowerCase().includes(q) ||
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
                  [{node.level}] {node.level_label} / {node.category}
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
              {canCreate && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedNode(node);
                    setDraft(emptyDraft(node, levelDefs));
                    setExpanded((prev) => ({ ...prev, [node.id]: true }));
                  }}
                  title="افزودن زیرمجموعه جدید"
                  className="px-2 py-0.5 text-[11px] rounded border border-slate-200 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                >
                  + زیرمجموعه
                </button>
              )}
            </div>
          </div>

          {hasChildren && isOpen && <div>{renderTreeNodes(node.children!, depth + 1)}</div>}
        </div>
      );
    });
  };

  const directResponsibilities = nodeResponsibilities.filter((r) => !r.is_inherited);
  const inheritedResponsibilities = nodeResponsibilities.filter((r) => r.is_inherited);
  const rolePresetTitles = Array.from(new Set([...QUICK_TASK_PRESETS, ...rolesList.map((r) => r.title)]));
  const currentLevelMeta = lookupLevelDef(levelDefs, draft.level);

  return (
    <div className="space-y-4">
      {hidePartsDetail && (
        <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/60 dark:bg-amber-950/25 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
          دسترسی شما در سطح تجهیزات است؛ نمایش ریزقطعات انبار و سطوح قطعه برای نقش اپراتور محدود شده است.
        </div>
      )}

      {/* Top Toolbar: Custom Level Definitions Toggle + Per-Section Export/Dry-Run Import */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {canEdit && (
            <button
              type="button"
              onClick={() => setShowLevelEditor((v) => !v)}
              className="px-3 py-1.5 rounded-lg border border-blue-600 text-blue-700 dark:text-blue-400 bg-blue-50/70 dark:bg-blue-950/30 font-semibold cursor-pointer"
            >
              {showLevelEditor ? 'بستن تنظیمات نام سطوح' : 'تعریف و ویرایش نام سطوح درخت (کارخانه، کارگاه، واحد...)'}
            </button>
          )}
        </div>
      </div>

      {/* User-Configurable Asset Levels Table */}
      {showLevelEditor && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/40 dark:bg-blue-950/20 p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-bold text-slate-900 dark:text-slate-100">
                پیکربندی نام سطوح عددی ساختار درختی (تبدیل خودکار عدد اسپینر به نام واحد)
              </h4>
              <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                می‌توانید نام سطوح پیش‌فرض را تغییر دهید یا سطوح جدید اضافه کنید؛ هنگام ثبت دارایی با اسپینر عددی، نام و پیشوند متناظر به صورت خودکار اعمال می‌شود.
              </p>
            </div>
            <button
              type="button"
              onClick={handleAddLevelRow}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-medium cursor-pointer"
            >
              + افزودن سطح جدید
            </button>
          </div>

          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-500">
                  <th className="py-2 px-2 text-right">شماره سطح</th>
                  <th className="py-2 px-2 text-right">نام فارسی واحد/سطح *</th>
                  <th className="py-2 px-2 text-right">نام انگلیسی</th>
                  <th className="py-2 px-2 text-right">پیشوند کد</th>
                  <th className="py-2 px-2 text-center">کارگاه؟</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {levelDefs.map((lv, idx) => (
                  <tr key={`${lv.id}-${idx}`}>
                    <td className="py-1.5 px-2 w-24">
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={lv.level_number}
                        onChange={(e) => {
                          const val = Number(e.target.value) || 1;
                          setLevelDefs((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, level_number: val } : item)),
                          );
                        }}
                        className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                      />
                    </td>
                    <td className="py-1.5 px-2">
                      <input
                        type="text"
                        value={lv.name_fa}
                        onChange={(e) =>
                          setLevelDefs((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, name_fa: e.target.value } : item)),
                          )
                        }
                        className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </td>
                    <td className="py-1.5 px-2">
                      <input
                        type="text"
                        value={lv.name_en}
                        onChange={(e) =>
                          setLevelDefs((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, name_en: e.target.value } : item)),
                          )
                        }
                        dir="ltr"
                        className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </td>
                    <td className="py-1.5 px-2 w-24">
                      <input
                        type="text"
                        value={lv.code_prefix}
                        onChange={(e) =>
                          setLevelDefs((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, code_prefix: e.target.value.toUpperCase() } : item)),
                          )
                        }
                        dir="ltr"
                        className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono-tabular"
                      />
                    </td>
                    <td className="py-1.5 px-2 text-center">
                      <input
                        type="checkbox"
                        checked={Boolean(lv.is_workshop)}
                        onChange={(e) =>
                          setLevelDefs((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, is_workshop: e.target.checked } : item)),
                          )
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={levelEditBusy}
              onClick={() => void handleSaveLevelDefinitions()}
              className="px-4 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {levelEditBusy ? 'در حال ذخیره...' : 'ذخیره و همگام‌سازی نام سطوح'}
            </button>
          </div>
        </div>
      )}

      <SectionDataTools
        sectionKey="assets_tree"
        moduleKey="assets_tree"
        currentUser={currentUser}
        title="خروجی و ایمپورت ساختار درختی دارایی‌ها و سطوح"
        formats={['xlsx', 'csv', 'json', 'sql', 'db']}
        onImported={() => {
          void reloadTree();
          onDataMutated();
        }}
        onNotifySaved={onNotifySaved}
        onNotifyError={onNotifyError}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Interactive Unlimited-Depth Hierarchy Tree */}
        <div className="lg:col-span-6 flex flex-col border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="جستجو در درخت کارخانه، کارگاه، دستگاه، تجهیز یا کد..."
              className="flex-1 min-w-[180px] px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
            />
            {canCreate && (
              <button
                type="button"
                onClick={() => {
                  setSelectedNode(null);
                  setDraft(emptyDraft(null, levelDefs));
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 whitespace-nowrap cursor-pointer"
              >
                + افزودن ریشه / کارگاه جدید
              </button>
            )}
          </div>

          <div className="p-2.5 max-h-[540px] overflow-y-auto space-y-0.5 bg-white dark:bg-slate-900">
            {tree.length > 0 ? (
              renderTreeNodes(tree)
            ) : (
              <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                هیچ دارایی ثبت نشده است. با دکمه «+ افزودن ریشه / کارگاه جدید» اولین ساختار را بسازید.
              </div>
            )}
          </div>

          <div className="px-3 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-[11px] text-slate-500 dark:text-slate-400">
            ساختار درختی نامحدود دارایی‌ها (کنترل اسپینر عددی با تبدیل خودکار سطح به واحد)
          </div>
        </div>

        {/* Node Editor + Numeric Spinner + Attachments */}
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

              {draft.mode === 'edit' && selectedNode && canDelete && (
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
                <span className="text-slate-600 dark:text-slate-300 font-medium">نام گره / کارگاه / تجهیز *</span>
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="نام دلخواه بخش، کارگاه، دستگاه یا موتور"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-slate-600 dark:text-slate-300 font-medium">کد فنی یکتا</span>
                <input
                  type="text"
                  value={draft.code}
                  onChange={(e) => setDraft({ ...draft, code: e.target.value })}
                  placeholder={`تولید خودکار (${currentLevelMeta.prefix}-...)`}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono-tabular"
                />
              </label>

              {/* NUMERIC SPINNER CONTROL (اسپینر / اسکرول‌دان عددی تبدیل‌شونده به سطح) */}
              <div className="sm:col-span-2 rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/40 dark:bg-blue-950/20 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    انتخاب سطح با اسپینر عددی (تبدیل خودکار عدد به نام واحد)
                  </span>
                  <span className="font-mono-tabular text-[11px] text-blue-700 dark:text-blue-400">
                    پیشوند کد: {currentLevelMeta.prefix}
                    {currentLevelMeta.isWorkshop ? ' · کارگاه عملیاتی' : ''}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <div className="inline-flex items-center rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => applySpinnerLevel(draft.level - 1)}
                      className="px-3 py-2 text-sm font-bold hover:bg-slate-100 dark:hover:bg-slate-800 border-l border-slate-200 dark:border-slate-700 cursor-pointer"
                      aria-label="کاهش سطح"
                    >
                      −
                    </button>
                    <input
                      type="number"
                      min={1}
                      max={99}
                      value={draft.level}
                      onWheel={(e) => {
                        e.currentTarget.blur();
                        applySpinnerLevel(draft.level + (e.deltaY < 0 ? 1 : -1));
                      }}
                      onChange={(e) => applySpinnerLevel(Number(e.target.value))}
                      className="w-16 text-center py-2 bg-transparent font-mono-tabular font-bold text-sm focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => applySpinnerLevel(draft.level + 1)}
                      className="px-3 py-2 text-sm font-bold hover:bg-slate-100 dark:hover:bg-slate-800 border-r border-slate-200 dark:border-slate-700 cursor-pointer"
                      aria-label="افزایش سطح"
                    >
                      +
                    </button>
                  </div>

                  <div className="flex-1 min-w-[180px] px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">واحد متناظر ذخیره و نمایش:</div>
                    <div className="font-bold text-slate-900 dark:text-slate-100">
                      سطح <span className="font-mono-tabular text-blue-700 dark:text-blue-400">{draft.level}</span> —{' '}
                      {draft.level_label}
                    </div>
                  </div>
                </div>

                {/* Quick clickable level chips for fast scroll/tap */}
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {levelDefs.map((lv) => (
                    <button
                      key={lv.level_number}
                      type="button"
                      onClick={() => applySpinnerLevel(lv.level_number)}
                      className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                        draft.level === lv.level_number
                          ? 'border-blue-600 bg-blue-700 text-white font-semibold'
                          : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <span className="font-mono-tabular">{lv.level_number}</span>: {lv.name_fa}
                    </button>
                  ))}
                </div>
              </div>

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
                  {(canCreate || canEdit) && (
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
                  )}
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

              {/* Dynamic Custom Fields for Assets */}
              {customFields.map((cf) => (
                <label key={cf.id} className="block space-y-1">
                  <span className="text-slate-600 dark:text-slate-300 font-medium">
                    {cf.label_fa} {cf.is_required ? '*' : ''}
                  </span>
                  {cf.field_type === 'select' ? (
                    <select
                      value={draft.custom_fields[cf.field_key] || ''}
                      onChange={(e) =>
                        setDraft({ ...draft, custom_fields: { ...draft.custom_fields, [cf.field_key]: e.target.value } })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="">انتخاب...</option>
                      {cf.options.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  ) : cf.field_type === 'date' ? (
                    <JalaliDatePicker
                      value={draft.custom_fields[cf.field_key] || ''}
                      onChange={(iso) =>
                        setDraft({ ...draft, custom_fields: { ...draft.custom_fields, [cf.field_key]: iso } })
                      }
                      prefs={prefs}
                      clearable
                    />
                  ) : (
                    <input
                      type={cf.field_type === 'number' ? 'number' : 'text'}
                      value={draft.custom_fields[cf.field_key] || ''}
                      onChange={(e) =>
                        setDraft({ ...draft, custom_fields: { ...draft.custom_fields, [cf.field_key]: e.target.value } })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  )}
                </label>
              ))}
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

            {/* External Attachments (Disk / S3, never stored in DB) */}
            {selectedNode && draft.mode === 'edit' && (
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    تصاویر و فایل‌های فنی پیوست ({attachments.length}) — ذخیره‌سازی خارجی
                  </span>
                  {canEdit && (
                    <>
                      <input
                        ref={attachInputRef}
                        type="file"
                        accept="image/*,.pdf,.xlsx,.csv,.txt,.doc,.docx"
                        onChange={(e) => void handleUploadAttachment(e)}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={uploadingFile}
                        onClick={() => attachInputRef.current?.click()}
                        className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-blue-50 dark:hover:bg-blue-950/30 font-medium cursor-pointer"
                      >
                        {uploadingFile ? 'در حال آپلود...' : '+ آپلود عکس / نقشه فنی'}
                      </button>
                    </>
                  )}
                </div>
                {attachments.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {attachments.map((att) => (
                      <div
                        key={att.id}
                        className="flex items-center justify-between gap-2 p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50"
                      >
                        <a
                          href={att.download_url}
                          target="_blank"
                          rel="noreferrer"
                          className="truncate text-blue-700 dark:text-blue-400 hover:underline font-medium"
                        >
                          {att.original_name} ({Math.max(1, Math.round(att.size_bytes / 1024))} KB)
                        </a>
                        {canDelete && (
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteAttachment(att.id);
                              await loadNodeAttachments(selectedNode.id);
                            }}
                            className="text-red-600 hover:underline shrink-0 cursor-pointer"
                          >
                            حذف
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-400">
                    فایل یا تصویری برای این تجهیز پیوست نشده است. فایل‌ها خارج از دیتابیس روی دیسک یا Object Storage ذخیره می‌شوند.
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
                  {(!currentUser || canUserDo(currentUser, 'personnel_org', 'view')) && (
                    <button
                      type="button"
                      onClick={() => onOpenRelatedForm('personnel_org')}
                      className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      مدیریت ساختار سازمانی و پرسنل
                    </button>
                  )}
                </div>

                {directResponsibilities.length > 0 && (
                  <div className="space-y-1.5">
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
                          <span className="text-[11px] text-slate-500 dark:text-slate-400 mr-1.5">
                            · {r.responsibility_role_label || roleLabelFromKey(r.responsibility_role)}
                          </span>
                          {r.notes && <span className="text-[11px] text-slate-400 mr-1.5">({r.notes})</span>}
                        </div>
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => void handleRemoveResponsibility(r.id)}
                            className="text-red-700 dark:text-red-400 hover:underline shrink-0 cursor-pointer"
                          >
                            حذف
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {inheritedResponsibilities.length > 0 && (
                  <div className="space-y-1.5">
                    {inheritedResponsibilities.map((r, idx) => (
                      <div
                        key={`inh-${r.id}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-dashed border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300"
                      >
                        <div>
                          <span className="font-medium text-slate-800 dark:text-slate-100">{r.full_name}</span>{' '}
                          <span className="text-slate-400">({r.role_title || '—'})</span> —{' '}
                          <span className="font-medium">{r.responsibility_title}</span>
                          <span className="text-[11px] text-slate-500 mr-1.5">
                            · {r.responsibility_role_label || roleLabelFromKey(r.responsibility_role)}
                          </span>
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

                {canEdit && (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        اتصال سریع مسئول جدید به «{selectedNode.name}» ({selectedNode.level_label}):
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowBatchLink((v) => !v);
                          if (!showBatchLink && batchAssetIds.length === 0) {
                            setBatchAssetIds([selectedNode.id]);
                          }
                        }}
                        className="text-[11px] font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        {showBatchLink ? 'بستن انتساب دسته‌ای BOM' : 'انتساب دسته‌ای به چند تجهیز / BOM'}
                      </button>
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
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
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
                      <select
                        value={linkRole}
                        onChange={(e) => setLinkRole(e.target.value)}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        {RESPONSIBILITY_ROLES.map((rr) => (
                          <option key={rr.key} value={rr.key}>
                            نقش: {rr.label}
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
                        {linkingBusy ? 'در حال اتصال...' : '+ اتصال مسئول'}
                      </button>
                    </div>

                    {showBatchLink && (
                      <div className="mt-2 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                        <div className="font-semibold text-slate-800 dark:text-slate-100">
                          انتساب دسته‌ای چند پرسنل به چند واحد، دستگاه، زیرمجموعه یا آیتم BOM
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-medium text-slate-600 dark:text-slate-300">
                                ۱. انتخاب گره‌ها / BOM ({batchAssetIds.length} مورد)
                              </span>
                              <div className="flex items-center gap-2 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setBatchAssetIds((prev) =>
                                      Array.from(new Set([...prev, ...collectSubtreeIds(selectedNode)])),
                                    )
                                  }
                                  className="text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                                >
                                  افزودن این شاخه و BOMها
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setBatchAssetIds([])}
                                  className="text-slate-500 hover:underline cursor-pointer"
                                >
                                  پاک کردن
                                </button>
                              </div>
                            </div>
                            <input
                              type="text"
                              value={batchAssetSearch}
                              onChange={(e) => setBatchAssetSearch(e.target.value)}
                              placeholder="فیلتر نام یا کد تجهیز/BOM..."
                              className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                            />
                            <div className="max-h-36 overflow-y-auto rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1.5 space-y-1">
                              {flatAssetNodes
                                .filter((n) => {
                                  const q = batchAssetSearch.trim().toLowerCase();
                                  if (!q) return true;
                                  return (
                                    n.name.toLowerCase().includes(q) ||
                                    n.code.toLowerCase().includes(q) ||
                                    (n.level_label || '').toLowerCase().includes(q)
                                  );
                                })
                                .slice(0, 120)
                                .map((n) => {
                                  const checked = batchAssetIds.includes(n.id);
                                  return (
                                    <label
                                      key={n.id}
                                      className="flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer text-[11px]"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() =>
                                          setBatchAssetIds((prev) =>
                                            checked ? prev.filter((id) => id !== n.id) : [...prev, n.id],
                                          )
                                        }
                                      />
                                      <span className="truncate">
                                        [L{n.level} {n.level_label}] {n.name}
                                      </span>
                                      <span className="font-mono-tabular text-slate-400 mr-auto">{n.code}</span>
                                    </label>
                                  );
                                })}
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-medium text-slate-600 dark:text-slate-300">
                                ۲. انتخاب پرسنل ({batchPersonIds.length} نفر)
                              </span>
                              <button
                                type="button"
                                onClick={() => setBatchPersonIds([])}
                                className="text-[11px] text-slate-500 hover:underline cursor-pointer"
                              >
                                پاک کردن
                              </button>
                            </div>
                            <div className="max-h-44 overflow-y-auto rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1.5 space-y-1">
                              {personnelList.map((p) => {
                                const checked = batchPersonIds.includes(p.id);
                                return (
                                  <label
                                    key={p.id}
                                    className="flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer text-[11px]"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        setBatchPersonIds((prev) =>
                                          checked ? prev.filter((id) => id !== p.id) : [...prev, p.id],
                                        )
                                      }
                                    />
                                    <span className="truncate font-medium">{p.full_name}</span>
                                    <span className="text-slate-400 mr-auto truncate">{p.role_title || '—'}</span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <select
                            value={batchRole}
                            onChange={(e) => setBatchRole(e.target.value)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            {RESPONSIBILITY_ROLES.map((rr) => (
                              <option key={rr.key} value={rr.key}>
                                نقش: {rr.label}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={batchTitle}
                            onChange={(e) => setBatchTitle(e.target.value)}
                            placeholder="عنوان مسئولیت..."
                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                          <input
                            type="text"
                            value={batchNotes}
                            onChange={(e) => setBatchNotes(e.target.value)}
                            placeholder="توضیحات گروهی..."
                            className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer text-[11px] text-slate-700 dark:text-slate-300">
                            <input
                              type="checkbox"
                              checked={batchIncludeDesc}
                              onChange={(e) => setBatchIncludeDesc(e.target.checked)}
                            />
                            <span>ثبت مستقیم روی تمام زیرشاخه‌ها و قطعات BOM انتخاب‌شده</span>
                          </label>
                          <button
                            type="button"
                            disabled={batchBusy}
                            onClick={() => void handleBatchAssignResponsibilities()}
                            className="px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer disabled:opacity-60"
                          >
                            {batchBusy ? 'در حال ثبت دسته‌ای...' : 'اعمال انتساب دسته‌ای'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="pt-1 flex flex-wrap items-center gap-2">
                  <span className="text-slate-500 dark:text-slate-400 ml-1">عملیات مرتبط:</span>
                  {(!currentUser || canUserDo(currentUser, 'bom_extractor', 'view')) && (
                    <button
                      type="button"
                      onClick={() => onOpenRelatedForm('bom_extractor', { anchor_id: selectedNode.id })}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      مشاهده BOM این شاخه
                    </button>
                  )}
                  {(!currentUser || canUserDo(currentUser, 'work_orders', 'create')) && (
                    <button
                      type="button"
                      onClick={() => onOpenRelatedForm('work_orders', { asset_node_id: selectedNode.id })}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      صدور دستور کار
                    </button>
                  )}
                  {(!currentUser || canUserDo(currentUser, 'em_logs', 'create')) && (
                    <button
                      type="button"
                      onClick={() => onOpenRelatedForm('em_logs', { asset_node_id: selectedNode.id })}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      ثبت توقف اضطراری
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
